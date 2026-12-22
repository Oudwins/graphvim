// Package cli is the graphvim command line: `serve` runs the daemon, every
// other command talks to it over HTTP and starts it in the background when
// it is not running.
package cli

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// Version is set at build time with
// -ldflags "-X github.com/Oudwins/graphvim/apps/server/internal/cli.Version=..."
var Version = "dev"

// app is one CLI invocation. The function fields are swapped in tests.
type app struct {
	stdin          io.Reader
	stdout, stderr io.Writer
	addr           string
	client         *client

	startDaemon func(addr string) error
	repoOf      func(ctx context.Context, dir string) (owner, repo string, err error)
	getwd       func() (string, error)
}

// command is one entry of the command table. setup defines the command's
// flags on fs and returns the function to run with the positional args.
type command struct {
	name    string
	args    string
	summary string
	setup   func(fs *flag.FlagSet) func(a *app, pos []string) error
}

var commands []command

func init() {
	commands = []command{
		{"serve", "", "Run the daemon in the foreground (HTTP API, web UI, GitHub polling).", setupServe},
		{"prepare", "<pr>", "Read the PR from GitHub and diff it in a local checkout; print the page URL and every hunk.", setupPrepare},
		{"show", "<pr>", "Print the doc: tabs, blocks and validation issues. --tab prints one tab's JSON.", setupShow},
		{"diff", "<pr> [hunk...]", "Print hunks with old and new line numbers (all hunks when none is given).", setupDiff},
		{"tab put", "<pr> <file|->", "Create or replace a tab from a JSON file {$schema, id, title, blocks, position?} (position: index among written tabs; left out, a replaced tab stays put, a new one goes last); clears its stale mark.", setupTabPut},
		{"tab rm", "<pr> <tab>", "Remove a tab.", setupTabRm},
		{"block put", "<pr> <tab> <file|->", "Insert a block into a tab, or replace the block with the same id. Keeps the tab's stale mark.", setupBlockPut},
		{"block mv", "<pr> <tab> <block> <to-tab>", "Move a block to the top level of a tab (possibly the same one). Keeps the stale marks.", setupBlockMv},
		{"block rm", "<pr> <tab> <block>", "Remove a block. Keeps the tab's stale mark.", setupBlockRm},
		{"media put", "<pr> <file>", "Keep an image or video for the PR's page; print the markdown that shows it in a tab or the chat.", setupMediaPut},
		{"recipe", "[name]", "List the tab recipes, or print one.", setupRecipe},
		{"guide", "[type]", "List the block types, or print one's guide and JSON Schema.", setupGuide},
		{"schema", "[name]", "List the JSON Schemas of the tab and block files, or print one.", setupSchema},
		{"url", "<pr>", "Print the page URL for a PR.", setupURL},
		{"version", "", "Print the version.", setupVersion},
		{"skill install", "", "Write the pr-review-doc skill into an agent's skills directory.", setupSkillInstall},
		{"mcp", "", "The agent chat's graphvim tools as an MCP server on stdio; the daemon runs it for the agent.", setupMCP},
	}
}

// usageError makes Run print the command's usage and exit 2.
type usageError string

func (e usageError) Error() string { return string(e) }

// Run executes the CLI and returns the exit code.
func Run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	a := &app{
		stdin: stdin, stdout: stdout, stderr: stderr,
		startDaemon: startDaemon,
		repoOf:      github.RepoOf,
		getwd:       os.Getwd,
	}
	return a.run(args)
}

func (a *app) run(args []string) int {
	a.addr = os.Getenv("GRAPHVIM_ADDR")
	if a.addr == "" {
		a.addr = paths.DefaultAddr
	}
	global := flag.NewFlagSet("graphvim", flag.ContinueOnError)
	global.SetOutput(io.Discard)
	global.StringVar(&a.addr, "addr", a.addr, "")
	if err := global.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			a.usage(a.stdout)
			return 0
		}
		a.usage(a.stderr)
		return 2
	}
	args = global.Args()
	if len(args) == 0 || args[0] == "help" {
		a.usage(a.stdout)
		return 0
	}
	cmd, rest := lookup(args)
	if cmd == nil {
		fmt.Fprintf(a.stderr, "graphvim: unknown command %q\n\n", strings.Join(args, " "))
		a.usage(a.stderr)
		return 2
	}
	fs := flag.NewFlagSet("graphvim "+cmd.name, flag.ContinueOnError)
	fs.SetOutput(a.stderr)
	fs.StringVar(&a.addr, "addr", a.addr, "daemon address (env GRAPHVIM_ADDR)")
	// The flag package prints a parse error and calls Usage; the usage is
	// printed below instead, on stdout for -h and on stderr after an error.
	fs.Usage = func() {}
	usage := func(w io.Writer) {
		fmt.Fprintf(w, "usage: graphvim %s [flags] %s\n\n%s\n\nflags:\n", cmd.name, cmd.args, cmd.summary)
		fs.SetOutput(w)
		fs.PrintDefaults()
	}
	fn := cmd.setup(fs)
	pos, err := parseInterspersed(fs, rest)
	if errors.Is(err, flag.ErrHelp) {
		usage(a.stdout)
		return 0
	}
	if err != nil {
		usage(a.stderr)
		return 2
	}
	err = fn(a, pos)
	var ue usageError
	var ie issuesError
	switch {
	case err == nil:
		return 0
	case errors.As(err, &ue):
		fmt.Fprintf(a.stderr, "graphvim %s: %s\n\n", cmd.name, ue)
		usage(a.stderr)
		return 2
	case errors.As(err, &ie):
		for _, iss := range ie {
			fmt.Fprintln(a.stderr, printable(iss.Error()))
		}
		return 1
	default:
		fmt.Fprintf(a.stderr, "graphvim %s: %s\n", cmd.name, printable(err.Error()))
		return 1
	}
}

// lookup finds the command for args, preferring two-word names.
func lookup(args []string) (*command, []string) {
	if len(args) >= 2 {
		for i := range commands {
			if commands[i].name == args[0]+" "+args[1] {
				return &commands[i], args[2:]
			}
		}
	}
	for i := range commands {
		if commands[i].name == args[0] {
			return &commands[i], args[1:]
		}
	}
	return nil, nil
}

// parseInterspersed parses flags anywhere among the positional arguments,
// so `graphvim block put <pr> <tab> f.json --position 0` works. Every
// argument after `--` is positional.
func parseInterspersed(fs *flag.FlagSet, args []string) ([]string, error) {
	var pos []string
	for {
		if err := fs.Parse(args); err != nil {
			return nil, err
		}
		rest := fs.Args()
		// Parse stopped at "--": everything after it is positional.
		if n := len(args) - len(rest); n > 0 && args[n-1] == "--" {
			return append(pos, rest...), nil
		}
		args = rest
		if len(args) == 0 {
			return pos, nil
		}
		pos = append(pos, args[0])
		args = args[1:]
	}
}

func (a *app) usage(w io.Writer) {
	fmt.Fprint(w, `graphvim prepares PR review docs: an agent writes tabs of typed blocks through
this CLI, a human reviews them in the web page with live GitHub threads.

usage: graphvim [--addr host:port] <command> [flags] [args]

commands:
`)
	for _, c := range commands {
		fmt.Fprintf(w, "  %-36s %s\n", strings.TrimSpace(c.name+" "+c.args), c.summary)
	}
	fmt.Fprintf(w, `
<pr> is a PR URL (https://github.com/owner/repo/pull/123), owner/repo#123, or a
number: prepare resolves a number against --repo with gh, other commands match
it against the PRs the daemon has a base for (prepared, or opened in the page).

Every command except serve starts the daemon in the background when it is not
running (log: %s).

environment:
  GRAPHVIM_ADDR    daemon address (default %s); --addr overrides it
  XDG_CACHE_HOME   cache root is $XDG_CACHE_HOME/graphvim (default ~/.cache/graphvim)

Run 'graphvim <command> -h' for a command's flags.
`, paths.DaemonLog(paths.Root()), paths.DefaultAddr)
}

func want(pos []string, n int, names string) error {
	if len(pos) != n {
		return usageError(fmt.Sprintf("want %s, got %d argument(s)", names, len(pos)))
	}
	return nil
}
