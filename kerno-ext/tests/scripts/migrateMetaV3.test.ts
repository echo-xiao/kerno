import { describe, expect, it } from "vitest";
import { migrateOne } from "../../scripts/migrate-meta-v3.js";
import { decodeMeta } from "../../src/domain/metaCodec.js";

const v2 = JSON.stringify({
  schemaVersion: 2, domain: "leetcode", problemId: 22, slug: "generate-parentheses", title: "括号生成",
  difficulty: "Medium", techniques: ["回溯"], companies: ["Meta"], firstAcceptedAt: 1, lastAcceptedAt: 2,
  schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 },
});

describe("migrate-meta-v3", () => {
  it("v2 + card.md → v3，正文标签进 tags；再跑一次不变", () => {
    const r = migrateOne(v2, "# 22. 括号生成\n\n#组合 #回溯")!;
    expect(r.changed).toBe(true);
    expect(JSON.parse(r.out).tags).toEqual(["组合", "题型/回溯", "公司/Meta"]);
    // 正文的 #回溯 和自动的 题型/回溯 是同一个，读回来只剩正文独有的
    expect(decodeMeta(r.out)!.noteTags).toEqual(["组合"]);
    expect(migrateOne(r.out, "# 22. 括号生成\n\n#组合 #回溯")!.changed).toBe(false);
  });
});
