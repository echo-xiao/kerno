// 真布局里验：一段长题解进编辑器之后，框有没有长到装得下全文。
//
// 为什么不是一条 vitest：jsdom 没有布局，`scrollHeight` 恒为 0 —— autosize 这件事
// 它答不了（而且会把框压成 0 高，正好是这段代码要避免的那个 bug）。
//   node harness/measure-editor-height.mjs
// 期望：fits: true，且 scrollHeight 明显大于 72（否则这一跑什么都没验）。
import { build } from "esbuild";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
const run = promisify(execFile);
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const dir = await mkdtemp(join(tmpdir(), "kerno-editor-"));
await build({ entryPoints: ["harness/preview.ts"], bundle: true, format: "esm",
  outfile: join(dir, "preview.js"), logLevel: "silent" });
const css = await readFile("public/panel.css", "utf8");
const js = await readFile(join(dir, "preview.js"), "utf8");
const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<style>${css}
#root { width: var(--panel-w); }</style></head><body><div id="root"></div>
<script>history.replaceState(null,'','?tab=problem&editor=1')</script>
<script type="module">${js}</script></body></html>`;
const script = `
window.addEventListener("load", () => {
  const ta = document.querySelector("#root .recap-editor textarea");
  const out = {};
  if (!ta) { out.err = "编辑器没渲染出来"; }
  else {
    // 先塞一段长文（真机上那份是 909 字）
    ta.value = "==**分析一，**==这道题的逻辑其实是三层。".repeat(40);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    out.chars = ta.value.length;
    out.clientHeight = ta.clientHeight;
    out.scrollHeight = ta.scrollHeight;
    out.overflowY = getComputedStyle(ta).overflowY;
    out.fits = ta.scrollHeight <= ta.clientHeight;
    // 删回去要能缩
    ta.value = "一行";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    out.shrunkTo = ta.clientHeight;
  }
  const pre = document.createElement("pre");
  pre.id = "kerno-measure"; pre.textContent = JSON.stringify(out);
  document.body.append(pre);
});
`;
const file = join(dir, "e.html");
await writeFile(file, html.replace("</body>", `<script>${script}</script></body>`));
const { stdout } = await run(CHROME, ["--headless=new", "--disable-gpu",
  "--blink-settings=preferredColorScheme=1", "--virtual-time-budget=3000",
  "--dump-dom", `file://${file}`], { maxBuffer: 64 * 1024 * 1024 });
const m = stdout.match(/<pre id="kerno-measure">([\s\S]*?)<\/pre>/);
console.log(JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">")));
