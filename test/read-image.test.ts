import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalToolExecutor } from "../src/mcp/server.js";
import { JsReplRuntime } from "../src/runtime/js-repl.js";
import { ShellRuntime } from "../src/runtime/shell.js";

const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const JPEG_HEADER = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);

describe("read_image MCP tool", () => {
  let tmpDir: string;
  let executeTool: ReturnType<typeof createLocalToolExecutor>;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "host-repl-read-image-"));
    executeTool = createLocalToolExecutor({
      shellRuntime: new ShellRuntime(),
      jsRepl: new JsReplRuntime(),
    });
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reads a PNG file and returns text metadata plus native MCP image block", async () => {
    const imgPath = path.join(tmpDir, "screen.png");
    fs.writeFileSync(imgPath, PNG_HEADER);

    const res = await executeTool("read_image", { path: imgPath });
    expect(res.isError).toBe(false);
    expect(res.content).toHaveLength(2);
    expect(res.content[0].type).toBe("text");
    const meta = JSON.parse((res.content[0] as { type: "text"; text: string }).text);
    expect(meta.ok).toBe(true);
    expect(meta.mimeType).toBe("image/png");
    expect(meta.bytes).toBe(PNG_HEADER.length);

    expect(res.content[1]).toEqual({
      type: "image",
      mimeType: "image/png",
      data: PNG_HEADER.toString("base64"),
    });
  });

  it("detects MIME type from magic bytes over extension and honors explicit mime_type", async () => {
    const wrongExtPath = path.join(tmpDir, "photo.png");
    fs.writeFileSync(wrongExtPath, JPEG_HEADER);

    const res = await executeTool("read_image", { path: wrongExtPath });
    expect(res.isError).toBe(false);
    expect((res.content[1] as { type: "image"; mimeType: string }).mimeType).toBe("image/jpeg");

    const custom = await executeTool("read_image", { path: wrongExtPath, mime_type: "image/webp" });
    expect(custom.isError).toBe(false);
    expect((custom.content[1] as { type: "image"; mimeType: string }).mimeType).toBe("image/webp");
  });

  it("returns an error for missing path, nonexistent file, or directory", async () => {
    const empty = await executeTool("read_image", {});
    expect(empty.isError).toBe(true);

    const missing = await executeTool("read_image", { path: path.join(tmpDir, "nope.png") });
    expect(missing.isError).toBe(true);

    const dir = await executeTool("read_image", { path: tmpDir });
    expect(dir.isError).toBe(true);
  });
});
