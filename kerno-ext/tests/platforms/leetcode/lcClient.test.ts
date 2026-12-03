import { describe, expect, it, vi } from "vitest";
import { LC_PAGE_SIZE, makeLcClient } from "../../../src/platforms/leetcode/lcClient.js";

function fetchReturning(body: unknown, init: { status?: number } = {}) {
  // 参数显式写出来，否则 mock 的类型是零参数，取 calls[0][1] 不成立
  return vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(body), {
        status: init.status ?? 200,
        headers: { "content-type": "application/json" },
      }),
  );
}

describe("userStatus 的三态", () => {
  it("已登录：200 + isSignedIn true", async () => {
    const f = fetchReturning({ data: { userStatus: { isSignedIn: true, username: "echo", userId: 7 } } });
    expect(await makeLcClient(f as unknown as typeof fetch).userStatus()).toEqual({
      kind: "signedIn",
      username: "echo",
    });
  });

  it("未登录：200 + isSignedIn false（csrftoken 存在与否无关）", async () => {
    const f = fetchReturning({ data: { userStatus: { isSignedIn: false, username: "", userId: null } } });
    expect(await makeLcClient(f as unknown as typeof fetch).userStatus()).toEqual({ kind: "signedOut" });
  });

  it("故障：非 200", async () => {
    const f = fetchReturning({}, { status: 503 });
    const r = await makeLcClient(f as unknown as typeof fetch).userStatus();
    expect(r.kind).toBe("failure");
  });

  it("故障：GraphQL errors 非空", async () => {
    const f = fetchReturning({ errors: [{ message: "nope" }] });
    expect((await makeLcClient(f as unknown as typeof fetch).userStatus()).kind).toBe("failure");
  });

  it("故障：网络抛错", async () => {
    const f = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const r = await makeLcClient(f as unknown as typeof fetch).userStatus();
    expect(r.kind).toBe("failure");
    if (r.kind === "failure") expect(r.detail).toContain("Failed to fetch");
  });
});

describe("submissionList", () => {
  it("带 credentials: include，靠浏览器天然登录态", async () => {
    const f = fetchReturning({ data: { submissionList: { submissions: [] } } });
    await makeLcClient(f as unknown as typeof fetch).submissionList(0);
    const init = f.mock.calls[0]![1]!;
    expect(init.credentials).toBe("include");
  });

  it("请求的 limit 就是服务端唯一会给的 20 —— 不要求更多", async () => {
    const f = fetchReturning({ data: { submissionList: { submissions: [] } } });
    await makeLcClient(f as unknown as typeof fetch).submissionList(40);
    const body = JSON.parse(f.mock.calls[0]![1]!.body as string);
    expect(body.variables).toMatchObject({ offset: 40, limit: LC_PAGE_SIZE });
    expect(LC_PAGE_SIZE).toBe(20);
  });

  it("原样返回 id / titleSlug / lang / statusDisplay / timestamp", async () => {
    const f = fetchReturning({
      data: {
        submissionList: {
          submissions: [
            {
              id: "1795842753",
              titleSlug: "two-sum",
              lang: "python3",
              statusDisplay: "Accepted",
              timestamp: "1795842753",
            },
          ],
        },
      },
    });
    const page = await makeLcClient(f as unknown as typeof fetch).submissionList(0);
    expect(page).toEqual([
      {
        id: "1795842753",
        titleSlug: "two-sum",
        lang: "python3",
        statusDisplay: "Accepted",
        timestamp: "1795842753",
      },
    ]);
  });

  it("接口故障时抛错，不返回空数组冒充「没有更多」", async () => {
    const f = fetchReturning({}, { status: 500 });
    await expect(makeLcClient(f as unknown as typeof fetch).submissionList(0)).rejects.toThrow();
  });
});

describe("submissionDetail", () => {
  it("查询里必须显式要 questionFrontendId，并且用它当题号", async () => {
    const f = fetchReturning({
      data: {
        submissionDetails: {
          code: "class Solution: pass",
          lang: { name: "python3" },
          question: { questionId: "3997", questionFrontendId: "3684", titleSlug: "maximize-sum" },
        },
      },
    });
    const d = await makeLcClient(f as unknown as typeof fetch).submissionDetail("9001");
    expect(d.problemId).toBe(3684); // 不是 3997
    expect(d.slug).toBe("maximize-sum");
    expect(d.lang).toBe("python3");
    const body = JSON.parse(f.mock.calls[0]![1]!.body as string);
    expect(body.query).toContain("questionFrontendId");
  });

  it("详情里的时间戳一律不取 —— 它和列表差 1 秒", async () => {
    const f = fetchReturning({
      data: {
        submissionDetails: {
          code: "x",
          timestamp: 1795842754,
          lang: { name: "python3" },
          question: { questionFrontendId: "1", titleSlug: "two-sum" },
        },
      },
    });
    const d = await makeLcClient(f as unknown as typeof fetch).submissionDetail("9001");
    expect("timestamp" in d).toBe(false);
    expect("submittedAt" in d).toBe(false);
  });
});

describe("questionTags（2B-3 #27 探针实测 + 2026-12-03 题型 = topicTags）", () => {
  const client = (body: unknown, status = 200) => {
    const f = fetchReturning(body, { status });
    return { lc: makeLcClient(f as unknown as typeof fetch), f };
  };

  it("一个请求拿公司 + 题型 + 难度；只要名字", async () => {
    const { lc, f } = client({
      data: {
        question: {
          companyTags: [{ name: "Google" }, { name: "Amazon" }],
          topicTags: [{ name: "Array" }, { name: "Hash Table" }],
          difficulty: "Easy",
          title: "Two Sum",
        },
      },
    });
    expect(await lc.questionTags("two-sum")).toEqual({
      companies: ["Google", "Amazon"],
      topics: ["Array", "Hash Table"],
      difficulty: "Easy",
      title: "Two Sum",
    });
    expect(f).toHaveBeenCalledTimes(1);
    const body = String((f.mock.calls[0]![1] as RequestInit).body);
    expect(body).toContain("title companyTags { name } topicTags { name } difficulty");
    // companyTagStats 也拿得到（带 timesEncountered），但它的值是一段 JSON 字符串，
    // 还要再解一层。这一片只存名字，所以不问它。
    expect(body).not.toContain("companyTagStats");
  });

  it("空数组原样返回 —— 「这题没有标签」是一个结论，不是缺数据", async () => {
    const { lc } = client({ data: { question: { companyTags: [], topicTags: [], difficulty: "Hard" } } });
    expect(await lc.questionTags("two-sum")).toEqual({ companies: [], topics: [], difficulty: "Hard", title: null });
  });

  it("不认识的难度当 null（不把怪值写进 meta）", async () => {
    const { lc } = client({ data: { question: { companyTags: null, topicTags: null, difficulty: "??" } } });
    expect(await lc.questionTags("two-sum")).toEqual({ companies: [], topics: [], difficulty: null, title: null });
  });

  it("question 为 null（题不存在）时抛错，不返回空数组冒充「没有标签」", async () => {
    const { lc } = client({ data: { question: null } });
    await expect(lc.questionTags("nope")).rejects.toThrow();
  });

  it("接口故障抛错 —— 由调用方决定把 companies 留成 null", async () => {
    const { lc } = client({}, 500);
    await expect(lc.questionTags("two-sum")).rejects.toThrow(/500/);
  });
});
