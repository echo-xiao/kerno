// tests/platforms/leetcode/collect.test.ts
import { describe, expect, it, vi } from "vitest";
import { listNewSubmissions, resolveItem, type ResolveCtx } from "../../../src/platforms/leetcode/collect.js";
import type { RawSubmission } from "../../../src/platforms/leetcode/cursor.js";
import type { CompanyUpdate, CardMeta } from "../../../src/domain/types.js";

const sub = (id: string, slug: string, status: string, ts: number): RawSubmission => ({
  id,
  titleSlug: slug,
  lang: "python3",
  statusDisplay: status,
  timestamp: String(ts),
});

describe("listNewSubmissions", () => {
  it("未登录 / 故障原样报，不翻列表", async () => {
    const submissionList = vi.fn();
    expect(
      await listNewSubmissions(
        { userStatus: async () => ({ kind: "signedOut" }), submissionList },
        { knownIds: new Set(), lookbackFrom: null, maxPages: 5 },
      ),
    ).toEqual({ kind: "signedOut" });
    expect(
      await listNewSubmissions(
        { userStatus: async () => ({ kind: "failure", detail: "HTTP 503" }), submissionList },
        { knownIds: new Set(), lookbackFrom: null, maxPages: 5 },
      ),
    ).toEqual({ kind: "failure", detail: "HTTP 503" });
    expect(submissionList).not.toHaveBeenCalled();
  });

  it("翻到已知的就停；按提交时间、再按 ID 升序排", async () => {
    const pages = [[sub("3", "a", "Accepted", 30), sub("2", "a", "Accepted", 20), sub("1", "a", "Accepted", 20)]];
    let i = 0;
    const r = await listNewSubmissions(
      { userStatus: async () => ({ kind: "signedIn", username: "echo" }), submissionList: async () => pages[i++] ?? [] },
      { knownIds: new Set(["1"]), lookbackFrom: null, maxPages: 5 },
    );
    expect(r.kind).toBe("listed");
    if (r.kind !== "listed") return;
    expect(r.username).toBe("echo");
    expect(r.ordered.map((s) => s.id)).toEqual(["2", "3"]);
  });
});

describe("resolveItem", () => {
  const ctx = (over: Partial<ResolveCtx> = {}): ResolveCtx => ({
    lc: {
      submissionDetail: vi.fn(async (_id: string) => ({ problemId: 42, slug: "p42", code: "", lang: "python3" })),
      questionTags: vi.fn(async () => ({ companies: ["Google"], topics: ["Array"], difficulty: "Medium" })),
    },
    slugMap: {},
    companies: new Map<number, CompanyUpdate>(),
    readMeta: vi.fn(async () => null),
    cardOf: (problemId: number, slug: string) => `lc-${String(problemId).padStart(4, "0")}-${slug}`,
    now: () => 1000,
    ...over,
  });

  it("判题中（statusDisplay 为空）→ null，不发请求", async () => {
    const c = ctx();
    expect(await resolveItem(sub("1", "p42", "", 10), c)).toBeNull();
    expect(c.lc.submissionDetail).not.toHaveBeenCalled();
    expect(c.readMeta).not.toHaveBeenCalled();
  });

  it("AC、没见过 → 问题号、写进 slugMap、读 meta、meta 没公司就问公司", async () => {
    const c = ctx();
    const r = await resolveItem(sub("1", "p42", "Accepted", 10), c);
    expect(r?.record).toEqual({
      submissionId: "1",
      problemId: 42,
      slug: "p42",
      lang: "python3",
      status: "Accepted",
      accepted: true,
      submittedAt: 10,
      capturedAt: 1000,
    });
    expect(c.slugMap).toEqual({ p42: 42 });
    expect(c.readMeta).toHaveBeenCalledWith(42, "p42", "lc-0042-p42");
    expect(r?.cardId).toBe("lc-0042-p42");
    // 同一个请求顺带拿到题型和难度（新卡零额外请求）
    expect(c.companies.get(42)).toEqual({
      cardId: "lc-0042-p42", problemId: 42, slug: "p42", companies: ["Google"], techniques: ["Array"], difficulty: "Medium",
    });
  });

  it("见过的题不问详情；同一轮同题不重复问公司；meta 已有公司不问", async () => {
    const c = ctx({ slugMap: { p42: 42 } });
    await resolveItem(sub("1", "p42", "Accepted", 10), c);
    await resolveItem(sub("2", "p42", "Accepted", 11), c);
    expect(c.lc.submissionDetail).not.toHaveBeenCalled();
    expect(c.lc.questionTags).toHaveBeenCalledTimes(1);

    const withCompanies = ctx({
      slugMap: { p42: 42 },
      readMeta: async () => ({ attrs: { 公司: ["Meta"] } }) as unknown as CardMeta,
    });
    await resolveItem(sub("3", "p42", "Accepted", 12), withCompanies);
    expect(withCompanies.lc.questionTags).not.toHaveBeenCalled();
  });

  it("slug 改名：cardId 走 ctx.cardOf（题库老文件夹）—— readMeta 和公司更新都落在它上面", async () => {
    const c = ctx({ cardOf: () => "lc-0042-old" });
    const r = await resolveItem(sub("1", "p42", "Accepted", 10), c);
    expect(r?.cardId).toBe("lc-0042-old");
    expect(c.readMeta).toHaveBeenCalledWith(42, "p42", "lc-0042-old");
    expect(c.companies.get(42)?.cardId).toBe("lc-0042-old");
  });

  it("非 AC、没见过 → 题号留 null，不读 meta", async () => {
    const c = ctx();
    const r = await resolveItem(sub("1", "p42", "Wrong Answer", 10), c);
    expect(r?.record.problemId).toBeNull();
    expect(r?.meta).toBeNull();
    expect(r?.cardId).toBeNull();
    expect(c.readMeta).not.toHaveBeenCalled();
  });

  it("问公司失败 → 照样返回这条记录，公司留空", async () => {
    const c = ctx({
      lc: {
        submissionDetail: vi.fn(async () => ({ problemId: 42, slug: "p42", code: "", lang: "python3" })),
        questionTags: vi.fn(async () => {
          throw new Error("429");
        }),
      },
    });
    const r = await resolveItem(sub("1", "p42", "Accepted", 10), c);
    expect(r?.record.problemId).toBe(42);
    expect(c.companies.size).toBe(0);
  });
});
