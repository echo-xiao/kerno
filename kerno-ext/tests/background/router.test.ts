import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleMessage, isTrusted, type Msg, type RouterDeps } from "../../src/background/router.js";
import { t } from "../../src/i18n/index.js";
import { ANY_SCOPE, reviewCandidates, type Scope } from "../../src/practice/candidates.js";
import { getKv, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import { getDraft, NEW_DRAFT_IMAGES_MAX, putDraft } from "../../src/background/draft.js";
import { cardIdFor } from "../../src/domain/paths.js";

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-router-${n++}`);
});

const deps = (over: Partial<RouterDeps> = {}): RouterDeps => ({
  db,
  state: vi.fn(async () => ({ state: "ok" })),
  applyAndRebuild: vi.fn(async () => {}),
  tick: vi.fn(async () => {}),
  refreshShownRecap: vi.fn(async () => {}),
  connect: vi.fn(async () => ({ ok: true })),
  startAuth: vi.fn(async () => {}),
  pollAuth: vi.fn(async () => ({ kind: "pending" as const })),
  cancelAuth: vi.fn(async () => {}),
  listRepos: vi.fn(async () => {}),
  openUrl: vi.fn(async () => {}),
  previewPolicy: vi.fn(async () => ({ changes: [] })),
  currentCardId: vi.fn(async () => null),
  openEditor: vi.fn(async () => {}),
  saveDraft: vi.fn(async () => {}),
  saveRecap: vi.fn(async () => {}),
  discardDraft: vi.fn(async () => {}),
  importRecaps: vi.fn(async () => ({ kind: "importResult" as const, imported: 0, notes: 0, queued: 0, skipped: 0 })),
  dismissImportOffer: vi.fn(async () => {}),
  setNextDue: vi.fn(async () => {}),
  setSkip: vi.fn(async () => {}),
  attrChange: vi.fn(async () => ({ ok: true as const, scopeChanged: false })),
  commitAttrDraft: vi.fn(async () => {}),
  applyPolicy: vi.fn(async () => ({ ok: true })),
  restartRound: vi.fn(async () => {}),
  searchProblems: vi.fn(async () => ({ kind: "searchResults", q: "", results: [], source: "local", note: null })),
  addToToday: vi.fn(async () => ({ ok: true as const })),
  reorderToday: vi.fn(async () => {}),
  removeFromToday: vi.fn(async () => {}),
  pollRemote: vi.fn(async () => ({ changed: false })),
  watchNewRepo: vi.fn(),
  createCard: vi.fn(async () => ({ ok: true as const, cardId: "n-1", created: true })),
  setTitle: vi.fn(async () => ({ ok: true as const })),
  setSource: vi.fn(async () => ({ ok: true as const })),
  showCard: vi.fn(async () => ({ ok: true as const })),
  resolveIdTaken: vi.fn(async () => ({ ok: true as const })),
  saveNewDraft: vi.fn(async () => true),
  ...over,
});

const entry = (problemId: number, techniques: string[] | null): LibraryEntry => ({
  kind: "leetcode",
  lc: { problemId, slug: `p${problemId}` },
  cardId: cardIdFor(problemId, `p${problemId}`),
  path: `problems/${problemId}-p/meta.json`,
  blobSha: "a",
  title: `题 ${problemId}`,
  attrs: { 难度: ["Easy"], ...(techniques ? { 题型: techniques } : {}) },
  tags: [],
  createdAt: null,
  updatedAt: null,
  lastCompletedAt: 100,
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

describe("改设置的那几条：写 kv，然后必须重建当天计划（§7.1）", () => {
  // 2B-2 欠的就是这一条：改了上限如果不重建，表现是「改了设置要等明天才生效」。
  const settingMsgs: Msg[] = [
    { v: 1, type: "setDailyCap", value: 7 },
    { v: 1, type: "setPracticeMode", value: "learn" },
    { v: 1, type: "setNewGoal", value: 3 },
    { v: 1, type: "setMainList", value: "lists/neetcode-250.md" },
  ];

  for (const msg of settingMsgs) {
    it(`${msg.type} 要重建，并回最新状态`, async () => {
      const d = deps();
      const r = await handleMessage(msg, d);
      expect(d.applyAndRebuild).toHaveBeenCalledOnce();
      expect(r).toEqual({ state: "ok" });
    });
  }

  it("setDailyCap 存的是新上限", async () => {
    await handleMessage({ v: 1, type: "setDailyCap", value: 7 }, deps());
    expect(await getKv<number>(db, "dailyCap")).toBe(7);
  });

  it("setMainList 的空串存成 null —— 空串会被拿去当 listId 找题单", async () => {
    await handleMessage({ v: 1, type: "setMainList", value: "" }, deps());
    expect(await getKv<string | null>(db, "mainListId")).toBeNull();
  });
});

describe("范围：改一维不碰别的维（§7 同组 OR、不同组 AND）", () => {
  it("setScope 整组替换，其余维度原样", async () => {
    await setKv(db, "scope", { ...ANY_SCOPE, lists: ["lists/a.md"] });
    await handleMessage(
      { v: 1, type: "setScope", target: { kind: "tags" }, values: ["二叉树", "二分搜索"] },
      deps(),
    );
    const s = (await getKv<Scope>(db, "scope"))!;
    expect(s.tags).toEqual(["二叉树", "二分搜索"]);
    expect(s.lists).toEqual(["lists/a.md"]); // 没被顺手清掉
    expect(s.v).toBe(5);
  });

  it("setScope 按属性名：只换这一个属性，别的属性原样；空 = 去掉这个键", async () => {
    await setKv(db, "scope", { ...ANY_SCOPE, attrs: { 公司: ["Google"] } });
    await handleMessage({ v: 1, type: "setScope", target: { kind: "attr", attr: "难度" }, values: ["Hard"] }, deps());
    expect((await getKv<Scope>(db, "scope"))!.attrs).toEqual({ 公司: ["Google"], 难度: ["Hard"] });
    await handleMessage({ v: 1, type: "setScope", target: { kind: "attr", attr: "公司" }, values: [] }, deps());
    expect((await getKv<Scope>(db, "scope"))!.attrs).toEqual({ 难度: ["Hard"] });
  });

  it("setScope 校验：属性名空 / 超过 50 字 / 不认识的 target / values 不是字符串数组 → 拒绝，不写", async () => {
    await setKv(db, "scope", ANY_SCOPE);
    const bad = [
      { target: { kind: "attr", attr: "" }, values: ["x"] },
      { target: { kind: "attr", attr: "   " }, values: ["x"] },
      { target: { kind: "attr", attr: "长".repeat(51) }, values: ["x"] },
      { target: { kind: "attr", attr: "@platform" }, values: ["x"] },
      { target: { kind: "attr", attr: "课程/书" }, values: ["x"] },
      { target: { kind: "companies" }, values: ["x"] },
      { dimension: "techniques", values: ["x"] },
      { target: { kind: "tags" }, values: [1] },
      { target: { kind: "tags" }, values: "x" },
    ];
    for (const b of bad) {
      const d = deps();
      const r = await handleMessage({ v: 1, type: "setScope", ...b } as unknown as Msg, d);
      expect(r).toMatchObject({ ok: false });
      expect(d.applyAndRebuild).not.toHaveBeenCalled();
    }
    expect(await getKv<Scope>(db, "scope")).toEqual(ANY_SCOPE);
    await handleMessage({ v: 1, type: "setScope", target: { kind: "attr", attr: "长".repeat(50) }, values: ["x"] }, deps());
    expect(Object.keys((await getKv<Scope>(db, "scope"))!.attrs)).toEqual(["长".repeat(50)]);
  });

  it("setScopeTime 的 all 是「不限」，数字是天数", async () => {
    await handleMessage({ v: 1, type: "setScopeTime", value: "7" }, deps());
    expect((await getKv<Scope>(db, "scope"))!.time).toEqual({ kind: "recentDays", days: 7 });
    await handleMessage({ v: 1, type: "setScopeTime", value: "all" }, deps());
    expect((await getKv<Scope>(db, "scope"))!.time).toEqual({ kind: "all" });
  });

  it("clearScope 之后候选集 = 全库（验收 #18）", async () => {
    const library = [entry(1, ["二叉树"]), entry(2, ["贪心"]), entry(3, null)];
    await putLibrary(db, library);
    await setKv(db, "scope", { ...ANY_SCOPE, tags: ["题型/二叉树"] });

    const ctx = { today: "2026-12-01" as const, listMembers: null, timezone: "UTC" };
    const narrowed = reviewCandidates(library, ctx.today, (await getKv<Scope>(db, "scope"))!, ctx);
    expect(narrowed.map((e) => e.lc?.problemId)).toEqual([1]); // 先确认它真的被筛窄了

    await handleMessage({ v: 1, type: "clearScope" }, deps());

    const scope = (await getKv<Scope>(db, "scope"))!;
    expect(scope).toEqual(ANY_SCOPE);
    expect(reviewCandidates(library, ctx.today, scope, ctx).map((e) => e.lc?.problemId)).toEqual([1, 2, 3]);
  });

  it("清空也要重建 —— 不然队列还停在被筛窄的那一版", async () => {
    await setKv(db, "scope", { ...ANY_SCOPE, tags: ["题型/二叉树"] });
    const d = deps();
    await handleMessage({ v: 1, type: "clearScope" }, d);
    expect(d.applyAndRebuild).toHaveBeenCalledOnce();
  });

  it("和存着的一样（顺序不同、重复、空属性）：不写、不重建 —— 重建就是一版计划、一个 commit（Task 6 fix round 1）", async () => {
    const stored: Scope = { ...ANY_SCOPE, tags: ["二叉树", "贪心"], attrs: { 难度: ["Hard", "Easy"] }, lists: ["lists/a.md"] };
    await setKv(db, "scope", stored);
    const same: Msg[] = [
      { v: 1, type: "setScope", target: { kind: "tags" }, values: ["贪心", "二叉树"] },
      { v: 1, type: "setScope", target: { kind: "tags" }, values: ["贪心", "二叉树", "贪心"] },
      { v: 1, type: "setScope", target: { kind: "attr", attr: "难度" }, values: ["Easy", "Hard"] },
      { v: 1, type: "setScope", target: { kind: "attr", attr: "公司" }, values: [] },
      { v: 1, type: "setScope", target: { kind: "lists" }, values: ["lists/a.md"] },
      { v: 1, type: "setScopeTime", value: "all" },
    ];
    for (const msg of same) {
      const d = deps();
      expect(await handleMessage(msg, d)).toEqual({ state: "ok" });
      expect(d.applyAndRebuild).not.toHaveBeenCalled();
    }
    expect(await getKv<Scope>(db, "scope")).toEqual(stored);
    // 真变了照常
    const d = deps();
    await handleMessage({ v: 1, type: "setScope", target: { kind: "tags" }, values: ["贪心"] }, d);
    expect(d.applyAndRebuild).toHaveBeenCalledOnce();
    // 已经是「不限」再清空：也不重建
    await setKv(db, "scope", ANY_SCOPE);
    const d2 = deps();
    await handleMessage({ v: 1, type: "clearScope" }, d2);
    expect(d2.applyAndRebuild).not.toHaveBeenCalled();
  });

  it("setReviewPlatforms 同一组（顺序 / 重复不同、等于缺省）：不写、不重建", async () => {
    const d = deps();
    await handleMessage({ v: 1, type: "setReviewPlatforms", values: ["leetcode"] }, d);
    expect(d.applyAndRebuild).not.toHaveBeenCalled();
    expect(await getKv(db, "reviewPlatforms")).toBeNull();
    await handleMessage({ v: 1, type: "setReviewPlatforms", values: ["note", "leetcode"] }, d);
    expect(d.applyAndRebuild).toHaveBeenCalledOnce();
    await handleMessage({ v: 1, type: "setReviewPlatforms", values: ["leetcode", "note", "note"] }, d);
    expect(d.applyAndRebuild).toHaveBeenCalledOnce();
  });

  it("并发的 setScope 排成一队：后到的读到先到的写，不会两条交错、后写盖掉先写", async () => {
    await setKv(db, "scope", ANY_SCOPE);
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    const d = deps({
      applyAndRebuild: vi.fn(async () => {
        calls += 1;
        order.push(`rebuild${calls}:start`);
        // 第一条卡在重建里：第二条要等它，不能先读到旧的 scope
        if (calls === 1) await gate;
        order.push(`rebuild${calls}:end`);
      }),
    });
    const a = handleMessage({ v: 1, type: "setScope", target: { kind: "tags" }, values: ["二叉树"] }, d);
    const b = handleMessage({ v: 1, type: "setScope", target: { kind: "attr", attr: "难度" }, values: ["Hard"] }, d);
    const c = handleMessage({ v: 1, type: "setScope", target: { kind: "tags" }, values: ["二叉树"] }, d);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    expect(order).toEqual(["rebuild1:start"]);
    release();
    await Promise.all([a, b, c]);
    expect(order).toEqual(["rebuild1:start", "rebuild1:end", "rebuild2:start", "rebuild2:end"]);
    // 两维都在（没有一条读到旧值盖掉另一条）；第三条和存着的一样，没重建
    expect(await getKv<Scope>(db, "scope")).toMatchObject({ tags: ["二叉树"], attrs: { 难度: ["Hard"] } });
  });
});

describe("属性卡 ↻：clearScope attrs（spec 2026-12-03-kerno-generic-ui §5）", () => {
  it("只清属性卡那几维：公司 / 题型 / 用户属性 / 难度 / 清单 / 来源；正文标签和时间不动", async () => {
    await putLibrary(db, [{ ...entry(1, ["二叉树"]), attrs: { 公司: ["Meta"], 课程: ["书"] } } as LibraryEntry]);
    await setKv(db, "scope", {
      ...ANY_SCOPE,
      tags: ["公司/Meta", "题型/二叉树", "课程/书", "面试", "面试/字节"],
      attrs: { 难度: ["Hard"] },
      lists: ["lists/a.md"],
      time: { kind: "recentDays", days: 7 },
    });
    await setKv(db, "reviewPlatforms", ["leetcode", "note"]);
    const d = deps();
    await handleMessage({ v: 1, type: "clearScope", attrs: true }, d);
    expect(await getKv<Scope>(db, "scope")).toEqual({ ...ANY_SCOPE, tags: ["面试", "面试/字节"], time: { kind: "recentDays", days: 7 } });
    expect(await getKv(db, "reviewPlatforms")).toEqual(["leetcode"]);
    expect(d.applyAndRebuild).toHaveBeenCalledOnce();
  });

  it("本来就全是「不限」：什么都不写、不重建", async () => {
    await setKv(db, "scope", { ...ANY_SCOPE, tags: ["面试"] });
    const d = deps();
    await handleMessage({ v: 1, type: "clearScope", attrs: true }, d);
    expect(d.applyAndRebuild).not.toHaveBeenCalled();
    expect(await getKv(db, "reviewPlatforms")).toBeNull();
  });
});

describe("来源改名：attrChange platformName 的形状", () => {
  it("平台键不合法 / 名字过长 / 带换行：整条丢掉", async () => {
    const d = deps();
    await handleMessage({ v: 1, type: "attrChange", change: { op: "platformName", platform: "note", name: "读书" } }, d);
    expect(d.attrChange).toHaveBeenCalledWith({ op: "platformName", platform: "note", name: "读书" });
    for (const bad of [
      { op: "platformName", platform: "No te", name: "x" },
      { op: "platformName", platform: "note", name: "长".repeat(41) },
      { op: "platformName", platform: "note", name: "a\nb" },
      { op: "platformName", platform: "note" },
    ]) {
      expect(await handleMessage({ v: 1, type: "attrChange", change: bad } as never, d)).toMatchObject({ ok: false });
    }
    expect(d.attrChange).toHaveBeenCalledTimes(1);
  });
});

describe("轮次方式下改范围：照常保存，下轮生效（用户 2026-12-02 定）", () => {
  const scopeMsgs: Msg[] = [
    { v: 1, type: "setScope", target: { kind: "tags" }, values: ["二叉树"] },
    { v: 1, type: "setScopeTime", value: "7" },
    { v: 1, type: "clearScope" },
  ];

  for (const msg of scopeMsgs) {
    it(`${msg.type} 在轮次方式下放行：存范围 + 重建（重建用的是冻结的那一轮）`, async () => {
      await setKv(db, "policy", { method: "round" });
      // 先筛窄一点：和存着的一样的范围不重建（Task 6 fix round 1），这里测的是「变了」
      await setKv(db, "scope", { ...ANY_SCOPE, lists: ["lists/a.md"] });
      const d = deps();
      await handleMessage(msg, d);
      expect(d.applyAndRebuild).toHaveBeenCalledOnce();
    });
  }

  it("restartRound 调后台并回状态", async () => {
    const d = deps();
    const r = await handleMessage({ v: 1, type: "restartRound" }, d);
    expect(d.restartRound).toHaveBeenCalledOnce();
    expect(r).toEqual({ state: "ok" });
  });
});

describe("tick 等不等", () => {
  it("getState 另开一条**只刷题解**的快路 —— 不排在采集和题库刷新后面", async () => {
    // tick 里也刷题解，但它排在采集（LeetCode GraphQL）、题库刷新（一次 tree
    // 约 975ms）、公司回填后面才轮到 —— 「在 GitHub 上改完切回来」要等好几秒。
    // 慢在排队不在网络：单独读一个文件就是 getHead + 一次 tree。
    const d = deps();
    await handleMessage({ v: 1, type: "getState", refresh: true }, d);
    expect(d.refreshShownRecap).toHaveBeenCalledOnce();
  });

  it("getState 会去刷一次 —— 「在 GitHub 上改完切回 Chrome」就是靠这一下", async () => {
    // tick 里包含「按 tree SHA 增量重读当前这道题的 card.md + 推一声」。
    // 所以开侧栏、切标签页都会刷，不用等那 5 分钟的心跳。
    // GitHub 没有 webhook 打得到本机，**能做的就是「每次你看它的时候顺手刷一下」**，
    // 不是推送 —— 这条写进验收，免得把「几秒后才变」当成 bug。
    const d = deps();
    await handleMessage({ v: 1, type: "getState", refresh: true }, d);
    expect(d.tick).toHaveBeenCalledWith("panel");
  });

  it("**不带 refresh 的 getState 不刷** —— 否则 tick 尾巴上那一声通知会再拉一次 getState，自激成环", async () => {
    // 2026-12-02 真机：侧栏开着点队列里的题，LeetCode 回 429。
    // 环是：paint → getState → tick（采集打 LeetCode）→ notifyPanel → paint → …
    // 每一圈一整轮采集，只要侧栏开着就不停。收到「变了」之后的那次拉取只是取状态。
    const d = deps();
    await handleMessage({ v: 1, type: "getState" }, d);
    expect(d.tick).not.toHaveBeenCalled();
    expect(d.refreshShownRecap).not.toHaveBeenCalled();
  });

  it("getState 不等采集 —— 第一帧不能被网络挡住", async () => {
    let done = false;
    const d = deps({ tick: vi.fn(async () => { await new Promise((r) => setTimeout(r, 20)); done = true; }) });
    await handleMessage({ v: 1, type: "getState", refresh: true }, d);
    expect(d.tick).toHaveBeenCalledWith("panel");
    expect(done).toBe(false); // 没等
  });

  it("retry 要等 —— 点了重试之后给的必须是重试之后的状态", async () => {
    let done = false;
    const d = deps({ tick: vi.fn(async () => { await new Promise((r) => setTimeout(r, 5)); done = true; }) });
    await handleMessage({ v: 1, type: "retry" }, d);
    expect(done).toBe(true);
  });
});

describe("isTrusted", () => {
  const ID = "ext-1";
  it("面板的消息要来自本扩展", () => {
    expect(isTrusted({ v: 1, type: "getState" }, { id: ID }, ID)).toBe(true);
    expect(isTrusted({ v: 1, type: "getState" }, { id: "someone-else" }, ID)).toBe(false);
  });

  it("content script 的消息只认 leetcode.com", () => {
    const msg = { v: 1, type: "lcSubmissionObserved", reason: "submit" };
    expect(isTrusted(msg, { url: "https://leetcode.com/problems/two-sum/" }, ID)).toBe(true);
    expect(isTrusted(msg, { url: "https://evil.example/" }, ID)).toBe(false);
    expect(isTrusted(msg, {}, ID)).toBe(false);
  });

  it("版本号对不上、或者根本不是对象，一律不认", () => {
    expect(isTrusted({ type: "getState" }, { id: ID }, ID)).toBe(false);
    expect(isTrusted({ v: 2, type: "getState" }, { id: ID }, ID)).toBe(false);
    expect(isTrusted(null, { id: ID }, ID)).toBe(false);
    expect(isTrusted("getState", { id: ID }, ID)).toBe(false);
  });
});

describe("单题改期", () => {
  it("改期要落到后台，并回最新状态", async () => {
    const d = deps();
    const r = await handleMessage({ v: 1, type: "setNextDue", cardId: "lc-0033-p33", days: 14 }, d);
    expect(d.setNextDue).toHaveBeenCalledWith("lc-0033-p33", 14);
    expect(r).toEqual({ state: "ok" });
  });

  it("cardId 不像文件夹名（空、带路径分隔、点开头）→ 拒绝，不落后台", async () => {
    const d = deps();
    for (const cardId of ["", "../x", "a/b", ".git"]) {
      expect(await handleMessage({ v: 1, type: "setNextDue", cardId, days: 14 }, d)).toMatchObject({ ok: false });
    }
    expect(d.setNextDue).not.toHaveBeenCalled();
  });

  it("轮次方式下也能改（2026-12-02 用户定）：改的是轮次里照常推进的阶梯日期", async () => {
    await setKv(db, "policy", { method: "round" });
    const d = deps();
    const r = await handleMessage({ v: 1, type: "setNextDue", cardId: "lc-0033-p33", days: 14 }, d);
    expect(d.setNextDue).toHaveBeenCalledWith("lc-0033-p33", 14);
    expect(r).toEqual({ state: "ok" });
  });
});

describe("手动选 tab 要记下「在哪道题上选的」", () => {
  it("在题目页上选设置：连当前卡的 cardId 一起存", async () => {
    const d = deps({ currentCardId: vi.fn(async () => "lc-0001-two-sum") });
    await handleMessage({ v: 1, type: "setTab", tab: "settings" }, d);
    expect(await getKv(db, "manualTab")).toEqual({ tab: "settings", cardId: "lc-0001-two-sum" });
  });

  it("不在题目页时选的，cardId 是 null —— 那是另一个上下文", async () => {
    await handleMessage({ v: 1, type: "setTab", tab: "today" }, deps());
    expect(await getKv(db, "manualTab")).toEqual({ tab: "today", cardId: null });
  });
});

describe("外观", () => {
  it("setAppearance 落到 kv，并且不碰队列 —— 它不是业务状态", async () => {
    const d = deps();
    const res = await handleMessage({ v: 1, type: "setAppearance", value: "dark" }, d);
    expect(await getKv(db, "appearance")).toBe("dark");
    // 不走 applyAndRebuild：那条路要读 414 条题库重排队列，而换个底色
    // 跟今天做哪几道题毫无关系
    expect(d.applyAndRebuild).not.toHaveBeenCalled();
    expect(res).toEqual({ state: "ok" });
  });
});

describe("语言", () => {
  it("setLanguage 落到 kv，并且不碰队列 —— 本机偏好", async () => {
    const d = deps();
    const res = await handleMessage({ v: 1, type: "setLanguage", value: "en" }, d);
    expect(await getKv(db, "language")).toBe("en");
    expect(d.applyAndRebuild).not.toHaveBeenCalled();
    expect(res).toEqual({ state: "ok" });
  });
  it("值不对 → { ok: false }，kv 不动", async () => {
    const d = deps();
    const res = await handleMessage({ v: 1, type: "setLanguage", value: "fr" } as unknown as Msg, d);
    expect(res).toEqual({ ok: false, reason: "语言不对" });
    expect(await getKv(db, "language")).toBeNull();
  });
});

describe("saveDraft 不回全量状态", () => {
  it("回的是 { ok: true }，而且根本没调 state()", async () => {
    const d = deps();
    const res = await handleMessage({ v: 1, type: "saveDraft", cardId: "lc-0033-p33", text: "x", images: [] }, d);
    expect(res).toEqual({ ok: true });
    expect(d.state).not.toHaveBeenCalled();
    expect(d.saveDraft).toHaveBeenCalledWith("lc-0033-p33", "x", []);
  });
});

describe("editing 的四个出入口", () => {
  it("**setTab 到非 problem → editing 清掉，而 tab 真的切过去了**", async () => {
    await setKv(db, "editing", { cardId: "lc-0033-p33" });
    await handleMessage({ v: 1, type: "setTab", tab: "settings" }, deps());
    expect(await getKv(db, "editing")).toBeNull();
    expect(await getKv(db, "manualTab")).toEqual({ tab: "settings", cardId: null });
  });

  it("setTab 到 problem 不清 —— 那正是编辑器所在的那一屏", async () => {
    await setKv(db, "editing", { cardId: "lc-0033-p33" });
    await handleMessage({ v: 1, type: "setTab", tab: "problem" }, deps());
    expect(await getKv(db, "editing")).toEqual({ cardId: "lc-0033-p33" });
  });

  it("setTab 切走**不动草稿** —— 回来点编辑还是那一份", async () => {
    await putDraft(db, {
      cardId: "lc-0033-p33", text: "写了一半", baseText: "", baseSha: null,
      pendingImages: [], updatedAt: 1,
    });
    await handleMessage({ v: 1, type: "setTab", tab: "settings" }, deps());
    expect((await getDraft(db, "lc-0033-p33"))?.text).toBe("写了一半");
  });

  it("openEditor 带 cardId 过去 —— 面板明明知道自己在哪张卡上", async () => {
    const d = deps();
    await handleMessage({ v: 1, type: "openEditor", cardId: "lc-0033-p33" }, d);
    expect(d.openEditor).toHaveBeenCalledWith("lc-0033-p33");
  });

  it("cardId 不合法（含 / 、以 . 开头）→ 拒，不碰草稿也不碰 editing", async () => {
    const d = deps();
    for (const msg of [
      { v: 1, type: "openEditor", cardId: "../x" },
      { v: 1, type: "saveDraft", cardId: "a/b", text: "x", images: [] },
      { v: 1, type: "saveRecap", cardId: ".hidden" },
      { v: 1, type: "discardDraft", cardId: 33 },
    ]) {
      expect(await handleMessage(msg as never, d)).toMatchObject({ ok: false });
    }
    expect(d.openEditor).not.toHaveBeenCalled();
    expect(d.saveDraft).not.toHaveBeenCalled();
    expect(d.saveRecap).not.toHaveBeenCalled();
    expect(d.discardDraft).not.toHaveBeenCalled();
  });

  it("saveRecap 带上防抖里没落盘的全文：交给 deps；不是字串就当没带", async () => {
    const d = deps();
    await handleMessage({ v: 1, type: "saveRecap", cardId: "lc-0033-p33", text: "最后几个字" }, d);
    expect(d.saveRecap).toHaveBeenLastCalledWith("lc-0033-p33", "最后几个字");
    await handleMessage({ v: 1, type: "saveRecap", cardId: "lc-0033-p33", text: 3 } as never, d);
    expect(d.saveRecap).toHaveBeenLastCalledWith("lc-0033-p33", undefined);
  });

  it("discardDraft 也清 editing", async () => {
    await setKv(db, "editing", { cardId: "lc-0033-p33" });
    await handleMessage({ v: 1, type: "discardDraft", cardId: "lc-0033-p33" }, deps());
    expect(await getKv(db, "editing")).toBeNull();
  });
});

describe("pollRemote", () => {
  it("回的是 { changed }，**不回状态**（否则踩 saveDraft 那个坑）", async () => {
    const d = deps({ pollRemote: vi.fn(async () => ({ changed: false })) });
    expect(await handleMessage({ v: 1, type: "pollRemote" }, d)).toEqual({ changed: false });
    expect(d.state).not.toHaveBeenCalled();
  });
});

describe("撤销入口去掉了（2026-12-02 用户定）", () => {
  it("undoCompletion 不再是一条消息 —— 路由不处理，什么都不做", async () => {
    const d = deps();
    const r = await handleMessage({ v: 1, type: "undoCompletion", problemId: 33, eventId: "e1" } as never, d);
    expect(r).toBeUndefined();
    expect(d.state).not.toHaveBeenCalled();
  });
});

describe("从今天的队列点开一道题：记下是从哪天的计划点进来的（§7.2 的 origin）", () => {
  const plan = {
    schemaVersion: 1,
    planId: "plan-2026-11-16",
    revision: 1,
    versionRef: "plans/versions/plan-2026-11-16/1.json",
    date: "2026-11-16",
    timezone: "UTC",
    items: [
      { itemId: "plan-2026-11-16:review:lc-0033-p33", cardId: "lc-0033-p33", kind: "review", status: "pending", creditedBy: null },
      { itemId: "plan-2026-11-16:review:lc-0040-p40", cardId: "lc-0040-p40", kind: "review", status: "done", creditedBy: "e" },
    ],
  };

  it("记下 { planId, date, cardId }，不回全量状态（点一下就开新标签页，面板不用重画）", async () => {
    await setKv(db, "dailyPlan", plan);
    const d = deps();
    const r = await handleMessage({ v: 1, type: "openedFromQueue", cardId: "lc-0033-p33", date: "2026-11-16" }, d);
    expect(await getKv(db, "openedFrom")).toEqual({ planId: "plan-2026-11-16", date: "2026-11-16", cardId: "lc-0033-p33" });
    expect(r).toEqual({ ok: true });
    expect(d.state).not.toHaveBeenCalled();
  });

  it("面板显示的那份计划和本地的对不上（日期变了）→ 不记，明说", async () => {
    await setKv(db, "dailyPlan", plan);
    const r = await handleMessage({ v: 1, type: "openedFromQueue", cardId: "lc-0033-p33", date: "2026-11-17" }, deps());
    expect(r).toMatchObject({ ok: false });
    expect(await getKv(db, "openedFrom")).toBeNull();
  });

  it("那一项已经完成了（或者不在计划里）→ 不记 —— 没有可抵扣的项", async () => {
    await setKv(db, "dailyPlan", plan);
    expect(
      await handleMessage({ v: 1, type: "openedFromQueue", cardId: "lc-0040-p40", date: "2026-11-16" }, deps()),
    ).toMatchObject({ ok: false });
    expect(await getKv(db, "openedFrom")).toBeNull();
  });
});

describe("授权的四条（spec §一 第 2 条：startAuth 回的码被面板扔掉）", () => {
  it("startAuth 回**状态** —— 码在状态里，不再是一个面板认不出来的 DeviceCode", async () => {
    const d = deps();
    expect(await handleMessage({ v: 1, type: "startAuth" }, d)).toEqual({ state: "ok" });
    expect(d.startAuth).toHaveBeenCalled();
  });

  it("pollAuth 不带 deviceCode（后台自己从 kv 取），回 { kind }，不回全量状态", async () => {
    const d = deps();
    expect(await handleMessage({ v: 1, type: "pollAuth" }, d)).toEqual({ kind: "pending" });
    expect(d.state).not.toHaveBeenCalled();
  });

  it("cancelAuth 回状态", async () => {
    const d = deps();
    expect(await handleMessage({ v: 1, type: "cancelAuth" }, d)).toEqual({ state: "ok" });
    expect(d.cancelAuth).toHaveBeenCalled();
  });

  it("reauth = 切到设置 + 开始授权，**一条消息做两件事**（不让面板发两条去赌顺序）", async () => {
    await setKv(db, "editing", { cardId: "lc-0003-x" });
    const d = deps({ currentCardId: vi.fn(async () => "lc-0001-two-sum") });
    expect(await handleMessage({ v: 1, type: "reauth" }, d)).toEqual({ state: "ok" });
    expect(await getKv(db, "manualTab")).toEqual({ tab: "settings", cardId: "lc-0001-two-sum" });
    expect(await getKv(db, "editing")).toBeNull();
    expect(d.startAuth).toHaveBeenCalled();
  });

  it("reauth 的授权请求失败 → tab 照样切过去了（人至少看得见设置页上那张卡）", async () => {
    const d = deps({
      startAuth: vi.fn(async () => {
        throw new Error("断网");
      }),
    });
    await expect(handleMessage({ v: 1, type: "reauth" }, d)).rejects.toThrow("断网");
    expect((await getKv<{ tab: string }>(db, "manualTab"))?.tab).toBe("settings");
  });
});

describe("选仓库的四条", () => {
  it("listRepos 等列完再回状态（列表在状态里）", async () => {
    const d = deps();
    expect(await handleMessage({ v: 1, type: "listRepos" }, d)).toEqual({ state: "ok" });
    expect(d.listRepos).toHaveBeenCalled();
  });

  it("chooseRepo 写 repo、跑 connect，回状态", async () => {
    const d = deps();
    const msg: Msg = { v: 1, type: "chooseRepo", owner: "o", repo: "r", branch: "main" };
    expect(await handleMessage(msg, d)).toEqual({ state: "ok" });
    expect(await getKv(db, "repo")).toEqual({ owner: "o", repo: "r", branch: "main" });
    expect(d.connect).toHaveBeenCalled();
  });

  it("已连接时 chooseRepo → 明确回 { ok:false, reason }，仓库不动", async () => {
    await setKv(db, "policy", { policyVersion: "p" });
    await setKv(db, "repo", { owner: "a", repo: "b", branch: "main" });
    const d = deps();
    const r = await handleMessage({ v: 1, type: "chooseRepo", owner: "o", repo: "r", branch: "main" }, d);
    expect(r).toMatchObject({ ok: false });
    expect(await getKv(db, "repo")).toEqual({ owner: "a", repo: "b", branch: "main" });
  });

  it("changeRepo 清 repo，回状态", async () => {
    await setKv(db, "repo", { owner: "a", repo: "b", branch: "main" });
    expect(await handleMessage({ v: 1, type: "changeRepo" }, deps())).toEqual({ state: "ok" });
    expect(await getKv(db, "repo")).toBeNull();
  });

  it("connect（重试前置检查）回状态，不回 connect 的结果 —— 结果已经落在 lastPreflight 里", async () => {
    const d = deps();
    expect(await handleMessage({ v: 1, type: "connect" }, d)).toEqual({ state: "ok" });
    expect(d.connect).toHaveBeenCalled();
  });
});

describe("openUrl —— 只开 github.com", () => {
  it("github.com 的 https 链接 → 开，回 { ok: true }（不回状态）", async () => {
    const d = deps();
    const r = await handleMessage({ v: 1, type: "openUrl", url: "https://github.com/login/device" }, d);
    expect(r).toEqual({ ok: true });
    expect(d.openUrl).toHaveBeenCalledWith("https://github.com/login/device");
    expect(d.state).not.toHaveBeenCalled();
  });

  it("别的地址一律不开，明说", async () => {
    for (const url of [
      "http://github.com/login/device",
      "https://github.com.evil.example/x",
      "https://evil.example/?https://github.com/",
      "javascript:alert(1)",
      "chrome://settings",
    ]) {
      const d = deps();
      expect(await handleMessage({ v: 1, type: "openUrl", url }, d)).toMatchObject({ ok: false });
      expect(d.openUrl).not.toHaveBeenCalled();
    }
  });
});

describe("watchNewRepo —— 开 / 停等新仓库", () => {
  it("on:true → 开始等，回状态（状态里 watching 为真，面板据此换屏）", async () => {
    const d = deps();
    const r = await handleMessage({ v: 1, type: "watchNewRepo", on: true }, d);
    expect(d.watchNewRepo).toHaveBeenCalledWith(true);
    expect(r).toEqual({ state: "ok" });
  });
  it("on:false → 停", async () => {
    const d = deps();
    await handleMessage({ v: 1, type: "watchNewRepo", on: false }, d);
    expect(d.watchNewRepo).toHaveBeenCalledWith(false);
  });
  it("on 不是 true 一律当停（宁可少一轮请求）", async () => {
    const d = deps();
    await handleMessage({ v: 1, type: "watchNewRepo", on: "yes" } as unknown as Msg, d);
    expect(d.watchNewRepo).toHaveBeenCalledWith(false);
  });
});

describe("openUrl 的 background —— 后开的那页不抢前台", () => {
  it("background:true 透传给 openUrl", async () => {
    const d = deps();
    await handleMessage({ v: 1, type: "openUrl", url: "https://github.com/apps/x/installations/new", background: true }, d);
    expect(d.openUrl).toHaveBeenCalledWith("https://github.com/apps/x/installations/new", { background: true });
  });
});

describe("「今天」搜索加题 + 拖拽", () => {
  it("searchProblems 回搜索结果，不回状态", async () => {
    const d = deps();
    const r = await handleMessage({ v: 1, type: "searchProblems", q: "1004" }, d);
    expect(d.searchProblems).toHaveBeenCalledWith("1004");
    expect(r).toMatchObject({ kind: "searchResults" });
    expect(d.state).not.toHaveBeenCalled();
  });

  it("addToToday { cardId }：转给后台、回状态；不是 cardId 就拒", async () => {
    const d = deps();
    expect(await handleMessage({ v: 1, type: "addToToday", cardId: "web-20261203-0900-x" }, d)).toEqual({ state: "ok" });
    expect(d.addToToday).toHaveBeenLastCalledWith({ cardId: "web-20261203-0900-x" });
    expect(await handleMessage({ v: 1, type: "addToToday", cardId: "../x" }, d)).toMatchObject({ ok: false });
    expect(await handleMessage({ v: 1, type: "addToToday", cardId: 3 } as never, d)).toMatchObject({ ok: false });
    expect(d.addToToday).toHaveBeenCalledTimes(1);
  });

  it("addToToday 旧形状 { problemId, slug } 照收：成功回状态；被拒回原因；题号不对直接拒", async () => {
    const d = deps();
    expect(await handleMessage({ v: 1, type: "addToToday", problemId: 7 }, d)).toEqual({ state: "ok" });
    // 搜索结果带的 slug 透传给后台（换算 cardId 用）
    await handleMessage({ v: 1, type: "addToToday", problemId: 8, slug: "p8" }, d);
    expect(d.addToToday).toHaveBeenLastCalledWith({ problemId: 8, slug: "p8" });
    const no = deps({ addToToday: vi.fn(async () => ({ ok: false as const, reason: "今天的计划还没排出来" })) });
    expect(await handleMessage({ v: 1, type: "addToToday", problemId: 7 }, no)).toEqual({ ok: false, reason: "今天的计划还没排出来" });
    expect(await handleMessage({ v: 1, type: "addToToday", problemId: -1 }, d)).toMatchObject({ ok: false });
  });

  it("reorderToday：转给后台、回状态；不是 cardId 数组就拒", async () => {
    const d = deps();
    await handleMessage({ v: 1, type: "reorderToday", cardIds: ["lc-0002-p2", "lc-0001-p1"] }, d);
    expect(d.reorderToday).toHaveBeenCalledWith(["lc-0002-p2", "lc-0001-p1"]);
    expect(await handleMessage({ v: 1, type: "reorderToday", cardIds: [2] } as unknown as Msg, d)).toMatchObject({ ok: false });
    expect(await handleMessage({ v: 1, type: "reorderToday", cardIds: ["../x"] }, d)).toMatchObject({ ok: false });
  });
});

describe("setBackfill（回溯 3天 / 30天 / 90天 / 全部）", () => {
  it("off = 目标关掉（只最近 3 天）；30 / 90 / all 照存；别的值拒绝", async () => {
    const d = deps();
    const { backfillState: stateOf } = await import("../../src/platforms/leetcode/history.js");
    const { lcHost } = await import("../../src/background/sourceHost.js");
    const backfillState = (d: KernoDb) => stateOf(lcHost(d));
    await handleMessage({ v: 1, type: "setBackfill", value: "90" }, d);
    expect(d.state).toHaveBeenCalled();
    expect((await backfillState(db)).target).toBe("90");
    await handleMessage({ v: 1, type: "setBackfill", value: "off" }, d);
    expect((await backfillState(db)).target).toBeNull();
    expect(await handleMessage({ v: 1, type: "setBackfill", value: "7" } as unknown as Msg, d)).toMatchObject({ ok: false });
  });
});

describe("setLeetcode（设置页 LeetCode 开关）", () => {
  it("没写过 = 开着；关掉 / 打开照存；不是布尔就拒绝", async () => {
    const d = deps();
    const { lcEnabled: enabledOf } = await import("../../src/platforms/leetcode/switch.js");
    const { lcHost } = await import("../../src/background/sourceHost.js");
    const lcEnabled = (d: KernoDb) => enabledOf(lcHost(d));
    expect(await lcEnabled(db)).toBe(true);
    await handleMessage({ v: 1, type: "setLeetcode", value: false }, d);
    expect(await lcEnabled(db)).toBe(false);
    await handleMessage({ v: 1, type: "setLeetcode", value: true }, d);
    expect(await lcEnabled(db)).toBe(true);
    expect(await handleMessage({ v: 1, type: "setLeetcode", value: "no" } as unknown as Msg, d)).toMatchObject({ ok: false });
  });
});

describe("removeFromToday", () => {
  it("调后台回状态；cardId 不对拒绝", async () => {
    const d = deps();
    await handleMessage({ v: 1, type: "removeFromToday", cardId: "lc-0022-p22" }, d);
    expect(d.removeFromToday).toHaveBeenCalledWith("lc-0022-p22");
    expect(await handleMessage({ v: 1, type: "removeFromToday", cardId: "" }, d)).toMatchObject({ ok: false });
  });
});

describe("importRecaps", () => {
  it("把文件交给后台一次处理，回导入结果", async () => {
    const d = deps();
    const files = [{ fileName: "1.md", text: "x" }];
    const res = await handleMessage({ v: 1, type: "importRecaps", files }, d);
    expect(d.importRecaps).toHaveBeenCalledWith(files);
    expect(res).toEqual({ kind: "importResult", imported: 0, notes: 0, queued: 0, skipped: 0 });
  });

  it("dismissImportOffer：调后台记下「跳过」，回状态", async () => {
    const d = deps();
    await handleMessage({ v: 1, type: "dismissImportOffer" }, d);
    expect(d.dismissImportOffer).toHaveBeenCalled();
  });
});

describe("跳过 / 来源（阶段 5 第 6 步）", () => {
  it("setSkip 落到后台并重排；cardId 不对就拒绝", async () => {
    const d = deps();
    expect(await handleMessage({ v: 1, type: "setSkip", cardId: "n-1", skip: true }, d)).toEqual({ state: "ok" });
    expect(d.setSkip).toHaveBeenCalledWith("n-1", true);
    expect(await handleMessage({ v: 1, type: "setSkip", cardId: "../x", skip: true }, d)).toMatchObject({ ok: false });
  });

  it("setReviewPlatforms 存本机、去重；怪字符串拒绝", async () => {
    const d = deps();
    await handleMessage({ v: 1, type: "setReviewPlatforms", values: ["leetcode", "note", "note"] }, d);
    expect(await getKv(d.db, "reviewPlatforms")).toEqual(["leetcode", "note"]);
    expect(await handleMessage({ v: 1, type: "setReviewPlatforms", values: ["../x"] }, d)).toMatchObject({ ok: false });
  });
});

describe("笔记页建卡 / 改卡（spec 2026-12-03-kerno-generic-ui §3.4）", () => {
  it("createCard：形状对就交给后台、回状态；被拒原样回；形状不对不进后台", async () => {
    const d = deps();
    const msg: Msg = { v: 1, type: "createCard", url: "https://a.com/x", title: "t", text: "x", images: [] };
    // 状态原样放 state 里，旁边带 cardId / created：面板分得清「建了」和「打开了已有那张」（spec §3.4）
    expect(await handleMessage(msg, d)).toEqual({ state: { state: "ok" }, cardId: "n-1", created: true });
    expect(d.createCard).toHaveBeenCalledWith({ url: "https://a.com/x", title: "t", text: "x", images: [] });
    // 没有 url = 笔记卡
    await handleMessage({ v: 1, type: "createCard", title: "t", text: "x", images: [] }, d);
    expect(d.createCard).toHaveBeenLastCalledWith({ title: "t", text: "x", images: [] });
    const refused = deps({ createCard: vi.fn(async () => ({ ok: false as const, reason: "no" })) });
    expect(await handleMessage(msg, refused)).toEqual({ ok: false, reason: "no" });
    const bad = deps();
    expect(await handleMessage({ v: 1, type: "createCard", title: 1 as unknown as string, text: "x", images: [] }, bad)).toMatchObject({ ok: false });
    expect(await handleMessage({ v: 1, type: "createCard", title: "t", text: "x", images: "x" as unknown as [] }, bad)).toMatchObject({ ok: false });
    expect(await handleMessage({ v: 1, type: "createCard", title: "t", text: "x", images: [], fromIdTaken: "../x" }, bad)).toMatchObject({ ok: false });
    expect(bad.createCard).not.toHaveBeenCalled();
    // 「重新建一张」带上放弃掉的那张
    await handleMessage({ v: 1, type: "createCard", title: "t", text: "x", images: [], fromIdTaken: "n-old" }, d);
    expect(d.createCard).toHaveBeenLastCalledWith({ title: "t", text: "x", images: [], fromIdTaken: "n-old" });
  });
  it("resolveIdTaken：只认 discard、cardId 要像样；成了回状态，被拒原样回", async () => {
    const d = deps();
    expect(await handleMessage({ v: 1, type: "resolveIdTaken", cardId: "n-1", action: "discard" }, d)).toEqual({ state: "ok" });
    expect(d.resolveIdTaken).toHaveBeenCalledWith("n-1", "discard");
    expect(await handleMessage({ v: 1, type: "resolveIdTaken", cardId: "n-1", action: "retry" as "discard" }, d)).toMatchObject({ ok: false });
    expect(await handleMessage({ v: 1, type: "resolveIdTaken", cardId: "../x", action: "discard" }, d)).toMatchObject({ ok: false });
    expect(d.resolveIdTaken).toHaveBeenCalledTimes(1);
    const refused = deps({ resolveIdTaken: vi.fn(async () => ({ ok: false as const, reason: "no" })) });
    expect(await handleMessage({ v: 1, type: "resolveIdTaken", cardId: "n-1", action: "discard" }, refused)).toEqual({ ok: false, reason: "no" });
  });
  it("resolveIdTaken：笔记页的 drop / recreate 也认（Task 4）", async () => {
    const d = deps();
    expect(await handleMessage({ v: 1, type: "resolveIdTaken", cardId: "n-1", action: "drop" }, d)).toEqual({ state: "ok" });
    expect(await handleMessage({ v: 1, type: "resolveIdTaken", cardId: "n-1", action: "recreate" }, d)).toEqual({ state: "ok" });
    expect(d.resolveIdTaken).toHaveBeenNthCalledWith(1, "n-1", "drop");
    expect(d.resolveIdTaken).toHaveBeenNthCalledWith(2, "n-1", "recreate");
  });
  it("saveNewDraft：形状对就交给后台、不回状态；图只认 assets/<哈希>.<扩展名>", async () => {
    const d = deps();
    const msg = { v: 1 as const, type: "saveNewDraft" as const, url: "https://a.com/x", title: "T", text: "正文", images: [{ path: "assets/ab12.png", base64: "QQ==" }] };
    expect(await handleMessage(msg, d)).toEqual({ ok: true });
    expect(d.saveNewDraft).toHaveBeenCalledWith({ url: "https://a.com/x", title: "T", text: "正文", images: [{ path: "assets/ab12.png", base64: "QQ==" }] });
    expect(await handleMessage({ ...msg, images: [{ path: "cards/x/assets/ab.png", base64: "QQ==" }] }, d)).toMatchObject({ ok: false });
    expect(await handleMessage({ ...msg, url: "" }, d)).toMatchObject({ ok: false });
    expect(await handleMessage({ ...msg, text: 1 as unknown as string }, d)).toMatchObject({ ok: false });
    expect(d.saveNewDraft).toHaveBeenCalledTimes(1);
  });
  it("saveNewDraft：图的 base64 总量超上限 → 拒绝并说原因，但字照存（不带图）（fix round 1）", async () => {
    const d = deps();
    const big = "A".repeat(NEW_DRAFT_IMAGES_MAX + 1);
    const r = await handleMessage({ v: 1, type: "saveNewDraft", url: "https://a.com/x", title: "T", text: "正文", images: [{ path: "assets/ab12.png", base64: big }] }, d);
    expect(r).toEqual({ ok: false, reason: t("bg.imagesTooBig") });
    expect(d.saveNewDraft).toHaveBeenCalledWith({ url: "https://a.com/x", title: "T", text: "正文", images: [] });
  });
  it("saveNewDraft：后台说累计的图超了（返回 false）→ 同一句拒绝", async () => {
    const d = { ...deps(), saveNewDraft: vi.fn(async () => false) };
    const r = await handleMessage({ v: 1, type: "saveNewDraft", url: "https://a.com/x", title: "T", text: "正文", images: [] }, d);
    expect(r).toEqual({ ok: false, reason: t("bg.imagesTooBig") });
  });
  it("setTitle / setSource / showCard：cardId 不对、来源不是 web/note 就拒绝", async () => {
    const d = deps();
    expect(await handleMessage({ v: 1, type: "setTitle", cardId: "n-1", title: "新" }, d)).toEqual({ state: "ok" });
    expect(d.setTitle).toHaveBeenCalledWith("n-1", "新");
    expect(await handleMessage({ v: 1, type: "setSource", cardId: "n-1", kind: "note" }, d)).toEqual({ state: "ok" });
    expect(d.setSource).toHaveBeenCalledWith("n-1", "note");
    expect(await handleMessage({ v: 1, type: "showCard", cardId: "n-1" }, d)).toEqual({ state: "ok" });
    expect(d.showCard).toHaveBeenCalledWith("n-1");
    expect(await handleMessage({ v: 1, type: "setSource", cardId: "n-1", kind: "leetcode" as "web" }, d)).toMatchObject({ ok: false });
    expect(await handleMessage({ v: 1, type: "setTitle", cardId: "../x", title: "t" }, d)).toMatchObject({ ok: false });
    expect(await handleMessage({ v: 1, type: "showCard", cardId: "../x" }, d)).toMatchObject({ ok: false });
    expect(d.setSource).toHaveBeenCalledTimes(1);
    const refused = deps({ setSource: vi.fn(async () => ({ ok: false as const, reason: "lc" })) });
    expect(await handleMessage({ v: 1, type: "setSource", cardId: "lc-1", kind: "note" }, refused)).toEqual({ ok: false, reason: "lc" });
  });
});

describe("属性显示位（今天 ··· › 属性）", () => {
  it("内置五个 + 用户建的属性；存 kv，不重排；带 / 或 @ 开头的拒绝", async () => {
    const d = deps();
    await handleMessage({ v: 1, type: "setAttrSlot", value: "公司" }, d);
    expect(await getKv(d.db, "attrSlot")).toBe("公司");
    await handleMessage({ v: 1, type: "setAttrSlot", value: "课程", where: "note" }, d);
    expect(await getKv(d.db, "attrSlotNote")).toBe("课程");
    expect(d.applyAndRebuild).not.toHaveBeenCalled();
    expect(await handleMessage({ v: 1, type: "setAttrSlot", value: "a/b" }, d)).toMatchObject({ ok: false });
    expect(await handleMessage({ v: 1, type: "setAttrSlot", value: "@lists" }, d)).toMatchObject({ ok: false });
  });
});

describe("attrChange：形状不对整条丢掉", () => {
  it("合法的交给后台；缺字段 / 类型不对 / 未知 op 拒绝", async () => {
    const d = deps();
    expect(await handleMessage({ v: 1, type: "attrChange", change: { op: "edit", cardId: "n-1", group: "课程", add: ["书"], remove: [] } }, d)).toEqual({ state: "ok" });
    expect(d.attrChange).toHaveBeenCalledWith({ op: "edit", cardId: "n-1", group: "课程", add: ["书"], remove: [] });
    for (const bad of [{ op: "edit", cardId: "n-1", group: "课程", add: "书", remove: [] }, { op: "rename", from: "a" }, { op: "zap" }, null, { op: "layout", scopeRows: [1] }]) {
      expect(await handleMessage({ v: 1, type: "attrChange", change: bad } as never, d)).toMatchObject({ ok: false });
    }
    expect(d.attrChange).toHaveBeenCalledTimes(1);
  });
  it("后台拒绝（重名等）原样回给面板", async () => {
    const d = deps({ attrChange: vi.fn(async () => ({ ok: false as const, reason: "已经有这个属性了" })) });
    expect(await handleMessage({ v: 1, type: "attrChange", change: { op: "new", name: "课程" } }, d)).toEqual({ ok: false, reason: "已经有这个属性了" });
  });
  it("离开编辑页交草稿", async () => {
    const d = deps();
    await handleMessage({ v: 1, type: "commitAttrDraft" }, d);
    expect(d.commitAttrDraft).toHaveBeenCalledTimes(1);
  });
});
