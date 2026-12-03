import { describe, expect, it, vi } from "vitest";
import { fetchCatalog, parseCatalog, CATALOG_URL } from "../../../src/platforms/leetcode/lcCatalog.js";

const pair = (id: number, slug: string, title: string, level: number, paid = false) => ({
  stat: { frontend_question_id: id, question__title_slug: slug, question__title: title, question_id: id + 1000 },
  difficulty: { level },
  paid_only: paid,
});

describe("parseCatalog", () => {
  it("取前端题号、slug、标题、难度、会员；按题号升序", () => {
    const { items } = parseCatalog({
      stat_status_pairs: [pair(1004, "max-consecutive-ones-iii", "Max Consecutive Ones III", 2), pair(1, "two-sum", "Two Sum", 1, true)],
    });
    expect(items).toEqual([
      { id: 1, slug: "two-sum", title: "Two Sum", difficulty: "Easy", paidOnly: true },
      { id: 1004, slug: "max-consecutive-ones-iii", title: "Max Consecutive Ones III", difficulty: "Medium", paidOnly: false },
    ]);
  });

  it("缺字段的行跳过，不让整份清单作废；难度不认识就是 null", () => {
    const { items } = parseCatalog({
      stat_status_pairs: [{ stat: { question__title_slug: "x" } }, pair(3, "c", "C", 9), null],
    });
    expect(items).toEqual([{ id: 3, slug: "c", title: "C", difficulty: null, paidOnly: false }]);
  });

  it("num_solved → solvedCount；缺了就是 null", () => {
    expect(parseCatalog({ num_solved: 414, stat_status_pairs: [] }).solvedCount).toBe(414);
    expect(parseCatalog({ stat_status_pairs: [] }).solvedCount).toBeNull();
    expect(parseCatalog({ num_solved: "414", stat_status_pairs: [] }).solvedCount).toBeNull();
  });

  it("形状完全不对 → 抛错（调用方记失败，不写一份空清单）", () => {
    expect(() => parseCatalog({ nope: 1 })).toThrow();
    expect(() => parseCatalog(null)).toThrow();
  });
});

describe("fetchCatalog", () => {
  it("一个 GET，带登录态；HTTP 错就抛", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ stat_status_pairs: [pair(1, "two-sum", "Two Sum", 1)] })));
    expect((await fetchCatalog(f as unknown as typeof fetch)).items).toHaveLength(1);
    expect(f).toHaveBeenCalledOnce();
    expect(f).toHaveBeenCalledWith(CATALOG_URL, { credentials: "include" });
    const bad = vi.fn(async () => new Response("no", { status: 429 }));
    await expect(fetchCatalog(bad as unknown as typeof fetch)).rejects.toThrow("429");
  });
});
