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
