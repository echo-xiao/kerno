// 把设计稿的 01 屏和真面板分别用 headless Chrome 渲染，读**计算值**逐项对比。
//
// 为什么不是看截图：2A 那次「字体、颜色、大小是否一样」靠眼睛看了两轮都没看出
// 按钮用的是 Arial、行高是 51 而不是 40。计算值不会客气。
//
// 用法：node harness/compare-deck.mjs
import { build } from "esbuild";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DECK =
  "/Users/echoooooo/Desktop/code/leetcode-journey/docs/design/leet-jounry-ui.html";

// 要比的属性。只挑**会被看出来**的：尺寸、字体、颜色、间距。
const PROPS = [
  "height",
  "font-size",
  "font-family",
  "font-weight",
  "line-height",
  "color",
  "padding-top",
  "padding-left",
  "background-color",
  "border-bottom-width",
  "border-bottom-style",
  "border-bottom-color",
];

// 两边的选择器。稿子的 01 屏在第一个 .today-reviews 里。
const TARGETS = [
  ["行", "A"],
  ["旗标", "A .flag"],
  ["标题", "A .qmain > b"],
  ["副标题", "A .qsub"],
  ["难度", "A .difficulty"],
];

// 必须等 load：module script 是延迟执行的，普通 script 会比面板渲染更早跑，
// 那样量到的是一个空的 #root。
const MEASURE = (rootSel) => `
window.addEventListener("load", () => {
  const root = document.querySelector(${JSON.stringify(rootSel)});
  const out = {};
  for (const [name, sel] of ${JSON.stringify(TARGETS)}) {
    const real = sel.replace("A", ${JSON.stringify(rootSel)} + " .q");
    const node = document.querySelector(real);
    if (!node) { out[name] = null; continue; }
    const cs = getComputedStyle(node);
    out[name] = Object.fromEntries(${JSON.stringify(PROPS)}.map((p) => [p, cs.getPropertyValue(p)]));
  }
  const bar = root.querySelector(".pbar") ?? root.closest(".panel")?.querySelector(".pbar");
  const first = root.querySelector(".q");
  out["__gap"] = bar && first
    ? Math.round(first.getBoundingClientRect().top - bar.getBoundingClientRect().bottom)
    : null;
  const pre = document.createElement("pre");
  pre.id = "kerno-measure";
  pre.textContent = JSON.stringify(out);
  document.body.append(pre);
});
`;

async function measure(html, rootSel, dir, name) {
  const file = join(dir, `${name}.html`);
  await writeFile(file, html.replace("</body>", `<script>${MEASURE(rootSel)}</script></body>`));
  const { stdout } = await run(
    CHROME,
    ["--headless=new", "--disable-gpu", "--virtual-time-budget=3000", "--dump-dom", `file://${file}`],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  const m = stdout.match(/<pre id="kerno-measure">([\s\S]*?)<\/pre>/);
  if (!m) throw new Error(`${name}: 没有量到东西 —— 页面可能没渲染`);
  return JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
}

const dir = await mkdtemp(join(tmpdir(), "kerno-cmp-"));

// 面板：把 preview.ts 打成一个 bundle，和 panel.css 一起装进一页。
await build({
  entryPoints: ["harness/preview.ts"],
  bundle: true,
  format: "esm",
  target: "chrome120",
  outfile: join(dir, "preview.js"),
  define: { __GITHUB_CLIENT_ID__: '""' },
  logLevel: "warning",
});
const css = await readFile("public/panel.css", "utf8");
const js = await readFile(join(dir, "preview.js"), "utf8");
const panelHtml = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<style>${css}</style></head><body><div id="root"></div>
<script type="module">${js}</script></body></html>`;

const deck = await readFile(DECK, "utf8");

const mine = await measure(panelHtml, "#root", dir, "panel");
const theirs = await measure(deck, ".today-reviews", dir, "deck");

// 已知且刻意的偏差，逐条写清是什么、为什么。没写在这里的差异就是 bug。
const ALLOWED = new Map([
  // 稿子行内文字是 line-height: 1.55，令牌表只有 1.2 / 1.4 / 1.7（§3.4）。
  // 落到 1.4。下面四项全是这一个决定的后果：
  ["行/line-height", "稿子 1.55 不在令牌表，落到 --lh-snug 1.4"],
  ["旗标/line-height", "同上"],
  ["标题/line-height", "同上"],
  ["旗标/height", "行高 1.55→1.4 的后果：18.2 对 20.15"],
  ["标题/height", "同上"],
  // 稿子行高 40.14 = 20.15 行盒 + 上下各 10 的内边距，刚好挤破 min-height: 40。
  // 面板是 min-height 40 + 居中，正好 40。差 0.14px。
  ["行/height", "稿子 40.14 是行盒挤破了 40；面板正好 40"],
  // 稿子的 .q 是个没写 color 的 <a>，计算值是 UA 的链接蓝。它永远看不见 ——
  // 行里每一处文字（b / .qsub / .flag / .due）都自己指定了颜色。面板写了
  // color: inherit，不依赖「反正看不见」。
  ["行/color", "稿子是 UA 链接蓝但从不可见；面板显式 inherit"],
  // 两边 border-bottom-width 都是 0 / none，颜色跟着各自的 color 走，画不出来。
  ["行/border-bottom-color", "宽度是 0，这个颜色永远画不出来；跟着上面那条 color"],
  // 同一个行高用两种方式达成：稿子给内边距，面板给 min-height + 居中。
  ["行/padding-top", "稿子靠 padding 撑高，面板靠 min-height 居中，结果同为 40"],
]);

let bad = 0;

// 标题栏到第一行的空隙。2B-2 在这里查出面板多了 16px —— 稿子用
// `.pbody:has(> .today-reviews) { padding-top: 0 }` 把它压掉了，面板漏了这条。
// 这个差异不在任何单个选择器的计算值里，只有量布局才看得见。
{
  const same = theirs.__gap === mine.__gap;
  if (!same) bad += 1;
  console.log(`\n标题栏到第一行：稿子 ${theirs.__gap} | 面板 ${mine.__gap}${same ? "" : "  ✗"}`);
}

for (const [name] of TARGETS) {
  const a = theirs[name];
  const b = mine[name];
  if (!a || !b) {
    console.log(`\n${name}: 稿子=${a ? "有" : "没量到"} 面板=${b ? "有" : "没量到"}`);
    if (!a || !b) bad += 1;
    continue;
  }
  console.log(`\n${name}`);
  for (const p of PROPS) {
    const same = a[p] === b[p];
    const key = `${name}/${p}`;
    const mark = same ? "  " : ALLOWED.has(key) ? "~ " : "✗ ";
    if (!same && !ALLOWED.has(key)) bad += 1;
    if (!same) {
      const why = ALLOWED.get(key);
      console.log(`${mark}${p}: 稿子 ${a[p]} | 面板 ${b[p]}${why ? `  —— ${why}` : ""}`);
    }
    else console.log(`${mark}${p}: ${a[p]}`);
  }
}

console.log(`\n${bad === 0 ? "一致（已知偏差已标 ~）" : `有 ${bad} 处不一致`}`);
process.exit(bad === 0 ? 0 : 1);
