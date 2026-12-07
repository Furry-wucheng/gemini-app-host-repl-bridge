package main

import (
	"context"
	"crypto/x509"
	"log"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func androidDNSServers() []string {
	var servers []string
	seen := map[string]bool{}
	add := func(addr string) {
		addr = strings.TrimSpace(addr)
		if addr == "" {
			return
		}
		if _, _, err := net.SplitHostPort(addr); err != nil {
			addr = net.JoinHostPort(addr, "53")
		}
		if !seen[addr] {
			seen[addr] = true
			servers = append(servers, addr)
		}
	}

	if envDNS := strings.TrimSpace(os.Getenv("HOST_REPL_DNS")); envDNS != "" {
		for _, part := range strings.Split(envDNS, ",") {
			add(part)
		}
	}
	for _, prop := range []string{"net.dns1", "net.dns2", "dhcp.wlan0.dns1", "dhcp.wlan0.dns2"} {
		if v := getAndroidProp(prop); v != "" {
			add(v)
		}
	}
	// Reliable fallbacks for both China & global mobile networks
	add("223.5.5.5:53")
	add("119.29.29.29:53")
	add("1.1.1.1:53")
	add("8.8.8.8:53")
	return servers
}

// buildAndroidResolver creates a pure-Go DNS resolver that does not rely on
// /etc/resolv.conf (which does not exist on Android).
func buildAndroidResolver() *net.Resolver {
	return &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			d := &net.Dialer{Timeout: 4 * time.Second}
			servers := androidDNSServers()
			var lastErr error
			for _, srv := range servers {
				conn, err := d.DialContext(ctx, network, srv)
				if err == nil {
					return conn, nil
				}
				lastErr = err
			}
			return nil, lastErr
		},
	}
}

func loadAndroidRootCAs() *x509.CertPool {
	pool, err := x509.SystemCertPool()
	if err != nil || pool == nil {
		pool = x509.NewCertPool()
	}

	certDirs := []string{
		"/apex/com.android.conscrypt/cacerts",
		"/system/etc/security/cacerts",
		"/data/misc/user/0/cacerts-added",
	}
	if customDir := strings.TrimSpace(os.Getenv("SSL_CERT_DIR")); customDir != "" {
		certDirs = append([]string{customDir}, certDirs...)
	}

	loaded := 0
	for _, dir := range certDirs {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if e.IsDir() {
				continue
			}
			raw, err := os.ReadFile(filepath.Join(dir, e.Name()))
			if err != nil {
				continue
			}
			if pool.AppendCertsFromPEM(raw) {
				loaded++
			}
		}
	}
	if loaded > 0 {
		log.Printf("[host-repl-agent] loaded %d Android root CA certificates", loaded)
	}
	return pool
}
