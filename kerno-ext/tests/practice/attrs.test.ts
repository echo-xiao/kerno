import { describe, expect, it } from "vitest";
import { attrOrder, displayName, isHidden, nameError, seenAttrs } from "../../src/practice/attrs.js";

describe("attrOrder", () => {
  it("没写 scopeRows：缺省五行 + 题库里的其余属性按名字", () => {
    expect(attrOrder({}, ["课程", "公司", "出处"])).toEqual(["@platform", "公司", "题型", "@difficulty", "@lists", "出处", "课程"]);
  });
  it("写了：照写的顺序，另一台新建的追加在末尾，不丢", () => {
    expect(attrOrder({ scopeRows: ["课程", "@lists", "公司"] }, ["课程", "出处"])).toEqual(["课程", "@lists", "公司", "出处"]);
  });
  it("重复的只留一个", () => {
    expect(attrOrder({ scopeRows: ["公司", "公司"] }, ["公司"])).toEqual(["公司"]);
  });
});

describe("displayName / isHidden / nameError", () => {
  it("只读属性有固定名；公司可被 attrNames 改显示名", () => {
    expect(displayName({}, "@difficulty")).toBe("难度");
    expect(displayName({}, "@platform")).toBe("来源");
    expect(displayName({}, "@lists")).toBe("清单");
    expect(displayName({ attrNames: { 公司: "雇主" } }, "公司")).toBe("雇主");
    expect(displayName({ attrNames: { 课程: "乱改" } }, "课程")).toBe("课程");
  });
  it("隐藏", () => {
    expect(isHidden({ scopeHidden: ["课程"] }, "课程")).toBe(true);
    expect(isHidden({}, "课程")).toBe(false);
  });
  it("空 / 重名 / @ / 斜杠 都不行", () => {
    expect(nameError(" ", [])).not.toBeNull();
    expect(nameError("课程", ["课程"])).not.toBeNull();
    expect(nameError("@x", [])).not.toBeNull();
    expect(nameError("a/b", [])).not.toBeNull();
    expect(nameError("出处", ["课程"])).toBeNull();
  });
});

describe("seenAttrs", () => {
  it("groups 的键 + 有值的公司 / 题型；空数组不算出现", () => {
    expect(seenAttrs([{ companies: [], techniques: ["回溯"], groups: { 课程: ["书"], 空: [] } }]).sort()).toEqual(["课程", "题型"]);
  });
});
