package git

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

var hunkHeader = regexp.MustCompile(`^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$`)

// Parse walks a `git diff` output and returns the files and their hunks.
// Hunk ids are h1, h2, ... in diff order across the whole input. Paths may
// be C-quoted (git and GitHub quote names with quotes, backslashes, control
// or non-ASCII characters); they are returned unquoted, in the form
// EscapePath gives them. Each path appears in one file only (see
// mergeTypeChanges). Any input parses; text that is not a diff yields no
// files.
//
// Left out, as they cannot tell two changes apart: the similarity index of a
// rename (it measures the whole files, whose text outside the hunks is not
// part of the change), the text blob ids (the same), and the data of a
// `GIT binary patch` (the blob ids name it). Combined `@@@` hunks only come
// from diffs of a merge commit; neither git here nor GitHub writes them.
func Parse(diff string) ([]File, []Hunk) {
	files := make([]File, 0)
	hunks := make([]Hunk, 0)
	fileIdx, hunkIdx := -1, -1
	var oldLine, newLine int
	// index holds the blob ids of the current file's index line, kept on
	// the file only when it turns out binary.
	var index [2]string
	for _, text := range strings.Split(diff, "\n") {
		if rest, ok := strings.CutPrefix(text, "diff --git "); ok {
			// A new file starts here even when its header cannot be split:
			// its paths then come from the lines below.
			oldPath, newPath, _ := splitHeader(rest)
			files = append(files, File{Path: newPath, OldPath: oldPath, Status: "modified", Hunks: []string{}})
			fileIdx = len(files) - 1
			hunkIdx = -1
			index = [2]string{}
			continue
		}
		if fileIdx < 0 {
			continue
		}
		if hunkIdx < 0 {
			f := &files[fileIdx]
			switch {
			case strings.HasPrefix(text, "new file mode "):
				f.Status = "added"
				f.NewMode = text[len("new file mode "):]
			case strings.HasPrefix(text, "deleted file mode "):
				f.Status = "deleted"
				f.OldMode = text[len("deleted file mode "):]
			case strings.HasPrefix(text, "old mode "):
				f.OldMode = text[len("old mode "):]
			case strings.HasPrefix(text, "new mode "):
				f.NewMode = text[len("new mode "):]
			case strings.HasPrefix(text, "rename from "):
				if p, ok := unquote(text[len("rename from "):]); ok {
					f.OldPath = p
				}
				f.Status = "renamed"
			case strings.HasPrefix(text, "rename to "):
				if p, ok := unquote(text[len("rename to "):]); ok {
					f.Path = p
				}
			// git here never finds copies (--find-renames turns copy
			// detection off); GitHub's diff may.
			case strings.HasPrefix(text, "copy from "):
				if p, ok := unquote(text[len("copy from "):]); ok {
					f.OldPath = p
				}
				f.Status = "copied"
			case strings.HasPrefix(text, "copy to "):
				if p, ok := unquote(text[len("copy to "):]); ok {
					f.Path = p
				}
			case strings.HasPrefix(text, "--- "):
				if p, ok := sidePath(text[len("--- "):], "a/"); ok {
					f.OldPath = p
				}
			case strings.HasPrefix(text, "+++ "):
				if p, ok := sidePath(text[len("+++ "):], "b/"); ok {
					f.Path = p
				}
			case strings.HasPrefix(text, "index "):
				// "index <old>..<new> <mode>": the mode is given here when
				// it is the same on both sides.
				ids, mode, hasMode := strings.Cut(text[len("index "):], " ")
				if a, b, ok := strings.Cut(ids, ".."); ok {
					index = [2]string{a, b}
				}
				if hasMode {
					f.OldMode, f.NewMode = mode, mode
				}
			case strings.HasPrefix(text, "Binary files "), text == "GIT binary patch":
				f.Binary = true
				f.OldBlob, f.NewBlob = index[0], index[1]
			}
		}
		if h := hunkHeader.FindStringSubmatch(text); h != nil {
			oldLine, _ = strconv.Atoi(h[1])
			newLine, _ = strconv.Atoi(h[2])
			id := fmt.Sprintf("h%d", len(hunks)+1)
			hunks = append(hunks, Hunk{
				ID:      id,
				Path:    files[fileIdx].Path,
				Header:  text,
				Context: h[3],
				Lines:   []Line{},
			})
			hunkIdx = len(hunks) - 1
			files[fileIdx].Hunks = append(files[fileIdx].Hunks, id)
			continue
		}
		if hunkIdx < 0 || len(text) == 0 {
			continue
		}
		lines := hunks[hunkIdx].Lines
		if text[0] == '\\' && len(lines) > 0 {
			// "\ No newline at end of file" (the wording depends on git's
			// locale): the line before it ends its side without a newline.
			lines[len(lines)-1].NoNewline = true
			continue
		}
		line := diffLine(text[1:])
		switch text[0] {
		case '+':
			n := newLine
			newLine++
			line.T, line.N = "+", &n
		case '-':
			o := oldLine
			oldLine++
			line.T, line.O = "-", &o
		case ' ':
			o, n := oldLine, newLine
			oldLine++
			newLine++
			line.T, line.O, line.N = " ", &o, &n
		default:
			continue
		}
		hunks[hunkIdx].Lines = append(lines, line)
	}
	for i := range files {
		files[i].Path, files[i].OldPath = EscapePath(files[i].Path), EscapePath(files[i].OldPath)
	}
	for i := range hunks {
		hunks[i].Path = EscapePath(hunks[i].Path)
	}
	return mergeTypeChanges(files), hunks
}

// EscapePath gives a path a form JSON carries whole. JSON holds only valid
// UTF-8, so each byte that is not part of a valid UTF-8 character becomes
// \xNN (two lower-case hex digits). A backslash becomes \\ when the next
// byte is a backslash, an x or such a byte, so no two paths share a form.
// Every other path is unchanged. RealPath undoes it.
func EscapePath(p string) string {
	if utf8.ValidString(p) && !strings.Contains(p, `\\`) && !strings.Contains(p, `\x`) {
		return p
	}
	var b strings.Builder
	for i := 0; i < len(p); {
		r, size := utf8.DecodeRuneInString(p[i:])
		switch {
		case r == utf8.RuneError && size == 1:
			fmt.Fprintf(&b, `\x%02x`, p[i])
		case r == '\\' && escapedNext(p[i+1:]):
			b.WriteString(`\\`)
		default:
			b.WriteString(p[i : i+size])
		}
		i += size
	}
	return b.String()
}

// escapedNext reports whether s starts with a byte after which EscapePath
// doubles a backslash.
func escapedNext(s string) bool {
	r, size := utf8.DecodeRuneInString(s)
	return r == '\\' || r == 'x' || r == utf8.RuneError && size == 1
}

// RealPath returns the bytes git stores for a path in the form EscapePath
// gives it.
func RealPath(p string) string {
	if !strings.Contains(p, `\`) {
		return p
	}
	var b strings.Builder
	for i := 0; i < len(p); i++ {
		if p[i] == '\\' && i+1 < len(p) && p[i+1] == '\\' {
			b.WriteByte('\\')
			i++
			continue
		}
		if p[i] == '\\' && i+3 < len(p) && p[i+1] == 'x' {
			if n, err := strconv.ParseUint(p[i+2:i+4], 16, 8); err == nil {
				b.WriteByte(byte(n))
				i += 3
				continue
			}
		}
		b.WriteByte(p[i])
	}
	return b.String()
}

// diffLine keeps a line's text as git wrote it, tabs, trailing whitespace and
// a CR before the LF included. JSON can only carry valid UTF-8, so a line
// that is not keeps its bytes in Raw and shows each invalid byte as U+FFFD
// in Text.
func diffLine(text string) Line {
	if utf8.ValidString(text) {
		return Line{Text: text}
	}
	return Line{Text: strings.ToValidUTF8(text, "\uFFFD"), Raw: []byte(text)}
}

// mergeTypeChanges folds files that share a path into the first one. Git
// writes a path whose type changed (a file replaced by a symlink, or the
// reverse) as two blocks, the old entry deleted and the new one added; they
// become one file with status typechanged that carries the hunks of both.
// Any other repeat of a path keeps the first block's status.
func mergeTypeChanges(files []File) []File {
	out := make([]File, 0, len(files))
	at := map[string]int{}
	for _, f := range files {
		i, seen := at[f.Path]
		if !seen {
			at[f.Path] = len(out)
			out = append(out, f)
			continue
		}
		m := &out[i]
		if m.Status == "deleted" && f.Status == "added" || m.Status == "added" && f.Status == "deleted" {
			m.Status = "typechanged"
		}
		m.Hunks = append(m.Hunks, f.Hunks...)
		// One block states the old mode, the other the new one.
		if m.OldMode == "" {
			m.OldMode = f.OldMode
		}
		if f.NewMode != "" {
			m.NewMode = f.NewMode
		}
		if f.Binary {
			m.Binary = true
			if m.OldBlob == "" {
				m.OldBlob = f.OldBlob
			}
			m.NewBlob = f.NewBlob
		}
	}
	return out
}

// splitHeader returns the old and new paths named by a `diff --git` header
// (the text after "diff --git "), without their a/ and b/ prefixes. Either
// name may be quoted. Two unquoted names can only be split when they are
// equal (`a/P b/P`); a renamed file's paths come from its rename lines.
func splitHeader(s string) (oldPath, newPath string, ok bool) {
	var a, b string
	switch {
	case strings.HasPrefix(s, `"`):
		end := closingQuote(s)
		if end < 0 || !strings.HasPrefix(s[end+1:], " ") {
			return "", "", false
		}
		a, b = s[:end+1], s[end+2:]
	case strings.HasSuffix(s, `"`):
		// An unquoted name holds no quote, so the first ` "` starts the
		// quoted second name.
		i := strings.Index(s, ` "`)
		if i < 0 {
			return "", "", false
		}
		a, b = s[:i], s[i+1:]
	default:
		n := (len(s) - 1) / 2
		if len(s)%2 == 0 || s[n] != ' ' || !strings.HasPrefix(s, "a/") || s[n+1:n+3] != "b/" || s[2:n] != s[n+3:] {
			return "", "", false
		}
		a, b = s[:n], s[n+1:]
	}
	a, okA := unquote(a)
	b, okB := unquote(b)
	if !okA || !okB || !strings.HasPrefix(a, "a/") || !strings.HasPrefix(b, "b/") {
		return "", "", false
	}
	return a[2:], b[2:], true
}

// sidePath reads the path of a `---` or `+++` line (the text after the
// marker): prefix stripped, false for /dev/null. Git ends an unquoted name
// that holds a space with a tab.
func sidePath(s, prefix string) (string, bool) {
	if !strings.HasPrefix(s, `"`) {
		s = strings.TrimSuffix(s, "\t")
	}
	p, ok := unquote(s)
	if !ok || !strings.HasPrefix(p, prefix) {
		return "", false
	}
	return p[len(prefix):], true
}

// unquote undoes git's C-style quoting (`"a/caf\303\251"`); a name that is
// not quoted is returned as is. Bytes between the quotes that are not
// escaped are kept as they are, valid UTF-8 or not.
func unquote(s string) (string, bool) {
	if !strings.HasPrefix(s, `"`) {
		return s, true
	}
	if closingQuote(s) != len(s)-1 {
		return "", false
	}
	var b strings.Builder
	for i := 1; i < len(s)-1; i++ {
		if s[i] != '\\' {
			b.WriteByte(s[i])
			continue
		}
		i++
		if c, ok := cEscapes[s[i]]; ok {
			b.WriteByte(c)
			continue
		}
		n, err := strconv.ParseUint(s[i:min(i+3, len(s)-1)], 8, 8)
		if err != nil || i+3 > len(s)-1 {
			return "", false
		}
		b.WriteByte(byte(n))
		i += 2
	}
	return b.String(), true
}

// cEscapes are the one-letter escapes git's C-style quoting writes.
var cEscapes = map[byte]byte{'a': '\a', 'b': '\b', 't': '\t', 'n': '\n', 'v': '\v', 'f': '\f', 'r': '\r', '"': '"', '\\': '\\'}

// closingQuote returns the index of the quote that closes the quoted name
// s starts with, or -1.
func closingQuote(s string) int {
	for i := 1; i < len(s); i++ {
		switch s[i] {
		case '\\':
			i++
		case '"':
			return i
		}
	}
	return -1
}
