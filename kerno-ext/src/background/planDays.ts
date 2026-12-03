import { activityDay } from "../domain/dates.js";
import type { CardId, CivilDate, Policy, UnixSeconds } from "../domain/types.js";
import { projectAutoAdvance } from "../practice/autoAdvance.js";
import { inReview, platformOf } from "../practice/candidates.js";
import { EDIT_IS_COMPLETION } from "../practice/noteEdits.js";
import { cardDir } from "../domain/paths.js";
import { allLibrary, getKv, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../store/db.js";
import { reviewPlatformsOf } from "./scope.js";

/** 已推到仓库的日计划：path → { blob sha, 日期, 里面的 cardId } */
export const PLAN_DAYS_KEY = "pushedPlanDays";
/** 只看最近这么多天的计划（更早的到期早就推算完了） */
const WINDOW_DAYS = 120;
const PLAN_PATH = /^plans\/daily\/(\d{4}-\d{2}-\d{2})\.json$/;

interface StoredPlanDay {
  sha: string;
  date: CivilDate;
  cardIds: CardId[];
}

export interface PlanDaysDeps {
  db: KernoDb;
  head: string;
  /** 这次同步已经拿到的整棵树 */
  tree: ReadonlyArray<{ path: string; sha: string }>;
  /** 批量读（GraphQL，一个请求 100 份） */
  readMetas: (commitSha: string, paths: string[]) => Promise<Record<string, string | null>>;
  today: CivilDate;
}

function cardIdsIn(raw: string): CardId[] | null {
  try {
    const p = JSON.parse(raw) as { items?: unknown };
    if (!Array.isArray(p.items)) return null;
    return p.items.flatMap((i) => (i && typeof i === "object" && typeof (i as { cardId?: unknown }).cardId === "string" ? [(i as { cardId: string }).cardId] : []));
  } catch {
    return null;
  }
}

/**
 * 把仓库里的 plans/daily/*.json 刷进本地（spec any-content §6：只认**已推到仓库**的计划，
 * 两台电脑才推得出同一个结果）。按 blob sha 增量：平时一天新增一份，一个请求；没变 0 个请求。
 * 读不回来的那份保留上次的。
 */
export async function syncPlanDays(deps: PlanDaysDeps): Promise<Map<CardId, CivilDate[]>> {
  const prev = (await getKv<Record<string, StoredPlanDay>>(deps.db, PLAN_DAYS_KEY)) ?? {};
  const oldest = addDays(deps.today, -WINDOW_DAYS);
  const wanted = deps.tree.flatMap((e) => {
    const m = PLAN_PATH.exec(e.path);
    return m && m[1]! >= oldest ? [{ path: e.path, sha: e.sha, date: m[1]! }] : [];
  });
  const stale = wanted.filter((w) => prev[w.path]?.sha !== w.sha);
  const contents = stale.length === 0 ? {} : await deps.readMetas(deps.head, stale.map((w) => w.path));
  const next: Record<string, StoredPlanDay> = {};
  for (const w of wanted) {
    const cached = prev[w.path];
    if (cached && cached.sha === w.sha) {
      next[w.path] = cached;
      continue;
    }
    const raw = contents[w.path];
    const ids = raw ? cardIdsIn(raw) : null;
    if (ids) next[w.path] = { sha: w.sha, date: w.date, cardIds: ids };
    else if (cached) next[w.path] = cached;
  }
  await setKv(deps.db, PLAN_DAYS_KEY, next);
  return daysByCard(next);
}

function daysByCard(stored: Record<string, StoredPlanDay>): Map<CardId, CivilDate[]> {
  const out = new Map<CardId, CivilDate[]>();
  for (const p of Object.values(stored)) {
    for (const id of p.cardIds) out.set(id, [...(out.get(id) ?? []), p.date]);
  }
  return out;
}

export async function storedPlanDays(db: KernoDb): Promise<Map<CardId, CivilDate[]>> {
  return daysByCard((await getKv<Record<string, StoredPlanDay>>(db, PLAN_DAYS_KEY)) ?? {});
}

function addDays(day: CivilDate, n: number): CivilDate {
  const t = Date.parse(`${day}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * 笔记 / 网页卡片的自动升级（spec any-content §6）：从 meta 里的 schedule 按已推的计划推算，
 * 写进本地题库（不写 meta、不发请求、不产生 commit）。每次同步、每天第一次心跳各跑一次，
 * 推几遍结果都一样（总是从 meta 那一份推）。
 *
 * card.md 有还没记过的修改（tree 里的 sha ≠ cardSha）：这一轮不推，交给「改了 = 完成」那条路，
 * 免得同一天既自动升一级、又因为修改再升一级。
 */
export async function projectNoteSchedules(
  db: KernoDb,
  opts: { today: CivilDate; tree?: ReadonlyArray<{ path: string; sha: string }>; days?: Map<CardId, CivilDate[]> },
): Promise<number> {
  const policy = await getKv<Policy>(db, "policy");
  if (!policy) return 0;
  const days = opts.days ?? (await storedPlanDays(db));
  const platforms = await reviewPlatformsOf(db);
  const shaOf = opts.tree ? new Map(opts.tree.map((e) => [e.path, e.sha])) : null;
  const changed: LibraryEntry[] = [];
  for (const e of await allLibrary(db)) {
    if (!EDIT_IS_COMPLETION.has(platformOf(e))) continue;
    const base = e.metaSchedule ?? e.schedule;
    const pendingEdit = shaOf !== null && e.cardSha != null && (shaOf.get(`${cardDir(e.cardId)}/card.md`) ?? e.cardSha) !== e.cardSha;
    // 来源没勾 / 跳过的不跑自动升级，stage 原地不动（spec §6）
    const next =
      !inReview(e, platforms) || pendingEdit ? base : projectAutoAdvance(base, days.get(e.cardId) ?? [], opts.today, policy.intervals);
    if (JSON.stringify(next) !== JSON.stringify(e.schedule) || e.metaSchedule === undefined) {
      changed.push({ ...e, schedule: next, metaSchedule: base });
    }
  }
  if (changed.length > 0) await putLibrary(db, changed);
  return changed.filter((e) => e.schedule !== e.metaSchedule).length;
}

/** 每天第一次心跳补推一次（跨了午夜、HEAD 没变时同步那条路不会跑）。纯本地 */
export async function projectOncePerDay(db: KernoDb, now: UnixSeconds): Promise<void> {
  const policy = await getKv<Policy>(db, "policy");
  if (!policy) return;
  const today = activityDay(now, policy.timezone);
  if ((await getKv<CivilDate>(db, PROJECTED_ON_KEY)) === today) return;
  await projectNoteSchedules(db, { today });
  await setKv(db, PROJECTED_ON_KEY, today);
}

const PROJECTED_ON_KEY = "notesProjectedOn";
