// Package atomicfile replaces files so a reader, or the next start after a
// crash, sees either the old content or the new, never part of it.
package atomicfile

import (
	"os"
	"path/filepath"
)

// Write replaces path with data. It creates the parent directory when
// missing (private to the user: the cache holds PR content), writes a
// sibling temp file, fsyncs it and renames it over path.
func Write(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, path)
}
