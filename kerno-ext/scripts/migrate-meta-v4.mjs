// 打包 migrate-meta-v4.ts 再跑（esbuild 已是开发依赖）。参数原样转过去。
import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(mkdtempSync(join(tmpdir(), "kerno-migrate-")), "m.mjs");
await build({ entryPoints: [join(here, "migrate-meta-v4.ts")], bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error" });
const m = await import(pathToFileURL(out).href);
m.main(process.argv.slice(2));
