import { readFileSync, writeFileSync } from "node:fs";
import subsetFont from "subset-font";
import { postGlyphs } from "./post-glyphs.mjs";

const sourceFont = readFileSync(
  new URL(
    import.meta
      .resolve("@fontsource/lxgw-wenkai/files/lxgw-wenkai-latin-500-normal.woff2")
  )
);
const font = await subsetFont(sourceFont, postGlyphs(), {
  targetFormat: "woff2",
});
writeFileSync("src/assets/wenkai.woff2", font);
