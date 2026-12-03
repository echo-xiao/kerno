export interface TreeEntry {
  path: string;
  sha: string;
}

const META = /^cards\/[^/]+\/meta\.json$/;

export function metaPathsOf(entries: readonly TreeEntry[]): TreeEntry[] {
  return entries.filter((e) => META.test(e.path));
}

const CARD = /^cards\/([^/]+)\/card\.md$/;
const LC_ID = /^lc-(\d{4,})-(.+)$/;

export interface OrphanCard {
  dir: string;
  cardId: string;
  cardPath: string;
  /** card.md 的 blob sha（树里现成的）：补出来的笔记 meta 记下它，同步时才不会当成「改过」 */
  cardSha: string;
  /** 文件夹名是 `lc-<题号>-<slug>` 的才有 */
  lc?: { problemId: number; slug: string };
}

/**
 * 只放了 card.md、还没有 meta.json 的卡片（spec §13）。
 * 认所有 `cards/<id>/` 一层文件夹（core-generic §8）；`lc-<题号>-<slug>` 顺带解出题号 / slug。纯函数。
 */
export function orphanCards(entries: readonly TreeEntry[]): OrphanCard[] {
  const metas = new Set(metaPathsOf(entries).map((e) => e.path));
  const out: OrphanCard[] = [];
  for (const e of entries) {
    const m = CARD.exec(e.path);
    if (!m) continue;
    const cardId = m[1]!;
    const dir = `cards/${cardId}`;
    if (metas.has(`${dir}/meta.json`)) continue;
    const lc = LC_ID.exec(cardId);
    const base = { dir, cardId, cardPath: e.path, cardSha: e.sha };
    out.push(lc ? { ...base, lc: { problemId: Number(lc[1]), slug: lc[2]! } } : base);
  }
  return out;
}

const LIST = /^lists\/[^/]+\.md$/;

/** 题单文件。只认 lists/ 下**一层**：子目录留给用户自己组织，我们不猜它的含义。 */
export function listPathsOf(entries: readonly TreeEntry[]): TreeEntry[] {
  return entries.filter((e) => LIST.test(e.path));
}

/**
 * 该重读哪些、本地哪些已经不在树里了。
 *
 * SHA 相同就跳过 —— git 已经精确算好了「什么变了」，不用版本号、不用 diff、
 * 不用比内容。实测：一次 recursive tree 975ms 就能拿到全部 2740 条的 SHA，
 * 而逐个读 blob 是 188ms 一个。
 *
 * gone 只是报告，不是删除指令：§9 说截断的树不是有效的完整索引，
 * 据此删本地题目是不可接受的失败模式。删不删由调用方决定。
 */
export function staleMetas(
  entries: readonly TreeEntry[],
  known: ReadonlyMap<string, string>,
): { fetch: TreeEntry[]; gone: string[] } {
  const metas = metaPathsOf(entries);
  const seen = new Set(metas.map((e) => e.path));
  return {
    fetch: metas.filter((e) => known.get(e.path) !== e.sha),
    gone: [...known.keys()].filter((p) => !seen.has(p)),
  };
}
