import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { KEBAB, POSTS_DIR, TYPE_BY_DIR, postUrl, print } from "./post-meta.mjs";

const [slug, title, ...extra] = process.argv.slice(2);
const parts = slug?.split("/") ?? [];
const [section, topic] = parts;
if (
  !Object.hasOwn(TYPE_BY_DIR, section) ||
  parts.length < (section === "thoughts" ? 2 : 3) ||
  !parts.every(part => KEBAB.test(part) && !part.endsWith("-assets")) ||
  parts.at(-1) === "index" ||
  !title?.trim() ||
  extra.length
) {
  print('用法：npm run new:post -- thoughts/my-note "文章标题"');
  print(
    "路径也可用 knowledge/<topic>/<slug> 或 projects/<project>/<slug>，不带扩展名。"
  );
  process.exit(2);
}

const rel = `${slug}.md`;
const file = path.join(POSTS_DIR, rel);
const type = TYPE_BY_DIR[section];
const tag = { knowledge: "学习笔记", project: "项目记录", thought: "随笔" }[
  type
];
const localTime = new Date(Date.now() + 8 * 3600_000)
  .toISOString()
  .slice(0, 19);
const draft = [
  "---",
  `title: ${JSON.stringify(title.trim())}`,
  'description: ""',
  `pubDatetime: ${localTime}+08:00`,
  "featured: false",
  "draft: true",
  `type: ${type}`,
  ...(type === "project" ? [`project: ${JSON.stringify(topic)}`] : []),
  "tags:",
  `  - ${tag}`,
  "---",
  "",
].join("\n");

if (existsSync(file) || existsSync(`${file}x`)) {
  print(`同名文章已存在：${slug}`);
  process.exit(1);
}
mkdirSync(path.dirname(file), { recursive: true });
writeFileSync(file, draft, { flag: "wx" });
print(`本地草稿：${file}（请填写 description、标签和正文）`);
print(
  `预览：npm run dev → http://localhost:4321${new URL(postUrl(rel)).pathname}`
);
print(`检查：npm run check:post -- ${file}`);
