import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error 纯 JS 脚本
import { jsonFile, planMoves, preflight, upgradeJourney, upgradeMeta } from "../../scripts/migrate-to-cards.mjs";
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

describe("preflight", () => {
  const mk = () => mkdtempSync(join(tmpdir(), "kerno-mig-"));
  it("全部齐全：无问题，统计 review.md", () => {
    const r = mk();
    mkdirSync(join(r, "problems/0001-a"), { recursive: true });
    writeFileSync(join(r, "problems/0001-a/meta.json"), "{}");
    writeFileSync(join(r, "problems/0001-a/review.md"), "x");
    writeFileSync(join(r, "journey.json"), "{}");
    const p = preflight(r);
    expect(p.problems).toEqual([]);
    expect(p.moves).toHaveLength(1);
    expect(p.recaps).toBe(1);
  });
  it("缺 meta.json、坏 JSON、缺 journey.json 都报出来", () => {
    const r = mk();
    mkdirSync(join(r, "problems/0001-a"), { recursive: true });
    mkdirSync(join(r, "problems/0002-b"), { recursive: true });
    writeFileSync(join(r, "problems/0002-b/meta.json"), "{oops");
    const p = preflight(r).problems.join("\n");
    expect(p).toMatch(/0001-a\/meta.json.*不存在/);
    expect(p).toMatch(/0002-b\/meta.json.*合法/);
    expect(p).toMatch(/journey.json.*不存在/);
  });
  it("problems/ 为空时拒绝", () => {
    const r = mk();
    mkdirSync(join(r, "problems"));
    writeFileSync(join(r, "journey.json"), "{}");
    expect(preflight(r).problems.join()).toMatch(/空/);
  });
});
