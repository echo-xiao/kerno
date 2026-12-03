// tests/platforms/boundary.test.ts
//
// spec §3「依赖方向」：platforms/* 只 import platforms/ 和 domain/。
// 适配器不能自己写库、发 commit、绕闸 —— 那些都在 background/ 和 store/ 里。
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

it("src/platforms 存在且有文件", () => {
  expect(tsFiles(ROOT).length).toBeGreaterThan(0);
});

it("platforms/ 只 import platforms/ 和 domain/", () => {
  const bad: string[] = [];
  for (const file of tsFiles(ROOT)) {
    for (const m of readFileSync(file, "utf8").matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)"/g)) {
      const rel = relative(SRC, resolve(dirname(file), m[1]!)).split(sep).join("/");
      if (!rel.startsWith("platforms/") && !rel.startsWith("domain/")) {
        bad.push(`${relative(SRC, file)} → ${m[1]}`);
      }
    }
  }
  expect(bad).toEqual([]);
});
