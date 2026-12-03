import type { Round } from "../practice/round.js";
import { listPathsOf, staleMetas, type TreeEntry } from "../library/index.js";
import { parseList, type ParsedList } from "../library/lists.js";
import { planToday, type DailyPlan, type PracticeMode } from "../practice/planToday.js";
import type { Scope } from "../practice/candidates.js";
import type { Limits } from "../practice/quota.js";
import {
  allLibrary,
  getKv,
  librarySHAs,
  putLibrary,
  setKv,
  commitCapture,
  validEventsOn,
  type KernoDb,
  type LibraryEntry,
} from "../store/db.js";
import type { CivilDate, UnixSeconds } from "../domain/types.js";
import { decodeMeta } from "../domain/metaCodec.js";
import { PREVIOUS_PLAN_KEY } from "./pipeline.js";

export interface LibraryDeps {
  db: KernoDb;
  head: () => Promise<string>;
  tree: (commitSha: string) => Promise<TreeEntry[]>;
  /** 按路径批量读 blob。名字里的 meta 是历史 —— 题单也走这条路 */
  readMetas: (commitSha: string, paths: string[]) => Promise<Record<string, string | null>>;
}

export interface StoredList extends ParsedList {
  /** 缓存键：和仓库 tree 里的 blob SHA 一致就不用重读 */
  blobSha: string;
}

/**
 * 把题单刷进本地（kv `lists`）。
 *
 * 和题库走同一条路：一次 tree 拿到全部 blob SHA，只重读变了的那几份。
 * 不新建 object store —— 题单是几个文件，不是几百条记录。
 *
 * 读不回来的那份**保留上次有效版本**（§8.2：文件错误只隔离该题单，不让其他
 * 内容一起消失）。把它当成空题单，会让「网络抖了一下」表现为「用户的题单空了」，
 * 进而排出一份没有新题的计划。
 */
export async function syncLists(deps: LibraryDeps): Promise<{ read: number; kept: number }> {
  const commitSha = await deps.head();
  const entries = listPathsOf(await deps.tree(commitSha));
  const previous = (await getKv<StoredList[]>(deps.db, "lists")) ?? [];
  const byId = new Map(previous.map((l) => [l.listId, l]));

  const stale = entries.filter((e) => byId.get(e.path)?.blobSha !== e.sha);
  const contents =
    stale.length === 0
      ? {}
      : await deps.readMetas(
          commitSha,
          stale.map((e) => e.path),
        );

  let read = 0;
  let kept = 0;
  const next: StoredList[] = [];
  for (const e of entries) {
    const cached = byId.get(e.path);
    if (cached && cached.blobSha === e.sha) {
      next.push(cached);
      continue;
    }
    const raw = contents[e.path];
    if (raw === null || raw === undefined) {
      if (cached) {
        next.push(cached);
        kept += 1;
      }
      continue;
    }
    next.push({ ...parseList(e.path, raw), blobSha: e.sha });
    read += 1;
  }

  // 整份替换而不是合并：树里没有的题单就是被删了，留着它会让 picker 里
  // 出现一份点下去筛不出任何题的题单。
  await setKv(deps.db, "lists", next);
  return { read, kept };
}

/**
 * `ProblemMeta.companies` 的类型是 `unknown` —— 迁移写进去的是 `null`，
 * 而采集将来写进去的是字符串数组。两种都要能读，脏的要安静地变成「不知道」。
 *
 * 一道题的脏字段不该让整个索引读不出来（§8.2 隔离错误的同一精神），
 * 所以这里**不抛异常**：不是字符串数组就是 null。
 */
function companiesOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const strings = value.filter((v): v is string => typeof v === "string");
  // 混了非字符串就整条当没有：半份公司列表会筛出一个解释不了的结果
  return strings.length === value.length ? strings : null;
}

export function entryFrom(path: string, sha: string, raw: string): LibraryEntry | null {
  // v1 / v2 / v3 都读成扁平的（spec §13）
  const meta = decodeMeta(raw);
  if (!meta || typeof meta.problemId !== "number") return null;
  return {
    problemId: meta.problemId,
    path,
    blobSha: sha,
    slug: meta.slug,
    title: meta.title,
    difficulty: meta.difficulty,
    techniques: meta.techniques,
    companies: companiesOf(meta.companies),
    lastAcceptedAt: meta.lastAcceptedAt,
    schedule: meta.schedule,
    noteTags: meta.noteTags ?? [],
    createdAt: meta.createdAt ?? null,
    updatedAt: meta.updatedAt ?? null,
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
  /** 范围与题单由调用方取好传进来：这个函数负责排计划，不负责决定范围 */
  scope: Scope;
  listMembers: ReadonlySet<number> | null;
  mainList: readonly number[];
  mainListId: string | null;
  /** 轮次方式下当前 active 的那一轮；缺省 = 阶梯方式 */
  round?: Round | null;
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

  const events = await validEventsOn(deps.db, deps.today);
  const { plan, version } = planToday({
    library,
    events,
    mode: deps.mode,
    limits: deps.limits,
    mainList: deps.mainList,
    scope: deps.scope,
    listMembers: deps.listMembers,
    mainListId: deps.mainListId,
    today: deps.today,
    timezone: deps.timezone,
    policyVersion: deps.policyVersion,
    createdAt: deps.now(),
    round: deps.round ?? null,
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
  // 被换下的那份留一份：跨午夜那一发要在它上面标 origin 项（§7.2，pipeline 读）。
  // 只留**前一份**，不攒历史 —— 只认前一个当地日，更早的用不上。
  if (existing && existing.date !== deps.today) await setKv(deps.db, PREVIOUS_PLAN_KEY, existing);
  await setKv(deps.db, "dailyPlan", plan);
  return plan;
}
