import { describe, expect, it } from "vitest";
import { migrateOne } from "../../scripts/migrate-meta-v4.js";
import { decodeMeta } from "../../src/domain/metaCodec.js";

const schedule = { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 };
const v2 = JSON.stringify({
  schemaVersion: 2, domain: "leetcode", problemId: 22, slug: "generate-parentheses", title: "括号生成",
  difficulty: "Medium", techniques: ["回溯"], companies: ["Meta"], firstAcceptedAt: 1, lastAcceptedAt: 2, schedule,
});
const v3 = JSON.stringify({
  schemaVersion: 3, cardId: "lc-0022-generate-parentheses", kind: "leetcode", title: "括号生成", createdAt: 1, updatedAt: 2,
  tags: ["组合", "题型/回溯", "公司/Meta"], schedule,
  leetcode: { problemId: 22, slug: "generate-parentheses", difficulty: "Medium", firstAcceptedAt: 1, lastAcceptedAt: 2, techniques: ["回溯"], companies: ["Meta"], companiesFetched: true },
});

describe("migrate-meta-v4（spec any-content §7）", () => {
  it("v2 + card.md → v4：属性进 groups，tags 只剩正文标签；再跑一次不变", () => {
    const r = migrateOne(v2, "# 22. 括号生成\n\n#组合")!;
    expect(r.changed).toBe(true);
    const out = JSON.parse(r.out);
    expect(out.schemaVersion).toBe(4);
    expect(out.tags).toEqual(["组合"]);
    expect(out.groups).toEqual({ 题型: ["回溯"], 公司: ["Meta"] });
    expect(decodeMeta(r.out)!.techniques).toEqual(["回溯"]);
    expect(migrateOne(r.out, "# 22. 括号生成\n\n#组合")!.changed).toBe(false);
  });

  it("v3 → v4：生成的 题型/… 公司/… 从 tags 挪走，companiesFetched 退役", () => {
    const out = JSON.parse(migrateOne(v3, null)!.out);
    expect(out.tags).toEqual(["组合"]);
    expect(out.groups).toEqual({ 题型: ["回溯"], 公司: ["Meta"] });
    expect(out.leetcode).toEqual({ problemId: 22, slug: "generate-parentheses", difficulty: "Medium", firstAcceptedAt: 1, lastAcceptedAt: 2 });
  });

  it("笔记的 v3：正文里写的 #公司/字节 挪进属性；没有 leetcode 块", () => {
    const note = JSON.stringify({ schemaVersion: 3, cardId: "n-1", kind: "note", title: "堆", tags: ["堆", "公司/字节"], schedule });
    const out = JSON.parse(migrateOne(note, null)!.out);
    expect(out).toMatchObject({ schemaVersion: 4, cardId: "n-1", kind: "note", tags: ["堆"], groups: { 公司: ["字节"] } });
    expect(out.leetcode).toBeUndefined();
  });
});
