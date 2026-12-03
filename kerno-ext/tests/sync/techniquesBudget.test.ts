/** 题型回填的请求预算：180 张卡的一个 attrEdit 条目 = 一个 commit、≤ 9 个请求 */
import { describe, expect, it } from "vitest";
import { makeGitClient } from "../../src/sync/gitClient.js";
import { makeLibraryClient } from "../../src/library/client.js";
import { flushOne } from "../../src/sync/outbox.js";
import { openDb } from "../../src/store/db.js";
import type { OutboxEntry } from "../../src/store/db.js";

const N = 180;
const meta = (i: number) => JSON.stringify({
  schemaVersion: 3, cardId: `lc-${i}`, kind: "leetcode", title: `t${i}`, tags: [],
  leetcode: { problemId: i, slug: `s${i}`, difficulty: "Easy", techniques: null, companies: [], firstAcceptedAt: 1, lastAcceptedAt: 1 },
  schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 },
});

describe("题型回填的请求预算", () => {
  it("180 张卡一批：一个 commit，≤ 9 个请求", async () => {
    const calls: string[] = [];
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url.replace(/^https:\/\/api\.github\.com/, "")}`);
      if (url.endsWith("/graphql")) {
        const q = JSON.parse(String(init!.body)).query as string;
        const hits = [...q.matchAll(/(f\d+): object\(expression: "base:cards\/lc-(\d+)\/meta\.json"\)/g)];
        return json({ data: { repository: Object.fromEntries(hits.map(([, alias, i]) => [alias, { text: meta(Number(i)), isTruncated: false }])) } });
      }
      if (url.includes("/git/ref/heads/")) return json({ object: { sha: "base" } });
      if (url.includes("/git/commits/base")) return json({ tree: { sha: "t0" } });
      if (url.includes("/git/trees/t0")) {
        return json({ truncated: false, tree: Array.from({ length: N }, (_, i) => ({ path: `cards/lc-${i}/meta.json`, type: "blob", sha: `b${i}` })) });
      }
      if (method === "POST" && url.endsWith("/git/trees")) return json({ sha: "t1" });
      if (method === "POST" && url.endsWith("/git/commits")) return json({ sha: "c1" });
      if (method === "PATCH") return json({});
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const repo = async () => ({ owner: "o", repo: "r", branch: "main" });
    const token = async () => "t";
    const lib = makeLibraryClient({ repo, token, fetchImpl });
    const git = makeGitClient({ repo, token, fetchImpl, readBatch: (sha, paths) => lib.readMetas(sha, paths) });

    const db = await openDb(`tbudget-${Math.random()}`);
    const entry: OutboxEntry = {
      opId: "op-1", seq: 1, writerId: "w", status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: 1,
      ops: [{ kind: "attrEdit", edits: Array.from({ length: N }, (_, i) => ({ cardId: `lc-${i}`, group: "题型", add: ["数组"], remove: [] })) }],
    };
    await db.put("outbox", entry);
    expect(await flushOne({ db, git, now: () => 1, timezone: "UTC", today: "2026-12-03" }, entry)).toBe("synced");
    expect(calls.filter((c) => c.startsWith("POST") && c.endsWith("/git/commits"))).toHaveLength(1);
    expect(calls.length).toBeLessThanOrEqual(9);
  });
});
