// LAN proxy for the "UA Онлайн" plugin. TVs load pages with XMLHttpRequest, which cannot set
// Referer or User-Agent; this small server on a home device (e.g. an Android TV box) makes
// those few requests for them, from the same home IP.
//
//	GET /fetch?url=<url>[&referer=<page>][&ua=UA-Online-Lampa/x.y.z][&accept=..][&xrw=1]
//	GET /health
//
// Not an open proxy: private-network clients only, GET only, listed hosts only, and per host
// only the headers listed below. User-Agent is always the plugin's own honest name.
//
//go:debug x509usefallbackroots=1
package main

import (
	"context"
	"errors"
	"flag"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	// current CA roots: old Android boxes have an outdated system store
	_ "golang.org/x/crypto/x509roots/fallback"
)

const (
	version = "1"
	maxBody = 8 << 20
)

type rule struct{ http, referer bool }

var hosts = map[string]rule{
	"anitube.in.ua":  {referer: true},
	"filmixapp.cyou": {http: true}, // the API is http-only
	"filmixapp.vip":  {http: true},
}

var honestUA = regexp.MustCompile(`^UA-Online-Lampa/[0-9][0-9.]{0,15}$`)

func ruleFor(u *url.URL) (rule, bool) {
	r, ok := hosts[u.Hostname()]
	if !ok || u.User != nil || u.Port() != "" {
		return r, false
	}
	return r, u.Scheme == "https" || (u.Scheme == "http" && r.http)
}

func isLAN(remote string) bool {
	h, _, err := net.SplitHostPort(remote)
	if err != nil {
		return false
	}
	ip := net.ParseIP(strings.SplitN(h, "%", 2)[0])
	return ip != nil && (ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast())
}

// buildRequest checks the query against the rules above and makes the upstream request.
func buildRequest(ctx context.Context, q url.Values) (*http.Request, error) {
	u, err := url.Parse(q.Get("url"))
	if err != nil {
		return nil, errors.New("bad url")
	}
	r, ok := ruleFor(u)
	if !ok {
		return nil, errors.New("host not allowed")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, errors.New("bad url")
	}
	ua := q.Get("ua")
	if ua == "" {
		ua = "UA-Online-Lampa/0"
	}
	if !honestUA.MatchString(ua) {
		return nil, errors.New("user-agent not allowed")
	}
	req.Header.Set("User-Agent", ua)
	if a := q.Get("accept"); a != "" && len(a) <= 200 {
		req.Header.Set("Accept", a)
	}
	if ref := q.Get("referer"); ref != "" {
		p, err := url.Parse(ref)
		// only a page of the same site
		if err != nil || !r.referer || p.Scheme != "https" || p.Host != u.Host {
			return nil, errors.New("referer not allowed")
		}
		req.Header.Set("Referer", ref)
	}
	if q.Get("xrw") == "1" && r.referer {
		req.Header.Set("X-Requested-With", "XMLHttpRequest")
	}
	return req, nil
}

func handler(client *http.Client) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !isLAN(r.RemoteAddr) {
			http.Error(w, "LAN only", http.StatusForbidden)
			return
		}
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", "*")
		h.Set("Access-Control-Allow-Private-Network", "true")
		h.Set("Cache-Control", "no-store")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.Method != http.MethodGet {
			http.Error(w, "GET only", http.StatusMethodNotAllowed)
			return
		}
		switch r.URL.Path {
		case "/health":
			h.Set("Content-Type", "application/json")
			io.WriteString(w, `{"ok":true,"name":"ua-lan-proxy","version":"`+version+`"}`)
		case "/fetch":
			req, err := buildRequest(r.Context(), r.URL.Query())
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			// host and status only: URLs may carry the viewer's token
			res, err := client.Do(req)
			if err != nil {
				log.Printf("%s failed", req.URL.Host)
				http.Error(w, "upstream failed", http.StatusBadGateway)
				return
			}
			defer res.Body.Close()
			log.Printf("%s %d", req.URL.Host, res.StatusCode)
			// text/plain: a site's HTML must never run as a page of this address
			h.Set("Content-Type", "text/plain; charset=utf-8")
			h.Set("X-Content-Type-Options", "nosniff")
			w.WriteHeader(res.StatusCode)
			io.Copy(w, io.LimitReader(res.Body, maxBody))
		default:
			http.NotFound(w, r)
		}
	})
}

func newClient(dns []string) *http.Client {
	d := &net.Dialer{Timeout: 8 * time.Second}
	if len(dns) > 0 {
		// Android has no /etc/resolv.conf for a static binary
		var n uint32
		d.Resolver = &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			i := atomic.AddUint32(&n, 1) - 1
			return (&net.Dialer{Timeout: 3 * time.Second}).DialContext(ctx, network, net.JoinHostPort(dns[int(i)%len(dns)], "53"))
		}}
	}
	return &http.Client{
		Timeout:   14 * time.Second,
		Transport: &http.Transport{DialContext: d.DialContext, ForceAttemptHTTP2: true, MaxIdleConns: 4, IdleConnTimeout: 60 * time.Second},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if _, ok := ruleFor(req.URL); !ok || len(via) >= 5 {
				return errors.New("redirect not allowed")
			}
			return nil
		},
	}
}

// dropRoot: started by a root boot script, but needs only the network (gid 3003 = inet on Android).
func dropRoot() error {
	if os.Getuid() != 0 {
		return nil
	}
	if err := syscall.Setgroups([]int{3003}); err != nil {
		return err
	}
	if err := syscall.Setgid(2000); err != nil {
		return err
	}
	return syscall.Setuid(2000)
}

func main() {
	addr := flag.String("listen", ":8091", "address to listen on")
	dns := flag.String("dns", "1.1.1.1,8.8.8.8", "DNS servers, comma-separated; empty = system")
	flag.Parse()
	if err := dropRoot(); err != nil {
		log.Fatal("drop root: ", err)
	}
	var servers []string
	if *dns != "" {
		servers = strings.Split(*dns, ",")
	}
	srv := &http.Server{Addr: *addr, Handler: handler(newClient(servers)), ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second}
	log.Printf("ua-lan-proxy %s on %s", version, *addr)
	log.Fatal(srv.ListenAndServe())
}
