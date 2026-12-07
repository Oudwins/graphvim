package prs

import "testing"

func TestMatchesRepo(t *testing.T) {
	cases := []struct {
		url         string
		github, any bool
	}{
		{"git@github.com:acme/widgets.git", true, true},
		{"https://github.com/acme/widgets", true, true},
		{"https://github.com/Acme/Widgets.git", true, true},
		{"ssh://git@github.com/acme/widgets.git", true, true},
		{"https://user@github.com/acme/widgets.git", true, true},
		{"git@GitHub.com:acme/widgets.git", true, true},
		{"https://GITHUB.COM/acme/widgets", true, true},
		{"github.com:acme/widgets.git", true, true},
		// A host that only ends in github.com, or starts with it, or a
		// github.com path on another host, is another host.
		{"https://not-github.com/acme/widgets.git", false, true},
		{"git@not-github.com:acme/widgets.git", false, true},
		{"https://github.com.evil.example/acme/widgets.git", false, true},
		{"https://evil.example/github.com/acme/widgets.git", false, true},
		{"https://github.com/acme/widgets-fork.git", false, false},
		{"https://github.com/other/widgets.git", false, false},
		// Another host: only the second pass, after github.com remotes and
		// before the public URL, takes it.
		{"git@gh-work:acme/widgets.git", false, true},
		{"ssh://git@ssh.github.com:443/acme/widgets.git", false, true},
		{"https://gitlab.com/acme/widgets.git", false, true},
		{"git@gh-work:acme/widgets-fork.git", false, false},
		{"git@gh-work:other/widgets.git", false, false},
	}
	for _, c := range cases {
		if got := matchesRepo(githubRemote, c.url, "acme", "widgets"); got != c.github {
			t.Errorf("github %q = %v, want %v", c.url, got, c.github)
		}
		if got := matchesRepo(anyRemote, c.url, "acme", "widgets"); got != c.any {
			t.Errorf("any %q = %v, want %v", c.url, got, c.any)
		}
	}
}
