import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect } from "../../src/background/connection.js";
import { LAST_PREFLIGHT_KEY } from "../../src/background/repos.js";
import { getKv, openDb, setKv, type KernoDb } from "../../src/store/db.js";

let db: KernoDb;
const now = () => 1000;

beforeEach(async () => {
  db = await openDb(`kerno-conn-${Math.random()}`);
  await setKv(db, "tokens", { accessToken: "ghu", expiresAt: 99_999, refreshToken: "r", refreshExpiresAt: 99_999 });
  await setKv(db, "repo", { owner: "o", repo: "r", branch: "main" });
});
afterEach(() => vi.unstubAllGlobals());

const respond = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe("connect 记下前置检查的结果（spec §3.4）", () => {
  it("空仓库 → lastPreflight = { ok:false, problem: emptyRepo }，不写 policy", async () => {
    vi.stubGlobal("fetch", respond(404, { message: "Git Repository is empty." }));
    const r = await connect(db, now);
    expect(r.ok).toBe(false);
    expect(await getKv(db, LAST_PREFLIGHT_KEY)).toMatchObject({ ok: false, problem: "emptyRepo" });
    expect(await getKv(db, "policy")).toBeNull();
  });

  it("断网之类抛出来的 → 也记下来（problem: unknown），不抛 —— 否则卡在「正在检查」", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const r = await connect(db, now);
    expect(r.ok).toBe(false);
    expect(await getKv(db, LAST_PREFLIGHT_KEY)).toMatchObject({ ok: false, problem: "unknown" });
  });

  it("已经连着（有 policy）→ 不再连一次：会把 captureEpochStartedAt 重置掉", async () => {
    await setKv(db, "policy", { policyVersion: "p" });
    await setKv(db, "captureEpochStartedAt", 5);
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect((await connect(db, now)).ok).toBe(false);
    expect(f).not.toHaveBeenCalled();
    expect(await getKv(db, "captureEpochStartedAt")).toBe(5);
  });
});
