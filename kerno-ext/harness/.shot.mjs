import { build } from "esbuild";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
const run = promisify(execFile);
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const [out, query, h, probe = ""] = process.argv.slice(2);
const dir = await mkdtemp(join(tmpdir(), "kerno-shot-"));
await build({ entryPoints: ["harness/preview.ts"], bundle: true, format: "iife", outfile: join(dir, "p.js"), logLevel: "silent" });
const css = await readFile("public/panel.css", "utf8");
const js = (await readFile(join(dir, "p.js"), "utf8")).replace(/<\/script/gi, "<\\/script");
const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><style>${css}
body{margin:0;background:#eef2ef} #root { width: var(--panel-w); }</style></head><body><div id="root"></div>
<script>history.replaceState(null,'','?${query}')</script><script>${js}</script><script>setTimeout(()=>{${probe}},50)</script></body></html>`;
const file = join(dir, "s.html");
await writeFile(file, html);
await run(CHROME, ["--headless=new", "--disable-gpu", `--user-data-dir=${dir}/prof`, "--hide-scrollbars",
  "--force-device-scale-factor=2", `--window-size=360,${h}`, "--virtual-time-budget=3000",
  `--screenshot=${out}`, `file://${file}`]);
