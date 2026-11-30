import { staleMetas, type TreeEntry } from "../library/index.js";
import { planToday, type DailyPlan, type PracticeMode } from "../practice/planToday.js";
import { ANY_SCOPE } from "../practice/candidates.js";
import type { Limits } from "../practice/quota.js";
import {
  allLibrary,
  getKv,
  librarySHAs,
  putLibrary,
  setKv,
  commitCapture,
  type KernoDb,
  type LibraryEntry,
} from "../store/db.js";
import type { CivilDate, ProblemMeta, UnixSeconds } from "../domain/types.js";

export interface LibraryDeps {
  db: KernoDb;
  head: () => Promise<string>;
  tree: (commitSha: string) => Promise<TreeEntry[]>;
  readMetas: (commitSha: string, paths: string[]) => Promise<Record<string, string | null>>;
}

function entryFrom(path: string, sha: string, raw: string): LibraryEntry | null {
  let meta: ProblemMeta;
  try {
    meta = JSON.parse(raw) as ProblemMeta;
  } catch {
    return null;
  }
  if (typeof meta.problemId !== "number") return null;
  return {
    problemId: meta.problemId,
    path,
    blobSha: sha,
    slug: meta.slug,
    title: meta.title,
    difficulty: meta.difficulty,
    techniques: meta.techniques,
    companies: Array.isArray(meta.companies) ? (meta.companies as string[]) : null,
    lastAcceptedAt: meta.lastAcceptedAt,
    schedule: meta.schedule,
  };
}

/**
 * 把题库刷进本地索引。
 *
 * 一次 tree（实测 975ms）拿到全部 blob SHA，只重读变了的那几个 —— 全量 414 道题
 * 逐个读 blob 是 78 秒和 414 个请求，而这条路平时是 0 个请求。
 */
export async function syncLibrary(
  deps: LibraryDeps,
): Promise<{ read: number; skipped: number; broken: string[] }> {
  const commitSha = await deps.head();
  const entries = await deps.tree(commitSha);
  const known = await librarySHAs(deps.db);
  const { fetch } = staleMetas(entries, known);

  if (fetch.length === 0) return { read: 0, skipped: known.size, broken: [] };

  const contents = await deps.readMetas(
    commitSha,
    fetch.map((e) => e.path),
  );

  const good: LibraryEntry[] = [];
  const broken: string[] = [];
  for (const e of fetch) {
    const raw = contents[e.path];
    // 读不回来就跳过：宁可索引里少一道题，也不要一条「存在但没有内容」的记录 ——
    // 后者会被当成一道没有调度的题排进队列。
    if (raw === null || raw === undefined) continue;
    const entry = entryFrom(e.path, e.sha, raw);
    if (entry) good.push(entry);
    else broken.push(e.path);
  }

  if (good.length > 0) await putLibrary(deps.db, good);
  return { read: good.length, skipped: known.size - broken.length, broken };
}

export interface PlanDeps {
  db: KernoDb;
  today: CivilDate;
  timezone: string;
  policyVersion: string;
  limits: Limits;
  mode: PracticeMode;
  now: () => UnixSeconds;
  writerId: string;
  newId: (prefix: string) => string;
}

/**
 * 保证今天有一份计划。已经有了就原样返回 —— §7：前后台重启不重复抽题。
 *
 * 索引为空时**不生成计划**：那会得到一份空队列，而「今天没有要复习的」和
 * 「我还没读到题库」是两个不同的断言，界面必须能分开说。
 */
export async function ensureTodayPlan(deps: PlanDeps): Promise<DailyPlan | null> {
  const existing = await getKv<DailyPlan>(deps.db, "dailyPlan");
  if (existing && existing.date === deps.today) return existing;

  const library = await allLibrary(deps.db);
  if (library.length === 0) return null;

  const events = await deps.db.getAllFromIndex("events", "byDay", deps.today);
  const { plan, version } = planToday({
    library,
    events,
    mode: deps.mode,
    limits: deps.limits,
    mainList: [],              // 真题单由 Task 8 接上
    scope: ANY_SCOPE,          // 真范围由 Task 8 接上
    listMembers: null,
    today: deps.today,
    timezone: deps.timezone,
    policyVersion: deps.policyVersion,
    createdAt: deps.now(),
  });

  await commitCapture(deps.db, {
    records: [],
    events: [],
    advances: [],
    entry: {
      opId: deps.newId("op"),
      writerId: deps.writerId,
      ops: [{ kind: "plan", plan, version }],
      status: "pending",
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
      createdAt: deps.now(),
    },
  });
  await setKv(deps.db, "dailyPlan", plan);
  return plan;
}
