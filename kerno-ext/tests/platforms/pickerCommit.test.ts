// @vitest-environment jsdom
// tests/platforms/pickerCommit.test.ts
//
// 设置选择页「一勾一个 commit」的回归（Task 6 fix round 1；记忆 never-risk-rate-limits，用户硬规则）。
// 面板的选择页（真的 renderPicker）接**真的** background/index.ts（tickHarness）：勾选只改选择页，
// 关页时才发 setScope；后台 putScope 和存着的一样就不重建。GitHub 请求在全局 fetch 这一层记。
import { afterEach, expect, it, vi } from "vitest";
import { setKv, putLibrary, type LibraryEntry } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import { cardIdFor } from "../../src/domain/paths.js";
import { startBackground, stopBackground, type TickHarness } from "./tickHarness.js";
import { emptyScope } from "../panel/fixtures.js";
import type { ScopeView } from "../../src/panel/view.js";

const POLICY = { schemaVersion: 1 as const, policyVersion: "pol-picker", createdAt: 1, ...defaultPolicyParams("UTC") };

const card = (problemId: number, slug: string, tags: string[]): LibraryEntry => ({
  kind: "leetcode", lc: { problemId, slug }, cardId: cardIdFor(problemId, slug), path: `cards/${cardIdFor(problemId, slug)}/meta.json`,
  blobSha: "a", title: slug, source: { url: `https://leetcode.com/problems/${slug}/`, platform: "leetcode" },
  attrs: {}, tags, createdAt: null, updatedAt: null, lastCompletedAt: 1,
  schedule: { method: "interval", state: "scheduled", stage: 1, dueAt: "2026-11-01", lastCompletedAt: null,
    timezone: "UTC", policyVersion: "p", projectionVersion: 1 },
});

const SCOPE: ScopeView = emptyScope({
  options: { tags: { values: ["贪心", "二叉树", "滑动窗口"], counts: { 贪心: 1, 二叉树: 1, 滑动窗口: 1 }, reason: null }, lists: { values: [], counts: {}, reason: null } },
});

afterEach(() => stopBackground());

/** 心跳那一轮之后新进 outbox 的条目（推完的条目留着、标 synced，所以按 opId 减掉起跑时的） */
const before = new Set<string>();
const outbox = async (h: TickHarness) => (await h.db.getAll("outbox")).filter((e) => !before.has(e.opId));

/** 起后台，先跳一轮心跳把今天的计划排出来（rebuildToday 只重建已有的计划）；之后的日志从零算 */
async function start(): Promise<TickHarness> {
  const h = await startBackground({
    lc: { login: "signedIn", submissions: [], details: {} },
    repo: {},
    seed: async (d, head) => {
      await setKv(d, "policy", POLICY);
      await setKv(d, "syncedHead", head);
      await setKv(d, "lc:enabled", false);
      await putLibrary(d, [card(1, "two-sum", ["贪心"]), card(2, "tree", ["二叉树"]), card(3, "window", ["滑动窗口"])]);
    },
  });
  await h.fire("alarm");
  expect(await h.db.get("kv", "dailyPlan")).toBeDefined();
  before.clear();
  for (const e of await h.db.getAll("outbox")) before.add(e.opId);
  h.log.length = 0;
  return h;
}

/** 面板那一侧：真的选择页，send 接到后台；关页 = 点「返回」 */
async function openPicker(h: TickHarness) {
  const { renderPicker, resetUiState } = await import("../../src/panel/dom.js");
  resetUiState();
  const pending: Array<Promise<unknown>> = [];
  const host = document.createElement("div");
  host.append(renderPicker("tags", SCOPE, (m) => void pending.push(h.message(m)), () => {}));
  const box = (v: string) => host.querySelector<HTMLInputElement>(`input[value="${v}"]`)!;
  return {
    tick(v: string) {
      const b = box(v);
      b.checked = !b.checked;
      b.dispatchEvent(new Event("change", { bubbles: true }));
    },
    async close() {
      host.querySelector<HTMLButtonElement>("#picker-back")!.click();
      await Promise.all(pending);
    },
    pending,
  };
}

/** 网络请求（日志里还有 ≥1 秒的停顿：选择页自己那个 30 秒兜底计时器也算一条，不是请求） */
const net = (h: TickHarness) => h.log.filter((l) => !l.startsWith("sleep("));
const commits = (h: TickHarness) => h.log.filter((l) => l === "gh.POST /git/commits");

it("勾了又取消再关：零 outbox 条目、零推送", async () => {
  const h = await start();
  const p = await openPicker(h);
  p.tick("贪心");
  p.tick("贪心");
  await p.close();
  expect(p.pending).toHaveLength(0);
  expect(await outbox(h)).toEqual([]);
  expect(net(h)).toEqual([]);
});

it("隔 6 秒勾一下、勾十下再关：只有一份计划、一个 commit", async () => {
  const h = await start();
  const p = await openPicker(h);
  for (let i = 0; i < 10; i++) {
    p.tick(["贪心", "二叉树", "滑动窗口"][i % 3]!);
    h.advance(6);
    await vi.advanceTimersByTimeAsync(6000);
  }
  expect(p.pending).toHaveLength(0);
  expect(net(h)).toEqual([]);
  await p.close();
  expect(p.pending).toHaveLength(1);
  expect(commits(h)).toHaveLength(1);
  // outbox 里只多了一条：一份计划
  const added = await outbox(h);
  expect(added.map((e) => e.ops.map((o) => o.kind))).toEqual([["plan"]]);
  // 同一组再发一遍（比如另一个窗口原样提交）：后台 putScope 挡住
  const n = net(h).length;
  await h.message({ v: 1, type: "setScope", target: { kind: "tags" }, values: ["滑动窗口", "二叉树"] });
  await h.message({ v: 1, type: "setScope", target: { kind: "tags" }, values: ["二叉树", "滑动窗口", "二叉树"] });
  expect(await outbox(h)).toHaveLength(1);
  expect(net(h).slice(n)).toEqual([]);
});

it("开着不动 30 秒：兜底发一次；之后再关、没再改就不发", async () => {
  const h = await start();
  const p = await openPicker(h);
  p.tick("二叉树");
  await vi.advanceTimersByTimeAsync(30_000);
  await Promise.all(p.pending);
  expect(p.pending).toHaveLength(1);
  expect(commits(h)).toHaveLength(1);
  await p.close();
  expect(p.pending).toHaveLength(1);
  expect(commits(h)).toHaveLength(1);
});
