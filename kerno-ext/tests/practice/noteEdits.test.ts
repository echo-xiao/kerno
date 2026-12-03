import { describe, expect, it } from "vitest";
import { detectNoteEdits, type NoteEditInput } from "../../src/practice/noteEdits.js";
import { planCommit, requiredPaths } from "../../src/sync/commitPlan.js";
import { decodeMeta, encodeMeta } from "../../src/domain/metaCodec.js";
import type { LibraryEntry } from "../../src/store/db.js";
import type { Schedule } from "../../src/domain/types.js";

const DAY = 86_400;
const NOW = Math.floor(Date.UTC(2026, 11, 10, 12) / 1000); // 2026-12-10 UTC
const sched = (over: Partial<Schedule> = {}): Schedule => ({
  method: "interval", state: "scheduled", stage: 1, dueAt: "2026-12-05", lastCompletedAt: 1,
  timezone: "UTC", policyVersion: "p", projectionVersion: 1, ...over,
});
const note = (over: Partial<LibraryEntry> = {}): LibraryEntry => ({
  cardId: "n-1", problemId: null, platform: "note", url: null, cardSha: "old",
  path: "cards/n-1/meta.json", blobSha: "m", slug: "", title: "堆模板", difficulty: null,
  techniques: null, companies: null, lastAcceptedAt: null, schedule: sched(), ...over,
});
const input = (over: Partial<NoteEditInput> = {}): NoteEditInput => ({
  tree: [{ path: "cards/n-1/card.md", sha: "new" }],
  library: [note()],
  reviewPlatforms: ["leetcode", "note"],
  lastSyncedAt: NOW - DAY, // 上次同步 12-09，已过 12-05 的到期日
  now: NOW,
  policy: { intervals: [1, 3, 7, 14], timezone: "UTC", policyVersion: "p" },
  advancedOn: () => null,
  writerId: "w",
  newEventId: () => "evt-1",
  ...over,
});

describe("笔记改动 = 完成（spec any-content §3、§6）", () => {
  it("到期后在别处改了 → 完成一次：升一级、从今天起排、事件带 cardSha", () => {
    const [e] = detectNoteEdits(input());
    expect(e).toMatchObject({ kind: "noteEdited", cardId: "n-1", cardSha: "new", updatedAt: NOW });
    expect(e!.schedule).toMatchObject({ stage: 2, dueAt: "2026-12-17", lastCompletedAt: NOW });
    expect(e!.event).toMatchObject({ cardId: "n-1", externalId: "new", type: "ReviewCompleted", activityDay: "2026-12-10" });
    expect(e!.event!.problemId).toBeUndefined();
  });

  it("没改（sha 一样）/ 不是笔记 / 树里没有 card.md → 什么都不出", () => {
    expect(detectNoteEdits(input({ tree: [{ path: "cards/n-1/card.md", sha: "old" }] }))).toEqual([]);
    expect(detectNoteEdits(input({ library: [note({ platform: "leetcode", problemId: 1 })] }))).toEqual([]);
    expect(detectNoteEdits(input({ tree: [] }))).toEqual([]);
  });

  it("从没记过 cardSha：只记基准，不算完成（不然第一次同步全体笔记都被算成复习过）", () => {
    const [e] = detectNoteEdits(input({ library: [note({ cardSha: null, updatedAt: 5 })] }));
    expect(e).toMatchObject({ cardSha: "new", updatedAt: 5, schedule: null, event: null });
  });

  it("上次同步时还没到期 → 分不清改在到期前后，只推 updatedAt", () => {
    const [e] = detectNoteEdits(input({ lastSyncedAt: Math.floor(Date.UTC(2026, 11, 4) / 1000) }));
    expect(e).toMatchObject({ updatedAt: NOW, schedule: null, event: null });
    expect(detectNoteEdits(input({ lastSyncedAt: null }))[0]!.event).toBeNull();
  });

  it("待开始池里的改了 → 完成（第一次完成不看到期）", () => {
    const [e] = detectNoteEdits(input({ library: [note({ schedule: sched({ state: "waitingForFirstReview", stage: null, dueAt: null }) })], lastSyncedAt: null }));
    expect(e!.schedule).toMatchObject({ stage: 1, dueAt: "2026-12-13" });
  });

  it("来源没勾 / 跳过 / 今天已经推进过 → 只推 updatedAt", () => {
    expect(detectNoteEdits(input({ reviewPlatforms: ["leetcode"] }))[0]!.event).toBeNull();
    expect(detectNoteEdits(input({ library: [note({ skip: true })] }))[0]!.event).toBeNull();
    expect(detectNoteEdits(input({ advancedOn: () => "2026-12-10" }))[0]!.event).toBeNull();
  });
});

describe("noteEdited 写进仓库", () => {
  const meta = { schemaVersion: 3, cardId: "n-1", kind: "note", title: "堆模板", source: { platform: "note" }, cardSha: "old", updatedAt: 1, tags: ["堆"], schedule: sched() };
  const [edit] = detectNoteEdits(input());
  const plan = (cardSha: string) =>
    planCommit({
      ops: [edit!],
      existing: { "cards/n-1/meta.json": JSON.stringify({ ...meta, cardSha }), "reviews/2026-12.jsonl": null },
      writerId: "w", opId: "op", timezone: "UTC", today: "2026-12-10",
    });

  it("要读 meta 和当月 reviews", () => {
    expect(requiredPaths([edit!], "UTC").sort()).toEqual(["cards/n-1/meta.json", "reviews/2026-12.jsonl"]);
  });

  it("写 cardSha / updatedAt / schedule + 一条完成；meta 仍是笔记的形状（没有 leetcode 块）", () => {
    const { files } = plan("old");
    const written = JSON.parse(files.find((f) => f.path === "cards/n-1/meta.json")!.content);
    expect(written).toMatchObject({ cardId: "n-1", kind: "note", cardSha: "new", updatedAt: NOW, source: { platform: "note" }, tags: ["堆"] });
    expect(written.leetcode).toBeUndefined();
    expect(written.schedule.stage).toBe(2);
    expect(files.find((f) => f.path === "reviews/2026-12.jsonl")!.content).toContain('"externalId":"new"');
  });

  it("远端已经是这一版（另一台电脑先记了）→ 一个字不写", () => {
    expect(plan("new").files.filter((f) => f.path.startsWith("cards/") || f.path.startsWith("reviews/"))).toEqual([]);
  });

  it("encodeMeta 不把笔记改成 LeetCode 题", () => {
    const back = encodeMeta(decodeMeta(JSON.stringify(meta))!);
    expect(back).toMatchObject({ cardId: "n-1", kind: "note", title: "堆模板", tags: ["堆"] });
    expect(back.leetcode).toBeUndefined();
  });
});

describe("自动升级推算过的，借修改写实", () => {
  it("没算完成的修改：schedule 带上推算结果", () => {
    const projected = sched({ stage: 2, dueAt: "2026-12-20" });
    const [e] = detectNoteEdits(input({ library: [note({ schedule: projected, metaSchedule: sched() })] }));
    expect(e).toMatchObject({ event: null, schedule: { stage: 2, dueAt: "2026-12-20" } });
  });
});
