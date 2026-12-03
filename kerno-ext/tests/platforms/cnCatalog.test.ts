import { describe, expect, it } from "vitest";
import { parseCnPage } from "../../src/platforms/leetcode/cnCatalog.js";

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
