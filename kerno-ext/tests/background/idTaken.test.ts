import { beforeEach, describe, expect, it } from "vitest";
import {
  createCard,
  idTakenDrafts,
  importNoteCards,
  pinnedCard,
  resolveIdTaken,
  setTitle,
  type CardDeps,
} from "../../src/background/cards.js";
import { syncLibrary } from "../../src/background/library.js";
import { recordNoteEdits } from "../../src/background/noteEdits.js";
import { cachedRecap } from "../../src/background/content.js";
import { getDraft, keepRefusedText, putDraft } from "../../src/background/draft.js";
import { planCommit } from "../../src/sync/commitPlan.js";
import { claimOutbox, commitCapture, openDb, setKv, type KernoDb, type OutboxEntry } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import type { OutboxOp, RepoFile } from "../../src/domain/types.js";
import { flush, flushOne, ID_TAKEN_ERROR, idTakenCards } from "../../src/sync/outbox.js";
import { GitError, type GitClient } from "../../src/sync/gitClient.js";
import { patchOutbox } from "../../src/store/db.js";

// 2026-12-10 12:34 UTC
const NOW = Math.floor(Date.UTC(2026, 11, 10, 12, 34) / 1000);
let db: KernoDb;
let n = 0;
let ids = 0;
const deps = (at = NOW): CardDeps => ({ db, now: () => at, writerId: "w", newId: (p) => `${p}-${ids++}`, timezone: "UTC" });

beforeEach(async () => {
  db = await openDb(`kerno-idtaken-${n++}`);
  ids = 0;
  await setKv(db, "policy", { schemaVersion: 1, policyVersion: "p", createdAt: 1, ...defaultPolicyParams("UTC") });
  await setKv(db, "journey", { reviewPlatforms: ["leetcode", "web", "note"] });
});

/** 内存里的仓库，记下每一个请求（隔离中的条目一个都不许发） */
function memRepo(files: Map<string, string>, opts: { lostResponse?: number } = {}): GitClient & { commits: string[]; calls: string[] } {
  let staged: RepoFile[] = [];
  const commits: string[] = [];
  const calls: string[] = [];
  let lost = opts.lostResponse ?? 0;
  return {
    commits,
    calls,
    getHead: async () => (calls.push("getHead"), `h${commits.length}`),
    treeEntries: async () => (calls.push("tree"), [...files.keys()].map((path) => ({ path, sha: `s-${files.get(path)!.length}` }))),
    readPaths: async (_b, paths) => (calls.push("readPaths"), Object.fromEntries(paths.map((p) => [p, files.get(p) ?? null]))),
    readOne: async () => null,
    readBinary: async () => null,
    headIfChanged: async () => "unchanged" as const,
    createCommit: async ({ files: fs, message }) => {
      calls.push("createCommit");
      staged = fs;
      commits.push(message);
      return `c${commits.length}`;
    },
    updateRef: async () => {
      calls.push("updateRef");
      for (const f of staged) files.set(f.path, f.content);
      // 远端成了、响应丢了
      if (lost > 0) {
        lost -= 1;
        throw new GitError("network", 0, "connection reset");
      }
    },
    findCommitByOpId: async () => (calls.push("findCommit"), null),
    createFirstFile: async () => "first",
  };
}

const flushDeps = (git: GitClient, at = NOW) => ({ db, git, now: () => at, timezone: "UTC", today: "2026-12-10" });

/** 同 index.ts saveRecap：草稿 → 一条 recap outbox */
async function saveRecap(cardId: string, text: string, at: number, images: Array<{ path: string; base64: string }> = []): Promise<void> {
  await commitCapture(db, {
    records: [], events: [], advances: [],
    entry: {
      opId: `op-save-${ids++}`, writerId: "w",
      ops: [{ kind: "recap", cardId, text, baseText: null, images, savedAt: at }],
      status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: at,
    },
  });
}

async function queue(ops: OutboxOp[], at: number): Promise<void> {
  await commitCapture(db, {
    records: [], events: [], advances: [],
    entry: { opId: `op-q-${ids++}`, writerId: "w", ops, status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: at },
  });
}

const OTHER = "n-20261201-0900-other";
const otherMeta = JSON.stringify({ schemaVersion: 4, cardId: OTHER, kind: "note", title: "other", attrs: {}, tags: [], createdAt: 1, updatedAt: 1, schedule: null });

/** 另一台电脑同一分钟建的同名卡（createdAt 不同 = 不是我推的） */
async function collide(cardId: string, url?: string): Promise<Map<string, string>> {
  const theirs = JSON.stringify({
    schemaVersion: 4, cardId, kind: url ? "web" : "note", title: "x", attrs: {}, tags: [], createdAt: NOW - 20, updatedAt: NOW - 20,
    ...(url ? { source: { url, platform: "web" } } : {}),
    schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 },
  });
  return new Map([
    [`cards/${cardId}/card.md`, "另一台的笔记"],
    [`cards/${cardId}/meta.json`, theirs],
    [`cards/${OTHER}/meta.json`, otherMeta],
  ]);
}

async function createdThenCollided(url?: string) {
  const r = await createCard(deps(), { ...(url ? { url } : {}), title: "x", text: "第一版", images: [] }, { url: url ?? null, cardId: null });
  const cardId = r.ok ? r.cardId : "";
  // 推之前又存了一版、点了跳过、改了属性（和另一张卡一批）
  await saveRecap(cardId, "第二版", NOW + 5);
  await queue([{ kind: "review", cardId, review: false }], NOW + 6);
  await queue([{ kind: "attrEdit", edits: [
    { cardId, group: "topic", add: ["a"], remove: [] },
    { cardId: OTHER, group: "topic", add: ["b"], remove: [] },
  ] }], NOW + 7);
  const files = await collide(cardId, url);
  const before = new Map(files);
  const git = memRepo(files);
  const tally = await flush(flushDeps(git, NOW + 10));
  await keepRefusedText(db, tally.refused, NOW + 10);
  return { cardId, files, before, git, tally };
}

describe("撞号隔离整张卡（fix round 2 #1）", () => {
  it("createCard → saveRecap → flush 撞上别人的卡：别人的文件逐字不变，这张卡的一个字都不推；后来的条目全扣着", async () => {
    const { cardId, files, before, git, tally } = await createdThenCollided();
    expect(tally).toMatchObject({ synced: 0, authRequired: 1 });
    expect(git.commits).toHaveLength(0);
    expect(files).toEqual(before);
    expect([...(await idTakenCards(db))]).toEqual([cardId]);
    const all = await db.getAll("outbox");
    expect(all.find((e) => e.lastError === ID_TAKEN_ERROR)).toBeDefined();
    // 扣着的：状态没动、没算次数
    expect(all.filter((e) => e.lastError === null).map((e) => [e.status, e.attempts])).toEqual([["pending", 0], ["pending", 0], ["pending", 0]]);

    // 再来几轮：一个 GitHub 请求都不发（扣着 = 零请求），远端还是原样
    git.calls.length = 0;
    await flush(flushDeps(git, NOW + 3600));
    await flush(flushDeps(git, NOW + 7200));
    expect(git.calls).toEqual([]);
    expect(files).toEqual(before);
  });

  it("隔离后才排的（再存一版、笔记改动）也扣着", async () => {
    const { cardId, files, before, git } = await createdThenCollided();
    await saveRecap(cardId, "第三版", NOW + 100);
    git.calls.length = 0;
    await flush(flushDeps(git, NOW + 200));
    expect(git.calls).toEqual([]);
    expect(files).toEqual(before);
  });

  it("题库同步不拿远端那张盖本机这条（也不读它）；笔记改动不把别人的 card.md 当成这张被改了", async () => {
    const { cardId, files } = await createdThenCollided();
    const local = (await db.get("library", cardId))!;
    const tree = [...files.keys()].map((path) => ({ path, sha: `s-${files.get(path)!.length}` }));
    const read: string[] = [];
    await syncLibrary({
      db,
      head: async () => "h",
      tree: async () => tree,
      readMetas: async (_c, paths) => (read.push(...paths), Object.fromEntries(paths.map((p) => [p, files.get(p) ?? null]))),
    });
    expect(read).toEqual([`cards/${OTHER}/meta.json`]);
    expect(await db.get("library", cardId)).toEqual(local);

    const before = await db.count("outbox");
    await recordNoteEdits({ db, tree, now: () => NOW + 50, writerId: "w", newId: (p) => `${p}-${ids++}` });
    expect(await db.count("outbox")).toBe(before);
  });
});

describe("resolveIdTaken discard（fix round 2 #2b）", () => {
  it("摘掉这张卡、本机清干净、写的东西留成没挂卡的草稿；别的卡照推，别人的卡一字不动", async () => {
    const { cardId, files, before, git } = await createdThenCollided();
    // 用户在草稿里又写了一些（比最后一次保存新）
    const d0 = (await getDraft(db, cardId))!;
    await putDraft(db, { ...d0, text: "草稿里最新的", pendingImages: [{ path: `cards/${cardId}/assets/ab.png`, base64: "QQ==" }], updatedAt: NOW + 20 });

    expect(await resolveIdTaken(deps(NOW + 30), cardId, "discard")).toEqual({ ok: true });
    expect(await idTakenCards(db)).toEqual(new Set());
    expect(await db.get("library", cardId)).toBeUndefined();
    expect(await pinnedCard(db, null)).toBeNull();
    expect(await getDraft(db, cardId)).toBeNull();
    expect((await cachedRecap(db, cardId)).recap).toBeNull();
    expect((await db.getAll("events")).filter((e) => e.cardId === cardId)).toEqual([]);
    expect(await db.get("advances", cardId)).toBeUndefined();
    expect((await idTakenDrafts(db))[cardId]).toEqual({
      title: "x", kind: "note", url: null, text: "草稿里最新的", images: [{ path: "assets/ab.png", base64: "QQ==" }], at: NOW + 30,
    });

    // outbox 里只剩别的卡那一份改属性
    const left = (await db.getAll("outbox")).filter((e) => e.status !== "synced");
    expect(left.map((e) => e.ops)).toEqual([[{ kind: "attrEdit", edits: [{ cardId: OTHER, group: "topic", add: ["b"], remove: [] }] }]]);

    await flush(flushDeps(git, NOW + 40));
    expect(git.commits).toHaveLength(1);
    expect(files.get(`cards/${cardId}/card.md`)).toBe(before.get(`cards/${cardId}/card.md`));
    expect(files.get(`cards/${cardId}/meta.json`)).toBe(before.get(`cards/${cardId}/meta.json`));
    expect(JSON.parse(files.get(`cards/${OTHER}/meta.json`)!).groups).toEqual({ topic: ["b"] });

    // 不在隔离里的卡：拒绝
    expect(await resolveIdTaken(deps(), cardId, "discard")).toMatchObject({ ok: false });
  });

  it("「重新建一张」：同步把远端那张读进题库后，同名同一分钟的 cardId 带后缀；推上去，别人的卡还是不动", async () => {
    const { cardId, files, before, git } = await createdThenCollided();
    await resolveIdTaken(deps(NOW + 30), cardId, "discard");
    const tree = async () => [...files.keys()].map((path) => ({ path, sha: `s-${files.get(path)!.length}` }));
    await syncLibrary({ db, head: async () => "h", tree: async () => tree(), readMetas: async (_c, paths) => Object.fromEntries(paths.map((p) => [p, files.get(p) ?? null])) });
    expect((await db.get("library", cardId))?.title).toBe("x");

    const kept = (await idTakenDrafts(db))[cardId]!;
    const r = await createCard(deps(), { title: kept.title, text: kept.text, images: kept.images, fromIdTaken: cardId });
    expect(r).toMatchObject({ ok: true, cardId: `${cardId}-2`, created: true });
    expect(await idTakenDrafts(db)).toEqual({});
    await flush(flushDeps(git, NOW + 50));
    expect(files.get(`cards/${cardId}-2/card.md`)).toBe(kept.text);
    expect(files.get(`cards/${cardId}/card.md`)).toBe(before.get(`cards/${cardId}/card.md`));
    expect(files.get(`cards/${cardId}/meta.json`)).toBe(before.get(`cards/${cardId}/meta.json`));
  });

  it("同步之前就重新建：放弃掉的 id 也算占用，照样带后缀", async () => {
    const { cardId } = await createdThenCollided();
    await resolveIdTaken(deps(NOW + 30), cardId, "discard");
    const r = await createCard(deps(), { title: "x", text: "y", images: [], fromIdTaken: cardId });
    expect(r).toMatchObject({ ok: true, cardId: `${cardId}-2`, created: true });
  });

  it("网页卡：同一网址已经是远端那张 → 打开它，写的东西进它的草稿（基准是它的 card.md）", async () => {
    const url = "https://example.com/a";
    const { cardId, files } = await createdThenCollided(url);
    await resolveIdTaken(deps(NOW + 30), cardId, "discard");
    const kept = (await idTakenDrafts(db))[cardId]!;
    expect(kept).toMatchObject({ kind: "web", url });
    await syncLibrary({
      db, head: async () => "h",
      tree: async () => [...files.keys()].map((path) => ({ path, sha: `s-${files.get(path)!.length}` })),
      readMetas: async (_c, paths) => Object.fromEntries(paths.map((p) => [p, files.get(p) ?? null])),
    });
    await setKv(db, `recap:${cardId}`, { cardId, recap: "另一台的笔记", recapSha: "s", readAt: 1 });
    const r = await createCard(deps(), { url: kept.url!, title: kept.title, text: kept.text, images: kept.images, fromIdTaken: cardId });
    expect(r).toMatchObject({ ok: true, cardId, created: false });
    // fix round 1：从它现在的正文起、接上留下的那份（不盖掉另一台写的），基准是它的 card.md
    expect(await getDraft(db, cardId)).toMatchObject({ text: `另一台的笔记\n\n---\n\n${kept.text}`, baseText: "另一台的笔记" });
    expect(await idTakenDrafts(db)).toEqual({});
  });
});

describe("fix round 2 #3", () => {
  it("「自己的」按正文认：空正文不算", () => {
    const seed = { schemaVersion: 4, cardId: "n-a", kind: "note", title: "a", attrs: {}, tags: [], createdAt: NOW, updatedAt: NOW, schedule: null };
    const ops: OutboxOp[] = [
      { kind: "seedCards", cards: [{ cardId: "n-a", meta: seed as never, fromCreate: true }] },
      { kind: "recap", cardId: "n-a", text: "", baseText: null, images: [], savedAt: NOW },
    ];
    const existing = { "cards/n-a/meta.json": JSON.stringify({ ...seed, createdAt: NOW - 20 }), "cards/n-a/card.md": "" };
    expect(planCommit({ ops, existing, writerId: "w", opId: "o", timezone: "UTC", today: "2026-12-10" }).idCollisions).toEqual(["n-a"]);
  });

  it("上次推成了、响应丢了，重试前改了名：重试时远端那份 meta 换成新标题（不丢这次改名）", async () => {
    const files = new Map<string, string>();
    const git = memRepo(files, { lostResponse: 1 });
    const r = await createCard(deps(), { title: "old", text: "x", images: [] });
    const cardId = r.ok ? r.cardId : "";
    expect(await flush(flushDeps(git))).toMatchObject({ synced: 0, retryWait: 1 });
    expect(JSON.parse(files.get(`cards/${cardId}/meta.json`)!).title).toBe("old");
    // 条目不在 sending：改的是种子
    expect(await setTitle(deps(), cardId, "new")).toEqual({ ok: true });
    expect(await db.count("outbox")).toBe(1);
    expect(await flush(flushDeps(git, NOW + 3600))).toMatchObject({ synced: 1 });
    expect(JSON.parse(files.get(`cards/${cardId}/meta.json`)!).title).toBe("new");
    expect(files.get(`cards/${cardId}/card.md`)).toBe("x");
  });

  it("claimOutbox 不领已 synced 的；flushOne 对它回 gone，flush 不把它算成 synced", async () => {
    const r = await createCard(deps(), { title: "x", text: "x", images: [] });
    expect(r.ok).toBe(true);
    const [entry] = (await db.getAll("outbox")) as OutboxEntry[];
    await patchOutbox(db, entry!.opId, { status: "synced" });
    expect(await claimOutbox(db, entry!.opId)).toBeNull();
    const git = memRepo(new Map());
    expect(await flushOne(flushDeps(git), entry!)).toBe("gone");
    expect(git.calls).toEqual([]);
    // 被合并删掉的也一样
    await db.delete("outbox", entry!.opId);
    expect(await flushOne(flushDeps(git), entry!)).toBe("gone");
  });
});

describe("笔记页的两个出口：drop / recreate（子项目 3 Task 4）", () => {
  it("「丢弃」：隔离中的一下放弃 + 扔掉留下的那份，什么都不剩；不在隔离也没留东西的 → 拒绝", async () => {
    const { cardId } = await createdThenCollided();
    expect(await resolveIdTaken(deps(NOW + 30), cardId, "drop")).toEqual({ ok: true });
    expect([...(await idTakenCards(db))]).toEqual([]);
    expect(await idTakenDrafts(db)).toEqual({});
    expect((await db.getAll("library")).some((e) => e.cardId === cardId)).toBe(false);
    expect(await resolveIdTaken(deps(NOW + 31), cardId, "drop")).toMatchObject({ ok: false });
  });

  it("「重新建一张」：隔离中的一下放弃 + 照留下的那份重建（新 cardId 带后缀、正文 = discard 留下的那份），留下的那份清掉", async () => {
    const { cardId } = await createdThenCollided();
    // discard 的规则：草稿优先（撞号时 keepRefusedText 留的），没有才用最后一次保存的
    const kept = (await getDraft(db, cardId))?.text;
    expect(kept).toBeTruthy();
    expect(await resolveIdTaken(deps(NOW + 30), cardId, "recreate", { url: null, cardId: null })).toEqual({ ok: true });
    expect(await idTakenDrafts(db)).toEqual({});
    expect([...(await idTakenCards(db))]).toEqual([]);
    const lib = await db.getAll("library");
    const again = lib.find((e) => e.cardId === `${cardId}-2`);
    expect(again).toMatchObject({ title: "x", kind: "note" });
    expect((await cachedRecap(db, `${cardId}-2`)).recap).toBe(kept);
    // 钉住新卡：面板马上看见它
    expect((await pinnedCard(db, null))?.cardId).toBe(`${cardId}-2`);
  });

  it("导入的那张撞号后「重新建一张」：照导入那样建 —— 不记完成、不排 noteEdited（导入的是旧笔记）", async () => {
    await importNoteCards(deps(), [{ title: "x", text: "旧笔记正文" }]);
    const cardId = (await db.getAll("library"))[0]!.cardId;
    const files = await collide(cardId);
    const tally = await flush(flushDeps(memRepo(files), NOW + 10));
    await keepRefusedText(db, tally.refused, NOW + 10);
    expect([...(await idTakenCards(db))]).toEqual([cardId]);
    expect(await resolveIdTaken(deps(NOW + 30), cardId, "recreate", { url: null, cardId: null })).toEqual({ ok: true });
    expect(await db.getAll("events")).toEqual([]);
    expect(await db.getAll("advances")).toEqual([]);
    const ops = (await db.getAll("outbox")).filter((e) => e.status === "pending").flatMap((e) => e.ops);
    expect(ops.map((o) => o.kind)).toEqual(["seedCards", "recap"]);
    const again = (await db.getAll("library")).find((e) => e.cardId === `${cardId}-2`);
    expect(again).toMatchObject({ title: "x", kind: "note", lastCompletedAt: null });
    expect((await cachedRecap(db, `${cardId}-2`)).recap).toBe("旧笔记正文");
  });

  it("放弃后留下的那份（不在隔离里）也能「重新建一张」/「丢弃」", async () => {
    const { cardId } = await createdThenCollided();
    await resolveIdTaken(deps(NOW + 30), cardId, "discard");
    expect(Object.keys(await idTakenDrafts(db))).toEqual([cardId]);
    expect(await resolveIdTaken(deps(NOW + 31), cardId, "recreate")).toEqual({ ok: true });
    expect(await idTakenDrafts(db)).toEqual({});
    expect(await resolveIdTaken(deps(NOW + 32), cardId, "recreate")).toMatchObject({ ok: false });
  });

  it("网页卡重建：还是同一个网址的网页卡", async () => {
    const url = "https://example.com/post/1";
    const { cardId } = await createdThenCollided(url);
    expect(await resolveIdTaken(deps(NOW + 30), cardId, "recreate", { url, cardId: null })).toEqual({ ok: true });
    const again = (await db.getAll("library")).find((e) => e.cardId === `${cardId}-2`);
    expect(again).toMatchObject({ kind: "web", source: { url, platform: "web" } });
  });

  it("没见过的 action 照旧拒绝", async () => {
    const { cardId } = await createdThenCollided();
    expect(await resolveIdTaken(deps(), cardId, "nuke")).toMatchObject({ ok: false });
    expect([...(await idTakenCards(db))]).toEqual([cardId]);
  });
});

describe("fix round 1（Task 4）：「重新建一张」不丢留下的那份", () => {
  const url = "https://example.com/post/9";

  it("同一网址已有卡、它已经有草稿：留下的那份接在草稿后面（分隔线），图也并进去；之后才扔掉留下的那份", async () => {
    const made = await createCard(deps(), { url, title: "另一台", text: "另一台的笔记", images: [] });
    if (!made.ok) throw new Error("建卡失败");
    const cardId = made.cardId;
    await putDraft(db, { cardId, text: "我写了一半", baseText: "另一台的笔记", baseSha: null, pendingImages: [], updatedAt: NOW });
    await setKv(db, "idTakenDrafts", {
      "n-old": { title: "旧", kind: "web", url, text: "留下的那份", images: [{ path: "assets/ab.png", base64: "QUJD" }], at: 1 },
    });
    expect(await resolveIdTaken(deps(NOW + 30), "n-old", "recreate")).toEqual({ ok: true });
    const draft = await getDraft(db, cardId);
    expect(draft?.text).toBe("我写了一半\n\n---\n\n留下的那份");
    expect(draft?.baseText).toBe("另一台的笔记");
    expect(draft?.pendingImages).toEqual([{ path: `cards/${cardId}/assets/ab.png`, base64: "QUJD" }]);
    expect(await idTakenDrafts(db)).toEqual({});
  });

  it("同一网址已有卡、没有草稿：草稿 = 它现在的正文 + 分隔线 + 留下的那份（不盖掉另一台写的）", async () => {
    const made = await createCard(deps(), { url, title: "另一台", text: "另一台的笔记", images: [] });
    if (!made.ok) throw new Error("建卡失败");
    await setKv(db, "idTakenDrafts", { "n-old": { title: "旧", kind: "web", url, text: "留下的那份", images: [], at: 1 } });
    expect(await resolveIdTaken(deps(NOW + 30), "n-old", "recreate")).toEqual({ ok: true });
    expect((await getDraft(db, made.cardId))?.text).toBe("另一台的笔记\n\n---\n\n留下的那份");
    expect(await idTakenDrafts(db)).toEqual({});
  });
});
