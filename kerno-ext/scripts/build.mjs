import { build } from "esbuild";
import { cp, mkdir, readFile, realpath } from "node:fs/promises";
import { existsSync } from "node:fs";

// KERNO_OUTDIR：在开发分支上 build 到别处（如 dist-next），不覆盖日常用的 dist ——
// dist 是指向 ~/Desktop/code/kerno-ext/dist 的链接，Chrome 从那里加载里程碑版本。
const outdir = process.env.KERNO_OUTDIR || "dist";
await mkdir(outdir, { recursive: true });

const envLocal = existsSync(".env.local") ? await readFile(".env.local", "utf8") : "";
/** 环境变量优先，其次 .env.local。两样都是构建期常量，编进产物 —— 都不是秘密 */
const fromEnv = (name) =>
  process.env[name] ?? envLocal.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1]?.trim() ?? "";

const clientId = fromEnv("KERNO_GITHUB_CLIENT_ID");
if (!clientId) {
  console.warn("[build] KERNO_GITHUB_CLIENT_ID 为空 —— 授权会失败。见 README 的「Client ID 从哪来」");
}
const rawSlug = fromEnv("KERNO_GITHUB_APP_SLUG");
// slug 只是一段名字（github.com/apps/<slug>）。填成整条 URL 或者没替换的 <slug> 占位，
// 拼出来的安装链接是 404（2026-12-02 真机）—— 宁可退回 settings/installations
const appSlug = /^[A-Za-z0-9-]+$/.test(rawSlug) ? rawSlug : "";
if (rawSlug && !appSlug) {
  console.warn(`[build] KERNO_GITHUB_APP_SLUG 不像 slug（${rawSlug}）—— 只填 github.com/apps/ 后面那一段。先退回 settings/installations`);
}
if (!appSlug) {
  console.warn(
    "[build] KERNO_GITHUB_APP_SLUG 为空 —— 「去装 App」会退回 github.com/settings/installations。见 README",
  );
}

const shared = {
  bundle: true,
  format: "esm",
  target: "chrome120",
  sourcemap: true,
  logLevel: "info",
  define: {
    __GITHUB_CLIENT_ID__: JSON.stringify(clientId),
    __GITHUB_APP_SLUG__: JSON.stringify(appSlug),
  },
};

await build({ ...shared, entryPoints: ["src/background/index.ts"], outfile: `${outdir}/background.js` });
await build({ ...shared, entryPoints: ["src/panel/main.ts"], outfile: `${outdir}/panel.js` });
// dist 可以是指向别处的链接（Chrome 从固定路径加载，见 README）；fs.cp 不肯往链接里拷
await cp("public", await realpath(outdir), { recursive: true });

console.log(`[build] ok -> ${outdir}`);
