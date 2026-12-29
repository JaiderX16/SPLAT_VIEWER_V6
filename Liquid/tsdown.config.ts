import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Features, transform } from "lightningcss";
import { defineConfig, type UserConfig } from "tsdown";

// Bundles `./styles.css?inline` as a minified string, as Vite does, so the
// components can insert their own styles.
const targets = { safari: 16 << 16, chrome: 111 << 16, firefox: 113 << 16 };

// Naming the browsers keeps -webkit-backdrop-filter, which Safari needed until 18.
// :dir() is kept as written: for Chrome before 120 it would be rewritten as a list of
// languages, which a page set right-to-left by its dir attribute alone doesn't match.
// The stylesheet gives those browsers the dir attribute instead, under @supports.
const minified = (file: string): string =>
  transform({ filename: file, code: readFileSync(file), minify: true, targets, exclude: Features.DirSelector }).code.toString();

const inlineCss = {
  name: "inline-css",
  resolveId(source: string, importer: string | undefined) {
    if (source.endsWith(".css?inline") && importer) return resolve(dirname(importer), source);
  },
  load(id: string) {
    if (!id.endsWith(".css?inline")) return;
    return `export default ${JSON.stringify(minified(id.slice(0, -"?inline".length)))};`;
  },
};

// The same stylesheet as a file, for a page that links to it.
const cssFile = {
  name: "css-file",
  generateBundle(this: { emitFile(file: { type: "asset"; fileName: string; source: string }): void }) {
    this.emitFile({ type: "asset", fileName: "styles.css", source: minified("src/styles.css") });
  },
};

const config: UserConfig = defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  platform: "neutral",
  dts: true,
  hash: false,
  plugins: [inlineCss, cssFile],
  banner: ({ fileName }) => (/^index\.c?js$/.test(fileName) ? '"use client";' : undefined),
});

export default config;
