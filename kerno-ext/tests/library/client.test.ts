import { describe, expect, it, vi } from "vitest";
import { BATCH, makeLibraryClient } from "../../src/library/client.js";

type Call = [string | URL | Request, RequestInit | undefined];

function stub(bodies: unknown[]) {
  let i = 0;
  return vi.fn(
    async (_u: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(bodies[i++]), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
}

const ok = (n: number) => ({
  data: {
    repository: Object.fromEntries(
      Array.from({ length: n }, (_, k) => [`f${k}`, { text: `{"problemId":${k}}` }]),
    ),
  },
});

const client = (f: ReturnType<typeof stub>) =>
  makeLibraryClient({
    repo: async () => ({ owner: "o", repo: "r", branch: "main" }),
    token: async () => "t",
    fetchImpl: f as unknown as typeof fetch,
  });

describe("readMetas", () => {
  it("一次问 100 个 —— 472 个文件 5 次请求，不是 472 次", async () => {
    const f = stub([ok(100), ok(5)]);
    const paths = Array.from({ length: 105 }, (_, i) => `problems/${i}/meta.json`);
    await client(f).readMetas("sha", paths);
    expect(f.mock.calls).toHaveLength(2);
    expect(BATCH).toBe(100);
  });

  it("按路径把内容对回去", async () => {
    const f = stub([ok(2)]);
    const got = await client(f).readMetas("sha", ["a/meta.json", "b/meta.json"]);
    expect(Object.keys(got)).toEqual(["a/meta.json", "b/meta.json"]);
    expect(got["a/meta.json"]).toContain("problemId");
  });

  it("文件不存在时给 null，不给空字符串 —— 两者含义不同", async () => {
    const f = stub([{ data: { repository: { f0: null } } }]);
    expect(await client(f).readMetas("sha", ["gone/meta.json"])).toEqual({
      "gone/meta.json": null,
    });
  });

  it("GraphQL 报错就抛，不把半份结果当成全部", async () => {
    const f = stub([{ errors: [{ message: "boom" }] }]);
    await expect(client(f).readMetas("sha", ["a/meta.json"])).rejects.toThrow();
  });

  it("查询钉在一个 commit 上 —— 一轮读必须来自同一个快照（§9）", async () => {
    const f = stub([ok(1)]);
    await client(f).readMetas("deadbeef", ["a/meta.json"]);
    const body = JSON.parse((f.mock.calls[0] as Call)[1]!.body as string);
    expect(body.query).toContain("deadbeef:a/meta.json");
  });

  it("仓库由 provider 给 —— 不是写死的那个", async () => {
    const f = stub([ok(1)]);
    await client(f).readMetas("sha", ["a/meta.json"]);
    const body = JSON.parse((f.mock.calls[0] as Call)[1]!.body as string);
    expect(body.query).toContain('repository(owner: "o", name: "r")');
  });

  it("空列表不发请求", async () => {
    const f = stub([]);
    expect(await client(f).readMetas("sha", [])).toEqual({});
    expect(f.mock.calls).toHaveLength(0);
  });
});

describe("截断的大文件", () => {
  it("isTruncated → null（不把半截内容当全文）", async () => {
    const f = (async () =>
      new Response(JSON.stringify({ data: { repository: { f0: { text: "前一截", isTruncated: true }, f1: { text: "{}", isTruncated: false } } } }))) as unknown as typeof fetch;
    const got = await makeLibraryClient({ repo: async () => ({ owner: "o", repo: "r", branch: "main" }), token: async () => "t", fetchImpl: f }).readMetas("sha", ["a.md", "b.json"]);
    expect(got).toEqual({ "a.md": null, "b.json": "{}" });
  });
});
