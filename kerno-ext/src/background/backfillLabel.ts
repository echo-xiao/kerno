import { activityDay, localTime } from "../domain/dates.js";
import type { UnixSeconds } from "../domain/types.js";
import { t } from "../i18n/index.js";
import type { BackfillState } from "../platforms/leetcode/backfill.js";

const n = (x: number): string => x.toLocaleString("en-US");

/** 退避等待中的那一段「暂停到 …（原因）」。面板据它是否存在判断，不去认翻译后的文字 */
export function backfillPausedNote(s: BackfillState, now: UnixSeconds, tz: string): string | null {
  if (s.status !== "paused" || s.pausedUntil === null || s.pausedUntil <= now) return null;
  const why = s.lastError?.includes("429") ? t("bg.bf.pause429") : t("bg.bf.pauseFail");
  return t("bg.bf.pausedUntil", { time: localTime(s.pausedUntil, tz), why });
}

/** 设置页「回溯」下面那句进度。 */
export function backfillLabel(s: BackfillState, now: UnixSeconds, tz: string): string {
  const reached = s.oldestSeen === null ? null : activityDay(s.oldestSeen, tz);
  const archived = s.archived > 0 ? t("bg.bf.archived", { n: n(s.archived) }) : false;
  const progress = [reached && t("bg.bf.reached", { day: reached }), archived].filter(Boolean) as string[];
  if (s.status === "done") {
    return [t("bg.bf.done"), reached && t("bg.bf.reachedTo", { day: reached }), archived].filter(Boolean).join(" · ");
  }
  const paused = backfillPausedNote(s, now, tz);
  if (paused !== null) return [...progress, paused].join(" · ");
  if (s.target === null) return progress.length ? [...progress, t("bg.bf.stopped")].join(" · ") : t("bg.bf.recent");
  return progress.length ? [...progress, t("bg.bf.running")].join(" · ") : t("bg.bf.waiting");
}
