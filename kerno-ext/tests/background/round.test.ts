import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { ensureRound, restartRound, stopRound, ROUND_KEY } from "../../src/background/round.js";
import { openDb, putLibrary, getKv, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import { ANY_SCOPE } from "../../src/practice/candidates.js";
import type { Round } from "../../src/practice/round.js";
import { cardIdFor } from "../../src/domain/paths.js";

let db: KernoDb;
let n = 0;
let seq = 0;
beforeEach(async () => { db = await openDb(`kerno-round-${n++}`); });

const lib = (problemId: number, lastCompletedAt: number): LibraryEntry => ({
  kind: "leetcode", lc: { problemId, slug: `p${problemId}` }, cardId: cardIdFor(problemId, `p${problemId}`), path: `problems/${problemId}/meta.json`, blobSha: "a",
  title: `题${problemId}`, attrs: { 难度: ["Easy"] }, tags: [], createdAt: null, updatedAt: null, lastCompletedAt,
  schedule: { method: "interval", state: "scheduled", stage: 1, dueAt: "2026-12-30",
    lastCompletedAt: null, timezone: "UTC", policyVersion: "pol-r", projectionVersion: 1 },
});

const deps = (over = {}) => ({
  db, method: "round" as const, today: "2026-12-02", timezone: "UTC", policyVersion: "pol-r",
  scope: ANY_SCOPE, listMembers: null, now: () => 100, writerId: "w", newId: (p: string) => `${p}-${++seq}`,
  ...over,
});
const roundOps = async () =>
  (await db.getAll("outbox")).flatMap((e) => e.ops).filter((o) => o.kind === "round");

describe("ensureRound", () => {
  it("阶梯方式：什么都不做", async () => {
    expect(await ensureRound(deps({ method: "interval" }))).toBeNull();
    expect(await getKv(db, ROUND_KEY)).toBeNull();
  });

  it("还没有轮 → 第 1 轮（今天），排一条 round op", async () => {
    await putLibrary(db, [lib(2, 200), lib(1, 100)]);
    const r = await ensureRound(deps());
    expect(r).toMatchObject({ number: 1, order: ["lc-0001-p1", "lc-0002-p2"], status: "active", startedOn: "2026-12-02" });
    expect(await roundOps()).toHaveLength(1);
  });

  it("active 的轮 → 原样返回，不排 op", async () => {
    await putLibrary(db, [lib(1, 1)]);
    const first = await ensureRound(deps());
    expect(await ensureRound(deps({ today: "2026-12-05" }))).toEqual(first);
    expect(await roundOps()).toHaveLength(1);
  });

  it("今天刚结束 → 不开（同一天不循环）；结束日早于今天 → 第 N+1 轮", async () => {
    await putLibrary(db, [lib(1, 1)]);
    const done: Partial<Round> = { status: "finished", endedOn: "2026-12-02" };
    await setKv(db, ROUND_KEY, { ...(await ensureRound(deps()))!, ...done });
    expect(await ensureRound(deps())).toBeNull();
    expect(await ensureRound(deps({ today: "2026-12-03" }))).toMatchObject({ number: 2, startedOn: "2026-12-03" });
  });

  it("一题没做就切回阶梯 → 再切回来：还是第 1 轮（新文件）", async () => {
    await putLibrary(db, [lib(1, 1)]);
    await ensureRound(deps());
    await stopRound(deps());
    expect((await getKv<Round>(db, ROUND_KEY))!.status).toBe("stopped");
    expect(await ensureRound(deps())).toMatchObject({ number: 1, seq: 2, roundId: "round-2-2026-12-02" });
  });

  it("做过几道再停 → 再切回来：第 2 轮", async () => {
    await putLibrary(db, [lib(1, 1), lib(2, 2)]);
    const r = (await ensureRound(deps()))!;
    await setKv(db, ROUND_KEY, { ...r, done: ["lc-0001-p1"] });
    await stopRound(deps());
    expect(await ensureRound(deps())).toMatchObject({ number: 2 });
  });

  it("旧数据：来回切出来的「第 9 轮」一题没做 → 改回第 1 轮，文件名不动", async () => {
    await putLibrary(db, [lib(1, 1)]);
    const r = (await ensureRound(deps()))!;
    const { seq: _s, ...legacy } = { ...r, number: 9, roundId: "round-9-2026-12-02" };
    await setKv(db, ROUND_KEY, legacy);
    expect(await ensureRound(deps())).toMatchObject({ number: 1, seq: 9, roundId: "round-9-2026-12-02" });
  });
});

describe("restartRound", () => {
  it("当前轮 stopped，开新的（一题没做 = 还是第 1 遍，文件名不撞）；两条 round op", async () => {
    await putLibrary(db, [lib(1, 1)]);
    await ensureRound(deps());
    const r = await restartRound(deps());
    expect(r).toMatchObject({ number: 1, seq: 2, status: "active", roundId: "round-2-2026-12-02" });
    const ops = await roundOps();
    expect(ops.map((o) => (o as { round: Round }).round.status)).toEqual(["active", "stopped", "active"]);
  });
});

describe("改范围立刻生效（ensureRound）", () => {
  it("范围变了：同一轮按新范围重排、写一条 round op；做过的照样在 done 里", async () => {
    await putLibrary(db, [lib(1, 1), { ...lib(2, 2), attrs: { 难度: ["Easy"], 公司: ["Google"] } }]);
    const r = (await ensureRound(deps()))!;
    await setKv(db, ROUND_KEY, { ...r, done: ["lc-0002-p2"] });
    const google = { ...ANY_SCOPE, attrs: { 公司: ["Google"] } };
    const after = await ensureRound(deps({ scope: google }));
    // 唯一的题已经做过 → 这一轮做完
    expect(after).toBeNull();
    const stored = (await getKv<Round>(db, ROUND_KEY))!;
    expect(stored).toMatchObject({ roundId: r.roundId, order: ["lc-0002-p2"], done: ["lc-0002-p2"], status: "finished" });
    expect((await roundOps()).length).toBe(2);
  });
});
