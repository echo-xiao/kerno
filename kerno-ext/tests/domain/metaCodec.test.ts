import { describe, expect, it } from "vitest";
import { allTags, decodeMeta, encodeMeta } from "../../src/domain/metaCodec.js";

const schedule = {
  method: null, state: "waitingForFirstReview", stage: null, dueAt: null,
  lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1,
};
const v2 = {
  schemaVersion: 2, domain: "leetcode", cardId: "lc-0022-generate-parentheses", kind: "leetcode",
  problemId: 22, slug: "generate-parentheses", title: "括号生成", difficulty: "Medium",
  techniques: ["回溯"], companies: ["Meta"], firstAcceptedAt: 100, lastAcceptedAt: 300, schedule,
  solutions: [], promptOrigin: "user", custom: "keep",
};

describe("metaCodec（spec §13）", () => {
  it("v2 读成扁平：createdAt / updatedAt 取首次 / 最后 AC，noteTags 空", () => {
    const m = decodeMeta(JSON.stringify(v2))!;
    expect(m.problemId).toBe(22);
    expect(m.createdAt).toBe(100);
    expect(m.updatedAt).toBe(300);
    expect(m.noteTags).toEqual([]);
  });

  it("写成 v3：leetcode 块 + 一份分层 tags，退役键不见了，未知键留着", () => {
    const m = decodeMeta(JSON.stringify(v2))!;
    m.noteTags = ["组合"];
    const out = encodeMeta(m);
    expect(out.schemaVersion).toBe(3);
    expect(out.tags).toEqual(["组合", "题型/回溯", "公司/Meta"]);
    expect(out.leetcode).toMatchObject({ problemId: 22, slug: "generate-parentheses", companies: ["Meta"], companiesFetched: true });
    for (const k of ["problemId", "techniques", "companies", "solutions", "promptOrigin", "domain"]) expect(out).not.toHaveProperty(k);
    expect(out.custom).toBe("keep");
  });

  it("v3 往返：noteTags 和生成的标签分得开", () => {
    const m = decodeMeta(JSON.stringify(v2))!;
    m.noteTags = ["组合", "面试/字节"];
    const back = decodeMeta(JSON.stringify(encodeMeta(m)))!;
    expect(back.noteTags).toEqual(["组合", "面试/字节"]);
    expect(back.techniques).toEqual(["回溯"]);
    expect(back.companies).toEqual(["Meta"]);
    expect(back.createdAt).toBe(100);
    expect(back.updatedAt).toBe(300);
    expect(back.problemId).toBe(22);
  });

  it("公司没问过 → companiesFetched false，读回来仍是 null", () => {
    const m = decodeMeta(JSON.stringify({ ...v2, companies: null }))!;
    const out = encodeMeta(m);
    expect((out.leetcode as { companiesFetched: boolean }).companiesFetched).toBe(false);
    expect(decodeMeta(JSON.stringify(out))!.companies).toBeNull();
  });

  it("allTags 去重", () => {
    expect(allTags({ noteTags: ["题型/回溯"], techniques: ["回溯"], companies: null })).toEqual(["题型/回溯"]);
  });

  it("正文写短的 #回溯 / #meta：归到自己的 题型 / 公司 组，不重复", () => {
    expect(allTags({ noteTags: ["回溯", "meta", "组合"], techniques: ["回溯"], companies: ["Meta"] })).toEqual([
      "题型/回溯", "公司/Meta", "组合",
    ]);
  });

  it("坏 JSON → null", () => {
    expect(decodeMeta("{")).toBeNull();
  });
});
