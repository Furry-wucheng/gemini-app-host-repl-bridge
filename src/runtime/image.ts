import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export interface ReadImageResult {
  path: string;
  mimeType: string;
  bytes: number;
  data: string;
}

export function expandHomePath(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

export function inferImageMimeType(filePath?: string, buf?: Buffer): string {
  if (buf && buf.length >= 12) {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return "image/png";
    }
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return "image/jpeg";
    }
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
      return "image/gif";
    }
    if (
      buf[0] === 0x52 &&
      buf[1] === 0x49 &&
      buf[2] === 0x46 &&
      buf[3] === 0x46 &&
      buf[8] === 0x57 &&
      buf[9] === 0x45 &&
      buf[10] === 0x42 &&
      buf[11] === 0x50
    ) {
      return "image/webp";
    }
  }
  if (buf && buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return "image/bmp";
  }
  const ext = filePath ? path.extname(filePath).toLowerCase() : "";
  switch (ext) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".bmp":
      return "image/bmp";
    case ".svg":
      return "image/svg+xml";
    default:
      return "image/png";
  }
}

export function readImageFile(
  rawPath: string,
  opts?: { cwd?: string; mimeType?: string },
): ReadImageResult {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new Error("read_image requires a non-empty 'path' string.");
  }
  const baseDir = opts?.cwd || os.homedir();
  const resolvedPath = path.resolve(baseDir, expandHomePath(trimmed));
  const stat = fs.statSync(resolvedPath);
  if (stat.isDirectory()) {
    throw new Error(`Path is a directory, not an image file: ${resolvedPath}`);
  }
  if (stat.size > MAX_IMAGE_BYTES) {
    throw new Error(
      `Image exceeds ${MAX_IMAGE_BYTES} byte limit (${stat.size} bytes): ${resolvedPath}`,
    );
  }
  const buf = fs.readFileSync(resolvedPath);
  if (buf.length > MAX_IMAGE_BYTES) {
    throw new Error(
      `Image exceeds ${MAX_IMAGE_BYTES} byte limit (${buf.length} bytes): ${resolvedPath}`,
    );
  }
  const mimeType = opts?.mimeType?.trim() || inferImageMimeType(resolvedPath, buf);
  return {
    path: resolvedPath,
    mimeType,
    bytes: buf.length,
    data: buf.toString("base64"),
  };
}
