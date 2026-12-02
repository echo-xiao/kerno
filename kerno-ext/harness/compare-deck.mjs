// 把设计稿的 01 屏和真面板分别用 headless Chrome 渲染，读**计算值**逐项对比。
//
// 为什么不是看截图：2A 那次「字体、颜色、大小是否一样」靠眼睛看了两轮都没看出
// 按钮用的是 Arial、行高是 51 而不是 40。计算值不会客气。
//
// 用法：node harness/compare-deck.mjs [light|dark]（默认 light）
//
// **外观必须显式指定。** headless Chrome 默认跟宿主的系统外观走，于是同一份代码
// 白天跑和晚上跑会得到不同的结论 —— 2026-12-01 就这么漏过一次：浅色下面板的
// --accent-soft 一直和稿子差 .12 / .14，但那几天比对都是在深色下跑的（两边都是
// .18），脚本报的是「一致」。一个结论取决于跑它的时间的验证脚本，比没有更糟。
//
// 两套都要跑：npm run compare（= light && dark）。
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

// 实测（三个值各试一次）：0 = 深色，1 = 浅色，2 = 两个 media query 都不匹配。
// 不传这个 flag 时跟宿主走 —— 正是上面说的那个坑。
const SCHEMES = { light: 1, dark: 0 };
const THEME = process.argv[2] ?? "light";
if (!(THEME in SCHEMES)) {
  console.error(`外观只能是 light 或 dark，收到：${THEME}`);
  process.exit(2);
}

async function render(html, dir, name, script) {
  const file = join(dir, `${name}.html`);
  // 插在**最后一个** </body> 前面：面板的 bundle 里自己就有一个 "</body>" 字符串
  // （PNG 导出拼 SVG foreignObject 用的），插在第一个前面就把测量脚本塞进了面板 JS 中间，
  // 整页 JS 语法错 —— 「没有量到东西」报了好几天就是这个。
  const at = html.lastIndexOf("</body>");
  await writeFile(file, `${html.slice(0, at)}<script>${script}</script>${html.slice(at)}`);
  const { stdout } = await run(
    CHROME,
    [
      "--headless=new",
      "--disable-gpu",
      `--blink-settings=preferredColorScheme=${SCHEMES[THEME]}`,
      "--virtual-time-budget=3000",
      "--dump-dom",
      `file://${file}`,
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  const m = stdout.match(/<pre id="kerno-measure">([\s\S]*?)<\/pre>/);
  if (!m) throw new Error(`${name}: 没有量到东西 —— 页面可能没渲染`);
  return JSON.parse(
    m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"),
  );
}

const measure = (html, rootSel, dir, name) => render(html, dir, name, MEASURE(rootSel));

// —— picker 那一屏 ——
//
// 两边都要先「点开」它：稿子里 #scope-picker 默认 hidden，面板里它要点
// 「选择 ›」才出现。所以这一屏的脚本先派一次点击，再量。
const PICKER_PROPS = [
  "height",
  "min-height",
  "font-size",
  "font-family",
  "font-weight",
  "line-height",
  "color",
  "background-color",
  "padding-top",
  "padding-bottom",
  "padding-left",
  "border-top-width",
  "border-bottom-width",
  "border-bottom-style",
  "border-bottom-color",
  "overflow-y",
  "display",
  "gap",
  "flex-wrap",
];

const PICKER_TARGETS = [
  ["头部", ".picker-head"],
  ["标题", ".picker-head h3"],
  ["搜索框", ".picker-search"],
  ["搜索输入", "#picker-query"],
  ["提示", ".picker-hint"],
  ["选项区", "#picker-options"],
  ["选项行", ".picker-option"],
  ["页脚", ".picker-footer"],
  ["完成", "#picker-done"],
];

/**
 * @param openSel 点哪个按钮能打开标签那一维的 picker
 */
const MEASURE_PICKER = (openSel) => `
window.addEventListener("load", () => {
  const out = {};
  const opener = document.querySelector(${JSON.stringify(openSel)});
  if (opener) opener.click();

  const picker = document.querySelector("#scope-picker");
  out.__opened = Boolean(picker && !picker.hidden);
  out.__optionCount = document.querySelectorAll(".picker-option").length;

  for (const [name, sel] of ${JSON.stringify(PICKER_TARGETS)}) {
    const node = document.querySelector(sel);
    if (!node) { out[name] = null; continue; }
    const cs = getComputedStyle(node);
    out[name] = Object.fromEntries(${JSON.stringify(PICKER_PROPS)}.map((p) => [p, cs.getPropertyValue(p)]));
  }

  // 布局测量。2B-2 那条「标题栏下多 16px」教的就是这件事：
  // 逐属性比计算值看不见布局差，必须另外量几何。
  const rect = (sel) => {
    const n = document.querySelector(sel);
    return n ? n.getBoundingClientRect() : null;
  };
  const head = rect(".picker-head");
  const search = rect(".picker-search");
  const hint = rect(".picker-hint");
  const opts = rect("#picker-options");
  const foot = rect(".picker-footer");
  const firstOpt = rect(".picker-option");
  out.__layout = {
    头部到搜索框: head && search ? Math.round(search.top - head.bottom) : null,
    搜索框到提示: search && hint ? Math.round(hint.top - search.bottom) : null,
    提示到第一个选项: hint && firstOpt ? Math.round(firstOpt.top - hint.bottom) : null,
    选项区到页脚: opts && foot ? Math.round(foot.top - opts.bottom) : null,
    选项行高: firstOpt ? Math.round(firstOpt.height) : null,
  };

  const pre = document.createElement("pre");
  pre.id = "kerno-measure";
  pre.textContent = JSON.stringify(out);
  document.body.append(pre);
});
`;

// —— 设置页那一屏 ——
//
// 稿子 11-30 重排过：一条队列一张卡、范围在复习卡里面、选中态淡绿。
// 这一屏加进来之前，设置页漂移了没有任何东西会报警。
const SETTINGS_PROPS = [
  "height",
  "font-size",
  // 02 屏的比对发现 .pill 一直是 Arial（按钮不继承 font-family），而这一屏
  // 当时没比字体，所以一直没响。加进来。
  "font-family",
  "font-weight",
  "line-height",
  "color",
  "background-color",
  "border-radius",
  "padding-left",
  "border-bottom-width",
  // 禁用的档位靠压暗说话（稿子第 1244 行 opacity .3）。不比它的话，
  // 「禁用了但长得和能点的一样」不会被发现 —— 面板里原先就是这样。
  "opacity",
];

const SETTINGS_TARGETS = [
  ["设置行", ".lists .row"],
  ["行标题", ".lists .row .ttl"],
  ["分段选中", '.schedule-control button[aria-pressed="true"]'],
  ["分段未选", '.schedule-control button[aria-pressed="false"]'],
  ["间隔选中", '.interval-preview button[aria-pressed="true"]'],
  // 「间隔禁用」量不了了：去掉「最多 6 档」之后，默认梯子上**一档都不禁**
  // （那正是修的那个毛病），而稿子还留着上限，所以它那边有、我这边没有。
  // 改由 tests/panel/tokens.test.ts 的审计钉 `.pill:disabled` 的那条样式。
  ["已选标签", ".selected-tag"],
  ["下拉", ".lists .row select"],
  ["数字输入", ".lists .row input.cap"],
];

/** 面板那边的对应选择器。类名两边不一样，所以显式配一张表。 */
const SETTINGS_MINE = {
  设置行: "#root .card .row",
  行标题: "#root .card .row .ttl",
  分段选中: '#root .seg button[aria-pressed="true"]',
  分段未选: '#root .seg button[aria-pressed="false"]',
  间隔选中: '#root .pill[aria-pressed="true"]',
  已选标签: "#root .selected-tag",
  下拉: "#root .sel",
  数字输入: "#root .num",
};

const MEASURE_SETTINGS = (map) => `
window.addEventListener("load", () => {
  const out = {};
  const sel = ${JSON.stringify(map)};
  for (const [name, q] of Object.entries(sel)) {
    const node = document.querySelector(q);
    if (!node) { out[name] = null; continue; }
    const cs = getComputedStyle(node);
    out[name] = Object.fromEntries(${JSON.stringify(SETTINGS_PROPS)}.map((p) => [p, cs.getPropertyValue(p)]));
  }
  // 布局：卡与卡之间的间距、卡内行高。逐属性比计算值看不见这些。
  const cards = [...document.querySelectorAll(${JSON.stringify("CARDS")})];
  out.__layout = {
    卡数: cards.length,
    卡间距: cards.length > 1
      ? Math.round(cards[1].getBoundingClientRect().top - cards[0].getBoundingClientRect().bottom)
      : null,
    首行高: (() => {
      const r = document.querySelector(sel["设置行"]);
      return r ? Math.round(r.getBoundingClientRect().height) : null;
    })(),
  };
  const pre = document.createElement("pre");
  pre.id = "kerno-measure";
  pre.textContent = JSON.stringify(out);
  document.body.append(pre);
});
`;

const dir = await mkdtemp(join(tmpdir(), "kerno-cmp-"));

// flag 没生效的话，「量了两套」实际上是把同一套量了两遍 —— 那种失败必须响，
// 不能让它静悄悄地变成一句「一致」。
const probe = await render(
  "<!doctype html><html><body></body></html>",
  dir,
  "theme-probe",
  `window.addEventListener("load", () => {
     const p = document.createElement("pre"); p.id = "kerno-measure";
     p.textContent = JSON.stringify({ dark: matchMedia("(prefers-color-scheme: dark)").matches });
     document.body.append(p);
   });`,
);
if (probe.dark !== (THEME === "dark")) {
  throw new Error(`外观没切成 ${THEME}：matchMedia 报 dark=${probe.dark}`);
}
console.log(`外观：${THEME}（matchMedia 已确认跟着切了）`);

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
// **面板也锁成 330**：真面板就是这个宽度，在 724px 下比宽度是在比一个不存在的东西
const panelHtml = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<style>${css}
#root { width: var(--panel-w); }</style></head><body><div id="root"></div>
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

// ======================= picker 那一屏 =======================
//
// 面板那边要先切到设置 tab（preview.ts 读 ?tab=），再点「标签」行的「选择 ›」。
const panelSettingsHtml = panelHtml.replace(
  "<div id=\"root\"></div>",
  "<div id=\"root\"></div><script>history.replaceState(null,'','?tab=settings')</script>",
);

const pickerMine = await render(
  panelSettingsHtml,
  dir,
  "panel-picker",
  MEASURE_PICKER('.picker-open[data-dimension="techniques"]'),
);
const pickerTheirs = await render(
  deck,
  dir,
  "deck-picker",
  MEASURE_PICKER('.picker-open[data-dimension="technique"]'),
);

// 没点开就别比了：量一个 hidden 的东西会得到一堆 0，然后「一致」。
if (!pickerTheirs.__opened || pickerMine.__opened !== true) {
  console.log(
    `\npicker 没打开：稿子 ${pickerTheirs.__opened} | 面板 ${pickerMine.__opened} —— 先修这个，别信下面的数`,
  );
  bad += 1;
} else if (pickerTheirs.__optionCount === 0 || pickerMine.__optionCount === 0) {
  console.log(
    `\npicker 里没有选项：稿子 ${pickerTheirs.__optionCount} | 面板 ${pickerMine.__optionCount}`,
  );
  bad += 1;
}

// picker 的已知偏差。和队列那张表分开 —— 混在一起会让「哪一屏允许什么」说不清。
const PICKER_ALLOWED = new Map([
  ["头部/line-height", "稿子 1.55 不在令牌表，落到 --lh-snug 1.4"],
  ["搜索框/line-height", "同上"],
  ["搜索输入/line-height", "同上"],
  ["提示/line-height", "同上"],
  ["选项区/line-height", "同上"],
  ["选项行/line-height", "同上"],
  ["页脚/line-height", "同上"],
  ["完成/line-height", "同上"],
  ["头部/height", "行高 1.55→1.4 的后果"],
  ["搜索框/height", "同上"],
  ["搜索输入/height", "同上"],
  ["提示/height", "同上"],
  ["页脚/height", "同上"],
  ["完成/height", "同上"],
  ["标题/line-height", "稿子 h3 用 font 简写没给行高（normal）；面板显式 --lh-snug"],
  // 稿子的 .picker-options 写死 height: 300px；面板用 flex: 1 填满剩下的高度 ——
  // 面板的 pbody 高度由 side panel 决定，写死 300 会在高窗口里留一条空白。
  ["选项区/height", "稿子写死 300px；面板 flex:1 吃掉剩余高度"],
  ["选项区/min-height", "面板是 flex 子项，要 min-height: 0 才肯收缩；稿子写死高度不需要"],
  ["标题/height", "行高 normal 对 1.4 的后果：22 对 22.4"],
]);

console.log("\n—— picker ——");
for (const [name] of PICKER_TARGETS) {
  const a = pickerTheirs[name];
  const b = pickerMine[name];
  if (!a || !b) {
    console.log(`\n${name}: 稿子=${a ? "有" : "没量到"} 面板=${b ? "有" : "没量到"}  ✗`);
    bad += 1;
    continue;
  }
  const diffs = PICKER_PROPS.filter((p) => a[p] !== b[p]);
  if (diffs.length === 0) {
    console.log(`\n${name}: 全部一致`);
    continue;
  }
  console.log(`\n${name}`);
  for (const p of diffs) {
    const key = `${name}/${p}`;
    const why = PICKER_ALLOWED.get(key);
    if (!why) bad += 1;
    console.log(`${why ? "~ " : "✗ "}${p}: 稿子 ${a[p]} | 面板 ${b[p]}${why ? `  —— ${why}` : ""}`);
  }
}

// 布局：逐属性比计算值看不见这些（2B-2 那条 16px 空带就是这么漏掉的）。
console.log("\n—— picker 布局 ——");
for (const k of Object.keys(pickerTheirs.__layout ?? {})) {
  const a = pickerTheirs.__layout[k];
  const b = pickerMine.__layout?.[k];
  const same = a === b;
  // 选项区自己的高度两边本来就不同（写死 300 vs flex:1），由它派生的两项一起放过
  const known = k === "选项区到页脚";
  if (!same && !known) bad += 1;
  console.log(`${same ? "  " : known ? "~ " : "✗ "}${k}: 稿子 ${a} | 面板 ${b}`);
}

// ======================= 设置页 =======================
const deckSettingsMap = Object.fromEntries(SETTINGS_TARGETS);
const settingsTheirs = await render(
  deck,
  dir,
  "deck-settings",
  MEASURE_SETTINGS(deckSettingsMap).replace(JSON.stringify("CARDS"), JSON.stringify("#scope-overview .lists")),
);
const settingsMine = await render(
  panelSettingsHtml,
  dir,
  "panel-settings",
  MEASURE_SETTINGS(SETTINGS_MINE).replace(JSON.stringify("CARDS"), JSON.stringify("#root .card")),
);

const SETTINGS_ALLOWED = new Map([
  ["设置行/line-height", "稿子 1.55 不在令牌表，落到 --lh-snug 1.4"],
  ["行标题/line-height", "同上"],
  ["分段选中/line-height", "同上"],
  ["分段未选/line-height", "同上"],
  ["间隔选中/line-height", "同上"],
  ["已选标签/line-height", "同上"],
  ["下拉/line-height", "同上"],
  ["数字输入/line-height", "同上"],
  ["设置行/height", "行内容的行高差传到行高上；两边都受 min-height 40 约束"],
  ["行标题/height", "同上"],
  // 稿子的分段控件是 flex:1 等分，面板是按内容宽。两种都对，宽度不比。
  ["分段选中/padding-left", "稿子 flex:1 等分，面板按内容宽"],
  ["分段未选/padding-left", "同上"],
]);

console.log("\n—— 设置页 ——");
for (const [name] of SETTINGS_TARGETS) {
  const a = settingsTheirs[name];
  const b = settingsMine[name];
  if (!a || !b) {
    console.log(`\n${name}: 稿子=${a ? "有" : "没量到"} 面板=${b ? "有" : "没量到"}  ✗`);
    bad += 1;
    continue;
  }
  const diffs = SETTINGS_PROPS.filter((p) => a[p] !== b[p]);
  if (diffs.length === 0) {
    console.log(`\n${name}: 全部一致`);
    continue;
  }
  console.log(`\n${name}`);
  for (const p of diffs) {
    const why = SETTINGS_ALLOWED.get(`${name}/${p}`);
    if (!why) bad += 1;
    console.log(`${why ? "~ " : "✗ "}${p}: 稿子 ${a[p]} | 面板 ${b[p]}${why ? `  —— ${why}` : ""}`);
  }
}

console.log("\n—— 设置页布局 ——");
for (const k of Object.keys(settingsTheirs.__layout ?? {})) {
  const a = settingsTheirs.__layout[k];
  const b = settingsMine.__layout?.[k];
  const same = a === b;
  if (!same) bad += 1;
  console.log(`${same ? "  " : "✗ "}${k}: 稿子 ${a} | 面板 ${b}`);
}

// ======================= 本题（02 屏） =======================
//
// 稿子那边根选择器是 `.recap`；面板那边要先切到「本题」（preview.ts 读 ?tab=）。
// 元素组按「会被看出来」挑：卡本身、chip、正文、正文里的段落、按下的那颗药丸。
const RECAP_PROPS = [
  "font-size",
  "font-family",
  "font-weight",
  "line-height",
  "color",
  "background-color",
  "border-radius",
  "padding-top",
  "padding-left",
  "max-height",
  "overflow",
];

const RECAP_TARGETS = [
  ["题解卡", "A"],
  ["chip", "A .chip"],
  ["正文", "A .recap-body"],
  ["正文段落", "A .recap-body p"],
  ["按下的药丸", 'A .interval-preview button[aria-pressed="true"]'],
];

/** 面板那边有几个选择器和稿子不同名，逐条映射（和设置页那一节同一个做法）。 */
const RECAP_MINE = {
  题解卡: "#root .recap",
  chip: "#root .recap .chip",
  正文: "#root .recap-body",
  正文段落: "#root .recap-body p",
  按下的药丸: '#root .nextup button[aria-pressed="true"]',
};

const MEASURE_RECAP = (map) => `
window.addEventListener("load", () => {
  const out = {};
  const sel = ${JSON.stringify(map)};
  for (const [name, q] of Object.entries(sel)) {
    const node = document.querySelector(q);
    if (!node) { out[name] = null; continue; }
    const cs = getComputedStyle(node);
    out[name] = Object.fromEntries(${JSON.stringify(RECAP_PROPS)}.map((p) => [p, cs.getPropertyValue(p)]));
  }
  // 布局：只量「有没有被截断」。
  // **不量正文的绝对高度** —— 两边的演示文本长短不同，那比的是内容不是样式；
  // 收起撤掉之后它恒定会红一条，而红一条没有信息量的脚本会被习惯性忽略。
  const body = document.querySelector(sel["正文"]);
  out.__layout = {
    正文被截断: body ? body.scrollHeight > body.clientHeight : null,
  };
  const pre = document.createElement("pre");
  pre.id = "kerno-measure";
  pre.textContent = JSON.stringify(out);
  document.body.append(pre);
});
`;

// 稿子里那张卡没有 id，但整份文件里 class="recap" 只出现一次（实测），
// 所以直接用 .recap 定位 —— 不用再给稿子加 id。
const deckRecapMap = Object.fromEntries(
  RECAP_TARGETS.map(([name, q]) => [name, q.replace("A", ".recap")]),
);
const panelProblemHtml = panelHtml.replace(
  '<div id="root"></div>',
  "<div id=\"root\"></div><script>history.replaceState(null,'','?tab=problem')</script>",
);

const recapTheirs = await render(deck, dir, "deck-recap", MEASURE_RECAP(deckRecapMap));
const recapMine = await render(panelProblemHtml, dir, "panel-recap", MEASURE_RECAP(RECAP_MINE));

const RECAP_ALLOWED = new Map([
  ["正文段落/line-height", "稿子 1.55 不在令牌表，落到 --lh-body 1.7"],
  ["题解卡/line-height", "同上"],
  ["chip/line-height", "同上"],
  ["按下的药丸/line-height", "同上"],
  ["正文/line-height", "同上"],
]);

console.log("\n—— 本题（02 屏）——");
for (const [name] of RECAP_TARGETS) {
  const a = recapTheirs[name];
  const b = recapMine[name];
  if (!a || !b) {
    console.log(`\n${name}: 稿子=${a ? "有" : "没量到"} 面板=${b ? "有" : "没量到"}  ✗`);
    bad += 1;
    continue;
  }
  const diffs = RECAP_PROPS.filter((p) => a[p] !== b[p]);
  if (diffs.length === 0) {
    console.log(`\n${name}: 全部一致`);
    continue;
  }
  console.log(`\n${name}`);
  for (const p of diffs) {
    const why = RECAP_ALLOWED.get(`${name}/${p}`);
    if (!why) bad += 1;
    console.log(`${why ? "~ " : "✗ "}${p}: 稿子 ${a[p]} | 面板 ${b[p]}${why ? `  —— ${why}` : ""}`);
  }
}

console.log("\n—— 本题布局 ——");
for (const k of Object.keys(recapTheirs.__layout ?? {})) {
  const a = recapTheirs.__layout[k];
  const b = recapMine.__layout?.[k];
  const same = a === b;
  if (!same) bad += 1;
  console.log(`${same ? "  " : "✗ "}${k}: 稿子 ${a} | 面板 ${b}`);
}

// ======================= 编辑态（02 屏的另一半） =======================
//
// 稿子里 #recap-editor 默认 hidden，要先点「编辑」把它打开；面板那边读 ?editor=1。
const EDITOR_PROPS = [
  "font-size",
  "font-family",
  "line-height",
  "color",
  "background-color",
  "border-radius",
  "width",
  "height",
  "min-height",
  "overflow",
  "padding-top",
  "gap",
];

const EDITOR_TARGETS = [
  ["编辑器", ".recap-editor"],
  // 稿子也跟着改成 contenteditable 了（见设计系统 §10 ⑬），所以两边同一个类名
  ["输入框", ".recap-input"],
  ["工具条", ".editor-foot"],
  ["工具按钮", '.editor-tools button[data-md="bold"]'],
  ["高亮按钮", '.editor-tools button[data-md="hl"]'],
  ["草稿状态", ".draft-state"],
  ["字数", ".draft-count"],
  ["保存", ".save-dot"],
];

const MEASURE_EDITOR = (openSel) => `
window.addEventListener("load", () => {
  const open = document.querySelector(${JSON.stringify(openSel)});
  if (open) open.click();
  const out = {};
  for (const [name, sel] of ${JSON.stringify(EDITOR_TARGETS)}) {
    const node = document.querySelector(sel);
    if (!node) { out[name] = null; continue; }
    const cs = getComputedStyle(node);
    out[name] = Object.fromEntries(${JSON.stringify(EDITOR_PROPS)}.map((p) => [p, cs.getPropertyValue(p)]));
  }
  const pre = document.createElement("pre");
  pre.id = "kerno-measure";
  pre.textContent = JSON.stringify(out);
  document.body.append(pre);
});
`;

const panelEditorHtml = panelHtml.replace(
  '<div id="root"></div>',
  "<div id=\"root\"></div><script>history.replaceState(null,'','?tab=problem&editor=1')</script>",
);
// 稿子那边点「编辑」菜单项；面板那边 ?editor=1 直接就是编辑态，不用点
const editorTheirs = await render(deck, dir, "deck-editor", MEASURE_EDITOR("#recap-edit"));
const editorMine = await render(panelEditorHtml, dir, "panel-editor", MEASURE_EDITOR("#nothing"));

const EDITOR_ALLOWED = new Map([
  ["输入框/line-height", "稿子 1.75 不在令牌表，落到 --lh-body 1.7（设计系统 §10 ⑧⑫ 同族）"],
  ["编辑器/line-height", "同上（继承来的）"],
  ["工具条/line-height", "同上"],
  ["草稿状态/line-height", "同上"],
  ["字数/line-height", "同上"],
  ["保存/line-height", "同上"],
  ["工具按钮/line-height", "稿子的 font: 简写里行高是 1；令牌表最小是 --lh-tight 1.2"],
  ["高亮按钮/line-height", "同上"],
  ["编辑器/height", "两边的演示文本长短不同 —— 比的是内容不是样式"],
  ["输入框/height", "同上（高度跟内容走）"],
  ["工具条/height", "同上"],
  ["草稿状态/height", "同上（文字高度跟着行高走）"],
  ["字数/height", "同上"],
  // 稿子改成所见即所得之后，字数数的是**看得见的字**（93），而面板夹具那份
  // 演示题解更长（155）—— 三位数比两位数宽。比的是内容不是样式。
  ["字数/width", "两边演示文本长短不同：稿子 93 字（两位数）、面板 155 字（三位数）"],
  ["保存/border-radius", "稿子写 50%，面板用 --rp（999px）—— 30×30 的方块上两者都是正圆；令牌优先"],
]);

console.log("\n—— 编辑态 ——");
for (const [name] of EDITOR_TARGETS) {
  const a = editorTheirs[name];
  const b = editorMine[name];
  if (!a || !b) {
    console.log(`\n${name}: 稿子=${a ? "有" : "没量到"} 面板=${b ? "有" : "没量到"}  ✗`);
    bad += 1;
    continue;
  }
  const diffs = EDITOR_PROPS.filter((p) => a[p] !== b[p]);
  if (diffs.length === 0) {
    console.log(`\n${name}: 全部一致`);
    continue;
  }
  console.log(`\n${name}`);
  for (const p of diffs) {
    const why = EDITOR_ALLOWED.get(`${name}/${p}`);
    if (!why) bad += 1;
    console.log(`${why ? "~ " : "✗ "}${p}: 稿子 ${a[p]} | 面板 ${b[p]}${why ? `  —— ${why}` : ""}`);
  }
}

console.log(`\n${bad === 0 ? "一致（已知偏差已标 ~）" : `有 ${bad} 处不一致`}`);
process.exit(bad === 0 ? 0 : 1);


