package main

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestReadImage(t *testing.T) {
	rt := NewShellRuntime()
	tmpDir := t.TempDir()

	// Minimal PNG magic header + IHDR bytes
	pngBytes := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	}
	pngPath := filepath.Join(tmpDir, "screen.png")
	if err := os.WriteFile(pngPath, pngBytes, 0o644); err != nil {
		t.Fatal(err)
	}

	// JPEG magic bytes saved with .png extension -> magic bytes should win
	jpegBytes := []byte{0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01}
	jpegPath := filepath.Join(tmpDir, "wrong-ext.png")
	if err := os.WriteFile(jpegPath, jpegBytes, 0o644); err != nil {
		t.Fatal(err)
	}

	client, err := NewAgentClient(AgentConfig{
		HubURL:    "http://localhost:1",
		NodeToken: "test-token",
	}, rt)
	if err != nil {
		t.Fatal(err)
	}

	res := client.dispatchTool("read_image", map[string]any{"path": pngPath})
	if res.IsError {
		t.Fatalf("expected success, got error: %+v", res)
	}
	if len(res.Content) != 2 {
		t.Fatalf("expected 2 content blocks (text + image), got %d: %+v", len(res.Content), res.Content)
	}
	if res.Content[0].Type != "text" || !strings.Contains(res.Content[0].Text, "image/png") {
		t.Fatalf("unexpected metadata block: %+v", res.Content[0])
	}
	if res.Content[1].Type != "image" || res.Content[1].MimeType != "image/png" {
		t.Fatalf("unexpected image block: %+v", res.Content[1])
	}
	decoded, err := base64.StdEncoding.DecodeString(res.Content[1].Data)
	if err != nil || string(decoded) != string(pngBytes) {
		t.Fatalf("decoded image bytes mismatch: err=%v len=%d", err, len(decoded))
	}

	// Magic-byte sniffing overrides extension
	resJpeg := client.dispatchTool("read_image", map[string]any{"path": jpegPath})
	if resJpeg.IsError || len(resJpeg.Content) != 2 || resJpeg.Content[1].MimeType != "image/jpeg" {
		t.Fatalf("expected image/jpeg from magic bytes, got %+v", resJpeg)
	}

	// Explicit mime_type override
	resCustom := client.dispatchTool("read_image", map[string]any{
		"path":      pngPath,
		"mime_type": "image/webp",
	})
	if resCustom.IsError || resCustom.Content[1].MimeType != "image/webp" {
		t.Fatalf("expected explicit image/webp override, got %+v", resCustom)
	}

	// Missing path / nonexistent file / directory should return isError=true
	if r := client.dispatchTool("read_image", map[string]any{}); !r.IsError {
		t.Fatalf("expected error for missing path")
	}
	if r := client.dispatchTool("read_image", map[string]any{"path": filepath.Join(tmpDir, "missing.png")}); !r.IsError {
		t.Fatalf("expected error for missing file")
	}
	if r := client.dispatchTool("read_image", map[string]any{"path": tmpDir}); !r.IsError {
		t.Fatalf("expected error for directory path")
	}

	// Verify capabilities include read_image
	hasReadImage := false
	for _, cap := range rt.Capabilities() {
		if cap == "read_image" {
			hasReadImage = true
			break
		}
	}
	if !hasReadImage {
		t.Fatalf("expected read_image in Capabilities(), got %v", rt.Capabilities())
	}
}
