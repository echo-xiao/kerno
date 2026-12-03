import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { getKv, openDb, setKv, type KernoDb, type OutboxEntry } from "../../src/store/db.js";
import { dropCnLeftovers } from "../../src/background/cnLeftovers.js";

const entry = (opId: string, status: OutboxEntry["status"], onlyIfEmpty: boolean | undefined): OutboxEntry =>
  ({
    opId, writerId: "w", status, attempts: 0, nextAttemptAt: null, lastError: null, createdAt: 1, seq: 1,
    ops: [{ kind: "attrEdit", edits: [{ cardId: "lc-1", group: "题型", add: ["数组"], remove: [], ...(onlyIfEmpty ? { onlyIfEmpty } : {}) }] }],
  }) as unknown as OutboxEntry;

describe("dropCnLeftovers", () => {
  let db: KernoDb;
  beforeEach(async () => {
    db = await openDb(`cn-left-${Math.random()}`);
  });

  it("删旧 kv 键，只丢没推完的题型回填条目，其余不碰，且只做一次", async () => {
    for (const k of ["cnCatalog", "cnCatalogProgress", "cnCatalogFailedAt", "techniquesFilledAt"]) await setKv(db, k, 1);
    await setKv(db, "language", "en");
    await db.put("outbox", entry("fill-pending", "pending", true));
    await db.put("outbox", entry("fill-synced", "synced", true));
    await db.put("outbox", entry("user-edit", "pending", undefined));
    await dropCnLeftovers(db);
    for (const k of ["cnCatalog", "cnCatalogProgress", "cnCatalogFailedAt", "techniquesFilledAt"]) expect(await getKv(db, k)).toBeNull();
    expect(await getKv(db, "language")).toBe("en");
    expect((await db.getAllKeys("outbox")).sort()).toEqual(["fill-synced", "user-edit"]);
    await db.put("outbox", entry("fill-again", "pending", true));
    await dropCnLeftovers(db);
    expect(await db.getAllKeys("outbox")).toContain("fill-again");
  });
});
