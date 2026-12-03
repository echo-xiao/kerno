import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backfillState as stateOf } from "../../src/platforms/leetcode/history.js";
import { LC_KV } from "../../src/platforms/leetcode/keys.js";
import { lcHost } from "../../src/background/sourceHost.js";
import { connect } from "../../src/background/connection.js";
import { IDLE } from "../../src/platforms/leetcode/backfill.js";
import { LAST_PREFLIGHT_KEY } from "../../src/background/repos.js";
import { getKv, openDb, setKv, type KernoDb } from "../../src/store/db.js";

const backfillState = (d: KernoDb) => stateOf(lcHost(d));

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

  it("Kerno 没装到这个仓库（404）→ 不出「连不上仓库」：放下仓库，回选仓库那一屏（2026-12-02 用户）", async () => {
    vi.stubGlobal("fetch", respond(404, { message: "Not Found" }));
    const r = await connect(db, now);
    expect(r.ok).toBe(false);
    expect(await getKv(db, "repo")).toBeNull();
    expect(await getKv(db, LAST_PREFLIGHT_KEY)).toBeNull();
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

/** 连得上的假 GitHub：有 head、没开强制签名、树是空的 */
function stubHealthyGithub() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes("/protection/")) return new Response("{}", { status: 404 });
      if (u.includes("/git/ref/heads/")) return new Response(JSON.stringify({ object: { sha: "h" } }), { status: 200 });
      if (u.includes("/git/commits/")) return new Response(JSON.stringify({ tree: { sha: "t" } }), { status: 200 });
      if (u.includes("/git/trees/")) return new Response(JSON.stringify({ truncated: false, tree: [] }), { status: 200 });
      return new Response("{}", { status: 404 });
    }),
  );
}

describe("首次连上的回溯默认（onboarding：先迁 3 天，其余后台补）", () => {
  it("回溯目标从没设过 → 连上后设成全部", async () => {
    stubHealthyGithub();
    expect((await connect(db, now)).ok).toBe(true);
    expect((await backfillState(db)).target).toBe("all");
  });

  it("设过的（有进度、目标是关）→ 连上后不动", async () => {
    stubHealthyGithub();
    await setKv(db, LC_KV.historyBackfill, { ...IDLE, offset: 40 });
    expect((await connect(db, now)).ok).toBe(true);
    expect((await backfillState(db)).target).toBeNull();
  });

  it("连上 → 面板切到设置页（manualTab，带当前题，同 setTab）：进度看「回溯」下面那行", async () => {
    stubHealthyGithub();
    await setKv(db, "editing", { cardId: "lc-0001-two-sum" });
    expect((await connect(db, now, async () => "lc-0001-two-sum")).ok).toBe(true);
    expect(await getKv(db, "manualTab")).toEqual({ tab: "settings", cardId: "lc-0001-two-sum" });
    expect(await getKv(db, "editing")).toBeNull();
  });

  it("连不上 → 不切 tab", async () => {
    vi.stubGlobal("fetch", respond(404, { message: "Git Repository is empty." }));
    await connect(db, now, async () => "lc-0001-two-sum");
    expect(await getKv(db, "manualTab")).toBeNull();
  });

  it("连不上 → 不动回溯目标", async () => {
    vi.stubGlobal("fetch", respond(404, { message: "Git Repository is empty." }));
    await connect(db, now);
    expect((await backfillState(db)).target).toBeNull();
  });
});

describe("journey.domain（core-generic §8）", () => {
  const journeyOp = async () => {
    const { dueOutbox } = await import("../../src/store/db.js");
    const out = await dueOutbox(db, 99_999 as never);
    const op = out.flatMap((e) => e.ops).find((o) => o.kind === "connect");
    return op && op.kind === "connect" ? op.journey : undefined;
  };

  it("新连接（仓库里没有 journey.json）→ 写 \"cards\"", async () => {
    stubHealthyGithub();
    expect((await connect(db, now)).ok).toBe(true);
    expect((await journeyOp())?.domain).toBe("cards");
  });

  it("仓库里已有 domain: \"leetcode\" → 照读不报错、原样留着（不为这个改写 journey.json）", async () => {
    const journey = JSON.stringify({ schemaVersion: 1, domain: "leetcode", contentRoot: "cards", createdAt: "x" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const u = String(url);
        if (u.includes("/protection/")) return new Response("{}", { status: 404 });
        if (u.includes("/git/ref/heads/")) return new Response(JSON.stringify({ object: { sha: "h" } }), { status: 200 });
        if (u.includes("/git/commits/")) return new Response(JSON.stringify({ tree: { sha: "t" } }), { status: 200 });
        if (u.includes("/git/trees/")) return new Response(JSON.stringify({ truncated: false, tree: [{ path: "journey.json", type: "blob", sha: "j" }] }), { status: 200 });
        if (u.includes("/git/blobs/j")) return new Response(JSON.stringify({ content: journey, encoding: "utf-8" }), { status: 200 });
        return new Response("{}", { status: 404 });
      }),
    );
    expect((await connect(db, now)).ok).toBe(true);
    expect((await journeyOp())?.domain).toBe("leetcode");
  });
});

describe("connect 并发复用一个请求（连点「重试」不翻倍打 GitHub）", () => {
  it("两个同时的 connect → 同一个 promise，前置检查只跑一遍", async () => {
    const f = respond(404, { message: "Git Repository is empty." });
    vi.stubGlobal("fetch", f);
    await connect(db, now);
    const single = f.mock.calls.length;
    expect(single).toBeGreaterThan(0);

    const db2 = await openDb(`kerno-conn-${Math.random()}`);
    await setKv(db2, "tokens", { accessToken: "ghu", expiresAt: 99_999, refreshToken: "r", refreshExpiresAt: 99_999 });
    await setKv(db2, "repo", { owner: "o", repo: "r", branch: "main" });
    f.mockClear();
    const a = connect(db2, now);
    const b = connect(db2, now);
    expect(a).toBe(b);
    await Promise.all([a, b]);
    expect(f.mock.calls.length).toBe(single);
    // 跑完了就放开：下一次是新的一轮
    f.mockClear();
    await connect(db2, now);
    expect(f.mock.calls.length).toBe(single);
  });
});
