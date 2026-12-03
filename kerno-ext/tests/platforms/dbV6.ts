// tests/platforms/dbV6.ts
//
// 冻结的 IndexedDB v6 形状（抄自 53463e1:kerno-ext/src/store/db.ts —— v7 之前最后一版）：
// 真机上的库现在就是这个样子。tickHarness 的 `seedV6` 用它建库、写旧键名，关掉，再交给**真的** openDb 升 v7。
//
// 只留建表这一段，而且是 v6 的最终形状一步建好（不重放 v1–v6 的历史步骤）：v7 只动 kv，
// 别的表在 v6 → v7 之间不变，要的只是「库是 v6、kv 里是旧名」这个起点。
// 故意不 import src/store/db.ts：生产代码以后再改，这里也不能跟着变。
import { openDB, type IDBPDatabase } from "idb";

export type V6Db = IDBPDatabase;

export function openV6(name = "kerno"): Promise<V6Db> {
  return openDB(name, 6, {
    upgrade(db) {
      const subs = db.createObjectStore("submissions", { keyPath: "submissionId" });
      subs.createIndex("byTime", "submittedAt");
      const events = db.createObjectStore("events", { keyPath: "eventId" });
      events.createIndex("byDay", "activityDay");
      db.createObjectStore("advances", { keyPath: "cardId" });
      db.createObjectStore("outbox", { keyPath: "opId" });
      db.createObjectStore("kv", { keyPath: "key" });
      const lib = db.createObjectStore("library", { keyPath: "cardId" });
      lib.createIndex("byPath", "path");
    },
  });
}

export async function putKvV6(db: V6Db, key: string, value: unknown): Promise<void> {
  await db.put("kv", { key, value });
}
