import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const page = path => readFileSync(join("dist", path, "index.html"), "utf8");
const home = page("/");

test("hero uses a smaller mobile asset and prioritizes the first paint", () => {
  const picture = home.match(/<picture>(.*?)<\/picture>/s)[1];
  const mobile = picture.match(/srcset="([^"]+)"/)[1];
  const desktop = picture.match(/src="([^"]+)"/)[1];
  assert.match(picture, /fetchpriority="high"/);
  const bytes = src => statSync(join("dist", src)).size;
  assert.ok(bytes(mobile) < bytes(desktop));
  assert.ok(bytes(desktop) < 40000);
  assert.doesNotMatch(home, /favicon\.ico/);
});

test("lazy article covers match their destination artwork and palette", () => {
  const cards = [
    ...home.matchAll(
      /<a href="([^"]+)" class="folio post-scene" style="([^"]+)">\s*<picture>\s*(?:<source[^>]*srcset="([^"]+)">\s*)?<img src="([^"]+)"([^>]*)>/g
    ),
  ];
  assert.ok(cards.length);
  for (const [
    index,
    [, url, palette, deferred, src, attrs],
  ] of cards.entries()) {
    const image = deferred ?? src;
    assert.equal(src.startsWith("data:"), index > 0);
    assert.match(attrs, /loading="lazy"/);
    const post = page(decodeURI(url));
    assert.ok(post.includes(palette), url);
    assert.ok(post.includes(image), url);
    const wide = post.match(
      /<div class="post-horizon"[^>]*>\s*<picture>\s*<source[^>]+srcset="([^"]+)"/
    )[1];
    assert.notEqual(wide, image);
    assert.ok(statSync(join("dist", wide)).size < 45000);
  }
});
