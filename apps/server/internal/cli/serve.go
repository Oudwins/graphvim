package cli

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/agents"
	"github.com/Oudwins/graphvim/apps/server/internal/api"
	"github.com/Oudwins/graphvim/apps/server/internal/assets"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/httpd"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
	"github.com/Oudwins/graphvim/apps/server/internal/outbox"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
	"github.com/Oudwins/graphvim/apps/server/internal/watch"
)

// newHandler builds the daemon's whole HTTP handler for a listener on port,
// and starts sending the outbox's writes.
func newHandler(port string, w *watch.Manager, stores *prs.Stores, in *inbox.Service, ag *agents.Manager, ob *outbox.Outbox) http.Handler {
	mux := http.NewServeMux()
	deps := api.Deps{Watch: w, Registry: stores, PRs: stores, Inbox: in, Agents: ag, Outbox: ob, Version: Version}
	api.Register(mux, deps)
	w.AfterRefresh = api.RefreshBase(deps)
	stores.Announce = api.Announce(deps)
	stores.AnnounceCheckout = api.AnnounceCheckout(deps)
	api.StartOutbox(deps)
	mux.Handle("/api/", http.NotFoundHandler())
	mux.Handle("/", assets.Handler())
	return httpd.Guard(httpd.AllowedHostsForPort(port), mux)
}

func setupServe(fs *flag.FlagSet) func(*app, []string) error {
	return func(a *app, pos []string) error {
		if err := want(pos, 0, "no arguments"); err != nil {
			return err
		}
		host, port, err := net.SplitHostPort(a.addr)
		if err != nil {
			return usageError(err.Error())
		}
		if host != "127.0.0.1" && host != "localhost" {
			return usageError("the daemon only listens on loopback: use 127.0.0.1:<port> or localhost:<port>")
		}
		root := paths.Root()
		w := watch.New(func(pr github.PR) string { return paths.Snapshot(root, pr) })
		stores := prs.New(root, prs.DefaultGitHub())
		ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
		defer stop()
		in := inbox.New(ctx, paths.Inbox(root), paths.InboxRead(root), paths.Config(), github.FetchInbox, stores)
		// A PR's page and the inbox show one read of the PR.
		stores.Saw = in.Saw
		ob, err := outbox.Open(ctx, paths.Outbox(root))
		if err != nil {
			return err
		}
		ln, err := net.Listen("tcp", a.addr)
		if err != nil {
			return err
		}
		// With port 0 the system picks one: the guard and the printed
		// address need the port bound.
		port = strconv.Itoa(ln.Addr().(*net.TCPAddr).Port)
		addr := net.JoinHostPort(host, port)
		ag := newAgents(root, addr, stores)
		defer ag.Close()
		srv := &http.Server{Handler: newHandler(port, w, stores, in, ag, ob), ReadHeaderTimeout: 10 * time.Second}
		in.Prefetch()
		go w.Poll(ctx)
		go stores.Provision(ctx)
		go sweepWorktrees(ctx, stores, ag)
		go func() {
			<-ctx.Done()
			shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			srv.Shutdown(shutdown)
		}()
		log.Printf("graphvim %s serving http://%s (cache %s)", Version, addr, root)
		fmt.Fprintf(a.stdout, "http://%s\n", addr)
		if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
}

// sweepEvery is how often the daemon looks for merged or closed PRs whose
// agent worktree can go.
const sweepEvery = 10 * time.Minute

// sweepWorktrees removes the agent worktrees of merged and closed PRs, now
// and every sweepEvery until ctx ends.
func sweepWorktrees(ctx context.Context, stores *prs.Stores, ag *agents.Manager) {
	for {
		stores.SweepWorktrees(ctx, ag.Release)
		select {
		case <-ctx.Done():
			return
		case <-time.After(sweepEvery):
		}
	}
}

// newAgents is the daemon's chat manager: each PR's chat beside its doc,
// the harnesses the config file names, the agent working in the PR's
// review worktree, and this binary's `mcp` command as the agent's graphvim
// tools, reaching the daemon on addr.
func newAgents(root, addr string, stores *prs.Stores) *agents.Manager {
	return &agents.Manager{
		Dir:        func(pr paths.PR) string { return paths.PRDir(root, pr) },
		Config:     func() (agents.Config, error) { return agents.LoadConfig(paths.Config()) },
		NewHarness: func(name string, h agents.HarnessConfig) agents.Harness { return newHarness(name, h) },
		Workdir:    stores.Worktree,
		MCP: func(pr paths.PR, token string) agents.MCPServer {
			exe, err := os.Executable()
			if err != nil {
				exe = "graphvim"
			}
			return agents.MCPServer{
				Name:    "graphvim",
				Command: exe,
				Args:    []string{"mcp"},
				Env: map[string]string{
					"GRAPHVIM_ADDR":       addr,
					"GRAPHVIM_PR":         fmt.Sprintf("%s/%s#%d", pr.Owner, pr.Repo, pr.Number),
					"GRAPHVIM_CHAT_TOKEN": token,
				},
			}
		},
	}
}
