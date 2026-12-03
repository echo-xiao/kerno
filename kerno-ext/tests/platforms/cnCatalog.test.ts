import { describe, expect, it, vi } from "vitest";
import { fetchCnPage, parseCnPage } from "../../src/platforms/leetcode/cnCatalog.js";

const page = (questions: unknown[], hasMore = true) => ({
  data: { problemsetQuestionList: { hasMore, total: 3500, questions } },
});

describe("parseCnPage", () => {
  it("取题号、slug、中英题名、中英标签名", () => {
    const r = parseCnPage(page([{
      frontendQuestionId: "1", title: "Two Sum", titleCn: "两数之和", titleSlug: "two-sum",
      topicTags: [{ name: "Array", nameTranslated: "数组", slug: "array" }],
    }]));
    expect(r).toEqual({
      total: 3500, hasMore: true,
      items: [{ id: 1, slug: "two-sum", en: "Two Sum", zh: "两数之和", tags: [{ slug: "array", en: "Array", zh: "数组" }] }],
    });
  });

  it("题号不是数字的（LCP 17、剑指 Offer）跳过", () => {
    const r = parseCnPage(page([{ frontendQuestionId: "LCP 17", title: "x", titleCn: "x", titleSlug: "x", topicTags: [] }]));
    expect(r.items).toEqual([]);
  });

  it("没有中文名就用英文名顶上", () => {
    const r = parseCnPage(page([{ frontendQuestionId: "2", title: "Add", titleCn: "", titleSlug: "add", topicTags: [{ name: "Math", nameTranslated: "", slug: "math" }] }]));
    expect(r.items[0]).toMatchObject({ zh: "Add", tags: [{ zh: "Math" }] });
  });

  it("形状不对就抛（不能存一份空清单然后一周不拉）", () => {
    expect(() => parseCnPage({ errors: [{ message: "x" }] })).toThrow();
  });
});

describe("parseCnPage 的题号", () => {
  it("题号空白或缺失的跳过，不变成 0", () => {
    const q = { title: "x", titleCn: "x", titleSlug: "x", topicTags: [] };
    const r = parseCnPage(page([{ ...q, frontendQuestionId: "" }, { ...q, frontendQuestionId: " " }, { ...q }]));
    expect(r.items).toEqual([]);
  });
});

describe("fetchCnPage", () => {
  it("请求体带 skip 和 limit", async () => {
    const f = vi.fn().mockResolvedValue({ ok: true, json: async () => page([], false) });
    await fetchCnPage(200, f as unknown as typeof fetch);
    const body = JSON.parse((f.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.variables).toMatchObject({ skip: 200, limit: 100 });
  });

  it("匿名请求：credentials 为 omit", async () => {
    const f = vi.fn().mockResolvedValue({ ok: true, json: async () => page([], false) });
    await fetchCnPage(0, f as unknown as typeof fetch);
    expect((f.mock.calls[0]![1] as RequestInit).credentials).toBe("omit");
  });

  it("非 2xx 就抛", async () => {
    const f = vi.fn().mockResolvedValue({ ok: false, status: 429 });
    await expect(fetchCnPage(0, f as unknown as typeof fetch)).rejects.toThrow(/429/);
  });
});
