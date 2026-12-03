import { getKv, setKv, type KernoDb, type OutboxEntry } from "../store/db.js";

/**
 * 2026-12-03 撤销 leetcode.cn 之后的一次性本机清理（零网络）：
 * 删掉当时存下的清单 / 进度 / 失败时间 / 题型回填标记，并丢掉还没推上去的题型回填条目。
 * 回填条目的特征：attrEdit 的 edits 带 `onlyIfEmpty: true`（这个字段已从类型里删了，只在旧数据里有）。
 * 已推送的（synced）和正在推的（sending）不碰。
 */
const DONE_KEY = "cnCleanupDone";
const OLD_KV = ["cnCatalog", "cnCatalogProgress", "cnCatalogFailedAt", "techniquesFilledAt"];

const isBackfill = (op: unknown): boolean => {
  const o = op as { kind?: string; edits?: { onlyIfEmpty?: boolean }[] };
  return o.kind === "attrEdit" && Array.isArray(o.edits) && o.edits.some((e) => e.onlyIfEmpty === true);
};

export async function dropCnLeftovers(db: KernoDb): Promise<void> {
  if (await getKv<boolean>(db, DONE_KEY)) return;
  const tx = db.transaction(["kv", "outbox"], "readwrite");
  for (const k of OLD_KV) await tx.objectStore("kv").delete(k);
  const outbox = tx.objectStore("outbox");
  for (const e of (await outbox.getAll()) as OutboxEntry[]) {
    if (e.status === "synced" || e.status === "sending") continue;
    if (!e.ops.some(isBackfill)) continue;
    const rest = e.ops.filter((op) => !isBackfill(op));
    if (rest.length === 0) await outbox.delete(e.opId);
    else await outbox.put({ ...e, ops: rest });
  }
  await tx.done;
  await setKv(db, DONE_KEY, true);
}
