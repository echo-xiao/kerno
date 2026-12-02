import { getKv, setKv, type KernoDb } from "../store/db.js";
import type { UnixSeconds } from "../domain/types.js";

export const NOTICE_KEY = "notice";

/**
 * 一句一次性的话，面板上一条 note。
 *
 * 两处用它：打不开编辑器（A-4，今天是 console.log 的静默 return），
 * 和「你正在编辑而远端这份已经变了」（B-3）。
 *
 * **带时间、不清理** —— 和 `lastOverwrite` 同一个心智：一句话只在两分钟内算
 * 「刚」，过了就不说了。这样就不用在四个地方记着去清它，也不会有「清漏了
 * 于是一句过期的话一直挂着」这种事。
 */
export interface Notice {
  text: string;
  bad: boolean;
  at: UnixSeconds;
}

export const NOTICE_TTL = 120;

export async function putNotice(
  db: KernoDb,
  text: string,
  bad: boolean,
  at: UnixSeconds,
): Promise<void> {
  await setKv(db, NOTICE_KEY, { text, bad, at } satisfies Notice);
}

export async function recentNotice(db: KernoDb, now: UnixSeconds): Promise<Notice | null> {
  const n = await getKv<Notice>(db, NOTICE_KEY);
  if (!n) return null;
  return now - n.at <= NOTICE_TTL ? n : null;
}
