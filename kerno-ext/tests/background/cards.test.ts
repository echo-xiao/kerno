import { beforeEach, describe, expect, it } from "vitest";
import { IMPORT_BATCH, adoptNewDraft, backfillPushedMetaShas, adoptPendingAppend, createCard, importNoteCards, gitBlobSha, heldCard, pinnedCard, setSource, setTitle, showCard, type CardDeps } from "../../src/background/cards.js";
import { recordNoteEdits, NOTE_SYNC_KEY } from "../../src/background/noteEdits.js";
import { entryFrom } from "../../src/background/library.js";
import { cachedRecap } from "../../src/background/content.js";
import { noteCardId } from "../../src/domain/paths.js";
import { planCommit, requiredPaths } from "../../src/sync/commitPlan.js";
import { allLibrary, getKv, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import type { OutboxOp, RepoFile } from "../../src/domain/types.js";
import { flush, flushOne } from "../../src/sync/outbox.js";
import { GitError, type GitClient } from "../../src/sync/gitClient.js";
import { patchOutbox } from "../../src/store/db.js";
import { getDraft, getNewDraft, keepRefusedText, NEW_DRAFT_IMAGES_MAX, saveNewDraft } from "../../src/background/draft.js";
import { resumeAuthBlocked } from "../../src/background/auth.js";

// 2026-12-10 12:34 UTC
const NOW = Math.floor(Date.UTC(2026, 11, 10, 12, 34) / 1000);
let db: KernoDb;
let n = 0;
let ids = 0;
const deps = (): CardDeps => ({ db, now: () => NOW, writerId: "w", newId: (p) => `${p}-${ids++}`, timezone: "UTC" });

const lcCard: LibraryEntry = {
  cardId: "lc-0022-generate-parentheses", kind: "leetcode", path: "cards/lc-0022-generate-parentheses/meta.json", blobSha: "m",
  title: "Generate Parentheses", source: { url: "https://leetcode.com/problems/generate-parentheses/", platform: "leetcode" },
  attrs: {}, tags: [], createdAt: 1, updatedAt: 1, lastCompletedAt: 1,
  schedule: { method: "interval", state: "scheduled", stage: 1, dueAt: "2026-12-20", lastCompletedAt: 1, timezone: "UTC", policyVersion: "p", projectionVersion: 1 },
  lc: { problemId: 22, slug: "generate-parentheses" },
};

beforeEach(async () => {
  db = await openDb(`kerno-cards-${n++}`);
  ids = 0;
  await setKv(db, "policy", { schemaVersion: 1, policyVersion: "p", createdAt: 1, ...defaultPolicyParams("UTC") });
  await setKv(db, "journey", { reviewPlatforms: ["leetcode", "web", "note"] });
});

const outboxOps = async (): Promise<OutboxOp[][]> => (await db.getAll("outbox")).map((e) => e.ops);

describe("noteCardId", () => {
  it("n-<YYYYMMDD>-<HHmm>-<标题>：按时区取当地时刻，标题里的空格 / 标点换成 -，中文留着", () => {
    expect(noteCardId("Attention Is All You Need!", NOW, "UTC", () => false)).toBe("n-20261210-1234-attention-is-all-you-need");
    expect(noteCardId("堆 / 模板", NOW, "Asia/Shanghai", () => false)).toBe("n-20261210-2034-堆-模板");
  });
  it("标题全是符号 → note；同一分钟同名 → 加 -2", () => {
    expect(noteCardId("///", NOW, "UTC", () => false)).toBe("n-20261210-1234-note");
    const taken = new Set(["n-20261210-1234-x"]);
    expect(noteCardId("x", NOW, "UTC", (id) => taken.has(id))).toBe("n-20261210-1234-x-2");
  });
  it("太长的标题截断（文件夹名不超过限制）", () => {
    expect(noteCardId("a".repeat(300), NOW, "UTC", () => false).length).toBeLessThanOrEqual(80);
  });
});

describe("gitBlobSha", () => {
  it("和 git hash-object 一致（GitHub tree 里那个 sha）", async () => {
    expect(await gitBlobSha("hello\n")).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
    expect(await gitBlobSha("")).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
    // 非 ASCII 按 UTF-8 字节数算长度
    expect(await gitBlobSha("堆\n")).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("createCard", () => {
  it("标题（缺省是网页标题）超过 200 字：截到 200，不拒", async () => {
    const r = await createCard(deps(), { url: "https://example.com/long", title: `${"长".repeat(250)}  `, text: "x", images: [] });
    expect(r).toMatchObject({ ok: true, created: true });
    const entry = (await allLibrary(db)).find((e) => e.cardId === (r.ok ? r.cardId : ""));
    expect(entry?.title).toBe("长".repeat(200));
  });

  it("建成网页卡就清掉这一页「写一条」的草稿（按归一化网址存的那份）；被拒的不清", async () => {
    const url = "https://www.example.com/post/1";
    await saveNewDraft(db, { url, title: "T", text: "写了一半", images: [] }, NOW);
    expect(await createCard(deps(), { url, title: "", text: "x", images: [] })).toMatchObject({ ok: false });
    expect(await getNewDraft(db, url)).not.toBeNull();
    expect(await createCard(deps(), { url: `${url}?utm_source=x`, title: "T", text: "写完了", images: [] })).toMatchObject({ ok: true, created: true });
    expect(await getNewDraft(db, url)).toBeNull();
  });

  it("网页：cardId 按标题和时刻；meta kind web、source 归一化网址；一条 outbox（seedCards + recap + noteEdited）", async () => {
    const r = await createCard(deps(), { url: "https://Arxiv.org/abs/1706.03762/?utm_source=x#top", title: "Attention", text: "# 笔记\n#transformer\n", images: [] });
    expect(r).toEqual({ ok: true, cardId: "n-20261210-1234-attention", created: true });
    const ops = await outboxOps();
    expect(ops).toHaveLength(1);
    expect(ops[0]!.map((o) => o.kind)).toEqual(["seedCards", "recap", "noteEdited"]);
    const seed = ops[0]![0] as Extract<OutboxOp, { kind: "seedCards" }>;
    expect(seed.cards[0]!.meta).toMatchObject({
      cardId: "n-20261210-1234-attention", kind: "web", title: "Attention",
      source: { url: "https://arxiv.org/abs/1706.03762", platform: "web" }, createdAt: NOW, updatedAt: NOW,
    });
    // cardSha 不进种子：noteEdited 写它（种子带了的话 planCommit 会当「别处记过了」整条丢掉）
    expect(seed.cards[0]!.meta.cardSha).toBeUndefined();
    // 本地题库当场有这张卡（不等同步），cardSha 已是这一版
    const [entry] = await allLibrary(db);
    expect(entry).toMatchObject({ cardId: r.ok && r.cardId, kind: "web", title: "Attention", tags: ["transformer"], cardSha: await gitBlobSha("# 笔记\n#transformer\n") });
    // 阅读态马上是这份正文
    expect((await cachedRecap(db, "n-20261210-1234-attention")).recap).toBe("# 笔记\n#transformer\n");
  });

  it("同一归一化网址第二次 → 返回已有那张，不建、不排 outbox", async () => {
    const first = await createCard(deps(), { url: "https://example.com/a", title: "A", text: "x", images: [] });
    const again = await createCard(deps(), { url: "https://EXAMPLE.com/a/#frag", title: "B", text: "y", images: [] });
    expect(again).toEqual({ ok: true, cardId: first.ok && first.cardId, created: false });
    expect(await db.count("outbox")).toBe(1);
    expect(await allLibrary(db)).toHaveLength(1);
  });

  it("没有网址 → kind note、没有 source", async () => {
    const r = await createCard(deps(), { title: "堆模板", text: "heap", images: [] });
    expect(r).toMatchObject({ ok: true, created: true });
    const [entry] = await allLibrary(db);
    expect(entry!.kind).toBe("note");
    expect(entry!.source).toBeUndefined();
  });

  it("LeetCode 题目页不建网页卡（那里写的是题目那张卡）；标题空、坏图路径拒绝", async () => {
    expect(await createCard(deps(), { url: "https://leetcode.com/problems/two-sum/", title: "x", text: "", images: [] })).toMatchObject({ ok: false });
    expect(await createCard(deps(), { title: "  ", text: "", images: [] })).toMatchObject({ ok: false });
    expect(await createCard(deps(), { title: "t", text: "", images: [{ path: "../../x.png", base64: "" }] })).toMatchObject({ ok: false });
    expect(await db.count("outbox")).toBe(0);
  });

  it("图：面板给 assets/ 相对路径，后台放进 cards/<cardId>/", async () => {
    await createCard(deps(), { title: "t", text: "![](assets/ab12.png)", images: [{ path: "assets/ab12.png", base64: "AAAA" }] });
    const recap = (await outboxOps())[0]!.find((o) => o.kind === "recap") as Extract<OutboxOp, { kind: "recap" }>;
    expect(recap.images).toEqual([{ path: "cards/n-20261210-1234-t/assets/ab12.png", base64: "AAAA" }]);
  });

  it("建卡 = 一次完成（来源勾进复习）：事件、schedule、抵扣都走笔记「保存 = 完成」那条路", async () => {
    await createCard(deps(), { title: "t", text: "x", images: [] });
    const edit = (await outboxOps())[0]!.find((o) => o.kind === "noteEdited") as Extract<OutboxOp, { kind: "noteEdited" }>;
    expect(edit.event).toMatchObject({ type: "ReviewCompleted", cardId: "n-20261210-1234-t", activityDay: "2026-12-10" });
    expect(edit.schedule).toMatchObject({ state: "scheduled", stage: 1 });
    expect(await db.count("events")).toBe(1);
    expect((await allLibrary(db))[0]!.schedule).toMatchObject({ state: "scheduled" });
  });

  it("来源没勾进复习：不算完成，只记 cardSha（同 detectNoteEdits）", async () => {
    await setKv(db, "journey", { reviewPlatforms: ["leetcode"] });
    await createCard(deps(), { url: "https://example.com/a", title: "t", text: "x", images: [] });
    const edit = (await outboxOps())[0]!.find((o) => o.kind === "noteEdited") as Extract<OutboxOp, { kind: "noteEdited" }>;
    expect(edit.event).toBeNull();
    expect(edit.cardSha).toBe(await gitBlobSha("x"));
    expect(await db.count("events")).toBe(0);
  });

  it("一个 commit 写出手建笔记最后的那几个文件；推上去之后下一次同步不再算一次完成、不再排 outbox", async () => {
    const text = "# 堆\n#heap\n正文\n";
    const r = await createCard(deps(), { title: "堆", text, images: [] });
    const cardId = r.ok ? r.cardId : "";
    const [entry] = await db.getAll("outbox");
    const paths = requiredPaths(entry!.ops, "UTC");
    const existing = Object.fromEntries(paths.map((p) => [p, null]));
    const { files, message } = planCommit({ ops: entry!.ops, existing, writerId: "w", opId: "op", timezone: "UTC", today: "2026-12-10" });
    const byPath = new Map(files.map((f) => [f.path, f.content]));
    expect(byPath.get(`cards/${cardId}/card.md`)).toBe(text);
    const meta = JSON.parse(byPath.get(`cards/${cardId}/meta.json`)!);
    expect(meta).toMatchObject({ cardId, kind: "note", title: "堆", cardSha: await gitBlobSha(text), tags: ["heap"], groups: {} });
    expect(meta.schedule.state).toBe("scheduled");
    expect(byPath.get("reviews/2026-12.jsonl")).toContain('"type":"ReviewCompleted"');
    expect(message).toContain("完成 1 题");

    // 推上去了：远端那份 meta 进本地题库，树里 card.md 的 sha 就是 gitBlobSha(text)
    await db.delete("outbox", entry!.opId);
    const remote = entryFrom(`cards/${cardId}/meta.json`, "remote-meta-sha", byPath.get(`cards/${cardId}/meta.json`)!)!;
    await putLibrary(db, [remote]);
    await setKv(db, NOTE_SYNC_KEY, NOW);
    const next = await recordNoteEdits({
      db, now: () => NOW + 3600, writerId: "w", newId: (p) => `${p}-x`,
      tree: [{ path: `cards/${cardId}/card.md`, sha: await gitBlobSha(text) }, { path: `cards/${cardId}/meta.json`, sha: "remote-meta-sha" }],
    });
    expect(next).toEqual({ edits: 0, completions: 0 });
    expect(await db.count("outbox")).toBe(0);
    expect(await db.count("events")).toBe(1);
  });
});

describe("setTitle", () => {
  it("只改 meta.title：本地题库当场换；建卡那条还没推 → 改它的种子，不另排；cardId 不变", async () => {
    const r = await createCard(deps(), { title: "old", text: "x", images: [] });
    const cardId = r.ok ? r.cardId : "";
    expect(await setTitle(deps(), cardId, "  新标题 ")).toEqual({ ok: true });
    expect((await allLibrary(db))[0]).toMatchObject({ cardId, title: "新标题" });
    const ops = await outboxOps();
    expect(ops).toHaveLength(1);
    expect(seedOf(ops[0]!)).toMatchObject({ cardId, title: "新标题" });
  });
  it("建卡那条推上去了 → 排一条 cardInfo", async () => {
    const r = await createCard(deps(), { title: "old", text: "x", images: [] });
    const cardId = r.ok ? r.cardId : "";
    const [e] = await db.getAll("outbox");
    await patchOutbox(db, e!.opId, { status: "synced" });
    expect(await setTitle(deps(), cardId, "新标题")).toEqual({ ok: true });
    expect((await outboxOps())[1]).toEqual([{ kind: "cardInfo", cardId, title: "新标题" }]);
  });
  it("LeetCode 卡不能改标题（题名照原文；公司回填也会改回去）", async () => {
    await putLibrary(db, [lcCard]);
    expect(await setTitle(deps(), lcCard.cardId, "两数之和")).toMatchObject({ ok: false });
    expect((await allLibrary(db))[0]!.title).toBe("Generate Parentheses");
    expect(await db.count("outbox")).toBe(0);
  });
  it("空标题 / 不认识的卡拒绝", async () => {
    await putLibrary(db, [lcCard]);
    expect(await setTitle(deps(), lcCard.cardId, " ")).toMatchObject({ ok: false });
    expect(await setTitle(deps(), "n-nope", "x")).toMatchObject({ ok: false });
    expect(await db.count("outbox")).toBe(0);
  });
});

describe("setSource", () => {
  it("网页 → 笔记：kind note、source.url 留着（平台换成 note）；笔记 → 网页 换回来", async () => {
    const r = await createCard(deps(), { url: "https://example.com/a", title: "t", text: "x", images: [] });
    const cardId = r.ok ? r.cardId : "";
    expect(await setSource(deps(), cardId, "note")).toEqual({ ok: true });
    expect((await allLibrary(db))[0]).toMatchObject({ kind: "note", source: { url: "https://example.com/a", platform: "note" } });
    // 建卡那条还没推：改的是它的种子
    expect(seedOf((await outboxOps())[0]!)).toMatchObject({ kind: "note", source: { url: "https://example.com/a", platform: "note" } });
    const [e] = await db.getAll("outbox");
    await patchOutbox(db, e!.opId, { status: "synced" });
    expect(await setSource(deps(), cardId, "web")).toEqual({ ok: true });
    expect((await allLibrary(db))[0]).toMatchObject({ kind: "web", source: { url: "https://example.com/a", platform: "web" } });
    expect((await outboxOps()).slice(1)).toEqual([[{ kind: "cardInfo", cardId, platform: "web" }]]);
  });
  it("LeetCode 卡拒绝；没有网址的笔记不能改成网页；本来就是的不排 outbox", async () => {
    await putLibrary(db, [lcCard]);
    expect(await setSource(deps(), lcCard.cardId, "note")).toMatchObject({ ok: false });
    const r = await createCard(deps(), { title: "t", text: "x", images: [] });
    const cardId = r.ok ? r.cardId : "";
    expect(await setSource(deps(), cardId, "web")).toMatchObject({ ok: false });
    expect(await setSource(deps(), cardId, "note")).toEqual({ ok: true });
    expect(await db.count("outbox")).toBe(1);
  });
  it("网页 ↔ 笔记来回点：还没领走的那条 cardInfo 就地合并，不一下一条；正在推的不碰，另排（Task 9）", async () => {
    const r = await createCard(deps(), { url: "https://example.com/a", title: "t", text: "x", images: [] });
    const cardId = r.ok ? r.cardId : "";
    const [seed] = await db.getAll("outbox");
    await patchOutbox(db, seed!.opId, { status: "synced" });
    for (const k of ["note", "web", "note", "web"] as const) expect(await setSource(deps(), cardId, k)).toEqual({ ok: true });
    expect(await setTitle(deps(), cardId, "新")).toEqual({ ok: true });
    const pending = (await db.getAll("outbox")).filter((e) => e.status !== "synced");
    expect(pending.map((e) => e.ops)).toEqual([[{ kind: "cardInfo", cardId, platform: "web", title: "新" }]]);
    // 那条被领走（sending）：不改它，另排一条
    await patchOutbox(db, pending[0]!.opId, { status: "sending" });
    expect(await setSource(deps(), cardId, "note")).toEqual({ ok: true });
    const after = (await db.getAll("outbox")).filter((e) => e.status !== "synced");
    expect(after.map((e) => e.ops)).toEqual(expect.arrayContaining([
      [{ kind: "cardInfo", cardId, platform: "web", title: "新" }],
      [{ kind: "cardInfo", cardId, platform: "note" }],
    ]));
    expect(after).toHaveLength(2);
  });
});

describe("showCard / pinnedCard", () => {
  it("钉住的卡在同一个标签页地址上一直显示；换了地址就清掉", async () => {
    const r = await createCard(deps(), { title: "堆", text: "x", images: [] }, { url: "https://leetcode.com/problems/two-sum", cardId: "lc-0001-two-sum" });
    const cardId = r.ok ? r.cardId : "";
    // createCard 也钉住新卡：纯笔记没有网页，不钉的话面板找不到它
    expect(await pinnedCard(db, "https://leetcode.com/problems/two-sum")).toMatchObject({ cardId, platform: "note", title: "堆", url: "" });
    await putLibrary(db, [lcCard]);
    expect(await showCard(db, lcCard.cardId, { url: null, cardId: null })).toEqual({ ok: true });
    expect(await pinnedCard(db, null)).toMatchObject({ cardId: lcCard.cardId, lc: { problemId: 22 } });
    expect(await getKv(db, "manualTab")).toEqual({ tab: "problem", cardId: null });
    // 地址一时变成 null（焦点在非浏览器窗口 / 标签页还没地址）：不算换页，钉子留着
    await showCard(db, lcCard.cardId, { url: "https://a.com/x", cardId: null });
    expect(await pinnedCard(db, null)).toMatchObject({ cardId: lcCard.cardId });
    expect(await pinnedCard(db, "https://a.com/x")).toMatchObject({ cardId: lcCard.cardId });
    // 换到别的网页：钉子作废，再回来也不复活
    expect(await pinnedCard(db, "https://example.com")).toBeNull();
    expect(await pinnedCard(db, null)).toBeNull();
  });
  it("heldCard：编辑着的卡压在钉子和当前页前面，换了地址也留着、钉子不作废；编辑完下一次换页钉子才作废", async () => {
    const other = { ...lcCard, cardId: "lc-0023-other", lc: { problemId: 23, slug: "other" }, title: "另一题" };
    await putLibrary(db, [lcCard, other]);
    await showCard(db, lcCard.cardId, { url: "https://a.com/x", cardId: null });
    await setKv(db, "editing", { cardId: lcCard.cardId });
    expect(await heldCard(db, "https://example.com", null)).toMatchObject({ cardId: lcCard.cardId });
    expect(await heldCard(db, "https://b.com", null)).toMatchObject({ cardId: lcCard.cardId });
    // 编辑的是别的卡：显示编辑着的那张（不是钉住的）
    await setKv(db, "editing", { cardId: other.cardId });
    expect(await heldCard(db, "https://example.com", null)).toMatchObject({ cardId: other.cardId });
    // 编辑完：回到钉子的规则，地址不同 → 作废
    await setKv(db, "editing", null);
    expect(await heldCard(db, "https://example.com", null)).toBeNull();
    expect(await pinnedCard(db, "https://a.com/x")).toBeNull();
  });
  it("heldCard：编辑着的卡不在题库 —— 还没入库的 LeetCode 题认上次显示的那张；别的（被删了）不压", async () => {
    const last = { cardId: "lc-0099-new", platform: "leetcode", title: "99", url: "https://leetcode.com/problems/new/", lc: { problemId: 99, slug: "new" } };
    await setKv(db, "editing", { cardId: "lc-0099-new" });
    expect(await heldCard(db, "https://b.com", last)).toMatchObject({ cardId: "lc-0099-new" });
    await setKv(db, "editing", { cardId: "n-gone" });
    expect(await heldCard(db, "https://b.com", { cardId: "n-gone", platform: "note", title: "x", url: "" })).toBeNull();
  });
  it("不认识的卡拒绝", async () => {
    expect(await showCard(db, "n-nope", { url: null, cardId: null })).toMatchObject({ ok: false });
  });
});

/** 内存里的仓库：createCommit 先暂存、updateRef 才落下（同真的 GitHub）；fail > 0 时 createCommit 回 502 */
function memRepo(files: Map<string, string>, fail = { n: 0 }): GitClient & { commits: string[] } {
  let staged: RepoFile[] = [];
  const commits: string[] = [];
  return {
    commits,
    getHead: async () => `h${commits.length}`,
    treeEntries: async () => [...files.keys()].map((path) => ({ path, sha: "s" })),
    readPaths: async (_b, paths) => Object.fromEntries(paths.map((p) => [p, files.get(p) ?? null])),
    readOne: async () => null,
    readBinary: async () => null,
    headIfChanged: async () => "unchanged" as const,
    createCommit: async ({ files: fs, message }) => {
      if (fail.n > 0) {
        fail.n -= 1;
        throw new GitError("other", 502, "Bad Gateway");
      }
      staged = fs;
      commits.push(message);
      return `c${commits.length}`;
    },
    updateRef: async () => {
      for (const f of staged) files.set(f.path, f.content);
    },
    findCommitByOpId: async () => null,
    createFirstFile: async () => "first",
  };
}

const flushDeps = (git: GitClient, at = NOW) => ({ db, git, now: () => at, timezone: "UTC", today: "2026-12-10" });
const metaIn = (files: Map<string, string>, cardId: string) => JSON.parse(files.get(`cards/${cardId}/meta.json`)!);

describe("建卡还没推上去就改名 / 改来源（fix round 1 #1）", () => {
  it("建卡那条撞上 5xx 进 retryWait，之后改名：不排第二条，改的是那条的种子；推上去的是新标题，一个 commit", async () => {
    const files = new Map<string, string>();
    const fail = { n: 1 };
    const git = memRepo(files, fail);
    const r = await createCard(deps(), { url: "https://example.com/a", title: "old", text: "x", images: [] });
    const cardId = r.ok ? r.cardId : "";
    expect(await flush(flushDeps(git))).toMatchObject({ synced: 0, retryWait: 1 });

    expect(await setTitle(deps(), cardId, "new")).toEqual({ ok: true });
    expect(await setSource(deps(), cardId, "note")).toEqual({ ok: true });
    expect(await db.count("outbox")).toBe(1);

    expect(await flush(flushDeps(git, NOW + 3600))).toMatchObject({ synced: 1 });
    expect(git.commits).toHaveLength(1);
    expect(metaIn(files, cardId)).toMatchObject({ title: "new", kind: "note", source: { url: "https://example.com/a", platform: "note" } });
  });

  it("改名时建卡那条正在推（sending）：不碰那条，另排 cardInfo；那条失败后 cardInfo 等它，不先被当成「远端没有」丢掉", async () => {
    const files = new Map<string, string>();
    const git = memRepo(files);
    const r = await createCard(deps(), { title: "old", text: "x", images: [] });
    const cardId = r.ok ? r.cardId : "";
    const [created] = await db.getAll("outbox");
    // 正推着：flushOne 已经领走（同一个事务里标 sending + 读 ops）
    await patchOutbox(db, created!.opId, { status: "sending" });
    expect(await setTitle(deps(), cardId, "new")).toEqual({ ok: true });
    expect(await db.count("outbox")).toBe(2);
    // 那条这一次没推成：进 retryWait
    await patchOutbox(db, created!.opId, { status: "retryWait", nextAttemptAt: NOW + 30 });

    // cardInfo 那条到了时间也不推（远端还没有这张卡的 meta），留着
    await flush(flushDeps(git, NOW + 1));
    expect(git.commits).toHaveLength(0);
    expect((await db.getAll("outbox")).every((e) => e.status !== "synced")).toBe(true);

    // 建卡那条推上去之后，cardInfo 跟着推，最终是新标题
    await flush(flushDeps(git, NOW + 3600));
    expect(metaIn(files, cardId).title).toBe("new");
    expect(git.commits).toHaveLength(2);
  });

  it("flushOne 用领走那一刻库里的 ops，不用调用方手里的旧快照（改名赶在领走之前 → 推新标题）", async () => {
    const files = new Map<string, string>();
    const git = memRepo(files);
    const r = await createCard(deps(), { title: "old", text: "x", images: [] });
    const cardId = r.ok ? r.cardId : "";
    const [snapshot] = await db.getAll("outbox");
    await setTitle(deps(), cardId, "new");
    expect(await flushOne(flushDeps(git), snapshot!)).toBe("synced");
    expect(metaIn(files, cardId).title).toBe("new");
  });

  it("建卡那条已经推上去：照常排 cardInfo", async () => {
    const files = new Map<string, string>();
    const git = memRepo(files);
    const r = await createCard(deps(), { title: "old", text: "x", images: [] });
    const cardId = r.ok ? r.cardId : "";
    await flush(flushDeps(git));
    await setTitle(deps(), cardId, "new");
    expect((await db.getAll("outbox")).filter((e) => e.status !== "synced").map((e) => e.ops)).toEqual([[{ kind: "cardInfo", cardId, title: "new" }]]);
    await flush(flushDeps(git, NOW + 1));
    expect(metaIn(files, cardId).title).toBe("new");
  });
});

describe("另一台电脑已用了同一个 cardId（fix round 1 #2）", () => {
  it("远端已有别人的同名卡：一个字都不写（不盖 card.md、不改 meta），条目停下要人看，用户的正文进草稿", async () => {
    const r = await createCard(deps(), { title: "x", text: "我的笔记", images: [] });
    const cardId = r.ok ? r.cardId : "";
    const theirs = JSON.stringify({ ...JSON.parse(JSON.stringify(seedOf((await outboxOps())[0]!))), createdAt: NOW - 20, title: "x" });
    const files = new Map<string, string>([[`cards/${cardId}/card.md`, "另一台的笔记"], [`cards/${cardId}/meta.json`, theirs]]);
    const git = memRepo(files);
    const tally = await flush(flushDeps(git));
    expect(tally).toMatchObject({ synced: 0, authRequired: 1 });
    await keepRefusedText(db, tally.refused, NOW);
    expect(git.commits).toHaveLength(0);
    expect(files.get(`cards/${cardId}/card.md`)).toBe("另一台的笔记");
    expect(files.get(`cards/${cardId}/meta.json`)).toBe(theirs);
    const [e] = await db.getAll("outbox");
    expect(e!.status).toBe("authRequired");
    expect(e!.lastError).toContain("idTaken");
    expect(await getDraft(db, cardId)).toMatchObject({ cardId, text: "我的笔记", baseText: "另一台的笔记" });
    // 重新授权不放开它（放开了也只会再被拒一次，白发请求）
    expect(await resumeAuthBlocked(db)).toBe(0);
  });

  it("远端那份就是我这条推上去的（响应丢了、重试）：照常推，不当成撞号", async () => {
    const files = new Map<string, string>();
    const r = await createCard(deps(), { title: "x", text: "我的笔记", images: [] });
    const cardId = r.ok ? r.cardId : "";
    const [entry] = await db.getAll("outbox");
    const plan = planCommit({ ops: entry!.ops, existing: Object.fromEntries(requiredPaths(entry!.ops, "UTC").map((p) => [p, null])), writerId: "w", opId: "op", timezone: "UTC", today: "2026-12-10" });
    for (const f of plan.files) files.set(f.path, f.content);
    const git = memRepo(files);
    expect(await flush(flushDeps(git))).toMatchObject({ synced: 1 });
    expect(files.get(`cards/${cardId}/card.md`)).toBe("我的笔记");
  });
});

function seedOf(ops: OutboxOp[]) {
  const s = ops.find((o) => o.kind === "seedCards") as Extract<OutboxOp, { kind: "seedCards" }>;
  return s.cards[0]!.meta;
}

describe("fix round 1（Task 4）：「写一条」那份草稿不成孤儿", () => {
  const url = "https://www.example.com/post/2";

  it("已有那张卡本机还没读过（缓存空、远端有 card.md）：不拿空基准起草稿 —— 写的另存一份，缓存补上之后再并进去", async () => {
    const other: LibraryEntry = {
      cardId: "n-20261209-0900-other", kind: "web", path: "cards/n-20261209-0900-other/meta.json", blobSha: "m", title: "另一台",
      source: { url: "https://www.example.com/post/2", platform: "web" }, attrs: {}, tags: [], createdAt: 1, updatedAt: 1,
      lastCompletedAt: 1, cardSha: "remote-sha", schedule: lcCard.schedule,
    };
    await putLibrary(db, [other]);
    const r = await createCard(deps(), { url, title: "T", text: "写完了", images: [{ path: "assets/cd.png", base64: "QQ==" }] });
    expect(r).toMatchObject({ ok: true, cardId: other.cardId, created: false });
    // 没有拿空基准的草稿、也没打开编辑（打开了保存就会盖掉远端）
    expect(await getDraft(db, other.cardId)).toBeNull();
    expect(await getKv(db, "editing")).toBeNull();
    expect(await getNewDraft(db, url)).toBeNull();
    // 缓存还空着：并不进去，留着
    expect(await adoptPendingAppend(db, NOW, other.cardId)).toBe(false);
    // 读回来了：并进去（基准 = 远端那份），打开编辑，另存的那份清掉
    await setKv(db, `recap:${other.cardId}`, { cardId: other.cardId, recap: "远端的笔记", recapSha: "remote-sha", readAt: NOW });
    expect(await adoptPendingAppend(db, NOW, other.cardId)).toBe(true);
    const draft = await getDraft(db, other.cardId);
    expect([draft?.text, draft?.baseText, draft?.baseSha]).toEqual(["远端的笔记\n\n---\n\n写完了", "远端的笔记", "remote-sha"]);
    expect(draft?.pendingImages).toEqual([{ path: `cards/${other.cardId}/assets/cd.png`, base64: "QQ==" }]);
    expect(await getKv(db, "editing")).toEqual({ cardId: other.cardId });
    expect(await adoptPendingAppend(db, NOW, other.cardId)).toBe(false);
  });

  it("保存时同一网址已有卡（另一台刚同步进来）：写的并进那张卡的草稿、打开编辑，newDraft 清掉", async () => {
    const other = await createCard(deps(), { url, title: "另一台", text: "另一台的笔记", images: [] });
    if (!other.ok) throw new Error("建卡失败");
    await saveNewDraft(db, { url, title: "T", text: "写了一半", images: [] }, NOW);
    const r = await createCard(deps(), { url, title: "T", text: "写完了", images: [{ path: "assets/cd.png", base64: "QQ==" }] });
    expect(r).toMatchObject({ ok: true, cardId: other.cardId, created: false });
    const draft = await getDraft(db, other.cardId);
    expect(draft?.text).toBe("另一台的笔记\n\n---\n\n写完了");
    expect(draft?.pendingImages).toEqual([{ path: `cards/${other.cardId}/assets/cd.png`, base64: "QQ==" }]);
    expect(await getNewDraft(db, url)).toBeNull();
    expect(await getKv(db, "editing")).toEqual({ cardId: other.cardId });
  });

  it("「重新建一张」建成新卡时，这一页另写的 newDraft 不被清掉丢了：并进新卡的草稿", async () => {
    await setKv(db, "idTakenDrafts", { "n-old": { title: "旧", kind: "web", url, text: "留下的", images: [], at: 1 } });
    await saveNewDraft(db, { url, title: "T", text: "这页另写的", images: [] }, NOW);
    const r = await createCard(deps(), { url, title: "旧", text: "留下的", images: [], fromIdTaken: "n-old" });
    expect(r).toMatchObject({ ok: true, created: true });
    if (!r.ok) return;
    expect((await getDraft(db, r.cardId))?.text).toBe("留下的\n\n---\n\n这页另写的");
    expect(await getNewDraft(db, url)).toBeNull();
  });
});

describe("fix round 1（Task 4）：saveNewDraft 的图有总量上限", () => {
  it("累计超上限：这一版的字照存，新图不收，返回 false", async () => {
    const url = "https://example.com/big";
    const half = "A".repeat(Math.ceil(NEW_DRAFT_IMAGES_MAX / 2) + 1);
    expect(await saveNewDraft(db, { url, title: "T", text: "一", images: [{ path: "assets/a1.png", base64: half }] }, NOW)).toBe(true);
    expect(await saveNewDraft(db, { url, title: "T2", text: "一二", images: [{ path: "assets/a2.png", base64: half }] }, NOW)).toBe(false);
    const d = await getNewDraft(db, url);
    expect(d?.text).toBe("一二");
    expect(d?.title).toBe("T2");
    expect(d?.pendingImages.map((i) => i.path)).toEqual(["assets/a1.png"]);
  });
});

describe("fix round 2：✓ 之后、建成之前又打的字", () => {
  it("落进 newDraft（全文 = 建卡那份 + 新打的）→ 并进新卡的草稿：不丢、也不把建卡那份重复一遍", async () => {
    const url = "https://example.com/typed-after-save";
    const r = await createCard(deps(), { url, title: "T", text: "写完了", images: [] });
    if (!r.ok) throw new Error("建卡失败");
    // 面板那一下晚到的防抖（编辑区里是全文）
    await saveNewDraft(db, { url, title: "T", text: "写完了\n\n又补一句", images: [] }, NOW);
    await adoptNewDraft(db, NOW, url, r.cardId);
    const draft = await getDraft(db, r.cardId);
    expect([draft?.text, draft?.baseText]).toEqual(["写完了\n\n又补一句", "写完了"]);
    expect(await getNewDraft(db, url)).toBeNull();
    expect(await getKv(db, "editing")).toEqual({ cardId: r.cardId });
  });
});

describe("importNoteCards：导入看不出题号的笔记（spec 2026-12-03-kerno-onboarding-import-daily §4）", () => {
  const notes = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `笔记 ${i}`, text: `正文 ${i}\n\n#导入\n` }));

  it("一批最多 50 张 = 一条 outbox：120 篇 → 3 条（50 / 50 / 20），每条 seedCards(fromCreate) + 每张一个 recap", async () => {
    expect(IMPORT_BATCH).toBe(50);
    expect(await importNoteCards(deps(), notes(120))).toBe(120);
    const entries = (await db.getAll("outbox")).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => (e.ops[0] as Extract<OutboxOp, { kind: "seedCards" }>).cards.length)).toEqual([50, 50, 20]);
    for (const e of entries) {
      const seed = e.ops[0] as Extract<OutboxOp, { kind: "seedCards" }>;
      expect(seed.cards.every((c) => c.fromCreate === true)).toBe(true);
      expect(e.ops.slice(1).map((o) => o.kind)).toEqual(seed.cards.map(() => "recap"));
    }
  });

  it("cardId 和建卡同一个生成函数（导入时刻 + 标题），同一批撞名的加后缀；本机已有的 id 也避开", async () => {
    await putLibrary(db, [entryFrom("cards/n-20261210-1234-a/meta.json", "s", JSON.stringify({ schemaVersion: 4, cardId: "n-20261210-1234-a", kind: "note", title: "a" }))!]);
    await importNoteCards(deps(), [{ title: "A", text: "1" }, { title: "a!", text: "2" }, { title: "堆 / 模板", text: "3" }]);
    const ids = (await allLibrary(db)).map((e) => e.cardId).sort();
    expect(ids).toEqual(["n-20261210-1234-a", "n-20261210-1234-a-2", "n-20261210-1234-a-3", "n-20261210-1234-堆-模板"]);
  });

  it("不算完成：不记完成事件、不排计划 / 轮次 / noteEdited；种子里带上 cardSha，同步时也不会当成一次修改", async () => {
    await importNoteCards(deps(), [{ title: "旧笔记", text: "原文 **照写**\n" }]);
    expect(await db.getAll("events")).toEqual([]);
    expect(await db.getAll("advances")).toEqual([]);
    const ops = (await outboxOps()).flat();
    expect(ops.map((o) => o.kind)).toEqual(["seedCards", "recap"]);
    const [entry] = await allLibrary(db);
    const sha = await gitBlobSha("原文 **照写**\n");
    expect(entry).toMatchObject({ kind: "note", title: "旧笔记", cardSha: sha });
    expect(entry!.source).toBeUndefined();
    expect(seedOf(ops)).toMatchObject({ kind: "note", title: "旧笔记", cardSha: sha });
    // 写出去的文件：card.md 原文、meta 是 note 卡；没有 reviews / plans
    const plan = planCommit({ ops, existing: Object.fromEntries(requiredPaths(ops, "UTC").map((p) => [p, null])), writerId: "w", opId: "op", timezone: "UTC", today: "2026-12-10" });
    const paths = plan.files.map((f) => f.path).sort();
    expect(paths).toEqual([`cards/${entry!.cardId}/card.md`, `cards/${entry!.cardId}/meta.json`]);
    expect(plan.files.find((f) => f.path.endsWith("card.md"))!.content).toBe("原文 **照写**\n");
    // 阅读态马上是这份正文（不用为它读 GitHub）
    expect((await cachedRecap(db, entry!.cardId)).recap).toBe("原文 **照写**\n");
  });

  it("撞号保护照样生效：远端这个 cardId 已是别的卡 → 整条不写（idCollisions）", async () => {
    await importNoteCards(deps(), [{ title: "x", text: "我的" }]);
    const [e] = await db.getAll("outbox");
    const id = "n-20261210-1234-x";
    const existing: Record<string, string | null> = Object.fromEntries(requiredPaths(e!.ops, "UTC").map((p) => [p, null]));
    existing[`cards/${id}/meta.json`] = JSON.stringify({ schemaVersion: 4, cardId: id, kind: "note", title: "别人的", createdAt: 5 });
    existing[`cards/${id}/card.md`] = "别人的";
    const plan = planCommit({ ops: e!.ops, existing, writerId: "w", opId: "op", timezone: "UTC", today: "2026-12-10" });
    expect(plan.idCollisions).toEqual([id]);
    expect(plan.files).toEqual([]);
  });

  it("没有要建的 → 不排 outbox", async () => {
    expect(await importNoteCards(deps(), [])).toBe(0);
    expect(await db.getAll("outbox")).toEqual([]);
  });

  // fix round 3 #4：drain 时等待队列的更新跟每一批的 outbox 同一个事务
  it("kvAfter：每一批带着「到这一批为止建成了哪几篇」同一个事务落盘", async () => {
    const seen: number[][] = [];
    await importNoteCards(deps(), notes(IMPORT_BATCH + 2), {
      kvAfter: (made) => {
        seen.push([...made].sort((a, b) => a - b));
        return { importPending: Array.from({ length: IMPORT_BATCH + 2 }, (_, i) => i).filter((i) => !made.has(i)) };
      },
    });
    expect(seen.map((m) => m.length)).toEqual([IMPORT_BATCH, IMPORT_BATCH + 2]);
    expect(await getKv(db, "importPending")).toEqual([]);
  });

  it("kvAfter 写不进去 → 这一批的 outbox 和题库条目一条都不落（同一个事务）", async () => {
    await expect(importNoteCards(deps(), notes(2), { kvAfter: () => ({ importPending: () => 1 }) })).rejects.toThrow();
    expect(await db.getAll("outbox")).toEqual([]);
    expect(await allLibrary(db)).toEqual([]);
  });

  it("标题被拒（空、超长）不丢这篇：换成正文开头，再不行文件名", async () => {
    expect(
      await importNoteCards(deps(), [
        { title: "", text: "\n  正文 第一行 \n第二行" },
        { title: "长".repeat(300), text: "", fileName: "dir/旧笔记.md" },
        { title: "   ", text: "  " },
      ]),
    ).toBe(3);
    expect((await allLibrary(db)).map((e) => e.title).sort()).toEqual(["Untitled", "旧笔记", "正文 第一行"]);
  });
});

describe("推上去之后回填新卡 meta 的 blobSha（下次同步不再读它）", () => {
  const pushedOf = async () => {
    const [e] = await db.getAll("outbox");
    const ops = e!.ops;
    const plan = planCommit({ ops, existing: Object.fromEntries(requiredPaths(ops, "UTC").map((p) => [p, null])), writerId: "w", opId: "op", timezone: "UTC", today: "2026-12-10" });
    return plan.files.filter((f) => f.path.endsWith("/meta.json")).map((f) => ({ cardId: f.path.split("/")[1]!, path: f.path, content: f.content }));
  };

  it("导入的卡：本地这条和推上去那份一样 → 填推上去那份字节的 git blob sha", async () => {
    await importNoteCards(deps(), [{ title: "旧笔记", text: "原文\n" }]);
    const pushed = await pushedOf();
    expect(await backfillPushedMetaShas(db, pushed)).toBe(1);
    const [entry] = await allLibrary(db);
    expect(entry!.blobSha).toBe(await gitBlobSha(pushed[0]!.content));
  });

  it("建卡的也一样（noteEdited 写的 cardSha / schedule 都在推上去那份里）", async () => {
    const r = await createCard(deps(), { title: "新卡", text: "写的\n", images: [] });
    expect(r.ok).toBe(true);
    expect(await backfillPushedMetaShas(db, await pushedOf())).toBe(1);
  });

  it("本地这条推完之前又改过（改了名）→ 不填，留给同步重读", async () => {
    await importNoteCards(deps(), [{ title: "旧笔记", text: "原文\n" }]);
    const pushed = await pushedOf();
    const [entry] = await allLibrary(db);
    await putLibrary(db, [{ ...entry!, title: "改过的名" }]);
    expect(await backfillPushedMetaShas(db, pushed)).toBe(0);
    expect((await allLibrary(db))[0]!.blobSha).toBe("");
  });

  it("已经有 blobSha 的（同步读过）不动", async () => {
    await importNoteCards(deps(), [{ title: "旧笔记", text: "原文\n" }]);
    const pushed = await pushedOf();
    const [entry] = await allLibrary(db);
    await putLibrary(db, [{ ...entry!, blobSha: "remote" }]);
    expect(await backfillPushedMetaShas(db, pushed)).toBe(0);
  });
});
