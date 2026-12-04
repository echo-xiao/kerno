// tests/platforms/importNotes.test.ts
//
// 导入看不出题号的笔记（spec 2026-12-03-kerno-onboarding-import-daily §4.2 / §6）：跑真的 background/index.ts。
// 120 篇 → 一批 50 张 = 一条 outbox = 一个 commit → 3 个 commit；一个 LeetCode 请求都不发；不记完成。
import { afterEach, expect, it } from "vitest";
import { allLibrary, setKv } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import { startBackground, stopBackground } from "./tickHarness.js";

const POLICY = { schemaVersion: 1 as const, policyVersion: "pol-import", createdAt: 1, ...defaultPolicyParams("UTC") };

afterEach(() => stopBackground());

it("导入 120 篇无题号笔记：3 条 outbox、3 个 commit、零 LeetCode 请求、不记完成事件", async () => {
  const h = await startBackground({
    lc: { login: "signedIn", submissions: [], details: {} },
    repo: {},
    seed: async (d, head) => {
      await setKv(d, "policy", POLICY);
      await setKv(d, "syncedHead", head);
    },
  });
  const files = Array.from({ length: 120 }, (_, i) => ({ fileName: `note-${i}.md`, text: `# 旧笔记 ${i}\n\n正文 ${i}\n` }));
  const res = await h.post({ v: 1, type: "importRecaps", files });
  expect(res).toEqual({ kind: "importResult", imported: 0, notes: 120, queued: 0, skipped: 0 });
  // 推之前：outbox 正好 3 条（50 / 50 / 20）
  expect(await h.db.count("outbox")).toBe(3);
  await h.drain();

  expect(h.log.filter((l) => l === "gh.POST /git/commits")).toHaveLength(3);
  expect(h.log.filter((l) => l.startsWith("lc."))).toEqual([]);
  expect(await h.db.getAll("events")).toEqual([]);
  const cards = [...h.repoFiles().keys()].filter((p) => p.endsWith("/card.md"));
  expect(cards).toHaveLength(120);
  expect(h.repoFiles().get(cards.find((p) => p.includes("旧笔记-7/"))!)).toBe("正文 7\n");
  expect((await allLibrary(h.db)).filter((e) => e.kind === "note")).toHaveLength(120);

  // 同一份再导一次：本机已有同标题的笔记卡 → 全跳过，不排 outbox、不再 commit
  const again = await h.post({ v: 1, type: "importRecaps", files });
  expect(again).toEqual({ kind: "importResult", imported: 0, notes: 0, queued: 0, skipped: 120 });
  await h.drain();
  expect(h.log.filter((l) => l === "gh.POST /git/commits")).toHaveLength(3);
});

it("50 篇只有标题的笔记：card.md 留标题那一行，一次 blob POST 都不用（≤ 1）", async () => {
  const h = await startBackground({
    lc: { login: "signedIn", submissions: [], details: {} },
    repo: {},
    seed: async (d, head) => {
      await setKv(d, "policy", POLICY);
      await setKv(d, "syncedHead", head);
    },
  });
  const files = Array.from({ length: 50 }, (_, i) => ({ fileName: `t-${i}.md`, text: `# 只有标题 ${i}\n` }));
  const res = await h.post({ v: 1, type: "importRecaps", files });
  expect(res).toEqual({ kind: "importResult", imported: 0, notes: 50, queued: 0, skipped: 0 });
  await h.drain();
  expect(h.log.filter((l) => l === "gh.POST /git/blobs").length).toBeLessThanOrEqual(1);
  expect(h.log.filter((l) => l === "gh.POST /git/commits")).toHaveLength(1);
  const cards = [...h.repoFiles()].filter(([p]) => p.endsWith("/card.md"));
  expect(cards).toHaveLength(50);
  // 字不丢：标题那一行就是 card.md
  expect(cards.find(([p]) => p.includes("只有标题-7/"))?.[1]).toBe("# 只有标题 7\n");
});

it("导入推完之后再同步一次：不记 noteEdited、不再 commit、导入的卡 meta 不重读", async () => {
  const h = await startBackground({
    lc: { login: "signedIn", submissions: [], details: {} },
    repo: {},
    seed: async (d, head) => {
      await setKv(d, "policy", POLICY);
      await setKv(d, "syncedHead", head);
      // 今天的计划已经有了（题库原来是空的话，导进第一张卡会让这一轮头一次排计划、推一个 commit —— 那不是导入带来的）
      await setKv(d, "dailyPlan", { schemaVersion: 1, planId: "plan-2026-11-29", revision: 1, versionRef: "plans/versions/plan-2026-11-29/1.json", date: "2026-11-29", timezone: "UTC", items: [] });
    },
  });
  // 先跑一轮：第一轮的 coverage 那个 commit 先推掉，后面只看导入带来的
  await h.fire("retry");
  const base = h.log.filter((l) => l === "gh.POST /git/commits").length;
  const files = Array.from({ length: 30 }, (_, i) => ({ fileName: `n-${i}.md`, text: `# 笔记 ${i}\n\n正文 ${i}\n` }));
  await h.post({ v: 1, type: "importRecaps", files });
  await h.drain();
  expect(h.log.filter((l) => l === "gh.POST /git/commits")).toHaveLength(base + 1);
  // 推上去的 meta.json 的 blob sha 已回填：下一次同步不用为它们读 meta
  // 回填在推完之后、不发请求（drain 看的是请求日志，等它落盘）
  const filled = async () => (await allLibrary(h.db)).filter((e) => e.kind === "note" && e.blobSha !== "").length;
  for (let i = 0; i < 5000 && (await filled()) < 30; i++) await new Promise((r) => setImmediate(r));
  expect(await filled()).toBe(30);

  const n = h.log.length;
  await h.fire("retry");
  const after = h.log.slice(n);
  expect(after.filter((l) => l === "gh.POST /git/commits")).toEqual([]);
  expect(after.filter((l) => l === "gh.POST graphql")).toEqual([]);
  expect(await h.db.getAll("events")).toEqual([]);
  const ops = (await h.db.getAll("outbox")).flatMap((e) => e.ops.map((o) => o.kind));
  expect(ops).not.toContain("noteEdited");
});
