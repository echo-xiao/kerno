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
  const rest = { ...meta };
  delete rest.schemaVersion;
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

// 和插件那边的 cardIdFor 一样：题号补到四位，更长的不截断
export const pad4 = (n) => String(n).padStart(4, "0");
const expectedDir = (meta) => `${pad4(meta?.problemId)}-${meta?.slug}`;

// 动手前全量检查：每题 meta.json 存在且是合法 JSON、目录名等于 四位题号-slug，journey.json 合法。返回问题清单，不抛错。
export function preflight(repo) {
  const problems = [];
  const problemsDir = join(repo, "problems");
  if (!existsSync(problemsDir)) return { moves: [], recaps: 0, problems: ["problems/ 不存在"] };
  const dirs = readdirSync(problemsDir).filter((d) => !d.startsWith("."));
  let moves = [];
  try {
    moves = planMoves(dirs);
  } catch (e) {
    problems.push(e.message);
  }
  if (dirs.length === 0) problems.push("problems/ 是空的，没有可搬的题");
  let recaps = 0;
  for (const d of dirs) {
    if (existsSync(join(problemsDir, d, "review.md"))) recaps++;
    const mf = join(problemsDir, d, "meta.json");
    let meta;
    try {
      meta = JSON.parse(readFileSync(mf, "utf8"));
    } catch (e) {
      problems.push(`problems/${d}/meta.json：${e.code === "ENOENT" ? "不存在" : "不是合法 JSON"}`);
      continue;
    }
    // 目录名就是卡片身份的来源（cards/lc-<目录名>），要和 meta 里的题号、slug 对得上
    const want = expectedDir(meta);
    if (want !== d) problems.push(`problems/${d}：目录名和 meta.json 对不上，应为 ${want}`);
  }
  try {
    JSON.parse(readFileSync(join(repo, "journey.json"), "utf8"));
  } catch (e) {
    problems.push(`journey.json：${e.code === "ENOENT" ? "不存在" : "不是合法 JSON"}`);
  }
  return { moves, recaps, problems };
}

function main() {
  const [repo, flag] = process.argv.slice(2);
  if (!repo) throw new Error("用法：node scripts/migrate-to-cards.mjs <kerno-data 路径> [--apply]");
  if (existsSync(join(repo, "cards"))) throw new Error("cards/ 已经存在，不再搬第二次");
  if (git(repo, "status", "--porcelain").trim()) throw new Error("工作区不干净，先提交或清理");
  const { moves, recaps: planned, problems } = preflight(repo);
  console.log(`要搬 ${moves.length} 个目录（其中 ${planned} 个有 review.md），例：${moves[0]?.from} → ${moves[0]?.to}`);
  if (problems.length) {
    console.error(`检查发现 ${problems.length} 个问题，没有动任何文件：\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  if (flag !== "--apply") return console.log("（只看不改。检查通过。加 --apply 执行）");

  try {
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
  } catch (e) {
    console.error(`搬家中途失败：${e.message}`);
    console.error(`恢复（动手前工作区是干净的，可以放心）：\n  git -C ${repo} reset --hard HEAD && rm -rf ${repo}/cards`);
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
