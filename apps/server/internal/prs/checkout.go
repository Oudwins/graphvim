package prs

import (
	"context"
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/atomicfile"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// The states of a PR's checkout (see Checkout).
const (
	// CheckoutNone: nothing was tried yet.
	CheckoutNone = "none"
	// CheckoutQueued: waiting for the PRs provisioned before it.
	CheckoutQueued = "queued"
	// CheckoutCloning: the daemon is cloning the repository.
	CheckoutCloning = "cloning"
	// CheckoutFetching: fetching the PR's commits, building its base
	// through the checkout and making its worktree.
	CheckoutFetching = "fetching"
	// CheckoutReady: the worktree is at Head and the base was built through
	// the checkout.
	CheckoutReady = "ready"
	// CheckoutFailed: the clone, the fetch or the worktree failed, as Error
	// says.
	CheckoutFailed = "failed"
	// CheckoutRemoved: the worktree went with the PR merged or closed.
	CheckoutRemoved = "removed"
)

// Checkout is how far the daemon got making pr's checkout: a checkout of
// its repository (see repoFor) its base is built through, and the agent's
// worktree in it at Head, the PR's head the state is about. It is kept in
// the PR's folder (checkout.json) and told to AnnounceCheckout at each
// change.
type Checkout struct {
	State string `json:"state"`
	Head  string `json:"head,omitempty"`
	Error string `json:"error,omitempty"`
}

func (s *Stores) checkoutFile(pr paths.PR) string {
	return filepath.Join(paths.PRDir(s.Root, pr), "checkout.json")
}

// Checkout returns pr's checkout status; CheckoutNone when none is kept.
func (s *Stores) Checkout(pr paths.PR) Checkout {
	c, _ := s.readCheckout(pr)
	return c
}

// readCheckout also says when the status was written.
func (s *Stores) readCheckout(pr paths.PR) (Checkout, time.Time) {
	f := s.checkoutFile(pr)
	var c Checkout
	raw, err := os.ReadFile(f)
	info, statErr := os.Stat(f)
	if err != nil || statErr != nil || json.Unmarshal(raw, &c) != nil || c.State == "" {
		return Checkout{State: CheckoutNone}, time.Time{}
	}
	return c, info.ModTime()
}

// setCheckout keeps c as pr's status and announces it, unless it is the
// one kept or pr has no base (its folder was deleted).
func (s *Stores) setCheckout(pr paths.PR, c Checkout) {
	s.status.Lock()
	defer s.status.Unlock()
	if !s.Has(pr) || s.Checkout(pr) == c {
		return
	}
	data, _ := json.Marshal(c)
	if err := atomicfile.Write(s.checkoutFile(pr), data); err != nil {
		log.Printf("checkout status %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
		return
	}
	if s.AnnounceCheckout != nil {
		s.AnnounceCheckout(pr, c)
	}
}

// provisionLater queues pr for Provision unless it is queued or being
// provisioned, has no base, or its status says it is done: ready at the
// base's head with the base built through a checkout, removed, or failed
// for this head less than checkoutRetry ago. first puts it, or moves it
// when it waits, at the front: a page is open on it.
func (s *Stores) provisionLater(pr paths.PR, first bool) {
	s.pending.Lock()
	queued := s.queued[pr]
	if queued && first {
		if i := slices.Index(s.queue, pr); i > 0 {
			s.queue = append([]paths.PR{pr}, slices.Delete(s.queue, i, i+1)...)
		}
	}
	s.pending.Unlock()
	if queued {
		return
	}
	e, release, err := s.acquire(pr)
	if err != nil {
		return
	}
	base, err := e.store.Base()
	release()
	if err != nil {
		return
	}
	c, at := s.readCheckout(pr)
	head := base.Pr.HeadOid
	switch {
	case c.State == CheckoutRemoved,
		c.State == CheckoutReady && c.Head == head && base.Pr.RepoDir != "",
		c.State == CheckoutFailed && c.Head == head && s.Now().Sub(at) < checkoutRetry:
		return
	}
	s.pending.Lock()
	if s.queued[pr] {
		s.pending.Unlock()
		return
	}
	s.queued[pr] = true
	s.pending.Unlock()
	// Said before Provision can take it, so it never says queued after.
	s.setCheckout(pr, Checkout{State: CheckoutQueued, Head: head})
	s.pending.Lock()
	if first {
		s.queue = append([]paths.PR{pr}, s.queue...)
	} else {
		s.queue = append(s.queue, pr)
	}
	s.pending.Unlock()
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// provisionAtOnce is how many PRs Provision works on at a time.
const provisionAtOnce = 4

// Provision provisions the queued PRs (see provision), up to
// provisionAtOnce at a time and each of another repository, in the order
// they were discovered, until ctx ends: the first PR whose repository has
// none being provisioned goes next, so one large clone holds back only the
// PRs of its repository.
func (s *Stores) Provision(ctx context.Context) {
	busy := map[string]bool{}
	done := make(chan paths.PR)
	running := 0
	for {
		s.pending.Lock()
		i := -1
		if running < provisionAtOnce && ctx.Err() == nil {
			i = slices.IndexFunc(s.queue, func(pr paths.PR) bool { return !busy[repoKey(pr)] })
		}
		var pr paths.PR
		if i >= 0 {
			pr = s.queue[i]
			s.queue = slices.Delete(s.queue, i, i+1)
		}
		s.pending.Unlock()
		if i >= 0 {
			running++
			busy[repoKey(pr)] = true
			go func() {
				if err := s.provision(ctx, pr); err != nil {
					log.Printf("provision %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
				}
				s.pending.Lock()
				delete(s.queued, pr)
				s.pending.Unlock()
				done <- pr
			}()
			continue
		}
		select {
		case <-ctx.Done():
			for ; running > 0; running-- {
				<-done
			}
			return
		case <-s.wake:
		case pr := <-done:
			running--
			delete(busy, repoKey(pr))
		}
	}
}

// provision gives pr a checkout as soon as it is discovered: it finds or
// clones one (see repoFor), builds the base through it when the stored one
// came from GitHub alone or from a checkout that is gone, and makes the
// worktree at the base's head. A PR with written tabs keeps its base, as
// Prefetch leaves it: only the checkout is set in it when it has none, so
// Refresh builds it through the checkout when the page refreshes.
func (s *Stores) provision(ctx context.Context, pr paths.PR) error {
	e, release, err := s.acquire(pr)
	if err != nil {
		return err
	}
	defer release()
	e.prepare.Lock()
	defer e.prepare.Unlock()
	base, err := e.store.Base()
	if err != nil {
		// Its folder was deleted meanwhile.
		return nil
	}
	d, err := e.store.Doc()
	if err != nil {
		return err
	}
	lock := s.repoLock(pr)
	lock.Lock()
	defer lock.Unlock()
	return s.checkout(ctx, e, pr, base, func(repo git.Repo) (doc.Base, error) {
		if base.Pr.RepoDir == repo.Dir && base.Pr.MergeBaseOid != "" {
			return base, nil
		}
		if len(d.Tabs) == 0 {
			b, _, err := s.prepare(ctx, e, pr, repo.Dir)
			return b, err
		}
		if base.Pr.RepoDir == repo.Dir {
			return base, nil
		}
		base.Pr.RepoDir = repo.Dir
		b, _, err := s.store(e, pr, base)
		return b, err
	})
}

// checkout makes pr's worktree at the head of the base build returns
// (base when build is nil) from repoFor's checkout, keeping pr's status
// as it goes. The caller holds e.prepare and pr's repoLock.
func (s *Stores) checkout(ctx context.Context, e *entry, pr paths.PR, base doc.Base, build func(git.Repo) (doc.Base, error)) error {
	dir := filepath.Join(paths.PRDir(s.Root, pr), "worktree")
	head := base.Pr.HeadOid
	repo, err := s.repoFor(ctx, pr, base.Pr.RepoDir, metaOf(base), func() {
		s.setCheckout(pr, Checkout{State: CheckoutCloning, Head: head})
	})
	if err == nil {
		// A worktree ready at this head is only reset: nothing to say.
		if c := s.Checkout(pr); c.State != CheckoutReady || c.Head != head {
			s.setCheckout(pr, Checkout{State: CheckoutFetching, Head: head})
		}
		if build != nil {
			base, err = build(repo)
			head = base.Pr.HeadOid
		}
	}
	if err == nil {
		err = ensureCommits(ctx, repo, pr, metaOf(base))
	}
	if err == nil {
		err = repo.Worktree(ctx, dir, head)
	}
	if err != nil {
		if ctx.Err() != nil {
			// The daemon stopped: the next one starts over.
			return err
		}
		s.setCheckout(pr, Checkout{State: CheckoutFailed, Head: head, Error: err.Error()})
		return err
	}
	s.setCheckout(pr, Checkout{State: CheckoutReady, Head: head})
	return nil
}
