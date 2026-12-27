package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func q(kv ...string) url.Values {
	v := url.Values{}
	for i := 0; i < len(kv); i += 2 {
		v.Set(kv[i], kv[i+1])
	}
	return v
}

func TestBuildRequest(t *testing.T) {
	const pl = "https://anitube.in.ua/engine/ajax/playlists.php?news_id=1"
	r, err := buildRequest(context.Background(), q("url", pl, "referer", "https://anitube.in.ua/1-a.html", "xrw", "1", "ua", "UA-Online-Lampa/0.7.0"))
	if err != nil {
		t.Fatal(err)
	}
	for k, want := range map[string]string{"Referer": "https://anitube.in.ua/1-a.html", "X-Requested-With": "XMLHttpRequest", "User-Agent": "UA-Online-Lampa/0.7.0"} {
		if got := r.Header.Get(k); got != want {
			t.Errorf("%s = %q, want %q", k, got, want)
		}
	}
	if _, err := buildRequest(context.Background(), q("url", "http://filmixapp.cyou/api/v2/search?story=a")); err != nil {
		t.Error("filmix http:", err)
	}
	for name, v := range map[string]url.Values{
		"other host":        q("url", "https://example.com/"),
		"lookalike host":    q("url", "https://anitube.in.ua.example.com/"),
		"userinfo":          q("url", "https://anitube.in.ua@example.com/"),
		"LAN host":          q("url", "http://192.168.0.1/"),
		"custom port":       q("url", "https://anitube.in.ua:8443/"),
		"plain http":        q("url", "http://anitube.in.ua/"),
		"file":              q("url", "file:///etc/hosts"),
		"foreign referer":   q("url", pl, "referer", "https://example.com/"),
		"referer to filmix": q("url", "http://filmixapp.cyou/a", "referer", "https://filmixapp.cyou/"),
		"browser UA":        q("url", pl, "ua", "Mozilla/5.0"),
	} {
		if _, err := buildRequest(context.Background(), v); err == nil {
			t.Errorf("%s: must be refused", name)
		}
	}
}

func TestLANOnly(t *testing.T) {
	h := handler(http.DefaultClient)
	for remote, want := range map[string]int{"192.168.1.5:1": 200, "10.0.0.2:1": 200, "127.0.0.1:1": 200, "8.8.8.8:1": 403, "100.64.0.1:1": 403} {
		r := httptest.NewRequest("GET", "/health", nil)
		r.RemoteAddr = remote
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Errorf("%s: %d, want %d", remote, w.Code, want)
		}
	}
}

func TestRedirectStaysOnListedHosts(t *testing.T) {
	c := newClient(nil)
	r := httptest.NewRequest("GET", "https://example.com/", nil)
	if c.CheckRedirect(r, nil) == nil {
		t.Error("redirect to another host must be refused")
	}
}
