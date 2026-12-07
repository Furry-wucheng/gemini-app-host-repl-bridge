import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { createLocalToolExecutor } from "../src/mcp/server.js";
import { unwrapToolResult } from "../src/mcp/upstream/manager.js";
import { JsReplRuntime } from "../src/runtime/js-repl.js";
import { ShellRuntime } from "../src/runtime/shell.js";

// Valid 1x1 transparent PNG
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const SAMPLE_PNG_BYTES = Buffer.from(SAMPLE_PNG_BASE64, "base64");

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-img-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (let dir = tmpDirs.pop(); dir; dir = tmpDirs.pop()) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("js_eval emitImage and upstream image auto-save", () => {
  it("returns only a text block when emitImage is not called", async () => {
    const shellRuntime = new ShellRuntime();
    const jsRepl = new JsReplRuntime();
    const callTool = createLocalToolExecutor({ shellRuntime, jsRepl });

    const res = await callTool("js_eval", { session_id: "img-test-1", code: "1 + 2" });
    expect(res.isError).toBe(false);
    expect(res.content).toHaveLength(1);
    expect(res.content[0]?.type).toBe("text");
    const parsed = JSON.parse((res.content[0] as { text: string }).text);
    expect(parsed.emitted_images).toBeUndefined();
    shellRuntime.cleanupAll();
  });

  it("attaches native MCP image blocks for emitImage(path) and emitImage(Buffer) without leaking base64 into text", async () => {
    const dir = makeTmpDir();
    const imgPath = path.join(dir, "sample.png");
    fs.writeFileSync(imgPath, SAMPLE_PNG_BYTES);

    const shellRuntime = new ShellRuntime();
    const jsRepl = new JsReplRuntime();
    const callTool = createLocalToolExecutor({ shellRuntime, jsRepl });

    const res = await callTool("js_eval", {
      session_id: "img-test-2",
      cwd: dir,
      code: `
        const a = emitImage("./sample.png");
        const b = emitImage(Buffer.from("${SAMPLE_PNG_BASE64}", "base64"));
        ({ a, b });
      `,
    });

    expect(res.isError).toBe(false);
    expect(res.content).toHaveLength(3);
    const textBlock = res.content[0] as { type: "text"; text: string };
    expect(textBlock.type).toBe("text");
    expect(textBlock.text).not.toContain(SAMPLE_PNG_BASE64);
    const parsed = JSON.parse(textBlock.text);
    expect(parsed.ok).toBe(true);
    expect(parsed.emitted_images).toBe(2);

    const img1 = res.content[1] as { type: "image"; data: string; mimeType: string };
    const img2 = res.content[2] as { type: "image"; data: string; mimeType: string };
    expect(img1).toEqual({ type: "image", data: SAMPLE_PNG_BASE64, mimeType: "image/png" });
    expect(img2).toEqual({ type: "image", data: SAMPLE_PNG_BASE64, mimeType: "image/png" });

    // Next eval should not retain previous images
    const nextRes = await callTool("js_eval", { session_id: "img-test-2", code: "'clean'" });
    expect(nextRes.content).toHaveLength(1);
    shellRuntime.cleanupAll();
  });

  it("auto-saves upstream MCP images to disk and allows single-turn viewing via emitImage(res.images[0])", async () => {
    const dir = makeTmpDir();
    const imageDir = path.join(dir, "tmp", "images");

    const mockUpstreamResult: CallToolResult = {
      isError: false,
      content: [
        { type: "text", text: "Captured screenshot" },
        { type: "image", data: SAMPLE_PNG_BASE64, mimeType: "image/png" },
      ],
    };

    const mockMcp = {
      cua: {
        screenshot: async () => unwrapToolResult(mockUpstreamResult, {}, imageDir),
      },
    };

    const shellRuntime = new ShellRuntime();
    const jsRepl = new JsReplRuntime({ extraGlobals: { mcp: mockMcp } });
    const callTool = createLocalToolExecutor({ shellRuntime, jsRepl });

    // 1. Without emitImage: image is saved to disk, zero image blocks attached
    const savedOnly = await callTool("js_eval", {
      session_id: "img-test-3",
      code: `
        const r = await mcp.cua.screenshot();
        r;
      `,
    });
    expect(savedOnly.isError).toBe(false);
    expect(savedOnly.content).toHaveLength(1);
    const savedText = (savedOnly.content[0] as { text: string }).text;
    expect(savedText).not.toContain(SAMPLE_PNG_BASE64);
    expect(savedText).toContain(".png");

    // 2. With emitImage(r.images[0]): image block is attached in the same js_eval call
    const withImage = await callTool("js_eval", {
      session_id: "img-test-3",
      code: `
        const r = await mcp.cua.screenshot();
        emitImage(r.images[0]);
        r.text;
      `,
    });
    expect(withImage.isError).toBe(false);
    expect(withImage.content).toHaveLength(2);
    const imgBlock = withImage.content[1] as { type: "image"; data: string; mimeType: string };
    expect(imgBlock).toEqual({
      type: "image",
      data: SAMPLE_PNG_BASE64,
      mimeType: "image/png",
    });

    const savedFiles = fs.readdirSync(imageDir);
    expect(savedFiles.length).toBe(2);
    const firstFile = savedFiles[0];
    expect(firstFile).toBeDefined();
    if (firstFile) {
      expect(fs.readFileSync(path.join(imageDir, firstFile))).toEqual(SAMPLE_PNG_BYTES);
    }
    shellRuntime.cleanupAll();
  });
});
