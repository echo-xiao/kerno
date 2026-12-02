import { describe, expect, it } from "vitest";
import { activityDay, addDaysLocal, daysAgo, daysBetween, isOnOrBefore, localTime, monthKey } from "../../src/domain/dates.js";

const LA = "America/Los_Angeles";

describe("activityDay", () => {
  it("把 unix 秒按时区折成当地日", () => {
    // 1795842753 = 2026-11-28 05:12:33 UTC（spike 1 样本那一条）
    expect(activityDay(1795842753, "UTC")).toBe("2026-11-28");
  });

  it("同一时刻在不同时区可以是不同的日期 —— spike 1 第一批数据就撞上了", () => {
    expect(activityDay(1795842753, LA)).toBe("2026-11-27");
  });
});

describe("monthKey", () => {
  it("跟着当地日走，不跟 UTC", () => {
    expect(monthKey(1795842753, "UTC")).toBe("2026-11");
    // 2026-12-01 03:00 UTC = 2026-11-30 19:00 PST
    expect(monthKey(Date.UTC(2026, 11, 1, 3) / 1000, LA)).toBe("2026-11");
  });
});

describe("addDaysLocal", () => {
  it("在公历日上加天数，跨月跨年都对", () => {
    expect(addDaysLocal("2026-11-29", 3)).toBe("2026-12-02");
    expect(addDaysLocal("2026-12-30", 3)).toBe("2027-01-02");
  });

  it("夏令时那天也只是加一天 —— 公历日加法不碰小时", () => {
    // 美国 2027-03-14 是春季跳钟日；按 24 小时毫秒数算会得到 03-14 的同一天
    expect(addDaysLocal("2027-03-13", 1)).toBe("2027-03-14");
    expect(addDaysLocal("2027-03-14", 1)).toBe("2027-03-15");
  });

  it("间隔数组里的每一档都能从同一天算出来", () => {
    expect([1, 3, 7, 14, 30, 60].map((n) => addDaysLocal("2026-11-29", n))).toEqual([
      "2026-11-30",
      "2026-12-02",
      "2026-12-06",
      "2026-12-13",
      "2026-12-29",
      "2027-01-28",
    ]);
  });
});

describe("isOnOrBefore", () => {
  it("到期日不晚于完成日就算到期", () => {
    expect(isOnOrBefore("2026-11-28", "2026-11-29")).toBe(true);
    expect(isOnOrBefore("2026-11-29", "2026-11-29")).toBe(true);
    expect(isOnOrBefore("2026-11-30", "2026-11-29")).toBe(false);
  });
});

describe("daysAgo", () => {
  it("回溯边界是时刻减天数，不是公历日", () => {
    expect(daysAgo(1_000_000_000, 30)).toBe(1_000_000_000 - 30 * 86400);
  });
});

describe("daysBetween", () => {
  it("同一天是 0", () => {
    expect(daysBetween("2026-11-29", "2026-11-29")).toBe(0);
  });

  it("按当地日算，不按毫秒差 —— 跨月、跨年都只是数日子", () => {
    expect(daysBetween("2026-11-26", "2026-11-29")).toBe(3);
    expect(daysBetween("2026-11-30", "2026-12-02")).toBe(2);
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
  });

  it("夏令时切换当周照样是整数天 —— CivilDate 没有时刻，不会差一小时", () => {
    // 美国 2026-11-01 回拨一小时
    expect(daysBetween("2026-10-31", "2026-11-02")).toBe(2);
  });

  it("反向是负数", () => {
    expect(daysBetween("2026-11-29", "2026-11-26")).toBe(-3);
  });
});

describe("localTime", () => {
  it("按时区折成当地 24 小时制 HH:mm", () => {
    // 2026-12-02 05:43 UTC = 洛杉矶 12-01 21:43
    expect(localTime(1796190180, LA)).toBe("21:43");
    expect(localTime(1796190180, "UTC")).toBe("05:43");
  });

  it("午夜写 00，不写 24", () => {
    // 2026-12-02 08:05 UTC = 洛杉矶 12-02 00:05
    expect(localTime(1796198700, LA)).toBe("00:05");
  });
});
