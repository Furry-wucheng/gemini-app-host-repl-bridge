package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"runtime"
	"strings"
	"time"
)

type AgentConfig struct {
	HubURL             string
	NodeToken          string
	NodeID             string
	ReadTimeout        time.Duration
	InsecureSkipVerify bool
}

type AgentClient struct {
	cfg          AgentConfig
	baseURL      string
	rt           *ShellRuntime
	streamClient *http.Client
	postClient   *http.Client
}

type callMessage struct {
	ReqID string         `json:"req_id"`
	Tool  string         `json:"tool"`
	Args  map[string]any `json:"args"`
}

type mcpContent struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	Data     string `json:"data,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
}

type mcpResult struct {
	IsError bool         `json:"isError"`
	Content []mcpContent `json:"content"`
}

type agentResultBody struct {
	ReqID     string     `json:"req_id"`
	OK        bool       `json:"ok"`
	McpResult *mcpResult `json:"mcpResult,omitempty"`
	Error     string     `json:"error,omitempty"`
}

// deadlineConn refreshes the read deadline before each Read so that an idle
// SSE stream (e.g. half-open TCP after Android Wi-Fi/cellular switch) fails
// fast instead of hanging forever.
type deadlineConn struct {
	net.Conn
	readTimeout time.Duration
}

func (c *deadlineConn) Read(b []byte) (int, error) {
	if c.readTimeout > 0 {
		_ = c.Conn.SetReadDeadline(time.Now().Add(c.readTimeout))
	}
	return c.Conn.Read(b)
}

func NewAgentClient(cfg AgentConfig, rt *ShellRuntime) (*AgentClient, error) {
	hubURL := strings.TrimSpace(cfg.HubURL)
	if hubURL == "" {
		return nil, errors.New("Hub URL is required (--connect <url> or HOST_REPL_HUB_URL)")
	}
	if strings.TrimSpace(cfg.NodeToken) == "" {
		return nil, errors.New("Node token is required (--token <token> or HOST_REPL_NODE_TOKEN)")
	}
	if cfg.ReadTimeout <= 0 {
		cfg.ReadTimeout = 65 * time.Second
	}

	baseURL := strings.TrimRight(hubURL, "/")
	baseURL = strings.TrimSuffix(baseURL, "/mcp")

	dialer := &net.Dialer{
		Timeout:   15 * time.Second,
		KeepAlive: 15 * time.Second,
	}

	var tlsCfg *tls.Config
	if rt.isAndroid {
		dialer.Resolver = buildAndroidResolver()
		net.DefaultResolver = dialer.Resolver
		tlsCfg = &tls.Config{
			InsecureSkipVerify: cfg.InsecureSkipVerify,
			RootCAs:            loadAndroidRootCAs(),
		}
	} else {
		if _, err := os.Stat("/etc/resolv.conf"); err != nil {
			dialer.Resolver = buildAndroidResolver()
			net.DefaultResolver = dialer.Resolver
		}
		tlsCfg = &tls.Config{
			InsecureSkipVerify: cfg.InsecureSkipVerify,
		}
	}

	streamTransport := &http.Transport{
		Proxy:               http.ProxyFromEnvironment,
		TLSHandshakeTimeout: 15 * time.Second,
		DisableCompression:  true,
		TLSClientConfig:     tlsCfg,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			conn, err := dialer.DialContext(ctx, network, addr)
			if err != nil {
				return nil, err
			}
			return &deadlineConn{Conn: conn, readTimeout: cfg.ReadTimeout}, nil
		},
	}

	postTransport := &http.Transport{
		Proxy:               http.ProxyFromEnvironment,
		DialContext:         dialer.DialContext,
		TLSHandshakeTimeout: 15 * time.Second,
		TLSClientConfig:     tlsCfg,
	}

	return &AgentClient{
		cfg:     cfg,
		baseURL: baseURL,
		rt:      rt,
		streamClient: &http.Client{
			Transport: streamTransport,
		},
		postClient: &http.Client{
			Transport: postTransport,
			Timeout:   30 * time.Second,
		},
	}, nil
}

func (a *AgentClient) buildStreamHeaders() http.Header {
	stats := a.rt.GetStats()
	info := map[string]any{
		"platform":      a.rt.Platform(),
		"arch":          runtime.GOARCH,
		"hostname":      a.rt.Hostname(),
		"user":          a.rt.Username(),
		"home":          a.rt.Homedir(),
		"node_version":  runtime.Version() + " (agent-go)",
		"default_shell": stats["default_shell"],
		"capabilities":  a.rt.Capabilities(),
	}
	rawInfo, _ := json.Marshal(info)

	h := make(http.Header)
	h.Set("Authorization", "Bearer "+a.cfg.NodeToken)
	h.Set("Accept", "text/event-stream")
	h.Set("X-Node-Info", base64.StdEncoding.EncodeToString(rawInfo))
	if a.cfg.NodeID != "" {
		h.Set("X-Node-Id", a.cfg.NodeID)
	}
	return h
}

func (a *AgentClient) dispatchTool(tool string, args map[string]any) *mcpResult {
	if args == nil {
		args = map[string]any{}
	}
	var payload map[string]any
	var err error
	isError := false

	switch tool {
	case "shell_exec":
		payload, err = a.rt.Exec(args)
		if err == nil {
			if okVal, ok := payload["ok"].(bool); ok && !okVal {
				isError = true
			}
		}
	case "shell_session_reset":
		payload, err = a.rt.ResetSession(strArg(args, "session_id"))
	case "shell_bg_start":
		payload, err = a.rt.StartBackground(args)
	case "shell_bg_status":
		payload, err = a.rt.GetBackgroundStatus(args)
	case "shell_bg_kill":
		payload, err = a.rt.KillBackground(args)
	case "read_image":
		imgRes, imgErr := a.rt.ReadImage(args)
		if imgErr != nil {
			err = imgErr
			break
		}
		metaJSON, _ := json.MarshalIndent(map[string]any{
			"ok":       true,
			"path":     imgRes.Path,
			"mimeType": imgRes.MimeType,
			"bytes":    imgRes.Bytes,
		}, "", "  ")
		return &mcpResult{
			IsError: false,
			Content: []mcpContent{
				{Type: "text", Text: string(metaJSON)},
				{Type: "image", Data: imgRes.Data, MimeType: imgRes.MimeType},
			},
		}
	case "host_status":
		payload = a.rt.HostStatus()
	case "js_eval", "js_reset":
		err = fmt.Errorf("Tool '%s' is not supported on lightweight Go agent nodes; use shell_exec instead.", tool)
	default:
		err = fmt.Errorf("Unknown tool: %s", tool)
	}

	if err != nil {
		errJSON, _ := json.MarshalIndent(map[string]any{
			"ok":    false,
			"error": err.Error(),
		}, "", "  ")
		return &mcpResult{
			IsError: true,
			Content: []mcpContent{{Type: "text", Text: string(errJSON)}},
		}
	}

	outJSON, _ := json.MarshalIndent(payload, "", "  ")
	return &mcpResult{
		IsError: isError,
		Content: []mcpContent{{Type: "text", Text: string(outJSON)}},
	}
}

func (a *AgentClient) handleCall(ctx context.Context, msg callMessage) {
	res := a.dispatchTool(msg.Tool, msg.Args)
	body := agentResultBody{
		ReqID:     msg.ReqID,
		OK:        true,
		McpResult: res,
	}
	rawBody, err := json.Marshal(body)
	if err != nil {
		log.Printf("[host-repl-agent] marshal error for %s: %v", msg.ReqID, err)
		return
	}

	for attempt := 1; attempt <= 3; attempt++ {
		reqCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, a.baseURL+"/agent/result", bytes.NewReader(rawBody))
		if err != nil {
			cancel()
			log.Printf("[host-repl-agent] request build error for %s: %v", msg.ReqID, err)
			return
		}
		req.Header.Set("Authorization", "Bearer "+a.cfg.NodeToken)
		req.Header.Set("Content-Type", "application/json")
		if a.cfg.NodeID != "" {
			req.Header.Set("X-Node-Id", a.cfg.NodeID)
		}

		resp, err := a.postClient.Do(req)
		cancel()
		if err == nil {
			_, _ = io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
			if resp.StatusCode >= 200 && resp.StatusCode < 300 || resp.StatusCode == 404 || resp.StatusCode == 401 {
				return
			}
			err = fmt.Errorf("HTTP %d", resp.StatusCode)
		}
		if attempt == 3 {
			log.Printf("[host-repl-agent] failed to post result for %s: %v", msg.ReqID, err)
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Duration(attempt) * 300 * time.Millisecond):
		}
	}
}

type sseEvent struct {
	Event string
	Data  string
}

func parseSSEBlock(lines []string) *sseEvent {
	ev := "message"
	var dataLines []string
	for _, line := range lines {
		line = strings.TrimRight(line, "\r\n")
		if line == "" || strings.HasPrefix(line, ":") {
			continue
		}
		if strings.HasPrefix(line, "event:") {
			ev = strings.TrimSpace(line[6:])
		} else if strings.HasPrefix(line, "data:") {
			dataLines = append(dataLines, strings.TrimLeft(line[5:], " "))
		}
	}
	if len(dataLines) == 0 {
		return nil
	}
	return &sseEvent{
		Event: ev,
		Data:  strings.Join(dataLines, "\n"),
	}
}

func (a *AgentClient) Run(ctx context.Context) error {
	backoff := time.Second
	const maxBackoff = 15 * time.Second

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}

		connected, err := a.connectOnce(ctx)
		if connected {
			backoff = time.Second
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			log.Printf("[host-repl-agent] connection error: %v", err)
		} else {
			log.Printf("[host-repl-agent] stream closed by hub")
		}

		log.Printf("[host-repl-agent] reconnecting in %s...", backoff)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(backoff):
		}
		backoff *= 2
		if backoff > maxBackoff {
			backoff = maxBackoff
		}
	}
}

func (a *AgentClient) connectOnce(ctx context.Context) (bool, error) {
	streamURL := a.baseURL + "/agent/stream"
	log.Printf("[host-repl-agent] connecting to %s...", streamURL)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, streamURL, nil)
	if err != nil {
		return false, err
	}
	req.Header = a.buildStreamHeaders()

	resp, err := a.streamClient.Do(req)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		msg := strings.TrimSpace(string(bodyBytes))
		if msg == "" {
			msg = resp.Status
		}
		return false, fmt.Errorf("HTTP %d: %s", resp.StatusCode, msg)
	}

	reader := bufio.NewReaderSize(resp.Body, 16*1024)
	var blockLines []string
	connected := false

	for {
		line, err := reader.ReadString('\n')
		if len(line) > 0 {
			trimmed := strings.TrimRight(line, "\r\n")
			if trimmed == "" {
				if len(blockLines) > 0 {
					ev := parseSSEBlock(blockLines)
					blockLines = blockLines[:0]
					if ev != nil {
						switch ev.Event {
						case "ready":
							connected = true
							var info struct {
								NodeID string `json:"node_id"`
							}
							_ = json.Unmarshal([]byte(ev.Data), &info)
							log.Printf("[host-repl-agent] connected as node '%s'", info.NodeID)
						case "call":
							var msg callMessage
							if uerr := json.Unmarshal([]byte(ev.Data), &msg); uerr != nil {
								log.Printf("[host-repl-agent] invalid call payload: %v", uerr)
							} else {
								go a.handleCall(ctx, msg)
							}
						}
					}
				}
			} else {
				blockLines = append(blockLines, trimmed)
			}
		}

		if err != nil {
			if errors.Is(err, io.EOF) {
				return connected, nil
			}
			return connected, err
		}
	}
}
