package paths

import (
	"path/filepath"
	"testing"
)

func TestRootUsesXDG(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", "/tmp/xdg")
	if got, want := Root(), filepath.Join("/tmp/xdg", "graphvim"); got != want {
		t.Fatalf("Root = %q, want %q", got, want)
	}
}

func TestRootFallsBackToHome(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", "")
	t.Setenv("HOME", "/tmp/home")
	if got, want := Root(), "/tmp/home/.cache/graphvim"; got != want {
		t.Fatalf("Root = %q, want %q", got, want)
	}
}

func TestPRDir(t *testing.T) {
	pr := PR{Owner: "acme", Repo: "widgets", Number: 42}
	if got, want := PRDir("/root", pr), "/root/acme/widgets/42"; got != want {
		t.Fatalf("PRDir = %q, want %q", got, want)
	}
}

func TestSnapshot(t *testing.T) {
	pr := PR{Owner: "acme", Repo: "widgets", Number: 42}
	if got, want := Snapshot("/root", pr), "/root/acme/widgets/42/snapshot.json"; got != want {
		t.Fatalf("Snapshot = %q, want %q", got, want)
	}
}
