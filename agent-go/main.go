package main

import (
	"bufio"
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func loadEnvFile(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "export ") {
			line = strings.TrimSpace(line[7:])
		}
		idx := strings.IndexByte(line, '=')
		if idx <= 0 {
			continue
		}
		key := strings.TrimSpace(line[:idx])
		val := strings.TrimSpace(line[idx+1:])
		if len(val) >= 2 && ((val[0] == '"' && val[len(val)-1] == '"') || (val[0] == '\'' && val[len(val)-1] == '\'')) {
			val = val[1 : len(val)-1]
		}
		if os.Getenv(key) == "" {
			_ = os.Setenv(key, val)
		}
	}
	return scanner.Err()
}

func main() {
	var (
		configPath  string
		connectURL  string
		nodeToken   string
		nodeID      string
		readTimeout int
		insecure    bool
		showVersion bool
	)

	flag.StringVar(&configPath, "config", "", "Path to key=value env config file (optional)")
	flag.StringVar(&connectURL, "connect", "", "Hub URL (or HOST_REPL_HUB_URL)")
	flag.StringVar(&nodeToken, "token", "", "Agent bearer token (or HOST_REPL_NODE_TOKEN)")
	flag.StringVar(&nodeID, "node-id", "", "Optional node ID hint (or HOST_REPL_NODE_ID)")
	flag.IntVar(&readTimeout, "read-timeout", 0, "SSE idle read timeout in seconds (default 65)")
	flag.BoolVar(&insecure, "insecure", false, "Skip TLS certificate verification")
	flag.BoolVar(&showVersion, "version", false, "Print version and exit")
	flag.Parse()

	if showVersion {
		fmt.Printf("%s %s\n", agentServerName, agentServerVersion)
		return
	}

	if configPath != "" {
		if err := loadEnvFile(configPath); err != nil {
			log.Fatalf("[host-repl-agent] failed to load config %s: %v", configPath, err)
		}
	}

	if connectURL == "" {
		connectURL = os.Getenv("HOST_REPL_HUB_URL")
	}
	if nodeToken == "" {
		nodeToken = os.Getenv("HOST_REPL_NODE_TOKEN")
	}
	if nodeID == "" {
		nodeID = os.Getenv("HOST_REPL_NODE_ID")
	}
	if readTimeout <= 0 {
		if v := strings.TrimSpace(os.Getenv("HOST_REPL_READ_TIMEOUT_SEC")); v != "" {
			if n, err := strconv.Atoi(v); err == nil && n > 0 {
				readTimeout = n
			}
		}
	}
	if readTimeout <= 0 {
		readTimeout = 65
	}
	if !insecure && strings.EqualFold(strings.TrimSpace(os.Getenv("HOST_REPL_INSECURE")), "1") {
		insecure = true
	}

	rt := NewShellRuntime()
	client, err := NewAgentClient(AgentConfig{
		HubURL:             connectURL,
		NodeToken:          nodeToken,
		NodeID:             nodeID,
		ReadTimeout:        time.Duration(readTimeout) * time.Second,
		InsecureSkipVerify: insecure,
	}, rt)
	if err != nil {
		log.Fatalf("[host-repl-agent] %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	sigCh := make(chan os.Signal, 2)
	signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)
	go func() {
		sig := <-sigCh
		log.Printf("[host-repl-agent] shutting down (%s)...", sig)
		cancel()
		rt.CleanupAll()
	}()

	log.Printf("[host-repl-agent] starting (%s/%s, platform=%s, shell=%s, cwd=%s, uid=%d)",
		agentServerName, agentServerVersion, rt.Platform(), rt.defaultShell, rt.defaultCwd, os.Geteuid())

	if err := client.Run(ctx); err != nil && ctx.Err() == nil {
		log.Fatalf("[host-repl-agent] fatal: %v", err)
	}
}
