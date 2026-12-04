// tests/platforms/searchNoFetch.test.ts
//
// 「今天」搜索框的请求（spec 2026-12-03-kerno-generic-ui §4；记忆 never-risk-rate-limits，用户硬规则）。
// 跑**真的** background/index.ts（tickHarness），请求在全局 fetch 这一层记：LeetCode / GitHub 任何一条都算。
//
// 搜索本身只读本机、不等网络；清单缺了 / 过了 7 天时在后面踢一下**同一个** ensureCatalog（Task 7 fix round 1），
// 请求数和子项目 3 之前一样：7 天最多一个，失败后 24 小时零个，LeetCode 关着零个 —— 不随敲键次数涨。
import { afterEach, expect, it } from "vitest";
import { setKv, putLibrary, type LibraryEntry } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import { cardIdFor } from "../../src/domain/paths.js";
import { LC_KV } from "../../src/platforms/leetcode/keys.js";
import { NOW, startBackground, stopBackground, type LcScript, type TickHarness } from "./tickHarness.js";

const POLICY = { schemaVersion: 1 as const, policyVersion: "pol-search", createdAt: 1, ...defaultPolicyParams("UTC") };
const DAY = 86_400;
const KEYS = ["t", "tw", "two", "1", "1004", "array", "https://leetcode.com/problems/two-sum/", "tw", "t", "two s"];

const card = (problemId: number, slug: string, title: string): LibraryEntry => ({
  kind: "leetcode", lc: { problemId, slug }, cardId: cardIdFor(problemId, slug), path: `cards/${cardIdFor(problemId, slug)}/meta.json`,
  blobSha: "a", title, source: { url: `https://leetcode.com/problems/${slug}/`, platform: "leetcode" },
  attrs: {}, tags: ["array"], createdAt: null, updatedAt: null, lastCompletedAt: 1,
  schedule: { method: "interval", state: "scheduled", stage: 1, dueAt: "2026-12-30", lastCompletedAt: null,
    timezone: "UTC", policyVersion: "p", projectionVersion: 1 },
});

afterEach(() => stopBackground());

/** 子项目 3 之前搜索会去拉清单的那种状态：LeetCode 开着、登录 ok、有卡缺难度 */
async function start(opts: { catalogAge?: number; enabled?: boolean; failWith?: LcScript["failWith"] } = {}): Promise<TickHarness> {
  return startBackground({
    lc: { login: "signedIn", submissions: [], details: {}, failWith: opts.failWith },
    repo: {},
    seed: async (d, head) => {
      await setKv(d, "policy", POLICY);
      await setKv(d, "syncedHead", head);
      await setKv(d, "lc:firstRunDone", true);
      await setKv(d, "lc:loginState", "ok");
      if (opts.enabled === false) await setKv(d, LC_KV.enabled, false);
      if (opts.catalogAge !== undefined) {
        await setKv(d, LC_KV.catalog, {
          fetchedAt: NOW - opts.catalogAge,
          items: [{ id: 1, slug: "two-sum", title: "Two Sum", difficulty: "Easy", paidOnly: false }],
        });
      }
      await putLibrary(d, [card(1, "two-sum", "Two Sum")]);
    },
  });
}

/** 打一遍 KEYS，每敲一下等后台跑空（踢出去的那一下也跑完、记进 log） */
async function type(h: TickHarness): Promise<Array<{ note: string | null }>> {
  const out: Array<{ note: string | null }> = [];
  for (const q of KEYS) {
    const r = (await h.message({ v: 1, type: "searchProblems", q })) as { kind: string; note: string | null };
    expect(r.kind).toBe("searchResults");
    out.push(r);
  }
  return out;
}

const lcRequests = (h: TickHarness) => h.log.filter((l) => l.startsWith("lc.") || l.startsWith("gh.") || l.startsWith("UNHANDLED"));

it("清单新鲜（7 天内）：敲多少下都零请求", async () => {
  const h = await start({ catalogAge: 6 * DAY });
  const rs = await type(h);
  expect(rs.every((r) => r.note === null)).toBe(true);
  expect(lcRequests(h)).toEqual([]);
});

it("没有清单：7 天里每天敲一遍，总共最多一个清单请求；拉到之后就用上", async () => {
  const h = await start();
  const first = await type(h);
  // 搜索不等网络；后台那一下拉完，后面几下就是清单在了（没有「只搜了你的卡」那句）
  expect(first.at(-1)!.note).toBeNull();
  for (let day = 1; day < 7; day++) {
    h.advance(DAY - 60);
    await type(h);
  }
  expect(lcRequests(h)).toEqual(["lc.catalog()"]);
});

it("清单过了 7 天：踢一次刷新，之后又是 7 天零请求", async () => {
  const h = await start({ catalogAge: 8 * DAY });
  await type(h);
  expect(lcRequests(h)).toEqual(["lc.catalog()"]);
  h.advance(6 * DAY);
  await type(h);
  expect(lcRequests(h)).toEqual(["lc.catalog()"]);
});

it("拉失败之后 24 小时零请求；过了 24 小时才再试一次", async () => {
  const h = await start({ failWith: (label) => (label === "lc.catalog()" ? 429 : null) });
  await type(h);
  expect(lcRequests(h)).toEqual(["lc.catalog()"]);
  // 23 个钟头里每个钟头敲一遍
  for (let hour = 1; hour < 24; hour++) {
    h.advance(3600 - 60);
    await type(h);
  }
  expect(lcRequests(h)).toEqual(["lc.catalog()"]);
  h.advance(2 * 3600);
  await type(h);
  expect(lcRequests(h)).toEqual(["lc.catalog()", "lc.catalog()"]);
});

it("LeetCode 关着：没有清单也零请求（之前是 offline）", async () => {
  const h = await start({ enabled: false });
  const rs = await type(h);
  expect(rs.every((r) => r.note !== null)).toBe(true);
  expect(lcRequests(h)).toEqual([]);
});

it("空查询不踢", async () => {
  const h = await start();
  for (const q of ["", " ", "   "]) await h.message({ v: 1, type: "searchProblems", q });
  expect(lcRequests(h)).toEqual([]);
});
