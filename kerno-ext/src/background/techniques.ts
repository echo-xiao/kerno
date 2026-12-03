import { allLibrary, commitCapture, getKv, libraryCount, putLibrary, setKv, type KernoDb } from "../store/db.js";
import type { AttrEdit, UnixSeconds } from "../domain/types.js";
import type { CnLookup } from "./cnCatalog.js";
import { legacyBlocked } from "../sync/outbox.js";
import { LIBRARY_PROGRESS_KEY } from "./library.js";

/**
 * 题型回填（spec 2026-12-03 bilingual §5）：没题型的 LeetCode 卡，用 leetcode.cn 的标签中文名填上。
 * 一次性、一个 outbox 条目 → 一个 commit（批量读 + 一次 tree，≤ 9 个 GitHub 请求）。零 LeetCode 请求。
 */
export const TECHNIQUES_FILLED_KEY = "techniquesFilledAt";

export async function fillTechniques(deps: {
  db: KernoDb; lookup: CnLookup; now: () => UnixSeconds; writerId: string; newId: (p: string) => string;
}): Promise<{ cards: number }> {
  if ((await getKv<UnixSeconds>(deps.db, TECHNIQUES_FILLED_KEY)) !== null) return { cards: 0 };
  // 旧格式仓库：入队的条目推不出去。不入队、不设标记，搬完家再来
  if (await legacyBlocked(deps.db)) return { cards: 0 };
  // 题库索引没建完（首次同步中 / 还没有）时不动：不设标记，下次心跳再来
  if ((await getKv<string>(deps.db, "syncedHead")) == null) return { cards: 0 };
  if ((await getKv(deps.db, LIBRARY_PROGRESS_KEY)) != null) return { cards: 0 };
  if ((await libraryCount(deps.db)) === 0) return { cards: 0 };
  const all = await allLibrary(deps.db);
  const edits: AttrEdit[] = [];
  const filled = new Map<string, string[]>();
  let candidates = 0;
  for (const e of all) {
    // null / 没有 = 没填过；[] = 用户清空了，不碰
    if (e.problemId === null || e.techniques != null) continue;
    candidates += 1;
    const zh = deps.lookup.topicsZhOf(e.problemId);
    if (zh.length === 0) continue;
    edits.push({ cardId: e.cardId, group: "题型", add: zh, remove: [], onlyIfEmpty: true });
    filled.set(e.cardId, zh);
  }
  // 有候选却一张都没查到标签（清单坏了 / 还没拉全）：不设标记，等下次清单刷新再试
  if (candidates > 0 && edits.length === 0) return { cards: 0 };
  if (edits.length > 0) {
    await commitCapture(deps.db, {
      records: [], events: [], advances: [],
      entry: { opId: deps.newId("op"), writerId: deps.writerId, ops: [{ kind: "attrEdit", edits }],
        status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: deps.now() },
    });
    // 本地当场写回，免得下次又挑出同一批。上面有 await，重读一遍只改 techniques，不丢并发写
    const fresh = (await allLibrary(deps.db)).filter((e) => filled.has(e.cardId) && e.techniques == null);
    await putLibrary(deps.db, fresh.map((e) => ({ ...e, techniques: filled.get(e.cardId)! })));
  }
  await setKv(deps.db, TECHNIQUES_FILLED_KEY, deps.now());
  return { cards: edits.length };
}
