import { rehypeCodeDefaultOptions } from "fumadocs-core/mdx-plugins";
import { defineConfig, defineDocs } from "fumadocs-mdx/config";

export const docs = defineDocs({
  dir: "content/docs",
});

export default defineConfig({
  mdxOptions: {
    // theme.css shows what you type into a machine differently from what you write in a file.
    rehypeCodeOptions: { ...rehypeCodeDefaultOptions, addLanguageClass: true },
  },
});
