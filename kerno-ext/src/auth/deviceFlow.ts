import { GitError, type GitClient } from "../sync/gitClient.js";
import { FIRST_README } from "./firstReadme.js";
import type { UnixSeconds } from "../domain/types.js";
import { isLegacyLayout } from "../domain/paths.js";

const DEVICE_CODE_URL = "https://github.com/login/device/code";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
/** 提前这么多秒就换 token，别等请求被打回来才发现过期。 */
const REFRESH_SKEW = 120;

export interface Tokens {
  accessToken: string;
  expiresAt: UnixSeconds;
  refreshToken: string;
  refreshExpiresAt: UnixSeconds;
}

export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  interval: number;
  expiresAt: UnixSeconds;
}

export type PollResult =
  | { kind: "ok"; tokens: Tokens }
  | { kind: "pending" }
  | { kind: "slowDown"; interval: number }
  | { kind: "error"; code: string };

async function postForm(
  url: string,
  params: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { Accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

export async function requestDeviceCode(
  clientId: string,
  now: UnixSeconds,
  fetchImpl: typeof fetch = fetch,
): Promise<DeviceCode> {
  // GitHub App 的 Device Flow 不需要 client_secret，也不需要 scope。
  const { body } = await postForm(DEVICE_CODE_URL, { client_id: clientId }, fetchImpl);
  if (typeof body.device_code !== "string") {
    throw new Error(`Device Flow 起步失败: ${redact(JSON.stringify(body))}`);
  }
  return {
    deviceCode: body.device_code,
    userCode: String(body.user_code),
    verificationUri: String(body.verification_uri),
    interval: Number(body.interval ?? 5),
    expiresAt: now + Number(body.expires_in ?? 900),
  };
}

function tokensFrom(body: Record<string, unknown>, now: UnixSeconds): Tokens {
  return {
    accessToken: String(body.access_token),
    expiresAt: now + Number(body.expires_in ?? 28_800),
    refreshToken: String(body.refresh_token ?? ""),
    refreshExpiresAt: now + Number(body.refresh_token_expires_in ?? 0),
  };
}

export async function pollOnce(
  clientId: string,
  deviceCode: string,
  now: UnixSeconds,
  fetchImpl: typeof fetch = fetch,
): Promise<PollResult> {
  const { body } = await postForm(
    TOKEN_URL,
    {
      client_id: clientId,
      device_code: deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    },
    fetchImpl,
  );
  if (typeof body.access_token === "string") return { kind: "ok", tokens: tokensFrom(body, now) };
  if (body.error === "authorization_pending") return { kind: "pending" };
  if (body.error === "slow_down") return { kind: "slowDown", interval: Number(body.interval ?? 10) };
  return { kind: "error", code: String(body.error ?? "unknown") };
}

/**
 * GitHub **明确拒了**这次刷新（响应里带 OAuth 的 `error` 码，比如
 * `bad_refresh_token`）。和断网分开：断网时 token 一个字都不能动，
 * 而被拒了才可能是「授权失效」（见 connection.ts 的 tokenProvider）。
 */
export class RefreshRejected extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "RefreshRejected";
  }
}

export async function refreshTokens(
  clientId: string,
  refreshToken: string,
  now: UnixSeconds,
  fetchImpl: typeof fetch = fetch,
): Promise<Tokens> {
  const { body } = await postForm(
    TOKEN_URL,
    { client_id: clientId, grant_type: "refresh_token", refresh_token: refreshToken },
    fetchImpl,
  );
  if (typeof body.access_token !== "string") {
    const msg = `刷新失败: ${redact(JSON.stringify(body))}`;
    if (typeof body.error === "string") throw new RefreshRejected(body.error, msg);
    throw new Error(msg);
  }
  return tokensFrom(body, now);
}

export function needsRefresh(tokens: Tokens, now: UnixSeconds): boolean {
  return tokens.expiresAt - REFRESH_SKEW <= now;
}

/** 打码覆盖响应里每一个凭证字段，不挑。user_code 不是秘密，用户要照着念。 */
export function redact(text: string): string {
  return text
    .replace(/"(access_token|refresh_token|device_code)"\s*:\s*"[^"]*"/g, '"$1":"<redacted>"')
    .replace(/\b(gho_|ghu_|ghr_|ghs_)[A-Za-z0-9_]+/g, "$1<redacted>");
}

export type PreflightProblem = "repoUnreachable" | "emptyRepo" | "signedCommitsRequired" | "legacyLayout";

export async function preflight(
  git: GitClient,
  probeSignedCommits: () => Promise<boolean | null>,
): Promise<
  | { ok: true; headSha: string; signedCommitsKnown: boolean }
  | { ok: false; problem: PreflightProblem; detail: string }
> {
  let headSha: string;
  try {
    headSha = await git.getHead();
  } catch (err) {
    if (isEmptyRepoError(err)) {
      // 新建的空仓库：写一个 README 当第一个 commit，再重读一次 HEAD。
      // 只试一次、只重读一次，不循环。try 只包这两步；后面的检查在外面，
      // 它们的错照常往上抛。
      try {
        await git.createFirstFile("README.md", FIRST_FILE, "kerno: init");
        headSha = await git.getHead();
      } catch (createErr) {
        const why = createErr instanceof Error ? createErr.message : String(createErr);
        return { ok: false, problem: "emptyRepo", detail: `写 README 失败：${why}` };
      }
    } else if (err instanceof GitError && err.kind === "notFound") {
      // 没装 App / 仓库不存在：GitHub 对两种都回 404（空仓库已在上面分走）
      return { ok: false, problem: "repoUnreachable", detail: err.message };
    } else {
      throw err;
    }
  }

  return afterHead(git, headSha, probeSignedCommits);
}

/**
 * Git Data API 对空仓库回 409（常见）或 404，message 都是 "Git Repository is empty."。
 * 靠 message 认，别的 404/409 不算。
 */
function isEmptyRepoError(err: unknown): boolean {
  return (
    err instanceof GitError &&
    (err.status === 404 || err.status === 409) &&
    /repository is empty/i.test(err.message)
  );
}

const FIRST_FILE = FIRST_README;

async function afterHead(
  git: GitClient,
  headSha: string,
  probeSignedCommits: () => Promise<boolean | null>,
): Promise<
  | { ok: true; headSha: string; signedCommitsKnown: boolean }
  | { ok: false; problem: PreflightProblem; detail: string }
> {
  const signed = await probeSignedCommits();
  if (signed === true) {
    return {
      ok: false,
      problem: "signedCommitsRequired",
      detail: "分支开了强制签名，而扩展写出的 commit 未签名，推不上去",
    };
  }
  // 还没搬家的仓库不连：连上会写 journey/policy、在 problems/ 旁边另起一套 cards/。
  // 这棵树不是新请求 —— connect 紧接着读 journey.json 本来就要它（同一个 client 按 commit 缓存）。
  if (isLegacyLayout((await git.treeEntries(headSha)).map((e) => e.path))) {
    return { ok: false, problem: "legacyLayout", detail: "仓库还是旧格式（problems/），先运行搬家脚本" };
  }
  return { ok: true, headSha, signedCommitsKnown: signed !== null };
}
