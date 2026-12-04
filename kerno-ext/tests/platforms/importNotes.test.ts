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
