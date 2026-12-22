// Package paths holds every on-disk location the daemon writes to, plus the
// default listen address, so the rest of the code never builds its own.
package paths

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const DefaultAddr = "127.0.0.1:4222"

// PR identifies a pull request by its GitHub coordinates. github.PR is an
// alias of this type. Owner and repo are lower case (see NewPR), so one PR
// has one key in every map and one cache folder however it was typed. It is
// the PR's key: every route, link and saved page state is built from it,
// never from GitHub's current spelling, which differs from it when the
// repository was renamed or transferred.
type PR struct {
	Owner  string `json:"owner"`
	Repo   string `json:"repo"`
	Number int    `json:"number"`
}

// NewPR is the one way to make a PR from coordinates a user, a URL or gh
// gave: GitHub matches owner and repository names in any letter case.
func NewPR(owner, repo string, number int) PR {
	return PR{Owner: strings.ToLower(owner), Repo: strings.ToLower(repo), Number: number}
}

// Root returns the cache root. XDG_CACHE_HOME wins if set, else ~/.cache.
// Falls back to .cache under the working directory if the home dir cannot
// be read, which is unusual but keeps callers off panic paths.
func Root() string {
	if x := os.Getenv("XDG_CACHE_HOME"); x != "" {
		return filepath.Join(x, "graphvim")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return filepath.Join(".cache", "graphvim")
	}
	return filepath.Join(home, ".cache", "graphvim")
}

// PRDir returns the per-PR directory under root.
func PRDir(root string, pr PR) string {
	return filepath.Join(root, pr.Owner, pr.Repo, strconv.Itoa(pr.Number))
}

// Snapshot returns the per-PR snapshot cache file.
func Snapshot(root string, pr PR) string {
	return filepath.Join(PRDir(root, pr), "snapshot.json")
}

// Media is the folder of the images and videos the PR's tabs and chat show.
func Media(root string, pr PR) string {
	return filepath.Join(PRDir(root, pr), "media")
}

// DaemonLog is where a daemon started in the background by the CLI writes
// its output.
func DaemonLog(root string) string {
	return filepath.Join(root, "daemon.log")
}

// Inbox is the inbox's own store: snoozes, when each PR was last looked at
// and which woke from a snooze. It sits beside the PR folders, which are
// three levels deep, under a name no GitHub owner can have.
func Inbox(root string) string {
	return filepath.Join(root, "inbox.json")
}

// InboxRead is the inbox's last good read of GitHub, kept so that a daemon
// started again answers the inbox at once.
func InboxRead(root string) string {
	return filepath.Join(root, "inbox-read.json")
}

// Outbox is the daemon's queue of writes to GitHub (see the outbox
// package): every PR's in one file beside the PR folders.
func Outbox(root string) string {
	return filepath.Join(root, "outbox.json")
}

// Config is the user's config file: $XDG_CONFIG_HOME/graphvim/config.json,
// else ~/.config/graphvim/config.json on every OS (not os.UserConfigDir,
// which is ~/Library/Application Support on macOS). Like Root, it falls
// back to the working directory when the home dir cannot be read.
func Config() string {
	if x := os.Getenv("XDG_CONFIG_HOME"); x != "" {
		return filepath.Join(x, "graphvim", "config.json")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return filepath.Join(".config", "graphvim", "config.json")
	}
	return filepath.Join(home, ".config", "graphvim", "config.json")
}
