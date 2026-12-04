import { describe, expect, it } from "vitest";
import { reasonFor, syncStatus } from "../../src/background/uiState.js";
import { ID_TAKEN_ERROR } from "../../src/sync/outbox.js";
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
    expect(syncStatus([], null, null, 0)).toEqual({ kind: "never" });
  });

  it("有待同步就报条数，不提已同步", () => {
    expect(syncStatus([e({}), e({ opId: "op-2" })], 100, null, 0)).toEqual({
      kind: "pending",
      count: 2,
    });
  });

  it("队列空了才叫已同步，并带上时刻", () => {
    expect(syncStatus([e({ status: "synced" })], 1795985489, null, 0)).toEqual({
      kind: "synced",
      at: 1795985489,
    });
  });

  it("失败优先于待同步 —— 它需要人做决定", () => {
    const r = syncStatus(
      [e({ status: "retryWait", lastError: "429 rateLimited: x" }), e({ opId: "op-2" })],
      1,
      null,
      0,
    );
    expect(r.kind).toBe("failed");
  });
});

describe("撞号和别的失败一起（fix round 2 #2）", () => {
  const taken = e({
    opId: "op-taken",
    status: "authRequired",
    lastError: ID_TAKEN_ERROR,
    ops: [{ kind: "seedCards", cards: [{ cardId: "n-x", meta: {} as never, fromCreate: true }] }],
  });
  it("要重新授权的排在撞号前面：一张隔离的卡挡不住「去重新授权」", () => {
    const auth = e({ opId: "op-auth", status: "authRequired", lastError: "401 auth: Bad credentials", createdAt: 9 });
    expect(syncStatus([taken, auth], 1, null, 0)).toMatchObject({ kind: "failed", action: "reauth" });
    const noWrite = e({ opId: "op-403", status: "authRequired", lastError: "403 forbidden: no", createdAt: 9 });
    expect(syncStatus([taken, noWrite], 1, null, 0)).toMatchObject({ kind: "failed", action: "reauth" });
  });
  it("只有撞号：action idTaken（不给「重试」）、带上那张卡", () => {
    expect(syncStatus([taken, e({ opId: "op-held" })], 1, null, 0)).toEqual({
      kind: "failed", reason: reasonFor(ID_TAKEN_ERROR).reason, action: "idTaken", cardId: "n-x",
    });
  });
});

describe("reasonFor 把状态码翻成人话", () => {
  it("建卡撞号：说清楚没推上去、正文在草稿里；动作不是重试", () => {
    expect(reasonFor(ID_TAKEN_ERROR).reason).toContain("草稿");
    expect(reasonFor(ID_TAKEN_ERROR).action).toBe("idTaken");
  });
  it("旧格式仓库：一句话，叫人先搬家", () => {
    expect(reasonFor("仓库还是旧格式（problems/），先运行搬家脚本")).toEqual({
      reason: "仓库还是旧格式，先搬家",
      action: "retry",
    });
  });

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

describe("撞上远端改动：照推，说一句，不给按钮（2026-12-01 改口）", () => {
  const over = (at: number) => ({ cardId: "lc-0033-p33", at });

  it("刚覆盖过 → 说「已用你这一版覆盖」，而且压过「已同步」", () => {
    const s = syncStatus([e({ status: "synced" })], 1000, over(1000), 1000);
    expect(s.kind).toBe("overwroteRemote");
    expect(s.kind === "overwroteRemote" && s.cardId).toBe("lc-0033-p33");
  });

  it("过两分钟就不说了 —— 它是一句「刚才发生了什么」，不是一个要处理的状态", () => {
    const s = syncStatus([e({ status: "synced" })], 1000, over(1000), 1000 + 121);
    expect(s.kind).toBe("synced");
  });

  it("从来没覆盖过就什么都不说", () => {
    expect(syncStatus([e({ status: "synced" })], 1000, null, 1000).kind).toBe("synced");
  });
});
