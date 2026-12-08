package inbox

import (
	"context"
	"log"
	"slices"
	"sync"

	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// PrefetchParallel is how many PRs the inbox prepares at once.
const PrefetchParallel = 3

// job is one PR to prepare, with its head commit and base branch as the
// inbox's read of GitHub has them.
type job struct {
	pr         paths.PR
	head, base string
}

// prefetcher prepares every PR of the inbox's latest good read of GitHub
// (Docs.Prefetch), so its page opens from the store: PrefetchParallel at a
// time, in the order the inbox shows them, each bounded by FetchTimeout, all
// ending with ctx. Each read replaces the PRs still waiting; a PR being
// prepared is not queued again. Docs.Prefetch costs nothing for a PR whose
// stored head and base branch are the read's, so only new and moved PRs
// read GitHub, and one that failed is tried again at the next read. A PR the
// page opens or warms builds through the document route at once, outside
// this queue, and its preparing here then finds it stored; two preparations
// of one PR take turns on the PR's lock (prs.Stores), the second reading no
// GitHub.
type prefetcher struct {
	ctx  context.Context
	docs Docs
	// parallel is PrefetchParallel; tests lower it.
	parallel int

	mu      sync.Mutex
	pending []job
	running map[paths.PR]bool
	workers int
	// wg counts the workers, so tests can wait for them.
	wg sync.WaitGroup
}

// queue replaces the PRs waiting with list, but those being prepared, and
// starts the workers they need.
func (q *prefetcher) queue(list []job) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.pending = slices.DeleteFunc(list, func(w job) bool { return q.running[w.pr] })
	for q.workers < q.parallel && q.workers < len(q.pending) {
		q.workers++
		q.wg.Add(1)
		go q.work()
	}
}

func (q *prefetcher) work() {
	defer q.wg.Done()
	for {
		q.mu.Lock()
		if len(q.pending) == 0 || q.ctx.Err() != nil {
			q.workers--
			q.mu.Unlock()
			return
		}
		w := q.pending[0]
		q.pending = q.pending[1:]
		q.running[w.pr] = true
		q.mu.Unlock()
		ctx, cancel := context.WithTimeout(q.ctx, FetchTimeout)
		err := q.docs.Prefetch(ctx, w.pr, w.head, w.base)
		cancel()
		if err != nil && q.ctx.Err() == nil {
			log.Printf("inbox: prepare %s/%s#%d: %v", w.pr.Owner, w.pr.Repo, w.pr.Number, err)
		}
		q.mu.Lock()
		delete(q.running, w.pr)
		q.mu.Unlock()
	}
}

// prepare queues the PRs of gh in the order the inbox shows them, snoozed
// last, leaving out those in no group. It reads the store and writes
// nothing, so preparing changes nothing the inbox shows.
func (s *Service) prepare(gh *github.Inbox) {
	heads := map[paths.PR]github.InboxPR{}
	groups := map[string][]PR{}
	snoozed := []PR{}
	s.mu.Lock()
	if err := s.load(); err != nil {
		s.mu.Unlock()
		log.Printf("inbox: prepare the PRs: %v", err)
		return
	}
	c, _ := LoadConfig(s.config)
	for _, p := range gh.PRs {
		pr := build(p, gh.Viewer.Login, "", c).pr
		heads[pr.Key] = p
		if r := s.record(pr.Key, false); r != nil {
			pr.Woke = r.Woke
			if r.Snooze != nil {
				pr.Snooze = r.Snooze.out()
			}
		}
		switch {
		case pr.Group == "":
		case pr.Snooze != nil:
			snoozed = append(snoozed, pr)
		default:
			groups[pr.Group] = append(groups[pr.Group], pr)
		}
	}
	s.mu.Unlock()
	list := []job{}
	for _, g := range arrange(c.Sections, groups, snoozed) {
		for _, pr := range g.PRs {
			list = append(list, job{pr.Key, heads[pr.Key].HeadRefOid, heads[pr.Key].BaseRefName})
		}
	}
	for _, pr := range snoozed {
		list = append(list, job{pr.Key, heads[pr.Key].HeadRefOid, heads[pr.Key].BaseRefName})
	}
	s.prefetch.queue(list)
}

// Prefetch queues the PRs of the read New started from, if any, so a
// daemon started again prepares them before any page reads the inbox. The
// daemon calls it once the hooks of the stores it prepares through are set.
func (s *Service) Prefetch() {
	s.mu.Lock()
	gh := s.last
	s.mu.Unlock()
	if gh != nil {
		s.prepare(gh)
	}
}
