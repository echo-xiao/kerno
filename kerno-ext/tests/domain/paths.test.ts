import { describe, expect, it } from "vitest";
import {
  coveragePath,
  extForLang,
  journeyPath,
  metaPath,
  policyPath,
  recapPath,
  problemDir,
  reviewsPath,
  solutionFile,
  submissionsPath,
} from "../../src/domain/paths.js";

describe("problemDir", () => {
  it("题号补到四位，和迁移产出的目录名一致", () => {
    expect(problemDir(1, "two-sum")).toBe("problems/0001-two-sum");
    expect(problemDir(104, "maximum-depth-of-binary-tree")).toBe(
      "problems/0104-maximum-depth-of-binary-tree",
    );
  });

  it("超过四位不截断", () => {
    expect(problemDir(12345, "x")).toBe("problems/12345-x");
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

describe("solutionFile", () => {
  it("按 submissionId 归档，所以多语言并存不会互相覆盖", () => {
    expect(solutionFile(104, "max-depth", "1795842753", "python3")).toBe(
      "problems/0104-max-depth/solution_1795842753.py",
    );
    expect(solutionFile(104, "max-depth", "1795842999", "cpp")).toBe(
      "problems/0104-max-depth/solution_1795842999.cpp",
    );
  });
});

describe("仓库根目录下的路径", () => {
  it("跨题目的记录都在根目录同级，不嵌进某道题", () => {
    expect(submissionsPath("2026-11")).toBe("activity/submissions/2026-11.jsonl");
    expect(reviewsPath("2026-11")).toBe("reviews/2026-11.jsonl");
    expect(coveragePath()).toBe("activity/coverage.json");
    expect(journeyPath()).toBe("journey.json");
    expect(policyPath("pol-3f8a1c9e42b7")).toBe("policies/pol-3f8a1c9e42b7.json");
    expect(metaPath(1, "two-sum")).toBe("problems/0001-two-sum/meta.json");
  });
});

describe("recapPath", () => {
  it("题解和 meta.json 在同一个目录下", () => {
    expect(recapPath(33, "search-in-rotated-sorted-array")).toBe(
      "problems/0033-search-in-rotated-sorted-array/review.md",
    );
  });

  it("UI 叫「题解」，文件仍然是 review.md（§2：不增造 solution.md）", () => {
    expect(recapPath(1, "two-sum").endsWith("/review.md")).toBe(true);
  });
});
