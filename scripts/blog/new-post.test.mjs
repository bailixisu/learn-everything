import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { POSTS_DIR, readPost } from "./post-meta.mjs";

function workspace(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), "learn-blog-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (script, ...args) =>
    spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, script), ...args],
      { cwd, encoding: "utf8" }
    );
  return { cwd, run };
}

test("creates local drafts with matching metadata and stable preview paths", t => {
  const { cwd, run } = workspace(t);
  const title = '测试: "引号" # 标签\ndraft: false';
  for (const [slug, type] of [
    ["knowledge/math/linear-algebra/test", "knowledge"],
    ["projects/demo/test", "project"],
    ["thoughts/test", "thought"],
  ]) {
    const result = run("new-post.mjs", slug, title);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(`http://localhost:4321/posts/${slug}`));
    const file = path.join(cwd, POSTS_DIR, slug + ".md");
    const { data } = readPost(file);
    assert.equal(data.type, type);
    assert.equal(data.project, type === "project" ? "demo" : undefined);
    assert.equal(data.title, title);
    assert.equal(data.draft, true);
    assert.match(data.pubDatetime, /\+08:00$/);
    assert.ok(Math.abs(Date.parse(data.pubDatetime) - Date.now()) < 10000);
    assert.equal(run("check-post.mjs", file, "--publish").status, 1);
    const draft = readFileSync(file, "utf8");
    assert.equal(run("new-post.mjs", slug, "另一篇").status, 1);
    assert.equal(readFileSync(file, "utf8"), draft);
    const ready = draft
      .replace('description: ""', "description: 摘要")
      .replace("\ndraft: true", "\ndraft: false");
    writeFileSync(file, ready);
    assert.equal(run("check-post.mjs", file, "--publish").status, 1);
    writeFileSync(file, ready + "\n正文\n");
    assert.equal(run("check-post.mjs", file, "--publish").status, 0);
  }
});

test("rejects ambiguous paths and existing MDX articles", t => {
  const { cwd, run } = workspace(t);
  for (const slug of [
    "thoughts/../test",
    "unknown/test",
    "projects/test",
    "thoughts/index",
    "thoughts/test.md",
    "knowledge/demo-assets/test",
    "constructor/test/test",
  ]) {
    assert.equal(run("new-post.mjs", slug, "测试").status, 2);
  }
  assert.equal(run("new-post.mjs", "thoughts/test", "测试").status, 0);
  writeFileSync(path.join(cwd, POSTS_DIR, "thoughts/existing.mdx"), "");
  assert.equal(run("new-post.mjs", "thoughts/existing", "测试").status, 1);
});
