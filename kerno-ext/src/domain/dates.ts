import type { CivilDate, UnixSeconds } from "./types.js";

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export function activityDay(ts: UnixSeconds, tz: string): CivilDate {
  // en-CA 的 numeric 日期格式本身就是 YYYY-MM-DD
  return formatter(tz).format(new Date(ts * 1000));
}

export function monthKey(ts: UnixSeconds, tz: string): string {
  return activityDay(ts, tz).slice(0, 7);
}

export function addDaysLocal(day: CivilDate, n: number): CivilDate {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  // UTC 正午做载体：公历日加法与时区、夏令时无关
  const base = Date.UTC(y, m - 1, d, 12);
  const moved = new Date(base + n * 86_400_000);
  const yy = moved.getUTCFullYear().toString().padStart(4, "0");
  const mm = (moved.getUTCMonth() + 1).toString().padStart(2, "0");
  const dd = moved.getUTCDate().toString().padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function isOnOrBefore(a: CivilDate, b: CivilDate): boolean {
  return a <= b; // "YYYY-MM-DD" 的字典序就是时间序
}

export function daysAgo(ts: UnixSeconds, days: number): UnixSeconds {
  return ts - days * 86_400;
}

/**
 * 两个当地日之间差几天。`b - a`，`a` 在前为正。
 *
 * CivilDate 是「YYYY-MM-DD」，没有时刻也没有时区，所以用 UTC 午夜做算术
 * 是正确的而不是将就：两个无时刻的日子之间的距离与任何时区无关，
 * 夏令时也动不了它。拿时间戳相减再除 86400 才会在回拨那天差一小时。
 */
export function daysBetween(a: CivilDate, b: CivilDate): number {
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

const timeFmtCache = new Map<string, Intl.DateTimeFormat>();

/**
 * 当地时刻 `HH:mm`，24 小时制。分享图上写的就是它 —— 图是静态的，
 * 「2 小时前」过一会儿就错了，所以只写绝对时刻。
 * `hourCycle: "h23"`：不写的话有的 locale 会把午夜写成 `24:05`。
 */
export function localTime(ts: UnixSeconds, tz: string): string {
  let f = timeFmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    timeFmtCache.set(tz, f);
  }
  return f.format(new Date(ts * 1000));
}
