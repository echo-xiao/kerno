import { getKv, setKv, type KernoDb } from "../store/db.js";
import { GitError } from "../sync/gitClient.js";
import type { PreflightProblem } from "../auth/deviceFlow.js";
import { getRepo, putRepo, type RepoRef } from "./repo.js";
import { t } from "../i18n/index.js";

/** 选仓库那一屏的一行。公开仓库要在选之前就知道 —— 题解会被所有人看见 */
export interface RepoChoice extends RepoRef {
  private: boolean;
}

/**
 * 最近一次前置检查**失败**的结果。成功就清掉。
 *
 * `unknown` 是前置检查本身没做完（断网、GitHub 5xx…）—— 不记的话，
 * 状态会一直停在「正在检查」，而那一态没有按钮。
 */
export const LAST_PREFLIGHT_KEY = "lastPreflight";
export type ConnectProblem = PreflightProblem | "unknown";
export interface LastPreflight {
  ok: false;
  problem: ConnectProblem;
  detail: string;
}

const API = "https://api.github.com";

export interface ListDeps {
  token: () => Promise<string>;
  /** 401 时告诉调用方（授权失效要落盘），和 gitClient 同一个口子 */
  onUnauthorized?: () => Promise<void>;
  fetchImpl?: typeof fetch;
}

/**
 * 能选的仓库 = 这个 App 装到了的、而且你能推的。
 *
 * **只列这两个接口给的，不列 `/user/repos`**（spec §3.3）：App 对账号下全部公开仓库
 * 自动有只读权限，`/user/repos` 会把它们全列出来，而选了一个公开仓库的结果是
 * 第一次推送 403。
 *
 * 真机还没调过（spec §八），是照 REST 文档写的：
 * - `GET /user/installations` → `{ installations: [{ id, ... }] }`
 * - `GET /user/installations/{id}/repositories` → `{ repositories: [{ name, owner.login,
 *   default_branch, private, permissions.push }] }`
 */
export async function listRepoChoices(deps: ListDeps): Promise<RepoChoice[]> {
  const installations = await paged<{ id: number }>(
    deps,
    `${API}/user/installations?per_page=100`,
    "installations",
  );
  const out: RepoChoice[] = [];
  for (const inst of installations) {
    const repos = await paged<{
      name: string;
      owner: { login: string };
      default_branch: string;
      private: boolean;
      permissions?: { push?: boolean };
    }>(deps, `${API}/user/installations/${inst.id}/repositories?per_page=100`, "repositories");
    for (const r of repos) {
      // 只收能推的：App 装上了而你只有读权限（比如别人组织里的仓库），选了也写不进去
      if (r.permissions?.push !== true) continue;
      out.push({ owner: r.owner.login, repo: r.name, branch: r.default_branch, private: r.private });
    }
  }
  const key = (r: RepoChoice): string => `${r.owner}/${r.repo}`.toLowerCase();
  return out.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** 跟着 `Link: rel="next"` 一页一页取，直到没有下一页 */
async function paged<T>(deps: ListDeps, first: string, field: string): Promise<T[]> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const all: T[] = [];
  let url: string | null = first;
  while (url) {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        headers: {
          Authorization: `Bearer ${await deps.token()}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
    } catch (err) {
      throw new GitError("network", 0, err instanceof Error ? err.message : String(err));
    }
    if (!res.ok) {
      const text = await res.text();
      if (res.status === 401 && deps.onUnauthorized) {
        await deps.onUnauthorized().catch((e: unknown) => console.log("[kerno] 401 善后失败:", String(e)));
      }
      const kind = res.status === 401 ? "auth" : res.status === 403 ? "forbidden" : "other";
      throw new GitError(kind, res.status, `GitHub ${res.status}: ${text.slice(0, 200)}`);
    }
    const body = (await res.json()) as Record<string, unknown>;
    all.push(...((body[field] as T[] | undefined) ?? []));
    url = nextLink(res.headers.get("link"));
  }
  return all;
}

function nextLink(link: string | null): string | null {
  if (!link) return null;
  for (const part of link.split(",")) {
    const m = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (m) return m[1] ?? null;
  }
  return null;
}

/**
 * 列表**不落盘**，只在「选仓库」期间放内存（spec §3.3）。worker 被杀就重列一次，
 * 几百毫秒。按 db 分开存只是为了测试互不干扰。
 */
export interface RepoListing {
  /** null = 还没列 / 列失败 */
  repos: RepoChoice[] | null;
  listError: string | null;
}
const listings = new WeakMap<KernoDb, RepoListing>();

export function repoListing(db: KernoDb): RepoListing {
  return listings.get(db) ?? { repos: null, listError: null };
}

/** 正在等新仓库（repoWatch）。和列表一样只放内存：worker 被杀，循环也没了，这里跟着回到 false */
const watchingFlags = new WeakMap<KernoDb, boolean>();
export function repoWatching(db: KernoDb): boolean {
  return watchingFlags.get(db) ?? false;
}
export function setRepoWatching(db: KernoDb, on: boolean): void {
  watchingFlags.set(db, on);
}

export function clearRepoListing(db: KernoDb): void {
  listings.delete(db);
}

/**
 * 正在跑的那一次列表。连点「刷新 / 重试」、等新仓库的快照和每一轮、面板进屏时的那次列表
 * —— 撞在一起时都等同一个，不各发一套请求（用户底线：不让 GitHub 限流）。
 */
const listingInFlight = new WeakMap<KernoDb, Promise<void>>();

export function refreshRepoListing(db: KernoDb, list: () => Promise<RepoChoice[]>): Promise<void> {
  const running = listingInFlight.get(db);
  if (running) return running;
  const p = refreshRepoListingOnce(db, list).finally(() => listingInFlight.delete(db));
  listingInFlight.set(db, p);
  return p;
}

/** 正在等新仓库时认出来、但不够格自动选的那一个（公开的 / 不叫 kerno-data）：列表里替人压着它 */
const suggestions = new WeakMap<KernoDb, RepoRef | null>();
export function repoSuggestion(db: KernoDb): RepoRef | null {
  return suggestions.get(db) ?? null;
}
export function setRepoSuggestion(db: KernoDb, r: RepoRef | null): void {
  suggestions.set(db, r);
}

async function refreshRepoListingOnce(
  db: KernoDb,
  list: () => Promise<RepoChoice[]>,
): Promise<void> {
  try {
    listings.set(db, { repos: await list(), listError: null });
  } catch (err) {
    console.log("[kerno] 列仓库失败:", String(err));
    listings.set(db, { repos: null, listError: listErrorText(err) });
  }
}

function listErrorText(err: unknown): string {
  if (err instanceof GitError) {
    if (err.kind === "network") return t("bg.repoOffline");
    if (err.kind === "auth") return t("bg.repoAuth");
    return t("bg.repoListStatus", { status: err.status });
  }
  return t("bg.repoListFail", { err: String(err) });
}

type Refusal = { ok: false; reason: string };

/** 已经连着一个仓库了 —— 换仓库是数据迁移的问题，首版不做（spec「不做」） */
async function refuseIfConnected(db: KernoDb): Promise<Refusal | null> {
  if (await getKv<unknown>(db, "policy")) {
    const reason = t("bg.repoAlready");
    console.log("[kerno] 选仓库被拒：", reason);
    return { ok: false, reason };
  }
  return null;
}

/** 名字是一段（不带斜杠、不空）：它们要拼进 API 的路径 */
const SEGMENT = /^[A-Za-z0-9._-]+$/;
const BRANCH = /^[^\s~^:?*[\\]+$/;

/**
 * 选一个仓库：写 kv `repo` → 立刻跑 connect（前置检查 + 写 journey/policy）。
 * 检查失败由 connect 记进 lastPreflight，界面据此说人话。
 */
export async function chooseRepo(
  db: KernoDb,
  choice: RepoRef,
  connect: () => Promise<unknown>,
): Promise<{ ok: true } | Refusal> {
  const refused = await refuseIfConnected(db);
  if (refused) return refused;
  if (!SEGMENT.test(choice.owner) || !SEGMENT.test(choice.repo) || !BRANCH.test(choice.branch)) {
    const reason = t("bg.repoBadName", { repo: `${choice.owner}/${choice.repo}@${choice.branch}` });
    console.log("[kerno] 选仓库被拒：", reason);
    return { ok: false, reason };
  }
  // 列表在手的时候只认列表里的：选错仓库的代价是往别人的仓库里写东西
  const listed = repoListing(db).repos;
  if (listed && !listed.some((r) => r.owner === choice.owner && r.repo === choice.repo)) {
    const reason = t("bg.repoNotListed", { repo: `${choice.owner}/${choice.repo}` });
    console.log("[kerno] 选仓库被拒：", reason);
    return { ok: false, reason };
  }
  await putRepo(db, { owner: choice.owner, repo: choice.repo, branch: choice.branch });
  await setKv(db, LAST_PREFLIGHT_KEY, null);
  // 等新仓库时压着的那个（可能是公开的）作废：选定了就不再替人压着它
  setRepoSuggestion(db, null);
  console.log(`[kerno] 选了仓库 -> ${choice.owner}/${choice.repo}@${choice.branch}`);
  await connect();
  return { ok: true };
}

/**
 * 「换一个仓库」—— 只在检查失败 / 还没连上时有（还没写过任何东西，换是安全的）。
 * 已经连着就拒，仓库一个字不动。
 */
export async function changeRepo(db: KernoDb): Promise<{ ok: true } | Refusal> {
  const refused = await refuseIfConnected(db);
  if (refused) return refused;
  const was = await getRepo(db);
  await setKv(db, "repo", null);
  await setKv(db, LAST_PREFLIGHT_KEY, null);
  // 放下的那个仓库不该回到列表时又被压着（它可能是公开的）
  setRepoSuggestion(db, null);
  // 回到选仓库那一屏要重新列（刚才可能去 GitHub 装了 App）
  clearRepoListing(db);
  console.log(`[kerno] 换一个仓库：放下 ${was ? `${was.owner}/${was.repo}` : "（没选过）"}`);
  return { ok: true };
}

const sameRepo = (a: RepoRef, b: RepoRef): boolean =>
  a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();

/** `after` 里 `before` 没有的那些（按 owner+repo 比，分支 / 可见性变了不算新） */
export function newRepos(before: readonly RepoChoice[], after: readonly RepoChoice[]): RepoChoice[] {
  return after.filter((a) => !before.some((b) => sameRepo(a, b)));
}

/** 「新建私有仓库」打开的建仓页预填的名字（view.ts 的 NEW_REPO_URL） */
export const NEW_REPO_NAME = "kerno-data";

/**
 * 「新建私有仓库」那条路：人去 GitHub 建好、装上 Kerno 之后，列表里会多出来一个。
 *
 * 自动选要同时满足：**有且只有一个**新的、它是**私有**的、名字是 **kerno-data**（不分大小写）。
 * 只看「新」不够：第一次用的人「之前」是空列表，而自动开的安装页上他可以把 App 装到
 * 一个早就有的仓库（可能是公开的）—— 它同样「新出现」，选了就是往那个仓库里写题解。
 * 不满足的交给人在列表里挑（watcher 会把那一个压着，但「开始迁移」要人点）。
 */
export function pickNewRepo(before: readonly RepoChoice[], after: readonly RepoChoice[]): RepoChoice | null {
  const fresh = newRepos(before, after);
  const only = fresh.length === 1 ? (fresh[0] ?? null) : null;
  if (!only || only.private !== true || only.repo.toLowerCase() !== NEW_REPO_NAME) return null;
  return only;
}
