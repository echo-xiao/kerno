import { describe, expect, it } from "vitest";
import { dailyCapOf, panelState, type StateEnv } from "../../src/background/state.js";
import { openDb, putLibrary, setKv, type LibraryEntry } from "../../src/store/db.js";
import { ANY_SCOPE } from "../../src/practice/candidates.js";
import { cardIdFor } from "../../src/domain/paths.js";
import { putDraft, saveNewDraft } from "../../src/background/draft.js";
import { showCard } from "../../src/background/cards.js";
import { clearRepoListing, refreshRepoListing, setRepoSuggestion, setRepoWatching } from "../../src/background/repos.js";

// 这个文件存在本身就是 Task 7 的产物：2B-2 时 state() 还在 index.ts 里，
// 而 index.ts 模块级就调 chrome.runtime.onInstalled，import 它直接崩。
/** LeetCode 题页上的当前卡（background/currentCard.ts 给的形状） */
const lcCur = (problemId: number, slug: string, title: string) => ({
  cardId: cardIdFor(problemId, slug),
  platform: "leetcode",
  title,
  url: `https://leetcode.com/problems/${slug}/`,
  isNew: false,
  lc: { problemId, slug },
});

const env: StateEnv = {
  now: () => 1_764_500_000,
  fallbackTimezone: "America/Los_Angeles",
  currentCard: async () => null,
  // 不在题目页时它根本不会被调到；给一个「还没写题解」的空壳就够了
  loadRecap: async (cardId: string) => ({
    cardId,
    recap: null,
    recapSha: null,
    readAt: 1_764_500_000,
  }),
};

const fresh = () => openDb(`kerno-state-${Math.random()}`);

const entry = (problemId: number): LibraryEntry => ({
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

describe("面板状态", () => {
  it("没授权时是 needsAuth，不崩", async () => {
    const s = await panelState(await fresh(), env);
    expect(s.connection.kind).toBe("needsAuth");
  });

  it("外观默认是白天，不是跟随系统（2026-12-02 用户定）；选过的照旧", async () => {
    expect((await panelState(await fresh(), env)).appearance).toBe("light");
    const db = await fresh();
    await setKv(db, "appearance", "system");
    expect((await panelState(db, env)).appearance).toBe("system");
  });

  it("connected 的 owner/repo 来自 kv，不是写死的那个", async () => {
    const db = await fresh();
    await setKv(db, "tokens", { accessToken: "a", expiresAt: 9e9, refreshToken: "r", refreshExpiresAt: 9e9 });
    await setKv(db, "policy", { policyVersion: "p1", intervals: [1, 3], timezone: "UTC" });
    await setKv(db, "repo", { owner: "someone", repo: "notes", branch: "main" });
    const s = await panelState(db, env);
    expect(s.connection).toEqual({ kind: "connected", owner: "someone", repo: "notes" });
  });

  it("题库为空时队列是 libraryEmpty —— 和「今天没事做」分开说", async () => {
    const s = await panelState(await fresh(), env);
    expect(s.queue.kind).toBe("libraryEmpty");
  });

  it("有题库但没有今天的计划时是 notPlanned，不拿旧计划冒充（§7）", async () => {
    const db = await fresh();
    await putLibrary(db, [entry(1)]);
    const s = await panelState(db, env);
    expect(s.queue.kind).toBe("notPlanned");
  });

  it("policy 没有时区时用 env 的兜底时区，不读本机环境", async () => {
    const s = await panelState(await fresh(), env);
    expect(s.policy.timezone).toBe("America/Los_Angeles");
  });

  it("当前题由 env 给 —— state.ts 里不碰 chrome.tabs", async () => {
    const s = await panelState(await fresh(), {
      ...env,
      currentCard: async () => lcCur(42, "x", "X"),
    });
    // 面板拿到的是 spec §3.1 的形状：LeetCode 的 lc 块不往面板带
    expect(s.currentCard).toEqual({ cardId: "lc-0042-x", platform: "leetcode", title: "X", url: "https://leetcode.com/problems/x/", isNew: false });
    expect(s.tab).toBe("problem");
  });

  it("网页、还没卡：不退回上次那道题 —— 笔记页是「这页还没有笔记」（newCard），currentCard 照给（spec §3.2）", async () => {
    const db = await fresh();
    await setKv(db, "lastProblem", { problemId: 33, slug: "p33", title: "33. 旧形状" });
    const web = { cardId: null, platform: "web", title: "知乎", url: "https://zhihu.com/question/1", isNew: true };
    const s = await panelState(db, { ...env, currentCard: async () => web });
    expect(s.currentCard).toEqual(web);
    expect(s.tab).toBe("problem");
    expect(s.recap).toBeNull();
    expect(s.newCard).toEqual({ url: web.url, title: "知乎", draft: null });
    // 写了一半的（按网址存）跟着回来：标题、正文、图（data URL）
    await saveNewDraft(db, { url: web.url, title: "改过的题名", text: "![](assets/ab.png)", images: [{ path: "assets/ab.png", base64: "QUJD" }] }, 1);
    const again = await panelState(db, { ...env, currentCard: async () => web });
    expect(again.newCard?.draft).toEqual({ title: "改过的题名", text: "![](assets/ab.png)", images: { "assets/ab.png": "data:image/png;base64,QUJD" } });
  });

  it("chrome:// 之类（没有当前卡）：照旧显示上次那道 LeetCode 题，没有 newCard", async () => {
    const db = await fresh();
    await setKv(db, "lastProblem", { problemId: 33, slug: "p33", title: "33. 旧形状" });
    const s = await panelState(db, { ...env, currentCard: async () => null });
    // 旧形状的 lastProblem 照读：cardId 现算
    expect(s.recap?.cardId).toBe("lc-0033-p33");
    expect(s.recap?.title).toBe("33. 旧形状");
    expect(s.recap?.url).toBe("https://leetcode.com/problems/p33/");
    expect(s.recap?.platform).toBe("leetcode");
    expect(s.newCard).toBeNull();
  });

  it("网页、已有卡：笔记页显示那张网页卡（来源、链接带下来），自动切到笔记", async () => {
    const db = await fresh();
    const card: LibraryEntry = {
      ...entry(1), cardId: "n-20261203-1000-dp", kind: "web", title: "如何理解 DP", attrs: { 难度: ["Easy"] },
      source: { url: "https://www.zhihu.com/question/39948290", platform: "web" },
    };
    delete card.lc;
    await putLibrary(db, [card]);
    const web = { cardId: card.cardId, platform: "web", title: "如何理解 DP", url: "https://www.zhihu.com/question/39948290", isNew: false };
    const s = await panelState(db, { ...env, currentCard: async () => web });
    expect(s.tab).toBe("problem");
    expect(s.recap).toMatchObject({ cardId: card.cardId, title: "如何理解 DP", platform: "web", sourceUrl: "https://www.zhihu.com/question/39948290" });
    expect(s.recap?.attrs?.["来源"]).toEqual(["zhihu.com"]);
    // 网页卡自己的难度：difficulty 只给 LeetCode 卡，属性面板从 attrs 里拿（spec §3.3）
    expect(s.recap?.difficulty).toBeNull();
    expect(s.recap?.attrs?.["难度"]).toEqual(["Easy"]);
    expect(s.newCard).toBeNull();
  });

  it("建卡撞号：隔离中的那张先给（带题名），放弃后留下的那份其次", async () => {
    const db = await fresh();
    const card: LibraryEntry = { ...entry(1), cardId: "n-20261203-1000-x", kind: "note", title: "我的笔记", attrs: {} };
    delete card.lc;
    await putLibrary(db, [card]);
    await setKv(db, "idTakenDrafts", { "n-old": { title: "旧的", kind: "note", url: null, text: "t", images: [], at: 1 } });
    await setKv(db, "idTakenCards", [card.cardId]);
    expect((await panelState(db, env)).idTaken).toEqual({ cardId: card.cardId, title: "我的笔记", quarantined: true });
    await setKv(db, "idTakenCards", []);
    expect((await panelState(db, env)).idTaken).toEqual({ cardId: "n-old", title: "旧的", quarantined: false });
  });

  it("showCard 钉住的卡：下一次状态在「笔记」页显示它（压过当前 LeetCode 题页）；换了页面就不再显示", async () => {
    const db = await fresh();
    const note: LibraryEntry = { ...entry(1), cardId: "n-20261210-1234-堆", kind: "note", title: "堆", lc: undefined, attrs: {} };
    delete note.lc;
    await putLibrary(db, [note]);
    const here = lcCur(42, "x", "X");
    expect(await showCard(db, note.cardId, { url: here.url, cardId: here.cardId })).toEqual({ ok: true });
    const s = await panelState(db, { ...env, currentCard: async () => here });
    expect(s.tab).toBe("problem");
    expect(s.recap).toMatchObject({ cardId: note.cardId, title: "堆", url: "" });
    // 当前标签页那一栏照旧是 LeetCode 题（钉住只改「显示哪张」）
    expect(s.currentCard?.cardId).toBe("lc-0042-x");
    const moved = await panelState(db, { ...env, currentCard: async () => lcCur(7, "y", "Y") });
    expect(moved.recap?.cardId).toBe("lc-0007-y");
  });

  it("网页、也没看过题 → 和原来一样：今天，没有题解卡", async () => {
    const web = { cardId: null, platform: "web", title: "知乎", url: "https://zhihu.com/question/1", isNew: true };
    const s = await panelState(await fresh(), { ...env, currentCard: async () => web });
    expect(s.tab).toBe("today");
    expect(s.recap).toBeNull();
  });

  it("每日上限缺省 20（产品初值，§5.1）", async () => {
    const db = await fresh();
    expect(await dailyCapOf(db)).toBe(20);
    await setKv(db, "dailyCap", 7);
    expect(await dailyCapOf(db)).toBe(7);
  });
});

describe("状态里带范围（数据流 §4.3：面板不自己算）", () => {
  it("空库时匹配 0 题，且各维都带「为什么没得选」", async () => {
    const s = await panelState(await fresh(), env);
    expect(s.scope.matched).toBe(0);
    expect(s.scope.options.lists.reason).toContain("lists/");
    expect(s.scope.attrOptions["公司"]!.reason).toContain("公司数据");
  });

  it("范围存在 kv 里，读出来就是它", async () => {
    const db = await fresh();
    await putLibrary(db, [entry(1), { ...entry(2), attrs: { 难度: ["Easy"], 题型: ["二叉树"] } }]);
    await setKv(db, "scope", {
      companies: [],
      techniques: ["二叉树"],
      lists: [],
      time: { kind: "all" },
    });
    const s = await panelState(db, env);
    // 旧版范围（不带前缀）读的时候换算成分层标签（spec §13）
    expect(s.scope.tags).toEqual(["题型/二叉树"]);
    expect(s.scope.matched).toBe(1);
  });

  it("练习内容与每天新题缺省是「只复习 / 0」（§5.1）", async () => {
    const s = await panelState(await fresh(), env);
    expect(s.practiceMode).toBe("review");
    expect(s.newGoal).toBe(0);
  });
});

describe("本题那一屏的当前档（真机上「点了没反应」就出在这里）", () => {
  const withSchedule = (over: Partial<LibraryEntry["schedule"]>): LibraryEntry => ({
    kind: "leetcode",
    lc: { problemId: 33, slug: "p33" },
    cardId: "lc-0033-p33",
    path: "cards/lc-0033-p33/meta.json",
    blobSha: "a",
    title: "33. 搜索旋转排序数组",
    attrs: { 难度: ["Medium"] },
    tags: [],
    createdAt: null,
    updatedAt: null,
    lastCompletedAt: 100,
    schedule: {
      method: "interval",
      state: "scheduled",
      stage: 1,
      dueAt: null,
      lastCompletedAt: null,
      timezone: "America/Los_Angeles",
      policyVersion: "pol-x",
      projectionVersion: 1,
      ...over,
    },
  });

  const envOn33: StateEnv = {
    ...env,
    currentCard: async () => lcCur(33, "p33", "33. 搜索旋转排序数组"),
    loadRecap: async (cardId: string) => ({
      cardId,
      recap: "# 33\n\n正文",
      recapSha: "sha-1",
      readAt: 1_764_500_000,
    }),
  };

  it("题解卡带上题库里的难度（分享卡页脚用，零新请求）", async () => {
    const db = await fresh();
    await putLibrary(db, [withSchedule({})]);
    const s = await panelState(db, envOn33);
    expect(s.recap!.difficulty).toBe("Medium");
    // 题解卡按 cardId，不带题号 / slug；分享卡的链接和文件名由后台给（和原来逐字一样）
    expect(s.recap).not.toHaveProperty("problemId");
    expect(s.recap).not.toHaveProperty("slug");
    expect(s.recap!.url).toBe("https://leetcode.com/problems/p33/");
    expect(s.recap!.shareName).toBe("33-p33");
  });

  it("到期日正好落在梯子上 → 按下的就是那一档（刚改过期的题）", async () => {
    const db = await fresh();
    // env.now 在 America/Los_Angeles 是 2025-11-30；+14 天 = 12-14
    await putLibrary(db, [withSchedule({ dueAt: "2025-12-14" })]);
    const s = await panelState(db, envOn33);
    expect(s.recap!.nextupCurrent).toBe(14);
    expect(s.recap!.nextupDays).toEqual([7, 14, 30]);
  });

  it("到期日不在梯子上 → 回落到阶段那一档（没改过期的题）", async () => {
    const db = await fresh();
    // 还剩 4 天，梯子上没有 4 —— 这时按阶段（stage 1 → 3 天）显示才对
    await putLibrary(db, [withSchedule({ dueAt: "2025-12-04" })]);
    const s = await panelState(db, envOn33);
    expect(s.recap!.nextupCurrent).toBe(3);
  });

  it("还没排过的题（dueAt 为 null）→ 按阶段显示，不编一个日期出来", async () => {
    const db = await fresh();
    await putLibrary(db, [withSchedule({ state: "waitingForFirstReview", stage: null, dueAt: null })]);
    const s = await panelState(db, envOn33);
    expect(s.recap!.dueAt).toBeNull();
    expect(s.recap!.nextupCurrent).toBe(1); // stage null → 0 → 梯子第一档
  });

  it("恰好一颗按下 —— 没有预选项就成了 Anki 打分条", async () => {
    const db = await fresh();
    await putLibrary(db, [withSchedule({ dueAt: "2025-12-14" })]);
    const s = await panelState(db, envOn33);
    expect(s.recap!.nextupDays.filter((d) => d === s.recap!.nextupCurrent)).toHaveLength(1);
  });
});

describe("editing 决定编辑器开没开", () => {
  const on = (problemId: number): StateEnv => ({
    ...env,
    currentCard: async () => lcCur(problemId, `p${problemId}`, "t"),
  });
  const half = { cardId: "lc-0033-p33", text: "一半", baseText: "", baseSha: null, pendingImages: [], updatedAt: 1 };

  it("有草稿但 editing 是 null → **不开编辑器**（你上次写了一半关掉了）", async () => {
    const db = await fresh();
    await putDraft(db, half);
    const s = await panelState(db, on(33));
    expect(s.recapEditor).toBeNull();
  });

  it("editing 非空且就是显示着的那道题 → 开", async () => {
    const db = await fresh();
    await putDraft(db, half);
    await setKv(db, "editing", { cardId: "lc-0033-p33" });
    const s = await panelState(db, on(33));
    expect(s.recapEditor?.cardId).toBe("lc-0033-p33");
    expect(s.recapEditor?.dir).toBe("cards/lc-0033-p33");
  });

  it("**editing 是 A 而面板显示的是 B → 不开**（不许把 A 的编辑器画到 B 上）", async () => {
    const db = await fresh();
    await putDraft(db, half);
    await setKv(db, "editing", { cardId: "lc-0033-p33" });
    const s = await panelState(db, on(34));
    expect(s.recapEditor).toBeNull();
  });

  it("editing 非空而草稿不存在 → 以草稿为准，当作没在编辑", async () => {
    const db = await fresh();
    await setKv(db, "editing", { cardId: "lc-0033-p33" });
    const s = await panelState(db, on(33));
    expect(s.recapEditor).toBeNull();
  });
});

describe("连接状态六态 —— 判定顺序（spec §三）", () => {
  const NOW = env.now();
  const TOKENS = { accessToken: "ghu_secret", expiresAt: 9e9, refreshToken: "ghr_secret", refreshExpiresAt: 9e9 };
  const REPO = { owner: "o", repo: "r", branch: "main" };
  const PENDING = {
    deviceCode: "dc-secret",
    userCode: "WDJB-MJHT",
    verificationUri: "https://github.com/login/device",
    interval: 5,
    expiresAt: NOW + 600,
    error: null,
  };
  const conn = async (db: Awaited<ReturnType<typeof fresh>>) => (await panelState(db, env)).connection;

  it("没 token、没 authLost → needsAuth never", async () => {
    expect(await conn(await fresh())).toEqual({ kind: "needsAuth", reason: "never" });
  });

  it("没 token、authLost = revoked / expired → needsAuth 带那个原因", async () => {
    for (const reason of ["revoked", "expired"]) {
      const db = await fresh();
      await setKv(db, "authLost", reason);
      expect(await conn(db)).toEqual({ kind: "needsAuth", reason });
    }
  });

  it("pendingAuth 压过有 token（重新授权时 token 还在，但人正在输码）", async () => {
    const db = await fresh();
    await setKv(db, "tokens", TOKENS);
    await setKv(db, "repo", REPO);
    await setKv(db, "policy", { policyVersion: "p", intervals: [1], timezone: "UTC" });
    await setKv(db, "pendingAuth", PENDING);
    expect(await conn(db)).toEqual({
      kind: "authorizing",
      userCode: "WDJB-MJHT",
      verificationUri: "https://github.com/login/device",
      expiresAt: NOW + 600,
      interval: 5,
      error: null,
    });
  });

  it("authorizing 的状态里**没有 deviceCode**，也没有 token", async () => {
    const db = await fresh();
    await setKv(db, "tokens", TOKENS);
    await setKv(db, "pendingAuth", PENDING);
    const json = JSON.stringify(await panelState(db, env));
    expect(json).not.toContain("dc-secret");
    expect(json).not.toContain("ghu_secret");
    expect(json).not.toContain("ghr_secret");
  });

  it("码过期了、还没 token → authorizing + error expired（「这串码过期了」+ 换一串码）", async () => {
    const db = await fresh();
    await setKv(db, "pendingAuth", { ...PENDING, expiresAt: NOW - 1 });
    expect(await conn(db)).toMatchObject({ kind: "authorizing", error: "expired" });
  });

  it("码被拒了 → authorizing + error denied", async () => {
    const db = await fresh();
    await setKv(db, "pendingAuth", { ...PENDING, error: "denied" });
    expect(await conn(db)).toMatchObject({ kind: "authorizing", error: "denied" });
  });

  it("死掉的码 + token 还在 → 不挡着已连接（那串码是放弃了的重新授权）", async () => {
    const db = await fresh();
    await setKv(db, "tokens", TOKENS);
    await setKv(db, "repo", REPO);
    await setKv(db, "policy", { policyVersion: "p", intervals: [1], timezone: "UTC" });
    await setKv(db, "pendingAuth", { ...PENDING, expiresAt: NOW - 1 });
    expect((await conn(db)).kind).toBe("connected");
  });

  it("有 token 没 repo → needsRepo，repos 来自内存缓存（还没列 → null）", async () => {
    const db = await fresh();
    await setKv(db, "tokens", TOKENS);
    expect(await conn(db)).toEqual({ kind: "needsRepo", repos: null, listError: null });
    await refreshRepoListing(db, async () => [{ ...REPO, private: false }]);
    expect(await conn(db)).toEqual({
      kind: "needsRepo",
      repos: [{ ...REPO, private: false }],
      listError: null,
    });
    clearRepoListing(db);
  });

  it("正在等新仓库 → needsRepo 带 watching: true（不等时不带这个字段）", async () => {
    const db = await fresh();
    await setKv(db, "tokens", TOKENS);
    setRepoWatching(db, true);
    expect(await conn(db)).toMatchObject({ kind: "needsRepo", watching: true });
    setRepoWatching(db, false);
    expect(await conn(db)).toEqual({ kind: "needsRepo", repos: null, listError: null });
  });

  it("等的时候认出来但不够格自动选的那一个 → needsRepo 带 suggested", async () => {
    const db = await fresh();
    await setKv(db, "tokens", TOKENS);
    setRepoSuggestion(db, { owner: "me", repo: "notes", branch: "main" });
    expect(await conn(db)).toMatchObject({ kind: "needsRepo", suggested: { owner: "me", repo: "notes" } });
    setRepoSuggestion(db, null);
    expect(await conn(db)).toEqual({ kind: "needsRepo", repos: null, listError: null });
  });

  it("lastPreflight 失败 → failed，带仓库名", async () => {
    const db = await fresh();
    await setKv(db, "tokens", TOKENS);
    await setKv(db, "repo", REPO);
    await setKv(db, "lastPreflight", { ok: false, problem: "emptyRepo", detail: "empty" });
    expect(await conn(db)).toEqual({
      kind: "failed",
      owner: "o",
      repo: "r",
      problem: "emptyRepo",
      detail: "empty",
    });
  });

  it("有 repo 没 policy、没失败记录 → needsConnect（正在检查）", async () => {
    const db = await fresh();
    await setKv(db, "tokens", TOKENS);
    await setKv(db, "repo", REPO);
    expect(await conn(db)).toEqual({ kind: "needsConnect", owner: "o", repo: "r" });
  });

  it("授权失效但仓库和规则都在 → needsAuth（不是 needsRepo：仓库不变）", async () => {
    const db = await fresh();
    await setKv(db, "authLost", "revoked");
    await setKv(db, "repo", REPO);
    await setKv(db, "policy", { policyVersion: "p", intervals: [1], timezone: "UTC" });
    expect(await conn(db)).toEqual({ kind: "needsAuth", reason: "revoked" });
  });

  it("connectedBefore：有 policy（连上过一次才会写）→ true；新装 → false", async () => {
    expect((await panelState(await fresh(), env)).connectedBefore).toBe(false);
    const db = await fresh();
    await setKv(db, "authLost", "expired");
    await setKv(db, "repo", REPO);
    await setKv(db, "policy", { policyVersion: "p", intervals: [1], timezone: "UTC" });
    expect((await panelState(db, env)).connectedBefore).toBe(true);
  });
});

describe("每日清单（spec 2026-12-02 share-daily）：全在本地算", () => {
  const record = (submissionId: string, problemId: number, submittedAt: number, status = "Accepted") => ({
    submissionId,
    problemId,
    slug: `p${problemId}`,
    lang: "python3",
    status,
    accepted: status === "Accepted",
    submittedAt,
    capturedAt: submittedAt,
  });

  it("今天完成（spec 2026-12-03 onboarding-import §2）：AC 的题 ∪ 任意来源的完成事件，一张卡一行；没通过的不列；账号取 coverage.account", async () => {
    const db = await fresh();
    const web: LibraryEntry = {
      ...entry(1), kind: "web", lc: undefined, cardId: "n-20251130-0900-post", path: "cards/n-20251130-0900-post/meta.json",
      title: "一篇文章", attrs: {}, source: { url: "https://www.zhihu.com/q/1", platform: "web" },
    };
    delete (web as { lc?: unknown }).lc;
    await putLibrary(db, [entry(7), web]);
    await setKv(db, "lc:coverage", { incomplete: false, account: "echo-lc" });
    // 直接写 submissions：commitCapture 要求一条 outbox 条目，和这里要测的无关
    for (const r of [record("1", 7, 1_764_499_000, "Wrong Answer"), record("2", 7, 1_764_499_500), record("3", 8, 1_764_499_900), record("4", 9, 1_764_499_950, "Wrong Answer")]) {
      await db.put("submissions", r);
    }
    await db.put("events", {
      eventId: "e-web", type: "ReviewCompleted", occurredAt: 1_764_499_700, recordedAt: 1_764_499_700, cardId: web.cardId,
      source: "free", attemptId: null, originPlanId: null, creditedPlanItems: [], policyVersion: "p",
      timezone: "America/Los_Angeles", activityDay: "2025-11-30", writerId: "w",
    });
    const s = await panelState(db, env);
    expect(s.daily.date).toBe("2025-11-30");
    expect(s.daily.account).toBe("echo-lc");
    expect(s.daily.rows.map((r) => [r.cardId, r.problemId, r.title, r.difficulty, r.platform])).toEqual([
      ["lc-0008-p8", 8, "p8", null, "leetcode"],
      [web.cardId, null, "一篇文章", null, "web"],
      ["lc-0007-p7", 7, "题 7", "Easy", "leetcode"],
    ]);
    expect(s.daily.rows[1]!.url).toBe("https://www.zhihu.com/q/1");
    expect(s.daily.done).toBe(3);
    expect(s.daily.byDifficulty).toEqual({ easy: 1, medium: 0, hard: 0 });
  });

  it("从没采集过：没有账号，清单是空的", async () => {
    const s = await panelState(await fresh(), env);
    expect(s.daily).toMatchObject({ account: null, rows: [], done: 0 });
  });
});

describe("轮次（轮次 spec 界面）", () => {
  it("method 从策略读；有 active 轮 → 进度；范围改过 → scopeChanged；roundSize 按现在的范围", async () => {
    const db = await fresh();
    await setKv(db, "policy", { policyVersion: "p", intervals: [1, 3], timezone: "UTC", method: "round" });
    await putLibrary(db, [entry(1), entry(2)]);
    await setKv(db, "round", {
      schemaVersion: 1, roundId: "round-1-2026-12-02", number: 1, startedOn: "2026-12-02", timezone: "UTC",
      createdAt: 1, policyVersion: "p", scope: { ...ANY_SCOPE, tags: ["题型/dp"] },
      order: ["lc-0001-p1", "lc-0002-p2", "lc-0003-p3"], status: "active", endedOn: null, done: ["lc-0001-p1"],
    });
    const s = await panelState(db, env);
    expect(s.policy.method).toBe("round");
    expect(s.round).toEqual({ number: 1, done: 1, total: 3, missing: 1, scopeChanged: true });
    expect(s.policy.roundSize).toBe(2);
  });

  it("阶梯方式 → round 是 null，method interval", async () => {
    const s = await panelState(await fresh(), env);
    expect(s.round).toBeNull();
    expect(s.policy.method).toBe("interval");
  });

  it("轮次方式但这一轮已做完（等明天）→ round 是 null", async () => {
    const db = await fresh();
    await setKv(db, "policy", { policyVersion: "p", intervals: [1, 3], timezone: "UTC", method: "round" });
    await setKv(db, "round", {
      schemaVersion: 1, roundId: "round-1-2026-12-02", number: 1, startedOn: "2026-12-02", timezone: "UTC",
      createdAt: 1, policyVersion: "p", scope: ANY_SCOPE, order: ["lc-0001-p1"], status: "finished", endedOn: "2026-12-02", done: ["lc-0001-p1"],
    });
    expect((await panelState(db, env)).round).toBeNull();
  });
});

describe("todayAc（spec 2026-12-03 §5：想改成从今天的完成事件算 —— 先把现在的输出钉住）", () => {
  // 今天 = 2025-11-30（env 的时区）。提交、事件都直接写进 store，和 commitCapture 无关
  const rec = (submissionId: string, problemId: number, submittedAt: number, status = "Accepted") => ({
    submissionId, problemId, slug: `p${problemId}`, lang: "python3", status, accepted: status === "Accepted", submittedAt, capturedAt: submittedAt,
  });
  const evt = (eventId: string, problemId: number, submissionId: string, at: number) => ({
    eventId, type: "ReviewCompleted" as const, occurredAt: at, recordedAt: at, cardId: cardIdFor(problemId, `p${problemId}`),
    problemId, slug: `p${problemId}`, submissionId, source: "free" as const, attemptId: null, originPlanId: null, creditedPlanItems: [],
    policyVersion: "p", timezone: "America/Los_Angeles", activityDay: "2025-11-30", writerId: "w",
  });

  it("今天 AC 两道、其中一道交了两次；非 AC 的题不算", async () => {
    const db = await fresh();
    for (const r of [
      rec("1", 7, 1_764_499_000, "Wrong Answer"),
      rec("2", 7, 1_764_499_100),
      rec("3", 7, 1_764_499_200), // 同一道题再交一次：同日已推进，没有新事件
      rec("4", 8, 1_764_499_300),
      rec("5", 9, 1_764_499_400, "Wrong Answer"), // 只有非 AC：不算
    ]) await db.put("submissions", r);
    await db.put("events", evt("e1", 7, "2", 1_764_499_100));
    await db.put("events", evt("e2", 8, "4", 1_764_499_300));
    await setKv(db, "schedules", { [cardIdFor(7, "p7")]: { stage: 1, dueAt: "2025-12-01" }, [cardIdFor(8, "p8")]: { stage: 0, dueAt: "2025-12-01" } });
    expect((await panelState(db, env)).todayAc).toEqual([
      { cardId: "lc-0007-p7", problemId: 7, slug: "p7", title: "p7", difficulty: null, completed: true, dueAt: "2025-12-01" },
      { cardId: "lc-0008-p8", problemId: 8, slug: "p8", title: "p8", difficulty: null, completed: true, dueAt: "2025-12-01" },
    ]);
  });

  // 完成事件给不出这一行：AC 了但没到期（notDue）/ 接入前（backfill）的提交不产生事件，
  // 面板照样列出来（「·」、没有下次日期，panel/view.ts 的 rowsFor）。所以 todayAc 暂时还读 submissions，见任务 5 报告
  it("今天 AC 了、但没产生完成事件的题照样列出，completed: false", async () => {
    const db = await fresh();
    await db.put("submissions", rec("6", 10, 1_764_499_500));
    expect((await panelState(db, env)).todayAc).toEqual([
      { cardId: "lc-0010-p10", problemId: 10, slug: "p10", title: "p10", difficulty: null, completed: false, dueAt: null },
    ]);
  });
});

describe("fix round 1（Task 4）", () => {
  const webCard = (): LibraryEntry => {
    const c: LibraryEntry = {
      ...entry(1), cardId: "n-20261203-1000-dp", kind: "web", title: "如何理解 DP", attrs: {},
      source: { url: "https://zhihu.com/question/39948290", platform: "web" },
    };
    delete c.lc;
    return c;
  };

  it("这一页有「写一条」草稿、而卡已经同步进来：草稿并进卡的草稿（已有就接在后面）并打开编辑，newDraft 清掉", async () => {
    const db = await fresh();
    const card = webCard();
    await putLibrary(db, [card]);
    const url = "https://zhihu.com/question/39948290";
    await putDraft(db, { cardId: card.cardId, text: "卡上写了一半", baseText: "", baseSha: null, pendingImages: [], updatedAt: 1 });
    await saveNewDraft(db, { url, title: "T", text: "建卡前写的", images: [{ path: "assets/ab.png", base64: "QUJD" }] }, 1);
    const web = { cardId: card.cardId, platform: "web", title: "如何理解 DP", url, isNew: false };
    const s = await panelState(db, { ...env, currentCard: async () => web });
    expect(s.newCard).toBeNull();
    expect(s.recapEditor?.cardId).toBe(card.cardId);
    expect(s.recapEditor?.text).toBe("卡上写了一半\n\n---\n\n建卡前写的");
    const again = await panelState(db, { ...env, currentCard: async () => web });
    expect(again.recapEditor?.text).toBe("卡上写了一半\n\n---\n\n建卡前写的");
  });

  it("编辑着一张卡时切到没卡的网页：还在编辑同一张（不收起）；没在编辑 → 「写一条」", async () => {
    const db = await fresh();
    await setKv(db, "lastProblem", { problemId: 33, slug: "p33", title: "33" });
    await putDraft(db, { cardId: "lc-0033-p33", text: "写到一半", baseText: "", baseSha: null, pendingImages: [], updatedAt: 1 });
    await setKv(db, "editing", { cardId: "lc-0033-p33" });
    const web = { cardId: null, platform: "web", title: "知乎", url: "https://zhihu.com/question/1", isNew: true };
    const s = await panelState(db, { ...env, currentCard: async () => web });
    expect(s.recapEditor?.cardId).toBe("lc-0033-p33");
    expect(s.newCard).toBeNull();
    await setKv(db, "editing", null);
    const after = await panelState(db, { ...env, currentCard: async () => web });
    expect(after.recapEditor).toBeNull();
    expect(after.newCard?.url).toBe(web.url);
  });
});

describe("没读过的卡（spec §10：本机没缓存、远端有 card.md）", () => {
  const noteCard = (cardSha: string | null): LibraryEntry => {
    const c: LibraryEntry = {
      ...entry(1), cardId: "n-20261203-1000-dp", kind: "web", title: "如何理解 DP", attrs: {}, cardSha,
      source: { url: "https://zhihu.com/question/39948290", platform: "web" },
    };
    delete c.lc;
    return c;
  };
  const web = { cardId: "n-20261203-1000-dp", platform: "web", title: "如何理解 DP", url: "https://zhihu.com/question/39948290", isNew: false };
  const never = async (cardId: string) => ({ cardId, recap: null, recapSha: null, readAt: 0 });

  it("缓存是空的、题库记着远端 card.md（cardSha）：「正在读」，不是「还没写」", async () => {
    const db = await fresh();
    await putLibrary(db, [noteCard("abc")]);
    const s = await panelState(db, { ...env, currentCard: async () => web, loadRecap: never });
    expect(s.recap?.empty).toBe("loading");
    expect(s.recap?.blocks).toBeNull();
  });

  it("题库没记 cardSha（远端没有 card.md）→ 照旧「还没写」；读过（readAt > 0）→ 照旧", async () => {
    const db = await fresh();
    await putLibrary(db, [noteCard(null)]);
    expect((await panelState(db, { ...env, currentCard: async () => web, loadRecap: never })).recap?.empty).toBe("notWritten");
    await putLibrary(db, [noteCard("abc")]);
    expect((await panelState(db, { ...env, currentCard: async () => web })).recap?.empty).toBe("notWritten");
  });
});
