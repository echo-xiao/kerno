import { describe, expect, it } from "vitest";
import { reasonFor, syncStatus } from "../../src/background/uiState.js";
import type { OutboxEntry } from "../../src/store/db.js";

const e = (over: Partial<OutboxEntry>): OutboxEntry => ({
  opId: "op-1",
  writerId: "w-1",
  ops: [],
  status: "pending",
  attempts: 0,
  nextAttemptAt: null,
  lastError: null,
  createdAt: 1,
  seq: 1,
  ...over,
});

describe("syncStatus", () => {
  it("没推过也没积压 → never，不说「已同步」", () => {
    expect(syncStatus([], null)).toEqual({ kind: "never" });
  });

  it("有待同步就报条数，不提已同步", () => {
    expect(syncStatus([e({}), e({ opId: "op-2" })], 100)).toEqual({ kind: "pending", count: 2 });
  });

  it("队列空了才叫已同步，并带上时刻", () => {
    expect(syncStatus([e({ status: "synced" })], 1795985489)).toEqual({
      kind: "synced",
      at: 1795985489,
    });
  });

  it("失败优先于待同步 —— 它需要人做决定", () => {
    const r = syncStatus(
      [e({ status: "retryWait", lastError: "429 rateLimited: x" }), e({ opId: "op-2" })],
      1,
    );
    expect(r.kind).toBe("failed");
  });
});

describe("reasonFor 把状态码翻成人话", () => {
  it("422 不是快进式更新", () => {
    const r = reasonFor("422 notFastForward: Update is not a fast forward");
    expect(r.reason).toBe("仓库上有别的改动，正在重新合并");
    expect(r.action).toBe("retry");
  });

  it("401 要重新授权", () => {
    expect(reasonFor("401 auth: Bad credentials")).toEqual({
      reason: "GitHub 授权失效了",
      action: "reauth",
    });
  });

  it("403 权限不足也要人去处理", () => {
    expect(reasonFor("403 forbidden: Resource not accessible by integration").action).toBe("reauth");
  });

  it("404 要说清楚两种可能，GitHub 自己分不出来", () => {
    expect(reasonFor("404 notFound: Not Found").reason).toContain("没装到这个仓库");
  });

  it("限流就说限流", () => {
    expect(reasonFor("429 rateLimited: Too many requests").reason).toContain("太频繁");
  });

  it("认不出来的错误不抄状态码给用户看", () => {
    const r = reasonFor('500 other: {"message":"boom"}');
    expect(r.reason).toBe("同步没成功，稍后自动重试");
    expect(r.reason).not.toMatch(/\d{3}/);
  });
});

describe("写题解的冲突是另一类状态", () => {
  const recapConflict = () =>
    e({
      status: "conflict",
      lastError: "这道题的题解在别处改过了",
      ops: [
        { kind: "recap", problemId: 33, slug: "p33", text: "我写的", baseText: "旧的", images: [] },
      ],
    });

  it("它不是「失败」—— 重试一百次结果一样，要人做决定", () => {
    const s = syncStatus([recapConflict()], null);
    expect(s.kind).toBe("recapConflict");
    expect(s.kind === "recapConflict" && s.problemId).toBe(33);
  });

  it("它比「待同步」靠前 —— 需要人决定的事比「还在推」更急", () => {
    const s = syncStatus([recapConflict(), e({ opId: "op-2" })], null);
    expect(s.kind).toBe("recapConflict");
  });

  it("没有冲突时照旧", () => {
    expect(syncStatus([e({})], null).kind).toBe("pending");
  });
});
