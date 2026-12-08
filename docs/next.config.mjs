import path from "node:path";
import { createMDX } from "fumadocs-mdx/next";

const withMDX = createMDX();

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";

/** @type {import('next').NextConfig} */
const config = {
  output: "export",
  trailingSlash: true,
  images: {
    unoptimized: true,
  },
  turbopack: {
    // The whole repository: the theme is the hub's own, from ../src/ui.
    root: path.dirname(import.meta.dirname),
  },
  ...(basePath ? { basePath } : {}),
};

export default withMDX(config);
