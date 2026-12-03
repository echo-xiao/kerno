import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb, putLibrary, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import { fillTechniques } from "../../src/background/techniques.js";
import type { CnLookup } from "../../src/background/cnCatalog.js";
import { cardIdFor } from "../../src/domain/paths.js";
import { planCommit } from "../../src/sync/commitPlan.js";
import { entryFrom } from "../../src/background/library.js";
import { seedMeta } from "../../src/background/pipeline.js";
import { attrsOf } from "../../src/practice/queueView.js";

const libEntry = (problemId: number, over: Partial<LibraryEntry> = {}): LibraryEntry => ({
  cardId: cardIdFor(problemId, `p${problemId}`),
  problemId,
  path: `problems/${problemId}-p/meta.json`,
  blobSha: "a",
  slug: `p${problemId}`,
  title: `题 ${problemId}`,
  difficulty: "Easy",
  techniques: null,
  companies: null,
  lastAcceptedAt: 100,
  schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: "UTC", policyVersion: null, projectionVersion: 1 },
  ...over,
});

const lookup: CnLookup = {
  titleOf: () => null,
  topicsZhOf: (id) => (id === 1 ? ["数组", "哈希表"] : id === 3 ? [] : ["树"]),
  topicName: (z) => z,
};

let db: KernoDb;
beforeEach(async () => { db = await openDb(`tech-${Math.random()}`); });
const deps = () => ({ db, lookup, now: () => 100, writerId: "w", newId: (p: string) => `${p}-1` });

describe("fillTechniques", () => {
  it("只给没题型的 LeetCode 卡填，一个 outbox 条目", async () => {
    await putLibrary(db, [
      libEntry(1, { techniques: null }),
      libEntry(2, { techniques: ["图论"] }),
      libEntry(3, { techniques: null }),
    ]);
    expect(await fillTechniques(deps())).toEqual({ cards: 1 });
    const out = await db.getAll("outbox");
    expect(out).toHaveLength(1);
    expect(out[0]!.ops).toEqual([{ kind: "attrEdit", edits: [{ cardId: expect.any(String), group: "题型", add: ["数组", "哈希表"], remove: [] }] }]);
  });

  it("只做一次", async () => {
    await putLibrary(db, [libEntry(1, { techniques: null })]);
    await fillTechniques(deps());
    expect(await fillTechniques(deps())).toEqual({ cards: 0 });
    expect(await db.getAll("outbox")).toHaveLength(1);
  });
});

describe("v3 meta 往返", () => {
  it("techniques: null 的 v3 卡：attrEdit 题型 → 索引读回 techniques", () => {
    const P = "cards/lc-1/meta.json";
    const v3 = JSON.stringify({
      schemaVersion: 3, cardId: "lc-1", kind: "leetcode", title: "Two Sum", tags: [],
      leetcode: { problemId: 1, slug: "two-sum", difficulty: "Easy", techniques: null, companies: [], firstAcceptedAt: 1, lastAcceptedAt: 1 },
      schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 },
    });
    const r = planCommit({
      ops: [{ kind: "attrEdit", edits: [{ cardId: "lc-1", group: "题型", add: ["数组", "哈希表"], remove: [] }] }],
      existing: { [P]: v3 }, writerId: "w", opId: "o", timezone: "UTC", today: "2026-12-03",
    });
    const f = r.files.find((x) => x.path === P)!;
    expect(entryFrom(P, "sha", f.content)!.techniques).toEqual(["数组", "哈希表"]);
  });
});

describe("新卡与显示", () => {
  const rec = { submittedAt: 5 } as Parameters<typeof seedMeta>[2];
  it("seedMeta 带题型；空 → null", () => {
    expect(seedMeta(1, "a", rec, undefined, ["数组"]).techniques).toEqual(["数组"]);
    expect(seedMeta(1, "a", rec, undefined, []).techniques).toBeNull();
    expect(seedMeta(1, "a", rec).techniques).toBeNull();
  });
  it("attrsOf 只换显示名", () => {
    const e = libEntry(1, { techniques: ["数组"] });
    expect(attrsOf(e, undefined, true, (z) => (z === "数组" ? "Array" : z))["题型"]).toEqual(["Array"]);
    expect(e.techniques).toEqual(["数组"]);
  });
});
