import { allLibrary, commitCapture, getKv, putLibrary, setKv, type KernoDb } from "../store/db.js";
import type { AttrEdit, UnixSeconds } from "../domain/types.js";
import type { CnLookup } from "./cnCatalog.js";

/**
 * 题型回填（spec 2026-12-03 bilingual §5）：没题型的 LeetCode 卡，用 leetcode.cn 的标签中文名填上。
 * 一次性、一个 outbox 条目 → 一个 commit（批量读 + 一次 tree，≤ 9 个 GitHub 请求）。零 LeetCode 请求。
 */
export const TECHNIQUES_FILLED_KEY = "techniquesFilledAt";

export async function fillTechniques(deps: {
  db: KernoDb; lookup: CnLookup; now: () => UnixSeconds; writerId: string; newId: (p: string) => string;
}): Promise<{ cards: number }> {
  if ((await getKv<UnixSeconds>(deps.db, TECHNIQUES_FILLED_KEY)) !== null) return { cards: 0 };
  const all = await allLibrary(deps.db);
  const edits: AttrEdit[] = [];
  const filled = [];
  for (const e of all) {
    if (e.problemId === null || (e.techniques && e.techniques.length > 0)) continue;
    const zh = deps.lookup.topicsZhOf(e.problemId);
    if (zh.length === 0) continue;
    edits.push({ cardId: e.cardId, group: "题型", add: zh, remove: [] });
    filled.push({ ...e, techniques: zh });
  }
  if (edits.length > 0) {
    await commitCapture(deps.db, {
      records: [], events: [], advances: [],
      entry: { opId: deps.newId("op"), writerId: deps.writerId, ops: [{ kind: "attrEdit", edits }],
        status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: deps.now() },
    });
    await putLibrary(deps.db, filled); // 本地当场写回，免得下次又挑出同一批
  }
  await setKv(deps.db, TECHNIQUES_FILLED_KEY, deps.now());
  return { cards: edits.length };
}
