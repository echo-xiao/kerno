import { describe, expect, it } from "vitest";
import { attrOrder, difficultyValueOk, displayName, isReadonlyAttr, nameError, rowKeysV5, seenAttrs, valuesOf } from "../../src/practice/attrs.js";

describe("attrOrder", () => {
  it("没写 scopeRows：缺省五行 + 题库里的其余属性按名字", () => {
    expect(attrOrder({}, ["课程", "公司", "出处"])).toEqual(["@platform", "公司", "题型", "难度", "@lists", "出处", "课程"]);
  });
  it("写了：照写的顺序，另一台新建的追加在末尾，不丢", () => {
    expect(attrOrder({ scopeRows: ["课程", "@lists", "公司"] }, ["课程", "出处"])).toEqual(["课程", "@lists", "公司", "出处"]);
  });
  it("重复的只留一个", () => {
    expect(attrOrder({ scopeRows: ["公司", "公司"] }, ["公司"])).toEqual(["公司"]);
  });
  it("旧的 @difficulty 读成 难度（原位；和已有的 难度 重复就只留前面那个）", () => {
    expect(attrOrder({ scopeRows: ["@platform", "@difficulty", "公司"] }, ["难度"])).toEqual(["@platform", "难度", "公司"]);
    expect(rowKeysV5(["难度", "@difficulty", "@lists"])).toEqual(["难度", "@lists"]);
  });
});

describe("displayName / nameError", () => {
  it("只读属性有固定名；公司可被 attrNames 改显示名", () => {
    expect(displayName({}, "难度")).toBe("难度");
    expect(displayName({}, "@platform")).toBe("来源");
    expect(displayName({}, "@lists")).toBe("清单");
    expect(displayName({ attrNames: { 公司: "雇主" } }, "公司")).toBe("雇主");
    expect(displayName({ attrNames: { 课程: "乱改" } }, "课程")).toBe("课程");
  });
  it("空 / 重名 / @ / 斜杠 都不行", () => {
    expect(nameError(" ", [])).not.toBeNull();
    expect(nameError("课程", ["课程"])).not.toBeNull();
    expect(nameError("@x", [])).not.toBeNull();
    expect(nameError("a/b", [])).not.toBeNull();
    expect(nameError("出处", ["课程"])).toBeNull();
    // 难度不再是 @ 占位，但用户属性仍不能叫这个名字
    expect(nameError("难度", [])).not.toBeNull();
  });
  it("只有 @ 占位只读；难度可编辑，值只能是 Easy / Medium / Hard；值对所有卡都取 attrs.难度", () => {
    expect(isReadonlyAttr("难度")).toBe(false);
    expect(isReadonlyAttr("@platform")).toBe(true);
    expect(difficultyValueOk("Hard")).toBe(true);
    expect(difficultyValueOk("Super hard")).toBe(false);
    expect(difficultyValueOk("hard")).toBe(false);
    expect(isReadonlyAttr("@lists")).toBe(true);
    expect(isReadonlyAttr("课程")).toBe(false);
    expect(valuesOf({ attrs: { 难度: ["Hard"] }, lc: { problemId: 1, slug: "a" } }, "难度")).toEqual(["Hard"]);
    expect(valuesOf({ attrs: { 难度: ["Easy"] } }, "难度")).toEqual(["Easy"]);
  });
});

describe("seenAttrs", () => {
  it("groups 的键 + 有值的公司 / 题型；空数组不算出现", () => {
    expect(seenAttrs([{ attrs: { 公司: [], 题型: ["回溯"], 课程: ["书"], 空: [] } }]).sort()).toEqual(["课程", "题型"]);
  });
  it("LeetCode 卡的 难度 不算用户属性；笔记的算", () => {
    expect(seenAttrs([{ attrs: { 难度: ["Easy"] }, lc: { problemId: 1, slug: "a" } }])).toEqual([]);
    expect(seenAttrs([{ attrs: { 难度: ["Easy"] } }])).toEqual(["难度"]);
  });
});

describe("reorderSubset / orderByKeys（卡内拖动）", async () => {
  const { reorderSubset, orderByKeys } = await import("../../src/practice/attrs.js");
  it("只看得见一部分：新顺序填回原位，隐藏的不动", () => {
    expect(reorderSubset(["a", "H", "b", "c"], ["c", "a", "b"])).toEqual(["c", "H", "a", "b"]);
    expect(reorderSubset([], ["x", "y"])).toEqual(["x", "y"]);
    expect(reorderSubset(["a"], ["b", "a"])).toEqual(["a", "b"]);
  });
  it("按 key 排；没在 order 里的保持原相对顺序、排后面", () => {
    const rows = [{ rowKey: "time" }, { rowKey: "cap" }, { rowKey: "method" }, {}];
    expect(orderByKeys(rows, ["method", "time"]).map((r) => r.rowKey)).toEqual(["method", "time", "cap", undefined]);
    expect(orderByKeys(rows, undefined)).toEqual(rows);
  });
});
