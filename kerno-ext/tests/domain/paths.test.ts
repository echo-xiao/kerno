import { describe, expect, it } from "vitest";
import {
  cardDir,
  cardIdFor,
  cardIdOfMetaPath,
  cardMetaPath,
  cardRecapPath,
  coveragePath,
  extForLang,
  isLegacyLayout,
  journeyPath,
  policyPath,
  reviewsPath,
  solutionName,
  submissionsPath,
} from "../../src/domain/paths.js";

describe("cardIdFor / cardDir", () => {
  it("LeetCode 卡片：lc- + 四位题号 + slug", () => {
    expect(cardIdFor(347, "top-k-frequent-elements")).toBe("lc-0347-top-k-frequent-elements");
    expect(cardIdFor(1, "two-sum")).toBe("lc-0001-two-sum");
  });

  it("超过四位不截断", () => {
    expect(cardIdFor(12345, "x")).toBe("lc-12345-x");
  });

  it("目录在 cards/ 下，复盘文件叫 card.md", () => {
    expect(cardDir(cardIdFor(104, "maximum-depth-of-binary-tree"))).toBe("cards/lc-0104-maximum-depth-of-binary-tree");
    expect(cardMetaPath(cardIdFor(1, "two-sum"))).toBe("cards/lc-0001-two-sum/meta.json");
    expect(cardRecapPath(cardIdFor(1, "two-sum"))).toBe("cards/lc-0001-two-sum/card.md");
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
  });
});

describe("cardIdOfMetaPath", () => {
  it("cards/<id>/meta.json → id；别的路径 → null", () => {
    expect(cardIdOfMetaPath("cards/lc-0001-two-sum/meta.json")).toBe("lc-0001-two-sum");
    expect(cardIdOfMetaPath("cards/n-20261203-1200-x/meta.json")).toBe("n-20261203-1200-x");
    expect(cardIdOfMetaPath("cards/a/b/meta.json")).toBeNull();
    expect(cardIdOfMetaPath("cards/lc-0001-two-sum/card.md")).toBeNull();
    expect(cardIdOfMetaPath("problems/0001-two-sum/meta.json")).toBeNull();
  });
});

describe("isLegacyLayout —— 还没搬家的仓库（problems/ 有题、cards/ 没有）", () => {
  it("只有 problems/<四位>-<slug>/meta.json → 旧格式", () => {
    expect(isLegacyLayout(["journey.json", "problems/0001-two-sum/meta.json", "problems/0001-two-sum/review.md"])).toBe(true);
    expect(isLegacyLayout(["problems/12345-x/meta.json"])).toBe(true);
  });
  it("已经有 cards/*/meta.json → 不算（搬过了，或者两种都有）", () => {
    expect(isLegacyLayout(["problems/0001-two-sum/meta.json", "cards/lc-0001-two-sum/meta.json"])).toBe(false);
    expect(isLegacyLayout(["cards/lc-0001-two-sum/meta.json"])).toBe(false);
  });
  it("新仓库（只有 README）、名字不像题目目录的、更深一层的 → 不算", () => {
    expect(isLegacyLayout(["README.md"])).toBe(false);
    expect(isLegacyLayout([])).toBe(false);
    expect(isLegacyLayout(["problems/notes/meta.json"])).toBe(false);
    expect(isLegacyLayout(["problems/0001-a/sub/meta.json"])).toBe(false);
    expect(isLegacyLayout(["x/problems/0001-a/meta.json"])).toBe(false);
  });
});
