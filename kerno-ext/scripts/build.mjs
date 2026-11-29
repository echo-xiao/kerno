import { build } from "esbuild";
import { cp, mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";

const outdir = "dist";
await mkdir(outdir, { recursive: true });

let clientId = process.env.KERNO_GITHUB_CLIENT_ID ?? "";
if (!clientId && existsSync(".env.local")) {
  const raw = await readFile(".env.local", "utf8");
  clientId = raw.match(/^KERNO_GITHUB_CLIENT_ID=(.*)$/m)?.[1]?.trim() ?? "";
}
if (!clientId) {
  console.warn("[build] KERNO_GITHUB_CLIENT_ID 为空 —— 授权会失败。见 README 的「Client ID 从哪来」");
}

const shared = {
  bundle: true,
  format: "esm",
  target: "chrome120",
  sourcemap: true,
  logLevel: "info",
  define: { __GITHUB_CLIENT_ID__: JSON.stringify(clientId) },
};

await build({ ...shared, entryPoints: ["src/background/index.ts"], outfile: `${outdir}/background.js` });
await build({ ...shared, entryPoints: ["src/panel/main.ts"], outfile: `${outdir}/panel.js` });
await cp("public", outdir, { recursive: true });

console.log(`[build] ok -> ${outdir}`);
