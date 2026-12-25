import { globSync, readFileSync } from "node:fs";
import { POSTS_DIR } from "./post-meta.mjs";

// Leave Latin text to Fraunces. Sorting keeps the shared font cacheable
// when articles change but their combined character set stays the same.
export function postGlyphs(directory = POSTS_DIR) {
  const glyphs = new Set();
  for (const file of globSync(`${directory}/**/[^_]*.{md,mdx}`)) {
    const source = readFileSync(file, "utf8");
    const chars = source.match(
      /[\p{Script=Han}“”‘’…—\u3000-\u303f\uff01-\uff60]/gu
    );
    for (const char of chars ?? []) glyphs.add(char);
  }
  return [...glyphs].sort().join("");
}
