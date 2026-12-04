// tests/platforms/searchNoFetch.test.ts
//
// 「今天」搜索框一个请求都不发（spec 2026-12-03-kerno-generic-ui §4；记忆 never-risk-rate-limits，用户硬规则）。
// 跑**真的** background/index.ts（tickHarness），请求在全局 fetch 这一层记：LeetCode / GitHub 任何一条都算。
// 摆的是子项目 3 之前搜索会去拉清单的那种状态 —— 本机没有题目清单、LeetCode 开着、登录 ok、有卡缺难度。
import { afterEach, expect, it } from "vitest";
import { setKv, putLibrary, type LibraryEntry } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import { cardIdFor } from "../../src/domain/paths.js";
import { LC_KV } from "../../src/platforms/leetcode/keys.js";
import { NOW, startBackground, stopBackground } from "./tickHarness.js";

const POLICY = { schemaVersion: 1 as const, policyVersion: "pol-search", createdAt: 1, ...defaultPolicyParams("UTC") };

const card = (problemId: number, slug: string, title: string): LibraryEntry => ({
  kind: "leetcode", lc: { problemId, slug }, cardId: cardIdFor(problemId, slug), path: `cards/${cardIdFor(problemId, slug)}/meta.json`,
  blobSha: "a", title, source: { url: `https://leetcode.com/problems/${slug}/`, platform: "leetcode" },
  attrs: {}, tags: ["array"], createdAt: null, updatedAt: null, lastCompletedAt: 1,
  schedule: { method: "interval", state: "scheduled", stage: 1, dueAt: "2026-12-30", lastCompletedAt: null,
    timezone: "UTC", policyVersion: "p", projectionVersion: 1 },
});

afterEach(() => stopBackground());

it("搜索：没有清单、清单过期都不拉；零 LeetCode / GitHub 请求", async () => {
  const h = await startBackground({
    lc: { login: "signedIn", submissions: [], details: {} },
    repo: {},
    seed: async (d, head) => {
      await setKv(d, "policy", POLICY);
      await setKv(d, "syncedHead", head);
      await setKv(d, "lc:firstRunDone", true);
      await setKv(d, "lc:loginState", "ok");
      await putLibrary(d, [card(1, "two-sum", "Two Sum")]);
    },
  });
  for (const q of ["t", "tw", "two", "1", "1004", "array", "https://leetcode.com/problems/two-sum/"]) {
    const r = (await h.message({ v: 1, type: "searchProblems", q })) as { kind: string; note: string | null };
    expect(r.kind).toBe("searchResults");
    expect(r.note).not.toBeNull(); // 没有清单：只搜了本机卡
  }
  // 清单在、但早就过了 7 天：搜索也不刷新它
  await setKv(h.db, LC_KV.catalog, { fetchedAt: NOW - 86_400 * 30, items: [{ id: 1, slug: "two-sum", title: "Two Sum", difficulty: "Easy", paidOnly: false }] });
  const r = (await h.message({ v: 1, type: "searchProblems", q: "two" })) as { results: unknown[]; note: string | null };
  expect(r.note).toBeNull();
  expect(r.results).toHaveLength(1);
  expect(h.log).toEqual([]);
});
