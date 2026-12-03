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

/** 笔记 / 网页卡 cardId 里标题那一段最多几个字（文件夹名别太长；cardId 整体还要过 router 的 200 字闸） */
const NOTE_SLUG_MAX = 50;

/**
 * 笔记 / 网页卡的身份（spec any-content §5）：`n-<YYYYMMDD>-<HHmm>-<标题>`，建卡那一刻的当地时间。
 * 标题只留字母 / 数字（中文照留），其余连成一个 `-`，ASCII 转小写；什么都不剩就叫 `note`。
 * 定下就不改：之后改标题只改 meta.title（spec 2026-12-03-kerno-generic-ui §3.2）。
 * 同一分钟同名（taken）→ 末尾加 `-2`、`-3`…。纯函数。
 */
export function noteCardId(title: string, at: number, tz: string, taken: (cardId: string) => boolean): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    })
      .formatToParts(new Date(at * 1000))
      .map((p) => [p.type, p.value]),
  );
  const slug =
    [...title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "")]
      .slice(0, NOTE_SLUG_MAX)
      .join("")
      .replace(/-+$/, "") || "note";
  const base = `n-${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}-${slug}`;
  if (!taken(base)) return base;
  for (let i = 2; ; i++) if (!taken(`${base}-${i}`)) return `${base}-${i}`;
}

const LEGACY_META = /^problems\/\d{4,}-[^/]+\/meta\.json$/;

/**
 * 还没搬家的仓库：有 `problems/<题号>-<slug>/meta.json`、却一张 `cards/*​/meta.json` 都没有。
 * 新版本往这种仓库里写，会在 `problems/` 旁边另起一套 `cards/`、丢掉原来的间隔，
 * 所以写之前先认出来、停下，叫人先跑 scripts/migrate-to-cards.mjs。
 * 纯函数：吃的是调用方**已经拿到**的那棵树，不发请求。
 */
export function isLegacyLayout(paths: Iterable<string>): boolean {
  let legacy = false;
  for (const p of paths) {
    if (cardIdOfMetaPath(p) !== null) return false;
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

const CARD_META_ID = /^cards\/([^/]+)\/meta\.json$/;

/** `cards/<id>/meta.json` → id；别的路径 → null。卡片身份 = 文件夹名（spec any-content §4） */
export function cardIdOfMetaPath(path: string): string | null {
  return CARD_META_ID.exec(path)?.[1] ?? null;
}

/**
 * outbox op 的卡片（core-generic §6）：cardId 为准。换键之前排进 outbox 的 op 只有题号 + slug，
 * 升级（store/migrateV4）会补上 cardId，这里再兜一次（读的时候补，同 withCardId）。
 * 两样都没有的坏条目 → null，调用方跳过，不造 `cards/lc-undefined-…`。
 */
export function opCardId(x: { cardId?: string; problemId?: number; slug?: string }): string | null {
  if (typeof x.cardId === "string" && x.cardId !== "") return x.cardId;
  // 只有换键之前排进 outbox、又没被升级补上的才会走到这里 —— 它们都是 LeetCode op
  if (typeof x.problemId === "number" && typeof x.slug === "string" && x.slug !== "") return cardIdFor(x.problemId, x.slug);
  return null;
}

/** `lc-0022-…` → 22。不是 LeetCode 卡片 → null */
export function problemIdOfCard(cardId: string): number | null {
  const m = /^lc-(\d+)-/.exec(cardId);
  return m ? Number(m[1]) : null;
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
