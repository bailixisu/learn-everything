import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { postGlyphs } from "./post-glyphs.mjs";

test("shares Chinese glyphs across posts without taking over Latin text", t => {
  const dir = mkdtempSync(join(tmpdir(), "post-glyphs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "series"));
  writeFileSync(join(dir, "_plan.md"), "忽略");
  writeFileSync(join(dir, "first.md"), "“图”，ViT 100%");
  writeFileSync(join(dir, "series/next.mdx"), "图文。");
  assert.equal(postGlyphs(dir), "“”。图文，");
});
