import { beforeEach, describe, expect, it } from "vitest";
import { recordNoteEdits, NOTE_SYNC_KEY } from "../../src/background/noteEdits.js";
import { allLibrary, getKv, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";

const NOW = Math.floor(Date.UTC(2026, 11, 10, 12) / 1000);
let db: KernoDb;
let n = 0;
const note: LibraryEntry = {
  cardId: "n-1", problemId: null, platform: "note", url: null, cardSha: "old",
  path: "cards/n-1/meta.json", blobSha: "m", slug: "", title: "堆模板", difficulty: null,
  techniques: null, companies: null, lastAcceptedAt: null,
  schedule: { method: "interval", state: "scheduled", stage: 1, dueAt: "2026-12-05", lastCompletedAt: 1, timezone: "UTC", policyVersion: "p", projectionVersion: 1 },
};

beforeEach(async () => {
  db = await openDb(`kerno-notes-${n++}`);
  await setKv(db, "policy", { schemaVersion: 1, policyVersion: "p", createdAt: 1, ...defaultPolicyParams("UTC") });
  await setKv(db, "journey", { reviewPlatforms: ["leetcode", "note"] });
  await setKv(db, NOTE_SYNC_KEY, NOW - 86_400);
  await putLibrary(db, [note]);
  await setKv(db, "dailyPlan", {
    schemaVersion: 1, planId: "plan-2026-12-10", revision: 1, versionRef: "x", date: "2026-12-10", timezone: "UTC",
    items: [{ itemId: "plan-2026-12-10:review:n-1", cardId: "n-1", kind: "review", status: "pending", creditedBy: null }],
  });
});

const run = () =>
  recordNoteEdits({ db, tree: [{ path: "cards/n-1/card.md", sha: "new" }], now: () => NOW, writerId: "w", newId: (p) => `${p}-1` });

describe("recordNoteEdits", () => {
  it("一条 outbox：noteEdited + 抵扣过的计划；本地题库当场写回 cardSha；不重复算", async () => {
    expect(await run()).toEqual({ edits: 1, completions: 1 });
    const [entry] = await db.getAll("outbox");
    expect(entry!.ops.map((o) => o.kind)).toEqual(["noteEdited", "plan"]);
    expect((await getKv<{ items: Array<{ status: string }> }>(db, "dailyPlan"))!.items[0]!.status).toBe("done");
    expect((await allLibrary(db))[0]).toMatchObject({ cardSha: "new", schedule: { stage: 2 } });
    expect(await db.count("events")).toBe(1);
    // 推上去之前再同步一次：本地已经是新 sha，什么都不出
    expect(await run()).toEqual({ edits: 0, completions: 0 });
    expect(await db.count("outbox")).toBe(1);
  });
});
