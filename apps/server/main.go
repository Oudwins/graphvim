// Command graphvim is both the PR review daemon (`graphvim serve`) and the
// CLI agents use to prepare and write review docs.
package main

import (
	"os"

	"github.com/Oudwins/graphvim/apps/server/internal/cli"
)

func main() {
	os.Exit(cli.Run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}
