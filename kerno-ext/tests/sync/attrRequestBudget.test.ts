/**
 * 请求预算（spec 2026-12-03 §7）：删一个 300 张卡都有的值 = 一个 commit、总请求 ≤ 10。
 * 用真的 gitClient + libraryClient，只把 fetch 换成计数的假网络。
 */
import { describe, expect, it } from "vitest";
import { makeGitClient } from "../../src/sync/gitClient.js";
import { makeLibraryClient } from "../../src/library/client.js";
import { flushOne } from "../../src/sync/outbox.js";
import { openDb } from "../../src/store/db.js";
import type { OutboxEntry } from "../../src/store/db.js";

const N = 300;
const meta = (i: number) => JSON.stringify({ schemaVersion: 4, cardId: `n-${i}`, kind: "note", title: `t${i}`, tags: [], groups: { 课程: ["书"] },
  schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 } });

describe("属性改动的请求预算", () => {
  it("300 张卡一批：一个 commit，≤ 10 个请求，一个 /git/blobs 都不读", async () => {
    const calls: string[] = [];
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url.replace(/^https:\/\/api\.github\.com/, "")}`);
      if (url.endsWith("/graphql")) {
        const q = JSON.parse(String(init!.body)).query as string;
        const hits = [...q.matchAll(/(f\d+): object\(expression: "base:cards\/n-(\d+)\/meta\.json"\)/g)];
        return json({ data: { repository: Object.fromEntries(hits.map(([, alias, i]) => [alias, { text: meta(Number(i)), isTruncated: false }])) } });
      }
      if (url.includes("/git/ref/heads/")) return json({ object: { sha: "base" } });
      if (url.includes("/git/commits/base")) return json({ tree: { sha: "t0" } });
      if (url.includes("/git/trees/t0")) {
        return json({ truncated: false, tree: Array.from({ length: N }, (_, i) => ({ path: `cards/n-${i}/meta.json`, type: "blob", sha: `b${i}` })) });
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

    const db = await openDb(`budget-${Math.random()}`);
    const entry: OutboxEntry = {
      opId: "op-1", seq: 1, writerId: "w", status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, createdAt: 1,
      ops: [{ kind: "attrEdit", edits: Array.from({ length: N }, (_, i) => ({ cardId: `n-${i}`, group: "课程", add: [], remove: ["书"] })) }],
    };
    await db.put("outbox", entry);
    expect(await flushOne({ db, git, now: () => 1, timezone: "UTC", today: "2026-12-03" }, entry)).toBe("synced");

    expect(calls.filter((c) => c.startsWith("POST") && c.endsWith("/git/commits"))).toHaveLength(1);
    expect(calls.filter((c) => c.includes("/git/blobs"))).toHaveLength(0);
    // ref、commit→树、树、批量读 3、建树、建 commit、改 ref
    expect(calls.length).toBeLessThanOrEqual(9);
  });
});
