package api_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/Oudwins/graphvim/apps/server/internal/doc"
	"github.com/Oudwins/graphvim/apps/server/internal/prs/prstest"
)

func (e *env) view(t *testing.T) doc.View {
	t.Helper()
	code, body := e.do(t, "GET", pr+"/doc", "")
	var snap doc.Snapshot
	if code != 200 || json.Unmarshal([]byte(body), &snap) != nil || snap.View == nil {
		t.Fatalf("doc: %d %s", code, body)
	}
	return *snap.View
}

func TestViewRoute(t *testing.T) {
	e := newEnv(t)
	g := e.prepare(t).Pr.Generation
	if v := e.view(t); !reflect.DeepEqual(v, doc.View{Generation: g}) {
		t.Fatalf("view before a write = %+v", v)
	}
	sub, cancel := e.watch.Subscribe(prstest.PR)
	defer cancel()
	q := &queue{sub: sub}

	code, body := e.do(t, "PATCH", pr+"/view", `{"generation":"`+g+`","reviewed":{"h1":true},"tab":"review"}`)
	if code != 200 {
		t.Fatalf("patch: %d %s", code, body)
	}
	code, body = e.do(t, "PATCH", pr+"/view", `{"generation":"`+g+`","folds":{"f":true},"cursors":{"review":"h1:head"}}`)
	if code != 200 {
		t.Fatalf("patch: %d %s", code, body)
	}
	want := doc.View{Generation: g, Rev: 2, ViewState: doc.ViewState{
		Reviewed: map[string]bool{"h1": true},
		Folds:    map[string]bool{"f": true},
		Tab:      "review",
		Cursors:  map[string]string{"review": "h1:head"},
	}}
	var answered doc.View
	if err := json.Unmarshal([]byte(body), &answered); err != nil || !reflect.DeepEqual(answered, want) {
		t.Fatalf("answer = %s, want %+v", body, want)
	}
	// Each write goes to open pages; a subscription keeps the newest.
	ev := q.next(t)
	var sent doc.View
	if err := json.Unmarshal(ev.Data, &sent); ev.Name != "view" || err != nil || !reflect.DeepEqual(sent, want) {
		t.Fatalf("event %s = %s", ev.Name, ev.Data)
	}
	q.none(t)
	// The document brings it with the next load.
	if v := e.view(t); !reflect.DeepEqual(v, want) {
		t.Fatalf("view in the doc = %+v, want %+v", v, want)
	}

	// Written for another generation: refused, nothing sent.
	if code, body := e.do(t, "PATCH", pr+"/view", `{"generation":"old","reviewed":{"h1":false}}`); code != 409 {
		t.Fatalf("other generation: %d %s", code, body)
	}
	// Only the view's keys.
	if code, body := e.do(t, "PATCH", pr+"/view", `{"generation":"`+g+`","rev":9}`); code != 400 {
		t.Fatalf("unknown key: %d %s", code, body)
	}
	if code, body := e.do(t, "PATCH", pr+"/view", `{"generation":"`+g+`","reviewed":{"h1":"yes"}}`); code != 400 {
		t.Fatalf("bad value: %d %s", code, body)
	}
	q.none(t)
	if code, _ := e.do(t, "PATCH", "/api/pr/acme/widgets/8/view", `{"generation":"`+g+`"}`); code != 404 {
		t.Fatalf("unknown PR: %d, want 404", code)
	}
	// A browser must send it from the page, as JSON.
	req, _ := http.NewRequest("PATCH", e.srv.URL+pr+"/view", strings.NewReader(`{"generation":"`+g+`"}`))
	req.Header.Set("Origin", e.srv.URL)
	req.Header.Set("Content-Type", "text/plain")
	if res, err := http.DefaultClient.Do(req); err != nil || res.StatusCode != 403 {
		t.Fatalf("text/plain: %v %v", res, err)
	}
}

// A page writes its last changes as it closes: a write the daemon received
// is stored even when the request is cancelled before it is answered.
func TestViewWriteOutlivesItsRequest(t *testing.T) {
	e := newEnv(t)
	g := e.prepare(t).Pr.Generation
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	r := httptest.NewRequestWithContext(ctx, "PATCH", e.srv.URL+pr+"/view", strings.NewReader(`{"generation":"`+g+`","tab":"notes"}`))
	r.Header.Set("Origin", e.srv.URL)
	r.Header.Set("Content-Type", "application/json")
	e.srv.Config.Handler.ServeHTTP(httptest.NewRecorder(), r)
	if v := e.view(t); v.Rev != 1 || v.Tab != "notes" {
		t.Fatalf("view = %+v, want the tab written", v)
	}
}
