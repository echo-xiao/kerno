// 真布局里验：滚到右边 → 点一颗药丸（触发重画）→ 滚动位置还在不在。
//
// 为什么不是一条 vitest：jsdom 没有布局，`scrollLeft` 恒为 0，写进去也被夹回 0 ——
// 「滚动位置保住了吗」这个问题它答不了。所以这条证据留在这里，跑：
//   node harness/measure-ladder-scroll.mjs
// 期望：keptPosition: true（而且 scrolledTo 不是 0，否则这一跑什么都没验）。
import { build } from "esbuild";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
const run = promisify(execFile);
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const dir = await mkdtemp(join(tmpdir(), "kerno-scroll-"));
await build({ entryPoints: ["harness/preview.ts"], bundle: true, format: "esm",
  outfile: join(dir, "preview.js"), logLevel: "silent" });
const css = await readFile("public/panel.css", "utf8");
const js = await readFile(join(dir, "preview.js"), "utf8");
const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<style>${css}
#root { width: var(--panel-w); }</style></head><body><div id="root"></div>
<script>history.replaceState(null,'','?tab=settings')</script>
<script type="module">${js}</script></body></html>`;

const script = `
window.addEventListener("load", () => {
  const out = {};
  const box = () => document.querySelector("#root .pills:not(.nextup)");
  const b1 = box();
  b1.scrollLeft = 9999;
  out.scrolledTo = b1.scrollLeft;
  // 滚到右边之后点最后那颗 —— 点一下就重画一次
  const last = [...b1.querySelectorAll(".pill")].at(-1);
  out.clicked = last.textContent;
  last.click();
  const b2 = box();
  out.sameNode = b1 === b2;
  out.afterClick = b2.scrollLeft;
  out.keptPosition = b2.scrollLeft === out.scrolledTo;
  const pre = document.createElement("pre");
  pre.id = "kerno-measure"; pre.textContent = JSON.stringify(out);
  document.body.append(pre);
});
`;
const file = join(dir, "scroll.html");
await writeFile(file, html.replace("</body>", `<script>${script}</script></body>`));
const { stdout } = await run(CHROME, ["--headless=new", "--disable-gpu",
  "--blink-settings=preferredColorScheme=1", "--virtual-time-budget=3000",
  "--dump-dom", `file://${file}`], { maxBuffer: 64 * 1024 * 1024 });
const m = stdout.match(/<pre id="kerno-measure">([\s\S]*?)<\/pre>/);
console.log(JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">")));
