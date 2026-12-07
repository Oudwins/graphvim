package cli

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/api"
	"github.com/Oudwins/graphvim/apps/server/internal/assets"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/httpd"
	"github.com/Oudwins/graphvim/apps/server/internal/inbox"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
	"github.com/Oudwins/graphvim/apps/server/internal/prs"
	"github.com/Oudwins/graphvim/apps/server/internal/watch"
)

// newHandler builds the daemon's whole HTTP handler for a listener on port.
func newHandler(port string, w *watch.Manager, stores *prs.Stores, in *inbox.Service) http.Handler {
	mux := http.NewServeMux()
	deps := api.Deps{Watch: w, Registry: stores, PRs: stores, Inbox: in, Version: Version}
	api.Register(mux, deps)
	w.AfterRefresh = api.RefreshBase(deps)
	stores.Announce = api.Announce(deps)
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
		ln, err := net.Listen("tcp", a.addr)
		if err != nil {
			return err
		}
		// With port 0 the system picks one: the guard and the printed
		// address need the port bound.
		port = strconv.Itoa(ln.Addr().(*net.TCPAddr).Port)
		addr := net.JoinHostPort(host, port)
		srv := &http.Server{Handler: newHandler(port, w, stores, in), ReadHeaderTimeout: 10 * time.Second}
		in.Prefetch()
		go w.Poll(ctx)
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
