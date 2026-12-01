// 真布局里验：一段长题解进编辑器之后，框有没有长到装得下全文，
// 以及**框里是渲染后的样子不是源文本**。
//
// 为什么不是一条 vitest：jsdom 没有布局，高度恒为 0 —— 这件事它答不了。
//   node harness/measure-editor-height.mjs
// 期望：fits: true、scrollHeight 明显大于 72、hasMark: true、hasEquals: false。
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
  const ta = document.querySelector("#root .recap-input");
  const out = {};
  if (!ta) { out.err = "编辑器没渲染出来"; }
  else {
    out.chars = (ta.textContent || "").length;
    out.clientHeight = ta.clientHeight;
    out.scrollHeight = ta.scrollHeight;
    out.overflowY = getComputedStyle(ta).overflowY;
    out.fits = ta.scrollHeight <= ta.clientHeight;
    out.editable = ta.getAttribute("contenteditable");
    // 所见即所得：框里是 <mark>，不是两个等号
    out.hasMark = ta.querySelector("mark") !== null;
    // 代码块里的 nums[l] == 0 是字面量，那两个等号本来就该留着
    // （注意：这段在模板字符串里，不能出现反引号）。
    // 要问的是「正文里还有没有裸露的标记」，所以先把 pre 摘掉再看。
    const clone = ta.cloneNode(true);
    clone.querySelectorAll("pre").forEach((n) => n.remove());
    out.hasEquals = (clone.textContent || "").includes("==");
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
