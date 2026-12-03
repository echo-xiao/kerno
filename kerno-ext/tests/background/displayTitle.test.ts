import { describe, expect, it } from "vitest";
import { displayTitle, type CnLookup } from "../../src/background/cnCatalog.js";

const l: CnLookup = {
  titleOf: (id, lang) => (id === 1 ? (lang === "zh" ? "两数之和" : "Two Sum") : null),
  topicsZhOf: () => [], topicName: (z) => z,
};

describe("displayTitle", () => {
  it("中文界面中文题名，英文界面英文题名", () => {
    expect(displayTitle(l, 1, "zh", "two-sum")).toBe("两数之和");
    expect(displayTitle(l, 1, "en", "两数之和")).toBe("Two Sum");
  });
  it("清单里没有 / 不是 LeetCode 题：用卡片自己的", () => {
    expect(displayTitle(l, 2, "zh", "The Maze III")).toBe("The Maze III");
    expect(displayTitle(l, null, "en", "堆模板")).toBe("堆模板");
  });
});
