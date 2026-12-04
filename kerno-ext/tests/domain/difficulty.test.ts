import { expect, it } from "vitest";
import { difficultyLevel } from "../../src/domain/attrNames.js";

it("difficultyLevel：难度值认成三档之一，不分大小写、去首尾空白；认不出 → null（分享卡的行和页脚用这同一个判断）", () => {
  expect(["Easy", "easy", " MEDIUM ", "Hard", "hard"].map(difficultyLevel)).toEqual(["easy", "easy", "medium", "hard", "hard"]);
  expect([null, "", "超难", "Med."].map(difficultyLevel)).toEqual([null, null, null, null]);
});
