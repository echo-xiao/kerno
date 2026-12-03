// tests/platforms/boundary.test.ts
//
// spec 2026-12-03-kerno-adapters-pipeline §4「依赖方向」，两个方向都查：
// - platforms/* 只 import platforms/、domain/、practice/（纯函数）。适配器不能自己写库、发 commit、
//   绕闸 —— 碰本机数据只走 SourceHost（background 实现、注入）。
// - 核心不 import platforms/leetcode/。按「排除」写：src 下除了 background/ 和 platforms/ 的每个 .ts 都算核心，
//   以后新加的目录自动被查，不靠有人记得把它加进清单。
//   background/ 不在这一条里：子项目 3 之前 LeetCode 专属的消息处理还能直接 import。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { expect, it } from "vitest";

const SRC = resolve("src");
const ROOT = join(SRC, "platforms");

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return tsFiles(p);
    return p.endsWith(".ts") ? [p] : [];
  });
}

/** 一个文件里所有相对 import，换算成相对 src/ 的路径（"store/db.js"） */
function importsOf(file: string): Array<{ spec: string; rel: string }> {
  const out: Array<{ spec: string; rel: string }> = [];
  for (const m of readFileSync(file, "utf8").matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) {
    out.push({ spec: m[1]!, rel: relative(SRC, resolve(dirname(file), m[1]!)).split(sep).join("/") });
  }
  return out;
}

it("src/platforms 存在且有文件", () => {
  expect(tsFiles(ROOT).length).toBeGreaterThan(0);
});

it("platforms/ 只 import platforms/、domain/、practice/", () => {
  const bad: string[] = [];
  for (const file of tsFiles(ROOT)) {
    for (const { spec, rel } of importsOf(file)) {
      if (!rel.startsWith("platforms/") && !rel.startsWith("domain/") && !rel.startsWith("practice/")) {
        bad.push(`${relative(SRC, file)} → ${spec}`);
      }
    }
  }
  expect(bad).toEqual([]);
});

/**
 * 核心 import platforms/leetcode/ 的白名单：只有冻结的迁移，精确到「哪个文件 import 哪个模块」。
 * - store/db.ts → keys.ts：allLibrary 在运行时读 `LC_KV.catalog` 给老卡补难度（不是迁移步骤，
 *   但只读一个键名常量，不碰 LeetCode 的逻辑）。
 * - store/migrateV5.ts、store/migrateV7.ts：冻结的迁移步骤；现在它们把旧 / 新键名写死在自己文件里，
 *   列在这里是 spec §4 给的口子，不 import 也不算错。
 */
const CORE_ALLOW: Record<string, readonly string[]> = {
  "store/db.ts": ["platforms/leetcode/keys.js"],
  "store/migrateV5.ts": ["*"],
  "store/migrateV7.ts": ["*"],
  // config.ts → limits.ts：面板的文案要显示「回看几天 / 最多几页」，两个数的产地是适配器
  // （platforms/ 不 import config，所以只能反过来引）。只是两个数字常量，limits.ts 不 import 别的
  "config.ts": ["platforms/leetcode/limits.js"],
};
/** 不算核心的：background/（见文件头）和 platforms/ 自己 */
const NOT_CORE = ["background/", "platforms/"];

it("核心不 import platforms/leetcode/（白名单：冻结的迁移 + config 的两个数）", () => {
  const bad: string[] = [];
  const core = tsFiles(SRC).filter((f) => !NOT_CORE.some((d) => relative(SRC, f).split(sep).join("/").startsWith(d)));
  expect(core.length).toBeGreaterThan(0);
  for (const file of core) {
    const me = relative(SRC, file).split(sep).join("/");
    const allow = CORE_ALLOW[me] ?? [];
    for (const { spec, rel } of importsOf(file)) {
      if (!rel.startsWith("platforms/leetcode/")) continue;
      if (allow.includes("*") || allow.includes(rel)) continue;
      bad.push(`${me} → ${spec}`);
    }
  }
  expect(bad).toEqual([]);
});

it("limits.ts 只有常量、不 import 别的（config.ts 引它进面板的包，不该顺带拖进采集代码）", () => {
  expect(importsOf(join(ROOT, "leetcode", "limits.ts"))).toEqual([]);
});
