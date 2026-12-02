import { CONFIG } from "../config.js";
import { needsRefresh, preflight, refreshTokens, type Tokens } from "../auth/deviceFlow.js";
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

/** 过期前两分钟就用 refresh 换新的。换不到就抛，让 outbox 走 authRequired。 */
export function tokenProvider(db: KernoDb, now: () => UnixSeconds): () => Promise<string> {
  return async () => {
    const tokens = await getTokens(db);
    if (!tokens) throw new GitError("auth", 401, "还没授权");
    if (!needsRefresh(tokens, now())) return tokens.accessToken;
    const fresh = await refreshTokens(CONFIG.githubClientId, tokens.refreshToken, now());
    await putTokens(db, fresh);
    return fresh.accessToken;
  };
}

export function gitFor(db: KernoDb, now: () => UnixSeconds): GitClient {
  return makeGitClient({ repo: () => requireRepo(db), token: tokenProvider(db, now) });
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
