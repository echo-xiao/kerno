import { CONFIG } from "../config.js";
import {
  RefreshRejected,
  needsRefresh,
  preflight,
  refreshTokens,
  type Tokens,
} from "../auth/deviceFlow.js";
import { loseAuth } from "./auth.js";
import { buildPolicy } from "../practice/policy.js";
import { commitCapture, getKv, setKv, type KernoDb, type OutboxEntry } from "../store/db.js";
import { GitError, makeGitClient, type GitClient } from "../sync/gitClient.js";
import type { Journey, Policy, UnixSeconds } from "../domain/types.js";
import { requireRepo } from "./repo.js";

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

/** 连接：前置检查 → 写策略快照与 journey 三个字段 → 落定 captureEpochStartedAt。 */
export async function connect(db: KernoDb, now: () => UnixSeconds): Promise<ConnectResult> {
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
    domain: "leetcode",
    contentRoot: base.contentRoot ?? "problems",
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
