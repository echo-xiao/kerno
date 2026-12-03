/**
 * 存量 meta.json（v1 / v2 / v3）→ v4（spec any-content §7：属性进 groups，tags 只剩正文标签）。
 * 一次性脚本，在数据仓库的本地副本上跑：
 *
 *   node scripts/migrate-meta-v4.mjs ~/Desktop/code/kerno-data          # 只报告（dry-run）
 *   node scripts/migrate-meta-v4.mjs ~/Desktop/code/kerno-data --write  # 写回，自己 git commit / push
 *
 * 每份：decodeMeta（读 v1–v4）→ 同目录 card.md 的 #标签 填进正文标签 → encodeMeta 写 v4。
 * 笔记 / 网页卡片也转（v3 时只转 LeetCode 卡）。
 * 和插件同一份编解码代码，所以插件读得懂脚本写的，反之亦然。不发任何网络请求。
 */
import { readdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeMeta, encodeMeta } from "../src/domain/metaCodec.js";
import { parseCardTags } from "../src/content/cardTags.js";
import { jsonFile } from "../src/sync/commitPlan.js";

export function migrateOne(metaRaw: string, cardMd: string | null): { out: string; changed: boolean } | null {
  const meta = decodeMeta(metaRaw);
  if (!meta) return null;
  if (typeof meta.problemId !== "number" && typeof meta.cardId !== "string") return null;
  if (cardMd !== null) meta.noteTags = parseCardTags(cardMd);
  const out = jsonFile(encodeMeta(meta));
  return { out, changed: out !== metaRaw };
}

export function main(argv: string[]): void {
  const root = argv[0];
  const write = argv.includes("--write");
  if (!root) throw new Error("用法：migrate-meta-v4 <kerno-data 目录> [--write]");
  const cards = join(root, "cards");
  let changed = 0;
  let same = 0;
  const broken: string[] = [];
  const tagCount = new Map<string, number>();
  let sample: string | null = null;
  for (const dir of readdirSync(cards).sort()) {
    const metaPath = join(cards, dir, "meta.json");
    if (!existsSync(metaPath)) continue;
    const cardPath = join(cards, dir, "card.md");
    const raw = readFileSync(metaPath, "utf8");
    const r = migrateOne(raw, existsSync(cardPath) ? readFileSync(cardPath, "utf8") : null);
    if (!r) {
      broken.push(dir);
      continue;
    }
    const parsed = JSON.parse(r.out) as { tags: string[]; groups: Record<string, string[]> };
    for (const t of parsed.tags) {
      const top = `#${t.split("/")[0]!}`;
      tagCount.set(top, (tagCount.get(top) ?? 0) + 1);
    }
    for (const k of Object.keys(parsed.groups)) tagCount.set(`属性 ${k}`, (tagCount.get(`属性 ${k}`) ?? 0) + 1);
    if (!r.changed) {
      same += 1;
      continue;
    }
    changed += 1;
    sample ??= `${dir}/meta.json\n${r.out}`;
    if (write) writeFileSync(metaPath, r.out);
  }
  console.log(`${write ? "已写" : "将改"} ${changed} 份，不变 ${same} 份，读不懂 ${broken.length} 份${broken.length ? "：" + broken.join(", ") : ""}`);
  console.log("标签 / 属性：", [...tagCount].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join("、"));
  if (sample) console.log(`\n样例：${sample}`);
}
