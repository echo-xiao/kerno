import { pollOnce, requestDeviceCode, type DeviceCode } from "../auth/deviceFlow.js";
import { getKv, patchOutbox, setKv, type KernoDb } from "../store/db.js";
import type { UnixSeconds } from "../domain/types.js";
import { ID_TAKEN_ERROR, LEGACY_LAYOUT_ERROR } from "../sync/outbox.js";
import { t } from "../i18n/index.js";

/**
 * 授权进行中 —— **落盘**（spec §3.1）。
 *
 * device code 有效 15 分钟。这 15 分钟里人要切到 GitHub 标签页、登录、输码、点授权，
 * 侧栏很可能被关掉又打开，MV3 的 worker 也很可能被杀。放内存里，回来就是一张新码，
 * 而 GitHub 那边已经授权的是旧码。
 *
 * `deviceCode` 是凭证，**不进 PanelState**；`userCode` 不是（用户要照着念）——
 * 和 `redact()` 的口径一致。
 */
export const PENDING_AUTH_KEY = "pendingAuth";
/** 授权是怎么丢的。没有 = 从来没授权过（或者已经重新授权了） */
export const AUTH_LOST_KEY = "authLost";

export type AuthError = "expired" | "denied" | "failed";
export type AuthLost = "expired" | "revoked";

export interface PendingAuth extends DeviceCode {
  /**
   * 上一次轮询的结果是错误时记下来，界面说一句（码过期、你点了拒绝）。
   * `failed` 是 GitHub 回了别的错误码 —— 不冒充成「过期」或「拒绝」，码在日志里。
   */
  error: AuthError | null;
}

/** 面板能看的那部分：没有 deviceCode */
export type PublicAuth = Omit<PendingAuth, "deviceCode">;

export interface AuthDeps {
  clientId: string;
  now: () => UnixSeconds;
  fetchImpl?: typeof fetch;
}

export async function getPendingAuth(db: KernoDb): Promise<PendingAuth | null> {
  return getKv<PendingAuth>(db, PENDING_AUTH_KEY);
}

export function publicAuth(p: PendingAuth): PublicAuth {
  const { deviceCode: _secret, ...rest } = p;
  return rest;
}

/**
 * 开始授权。已经有一串**还能用的**码就复用 —— 侧栏关了又开、连点两下都不该换码：
 * 换了的话，人正照着念的那串就作废了。
 */
export async function beginAuth(db: KernoDb, deps: AuthDeps): Promise<PublicAuth> {
  const cur = await getPendingAuth(db);
  if (cur && cur.error === null && cur.expiresAt > deps.now()) return publicAuth(cur);
  if (!deps.clientId) {
    // 构建时就警告过（scripts/build.mjs）。这里再说一次人话，而不是去 GitHub 碰一个必败的请求
    throw new Error(t("bg.noClientId"));
  }
  const dc = await requestDeviceCode(deps.clientId, deps.now(), deps.fetchImpl);
  const next: PendingAuth = { ...dc, error: null };
  await setKv(db, PENDING_AUTH_KEY, next);
  console.log("[kerno] 开始授权 ->", dc.userCode);
  return publicAuth(next);
}

export async function cancelAuth(db: KernoDb): Promise<void> {
  await setKv(db, PENDING_AUTH_KEY, null);
}

export type PollAuthResult = { kind: "none" | "pending" | "slowDown" | "ok" | "error" | "network" };

/**
 * 问一次 GitHub「授权了没有」。**面板计时，后台发请求**（D7，和 pollRemote 同一个心智）。
 *
 * 为什么不在后台自己 setTimeout 循环：MV3 worker 空闲 30 秒就可能被杀，循环会悄无声息地
 * 断掉。alarms 最短 30 秒，太慢。
 */
export async function pollAuthOnce(db: KernoDb, deps: AuthDeps): Promise<PollAuthResult> {
  const cur = await getPendingAuth(db);
  // 没在授权 / 这串码已经出过错 → 不问（等人点「换一串码」）
  if (!cur || cur.error !== null) return { kind: "none" };
  const fail = async (error: AuthError, why: string): Promise<PollAuthResult> => {
    console.log(`[kerno] 授权没成功（${why}）`);
    await setKv(db, PENDING_AUTH_KEY, { ...cur, error });
    return { kind: "error" };
  };
  // 本地钟已经过了：GitHub 那边也必定是 expired_token，不白问一次
  if (cur.expiresAt <= deps.now()) return fail("expired", "码过期了");

  let r: Awaited<ReturnType<typeof pollOnce>>;
  try {
    r = await pollOnce(deps.clientId, cur.deviceCode, deps.now(), deps.fetchImpl);
  } catch (err) {
    // 断网：码还在，下一轮再问
    console.log("[kerno] 授权轮询失败:", String(err));
    return { kind: "network" };
  }
  switch (r.kind) {
    case "pending":
      return { kind: "pending" };
    case "slowDown":
      // GitHub 让放慢：按它给的来，但至少加 5 秒（RFC 8628 §3.5）
      await setKv(db, PENDING_AUTH_KEY, { ...cur, interval: Math.max(r.interval, cur.interval + 5) });
      return { kind: "slowDown" };
    case "ok":
      await setKv(db, "tokens", r.tokens);
      await setKv(db, PENDING_AUTH_KEY, null);
      await setKv(db, AUTH_LOST_KEY, null);
      await resumeAuthBlocked(db);
      console.log("[kerno] 授权成功");
      return { kind: "ok" };
    case "error":
      if (r.code === "expired_token") return fail("expired", r.code);
      if (r.code === "access_denied") return fail("denied", r.code);
      return fail("failed", r.code);
  }
}

/**
 * 被授权挡住的 outbox 条目退回待推。
 *
 * `authRequired` 不会被 `dueOutbox` 自动领（「要人来处理」）—— 而人处理的方式就是
 * 重新授权。不在这里放开的话，重新授权之后积着的那几条**永远**推不出去（验收 #9）。
 */
export async function resumeAuthBlocked(db: KernoDb): Promise<number> {
  let n = 0;
  for (const e of await db.getAll("outbox")) {
    if (e.status !== "authRequired") continue;
    // 旧格式挡住的不归授权管：放开了也推不出去，还会把「先搬家」的提示冲掉
    if (e.lastError === LEGACY_LAYOUT_ERROR) continue;
    // 建卡撞号的也不归授权管：远端那张一直在，放开了只会再被拒一次（白发请求）
    if (e.lastError === ID_TAKEN_ERROR) continue;
    await patchOutbox(db, e.opId, { status: "pending", lastError: null, nextAttemptAt: null });
    n += 1;
  }
  if (n > 0) console.log(`[kerno] 被授权挡住的 ${n} 条退回待推`);
  return n;
}

/**
 * 授权丢了：清 tokens，记下是怎么丢的。于是 `connection` 变成 needsAuth，
 * 设置页的卡自己就对了（spec §六）。
 *
 * **不清 repo、policy、outbox。** 重新授权之后接着推，仓库不变。
 *
 * expired 还是 revoked：refresh 自己过期了就是 expired；没过期却被拒，只能是撤销了。
 */
export async function loseAuth(
  db: KernoDb,
  now: UnixSeconds,
  tokens: { refreshExpiresAt: UnixSeconds },
): Promise<AuthLost> {
  const reason: AuthLost = tokens.refreshExpiresAt <= now ? "expired" : "revoked";
  await setKv(db, "tokens", null);
  await setKv(db, AUTH_LOST_KEY, reason);
  console.log(`[kerno] GitHub 授权失效了（${reason}），token 已清，仓库和待推的都留着`);
  return reason;
}
