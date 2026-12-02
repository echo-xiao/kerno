import { describe, expect, it } from "vitest";
import {
  cardDir,
  cardIdFor,
  coveragePath,
  extForLang,
  journeyPath,
  metaPath,
  policyPath,
  recapPath,
  problemDir,
  reviewsPath,
  solutionName,
  submissionsPath,
} from "../../src/domain/paths.js";

describe("cardIdFor / problemDir", () => {
  it("LeetCode 卡片：lc- + 四位题号 + slug", () => {
    expect(cardIdFor(347, "top-k-frequent-elements")).toBe("lc-0347-top-k-frequent-elements");
    expect(cardIdFor(1, "two-sum")).toBe("lc-0001-two-sum");
  });

  it("超过四位不截断", () => {
    expect(cardIdFor(12345, "x")).toBe("lc-12345-x");
  });

  it("目录在 cards/ 下，复盘文件叫 card.md", () => {
    expect(problemDir(104, "maximum-depth-of-binary-tree")).toBe("cards/lc-0104-maximum-depth-of-binary-tree");
    expect(metaPath(1, "two-sum")).toBe("cards/lc-0001-two-sum/meta.json");
    expect(recapPath(1, "two-sum")).toBe("cards/lc-0001-two-sum/card.md");
    expect(cardDir("lc-0001-two-sum")).toBe("cards/lc-0001-two-sum");
  });
});

describe("extForLang", () => {
  it("映射表里的 lang 用对应扩展名", () => {
    expect(extForLang("python3")).toBe(".py");
    expect(extForLang("python")).toBe(".py");
    expect(extForLang("cpp")).toBe(".cpp");
    expect(extForLang("golang")).toBe(".go");
    expect(extForLang("csharp")).toBe(".cs");
  });

  it("表外的 lang 落 .txt，不猜", () => {
    expect(extForLang("elixir")).toBe(".txt");
    expect(extForLang("")).toBe(".txt");
  });
});

describe("solutionName", () => {
  it("按 submissionId 归档，所以多语言并存不会互相覆盖", () => {
    expect(solutionName("1795842753", "python3")).toBe("solution_1795842753.py");
    expect(solutionName("1795842999", "cpp")).toBe("solution_1795842999.cpp");
  });
});

describe("仓库根目录下的路径", () => {
  it("跨题目的记录都在根目录同级，不嵌进某道题", () => {
    expect(submissionsPath("2026-11")).toBe("activity/submissions/2026-11.jsonl");
    expect(reviewsPath("2026-11")).toBe("reviews/2026-11.jsonl");
    expect(coveragePath()).toBe("activity/coverage.json");
    expect(journeyPath()).toBe("journey.json");
    expect(policyPath("pol-3f8a1c9e42b7")).toBe("policies/pol-3f8a1c9e42b7.json");
    expect(metaPath(1, "two-sum")).toBe("cards/lc-0001-two-sum/meta.json");
  });
});

describe("recapPath", () => {
  it("题解和 meta.json 在同一个目录下", () => {
    expect(recapPath(33, "search-in-rotated-sorted-array")).toBe(
      "cards/lc-0033-search-in-rotated-sorted-array/card.md",
    );
  });

  it("UI 叫「题解」，文件是 card.md（§2：不增造 solution.md）", () => {
    expect(recapPath(1, "two-sum").endsWith("/card.md")).toBe(true);
  });
});
