const EXT_BY_LANG: Record<string, string> = {
  python3: ".py",
  python: ".py",
  cpp: ".cpp",
  java: ".java",
  golang: ".go",
  javascript: ".js",
  typescript: ".ts",
  rust: ".rs",
  c: ".c",
  csharp: ".cs",
  kotlin: ".kt",
  swift: ".swift",
  ruby: ".rb",
};

export function extForLang(lang: string): string {
  return EXT_BY_LANG[lang] ?? ".txt";
}

/** 卡片的身份（spec 2026-12-02 §3）。LeetCode 卡片由题号 + slug 直接算出，两台电脑结果一样。 */
export function cardIdFor(problemId: number, slug: string): string {
  return `lc-${String(problemId).padStart(4, "0")}-${slug}`;
}

const LEGACY_META = /^problems\/\d{4,}-[^/]+\/meta\.json$/;
const CARD_META = /^cards\/[^/]+\/meta\.json$/;

/**
 * 还没搬家的仓库：有 `problems/<题号>-<slug>/meta.json`、却一张 `cards/*​/meta.json` 都没有。
 * 新版本往这种仓库里写，会在 `problems/` 旁边另起一套 `cards/`、丢掉原来的间隔，
 * 所以写之前先认出来、停下，叫人先跑 scripts/migrate-to-cards.mjs。
 * 纯函数：吃的是调用方**已经拿到**的那棵树，不发请求。
 */
export function isLegacyLayout(paths: Iterable<string>): boolean {
  let legacy = false;
  for (const p of paths) {
    if (CARD_META.test(p)) return false;
    if (!legacy && LEGACY_META.test(p)) legacy = true;
  }
  return legacy;
}

export function cardDir(cardId: string): string {
  return `cards/${cardId}`;
}

export function cardMetaPath(cardId: string): string {
  return `${cardDir(cardId)}/meta.json`;
}

export function cardRecapPath(cardId: string): string {
  return `${cardDir(cardId)}/card.md`;
}

/**
 * 换键之前排进 outbox 的 op 只有题号 + slug。升级（store/migrateV4）会补上 cardId，
 * 这里再兜一次：读的地方永远拿得到卡片。
 */
export function cardOf(x: { cardId?: string; problemId?: number; slug?: string }): string {
  if (typeof x.cardId === "string" && x.cardId !== "") return x.cardId;
  // 只有换键之前排进 outbox、又没被升级补上的才会走到这里 —— 它们都是 LeetCode op
  return cardIdFor(x.problemId as number, x.slug as string);
}

/** `lc-0022-…` → 22。不是 LeetCode 卡片 → null */
export function problemIdOfCard(cardId: string): number | null {
  const m = /^lc-(\d+)-/.exec(cardId);
  return m ? Number(m[1]) : null;
}

export function problemDir(problemId: number, slug: string): string {
  return cardDir(cardIdFor(problemId, slug));
}

export function metaPath(problemId: number, slug: string): string {
  return `${problemDir(problemId, slug)}/meta.json`;
}

/** 复盘正文。UI 上叫「题解」，文件名是 card.md（spec 2026-12-02 §3，原 review.md）。 */
export function recapPath(problemId: number, slug: string): string {
  return `${problemDir(problemId, slug)}/card.md`;
}

/** 解法文件名，相对题目目录 —— meta.json 的 `solutions[].file` 存的就是这个。 */
export function solutionName(submissionId: string, lang: string): string {
  return `solution_${submissionId}${extForLang(lang)}`;
}

export function submissionsPath(month: string): string {
  return `activity/submissions/${month}.jsonl`;
}

export function reviewsPath(month: string): string {
  return `reviews/${month}.jsonl`;
}

export function coveragePath(): string {
  return "activity/coverage.json";
}

export function policyPath(policyVersion: string): string {
  return `policies/${policyVersion}.json`;
}

export function dailyPlanPath(date: string): string {
  return `plans/daily/${date}.json`;
}

/** 不可变版本快照。新 revision 是新文件，旧的一字不动（§7）。 */
export function planVersionPath(planId: string, revision: number): string {
  return `plans/versions/${planId}/${revision}.json`;
}

export function journeyPath(): string {
  return "journey.json";
}

/** 轮次快照（架构规格 §8）。开轮后 order / scope 不改，所以没有版本文件 —— 重建 = 新 roundId */
export function roundPath(roundId: string): string {
  return `plans/rounds/${roundId}.json`;
}
