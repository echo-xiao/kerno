import { beforeEach, describe, expect, it, vi } from "vitest";
import { backfillState as stateOf, backfillTick as tickOf, setBackfillTarget as retargetOf } from "../../../src/platforms/leetcode/history.js";
import { LC_KV } from "../../../src/platforms/leetcode/keys.js";
import { lcHost } from "../../../src/background/sourceHost.js";
import { BudgetExceeded } from "../../../src/platforms/host.js";
import type { RawSubmission } from "../../../src/platforms/leetcode/cursor.js";
import { getKv, openDb, putLibrary, setKv, type KernoDb } from "../../../src/store/db.js";
import type { CapturedOp, Coverage, SubmissionRecord } from "../../../src/domain/types.js";

let db: KernoDb;
let n = 0;
const NOW = 1_800_000_000;
beforeEach(async () => {
  db = await openDb(`kerno-backfill-${n++}`);
});

const sub = (id: string, ts: number, status = "Accepted", slug = "two-sum"): RawSubmission =>
  ({ id, titleSlug: slug, lang: "python3", statusDisplay: status, timestamp: String(ts) });

function deps(pages: RawSubmission[][] | Error) {
  let i = 0;
  const lc = {
    submissionList: vi.fn(async (_o: number) => {
      if (pages instanceof Error) throw pages;
      return pages[i++] ?? [];
    }),
    submissionDetail: vi.fn(async (id: string) => ({ problemId: 1, slug: "two-sum", code: `# ${id}`, lang: "python3" })),
  };
  let k = 0;
  const sleep = vi.fn(async (_ms: number) => {});
  const host = lcHost(db, { now: () => NOW, newId: (p: string) => `${p}-${k++}`, writerId: "w", sleep });
  return { host, lc, sleep };
}

// 搬家前这几个函数吃 db / 一包 deps；现在吃 host + deps。测试里包一层，断言一个字不改
const backfillState = (d: KernoDb) => stateOf(lcHost(d));
const setBackfillTarget = (d: KernoDb, target: Parameters<typeof retargetOf>[1], now: number) => retargetOf(lcHost(d), target, now);
const backfillTick = (d: ReturnType<typeof deps>) => tickOf(d.host, d);

async function putKnown(ids: string[]) {
  const tx = db.transaction("submissions", "readwrite");
  for (const id of ids) {
    const r: SubmissionRecord = { submissionId: id, problemId: 1, slug: "two-sum", lang: "py", status: "Accepted", accepted: true, submittedAt: NOW - 10, capturedAt: NOW };
    await tx.objectStore("submissions").put(r);
  }
  await tx.done;
}

describe("backfillTick", () => {
  it("没开就什么都不打", async () => {
    const d = deps([[sub("a", 1)]]);
    expect(await backfillTick(d)).toEqual({ kind: "skipped", reason: "idle" });
    expect(d.lc.submissionList).not.toHaveBeenCalled();
  });

  it("一页：从已知条数往前退一页开始；只给 AC 查详情，每次之前等一下；只归档不记完成", async () => {
    await putKnown(Array.from({ length: 25 }, (_, i) => `k${i}`));
    await setKv(db, "lc:coverage", { schemaVersion: 1, account: "x", newestSubmittedAt: NOW, oldestCoveredAt: NOW - 100, lastCaptureAt: NOW, incomplete: true, incompleteReason: "firstCaptureLookbackLimit" } satisfies Coverage);
    await setBackfillTarget(db, "all", NOW);
    const d = deps([[sub("k24", NOW - 50), sub("x1", NOW - 200), sub("x2", NOW - 300, "Wrong Answer")]]);
    const r = await backfillTick(d);
    expect(r).toEqual({ kind: "page", archived: 2, requests: 2, reachedEnd: false });
    expect(d.lc.submissionList).toHaveBeenCalledWith(5);
    expect(d.lc.submissionDetail).toHaveBeenCalledTimes(1);
    expect(d.sleep).toHaveBeenCalledTimes(1);
    const outbox = await db.getAll("outbox");
    expect(outbox).toHaveLength(1);
    const kinds = outbox[0]!.ops.map((o) => o.kind);
    expect(kinds).toEqual(["captured", "captured", "coverage"]);
    for (const o of outbox[0]!.ops) if (o.kind === "captured") expect(o.event).toBeNull();
    expect(await db.count("events")).toBe(0);
    const s = await backfillState(db);
    expect(s).toMatchObject({ offset: 8, archived: 2, oldestSeen: NOW - 300, status: "running" });
    expect((await getKv<Coverage>(db, "lc:coverage"))!.oldestCoveredAt).toBe(NOW - 300);
  });

  it("没进库的题 AC：种子 meta 的标题、难度取本机清单", async () => {
    await setKv(db, LC_KV.catalog, { fetchedAt: NOW, items: [{ id: 1, slug: "two-sum", title: "Two Sum", difficulty: "Easy", paidOnly: false }] });
    await setBackfillTarget(db, "all", NOW);
    await backfillTick(deps([[sub("x1", NOW - 200)]]));
    const op = (await db.getAll("outbox"))[0]!.ops[0]!;
    expect(op.kind === "captured" && op.metaSeed).toMatchObject({ title: "Two Sum", attrs: { 难度: ["Easy"] }, lc: { problemId: 1 } });
  });

  it("空页 = 补完；全部目标补完时 coverage 不再 incomplete", async () => {
    await setKv(db, "lc:coverage", { schemaVersion: 1, account: "x", newestSubmittedAt: NOW, oldestCoveredAt: NOW - 100, lastCaptureAt: NOW, incomplete: true, incompleteReason: "firstCaptureLookbackLimit" } satisfies Coverage);
    await setBackfillTarget(db, "all", NOW);
    expect(await backfillTick(deps([[]]))).toMatchObject({ reachedEnd: true });
    expect((await backfillState(db)).status).toBe("done");
    expect((await getKv<Coverage>(db, "lc:coverage"))!.incomplete).toBe(false);
  });

  it("失败：offset 不前进，暂停一小时；暂停中不发请求", async () => {
    await setBackfillTarget(db, "30", NOW);
    const d = deps(new Error("LC HTTP 429"));
    expect(await backfillTick(d)).toEqual({ kind: "failed", error: "LC HTTP 429" });
    const s = await backfillState(db);
    expect(s).toMatchObject({ status: "paused", pausedUntil: NOW + 3600, offset: 0 });
    const d2 = deps([[sub("a", NOW)]]);
    expect(await backfillTick(d2)).toEqual({ kind: "skipped", reason: "paused" });
    expect(d2.lc.submissionList).not.toHaveBeenCalled();
  });

  it("暂停到点了接着翻", async () => {
    await setKv(db, LC_KV.historyBackfill, { ...(await setBackfillTarget(db, "all", NOW)), status: "paused", pausedUntil: NOW - 1 });
    const d = deps([[sub("a", NOW - 5)]]);
    expect((await backfillTick(d)).kind).toBe("page");
  });
});

describe("backfillRun（一次心跳翻几页）", () => {
  it("最多翻 PAGES_PER_TICK 页，页与页之间等 PAGE_GAP_MS", async () => {
    const { backfillRun: run, PAGES_PER_TICK, PAGE_GAP_MS } = await import("../../../src/platforms/leetcode/history.js");
    const backfillRun = (d: ReturnType<typeof deps>, pages?: number) => run(d.host, d, pages);
    await setBackfillTarget(db, "all", NOW);
    const pages = Array.from({ length: PAGES_PER_TICK + 2 }, (_, i) => [sub(`p${i}`, NOW - 100 - i, "Wrong Answer")]);
    const d = deps(pages);
    const rs = await backfillRun(d);
    expect(rs).toHaveLength(PAGES_PER_TICK);
    expect(d.lc.submissionList).toHaveBeenCalledTimes(PAGES_PER_TICK);
    expect((d.sleep.mock.calls as unknown as [number][]).filter(([ms]) => ms === PAGE_GAP_MS)).toHaveLength(PAGES_PER_TICK - 1);
  });

  it("翻到底就停，不再发请求", async () => {
    const { backfillRun: run } = await import("../../../src/platforms/leetcode/history.js");
    const backfillRun = (d: ReturnType<typeof deps>, pages?: number) => run(d.host, d, pages);
    await setBackfillTarget(db, "all", NOW);
    const d = deps([[sub("a", NOW - 100, "Wrong Answer")], []]);
    const rs = await backfillRun(d);
    expect(rs.map((r) => r.kind === "page" && r.reachedEnd)).toEqual([false, true]);
    expect(d.lc.submissionList).toHaveBeenCalledTimes(2);
  });

  it("一页失败就停（之后按退避暂停），不接着打", async () => {
    const { backfillRun: run } = await import("../../../src/platforms/leetcode/history.js");
    const backfillRun = (d: ReturnType<typeof deps>, pages?: number) => run(d.host, d, pages);
    await setBackfillTarget(db, "all", NOW);
    const d = deps(new Error("HTTP 429"));
    const rs = await backfillRun(d);
    expect(rs).toEqual([{ kind: "failed", error: "HTTP 429" }]);
    expect(d.lc.submissionList).toHaveBeenCalledTimes(1);
    expect((await backfillState(db)).status).toBe("paused");
  });
});

describe("backfillRun：一次心跳只排一条 outbox（一个 commit）", () => {
  it("翻了几页都并成一条，状态只在最后落盘", async () => {
    const { backfillRun: run } = await import("../../../src/platforms/leetcode/history.js");
    const backfillRun = (d: ReturnType<typeof deps>, pages?: number) => run(d.host, d, pages);
    await setKv(db, "lc:coverage", { schemaVersion: 1, account: "x", newestSubmittedAt: NOW, oldestCoveredAt: NOW - 100, lastCaptureAt: NOW, incomplete: true, incompleteReason: "firstCaptureLookbackLimit" } satisfies Coverage);
    await setBackfillTarget(db, "all", NOW);
    const d = deps([[sub("a1", NOW - 200, "Wrong Answer")], [sub("a2", NOW - 300, "Wrong Answer")], [sub("a3", NOW - 400, "Wrong Answer")]]);
    await backfillRun(d, 3);
    const outbox = await db.getAll("outbox");
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.ops.map((o) => o.kind)).toEqual(["captured", "captured", "captured", "coverage"]);
    expect(await db.count("submissions")).toBe(3);
    expect(await backfillState(db)).toMatchObject({ offset: 3, archived: 3, oldestSeen: NOW - 400, status: "running" });
  });

  it("中途一页失败：前面翻到的照样入一条，状态按失败退避", async () => {
    const { backfillRun: run } = await import("../../../src/platforms/leetcode/history.js");
    const backfillRun = (d: ReturnType<typeof deps>, pages?: number) => run(d.host, d, pages);
    await setBackfillTarget(db, "all", NOW);
    let i = 0;
    const d = deps([]);
    d.lc.submissionList = vi.fn(async () => {
      if (i++ === 0) return [sub("b1", NOW - 200, "Wrong Answer")];
      throw new Error("LC HTTP 429");
    });
    const rs = await backfillRun(d, 3);
    expect(rs.map((r) => r.kind)).toEqual(["page", "failed"]);
    expect(await db.getAll("outbox")).toHaveLength(1);
    expect(await backfillState(db)).toMatchObject({ offset: 1, archived: 1, status: "paused" });
  });
});

describe("backfillRun：收件失败也按退避暂停（不然下一次心跳立刻把同几页再翻一遍）", () => {
  it("intake 抛错 → 状态退回这一轮开始时、暂停 backoff 秒、backoff 翻倍；抛给调用方；暂停中不再发请求", async () => {
    const { backfillRun: run } = await import("../../../src/platforms/leetcode/history.js");
    await setBackfillTarget(db, "all", NOW);
    await setKv(db, LC_KV.historyBackfill, { ...(await backfillState(db)), offset: 40, archived: 7 });
    const d = deps([[sub("a1", NOW - 200)], [sub("a2", NOW - 300)]]);
    const host = { ...d.host, intake: async () => { throw new Error("idb 写不进去"); } };
    await expect(run(host, d, 2)).rejects.toThrow("idb 写不进去");
    expect(d.lc.submissionList).toHaveBeenCalledTimes(2);
    expect(await backfillState(db)).toMatchObject({
      offset: 40, archived: 7, status: "paused", pausedUntil: NOW + 3600, backoff: 7200, lastError: "idb 写不进去",
    });
    expect(await db.count("submissions")).toBe(0);

    const d2 = deps([[sub("a1", NOW - 200)]]);
    expect(await run(d2.host, d2, 2)).toEqual([{ kind: "skipped", reason: "paused" }]);
    expect(d2.lc.submissionList).not.toHaveBeenCalled();
  });
});

describe("backfillRun：超了请求预算", () => {
  it("和一页没取到一样：这一页不算、前面的照样入库、按退避暂停；再抛给调度器（不重试）", async () => {
    const { backfillRun: run } = await import("../../../src/platforms/leetcode/history.js");
    await setBackfillTarget(db, "all", NOW);
    let i = 0;
    const d = deps([]);
    d.lc.submissionList = vi.fn(async () => {
      if (i++ === 0) return [sub("b1", NOW - 200, "Wrong Answer")];
      throw new BudgetExceeded("leetcode.history", 1);
    });
    await expect(run(d.host, d, 3)).rejects.toBeInstanceOf(BudgetExceeded);
    expect(d.lc.submissionList).toHaveBeenCalledTimes(2);
    expect(await db.getAll("outbox")).toHaveLength(1);
    expect(await backfillState(db)).toMatchObject({ offset: 1, archived: 1, status: "paused", pausedUntil: NOW + 3600 });
  });
});

describe("captured op 带 cardId（spec §5）", () => {
  it("slug 改名：题库里第 1 题是 lc-0001-old，回溯到 slug new 的 AC → op.cardId 是老文件夹", async () => {
    await putLibrary(db, [{
      kind: "leetcode", lc: { problemId: 1, slug: "old" }, cardId: "lc-0001-old", path: "cards/lc-0001-old/meta.json", blobSha: "a",
      title: "两数之和", attrs: {}, tags: [], createdAt: null, updatedAt: null, lastCompletedAt: 1,
      schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 },
    }]);
    await setKv(db, "lc:slugMap", { new: 1 });
    await setBackfillTarget(db, "all", NOW);
    const d = deps([[sub("x1", NOW - 200, "Accepted", "new")]]);
    await backfillTick(d);
    const [entry] = await db.getAll("outbox");
    const cap = entry!.ops.find((o) => o.kind === "captured") as CapturedOp;
    expect(cap.cardId).toBe("lc-0001-old");
    expect(d.lc.submissionDetail).not.toHaveBeenCalled();
  });
});
