import { beforeEach, describe, expect, it, vi } from "vitest";
import { ANY_SCOPE, platformOf } from "../../src/practice/candidates.js";
import {
  ensureTodayPlan,
  entryFrom,
  syncLibrary,
  syncLists,
  type LibraryDeps,
  type PlanDeps,
  type StoredList,
} from "../../src/background/library.js";
import { cardIdFor } from "../../src/domain/paths.js";
import { allLibrary, getKv, libraryCount, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";

const META = (problemId: number, dueAt: string | null) =>
  JSON.stringify({
    schemaVersion: 1,
    domain: "leetcode",
    problemId,
    slug: `p${problemId}`,
    title: `题 ${problemId}`,
    difficulty: "Easy",
    techniques: null,
    companies: null,
    firstAcceptedAt: 1,
    lastAcceptedAt: 100,
    promptOrigin: "leetcode-statement",
    solutions: [],
    schedule: {
      method: dueAt ? "interval" : null,
      state: dueAt ? "scheduled" : "waitingForFirstReview",
      stage: dueAt ? 1 : null,
      dueAt,
      lastCompletedAt: null,
      timezone: "UTC",
      policyVersion: "pol-x",
      projectionVersion: 1,
    },
  });

let db: KernoDb;
let n = 0;
let seq = 0;
beforeEach(async () => {
  db = await openDb(`kerno-bglib-${n++}`);
});

function deps(over: Partial<LibraryDeps> = {}): LibraryDeps {
  return {
    db,
    head: async () => "sha1",
    tree: async () => [
      { path: "cards/lc-0001-p1/meta.json", sha: "m1" },
      { path: "cards/lc-0002-p2/meta.json", sha: "m2" },
      { path: "journey.json", sha: "j" },
    ],
    readMetas: vi.fn(async (_sha: string, paths: string[]) =>
      Object.fromEntries(paths.map((p, i) => [p, META(i + 1, null)])),
    ),
    ...over,
  };
}

describe("syncLibrary", () => {
  it("第一次把题库灌进来", async () => {
    const r = await syncLibrary(deps());
    expect(r.read).toBe(2);
    expect(await libraryCount(db)).toBe(2);
  });

  it("第二次什么都不读 —— SHA 没变（这就是省掉 414 次请求的地方）", async () => {
    const d = deps();
    await syncLibrary(d);
    const again = await syncLibrary(d);
    expect(again.read).toBe(0);
    expect(again.skipped).toBe(2);
  });

  it("只有变了的那道题会被重读", async () => {
    const d = deps();
    await syncLibrary(d);
    const changed = deps({
      tree: async () => [
        { path: "cards/lc-0001-p1/meta.json", sha: "m1" },
        { path: "cards/lc-0002-p2/meta.json", sha: "CHANGED" },
      ],
      readMetas: d.readMetas,
    });
    const r = await syncLibrary(changed);
    expect(r.read).toBe(1);
  });

  it("读不回来的 meta 不写进索引 —— 宁可少一道题，不要一条空记录", async () => {
    const r = await syncLibrary(deps({ readMetas: async (_s, paths) => Object.fromEntries(paths.map((p) => [p, null])) }));
    expect(r.read).toBe(0);
    expect(await libraryCount(db)).toBe(0);
  });

  it("坏 JSON 跳过那一条，不让整批失败", async () => {
    const r = await syncLibrary(
      deps({
        readMetas: async (_s, paths) =>
          Object.fromEntries(paths.map((p, i) => [p, i === 0 ? "{坏的" : META(2, null)])),
      }),
    );
    expect(r.read).toBe(1);
    expect(r.broken).toEqual(["cards/lc-0001-p1/meta.json"]);
  });
});

function planDeps(over: Partial<PlanDeps> = {}): PlanDeps {
  return {
    db,
    today: "2026-11-29",
    timezone: "UTC",
    policyVersion: "pol-x",
    limits: { reviewLimit: 20, newGoal: 0 },
    mode: "review",
    scope: ANY_SCOPE,
    listMembers: null,
    mainList: [],
    mainListId: null,
    now: () => 1_795_985_000,
    writerId: "w-1",
    newId: (p) => `${p}-${++seq}`,
    ...over,
  };
}

const entry = (problemId: number, dueAt: string | null): LibraryEntry => ({
  kind: "leetcode",
  lc: { problemId, slug: `p${problemId}` },
  cardId: cardIdFor(problemId, `p${problemId}`),
  path: `problems/${problemId}-x/meta.json`,
  blobSha: "a",
  title: `题 ${problemId}`,
  attrs: { 难度: ["Easy"] },
  tags: [],
  createdAt: null,
  updatedAt: null,
  lastCompletedAt: 100,
  schedule: {
    method: dueAt ? "interval" : null,
    state: dueAt ? "scheduled" : "waitingForFirstReview",
    stage: dueAt ? 1 : null,
    dueAt,
    lastCompletedAt: null,
    timezone: "UTC",
    policyVersion: "pol-x",
    projectionVersion: 1,
  },
});

describe("ensureTodayPlan", () => {
  it("当天没有计划就生成一份，并排进 outbox", async () => {
    await putLibrary(db, [entry(1, "2026-11-01")]);
    const plan = await ensureTodayPlan(planDeps());
    expect(plan!.items.map((i) => i.cardId)).toEqual(["lc-0001-p1"]);
    expect(await db.getAll("outbox")).toHaveLength(1);
  });

  it("当天已有计划就直接返回，不重新抽题（§7：重启不重复抽题）", async () => {
    await putLibrary(db, [entry(1, "2026-11-01")]);
    const first = await ensureTodayPlan(planDeps());
    const again = await ensureTodayPlan(planDeps());
    expect(again!.revision).toBe(first!.revision);
    expect(await db.getAll("outbox")).toHaveLength(1);
  });

  it("索引是空的时候不生成计划 —— 空队列和「没题可做」是两个断言", async () => {
    expect(await ensureTodayPlan(planDeps())).toBeNull();
    expect(await db.getAll("outbox")).toHaveLength(0);
  });

  it("换一天会生成新的计划", async () => {
    await putLibrary(db, [entry(1, "2026-11-01")]);
    await ensureTodayPlan(planDeps());
    const tomorrow = await ensureTodayPlan(planDeps({ today: "2026-11-30" }));
    expect(tomorrow!.planId).toBe("plan-2026-11-30");
    expect(await db.getAll("outbox")).toHaveLength(2);
  });

  it("换一天时，被换下的那份留作 previousDailyPlan —— 跨午夜的 origin 要从它上面标（§7.2）", async () => {
    await putLibrary(db, [entry(1, "2026-11-01")]);
    const first = await ensureTodayPlan(planDeps());
    await ensureTodayPlan(planDeps({ today: "2026-11-30" }));
    expect(await getKv(db, "previousDailyPlan")).toEqual(first);
  });
});

describe("题单同步", () => {
  it("SHA 没变就不重读，结果进 kv lists", async () => {
    const db = await openDb(`kerno-lists-${Math.random()}`);
    const md = "# 秋招\n\n| 题号 |\n| --- |\n| 1 |\n| 2 |\n";
    let reads = 0;
    const deps: LibraryDeps = {
      db,
      head: async () => "c1",
      tree: async () => [{ path: "lists/fall.md", sha: "s1" }],
      readMetas: async (_c, paths) => {
        reads += paths.length;
        return { "lists/fall.md": md };
      },
    };

    expect((await syncLists(deps)).read).toBe(1);
    expect(reads).toBe(1);

    expect((await syncLists(deps)).read).toBe(0);
    expect(reads).toBe(1); // 没有再读一次

    const stored = await getKv<StoredList[]>(db, "lists");
    expect(stored?.[0]?.items.map((i) => i.problemId)).toEqual([1, 2]);
    expect(stored?.[0]?.title).toBe("秋招");
  });

  it("某份题单读不回来时保留上次有效版本，不当成空题单（§8.2）", async () => {
    const db = await openDb(`kerno-lists-${Math.random()}`);
    let fail = false;
    const deps: LibraryDeps = {
      db,
      head: async () => (fail ? "c2" : "c1"),
      tree: async () => [{ path: "lists/fall.md", sha: fail ? "s2" : "s1" }],
      readMetas: async () => ({ "lists/fall.md": fail ? null : "| 题号 |\n| --- |\n| 1 |\n" }),
    };

    await syncLists(deps);
    fail = true;
    expect((await syncLists(deps)).kept).toBe(1);

    const stored = await getKv<StoredList[]>(db, "lists");
    expect(stored?.[0]?.items).toHaveLength(1); // 上次有效版本还在
  });

  it("仓库里的题单被删掉后，本地也不再有它", async () => {
    const db = await openDb(`kerno-lists-${Math.random()}`);
    let present = true;
    const deps: LibraryDeps = {
      db,
      head: async () => "c1",
      tree: async () => (present ? [{ path: "lists/fall.md", sha: "s1" }] : []),
      readMetas: async () => ({ "lists/fall.md": "| 题号 |\n| --- |\n| 1 |\n" }),
    };
    await syncLists(deps);
    present = false;
    await syncLists(deps);
    expect(await getKv<StoredList[]>(db, "lists")).toEqual([]);
  });
});

describe("companies 收口", () => {
  const metaWith = (companies: unknown) =>
    JSON.stringify({
      schemaVersion: 1,
      domain: "leetcode",
      problemId: 1,
      slug: "x",
      title: "X",
      difficulty: "Easy",
      techniques: ["二叉树"],
      companies,
      firstAcceptedAt: 1,
      lastAcceptedAt: 2,
      promptOrigin: null,
      solutions: [],
      schedule: {
        method: null,
        state: "waitingForFirstReview",
        stage: null,
        dueAt: null,
        lastCompletedAt: null,
        timezone: null,
        policyVersion: null,
        projectionVersion: 1,
      },
    });

  it.each([
    ["null（没问过）", null, null],
    ["空数组（问过了，这题没有公司）", [], []],
    ["真数据", ["Amazon"], ["Amazon"]],
    ["字符串（脏数据）", "Amazon", null],
    ["对象（脏数据）", { a: 1 }, null],
    ["混了非字符串的数组（脏数据）", ["Amazon", 7], null],
  ])("%s", async (_name, input, expected) => {
    const db = await openDb(`kerno-co-${Math.random()}`);
    const deps: LibraryDeps = {
      db,
      head: async () => "c1",
      tree: async () => [{ path: "cards/lc-0001-x/meta.json", sha: "s1" }],
      readMetas: async () => ({ "cards/lc-0001-x/meta.json": metaWith(input) }),
    };
    await syncLibrary(deps);
    const [entry] = await allLibrary(db);
    expect(entry?.attrs["公司"] ?? null).toEqual(expected);
  });
});

describe("entryFrom", () => {
  it("v3（leetcode 块 + tags）读得出题号、正文标签、updatedAt（spec §13）", () => {
    const raw = JSON.stringify({
      schemaVersion: 3, cardId: "lc-0022-generate-parentheses", kind: "leetcode", title: "括号生成",
      createdAt: 100, updatedAt: 500, tags: ["组合", "题型/回溯"],
      schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 },
      leetcode: { problemId: 22, slug: "generate-parentheses", difficulty: "Medium", firstAcceptedAt: 100, lastAcceptedAt: 300, techniques: ["回溯"], companies: null, companiesFetched: false },
    });
    const e = entryFrom("cards/lc-0022-generate-parentheses/meta.json", "s", raw)!;
    expect(e).toMatchObject({ kind: "leetcode", lc: { problemId: 22, slug: "generate-parentheses" }, tags: ["组合"], updatedAt: 500, lastCompletedAt: 300 });
    // companies: null = 没问过 → attrs 里没有 公司 这个键
    expect(e.attrs).toEqual({ 难度: ["Medium"], 题型: ["回溯"] });
  });

  it("没有题号的卡片（笔记）也进题库索引：来源 note、没有题号、没排过期（阶段 5 第 3 步）", () => {
    const raw = JSON.stringify({ cardId: "n-20261201-1501-堆模板", kind: "note", title: "堆模板" });
    const e = entryFrom("cards/n-20261201-1501-堆模板/meta.json", "s", raw);
    expect(e).toMatchObject({
      cardId: "n-20261201-1501-堆模板",
      kind: "note",
      title: "堆模板",
      attrs: {},
      tags: [],
      schedule: { state: "waitingForFirstReview", dueAt: null },
    });
    expect(e!.lc).toBeUndefined();
    expect(e!.source).toBeUndefined();
    expect(platformOf(e!)).toBe("note");
    expect(e!.skip).toBeUndefined();
  });

  it("网页卡片：来源和网址取 meta.source；review: false = 跳过", () => {
    const raw = JSON.stringify({
      cardId: "n-20261202-0900-attention",
      kind: "note",
      title: "Attention",
      source: { platform: "web", url: "https://arxiv.org/abs/1706.03762" },
      review: false,
    });
    const e = entryFrom("cards/n-20261202-0900-attention/meta.json", "s", raw)!;
    expect(e).toMatchObject({
      kind: "note",
      source: { platform: "web", url: "https://arxiv.org/abs/1706.03762" },
      skip: true,
    });
    expect(platformOf(e)).toBe("web");
  });

  it("LeetCode 卡片：来源 leetcode，网址按 slug 拼；标题缺了退回 cardId", () => {
    const raw = JSON.stringify({ schemaVersion: 3, cardId: "lc-0022-generate-parentheses", leetcode: { problemId: 22, slug: "generate-parentheses" } });
    expect(entryFrom("cards/lc-0022-generate-parentheses/meta.json", "s", raw)).toMatchObject({
      kind: "leetcode",
      lc: { problemId: 22, slug: "generate-parentheses" },
      source: { platform: "leetcode", url: "https://leetcode.com/problems/generate-parentheses/" },
      title: "lc-0022-generate-parentheses",
    });
  });
});

describe("只放了 card.md 的文件夹：补 meta（spec §13）", () => {
  const card = "# 22. 括号生成\n\n难点在于条件 #组合 #回溯";
  const seedDeps = (paths: string[], read = vi.fn(async (_s: string, ps: string[]) => Object.fromEntries(ps.map((p) => [p, card])))) => ({
    db,
    head: async () => "sha1",
    tree: async () => paths.map((path) => ({ path, sha: "x" })),
    readMetas: read,
    now: () => 1_800_000_000 as never,
    writerId: "w",
    newId: (p: string) => `${p}-1`,
  });

  it("没 meta 的 lc- 卡片补一份进 outbox + 本地索引；有 meta 的不碰；排过的不重排", async () => {
    const { seedOrphanCards } = await import("../../src/background/library.js");
    const { dueOutbox } = await import("../../src/store/db.js");
    const read = vi.fn(async (_s: string, ps: string[]) => Object.fromEntries(ps.map((p) => [p, card])));
    const d = seedDeps([
      "cards/lc-0022-generate-parentheses/card.md",
      "cards/lc-0001-two-sum/card.md",
      "cards/lc-0001-two-sum/meta.json",
    ], read);
    expect(await seedOrphanCards(d)).toEqual({ seeded: 1, left: 0 });
    expect(read).toHaveBeenCalledWith("sha1", ["cards/lc-0022-generate-parentheses/card.md"]);
    const lib = await allLibrary(db);
    // 题名不取 card.md 的标题（2026-12-03：一律用 leetcode.com 英文名）；本机没清单 → 先用 slug，补标签时 LeetCode 给
    expect(lib.map((e) => [e.lc?.problemId, e.title, e.tags])).toEqual([[22, "generate-parentheses", ["组合", "回溯"]]]);
    const out = await dueOutbox(db, 2_000_000_000 as never);
    expect(out[0]!.ops[0]).toMatchObject({ kind: "seedCards", cards: [{ problemId: 22, slug: "generate-parentheses" }] });
    expect(await seedOrphanCards(d)).toEqual({ seeded: 0, left: 0 });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("非 LeetCode 的孤儿卡（core-generic §8）：kind note、题名取 card.md 首行，和 LeetCode 孤儿同一次批量读", async () => {
    const { seedOrphanCards } = await import("../../src/background/library.js");
    const { dueOutbox } = await import("../../src/store/db.js");
    const texts: Record<string, string> = {
      "cards/n-20261203-1200-x/card.md": "# React hooks 的闭包陷阱\n\n正文 #react",
      "cards/empty-note/card.md": "\n\n",
      "cards/lc-0022-generate-parentheses/card.md": card,
    };
    const read = vi.fn(async (_s: string, ps: string[]) => Object.fromEntries(ps.map((p) => [p, texts[p]!])));
    const d = seedDeps(Object.keys(texts), read);
    expect(await seedOrphanCards(d)).toEqual({ seeded: 3, left: 0 });
    expect(read).toHaveBeenCalledTimes(1);
    const lib = await allLibrary(db);
    const byId = new Map(lib.map((e) => [e.cardId, e]));
    expect(byId.get("n-20261203-1200-x")).toMatchObject({ kind: "note", title: "React hooks 的闭包陷阱", tags: ["react"], attrs: {} });
    expect(byId.get("n-20261203-1200-x")!.lc).toBeUndefined();
    expect(byId.get("empty-note")).toMatchObject({ kind: "note", title: "empty-note" });
    expect(byId.get("lc-0022-generate-parentheses")).toMatchObject({ kind: "leetcode", lc: { problemId: 22 } });
    const out = await dueOutbox(db, 2_000_000_000 as never);
    const op = out[0]!.ops[0]!;
    expect(op.kind).toBe("seedCards");
    const seeded = op.kind === "seedCards" ? op.cards : [];
    const note = seeded.find((c) => c.cardId === "n-20261203-1200-x")!;
    expect(note.problemId).toBeUndefined();
    expect(note.meta).toMatchObject({ kind: "note", title: "React hooks 的闭包陷阱" });
  });

  it("补出来的笔记 meta 带上 card.md 的 blob sha：同一次同步里 recordNoteEdits 不再出 noteEdited、outbox 只有一条", async () => {
    const { seedOrphanCards } = await import("../../src/background/library.js");
    const { recordNoteEdits } = await import("../../src/background/noteEdits.js");
    const { detectNoteEdits } = await import("../../src/practice/noteEdits.js");
    const { defaultPolicyParams } = await import("../../src/practice/policy.js");
    const policy = { schemaVersion: 1, policyVersion: "p", createdAt: 1, ...defaultPolicyParams("UTC") };
    await setKv(db, "policy", policy);
    await setKv(db, "journey", { reviewPlatforms: ["leetcode", "note"] });
    const tree = [{ path: "cards/n-20261203-1200-x/card.md", sha: "card-blob-1" }];
    const d = { ...seedDeps([]), tree: async () => tree, readMetas: vi.fn(async () => ({ [tree[0]!.path]: "# 闭包陷阱" })) };
    expect(await seedOrphanCards(d)).toEqual({ seeded: 1, left: 0 });
    const lib = await allLibrary(db);
    expect(lib[0]).toMatchObject({ cardId: "n-20261203-1200-x", cardSha: "card-blob-1" });
    // 推上去的 meta 也带着：推完重读远端那份，cardSha 一样不变
    const [queued] = await db.getAll("outbox");
    expect(queued!.ops[0]).toMatchObject({ kind: "seedCards", cards: [{ meta: { cardSha: "card-blob-1" } }] });
    const pure = detectNoteEdits({
      tree, library: lib, reviewPlatforms: ["leetcode", "note"], lastSyncedAt: null, now: 1_800_000_000 as never,
      policy, advancedOn: () => null, writerId: "w", newEventId: () => "evt-1",
    });
    expect(pure).toEqual([]);
    expect(await recordNoteEdits({ db, tree, now: () => 1_800_000_000 as never, writerId: "w", newId: (p) => `${p}-2` })).toEqual({ edits: 0, completions: 0 });
    expect(await db.count("outbox")).toBe(1);
  });

  it("笔记题名：跳过开头的 front matter 和只有 #标签 的行；都没有就用 cardId", async () => {
    const { seedNoteMetaFromCard } = await import("../../src/background/library.js");
    const fm = "---\ntitle: x\ntags: [a]\n---\n\n#react #hooks\n\n# 闭包陷阱\n正文";
    expect(seedNoteMetaFromCard("n-1", fm, 1 as never, "s").title).toBe("闭包陷阱");
    expect(seedNoteMetaFromCard("n-2", "---\na: 1\n---\n#react  #hooks\n", 1 as never, "s").title).toBe("n-2");
    // 带 # 的标题（"# 标题"）不是标签行；正文里夹着标签的行照常当题名
    expect(seedNoteMetaFromCard("n-3", "用 #react 写的\n", 1 as never, "s").title).toBe("用 #react 写的");
  });

  it("本机有 leetcode.com 清单 → 题名用英文名、难度一起带上（零请求）", async () => {
    const { seedOrphanCards } = await import("../../src/background/library.js");
    await setKv(db, "lc:catalog", { fetchedAt: 1, items: [{ id: 22, slug: "generate-parentheses", title: "Generate Parentheses", difficulty: "Medium", paidOnly: false }] });
    const read = vi.fn(async (_s: string, ps: string[]) => Object.fromEntries(ps.map((p) => [p, card])));
    await seedOrphanCards(seedDeps(["cards/lc-0022-generate-parentheses/card.md"], read));
    const [e] = await allLibrary(db);
    expect([e!.title, e!.attrs["难度"]?.[0]]).toEqual(["Generate Parentheses", "Medium"]);
  });

  it("一次最多 10 份", async () => {
    const { seedOrphanCards } = await import("../../src/background/library.js");
    const paths = Array.from({ length: 13 }, (_, i) => `cards/lc-${String(i + 1).padStart(4, "0")}-p${i}/card.md`);
    expect(await seedOrphanCards(seedDeps(paths))).toEqual({ seeded: 10, left: 3 });
  });
});

describe("syncLibrary 报进度（第一次导入）", () => {
  it("一批报一次：0/N 开头，N/N 结尾", async () => {
    const seen: Array<[number, number]> = [];
    await syncLibrary({ ...deps(), onProgress: async (d, t) => { seen.push([d, t]); } });
    expect(seen[0]).toEqual([0, 2]);
    expect(seen.at(-1)).toEqual([2, 2]);
  });
});
