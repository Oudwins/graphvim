// Package git reads a PR's diff and file contents from a local checkout.
package git

// File is one changed file. Hunks holds hunk ids in diff order. OldBlob and
// NewBlob are a binary file's blob ids from its index line (all zeros on the
// side where it does not exist), the only thing that tells two versions of
// it apart; they are empty for text files. OldMode and NewMode are the
// file's octal modes ("100644", "100755", "120000" for a symlink, "160000"
// for a submodule) where the diff states them, empty on a side where the
// file does not exist.
type File struct {
	Path    string   `json:"path"`
	OldPath string   `json:"oldPath"`
	Status  string   `json:"status"` // added, deleted, modified, renamed, copied, typechanged
	Binary  bool     `json:"binary"`
	OldBlob string   `json:"oldBlob,omitempty"`
	NewBlob string   `json:"newBlob,omitempty"`
	OldMode string   `json:"oldMode,omitempty"`
	NewMode string   `json:"newMode,omitempty"`
	Hunks   []string `json:"hunks"`
}

// Line is one diff line. O and N are the old and new file line numbers.
// NoNewline marks the last line of a side that has no newline at its end
// (git's "\ No newline at end of file" after it). Raw is the line's bytes
// when they are not valid UTF-8 (base64 in JSON); Text then shows each
// invalid byte as U+FFFD.
type Line struct {
	T         string `json:"t"` // "+", "-" or " "
	O         *int   `json:"o,omitempty"`
	N         *int   `json:"n,omitempty"`
	Text      string `json:"text"`
	NoNewline bool   `json:"noNewline,omitempty"`
	Raw       []byte `json:"raw,omitempty"`
}

// Hunk is one diff hunk. Parse numbers ids h1, h2, ... in diff order; prs
// then renumbers them so an unchanged hunk keeps its id across prepares.
type Hunk struct {
	ID      string `json:"id"`
	Path    string `json:"path"`
	Header  string `json:"header"`
	Context string `json:"context"`
	Lines   []Line `json:"lines"`
}
