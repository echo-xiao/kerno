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
    // 304 是「空体状态」：Response 构造器带体会直接抛
    return new Response(one.status === 304 ? null : JSON.stringify(one.body), {
      status: one.status,
      headers: { "content-type": "application/json", ...(one.headers ?? {}) },
    });
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

const cfg = (impl: typeof fetch) => ({
  repo: async () => ({ owner: "echo-xiao", repo: "kerno-data", branch: "main" }),
  token: async () => "tok",
  fetchImpl: impl,
});

describe("仓库由 provider 给（2026-12-01 起不再写死在 CONFIG 里）", () => {
  it("请求 URL 用 provider 给的 owner/repo，getHead 读它给的分支", async () => {
    const { impl, calls } = routed({ "git/ref/heads/dev": { status: 200, body: { object: { sha: "d1" } } } });
    const git = makeGitClient({
      repo: async () => ({ owner: "a", repo: "b", branch: "dev" }),
      token: async () => "tok",
      fetchImpl: impl,
    });
    expect(await git.getHead()).toBe("d1");
    expect(calls[0]!.url).toContain("/repos/a/b/git/ref/heads/dev");
  });

  it("401 → 先告诉 onUnauthorized（授权失效要落盘），再照样抛 auth", async () => {
    const { impl } = routed({ "git/ref/heads/main": { status: 401, body: { message: "Bad credentials" } } });
    const onUnauthorized = vi.fn(async () => {});
    const git = makeGitClient({ ...cfg(impl), onUnauthorized });
    await expect(git.getHead()).rejects.toMatchObject({ kind: "auth" });
    await expect(git.headIfChanged(null)).rejects.toMatchObject({ kind: "auth" });
    expect(onUnauthorized).toHaveBeenCalledTimes(2);
  });

  it("onUnauthorized 自己出错 → 不吞掉原来那个 401", async () => {
    const { impl } = routed({ "git/ref/heads/main": { status: 401, body: {} } });
    const git = makeGitClient({
      ...cfg(impl),
      onUnauthorized: async () => {
        throw new Error("boom");
      },
    });
    await expect(git.getHead()).rejects.toMatchObject({ kind: "auth" });
  });

  it("provider 抛（还没选仓库）→ 一个请求都不发", async () => {
    const { impl, calls } = routed({});
    const git = makeGitClient({
      repo: async () => {
        throw new GitError("notFound", 404, "还没选仓库");
      },
      token: async () => "tok",
      fetchImpl: impl,
    });
    await expect(git.getHead()).rejects.toMatchObject({ kind: "notFound" });
    expect(calls).toHaveLength(0);
  });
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

describe("readPaths 批量读（编辑属性一次改很多张卡）", () => {
  const tree = (n: number) => ({
    "git/commits/base1": { status: 200, body: { tree: { sha: "t1" } } },
    "git/trees/t1": {
      status: 200,
      body: { truncated: false, tree: Array.from({ length: n }, (_, i) => ({ path: `c${i}/meta.json`, type: "blob", sha: `b${i}` })) },
    },
    "git/blobs/b1": { status: 200, body: { encoding: "base64", content: btoa("bin") } },
  });

  it("两份以上走批量，一份 blob 都不读；树里没有的不交给批量", async () => {
    const { impl, calls } = routed(tree(300));
    const readBatch = vi.fn(async (_sha: string, paths: string[]) => Object.fromEntries(paths.map((p) => [p, `x:${p}`])));
    const paths = [...Array.from({ length: 300 }, (_, i) => `c${i}/meta.json`), "gone/meta.json"];
    const got = await makeGitClient({ ...cfg(impl), readBatch }).readPaths("base1", paths);
    expect(readBatch).toHaveBeenCalledTimes(1);
    expect(readBatch.mock.calls[0]![1]).not.toContain("gone/meta.json");
    expect(got["c7/meta.json"]).toBe("x:c7/meta.json");
    expect(got["gone/meta.json"]).toBeNull();
    expect(calls.filter((c) => c.url.includes("git/blobs/")).length).toBe(0);
  });

  it("批量给 null 的（二进制 / 太大）才按 blob 单读", async () => {
    const { impl, calls } = routed(tree(3));
    const readBatch = async () => ({ "c0/meta.json": "a", "c1/meta.json": null, "c2/meta.json": "c" });
    const got = await makeGitClient({ ...cfg(impl), readBatch }).readPaths("base1", ["c0/meta.json", "c1/meta.json", "c2/meta.json"]);
    expect(got["c1/meta.json"]).toBe("bin");
    expect(calls.filter((c) => c.url.includes("git/blobs/")).length).toBe(1);
  });

  it("只读一份照旧走 blob（不为一份发 GraphQL）", async () => {
    const { impl } = routed(tree(3));
    const readBatch = vi.fn(async () => ({}));
    await makeGitClient({ ...cfg(impl), readBatch }).readPaths("base1", ["c1/meta.json"]);
    expect(readBatch).not.toHaveBeenCalled();
  });

  it("批量撞限流 → GitError rateLimited（outbox 靠它停手，不能当成普通错误重试）", async () => {
    const { impl } = routed(tree(3));
    const readBatch = async () => {
      throw new Error("GraphQL HTTP 403: You have exceeded a secondary rate limit");
    };
    await expect(makeGitClient({ ...cfg(impl), readBatch }).readPaths("base1", ["c0/meta.json", "c1/meta.json"])).rejects.toMatchObject({
      name: "GitError",
      kind: "rateLimited",
    });
  });
});

describe("createCommit", () => {
  it("文本内联进 tree：N 个文件 0 次 blob POST、一次 tree POST", async () => {
    const { impl, calls } = routed({
      "git/commits/base1": { status: 200, body: { tree: { sha: "t1" } } },
      "git/trees": { status: 201, body: { sha: "nt1" } },
      "git/commits": [{ status: 201, body: { sha: "nc1" } }],
    });
    const files = Array.from({ length: 50 }, (_, i) => ({ path: `f${i}.md`, content: `内容${i}` }));
    await makeGitClient(cfg(impl)).createCommit({ baseSha: "base1", files, message: "m" });
    expect(calls.filter((c) => c.url.endsWith("/git/blobs")).length).toBe(0);
    const trees = calls.filter((c) => c.url.endsWith("/git/trees") && c.init.method === "POST");
    expect(trees.length).toBe(1);
    const body = JSON.parse(trees[0]!.init.body as string);
    expect(body.tree).toHaveLength(50);
    expect(body.tree[3]).toEqual({ path: "f3.md", mode: "100644", type: "blob", content: "内容3" });
  });

  it("空文件不内联，走 blob", async () => {
    const { impl, calls } = routed({
      "git/blobs": { status: 201, body: { sha: "nbE" } },
      "git/commits/base1": { status: 200, body: { tree: { sha: "t1" } } },
      "git/trees": { status: 201, body: { sha: "nt1" } },
      "git/commits": [{ status: 201, body: { sha: "nc1" } }],
    });
    await makeGitClient(cfg(impl)).createCommit({ baseSha: "base1", files: [{ path: "e.md", content: "" }], message: "m" });
    expect(JSON.parse(calls.find((c) => c.url.endsWith("/git/blobs"))!.init.body as string)).toEqual({ content: "", encoding: "utf-8" });
    const t = JSON.parse(calls.find((c) => c.url.endsWith("/git/trees"))!.init.body as string);
    expect(t.tree[0]).toEqual({ path: "e.md", mode: "100644", type: "blob", sha: "nbE" });
  });

  it("同一个 commit 里内容一样的非内联文件只建一次 blob（50 个空文件 = 1 次 POST）", async () => {
    const { impl, calls } = routed({
      "git/blobs": [{ status: 201, body: { sha: "nbE" } }, { status: 201, body: { sha: "nbP" } }],
      "git/commits/base1": { status: 200, body: { tree: { sha: "t1" } } },
      "git/trees": { status: 201, body: { sha: "nt1" } },
      "git/commits": [{ status: 201, body: { sha: "nc1" } }],
    });
    const files = [
      ...Array.from({ length: 50 }, (_, i) => ({ path: `e${i}.md`, content: "" })),
      { path: "a.png", content: "AAA", encoding: "base64" as const },
      { path: "b.png", content: "AAA", encoding: "base64" as const },
    ];
    await makeGitClient(cfg(impl)).createCommit({ baseSha: "base1", files, message: "m" });
    expect(calls.filter((c) => c.url.endsWith("/git/blobs")).length).toBe(2);
    const t = JSON.parse(calls.find((c) => c.url.endsWith("/git/trees"))!.init.body as string);
    expect(t.tree).toHaveLength(52);
    expect(t.tree.slice(0, 50).every((e: { sha: string }) => e.sha === "nbE")).toBe(true);
    expect(t.tree.slice(50).map((e: { sha: string }) => e.sha)).toEqual(["nbP", "nbP"]);
  });

  it("图（base64）仍单独建 blob", async () => {
    const { impl, calls } = routed({
      "git/blobs": { status: 201, body: { sha: "nb1" } },
      "git/commits/base1": { status: 200, body: { tree: { sha: "t1" } } },
      "git/trees": { status: 201, body: { sha: "nt1" } },
      "git/commits": [{ status: 201, body: { sha: "nc1" } }],
    });
    await makeGitClient(cfg(impl)).createCommit({
      baseSha: "base1", files: [{ path: "a.png", content: "AAA", encoding: "base64" }], message: "m",
    });
    expect(calls.filter((c) => c.url.endsWith("/git/blobs")).length).toBe(1);
    const t = JSON.parse(calls.find((c) => c.url.endsWith("/git/trees"))!.init.body as string);
    expect(t.tree[0]).toMatchObject({ path: "a.png", sha: "nb1" });
  });

  it("单个文件：tree（带 base_tree）→ commit", async () => {
    const { impl, calls } = routed({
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
      content: "{}",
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

describe("readOne", () => {
  it("一个请求拿齐 sha 和内容", async () => {
    const { impl, calls } = routed({
      "contents/cards/lc-0033-x/card.md": {
        status: 200,
        body: { sha: "blob1", size: 7, encoding: "base64", content: btoa("# 33\n") },
      },
    });
    const got = await makeGitClient(cfg(impl)).readOne("c1", "cards/lc-0033-x/card.md");
    expect(got).toEqual({ sha: "blob1", text: "# 33\n" });
    expect(calls).toHaveLength(1);
  });

  it("**ref 原样进 query**，不是 main —— 传分支名会读到下一个 commit", async () => {
    const { impl, calls } = routed({
      contents: { status: 200, body: { sha: "b", size: 1, encoding: "base64", content: btoa("x") } },
    });
    await makeGitClient(cfg(impl)).readOne("c0ffee", "a/card.md");
    expect(calls[0]!.url).toContain("?ref=c0ffee");
    expect(calls[0]!.url).not.toContain("ref=main");
  });

  it("文件不存在（404）→ null，不抛", async () => {
    const { impl } = routed({ contents: { status: 404, body: { message: "Not Found" } } });
    expect(await makeGitClient(cfg(impl)).readOne("c1", "nope/card.md")).toBeNull();
  });

  it("别的错照样抛 —— 401 不能被当成「文件不存在」", async () => {
    const { impl } = routed({ contents: { status: 401, body: { message: "Bad credentials" } } });
    await expect(makeGitClient(cfg(impl)).readOne("c1", "a/card.md")).rejects.toMatchObject({
      kind: "auth",
    });
  });

  it(">1MB：contents 不给内容 → 退回整棵树 + blob，不是「读不出来」", async () => {
    const { impl } = routed({
      contents: { status: 200, body: { sha: "big1", size: 2_000_000, encoding: "none", content: "" } },
      "git/commits/c1": { status: 200, body: { tree: { sha: "t1" } } },
      "git/trees/t1": {
        status: 200,
        body: { truncated: false, tree: [{ path: "a/card.md", type: "blob", sha: "big1" }] },
      },
      "git/blobs/big1": {
        status: 200,
        body: { encoding: "base64", content: btoa(String.fromCharCode(...new TextEncoder().encode("好大一份"))) },
      },
    });
    expect(await makeGitClient(cfg(impl)).readOne("c1", "a/card.md")).toEqual({
      sha: "big1",
      text: "好大一份",
    });
  });

  it("readOne 的 sha 和 treeEntries 给同一个文件的 sha 一致（两条路要对得上）", async () => {
    const { impl } = routed({
      contents: { status: 200, body: { sha: "same", size: 2, encoding: "base64", content: btoa("hi") } },
      "git/commits/c1": { status: 200, body: { tree: { sha: "t1" } } },
      "git/trees/t1": {
        status: 200,
        body: { truncated: false, tree: [{ path: "a/card.md", type: "blob", sha: "same" }] },
      },
    });
    const git = makeGitClient(cfg(impl));
    const one = await git.readOne("c1", "a/card.md");
    const entries = await git.treeEntries("c1");
    expect(one!.sha).toBe(entries.find((e) => e.path === "a/card.md")!.sha);
  });
});

describe("headIfChanged", () => {
  it("304 → 返回 \"unchanged\"，**不抛**", async () => {
    const { impl } = routed({ "git/ref/heads/main": { status: 304, body: null } });
    expect(await makeGitClient(cfg(impl)).headIfChanged('W/"abc"')).toBe("unchanged");
  });

  it("带上 If-None-Match", async () => {
    const { impl, calls } = routed({ "git/ref/heads/main": { status: 304, body: null } });
    await makeGitClient(cfg(impl)).headIfChanged('W/"abc"');
    expect((calls[0]!.init.headers as Record<string, string>)["If-None-Match"]).toBe('W/"abc"');
  });

  it("没有 etag（第一次）→ 不带那个头", async () => {
    const { impl, calls } = routed({
      "git/ref/heads/main": { status: 200, body: { object: { sha: "s1" } }, headers: { etag: 'W/"e1"' } },
    });
    await makeGitClient(cfg(impl)).headIfChanged(null);
    expect((calls[0]!.init.headers as Record<string, string>)["If-None-Match"]).toBeUndefined();
  });

  it("200 → 给回 sha 和新的 etag", async () => {
    const { impl } = routed({
      "git/ref/heads/main": { status: 200, body: { object: { sha: "s2" } }, headers: { etag: 'W/"e2"' } },
    });
    expect(await makeGitClient(cfg(impl)).headIfChanged('W/"e1"')).toEqual({
      sha: "s2",
      etag: 'W/"e2"',
    });
  });

  it("401 照样抛 —— 只有 304 是正常返回值", async () => {
    const { impl } = routed({ "git/ref/heads/main": { status: 401, body: { message: "nope" } } });
    await expect(makeGitClient(cfg(impl)).headIfChanged(null)).rejects.toMatchObject({ kind: "auth" });
  });
});

describe("readBinary —— 图要原样的 base64，不能先解成文字", () => {
  it("contents 接口给的 base64 原样返回（去掉换行）", async () => {
    const { impl, calls } = routed({
      contents: { status: 200, body: { sha: "b", size: 4, encoding: "base64", content: "iVBO\nRw==" } },
    });
    expect(await makeGitClient(cfg(impl)).readBinary("c1", "p/assets/a.png")).toBe("iVBORw==");
    expect(calls[0]!.url).toContain("?ref=c1");
  });

  it("404 → null", async () => {
    const { impl } = routed({ contents: { status: 404, body: { message: "Not Found" } } });
    expect(await makeGitClient(cfg(impl)).readBinary("c1", "p/a.png")).toBeNull();
  });

  it(">1MB 不给内容 → 按 sha 读 blob", async () => {
    const { impl } = routed({
      contents: { status: 200, body: { sha: "big", size: 2_000_000, encoding: "none", content: "" } },
      "git/blobs/big": { status: 200, body: { encoding: "base64", content: "QUJD\n" } },
    });
    expect(await makeGitClient(cfg(impl)).readBinary("c1", "p/a.png")).toBe("QUJD");
  });
});

describe("createFirstFile（空仓库的第一个 commit）", () => {
  it("PUT contents/<path>，内容是 UTF-8 的 base64，返回 commit.sha", async () => {
    const { impl, calls } = routed({
      "contents/README.md": { status: 201, body: { commit: { sha: "c0" } } },
    });
    const git = makeGitClient(cfg(impl));
    const sha = await git.createFirstFile("README.md", "# kerno\n\nKerno 的数据仓库。\n", "kerno: init");
    expect(sha).toBe("c0");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.github.com/repos/echo-xiao/kerno-data/contents/README.md");
    expect(calls[0]!.init.method).toBe("PUT");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.message).toBe("kerno: init");
    expect(body.branch).toBe("main");
    expect(Buffer.from(body.content, "base64").toString("utf8")).toBe("# kerno\n\nKerno 的数据仓库。\n");
  });
});
