import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMPANY_BATCH,
  backfillCompanies,
  pendingCompanies,
} from "../../src/background/companies.js";
import { allLibrary, openDb, putLibrary, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import type { CompanyUpdate } from "../../src/domain/types.js";
import { cardIdFor } from "../../src/domain/paths.js";

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-companies-${n++}`);
});

const entry = (problemId: number, companies: string[] | null): LibraryEntry => ({
  problemId,
  cardId: cardIdFor(problemId, `p${problemId}`),
  path: `problems/${problemId}-p/meta.json`,
  blobSha: "a",
  slug: `p${problemId}`,
  title: `题 ${problemId}`,
  difficulty: "Easy",
  techniques: null,
  companies,
  lastAcceptedAt: 100,
  schedule: {
    method: null,
    state: "waitingForFirstReview",
    stage: null,
    dueAt: null,
    lastCompletedAt: null,
    timezone: "UTC",
    policyVersion: "pol-x",
    projectionVersion: 1,
  },
});

const deps = (over: Partial<Parameters<typeof backfillCompanies>[0]> = {}) => ({
  db,
  companyTags: vi.fn(async (slug: string) => [`C-${slug}`]),
  writerId: "w-1",
  now: () => 1000,
  newId: (p: string) => `${p}-1`,
  limit: COMPANY_BATCH,
  ...over,
});

const updatesIn = async (): Promise<CompanyUpdate[] | undefined> => {
  const [e] = await db.getAll("outbox");
  return (e?.ops as { kind: string; updates?: CompanyUpdate[] }[] | undefined)?.find(
    (o) => o.kind === "companies",
  )?.updates;
};

describe("pendingCompanies", () => {
  it("只挑没问过的（null），按题号升序", () => {
    const picked = pendingCompanies([entry(3, null), entry(1, null), entry(2, ["Google"])], 10);
    expect(picked.map((e) => e.problemId)).toEqual([1, 3]);
  });

  it("空数组是「问过了，这题没有公司」—— 不再问第二遍", () => {
    expect(pendingCompanies([entry(1, [])], 10)).toEqual([]);
  });

  // 真机上就是这么卡住的：索引按 blob SHA 增量，2B-3 加 companies 字段之前写进去的
  // 414 条根本没有这个键。判据写成 === null 时它们一道都挑不出来，回填静悄悄地
  // 什么都不做 —— 连一行日志都没有。
  it("旧条目**没有**这个字段，也算「没问过」", () => {
    const old = { ...entry(1, null) } as Partial<LibraryEntry>;
    delete old.companies;
    expect(pendingCompanies([old as LibraryEntry], 10).map((e) => e.problemId)).toEqual([1]);
  });

  it("一次最多 limit 条 —— 414 道要分批，不是一口气 414 个请求", () => {
    const all = Array.from({ length: 414 }, (_, i) => entry(i + 1, null));
    expect(pendingCompanies(all, 40)).toHaveLength(40);
  });
});

describe("backfillCompanies", () => {
  it("问到的写进一条 outbox，一个 companies op", async () => {
    await putLibrary(db, [entry(1, null), entry(2, null)]);
    const r = await backfillCompanies(deps());
    expect(r).toEqual({ asked: 2, failed: 0, remaining: 0 });
    expect(await updatesIn()).toEqual([
      { cardId: "lc-0001-p1", problemId: 1, slug: "p1", companies: ["C-p1"] },
      { cardId: "lc-0002-p2", problemId: 2, slug: "p2", companies: ["C-p2"] },
    ]);
  });

  it("本地索引当场写回 —— 否则下一轮会把同一批再问一遍", async () => {
    await putLibrary(db, [entry(1, null)]);
    await backfillCompanies(deps());
    expect((await allLibrary(db)).map((e) => e.companies)).toEqual([["C-p1"]]);
  });

  it("某一道问失败：它留着 null 下次再问，其余照常写", async () => {
    await putLibrary(db, [entry(1, null), entry(2, null)]);
    const companyTags = vi.fn(async (slug: string) => {
      if (slug === "p1") throw new Error("LC HTTP 500");
      return ["Google"];
    });
    const r = await backfillCompanies(deps({ companyTags }));
    expect(r).toEqual({ asked: 2, failed: 1, remaining: 1 });
    expect(await updatesIn()).toEqual([{ cardId: "lc-0002-p2", problemId: 2, slug: "p2", companies: ["Google"] }]);
    const left = (await allLibrary(db)).find((e) => e.problemId === 1)!;
    expect(left.companies).toBeNull();
  });

  it("没有要填的就什么都不做 —— 不推一个空 commit", async () => {
    await putLibrary(db, [entry(1, ["Google"])]);
    const d = deps();
    const r = await backfillCompanies(d);
    expect(r).toEqual({ asked: 0, failed: 0, remaining: 0 });
    expect(d.companyTags).not.toHaveBeenCalled();
    expect(await db.getAll("outbox")).toEqual([]);
  });

  it("分批：一轮只填 limit 条，remaining 报还剩多少", async () => {
    await putLibrary(db, Array.from({ length: 100 }, (_, i) => entry(i + 1, null)));
    const r = await backfillCompanies(deps({ limit: 40 }));
    expect(r).toEqual({ asked: 40, failed: 0, remaining: 60 });
    expect(await updatesIn()).toHaveLength(40);
  });

  it("题库是空的时候不炸 —— 还没读到题库和「都填完了」是两回事，但都不该写", async () => {
    const r = await backfillCompanies(deps());
    expect(r).toEqual({ asked: 0, failed: 0, remaining: 0 });
    expect(await db.getAll("outbox")).toEqual([]);
  });
});

describe("问失败的题 24 小时内不再问", () => {
  it("第二轮不再问它；过了 24 小时再问", async () => {
    await putLibrary(db, [entry(1, null)]);
    let t = 1000;
    const companyTags = vi.fn(async (_: string): Promise<string[]> => { throw new Error("LC 查不到"); });
    const run = () => backfillCompanies({ db, companyTags, writerId: "w", now: () => t, newId: (p) => `${p}-${t}`, limit: 40 });
    expect((await run()).asked).toBe(1);
    expect((await run()).asked).toBe(0);
    t += 86_400;
    expect((await run()).asked).toBe(1);
    expect(companyTags).toHaveBeenCalledTimes(2);
  });
});
