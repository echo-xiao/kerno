import { LEGACY_LAYOUT_ERROR } from "../../src/sync/outbox.js";
import { describe, expect, it, vi } from "vitest";
import {
  AUTH_LOST_KEY,
  PENDING_AUTH_KEY,
  beginAuth,
  cancelAuth,
  pollAuthOnce,
  type PendingAuth,
} from "../../src/background/auth.js";
import { recoverFromUnauthorized, tokenProvider } from "../../src/background/connection.js";
import { getKv, openDb, setKv, type KernoDb, type OutboxEntry } from "../../src/store/db.js";

const fresh = () => openDb(`kerno-auth-${Math.random()}`);

/** 按 URL 回不同的 body。调用记下来，好断言「一个请求都没发」。 */
function stub(byUrl: Record<string, unknown | (() => unknown)>) {
  const calls: string[] = [];
  const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push(`${u} ${String(init?.body ?? "")}`);
    const key = Object.keys(byUrl).find((k) => u.includes(k));
    if (!key) throw new Error(`没有为 ${u} 准备响应`);
    const v = byUrl[key];
    const body = typeof v === "function" ? (v as () => unknown)() : v;
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { f: f as unknown as typeof fetch, calls };
}

const DEVICE = {
  device_code: "dc-secret",
  user_code: "WDJB-MJHT",
  verification_uri: "https://github.com/login/device",
  interval: 5,
  expires_in: 900,
};
const deps = (f: typeof fetch, now = 1000) => ({ clientId: "Iv1", now: () => now, fetchImpl: f });

const pending = (over: Partial<PendingAuth> = {}): PendingAuth => ({
  deviceCode: "dc-secret",
  userCode: "WDJB-MJHT",
  verificationUri: "https://github.com/login/device",
  interval: 5,
  expiresAt: 1900,
  error: null,
  ...over,
});

const outbox = (opId: string, status: OutboxEntry["status"], lastError: string | null): OutboxEntry => ({
  opId,
  writerId: "w",
  ops: [],
  status,
  attempts: 1,
  nextAttemptAt: null,
  lastError,
  createdAt: 1,
  seq: 1,
});

describe("beginAuth —— 授权进行中要落盘", () => {
  it("请求 device code，kv 存全；**返回值里没有 deviceCode**（它是凭证）", async () => {
    const db = await fresh();
    const { f } = stub({ "device/code": DEVICE });
    const got = await beginAuth(db, deps(f));
    expect(await getKv<PendingAuth>(db, PENDING_AUTH_KEY)).toEqual(pending());
    expect(JSON.stringify(got)).not.toContain("dc-secret");
    expect(got.userCode).toBe("WDJB-MJHT");
  });

  it("已有没过期的那串码 → 复用，不发新请求（侧栏关了又开、连点两下都不该换码）", async () => {
    const db = await fresh();
    await setKv(db, PENDING_AUTH_KEY, pending({ userCode: "OLD-CODE" }));
    const { f, calls } = stub({});
    const got = await beginAuth(db, deps(f));
    expect(got.userCode).toBe("OLD-CODE");
    expect(calls).toHaveLength(0);
  });

  it("那串码过期了 / 被拒过 → 换一串新的", async () => {
    for (const old of [pending({ expiresAt: 999 }), pending({ error: "denied" })]) {
      const db = await fresh();
      await setKv(db, PENDING_AUTH_KEY, old);
      const { f, calls } = stub({ "device/code": DEVICE });
      await beginAuth(db, deps(f));
      expect(calls).toHaveLength(1);
      expect((await getKv<PendingAuth>(db, PENDING_AUTH_KEY))?.error).toBeNull();
    }
  });

  it("没配 client id → 抛一句人话，不去 GitHub 碰一个必败的请求", async () => {
    const db = await fresh();
    const { f, calls } = stub({});
    await expect(beginAuth(db, { ...deps(f), clientId: "" })).rejects.toThrow(/Client ID/);
    expect(calls).toHaveLength(0);
  });
});

describe("pollAuthOnce —— 面板计时，后台问一次", () => {
  it("没有 pendingAuth → none，不抛也不发请求", async () => {
    const db = await fresh();
    const { f, calls } = stub({});
    expect(await pollAuthOnce(db, deps(f))).toEqual({ kind: "none" });
    expect(calls).toHaveLength(0);
  });

  it("问的是 kv 里那串 device code —— 面板不再带它", async () => {
    const db = await fresh();
    await setKv(db, PENDING_AUTH_KEY, pending());
    const { f, calls } = stub({ "oauth/access_token": { error: "authorization_pending" } });
    expect(await pollAuthOnce(db, deps(f))).toEqual({ kind: "pending" });
    expect(calls[0]).toContain("device_code=dc-secret");
    expect(await getKv(db, PENDING_AUTH_KEY)).toEqual(pending());
  });

  it("slow_down → interval 变大，面板下一轮按新的起表", async () => {
    const db = await fresh();
    await setKv(db, PENDING_AUTH_KEY, pending());
    const { f } = stub({ "oauth/access_token": { error: "slow_down", interval: 10 } });
    expect((await pollAuthOnce(db, deps(f))).kind).toBe("slowDown");
    expect((await getKv<PendingAuth>(db, PENDING_AUTH_KEY))?.interval).toBe(10);
  });

  it("slow_down 没给新 interval（或给的不更大）→ 至少加 5 秒", async () => {
    const db = await fresh();
    await setKv(db, PENDING_AUTH_KEY, pending({ interval: 10 }));
    const { f } = stub({ "oauth/access_token": { error: "slow_down", interval: 5 } });
    await pollAuthOnce(db, deps(f));
    expect((await getKv<PendingAuth>(db, PENDING_AUTH_KEY))?.interval).toBe(15);
  });

  it("ok → 存 tokens、清 pendingAuth、清 authLost，被授权卡住的 outbox 退回待推", async () => {
    const db = await fresh();
    await setKv(db, PENDING_AUTH_KEY, pending());
    await setKv(db, AUTH_LOST_KEY, "revoked");
    await db.put("outbox", outbox("op-a", "authRequired", "401 auth: x"));
    await db.put("outbox", outbox("op-b", "synced", null));
    await db.put("outbox", outbox("op-c", "authRequired", LEGACY_LAYOUT_ERROR));
    const { f } = stub({
      "oauth/access_token": {
        access_token: "ghu_new",
        expires_in: 28800,
        refresh_token: "ghr_new",
        refresh_token_expires_in: 15_638_400,
      },
    });
    expect((await pollAuthOnce(db, deps(f))).kind).toBe("ok");
    expect((await getKv<{ accessToken: string }>(db, "tokens"))?.accessToken).toBe("ghu_new");
    expect(await getKv(db, PENDING_AUTH_KEY)).toBeNull();
    expect(await getKv(db, AUTH_LOST_KEY)).toBeNull();
    const a = await db.get("outbox", "op-a");
    expect(a).toMatchObject({ status: "pending", lastError: null });
    expect((await db.get("outbox", "op-b"))?.status).toBe("synced");
    // 被旧格式挡住的不归授权管：重新授权后照旧挡着，提示也留着
    expect(await db.get("outbox", "op-c")).toMatchObject({ status: "authRequired", lastError: LEGACY_LAYOUT_ERROR });
  });

  it("expired_token → error = expired；access_denied → denied", async () => {
    for (const [code, want] of [
      ["expired_token", "expired"],
      ["access_denied", "denied"],
    ] as const) {
      const db = await fresh();
      await setKv(db, PENDING_AUTH_KEY, pending());
      const { f } = stub({ "oauth/access_token": { error: code } });
      await pollAuthOnce(db, deps(f));
      expect((await getKv<PendingAuth>(db, PENDING_AUTH_KEY))?.error).toBe(want);
    }
  });

  it("别的错误码 → error = failed（不冒充成「过期」或「拒绝」）", async () => {
    const db = await fresh();
    await setKv(db, PENDING_AUTH_KEY, pending());
    const { f } = stub({ "oauth/access_token": { error: "incorrect_client_credentials" } });
    await pollAuthOnce(db, deps(f));
    expect((await getKv<PendingAuth>(db, PENDING_AUTH_KEY))?.error).toBe("failed");
  });

  it("本地钟已经过了 expiresAt → 直接记 expired，不再问", async () => {
    const db = await fresh();
    await setKv(db, PENDING_AUTH_KEY, pending({ expiresAt: 999 }));
    const { f, calls } = stub({});
    await pollAuthOnce(db, deps(f, 1000));
    expect((await getKv<PendingAuth>(db, PENDING_AUTH_KEY))?.error).toBe("expired");
    expect(calls).toHaveLength(0);
  });

  it("已经出过错的那串码 → 不再问（等人点「换一串码」）", async () => {
    const db = await fresh();
    await setKv(db, PENDING_AUTH_KEY, pending({ error: "denied" }));
    const { f, calls } = stub({});
    expect(await pollAuthOnce(db, deps(f))).toEqual({ kind: "none" });
    expect(calls).toHaveLength(0);
  });

  it("断网 → pendingAuth 原样留着，下一轮再问", async () => {
    const db = await fresh();
    await setKv(db, PENDING_AUTH_KEY, pending());
    const f = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect((await pollAuthOnce(db, deps(f))).kind).toBe("network");
    expect(await getKv(db, PENDING_AUTH_KEY)).toEqual(pending());
  });
});

describe("cancelAuth", () => {
  it("清 pendingAuth", async () => {
    const db = await fresh();
    await setKv(db, PENDING_AUTH_KEY, pending());
    await cancelAuth(db);
    expect(await getKv(db, PENDING_AUTH_KEY)).toBeNull();
  });
});

describe("授权失效落盘（spec §六）", () => {
  const stale = (refreshExpiresAt: number) => ({
    accessToken: "ghu_old",
    expiresAt: 500, // 已经过了，要换
    refreshToken: "ghr_old",
    refreshExpiresAt,
  });

  async function seeded(refreshExpiresAt: number): Promise<KernoDb> {
    const db = await fresh();
    await setKv(db, "tokens", stale(refreshExpiresAt));
    await setKv(db, "policy", { policyVersion: "p1" });
    await setKv(db, "repo", { owner: "o", repo: "r", branch: "main" });
    await db.put("outbox", outbox("op-a", "pending", null));
    return db;
  }

  const rejected = () => stub({ "oauth/access_token": { error: "bad_refresh_token" } });

  it("refresh 没过期却被拒 → 清 tokens，authLost = revoked，照样抛 auth", async () => {
    const db = await seeded(99_999);
    const err = await tokenProvider(db, () => 1000, rejected().f)().catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: "auth", status: 401 });
    expect(await getKv(db, "tokens")).toBeNull();
    expect(await getKv(db, AUTH_LOST_KEY)).toBe("revoked");
  });

  it("refresh 自己过期了 → authLost = expired", async () => {
    const db = await seeded(900);
    await tokenProvider(db, () => 1000, rejected().f)().catch(() => {});
    expect(await getKv(db, AUTH_LOST_KEY)).toBe("expired");
  });

  it("**不清 repo、policy、outbox** —— 重新授权之后接着推", async () => {
    const db = await seeded(99_999);
    await tokenProvider(db, () => 1000, rejected().f)().catch(() => {});
    expect(await getKv(db, "policy")).toEqual({ policyVersion: "p1" });
    expect(await getKv(db, "repo")).toEqual({ owner: "o", repo: "r", branch: "main" });
    expect(await db.get("outbox", "op-a")).toBeTruthy();
  });

  it("断网 → token 留着（断网不是授权失效）", async () => {
    const db = await seeded(99_999);
    const f = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    await expect(tokenProvider(db, () => 1000, f)()).rejects.toThrow();
    expect(await getKv(db, "tokens")).toEqual(stale(99_999));
    expect(await getKv(db, AUTH_LOST_KEY)).toBeNull();
  });

  it("两处同时要换 → 只换一次（refresh token 是一次性的，第二次必被拒）", async () => {
    const db = await seeded(99_999);
    const { f, calls } = stub({
      "oauth/access_token": {
        access_token: "ghu_new",
        expires_in: 28800,
        refresh_token: "ghr_new",
        refresh_token_expires_in: 15_638_400,
      },
    });
    const provide = tokenProvider(db, () => 1000, f);
    expect(await Promise.all([provide(), provide()])).toEqual(["ghu_new", "ghu_new"]);
    expect(calls).toHaveLength(1);
  });

  it("被拒了但 kv 里已经是别处换来的新 token → 用新的，不判失效", async () => {
    const db = await seeded(99_999);
    const f = vi.fn(async () => {
      // 模拟「另一个 worker 实例抢先换掉了」：请求在路上时 kv 已经是新的
      await setKv(db, "tokens", { ...stale(99_999), accessToken: "ghu_other", refreshToken: "ghr_other", expiresAt: 99_999 });
      return new Response(JSON.stringify({ error: "bad_refresh_token" }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await tokenProvider(db, () => 1000, f)()).toBe("ghu_other");
    expect(await getKv(db, AUTH_LOST_KEY)).toBeNull();
  });

  it("API 回 401 → 先试着换一次：换得到就不算失效（可能只是本机时钟慢了）", async () => {
    const db = await seeded(99_999);
    await setKv(db, "tokens", { ...stale(99_999), expiresAt: 99_999 });
    const { f } = stub({
      "oauth/access_token": {
        access_token: "ghu_new",
        expires_in: 28800,
        refresh_token: "ghr_new",
        refresh_token_expires_in: 15_638_400,
      },
    });
    await recoverFromUnauthorized(db, () => 1000, f);
    expect((await getKv<{ accessToken: string }>(db, "tokens"))?.accessToken).toBe("ghu_new");
    expect(await getKv(db, AUTH_LOST_KEY)).toBeNull();
  });

  it("API 回 401 且 refresh 也被拒 → 撤销了：清 tokens，authLost = revoked", async () => {
    const db = await seeded(99_999);
    await setKv(db, "tokens", { ...stale(99_999), expiresAt: 99_999 });
    await recoverFromUnauthorized(db, () => 1000, rejected().f);
    expect(await getKv(db, "tokens")).toBeNull();
    expect(await getKv(db, AUTH_LOST_KEY)).toBe("revoked");
  });
});
