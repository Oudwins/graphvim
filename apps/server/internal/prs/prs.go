// Package prs owns the prepared PRs on disk: one doc.Store per PR, the git
// source the store validates excerpts against, and Prepare, which turns a
// PR and a local checkout into the store's base.
package prs

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Oudwins/graphvim/apps/server/internal/catalog"
	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/git"
	"github.com/Oudwins/graphvim/apps/server/internal/github"
	"github.com/Oudwins/graphvim/apps/server/internal/paths"
)

// GitHub is the gh calls Prepare and the agent's worktree need; tests
// inject fakes. Diff returns GitHub's diff text of the PR, State its state
// (OPEN, CLOSED or MERGED), and Clone clones owner/repo into dir.
type GitHub struct {
	Metadata func(context.Context, paths.PR) (github.Metadata, error)
	Diff     func(context.Context, paths.PR) (string, error)
	State    func(context.Context, paths.PR) (string, error)
	Clone    func(ctx context.Context, owner, repo, dir string) error
}

// DefaultGitHub shells out to gh.
func DefaultGitHub() GitHub {
	return GitHub{Metadata: github.FetchMetadata, Diff: github.FetchDiff, State: github.FetchState, Clone: github.Clone}
}

// Stores keeps one doc.Store per PR under Root open while it is in use.
type Stores struct {
	Root   string
	GitHub GitHub
	// Now is the clock Refresh spaces checkout retries with; tests replace it.
	Now func() time.Time
	// Announce, when set, is told about every change to a PR's base or doc
	// with the snapshot right after it: diff is "" for a doc write, else how
	// the new base's diff compares to the previous one. err is set, and snap
	// empty, when a new base was stored but the snapshot after it could not
	// be read. It runs under the PR's events lock, so announcements leave in
	// the order the changes happened; it must not block.
	Announce func(pr paths.PR, snap doc.Snapshot, diff Diff, err error)
	// AnnounceCheckout, when set, is told every change to a PR's checkout
	// status (see Checkout), in order; it must not block.
	AnnounceCheckout func(pr paths.PR, c Checkout)
	// Saw, when set, is given every read of a PR from GitHub, as the inbox
	// lists it, and its state (OPEN, CLOSED or MERGED); it must not block.
	Saw func(pr paths.PR, row github.InboxPR, state string)

	mu   sync.Mutex
	open map[paths.PR]*entry
	// written holds what Written found of each PR's doc, kept while the
	// doc's file stays the same, guarded by mu.
	written map[paths.PR]writtenDoc
	// repos holds a lock per repository (see repoLock), guarded by mu.
	repos map[string]*sync.Mutex
	// status serialises each checkout status write with its announcement.
	status sync.Mutex
	// pending guards queue, the PRs waiting for Provision, and queued, the
	// PRs waiting or being provisioned; wake tells Provision of a new one.
	pending sync.Mutex
	queue   []paths.PR
	queued  map[paths.PR]bool
	wake    chan struct{}
}

type entry struct {
	store *doc.Store
	// users counts the operations running on the entry and its holders (see
	// Hold); it is guarded by Stores.mu. The entry, with its locks, leaves
	// Stores.open when it drops to zero, so a PR nobody uses keeps nothing in
	// memory and its next use reopens it from disk. No lock below is held
	// then, as only users take them.
	users int
	// prepare serialises Prepare calls for one PR.
	prepare sync.Mutex
	// events serialises each change to the store with its announcement
	// (see Stores.Announce). Taken after prepare when both are held.
	events sync.Mutex
	// failedAt is when Refresh last failed to build the base through the
	// checkout, and failedFor the live PR it tried; both are guarded by
	// prepare. They go with the entry, so after a time nobody held the PR its
	// next refresh may try the checkout at once.
	failedAt  time.Time
	failedFor github.Snapshot
}

func New(root string, gh GitHub) *Stores {
	return &Stores{Root: root, GitHub: gh, Now: time.Now, open: map[paths.PR]*entry{}, repos: map[string]*sync.Mutex{}, queued: map[paths.PR]bool{}, wake: make(chan struct{}, 1)}
}

// Has reports whether pr has a base (see doc.HasBase). It satisfies
// api.Registry.
func (s *Stores) Has(pr paths.PR) bool {
	return doc.HasBase(paths.PRDir(s.Root, pr))
}

// acquire returns pr's entry, opening it when no one uses it, and counts
// the caller as a user until it calls release.
func (s *Stores) acquire(pr paths.PR) (e *entry, release func(), err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.open[pr]
	if !ok {
		store, err := doc.Open(paths.PRDir(s.Root, pr), &source{cache: map[string][]string{}})
		if err != nil {
			return nil, nil, err
		}
		e = &entry{store: store}
		s.open[pr] = e
	}
	e.users++
	return e, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		e.users--
		if e.users == 0 {
			delete(s.open, pr)
		}
	}, nil
}

// Hold keeps pr's store open until release is called, so an open page
// does not make every refresh reopen it. When it cannot be opened, release
// does nothing and the next operation reports why.
func (s *Stores) Hold(pr paths.PR) (release func()) {
	_, release, err := s.acquire(pr)
	if err != nil {
		return func() {}
	}
	return release
}

// Snapshot returns pr's snapshot (see doc.Store.Snapshot).
func (s *Stores) Snapshot(pr paths.PR) (doc.Snapshot, error) {
	e, release, err := s.acquire(pr)
	if err != nil {
		return doc.Snapshot{}, err
	}
	defer release()
	return e.store.Snapshot()
}

// Write runs one doc mutation on pr's store and announces the resulting
// snapshot, as one step under the PR's events lock.
func (s *Stores) Write(pr paths.PR, fn func(*doc.Store) error) (doc.Snapshot, error) {
	e, release, err := s.acquire(pr)
	if err != nil {
		return doc.Snapshot{}, err
	}
	defer release()
	e.events.Lock()
	defer e.events.Unlock()
	if err := fn(e.store); err != nil {
		return doc.Snapshot{}, err
	}
	snap, err := e.store.Snapshot()
	if err != nil {
		return doc.Snapshot{}, err
	}
	s.announce(pr, snap, "", nil)
	return snap, nil
}

// WriteView writes patch over pr's view of generation (see
// doc.Store.PatchView) and runs then with the view written, as one step
// under the PR's events lock, so what then sends leaves in the order of the
// writes.
func (s *Stores) WriteView(pr paths.PR, generation string, patch doc.ViewState, then func(doc.View)) (doc.View, error) {
	e, release, err := s.acquire(pr)
	if err != nil {
		return doc.View{}, err
	}
	defer release()
	e.events.Lock()
	defer e.events.Unlock()
	v, err := e.store.PatchView(generation, patch)
	if err != nil {
		return doc.View{}, err
	}
	then(v)
	return v, nil
}

func (s *Stores) announce(pr paths.PR, snap doc.Snapshot, diff Diff, err error) {
	if s.Announce != nil {
		s.Announce(pr, snap, diff, err)
	}
}

// Written reports whether pr has written tabs and whether any of them is
// stale (see doc.Tab.Stale), for the inbox. A PR with no base has none.
func (s *Stores) Written(pr paths.PR) (written, stale bool, err error) {
	if !s.Has(pr) {
		return false, false, nil
	}
	// The inbox asks this for every PR it lists at every change: the doc is
	// read again only once its file changed, and alone, not with the base a
	// store opens with.
	dir := paths.PRDir(s.Root, pr)
	info, err := doc.DocInfo(dir)
	if errors.Is(err, os.ErrNotExist) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	s.mu.Lock()
	kept, ok := s.written[pr]
	s.mu.Unlock()
	if ok && kept.size == info.Size() && kept.mod.Equal(info.ModTime()) {
		return kept.written, kept.stale, nil
	}
	d, err := doc.ReadDoc(dir)
	if err != nil {
		return false, false, err
	}
	for _, t := range d.Tabs {
		stale = stale || t.Stale
	}
	written = len(d.Tabs) > 0
	s.mu.Lock()
	if s.written == nil {
		s.written = map[paths.PR]writtenDoc{}
	}
	s.written[pr] = writtenDoc{size: info.Size(), mod: info.ModTime(), written: written, stale: stale}
	s.mu.Unlock()
	return written, stale, nil
}

// writtenDoc is what Written found of a PR's doc whose file had size and
// mod.
type writtenDoc struct {
	size           int64
	mod            time.Time
	written, stale bool
}

// Prepared is one PR in the index: its pr and when its base was last
// built, by a prepare, by the page opening it, or by the daemon after the PR
// moved.
type Prepared struct {
	Pr         doc.Pr
	PreparedAt time.Time
}

// List returns every PR that has a base, the most recently built first.
func (s *Stores) List() ([]Prepared, error) {
	files, err := filepath.Glob(filepath.Join(s.Root, "*", "*", "*", "base.json"))
	if err != nil {
		return nil, err
	}
	out := []Prepared{}
	for _, f := range files {
		info, err := os.Stat(f)
		if err != nil {
			continue
		}
		raw, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		var b struct {
			Pr doc.Pr `json:"pr"`
		}
		if json.Unmarshal(raw, &b) != nil {
			continue
		}
		out = append(out, Prepared{Pr: b.Pr, PreparedAt: info.ModTime()})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].PreparedAt.After(out[j].PreparedAt) })
	return out, nil
}

// Diff says how a prepare's diff compares to the previous prepare.
type Diff = string

const (
	DiffNew       Diff = "new"
	DiffUnchanged Diff = "unchanged"
	DiffChanged   Diff = "changed"
)

// ErrNotCheckout marks a repoDir Prepare cannot use: it does not exist, is
// not a git repository, or is not a checkout of the PR's repository. That is
// the caller's mistake, not a failure of git or GitHub.
var ErrNotCheckout = errors.New("not a usable checkout")

// Prepare reads the PR from GitHub, makes sure its base and head commits
// exist in repoDir (fetching them when missing), diffs the merge base
// against the head and stores the result as the PR's base (see store).
func (s *Stores) Prepare(ctx context.Context, pr paths.PR, repoDir string) (doc.Base, Diff, error) {
	e, release, err := s.acquire(pr)
	if err != nil {
		return doc.Base{}, "", err
	}
	defer release()
	e.prepare.Lock()
	defer e.prepare.Unlock()
	return s.prepare(ctx, e, pr, repoDir)
}

func (s *Stores) prepare(ctx context.Context, e *entry, pr paths.PR, repoDir string) (doc.Base, Diff, error) {
	repo := git.Repo{Dir: repoDir}
	if info, err := os.Stat(repoDir); err != nil || !info.IsDir() {
		return doc.Base{}, "", fmt.Errorf("%w: %s is not a directory", ErrNotCheckout, repoDir)
	}
	if !repo.IsRepository(ctx) {
		return doc.Base{}, "", fmt.Errorf("%w: %s is not a git repository", ErrNotCheckout, repoDir)
	}
	base, err := s.consistent(ctx, pr, func(meta github.Metadata) (doc.Base, bool, error) {
		if err := ensureCommits(ctx, repo, pr, meta); err != nil {
			return doc.Base{}, false, err
		}
		mergeBase, err := repo.MergeBase(ctx, meta.BaseRefOid, meta.HeadRefOid)
		if err != nil {
			return doc.Base{}, false, err
		}
		files, hunks, err := repo.Diff(ctx, mergeBase, meta.HeadRefOid)
		if err != nil {
			return doc.Base{}, false, err
		}
		// The hash tells the page whether its base is GitHub's current
		// diff. GitHub refuses very large diffs; the base then has none.
		text, err := s.GitHub.Diff(ctx, pr)
		if err != nil {
			log.Printf("prepare %s/%s#%d: no diff hash: %v", pr.Owner, pr.Repo, pr.Number, err)
			return newBase(pr, meta, mergeBase, "", repoDir, files, hunks), false, nil
		}
		return newBase(pr, meta, mergeBase, github.HashDiff(text), repoDir, files, hunks), true, nil
	})
	if err != nil {
		return doc.Base{}, "", err
	}
	return s.store(e, pr, base)
}

// EnsureBase builds the PR's base from GitHub alone when it has none: its
// metadata and GitHub's diff, with no checkout (RepoDir and MergeBaseOid stay
// empty, so excerpts cannot be read until Provision built it again through
// one). A base that exists, or that a prepare running meanwhile stores, is
// left as it is, except that one stored with no status (from before Info
// had one) gets GitHub's Info, as the page cannot show it without.
// Either way the PR is queued for Provision, ahead of the PRs the inbox
// listed (see provisionLater). Fails when GitHub refuses the diff or Info.
func (s *Stores) EnsureBase(ctx context.Context, pr paths.PR) error {
	if err := s.ensureBase(ctx, pr); err != nil {
		return err
	}
	s.provisionLater(pr, true)
	return nil
}

func (s *Stores) ensureBase(ctx context.Context, pr paths.PR) error {
	e, release, err := s.acquire(pr)
	if err != nil {
		return err
	}
	defer release()
	// A whole base needs nothing, so it does not wait for a prepare.
	if prev, err := e.store.Base(); err == nil && prev.Pr.Status.State != "" {
		return nil
	}
	e.prepare.Lock()
	defer e.prepare.Unlock()
	if prev, err := e.store.Base(); err == nil {
		if prev.Pr.Status.State != "" {
			return nil
		}
		meta, err := s.metadata(ctx, pr)
		if err != nil {
			return err
		}
		setInfo(&prev.Pr.SnapshotPr, meta.Info)
		e.events.Lock()
		defer e.events.Unlock()
		return s.save(e, pr, prev, DiffUnchanged)
	}
	_, _, err = s.prepareFromGitHub(ctx, e, pr, "")
	return err
}

// Prefetch builds pr's base from GitHub alone ahead of its page, as
// EnsureBase does, when it has none, or when head or baseRefName (the
// inbox's read of GitHub) is not the stored base's and the PR has no written
// tabs: a new diff would mark them stale, which the inbox shows, so a PR
// with tabs is left to its page's refresh. A PR whose stored base matches
// costs no GitHub call. A rebuild keeps the base's checkout, which Refresh
// and Provision try again. The PR is then queued for Provision (see
// provisionLater).
func (s *Stores) Prefetch(ctx context.Context, pr paths.PR, head, baseRefName string) error {
	if err := s.prefetch(ctx, pr, head, baseRefName); err != nil {
		return err
	}
	s.provisionLater(pr, false)
	return nil
}

func (s *Stores) prefetch(ctx context.Context, pr paths.PR, head, baseRefName string) error {
	e, release, err := s.acquire(pr)
	if err != nil {
		return err
	}
	defer release()
	e.prepare.Lock()
	defer e.prepare.Unlock()
	prev, err := e.store.Base()
	if err != nil {
		_, _, err = s.prepareFromGitHub(ctx, e, pr, "")
		return err
	}
	if prev.Pr.HeadOid == head && prev.Pr.BaseRefName == baseRefName {
		return nil
	}
	d, err := e.store.Doc()
	if err != nil || len(d.Tabs) > 0 {
		return err
	}
	_, _, err = s.prepareFromGitHub(ctx, e, pr, prev.Pr.RepoDir)
	return err
}

// Observe brings the stored base's title and status to row, the inbox's
// read of the PR from GitHub, when they differ, announced like an unchanged
// diff; so a PR's page and the inbox show the same read of it, whichever
// read it last. A PR with no base is left alone, as is one being prepared,
// which reads GitHub itself, and one current says has a newer read: current
// runs under the PR's prepare lock, which a newer read's save waits for.
func (s *Stores) Observe(pr paths.PR, row github.InboxPR, current func() bool) error {
	if !s.Has(pr) {
		return nil
	}
	e, release, err := s.acquire(pr)
	if err != nil {
		return err
	}
	defer release()
	if !e.prepare.TryLock() {
		return nil
	}
	defer e.prepare.Unlock()
	if !current() {
		return nil
	}
	prev, err := e.store.Base()
	if err != nil {
		return nil
	}
	status := row.Status()
	if prev.Pr.Title == row.Title && reflect.DeepEqual(prev.Pr.Status, status) {
		return nil
	}
	prev.Pr.Title, prev.Pr.Status = row.Title, status
	e.events.Lock()
	defer e.events.Unlock()
	return s.save(e, pr, prev, DiffUnchanged)
}

// prepareFromGitHub keeps repoDir in the base, with no merge base: the
// checkout did not have this head, and Refresh tries it again.
func (s *Stores) prepareFromGitHub(ctx context.Context, e *entry, pr paths.PR, repoDir string) (doc.Base, Diff, error) {
	base, err := s.consistent(ctx, pr, func(meta github.Metadata) (doc.Base, bool, error) {
		text, err := s.GitHub.Diff(ctx, pr)
		if err != nil {
			return doc.Base{}, false, fmt.Errorf("read diff: %w", err)
		}
		files, hunks := git.Parse(text)
		return newBase(pr, meta, "", github.HashDiff(text), repoDir, files, hunks), true, nil
	})
	if err != nil {
		return doc.Base{}, "", err
	}
	return s.store(e, pr, base)
}

// attempts bounds how often consistent starts over.
const attempts = 3

// consistent reads the PR's metadata and runs build with it. When build
// fetched GitHub's diff (it says so), the metadata is read again and build
// runs once more if anything the diff depends on (see github.DiffMayDiffer)
// changed in between, so a diff hash is never stored with another head's
// hunks.
func (s *Stores) consistent(ctx context.Context, pr paths.PR, build func(github.Metadata) (doc.Base, bool, error)) (doc.Base, error) {
	meta, err := s.metadata(ctx, pr)
	if err != nil {
		return doc.Base{}, fmt.Errorf("read PR: %w", err)
	}
	for i := 1; ; i++ {
		base, fetched, err := build(meta)
		if err != nil || !fetched {
			return base, err
		}
		now, err := s.metadata(ctx, pr)
		if err != nil {
			return doc.Base{}, fmt.Errorf("read PR: %w", err)
		}
		if !github.DiffMayDiffer(meta.HeadRefOid, meta.BaseRefName, meta.BaseRefOid, now.HeadRefOid, now.BaseRefName, now.BaseRefOid) {
			return base, nil
		}
		if i == attempts {
			return doc.Base{}, fmt.Errorf("the PR kept moving while it was read (now head %s on %s at %s)", now.HeadRefOid, now.BaseRefName, now.BaseRefOid)
		}
		meta = now
	}
}

// metadata reads the PR's metadata from GitHub, and gives the read to Saw.
func (s *Stores) metadata(ctx context.Context, pr paths.PR) (github.Metadata, error) {
	meta, err := s.GitHub.Metadata(ctx, pr)
	if err == nil {
		s.saw(pr, meta.Row, meta.Status.State)
	}
	return meta, err
}

func (s *Stores) saw(pr paths.PR, row github.InboxPR, state string) {
	if s.Saw != nil && row.Number != 0 {
		s.Saw(pr, row, state)
	}
}

// checkoutRetry is how long Refresh waits after a failed checkout prepare
// before trying the same head and base branch again: each try may run a git
// fetch, and an open page refreshes every 30 seconds.
const checkoutRetry = 5 * time.Minute

// Refresh rebuilds the base of a PR that has one when the live head, base
// branch or base branch commit is not the stored one (see
// github.DiffMayDiffer), or when the stored base came from GitHub although it
// has a checkout and
// checkoutRetry passed since the last failed try: through the checkout when
// it is a directory and can be used, else from GitHub alone, keeping the
// checkout to try again later. The checkout is not tried for the live head
// and base a failed try was for until checkoutRetry passed, even when
// nothing was stored then, and a try gets half the time left on ctx, so
// GitHub's diff can still be read after it. When nothing is rebuilt but
// live's Info (the title, description and names GitHub changes without a
// commit) is not the
// stored one, it replaces it in the stored base, which is announced like an
// unchanged diff. ok is false when nothing was stored. When something was,
// the PR is queued for Provision (see provisionLater), which moves its
// worktree to a new head and builds the base through the checkout if this
// could not.
func (s *Stores) Refresh(ctx context.Context, pr paths.PR, live github.Snapshot) (diff Diff, ok bool, err error) {
	s.saw(pr, live.Row, live.Info.Status.State)
	diff, ok, err = s.refresh(ctx, pr, live)
	// A page follows a refreshed PR.
	if ok {
		s.provisionLater(pr, true)
	}
	return diff, ok, err
}

func (s *Stores) refresh(ctx context.Context, pr paths.PR, live github.Snapshot) (diff Diff, ok bool, err error) {
	if live.HeadOid == "" || !s.Has(pr) {
		return "", false, nil
	}
	e, release, err := s.acquire(pr)
	if err != nil {
		return "", false, err
	}
	defer release()
	e.prepare.Lock()
	defer e.prepare.Unlock()
	prev, err := e.store.Base()
	if err != nil {
		return "", false, nil
	}
	moved := github.DiffMayDiffer(prev.Pr.HeadOid, prev.Pr.BaseRefName, prev.Pr.BaseRefOid, live.HeadOid, live.BaseRefName, live.BaseRefOid)
	dir := prev.Pr.RepoDir
	retry := s.Now().Sub(e.failedAt) >= checkoutRetry ||
		github.DiffMayDiffer(e.failedFor.HeadOid, e.failedFor.BaseRefName, e.failedFor.BaseRefOid, live.HeadOid, live.BaseRefName, live.BaseRefOid)
	if moved || dir != "" && prev.Pr.MergeBaseOid == "" && retry {
		if dir != "" && retry {
			if info, statErr := os.Stat(dir); statErr == nil && info.IsDir() {
				checkoutCtx := ctx
				if deadline, ok := ctx.Deadline(); ok {
					var cancel context.CancelFunc
					checkoutCtx, cancel = context.WithTimeout(ctx, time.Until(deadline)/2)
					defer cancel()
				}
				_, diff, err := s.prepare(checkoutCtx, e, pr, dir)
				if err == nil {
					return diff, true, nil
				}
				log.Printf("refresh %s/%s#%d from %s: %v", pr.Owner, pr.Repo, pr.Number, dir, err)
			}
			e.failedAt, e.failedFor = s.Now(), live
		}
		if moved {
			_, diff, err = s.prepareFromGitHub(ctx, e, pr, dir)
			if err != nil {
				return "", false, err
			}
			return diff, true, nil
		}
		// Already built from GitHub for this head.
	}
	if reflect.DeepEqual(infoOf(prev.Pr.SnapshotPr), live.Info) {
		return "", false, nil
	}
	setInfo(&prev.Pr.SnapshotPr, live.Info)
	e.events.Lock()
	defer e.events.Unlock()
	if err := s.save(e, pr, prev, DiffUnchanged); err != nil {
		return "", false, err
	}
	return DiffUnchanged, true, nil
}

// infoOf and setInfo read and write the part of a stored pr that
// github.Info holds.
func infoOf(p doc.SnapshotPr) github.Info {
	return github.Info{Owner: p.Owner, Repo: p.Repo, URL: p.URL, Title: p.Title, BodyHTML: p.BodyHTML, Author: p.Author, HeadRefName: p.HeadRefName, Stack: p.Stack, Status: p.Status}
}

func setInfo(p *doc.SnapshotPr, i github.Info) {
	p.Owner, p.Repo, p.URL, p.Title, p.BodyHTML, p.Author, p.HeadRefName, p.Stack, p.Status = i.Owner, i.Repo, i.URL, i.Title, i.BodyHTML, i.Author, i.HeadRefName, i.Stack, i.Status
}

// newBase keys the base by pr and names the repository as GitHub spells
// it, which differs from the key in letter case, or altogether when the
// repository was renamed or transferred.
func newBase(pr paths.PR, meta github.Metadata, mergeBase, hash, repoDir string, files []git.File, hunks []git.Hunk) doc.Base {
	b := doc.Base{
		Pr: doc.Pr{
			SnapshotPr: doc.SnapshotPr{
				Key:         pr,
				Number:      pr.Number,
				BaseRefName: meta.BaseRefName, BaseRefOid: meta.BaseRefOid, HeadOid: meta.HeadRefOid,
				MergeBaseOid: mergeBase, DiffHash: hash,
				Additions: meta.Additions, Deletions: meta.Deletions,
			},
			RepoDir: repoDir,
		},
		Files: files,
		Hunks: hunks,
	}
	setInfo(&b.Pr.SnapshotPr, meta.Info)
	return b
}

// store gives base's hunks ids that survive the previous base and its
// generation (a new one when there is no previous base, which also drops
// any written tabs left on disk, see doc.Store.SetBase), saves it,
// marks every written tab stale when the diff changed (see compare), and
// announces it unless it is the stored base again, under the PR's events
// lock. An unchanged diff, whatever the
// head commit, marks nothing. The caller holds e.prepare.
func (s *Stores) store(e *entry, pr paths.PR, base doc.Base) (doc.Base, Diff, error) {
	e.events.Lock()
	defer e.events.Unlock()
	diff := DiffNew
	prev, err := e.store.Base()
	if err == nil {
		base.Pr.Generation = prev.Pr.Generation
		renumber(prev, &base)
		diff = compare(prev, base)
		if diff == DiffUnchanged {
			// Pages keep the files and hunks they have (a doc event carries
			// neither), so the stored ones stay too: they differ from base's
			// at most in what content leaves out, such as a hunk header's
			// context text.
			base.Files, base.Hunks = prev.Files, prev.Hunks
			if reflect.DeepEqual(base.Pr, prev.Pr) {
				// The same base again: stored, so the index shows it was
				// built now, but pages have it already and are not told.
				if err := e.store.SetBase(base, false); err != nil {
					return doc.Base{}, "", err
				}
				return base, diff, nil
			}
		}
	} else {
		base.HunkSeq = len(base.Hunks)
		base.Pr.Generation = rand.Text()
	}
	if err := s.save(e, pr, base, diff); err != nil {
		return doc.Base{}, "", err
	}
	return base, diff, nil
}

// save stores base, marking every written tab stale when diff is
// DiffChanged, and announces it. The caller holds e.events.
func (s *Stores) save(e *entry, pr paths.PR, base doc.Base, diff Diff) error {
	if err := e.store.SetBase(base, diff == DiffChanged); err != nil {
		return err
	}
	snap, err := e.store.Snapshot()
	if err != nil {
		// The base is replaced; pages must hear of it even without a snapshot.
		s.announce(pr, doc.Snapshot{}, diff, err)
		return err
	}
	s.announce(pr, snap, diff, nil)
	return nil
}

// renumber replaces next's positional hunk ids: a hunk identical to one in
// prev (same path and lines, which carry their line numbers) keeps prev's
// id, every other hunk gets h<n> from a counter that only grows, so an id
// never names other code. The header is left out: its trailing context text
// can differ between GitHub's diff and git's for the same hunk.
func renumber(prev doc.Base, next *doc.Base) {
	free := map[string][]string{}
	for _, h := range prev.Hunks {
		k := hunkKey(h)
		free[k] = append(free[k], h.ID)
	}
	seq := prev.HunkSeq
	ids := map[string]string{}
	for i := range next.Hunks {
		h := &next.Hunks[i]
		k := hunkKey(*h)
		var id string
		if list := free[k]; len(list) > 0 {
			id, free[k] = list[0], list[1:]
		} else {
			seq++
			id = "h" + strconv.Itoa(seq)
		}
		ids[h.ID] = id
		h.ID = id
	}
	for i := range next.Files {
		for j, id := range next.Files[i].Hunks {
			next.Files[i].Hunks[j] = ids[id]
		}
	}
	next.HunkSeq = seq
}

func hunkKey(h git.Hunk) string {
	b, _ := json.Marshal(struct {
		Path  string
		Lines []git.Line
	}{h.Path, h.Lines})
	return string(b)
}

// compare says whether next's diff is prev's: it is unchanged exactly when
// its content is (see content), so every hunk kept its id in renumber and
// the files are the same. GitHub's diff hash plays no part: two renderings
// of one PR (GitHub's diff and the checkout's) can share a hash and differ
// in hunks, or the reverse.
func compare(prev, next doc.Base) Diff {
	if content(prev) == content(next) {
		return DiffUnchanged
	}
	return DiffChanged
}

// content is a base's diff without the parts that differ between GitHub's
// diff and git's for the same change: each hunk as renumber identifies it,
// and each changed file without its hunk ids, with a binary file's blob ids
// cut to the 7 characters both abbreviate to at least.
func content(b doc.Base) string {
	type file struct {
		Path, OldPath, Status, OldBlob, NewBlob, OldMode, NewMode string
		Binary                                                    bool
	}
	hunks := []string{}
	for _, h := range b.Hunks {
		hunks = append(hunks, hunkKey(h))
	}
	files := []file{}
	for _, f := range b.Files {
		files = append(files, file{f.Path, f.OldPath, f.Status, abbrev(f.OldBlob), abbrev(f.NewBlob), f.OldMode, f.NewMode, f.Binary})
	}
	out, _ := json.Marshal(struct {
		Hunks []string
		Files []file
	}{hunks, files})
	return string(out)
}

func abbrev(oid string) string {
	return oid[:min(len(oid), 7)]
}

func ensureCommits(ctx context.Context, repo git.Repo, pr paths.PR, meta github.Metadata) error {
	hasBase, hasHead := repo.CommitExists(ctx, meta.BaseRefOid), repo.CommitExists(ctx, meta.HeadRefOid)
	if hasBase && hasHead {
		return nil
	}
	sources, named, err := fetchSources(ctx, repo, pr, meta)
	if err != nil {
		return err
	}
	refs := []string{"refs/heads/" + meta.BaseRefName, "refs/pull/" + strconv.Itoa(pr.Number) + "/head"}
	var failures []string
	for _, src := range sources {
		err := repo.Fetch(ctx, src, refs...)
		if err == nil {
			if !repo.CommitExists(ctx, meta.BaseRefOid) || !repo.CommitExists(ctx, meta.HeadRefOid) {
				return fmt.Errorf("commits %s and %s are still missing in %s after fetching from %s", meta.BaseRefOid, meta.HeadRefOid, repo.Dir, src)
			}
			return nil
		}
		failures = append(failures, fmt.Sprintf("from %s: %v", src, err))
	}
	// A checkout with neither commit and no remote for the repository is
	// most likely of another repository: the caller's mistake. One with a
	// commit of the PR is the right one, and the fetch failed.
	if !named && !hasBase && !hasHead {
		return fmt.Errorf("%w: %s has none of the PR's commits and no remote for github.com/%s/%s, and fetching them failed %s", ErrNotCheckout, repo.Dir, meta.Owner, meta.Repo, strings.Join(failures, "; "))
	}
	return fmt.Errorf("fetching the PR's commits into %s failed %s", repo.Dir, strings.Join(failures, "; "))
}

// fetchSources lists where to fetch pr's commits from, in order: the
// checkout's remote for github.com/owner/repo, so fetches use the user's
// transport and credentials; failing that, a remote on another host whose
// URL ends in owner/repo (an SSH host alias, a proxy), then the public https
// URL. owner/repo is the PR's key or GitHub's current name (meta), which
// differ after a rename or transfer; the public URL uses GitHub's. named is
// false when no remote matched.
func fetchSources(ctx context.Context, repo git.Repo, pr paths.PR, meta github.Metadata) (sources []string, named bool, err error) {
	remotes, err := repo.Remotes(ctx)
	if err != nil {
		return nil, false, err
	}
	names := make([]string, 0, len(remotes))
	for name := range remotes {
		names = append(names, name)
	}
	sort.Strings(names)
	public := "https://github.com/" + meta.Owner + "/" + meta.Repo + ".git"
	matches := func(re *regexp.Regexp, url string) bool {
		return matchesRepo(re, url, pr.Owner, pr.Repo) || matchesRepo(re, url, meta.Owner, meta.Repo)
	}
	for _, name := range names {
		if matches(githubRemote, remotes[name]) {
			return []string{name}, true, nil
		}
	}
	for _, name := range names {
		if matches(anyRemote, remotes[name]) {
			return []string{name, public}, true, nil
		}
	}
	return []string{public}, false, nil
}

// Worktree is where pr's agent works: <pr folder>/worktree, a git worktree
// at the base's head of a checkout of its repository (see repoFor),
// fetching the head when the checkout lacks it, which pr's checkout status
// tells (see Checkout). When there is no checkout or the head cannot be
// had, it is an empty folder, so the agent works through the graphvim tools
// alone, and the status says why.
func (s *Stores) Worktree(ctx context.Context, pr paths.PR) (string, error) {
	e, release, err := s.acquire(pr)
	if err != nil {
		return "", err
	}
	defer release()
	e.prepare.Lock()
	defer e.prepare.Unlock()
	dir := filepath.Join(paths.PRDir(s.Root, pr), "worktree")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	base, err := e.store.Base()
	if err != nil {
		return "", err
	}
	lock := s.repoLock(pr)
	lock.Lock()
	defer lock.Unlock()
	if err := s.checkout(ctx, e, pr, base, nil); err != nil {
		log.Printf("worktree %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
	}
	return dir, nil
}

// repoKey names pr's repository in any letter case, as PR keys may.
func repoKey(pr paths.PR) string {
	return strings.ToLower(pr.Owner + "/" + pr.Repo)
}

// repoLock serialises what is done in pr's repository's checkout (clone,
// fetch, diff, worktree add and remove), which its PRs share; PRs of other
// repositories go on meanwhile.
func (s *Stores) repoLock(pr paths.PR) *sync.Mutex {
	s.mu.Lock()
	defer s.mu.Unlock()
	lock, ok := s.repos[repoKey(pr)]
	if !ok {
		lock = &sync.Mutex{}
		s.repos[repoKey(pr)] = lock
	}
	return lock
}

// metaOf is what GitHub said of base's PR when base was built.
func metaOf(base doc.Base) github.Metadata {
	return github.Metadata{Info: infoOf(base.Pr.SnapshotPr), BaseRefName: base.Pr.BaseRefName, BaseRefOid: base.Pr.BaseRefOid, HeadRefOid: base.Pr.HeadOid}
}

// repoFor is the checkout pr's worktree comes from: the one its base was
// built through, else one another PR of its repository was, else the
// daemon's own clone in the cache (<root>/<owner>/<repo>/clone), made the
// first time, after calling cloning. The caller holds pr's repoLock.
func (s *Stores) repoFor(ctx context.Context, pr paths.PR, own string, meta github.Metadata, cloning func()) (git.Repo, error) {
	dirs := []string{own}
	prepared, err := s.List()
	if err != nil {
		return git.Repo{}, err
	}
	for _, p := range prepared {
		if strings.EqualFold(p.Pr.Key.Owner, pr.Owner) && strings.EqualFold(p.Pr.Key.Repo, pr.Repo) {
			dirs = append(dirs, p.Pr.RepoDir)
		}
	}
	for _, dir := range dirs {
		repo := git.Repo{Dir: dir}
		if info, err := os.Stat(dir); dir != "" && err == nil && info.IsDir() && repo.IsRepository(ctx) {
			return repo, nil
		}
	}
	clone := filepath.Join(s.Root, pr.Owner, pr.Repo, "clone")
	if _, err := os.Stat(filepath.Join(clone, ".git")); err == nil {
		return git.Repo{Dir: clone}, nil
	}
	// The clone is made beside its place and moved there once whole, so a
	// clone the daemon's stop cut short is never taken for one.
	partial := clone + ".partial"
	if err := os.RemoveAll(partial); err != nil {
		return git.Repo{}, err
	}
	cloning()
	if err := s.GitHub.Clone(ctx, meta.Owner, meta.Repo, partial); err != nil {
		return git.Repo{}, err
	}
	if err := os.RemoveAll(clone); err != nil {
		return git.Repo{}, err
	}
	if err := os.Rename(partial, clone); err != nil {
		return git.Repo{}, err
	}
	return git.Repo{Dir: clone}, nil
}

// SweepWorktrees removes the agent's worktree of every PR GitHub says is
// merged or closed, with what was made in it, once release, told the PR,
// says its agent let it go; its status is then CheckoutRemoved, which
// Provision leaves alone. A PR whose state cannot be read keeps it.
func (s *Stores) SweepWorktrees(ctx context.Context, release func(paths.PR) bool) {
	prepared, err := s.List()
	if err != nil {
		log.Printf("sweep worktrees: %v", err)
		return
	}
	for _, p := range prepared {
		pr := p.Pr.Key
		dir := filepath.Join(paths.PRDir(s.Root, pr), "worktree")
		if _, err := os.Stat(filepath.Join(dir, ".git")); err != nil {
			continue
		}
		state, err := s.GitHub.State(ctx, pr)
		if err != nil {
			log.Printf("sweep worktree %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
			continue
		}
		if state != "MERGED" && state != "CLOSED" || !release(pr) {
			continue
		}
		if err := s.removeWorktree(ctx, pr, dir); err != nil {
			log.Printf("remove worktree %s/%s#%d: %v", pr.Owner, pr.Repo, pr.Number, err)
		}
	}
}

func (s *Stores) removeWorktree(ctx context.Context, pr paths.PR, dir string) error {
	e, release, err := s.acquire(pr)
	if err != nil {
		return err
	}
	defer release()
	e.prepare.Lock()
	defer e.prepare.Unlock()
	lock := s.repoLock(pr)
	lock.Lock()
	defer lock.Unlock()
	if err := git.RemoveWorktree(ctx, dir); err != nil {
		return err
	}
	s.setCheckout(pr, Checkout{State: CheckoutRemoved})
	return nil
}

// CheckBlocks validates blocks against pr's base (see doc.Store.CheckBlocks).
func (s *Stores) CheckBlocks(pr paths.PR, blocks []catalog.Block) (catalog.Issues, map[string][]string, error) {
	e, release, err := s.acquire(pr)
	if err != nil {
		return nil, nil, err
	}
	defer release()
	return e.store.CheckBlocks(blocks)
}
