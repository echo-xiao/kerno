import { CONFIG } from "../config.js";
import {
  RefreshRejected,
  needsRefresh,
  preflight,
  refreshTokens,
  type Tokens,
} from "../auth/deviceFlow.js";
import { loseAuth } from "./auth.js";
import { LAST_PREFLIGHT_KEY, changeRepo, type ConnectProblem, type LastPreflight } from "./repos.js";
import { buildPolicy } from "../practice/policy.js";
import { commitCapture, getKv, setKv, type KernoDb, type OutboxEntry } from "../store/db.js";
import { GitError, makeGitClient, type GitClient } from "../sync/gitClient.js";
import type { Journey, Policy, UnixSeconds } from "../domain/types.js";
import { requireRepo } from "./repo.js";
import { makeLibraryClient } from "../library/client.js";
import { backfillState, setBackfillTarget } from "../platforms/leetcode/history.js";
import { lcHost } from "./sourceHost.js";
import { t } from "../i18n/index.js";

export async function getWriterId(db: KernoDb): Promise<string> {
  const existing = await getKv<string>(db, "writerId");
  if (existing) return existing;
  const id = `w-${crypto.randomUUID()}`;
  await setKv(db, "writerId", id);
  return id;
}

export async function getTokens(db: KernoDb): Promise<Tokens | null> {
  return getKv<Tokens>(db, "tokens");
}

export async function putTokens(db: KernoDb, tokens: Tokens): Promise<void> {
  await setKv(db, "tokens", tokens);
}

/**
 * 过期前两分钟就用 refresh 换新的。
 *
 * 换不到分两种（spec §六）：
 * - GitHub **明确拒了**（`RefreshRejected`）→ 授权失效：清 tokens、记 authLost，
 *   抛 auth 让 outbox 走 authRequired。设置页因此变成「重新授权」
 * - 断网之类 → token 原样留着，照样抛，下一轮再换。**断网不是授权失效**
 */
export function tokenProvider(
  db: KernoDb,
  now: () => UnixSeconds,
  fetchImpl: typeof fetch = fetch,
): () => Promise<string> {
  return async () => {
    const tokens = await getTokens(db);
    if (!tokens) throw new GitError("auth", 401, "还没授权");
    if (!needsRefresh(tokens, now())) return tokens.accessToken;
    return (await refreshOnce(db, now, fetchImpl, tokens)).accessToken;
  };
}

/**
 * 同一时刻只换一次。
 *
 * refresh token 是**一次性**的：flush、pollRemote、刷题解同时发现快过期，各换各的，
 * 第二个必被 `bad_refresh_token` 拒 —— 原先那只是一次瞬时失败，而现在「被拒」会
 * 清掉 token，于是并发会把**刚换来的好 token** 判成失效。
 */
const refreshing = new WeakMap<KernoDb, Promise<Tokens>>();

function refreshOnce(
  db: KernoDb,
  now: () => UnixSeconds,
  fetchImpl: typeof fetch,
  tokens: Tokens,
): Promise<Tokens> {
  const inflight = refreshing.get(db);
  if (inflight) return inflight;
  const p = doRefresh(db, now, fetchImpl, tokens).finally(() => refreshing.delete(db));
  refreshing.set(db, p);
  return p;
}

async function doRefresh(
  db: KernoDb,
  now: () => UnixSeconds,
  fetchImpl: typeof fetch,
  tokens: Tokens,
): Promise<Tokens> {
  try {
    const fresh = await refreshTokens(CONFIG.githubClientId, tokens.refreshToken, now(), fetchImpl);
    await putTokens(db, fresh);
    return fresh;
  } catch (err) {
    if (!(err instanceof RefreshRejected)) throw err; // 断网：token 留着
    // 被拒了，但 kv 里已经是另一份（别处 —— 比如另一个 worker 实例 —— 抢先换掉了）：
    // 拒的是那张旧的，新的没事。
    const cur = await getTokens(db);
    if (cur && cur.refreshToken !== tokens.refreshToken) return cur;
    const reason = await loseAuth(db, now(), tokens);
    throw new GitError("auth", 401, `GitHub 授权失效了（${reason}）: ${err.code}`);
  }
}

/**
 * API 回了 401：先试着换一次 token。
 *
 * 换得到 → 不算失效（多半是本机时钟慢了，我们以为 token 还没过期）。
 * 被拒 → `doRefresh` 已经落了 authLost。断网 → 什么都不动。
 * 没有 refresh token（App 关了 token 过期）→ 没得换，401 只能是撤销了。
 */
export async function recoverFromUnauthorized(
  db: KernoDb,
  now: () => UnixSeconds,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const tokens = await getTokens(db);
  if (!tokens) return;
  if (!tokens.refreshToken) {
    await loseAuth(db, now(), { refreshExpiresAt: Number.MAX_SAFE_INTEGER });
    return;
  }
  try {
    await refreshOnce(db, now, fetchImpl, tokens);
  } catch (err) {
    console.log("[kerno] 401 之后换 token 没成:", String(err));
  }
}

export function gitFor(db: KernoDb, now: () => UnixSeconds): GitClient {
  return makeGitClient({
    repo: () => requireRepo(db),
    token: tokenProvider(db, now),
    onUnauthorized: () => recoverFromUnauthorized(db, now),
    // 提交前读 meta 一批 100 份一个请求（编辑属性一次改很多张卡）
    readBatch: (sha, paths) =>
      makeLibraryClient({ repo: () => requireRepo(db), token: tokenProvider(db, now) }).readMetas(sha, paths),
  });
}

/** 分支是否强制签名。没权限查就返回 null —— 不假装查过了。 */
export function signedCommitProbe(
  db: KernoDb,
  now: () => UnixSeconds,
): () => Promise<boolean | null> {
  return async () => {
    try {
      const repo = await requireRepo(db);
      const res = await fetch(
        `https://api.github.com/repos/${repo.owner}/${repo.repo}/branches/${repo.branch}/protection/required_signatures`,
        {
          headers: {
            Authorization: `Bearer ${await tokenProvider(db, now)()}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
          },
        },
      );
      if (!res.ok) return null;
      return Boolean(((await res.json()) as { enabled?: boolean }).enabled);
    } catch {
      return null;
    }
  };
}

export interface ConnectResult {
  ok: boolean;
  problem?: string;
  detail?: string;
  policy?: Policy;
}

/**
 * 连接：前置检查 → 写策略快照与 journey 三个字段 → 落定 captureEpochStartedAt。
 *
 * 结果**落盘**在 `lastPreflight`（失败记下、成功清掉）—— 状态由后台算，界面
 * 据此显示「检查失败：…」+ 重试 / 换一个仓库（spec §3.4）。抛出来的错（断网、5xx）
 * 也记成 `unknown`：不记的话界面会一直停在「正在检查」，而那一态没有按钮。
 *
 * 已经连着（有 policy）就不再连：再跑一遍会写新 policy、把 captureEpochStartedAt
 * 重置成现在 —— 等于把采集的起点挪了。
 */
/**
 * 正在跑的那一次 connect。连点「重试」、等新仓库认出来那一下、面板的 connect 撞在一起时
 * 都等同一个 —— 前置检查是好几个 GitHub 请求，不该跟着点击次数翻倍。
 */
const connectInFlight = new WeakMap<KernoDb, Promise<ConnectResult>>();

export function connect(
  db: KernoDb,
  now: () => UnixSeconds,
  currentCardId: () => Promise<string | null> = async () => null,
): Promise<ConnectResult> {
  const running = connectInFlight.get(db);
  if (running) return running;
  const p = connectUnshared(db, now, currentCardId).finally(() => connectInFlight.delete(db));
  connectInFlight.set(db, p);
  return p;
}

async function connectUnshared(
  db: KernoDb,
  now: () => UnixSeconds,
  currentCardId: () => Promise<string | null>,
): Promise<ConnectResult> {
  if (await getKv<Policy>(db, "policy")) {
    console.log("[kerno] connect 被拒：已经连着了");
    return { ok: false, problem: "alreadyConnected", detail: t("bg.alreadyConnected") };
  }
  try {
    const r = await connectOnce(db, now);
    if (r.ok) {
      await setKv(db, LAST_PREFLIGHT_KEY, null);
      const bf = await backfillState(lcHost(db));
      // 从没设过（初值且没进度）才自动开「全部」：先迁 3 天，其余后台慢慢补（spec §7）。
      // 用户关过的（有进度）重连不再替他打开。
      if (bf.target === null && bf.offset === null && bf.archived === 0) {
        await setBackfillTarget(lcHost(db), "all", now());
      }
      // 连上就到设置页（2026-12-02 新稿 first-migration ②）：首次采集和回溯的进度都写在
      // 「回溯」下面那行。写法同 router 的 setTab（带当前题，切走就不算在编辑）
      await setKv(db, "manualTab", { tab: "settings", cardId: await currentCardId() });
      await setKv(db, "editing", null);
    } else await recordFailure(db, r.problem as ConnectProblem, r.detail ?? "");
    return r;
  } catch (err) {
    const detail = userDetail(err);
    await recordFailure(db, "unknown", detail);
    return { ok: false, problem: "unknown", detail };
  }
}

/** 送到面板的失败说明：只翻译已知的两句 GitError，抛出的错误本身不动 */
export function userDetail(err: unknown): string {
  if (err instanceof GitError && err.kind === "auth") {
    if (err.message === "还没授权") return t("bg.noAuthYet");
    const m = /^GitHub 授权失效了（(.*)）: (.*)$/s.exec(err.message);
    if (m) return t("bg.authLostDetail", { reason: m[1] ?? "", code: m[2] ?? "" });
  }
  return String(err);
}

async function recordFailure(db: KernoDb, problem: ConnectProblem, detail: string): Promise<void> {
  console.log(`[kerno] 前置检查没过 -> ${problem}: ${detail}`);
  // Kerno 没装到这个仓库（或仓库不存在，GitHub 对两种都回 404）：不另出一屏「连不上仓库」，
  // 直接放下它、回到选仓库那一屏 —— 列表会重新列，那里有「没看到？去安装」（2026-12-02 用户）
  if (problem === "repoUnreachable") {
    await changeRepo(db);
    return;
  }
  const rec: LastPreflight = { ok: false, problem, detail };
  await setKv(db, LAST_PREFLIGHT_KEY, rec);
}

async function connectOnce(db: KernoDb, now: () => UnixSeconds): Promise<ConnectResult> {
  const git = gitFor(db, now);
  const check = await preflight(git, signedCommitProbe(db, now));
  if (!check.ok) return { ok: false, problem: check.problem, detail: check.detail };

  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const policy = await buildPolicy(timezone, now());
  const writerId = await getWriterId(db);
  const epoch = now();

  const existing = await git.readPaths(check.headSha, ["journey.json"]);
  const base = JSON.parse(existing["journey.json"] ?? "{}") as Partial<Journey>;
  const journey: Journey = {
    schemaVersion: base.schemaVersion ?? 1,
    // 仓库里已有的（旧的 "leetcode"）原样留着，不为这个改写；新连接写 "cards"
    domain: typeof base.domain === "string" ? base.domain : "cards",
    contentRoot: base.contentRoot ?? "cards",
    createdAt: base.createdAt ?? new Date(epoch * 1000).toISOString(),
    activeWriterId: writerId,
    captureEpochStartedAt: epoch,
    currentPolicyVersion: policy.policyVersion,
  };

  const entry: Omit<OutboxEntry, "seq"> = {
    opId: `op-${crypto.randomUUID()}`,
    writerId,
    ops: [{ kind: "connect", journey, policy, event: null }],
    status: "pending",
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
    createdAt: epoch,
  };
  await commitCapture(db, { records: [], events: [], advances: [], entry });
  await setKv(db, "policy", policy);
  await setKv(db, "captureEpochStartedAt", epoch);
  await setKv(db, "signedCommitsKnown", check.signedCommitsKnown);
  return { ok: true, policy };
}
