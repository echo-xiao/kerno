#!/usr/bin/env node
// 一次性：把 kerno-data 的 problems/ 原地搬成 cards/（spec 2026-12-02 §8）。
// 默认只打印要做什么；--apply 才动文件并提交一个 commit（不 push，由人看过 diff 再推）。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = /^(\d{4,})-(.+)$/;

export function planMoves(dirs) {
  return dirs.map((d) => {
    if (!DIR.test(d)) throw new Error(`不认识的题目目录：${d}`);
    return { from: `problems/${d}`, to: `cards/lc-${d}` };
  });
}

export function upgradeMeta(meta, cardId) {
  const { schemaVersion: _old, ...rest } = meta;
  return { schemaVersion: 2, cardId, kind: "leetcode", ...rest };
}

export function upgradeJourney(j) {
  return { ...j, contentRoot: "cards" };
}

function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortDeep(value[k])]),
    );
  }
  return value;
}

// 和插件 src/sync/commitPlan.ts 的 jsonFile 逐字节一致：键排序、缩进 1、尾换行，
// 这样搬家 diff 里只出现新增字段。
export const jsonFile = (v) => JSON.stringify(sortDeep(v), null, 1) + "\n";

function git(repo, ...args) {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
}

function main() {
  const [repo, flag] = process.argv.slice(2);
  if (!repo) throw new Error("用法：node scripts/migrate-to-cards.mjs <kerno-data 路径> [--apply]");
  if (existsSync(join(repo, "cards"))) throw new Error("cards/ 已经存在，不再搬第二次");
  if (git(repo, "status", "--porcelain").trim()) throw new Error("工作区不干净，先提交或清理");
  const moves = planMoves(readdirSync(join(repo, "problems")).filter((d) => !d.startsWith(".")));
  console.log(`要搬 ${moves.length} 个目录，例：${moves[0]?.from} → ${moves[0]?.to}`);
  if (flag !== "--apply") return console.log("（只看不改。加 --apply 执行）");

  mkdirSync(join(repo, "cards"), { recursive: true });
  let recaps = 0;
  for (const { from, to } of moves) {
    git(repo, "mv", from, to);
    if (existsSync(join(repo, to, "review.md"))) {
      git(repo, "mv", `${to}/review.md`, `${to}/card.md`);
      recaps++;
    }
    const metaFile = join(repo, to, "meta.json");
    const cardId = to.slice("cards/".length);
    writeFileSync(metaFile, jsonFile(upgradeMeta(JSON.parse(readFileSync(metaFile, "utf8")), cardId)));
  }
  const jf = join(repo, "journey.json");
  writeFileSync(jf, jsonFile(upgradeJourney(JSON.parse(readFileSync(jf, "utf8")))));
  git(repo, "add", "-A", "cards", "problems", "journey.json");
  git(repo, "commit", "-m", `kerno: 卡片格式 · ${moves.length} 题搬到 cards/ · ${recaps} 篇 review.md → card.md`);
  console.log(`已提交：${moves.length} 题，${recaps} 篇复盘。看过 git show --stat HEAD 再 push。`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
