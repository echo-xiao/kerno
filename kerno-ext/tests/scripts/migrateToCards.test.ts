import { describe, expect, it } from "vitest";
// @ts-expect-error 纯 JS 脚本
import { jsonFile, planMoves, upgradeJourney, upgradeMeta } from "../../scripts/migrate-to-cards.mjs";
import { jsonFile as extJsonFile } from "../../src/sync/commitPlan.js";

describe("planMoves", () => {
  it("problems/<四位>-<slug> → cards/lc-<四位>-<slug>", () => {
    expect(planMoves(["0347-top-k-frequent-elements", "12345-x"])).toEqual([
      { from: "problems/0347-top-k-frequent-elements", to: "cards/lc-0347-top-k-frequent-elements" },
      { from: "problems/12345-x", to: "cards/lc-12345-x" },
    ]);
  });
  it("不认识的目录名原样报错，不猜", () => {
    expect(() => planMoves(["notes"])).toThrow(/notes/);
  });
});

describe("upgradeMeta", () => {
  it("加 cardId、kind，schemaVersion 2，其余字段原样（含未知字段）", () => {
    const m = upgradeMeta({ schemaVersion: 1, problemId: 347, migratedFrom: "x", solutions: [] }, "lc-0347-a");
    expect(m).toEqual({ schemaVersion: 2, cardId: "lc-0347-a", kind: "leetcode", problemId: 347, migratedFrom: "x", solutions: [] });
  });
});

describe("upgradeJourney", () => {
  it("contentRoot 改成 cards，其余不动", () => {
    expect(upgradeJourney({ contentRoot: "problems", createdAt: "t" })).toEqual({ contentRoot: "cards", createdAt: "t" });
  });
});

describe("jsonFile", () => {
  it("和插件的 jsonFile 逐字节一致（键排序、缩进 1、尾换行、不转义中文）", () => {
    const v = { z: 1, a: { y: [{ b: 2, a: "中文" }], x: null }, companies: [] };
    expect(jsonFile(v)).toBe(extJsonFile(v));
    expect(jsonFile(v).startsWith('{\n "a"')).toBe(true);
    expect(jsonFile(v).endsWith("}\n")).toBe(true);
  });
});
