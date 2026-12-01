/**
 * 把 `kerno-data` 里的 `==高亮==` 迁移成 `<mark>高亮</mark>`。
 *
 * **迁移 = 让解析器自己重写一遍**，不是拿正则替换。
 * 理由是 Task 2 那条用例逼出来的：`0254-factor-combinations` 里写的是
 * `==**3. 数学运算…i==`（`**` 没闭合），而前文有个 `target**0.5` ——
 * 解析器把那两个 `**` 配成一对，把 `==` 吃进了粗体里。正则不知道这件事，
 * 它会把那段改成解析器读不出来的样子。
 *
 * 所以这里跑的就是产品代码本身：md → parseMarkdown → renderBlocks →
 * domToMarkdown。产出必然是「面板读进去再写出来」的那个形态，
 * 和往返闸门钉的是同一件事。
 *
 *   node harness/migrate-mark.mjs --dry   # 只报告，不写
 *   node harness/migrate-mark.mjs         # 真写
 */
import { build } from "esbuild";
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";

const DATA = `${process.env.HOME}/Desktop/code/kerno-data/problems`;
const DRY = process.argv.includes("--dry");

if (!existsSync(DATA)) {
  console.error(`没找到 ${DATA}`);
  process.exit(2);
}

// 产品代码打一份出来，在 jsdom 里跑 —— renderBlocks 要 document
const dir = mkdtempSync(join(tmpdir(), "kerno-mig-"));
const entry = join(dir, "entry.ts");
writeFileSync(
  entry,
  `export { parseMarkdown } from "${process.cwd()}/src/content/markdown.ts";
export { renderBlocks } from "${process.cwd()}/src/panel/markdownDom.ts";
export { domToMarkdown } from "${process.cwd()}/src/panel/domToMarkdown.ts";`,
);
await build({ entryPoints: [entry], bundle: true, format: "esm", outfile: join(dir, "m.mjs"), logLevel: "silent" });

const dom = new JSDOM("<!doctype html><body></body>");
globalThis.document = dom.window.document;
globalThis.Node = dom.window.Node;
globalThis.Element = dom.window.Element;
const { parseMarkdown, renderBlocks, domToMarkdown } = await import(`file://${join(dir, "m.mjs")}`);

const rewrite = (md) => {
  const host = document.createElement("div");
  host.append(renderBlocks(parseMarkdown(md)));
  return domToMarkdown(host);
};

let changed = 0;
let same = 0;
const suspicious = [];
for (const d of readdirSync(DATA)) {
  const f = `${DATA}/${d}/review.md`;
  if (!existsSync(f)) continue;
  const raw = readFileSync(f, "utf8");
  const body = raw.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  const next = rewrite(body);
  if (next === body) {
    same += 1;
    continue;
  }
  changed += 1;
  // 唯一该变的就是高亮那一种写法。把两边的高亮都归一到 == 再比 ——
  // 还剩差异就是**真差异**，那种文件要停下来人看。
  const flat = (t) => t.replace(/<mark>/g, "==").replace(/<\/mark>/g, "==");
  if (flat(next) !== flat(body)) suspicious.push(d);
  // 文件尾补回一个换行（往返比的是规范化之后的正文）
  if (!DRY) writeFileSync(f, `${next}\n`);
}

console.log(`${DRY ? "[干跑] " : ""}改了 ${changed} 份，没动 ${same} 份`);
if (suspicious.length > 0) {
  console.log(`\n⚠️ 这 ${suspicious.length} 份除了高亮之外还有别的变化，停下来人看：`);
  for (const d of suspicious) console.log(`   ${d}`);
  process.exit(1);
}
console.log("除了高亮那一种写法，其余逐字节未动");
