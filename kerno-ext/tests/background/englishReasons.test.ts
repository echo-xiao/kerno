import { afterEach, describe, expect, it, vi } from "vitest";
import { handleMessage, type Msg, type RouterDeps } from "../../src/background/router.js";
import { panelState, type StateEnv } from "../../src/background/state.js";
import { scopeView } from "../../src/background/scope.js";
import { reasonFor } from "../../src/background/uiState.js";
import { backfillLabel, backfillPausedNote } from "../../src/background/backfillLabel.js";
import { IDLE, retarget } from "../../src/platforms/leetcode/backfill.js";
import { clearRepoListing, refreshRepoListing } from "../../src/background/repos.js";
import { userDetail } from "../../src/background/connection.js";
import { GitError } from "../../src/sync/gitClient.js";
import { openDb, setKv } from "../../src/store/db.js";
import { setLang } from "../../src/i18n/index.js";

const CJK = /[一-鿿]/;
afterEach(() => setLang("zh"));

const env: StateEnv = {
  now: () => 1_764_500_000,
  fallbackTimezone: "UTC",
  currentProblem: async () => null,
  loadRecap: async (problemId, slug) => ({ problemId, slug, recap: null, recapSha: null, readAt: 1 }),
};

const deps = (db: RouterDeps["db"]): RouterDeps =>
  new Proxy({ db, state: vi.fn(async () => ({})) } as unknown as RouterDeps, {
    get: (o, k) => (k in o ? (o as never)[k] : vi.fn(async () => ({}))),
  });

const BAD: Msg[] = [
  { v: 1, type: "setLanguage", value: "fr" },
  { v: 1, type: "setBackfill", value: "7" },
  { v: 1, type: "setLeetcode", value: "x" },
  { v: 1, type: "openUrl", url: "https://evil.example/" },
  { v: 1, type: "openedFromQueue", cardId: "lc-0001-p1", date: "2026-11-16" },
  { v: 1, type: "setSkip", cardId: "../x", skip: true },
] as unknown as Msg[];

describe("英文界面：后台文案不含汉字", () => {
  it("router 拒绝原因", async () => {
    const db = await openDb(`kerno-en-${Math.random()}`);
    await setKv(db, "language", "en");
    for (const m of BAD) {
      const r = (await handleMessage(m, deps(db))) as { ok?: boolean; reason?: string };
      expect(r.ok, m.type).toBe(false);
      expect(r.reason, m.type).not.toMatch(CJK);
    }
  });

  it("中文下不变", async () => {
    const db = await openDb(`kerno-zh-${Math.random()}`);
    const r = await handleMessage({ v: 1, type: "setBackfill", value: "7" } as unknown as Msg, deps(db));
    expect(r).toEqual({ ok: false, reason: "回溯范围不对" });
  });

  it("stateOf 的连接文案、范围选项 reason", async () => {
    const db = await openDb(`kerno-en-${Math.random()}`);
    await setKv(db, "language", "en");
    await refreshRepoListing(db, async () => { throw new GitError("network", 0, "x"); });
    const s = await panelState(db, env);
    expect(JSON.stringify(s.connection)).not.toMatch(CJK);
    const v = await scopeView(db, "2026-11-30", "UTC");
    for (const o of [v.options.techniques, v.options.lists, v.difficultyOptions, v.options.companies]) {
      expect(o?.reason).toBeTruthy();
      expect(o?.reason).not.toMatch(CJK);
    }
    clearRepoListing(db);
  });

  it("同步原因、回溯进度", () => {
    setLang("en");
    for (const e of ["旧格式", "notFastForward", "401", "403 forbidden", "rateLimited", "404", "?"]) {
      expect(reasonFor(e).reason).not.toMatch(CJK);
    }
    const paused = { ...retarget(IDLE, "30", 1000), status: "paused" as const, pausedUntil: 5000, lastError: "429", archived: 3 };
    expect(backfillLabel(paused, 1000, "UTC")).not.toMatch(CJK);
    expect(backfillPausedNote(paused, 1000, "UTC")).toMatch(/^Paused until /);
    expect(backfillLabel(IDLE, 0, "UTC")).not.toMatch(CJK);
  });

  it("中文的暂停那句保持原样", () => {
    const paused = { ...retarget(IDLE, "30", 1000), status: "paused" as const, pausedUntil: 5000, lastError: "429" };
    expect(backfillPausedNote(paused, 1000, "UTC")).toMatch(/^暂停到 .+（LeetCode 说太频繁了）$/);
    expect(backfillPausedNote({ ...paused, status: "running" }, 1000, "UTC")).toBeNull();
  });
});

describe("connect 失败说明", () => {
  it("授权类 GitError 按语言翻译，中文原样", () => {
    const lost = new GitError("auth", 401, "GitHub 授权失效了（expired）: bad_refresh_token");
    const none = new GitError("auth", 401, "还没授权");
    expect(userDetail(lost)).toBe("GitHub 授权失效了（expired）: bad_refresh_token");
    expect(userDetail(none)).toBe("还没授权");
    setLang("en");
    expect(userDetail(lost)).toBe("GitHub authorization expired (expired): bad_refresh_token");
    expect(userDetail(none)).not.toMatch(CJK);
  });
});
