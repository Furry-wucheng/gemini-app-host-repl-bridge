package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	defaultTimeoutMs     = 30_000
	maxTimeoutMs         = 600_000
	defaultMaxOutput     = 65_536
	bgBufferMaxBytes     = 262_144
	defaultBgTailBytes   = 16_384
	maxRetainedBgJobs    = 50
	maxSessions          = 32
	maxImageBytes        = 20 * 1024 * 1024
	agentServerName      = "gemini-host-repl-agent-go"
)

var agentServerVersion = "dev"

type shellSession struct {
	cwd       string
	env       map[string]string
	updatedAt time.Time
}

type rollingBuffer struct {
	mu        sync.Mutex
	data      []byte
	maxBytes  int
	truncated bool
}

func newRollingBuffer(maxBytes int) *rollingBuffer {
	return &rollingBuffer{maxBytes: maxBytes}
}

func (b *rollingBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.maxBytes <= 0 {
		b.truncated = true
		return len(p), nil
	}
	if len(p) >= b.maxBytes {
		b.data = append(b.data[:0], p[len(p)-b.maxBytes:]...)
		b.truncated = true
		return len(p), nil
	}
	if len(b.data)+len(p) > b.maxBytes {
		overflow := len(b.data) + len(p) - b.maxBytes
		b.data = append(b.data[overflow:], p...)
		b.truncated = true
	} else {
		b.data = append(b.data, p...)
	}
	return len(p), nil
}

func (b *rollingBuffer) Tail(n int) (string, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.data) > n {
		return string(b.data[len(b.data)-n:]), true
	}
	return string(b.data), b.truncated
}

type limitedBuffer struct {
	mu        sync.Mutex
	buf       bytes.Buffer
	maxBytes  int
	truncated bool
}

func newLimitedBuffer(maxBytes int) *limitedBuffer {
	return &limitedBuffer{maxBytes: maxBytes}
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	remaining := b.maxBytes - b.buf.Len()
	if remaining <= 0 {
		b.truncated = true
		return len(p), nil
	}
	if len(p) > remaining {
		_, _ = b.buf.Write(p[:remaining])
		b.truncated = true
	} else {
		_, _ = b.buf.Write(p)
	}
	return len(p), nil
}

func (b *limitedBuffer) StringAndTruncated() (string, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String(), b.truncated
}

type bgJob struct {
	mu         sync.Mutex
	id         string
	command    string
	cwd        string
	pid        int
	running    bool
	startedAt  time.Time
	finishedAt time.Time
	exitCode   *int
	signal     *string
	stdout     *rollingBuffer
	stderr     *rollingBuffer
}

type ShellRuntime struct {
	mu           sync.Mutex
	defaultShell string
	defaultCwd   string
	startedAt    time.Time
	isAndroid    bool
	sessions     map[string]*shellSession
	bgJobs       map[string]*bgJob
	bgJobOrder   []string
}

func detectAndroid() bool {
	if _, err := os.Stat("/system/build.prop"); err == nil {
		return true
	}
	if _, err := os.Stat("/system/bin/getprop"); err == nil {
		return true
	}
	return false
}

func pickDefaultShell(isAndroid bool) string {
	if s := strings.TrimSpace(os.Getenv("HOST_REPL_SHELL")); s != "" {
		return s
	}
	if isAndroid {
		if _, err := os.Stat("/system/bin/sh"); err == nil {
			return "/system/bin/sh"
		}
	}
	if s := strings.TrimSpace(os.Getenv("SHELL")); s != "" {
		if _, err := os.Stat(s); err == nil {
			return s
		}
	}
	for _, candidate := range []string{"/bin/bash", "/bin/zsh", "/bin/sh", "/system/bin/sh"} {
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}
	return "/bin/sh"
}

func pickDefaultCwd(isAndroid bool) string {
	if d := strings.TrimSpace(os.Getenv("HOST_REPL_DEFAULT_CWD")); d != "" {
		if st, err := os.Stat(d); err == nil && st.IsDir() {
			return d
		}
	}
	if isAndroid {
		for _, candidate := range []string{"/data/local/tmp", "/sdcard", "/"} {
			if st, err := os.Stat(candidate); err == nil && st.IsDir() {
				return candidate
			}
		}
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		if st, err := os.Stat(home); err == nil && st.IsDir() {
			return home
		}
	}
	if cwd, err := os.Getwd(); err == nil {
		return cwd
	}
	return "/"
}

func NewShellRuntime() *ShellRuntime {
	isAndroid := detectAndroid()
	return &ShellRuntime{
		defaultShell: pickDefaultShell(isAndroid),
		defaultCwd:   pickDefaultCwd(isAndroid),
		startedAt:    time.Now(),
		isAndroid:    isAndroid,
		sessions:     make(map[string]*shellSession),
		bgJobs:       make(map[string]*bgJob),
	}
}

func (r *ShellRuntime) Capabilities() []string {
	return []string{"shell_exec", "shell_bg", "shell_session_reset", "read_image", "host_status"}
}

func (r *ShellRuntime) Platform() string {
	if r.isAndroid {
		return "android"
	}
	return runtime.GOOS
}

func (r *ShellRuntime) Hostname() string {
	if r.isAndroid {
		for _, prop := range []string{"ro.product.marketname", "ro.product.odm.marketname", "ro.product.model"} {
			if v := getAndroidProp(prop); v != "" {
				return v
			}
		}
	}
	if h, err := os.Hostname(); err == nil && h != "" {
		return h
	}
	return "unknown"
}

func (r *ShellRuntime) Username() string {
	if u, err := user.Current(); err == nil && u.Username != "" {
		return u.Username
	}
	if os.Geteuid() == 0 {
		return "root"
	}
	if u := os.Getenv("USER"); u != "" {
		return u
	}
	return fmt.Sprintf("uid_%d", os.Geteuid())
}

func (r *ShellRuntime) Homedir() string {
	if h, err := os.UserHomeDir(); err == nil && h != "" {
		return h
	}
	return r.defaultCwd
}

func getAndroidProp(key string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "/system/bin/getprop", key).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func clampInt(val, minV, maxV, fallback int) int {
	if val == 0 {
		return fallback
	}
	if val < minV {
		return minV
	}
	if val > maxV {
		return maxV
	}
	return val
}

func (r *ShellRuntime) resolveCwd(requestedCwd, fallbackCwd string) (string, error) {
	raw := strings.TrimSpace(requestedCwd)
	if raw == "" {
		raw = fallbackCwd
	}
	if raw == "" {
		raw = r.defaultCwd
	}
	expanded := raw
	if raw == "~" {
		expanded = r.Homedir()
	} else if strings.HasPrefix(raw, "~/") {
		expanded = filepath.Join(r.Homedir(), raw[2:])
	}
	resolved := expanded
	if !filepath.IsAbs(resolved) {
		base := fallbackCwd
		if base == "" {
			base = r.defaultCwd
		}
		resolved = filepath.Join(base, resolved)
	}
	resolved = filepath.Clean(resolved)
	st, err := os.Stat(resolved)
	if err != nil || !st.IsDir() {
		return "", fmt.Errorf("Working directory does not exist or is not a directory: %s", resolved)
	}
	return resolved, nil
}

func buildShellArgs(shellPath, script string, login bool) []string {
	base := strings.ToLower(filepath.Base(shellPath))
	if login && (base == "bash" || base == "zsh") {
		return []string{"-lc", script}
	}
	return []string{"-c", script}
}

func wrapCommandWithPwdCapture(command string) string {
	return "trap '__rc=$?; pwd > \"$__HOST_REPL_PWD_FILE\" 2>/dev/null; exit $__rc' EXIT\n" + command
}

func mergeEnv(sessionEnv, extraEnv map[string]string, extraPairs ...string) []string {
	m := make(map[string]string)
	for _, kv := range os.Environ() {
		if idx := strings.IndexByte(kv, '='); idx > 0 {
			m[kv[:idx]] = kv[idx+1:]
		}
	}
	for k, v := range sessionEnv {
		m[k] = v
	}
	for k, v := range extraEnv {
		m[k] = v
	}
	for _, kv := range extraPairs {
		if idx := strings.IndexByte(kv, '='); idx > 0 {
			m[kv[:idx]] = kv[idx+1:]
		}
	}
	out := make([]string, 0, len(m))
	for k, v := range m {
		out = append(out, k+"="+v)
	}
	return out
}

func killProcessGroup(pid int, sig syscall.Signal) {
	if pid <= 0 {
		return
	}
	if err := syscall.Kill(-pid, sig); err != nil {
		_ = syscall.Kill(pid, sig)
	}
}

func parseSignal(name string) (string, syscall.Signal) {
	switch strings.ToUpper(strings.TrimSpace(name)) {
	case "SIGKILL", "KILL":
		return "SIGKILL", syscall.SIGKILL
	case "SIGINT", "INT":
		return "SIGINT", syscall.SIGINT
	case "SIGHUP", "HUP":
		return "SIGHUP", syscall.SIGHUP
	default:
		return "SIGTERM", syscall.SIGTERM
	}
}

func strArg(args map[string]any, key string) string {
	v, ok := args[key]
	if !ok || v == nil {
		return ""
	}
	s, _ := v.(string)
	return s
}

func intArg(args map[string]any, key string) int {
	v, ok := args[key]
	if !ok || v == nil {
		return 0
	}
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case int64:
		return int(n)
	}
	return 0
}

func boolArg(args map[string]any, key string) (bool, bool) {
	v, ok := args[key]
	if !ok || v == nil {
		return false, false
	}
	b, ok := v.(bool)
	return b, ok
}

func envArg(args map[string]any, key string) map[string]string {
	v, ok := args[key]
	if !ok || v == nil {
		return nil
	}
	raw, ok := v.(map[string]any)
	if !ok {
		return nil
	}
	out := make(map[string]string, len(raw))
	for k, val := range raw {
		if val == nil {
			continue
		}
		out[k] = fmt.Sprint(val)
	}
	return out
}

func (r *ShellRuntime) getOrCreateSessionLocked(sessionID string) *shellSession {
	now := time.Now()
	s, ok := r.sessions[sessionID]
	if !ok {
		s = &shellSession{
			cwd:       r.defaultCwd,
			env:       make(map[string]string),
			updatedAt: now,
		}
		r.sessions[sessionID] = s
		for len(r.sessions) > maxSessions {
			var oldestID string
			var oldestTime time.Time
			for id, sess := range r.sessions {
				if id == sessionID {
					continue
				}
				if oldestID == "" || sess.updatedAt.Before(oldestTime) {
					oldestID = id
					oldestTime = sess.updatedAt
				}
			}
			if oldestID == "" {
				break
			}
			delete(r.sessions, oldestID)
		}
	} else {
		s.updatedAt = now
	}
	return s
}

func (r *ShellRuntime) Exec(args map[string]any) (map[string]any, error) {
	command := strArg(args, "command")
	if strings.TrimSpace(command) == "" {
		return nil, errors.New("Parameter 'command' must be a non-empty string.")
	}
	shellPath := strArg(args, "shell")
	if shellPath == "" {
		shellPath = r.defaultShell
	}
	login, _ := boolArg(args, "login")
	sessionID := strArg(args, "session_id")
	requestedCwd := strArg(args, "cwd")
	extraEnv := envArg(args, "env")
	timeoutMs := clampInt(intArg(args, "timeout_ms"), 1000, maxTimeoutMs, defaultTimeoutMs)
	maxOut := clampInt(intArg(args, "max_output_bytes"), 1024, 2*1024*1024, defaultMaxOutput)

	var sessionCwd string
	var sessionEnv map[string]string
	if sessionID != "" {
		r.mu.Lock()
		s := r.getOrCreateSessionLocked(sessionID)
		sessionCwd = s.cwd
		sessionEnv = make(map[string]string, len(s.env)+len(extraEnv))
		for k, v := range s.env {
			sessionEnv[k] = v
		}
		for k, v := range extraEnv {
			s.env[k] = v
			sessionEnv[k] = v
		}
		s.updatedAt = time.Now()
		r.mu.Unlock()
	}

	effectiveCwd, err := r.resolveCwd(requestedCwd, sessionCwd)
	if err != nil {
		return nil, err
	}

	var pwdFile string
	script := command
	var extraPairs []string
	if sessionID != "" {
		tmpDir := os.TempDir()
		if r.isAndroid {
			if st, err := os.Stat("/data/local/tmp"); err == nil && st.IsDir() {
				tmpDir = "/data/local/tmp"
			}
		}
		pwdFile = filepath.Join(tmpDir, fmt.Sprintf(".host-repl-pwd-%s", randomHex(6)))
		script = wrapCommandWithPwdCapture(command)
		extraPairs = append(extraPairs, "__HOST_REPL_PWD_FILE="+pwdFile)
		defer os.Remove(pwdFile)
	}

	startedAt := time.Now()
	cmd := exec.Command(shellPath, buildShellArgs(shellPath, script, login)...)
	cmd.Dir = effectiveCwd
	cmd.Env = mergeEnv(sessionEnv, extraEnv, extraPairs...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	stdoutBuf := newLimitedBuffer(maxOut)
	stderrBuf := newLimitedBuffer(maxOut)
	cmd.Stdout = stdoutBuf
	cmd.Stderr = stderrBuf

	if err := cmd.Start(); err != nil {
		return nil, err
	}

	doneCh := make(chan error, 1)
	go func() {
		doneCh <- cmd.Wait()
	}()

	timedOut := false
	var waitErr error
	timer := time.NewTimer(time.Duration(timeoutMs) * time.Millisecond)
	defer timer.Stop()

	select {
	case waitErr = <-doneCh:
	case <-timer.C:
		timedOut = true
		killProcessGroup(cmd.Process.Pid, syscall.SIGTERM)
		select {
		case waitErr = <-doneCh:
		case <-time.After(2 * time.Second):
			killProcessGroup(cmd.Process.Pid, syscall.SIGKILL)
			waitErr = <-doneCh
		}
	}

	var exitCode any = 0
	var sigName any = nil
	ok := !timedOut && waitErr == nil
	if waitErr != nil {
		var exitErr *exec.ExitError
		if errors.As(waitErr, &exitErr) {
			if ws, okWS := exitErr.Sys().(syscall.WaitStatus); okWS {
				if ws.Signaled() {
					exitCode = nil
					sigName = ws.Signal().String()
				} else {
					exitCode = ws.ExitStatus()
				}
			} else {
				exitCode = exitErr.ExitCode()
			}
		} else {
			exitCode = -1
		}
	}

	finalCwd := effectiveCwd
	if pwdFile != "" {
		if raw, err := os.ReadFile(pwdFile); err == nil {
			captured := strings.TrimSpace(string(raw))
			if captured != "" {
				if st, err := os.Stat(captured); err == nil && st.IsDir() {
					finalCwd = captured
				}
			}
		}
	}

	if sessionID != "" {
		r.mu.Lock()
		if s, exists := r.sessions[sessionID]; exists {
			s.cwd = finalCwd
			s.updatedAt = time.Now()
		}
		r.mu.Unlock()
	}

	stdoutStr, stdoutTrunc := stdoutBuf.StringAndTruncated()
	stderrStr, stderrTrunc := stderrBuf.StringAndTruncated()
	var sessOut any = nil
	if sessionID != "" {
		sessOut = sessionID
	}

	return map[string]any{
		"ok":               ok,
		"exit_code":        exitCode,
		"signal":           sigName,
		"timed_out":        timedOut,
		"cwd":              finalCwd,
		"session_id":       sessOut,
		"duration_ms":      time.Since(startedAt).Milliseconds(),
		"stdout":           stdoutStr,
		"stderr":           stderrStr,
		"stdout_truncated": stdoutTrunc,
		"stderr_truncated": stderrTrunc,
	}, nil
}

func (r *ShellRuntime) ResetSession(sessionID string) (map[string]any, error) {
	sessionID = strings.TrimSpace(sessionID)
	if sessionID == "" {
		return nil, errors.New("Parameter 'session_id' must be a non-empty string.")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if sessionID == "*" {
		count := len(r.sessions)
		r.sessions = make(map[string]*shellSession)
		return map[string]any{
			"ok":            true,
			"cleared":       "*",
			"cleared_count": count,
		}, nil
	}
	_, existed := r.sessions[sessionID]
	delete(r.sessions, sessionID)
	return map[string]any{
		"ok":      true,
		"cleared": sessionID,
		"existed": existed,
	}, nil
}

func (r *ShellRuntime) StartBackground(args map[string]any) (map[string]any, error) {
	command := strArg(args, "command")
	if strings.TrimSpace(command) == "" {
		return nil, errors.New("Parameter 'command' must be a non-empty string.")
	}
	shellPath := strArg(args, "shell")
	if shellPath == "" {
		shellPath = r.defaultShell
	}
	login, _ := boolArg(args, "login")
	sessionID := strArg(args, "session_id")
	requestedCwd := strArg(args, "cwd")
	extraEnv := envArg(args, "env")

	var sessionCwd string
	var sessionEnv map[string]string
	if sessionID != "" {
		r.mu.Lock()
		s := r.getOrCreateSessionLocked(sessionID)
		sessionCwd = s.cwd
		sessionEnv = make(map[string]string, len(s.env))
		for k, v := range s.env {
			sessionEnv[k] = v
		}
		r.mu.Unlock()
	}

	effectiveCwd, err := r.resolveCwd(requestedCwd, sessionCwd)
	if err != nil {
		return nil, err
	}

	cmd := exec.Command(shellPath, buildShellArgs(shellPath, command, login)...)
	cmd.Dir = effectiveCwd
	cmd.Env = mergeEnv(sessionEnv, extraEnv)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	stdoutBuf := newRollingBuffer(bgBufferMaxBytes)
	stderrBuf := newRollingBuffer(bgBufferMaxBytes)
	cmd.Stdout = stdoutBuf
	cmd.Stderr = stderrBuf

	if err := cmd.Start(); err != nil {
		return nil, err
	}

	now := time.Now()
	jobID := "bg_" + randomHex(4)
	job := &bgJob{
		id:        jobID,
		command:   command,
		cwd:       effectiveCwd,
		pid:       cmd.Process.Pid,
		running:   true,
		startedAt: now,
		stdout:    stdoutBuf,
		stderr:    stderrBuf,
	}

	r.mu.Lock()
	r.bgJobs[jobID] = job
	r.bgJobOrder = append(r.bgJobOrder, jobID)
	if len(r.bgJobs) > maxRetainedBgJobs {
		kept := r.bgJobOrder[:0]
		for _, id := range r.bgJobOrder {
			j, exists := r.bgJobs[id]
			if !exists {
				continue
			}
			j.mu.Lock()
			isRunning := j.running
			j.mu.Unlock()
			if len(r.bgJobs) > maxRetainedBgJobs && !isRunning {
				delete(r.bgJobs, id)
				continue
			}
			kept = append(kept, id)
		}
		r.bgJobOrder = kept
	}
	r.mu.Unlock()

	go func() {
		err := cmd.Wait()
		job.mu.Lock()
		defer job.mu.Unlock()
		job.running = false
		job.finishedAt = time.Now()
		if err == nil {
			code := 0
			job.exitCode = &code
			return
		}
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			if ws, ok := exitErr.Sys().(syscall.WaitStatus); ok {
				if ws.Signaled() {
					s := ws.Signal().String()
					job.signal = &s
				} else {
					code := ws.ExitStatus()
					job.exitCode = &code
				}
				return
			}
			code := exitErr.ExitCode()
			job.exitCode = &code
			return
		}
		_, _ = job.stderr.Write([]byte("\n[wait error] " + err.Error() + "\n"))
	}()

	return map[string]any{
		"job_id":     jobID,
		"pid":        job.pid,
		"cwd":        job.cwd,
		"command":    job.command,
		"started_at": now.UTC().Format(time.RFC3339Nano),
	}, nil
}

func (r *ShellRuntime) GetBackgroundStatus(args map[string]any) (map[string]any, error) {
	jobID := strArg(args, "job_id")
	tailBytes := clampInt(intArg(args, "tail_bytes"), 256, bgBufferMaxBytes, defaultBgTailBytes)

	if jobID == "" {
		r.mu.Lock()
		jobs := make([]map[string]any, 0, len(r.bgJobOrder))
		for _, id := range r.bgJobOrder {
			j, ok := r.bgJobs[id]
			if !ok {
				continue
			}
			j.mu.Lock()
			endTime := j.finishedAt
			if endTime.IsZero() {
				endTime = time.Now()
			}
			jobs = append(jobs, map[string]any{
				"job_id":      j.id,
				"pid":         j.pid,
				"running":     j.running,
				"exit_code":   j.exitCode,
				"signal":      j.signal,
				"cwd":         j.cwd,
				"command":     j.command,
				"duration_ms": endTime.Sub(j.startedAt).Milliseconds(),
			})
			j.mu.Unlock()
		}
		r.mu.Unlock()
		return map[string]any{"jobs": jobs}, nil
	}

	r.mu.Lock()
	job, ok := r.bgJobs[jobID]
	r.mu.Unlock()
	if !ok {
		return nil, fmt.Errorf("Background job not found: %s", jobID)
	}

	job.mu.Lock()
	defer job.mu.Unlock()
	endTime := job.finishedAt
	if endTime.IsZero() {
		endTime = time.Now()
	}
	stdoutStr, stdoutTrunc := job.stdout.Tail(tailBytes)
	stderrStr, stderrTrunc := job.stderr.Tail(tailBytes)

	return map[string]any{
		"job_id":           job.id,
		"pid":              job.pid,
		"running":          job.running,
		"exit_code":        job.exitCode,
		"signal":           job.signal,
		"cwd":              job.cwd,
		"command":          job.command,
		"duration_ms":      endTime.Sub(job.startedAt).Milliseconds(),
		"stdout":           stdoutStr,
		"stderr":           stderrStr,
		"stdout_truncated": stdoutTrunc,
		"stderr_truncated": stderrTrunc,
	}, nil
}

func (r *ShellRuntime) KillBackground(args map[string]any) (map[string]any, error) {
	jobID := strArg(args, "job_id")
	if jobID == "" {
		return nil, errors.New("Parameter 'job_id' is required.")
	}
	r.mu.Lock()
	job, ok := r.bgJobs[jobID]
	r.mu.Unlock()
	if !ok {
		return nil, fmt.Errorf("Background job not found: %s", jobID)
	}

	sigName, sig := parseSignal(strArg(args, "signal"))
	job.mu.Lock()
	wasRunning := job.running
	pid := job.pid
	job.mu.Unlock()

	if wasRunning {
		killProcessGroup(pid, sig)
	}
	return map[string]any{
		"job_id":      jobID,
		"pid":         pid,
		"signal_sent": sigName,
		"was_running": wasRunning,
	}, nil
}

func (r *ShellRuntime) GetStats() map[string]any {
	r.mu.Lock()
	defer r.mu.Unlock()
	runningBg := 0
	for _, j := range r.bgJobs {
		j.mu.Lock()
		if j.running {
			runningBg++
		}
		j.mu.Unlock()
	}
	return map[string]any{
		"default_shell":   r.defaultShell,
		"default_cwd":     r.defaultCwd,
		"active_sessions": len(r.sessions),
		"total_bg_jobs":   len(r.bgJobs),
		"running_bg_jobs": runningBg,
	}
}

type imageReadResult struct {
	Path     string
	MimeType string
	Bytes    int
	Data     string
}

func inferImageMimeType(filePath string, data []byte) string {
	if len(data) >= 12 {
		if data[0] == 0x89 && data[1] == 0x50 && data[2] == 0x4e && data[3] == 0x47 {
			return "image/png"
		}
		if data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff {
			return "image/jpeg"
		}
		if data[0] == 0x47 && data[1] == 0x49 && data[2] == 0x46 && data[3] == 0x38 {
			return "image/gif"
		}
		if data[0] == 0x52 && data[1] == 0x49 && data[2] == 0x46 && data[3] == 0x46 &&
			data[8] == 0x57 && data[9] == 0x45 && data[10] == 0x42 && data[11] == 0x50 {
			return "image/webp"
		}
	}
	if len(data) >= 2 && data[0] == 0x42 && data[1] == 0x4d {
		return "image/bmp"
	}
	switch strings.ToLower(filepath.Ext(filePath)) {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	case ".bmp":
		return "image/bmp"
	case ".svg":
		return "image/svg+xml"
	default:
		return "image/png"
	}
}

func (r *ShellRuntime) ReadImage(args map[string]any) (*imageReadResult, error) {
	rawPath := strings.TrimSpace(strArg(args, "path"))
	if rawPath == "" {
		return nil, errors.New("read_image requires a non-empty 'path' string")
	}

	expanded := rawPath
	if expanded == "~" {
		expanded = r.Homedir()
	} else if strings.HasPrefix(expanded, "~/") || strings.HasPrefix(expanded, "~\\") {
		expanded = filepath.Join(r.Homedir(), expanded[2:])
	}
	if !filepath.IsAbs(expanded) {
		expanded = filepath.Join(r.defaultCwd, expanded)
	}
	resolvedPath := filepath.Clean(expanded)

	info, err := os.Stat(resolvedPath)
	if err != nil {
		return nil, fmt.Errorf("failed to stat image %s: %w", resolvedPath, err)
	}
	if info.IsDir() {
		return nil, fmt.Errorf("path is a directory, not an image file: %s", resolvedPath)
	}
	if info.Size() > maxImageBytes {
		return nil, fmt.Errorf("image exceeds %d byte limit (%d bytes): %s", maxImageBytes, info.Size(), resolvedPath)
	}

	data, err := os.ReadFile(resolvedPath)
	if err != nil {
		return nil, fmt.Errorf("failed to read image %s: %w", resolvedPath, err)
	}
	if len(data) > maxImageBytes {
		return nil, fmt.Errorf("image exceeds %d byte limit (%d bytes): %s", maxImageBytes, len(data), resolvedPath)
	}

	mimeType := strings.TrimSpace(strArg(args, "mime_type"))
	if mimeType == "" {
		mimeType = inferImageMimeType(resolvedPath, data)
	}

	return &imageReadResult{
		Path:     resolvedPath,
		MimeType: mimeType,
		Bytes:    len(data),
		Data:     base64.StdEncoding.EncodeToString(data),
	}, nil
}

func (r *ShellRuntime) HostStatus() map[string]any {
	res := map[string]any{
		"ok": true,
		"server": map[string]any{
			"name":    agentServerName,
			"version": agentServerVersion,
		},
		"node_version": runtime.Version() + " (agent-go)",
		"platform":     r.Platform(),
		"arch":         runtime.GOARCH,
		"hostname":     r.Hostname(),
		"user":         r.Username(),
		"uid":          os.Geteuid(),
		"home":         r.Homedir(),
		"pid":          os.Getpid(),
		"uptime_ms":    time.Since(r.startedAt).Milliseconds(),
		"capabilities": r.Capabilities(),
		"shell":        r.GetStats(),
	}
	if r.isAndroid {
		res["android"] = map[string]any{
			"model":           getAndroidProp("ro.product.model"),
			"brand":           getAndroidProp("ro.product.brand"),
			"device":          getAndroidProp("ro.product.device"),
			"android_version": getAndroidProp("ro.build.version.release"),
			"sdk":             getAndroidProp("ro.build.version.sdk"),
		}
	}
	return res
}

func (r *ShellRuntime) CleanupAll() {
	r.mu.Lock()
	jobs := make([]*bgJob, 0, len(r.bgJobs))
	for _, j := range r.bgJobs {
		jobs = append(jobs, j)
	}
	r.mu.Unlock()

	for _, j := range jobs {
		j.mu.Lock()
		running := j.running
		pid := j.pid
		j.mu.Unlock()
		if running {
			killProcessGroup(pid, syscall.SIGTERM)
		}
	}
}
