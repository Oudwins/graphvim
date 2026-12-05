package catalog

import (
	z "github.com/Oudwins/zog"
)

// Ref is a reference to code inside a diff hunk. Lines are [start, end] by
// new-file line number, falling back to old-file numbers for pure deletions.
// Empty Lines means the whole hunk.
type Ref struct {
	Hunk  string `json:"hunk"`
	Lines []int  `json:"lines,omitempty"`
}

// Code is a union of ref and excerpt. Exactly one of Hunk or Path is set.
type Code struct {
	Hunk  string `json:"hunk,omitempty"`
	Path  string `json:"path,omitempty"`
	Lines []int  `json:"lines,omitempty"`
	Side  string `json:"side,omitempty"`
}

// IsRef reports whether this Code is a hunk reference.
func (c Code) IsRef() bool { return c.Hunk != "" }

// IsExcerpt reports whether this Code is a file excerpt.
func (c Code) IsExcerpt() bool { return c.Path != "" }

// Enums carried across blocks.
var (
	Severities   = []string{"high", "medium", "low"}
	ChangedKinds = []string{"added", "modified", "removed", "unchanged"}
)

// Common Zog pieces. Keep them here so every block uses the same shape.
func TextSchema() *z.StringSchema[string] {
	return z.String().Required().Min(1)
}

func MarkdownSchema() *z.StringSchema[string] {
	return z.String().Required().Min(1)
}

// OptionalMarkdown returns a string schema that accepts the empty string
// (treated as absent) or a non-empty one. We match the Go field type:
// optional fields are plain strings, not pointers, so the TS generator sees
// `string` consistently.
func OptionalMarkdown() *z.StringSchema[string] {
	return z.String()
}

func RefSchema() *z.StructSchema {
	return z.Struct(z.Shape{
		"hunk":  TextSchema(),
		"lines": z.Slice(z.Int()),
	})
}

func CodeSchema() *z.StructSchema {
	// We model ref|excerpt as a single struct with optional fields, since
	// Zog unions need a single destination type. The CheckFunc enforces
	// "exactly one of hunk or path".
	return z.Struct(z.Shape{
		"hunk":  z.String(),
		"path":  z.String(),
		"lines": z.Slice(z.Int()),
		"side":  stringEnum(string(SideHead), string(SideBase)).Default(string(SideHead)),
	})
}

func stringEnum(values ...string) *z.StringSchema[string] {
	return z.String().OneOf(values)
}

// SeveritySchema matches the "high | medium | low" enum.
func SeveritySchema() *z.StringSchema[string] {
	return stringEnum(Severities...).Required()
}

// ChangedSchema matches the "added | modified | removed | unchanged" enum.
func ChangedSchema() *z.StringSchema[string] {
	return stringEnum(ChangedKinds...).Required()
}

// SideSchema matches the "head | base" enum, defaulting to head.
func SideSchema() *z.StringSchema[string] {
	return stringEnum(string(SideHead), string(SideBase)).Default(string(SideHead))
}

// HunkIDSchema is just a string; existence is checked cross-field.
func HunkIDSchema() *z.StringSchema[string] {
	return TextSchema()
}
