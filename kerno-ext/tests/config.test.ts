import { describe, expect, it } from "vitest";
import { CONFIG } from "../src/config.js";

describe("CONFIG", () => {
  it("间隔数组逐字来自规格", () => {
    expect(CONFIG.intervals).toEqual([1, 3, 7, 14, 30, 60]);
  });

  it("首次回溯与翻页上限有值", () => {
    expect(CONFIG.lookbackDays).toBe(30);
    expect(CONFIG.maxPages).toBe(120);
  });
});
