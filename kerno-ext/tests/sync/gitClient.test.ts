import { describe, expect, it, vi } from "vitest";
import { GitError, makeGitClient } from "../../src/sync/gitClient.js";

type Route = { status: number; body: unknown; headers?: Record<string, string> };

function routed(routes: Record<string, Route | Route[]>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, init: init ?? {} });
    const key = Object.keys(routes).find((k) => u.includes(k));
    if (!key) throw new Error(`没有为 ${u} 准备响应`);
    const r = routes[key]!;
    const one = Array.isArray(r) ? (r.shift() as Route) : r;
    return new Response(JSON.stringify(one.body), {
      status: one.status,
      headers: { "content-type": "application/json", ...(one.headers ?? {}) },
    });
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

const cfg = (impl: typeof fetch) => ({
  owner: "echo-xiao",
  repo: "kerno-data",
  branch: "main",
  token: async () => "tok",
  fetchImpl: impl,
});

describe("getHead", () => {
  it("读分支 ref 的 commit sha", async () => {
    const { impl } = routed({ "git/ref/heads/main": { status: 200, body: { object: { sha: "base1" } } } });
    expect(await makeGitClient(cfg(impl)).getHead()).toBe("base1");
  });

  it("空仓库没有 HEAD：404 要能分辨出来", async () => {
    const { impl } = routed({ "git/ref/heads/main": { status: 404, body: { message: "Not Found" } } });
    await expect(makeGitClient(cfg(impl)).getHead()).rejects.toMatchObject({ kind: "notFound" });
  });

  it("带上 Authorization 和 API 版本头", async () => {
    const { impl, calls } = routed({ "git/ref/heads/main": { status: 200, body: { object: { sha: "x" } } } });
    await makeGitClient(cfg(impl)).getHead();
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer tok");
    expect(headers["X-GitHub-Api-Version"]).toBe("2022-11-28");
  });
});

describe("readPaths", () => {
  it("用一次 recursive tree 加按需 blob，缺的路径返回 null", async () => {
    const { impl } = routed({
      "git/commits/base1": { status: 200, body: { tree: { sha: "t1" } } },
      "git/trees/t1": {
        status: 200,
        body: { truncated: false, tree: [{ path: "journey.json", type: "blob", sha: "b1" }] },
      },
      "git/blobs/b1": { status: 200, body: { encoding: "base64", content: btoa('{"a":1}') } },
    });
    const got = await makeGitClient(cfg(impl)).readPaths("base1", ["journey.json", "missing.json"]);
    expect(got["journey.json"]).toBe('{"a":1}');
    expect(got["missing.json"]).toBeNull();
  });

  it("同一个 commit 的 tree 只取一次 —— 一轮采集里会逐题读 meta，每题重拉一遍 1700 条的树是灾难", async () => {
    const { impl, calls } = routed({
      "git/commits/base1": { status: 200, body: { tree: { sha: "t1" } } },
      "git/trees/t1": {
        status: 200,
        body: {
          truncated: false,
          tree: [
            { path: "a.json", type: "blob", sha: "b1" },
            { path: "b.json", type: "blob", sha: "b2" },
          ],
        },
      },
      "git/blobs/b1": { status: 200, body: { encoding: "base64", content: btoa("1") } },
      "git/blobs/b2": { status: 200, body: { encoding: "base64", content: btoa("2") } },
    });
    const git = makeGitClient(cfg(impl));
    await git.readPaths("base1", ["a.json"]);
    await git.readPaths("base1", ["b.json"]);
    expect(calls.filter((c) => c.url.includes("git/trees/")).length).toBe(1);
    expect(calls.filter((c) => c.url.includes("git/blobs/")).length).toBe(2);
  });

  it("tree 被截断时报错，不把残缺的树当完整索引", async () => {
    const { impl } = routed({
      "git/commits/base1": { status: 200, body: { tree: { sha: "t1" } } },
      "git/trees/t1": { status: 200, body: { truncated: true, tree: [] } },
    });
    await expect(makeGitClient(cfg(impl)).readPaths("base1", ["journey.json"])).rejects.toThrow(
      /truncated/i,
    );
  });
});

describe("createCommit", () => {
  it("blob → tree（带 base_tree）→ commit 三步", async () => {
    const { impl, calls } = routed({
      "git/blobs": { status: 201, body: { sha: "nb1" } },
      "git/commits/base1": { status: 200, body: { tree: { sha: "t1" } } },
      "git/trees": { status: 201, body: { sha: "nt1" } },
      "git/commits": [{ status: 201, body: { sha: "nc1" } }],
    });
    const sha = await makeGitClient(cfg(impl)).createCommit({
      baseSha: "base1",
      files: [{ path: "journey.json", content: "{}" }],
      message: "kerno: x\n\nKerno-Op-Id: op-1\n",
    });
    expect(sha).toBe("nc1");
    const treeCall = calls.find((c) => c.url.endsWith("/git/trees"))!;
    const treeBody = JSON.parse(treeCall.init.body as string);
    // base_tree 是「无关文件照样留着」的全部机制
    expect(treeBody.base_tree).toBe("t1");
    expect(treeBody.tree[0]).toMatchObject({
      path: "journey.json",
      mode: "100644",
      type: "blob",
      sha: "nb1",
    });
  });
});

describe("updateRef", () => {
  it("force 永远是 false", async () => {
    const { impl, calls } = routed({ "git/refs/heads/main": { status: 200, body: {} } });
    await makeGitClient(cfg(impl)).updateRef("nc1");
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body).toEqual({ sha: "nc1", force: false });
  });

  it("base 过期：422 not a fast forward → notFastForward", async () => {
    const { impl } = routed({
      "git/refs/heads/main": { status: 422, body: { message: "Update is not a fast forward" } },
    });
    await expect(makeGitClient(cfg(impl)).updateRef("nc1")).rejects.toMatchObject({
      kind: "notFastForward",
    });
  });
});

describe("错误形状分叉", () => {
  const cases: [number, unknown, string, Record<string, string>?][] = [
    [401, { message: "Bad credentials" }, "auth"],
    [403, { message: "Resource not accessible by integration" }, "forbidden"],
    [403, { message: "API rate limit exceeded" }, "rateLimited", { "x-ratelimit-remaining": "0" }],
    [429, { message: "Too many requests" }, "rateLimited"],
    [404, { message: "Not Found" }, "notFound"],
    [500, { message: "oops" }, "other"],
  ];

  for (const [status, body, kind, headers] of cases) {
    it(`${status} → ${kind}`, async () => {
      const { impl } = routed({ "git/ref/heads/main": { status, body, headers } });
      await expect(makeGitClient(cfg(impl)).getHead()).rejects.toMatchObject({ kind });
    });
  }

  it("网络抛错 → network", async () => {
    const impl = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    await expect(makeGitClient(cfg(impl)).getHead()).rejects.toMatchObject({ kind: "network" });
  });

  it("GitError 带得上状态码", async () => {
    const { impl } = routed({ "git/ref/heads/main": { status: 404, body: {} } });
    const err = await makeGitClient(cfg(impl))
      .getHead()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitError);
    expect((err as GitError).status).toBe(404);
  });
});

describe("findCommitByOpId", () => {
  it("在最近的提交里找 Kerno-Op-Id —— 响应丢失后用它确认", async () => {
    const { impl } = routed({
      "/commits?": {
        status: 200,
        body: [
          { sha: "c2", commit: { message: "kerno: y\n\nKerno-Op-Id: op-2\n" } },
          { sha: "c1", commit: { message: "kerno: x\n\nKerno-Op-Id: op-1\n" } },
        ],
      },
    });
    const git = makeGitClient(cfg(impl));
    expect(await git.findCommitByOpId("op-1")).toBe("c1");
    expect(await git.findCommitByOpId("op-9")).toBeNull();
  });
});
