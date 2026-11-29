import { describe, expect, it } from "vitest";
import { CONFIG } from "../src/config.js";

describe("CONFIG", () => {
  it("间隔数组逐字来自规格", () => {
    expect(CONFIG.intervals).toEqual([1, 3, 7, 14, 30, 60]);
  });

  it("首次回溯与翻页上限有值", () => {
    // 规则是「必须有边界，触顶要标不完整」；天数本身是可以按实测调的标定值。
    // 2026-11-29 从 30 调到 3：实测 58 条提交/天，30 天的首连要上千次详情查询。
    expect(CONFIG.lookbackDays).toBe(3);
    expect(CONFIG.maxPages).toBe(120);
  });
});
