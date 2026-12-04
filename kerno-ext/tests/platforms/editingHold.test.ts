// tests/platforms/editingHold.test.ts
//
// 正在编辑的卡切标签页不收起（spec 2026-12-03-kerno-generic-ui §10；LeetCode 和自己的笔记同一条规则）。
// 跑**真的** background/index.ts（tickHarness）：切标签页走真注册的 tabs.onActivated，lastProblem 由真的
// currentCard 写 —— 那正是原来出错的地方（编辑 A → 到有自己那张卡 B 的页 → 没卡的页：面板显示 B、没有编辑器）。
import { afterEach, expect, it } from "vitest";
import { getKv, putLibrary, setKv, type LibraryEntry } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import { startBackground, stopBackground, type TickHarness } from "./tickHarness.js";

const POLICY = { schemaVersion: 1 as const, policyVersion: "pol-edit", createdAt: 1, ...defaultPolicyParams("UTC") };

const web = (cardId: string, url: string, title: string): LibraryEntry => ({
  kind: "web", cardId, path: `cards/${cardId}/meta.json`, blobSha: "a", title,
  source: { url, platform: "web" }, attrs: {}, tags: [], createdAt: 1, updatedAt: 1, lastCompletedAt: 1,
  schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null,
    timezone: null, policyVersion: null, projectionVersion: 1 },
});

const A = web("n-20261203-1000-a", "https://a.example.com/post", "A 页");
const B = web("n-20261203-1001-b", "https://b.example.com/post", "B 页");
const CARDLESS = { url: "https://c.example.com/nothing", title: "没卡的页" };

afterEach(() => stopBackground());

async function start(): Promise<TickHarness> {
  return startBackground({
    lc: { login: "signedIn", submissions: [], details: {} },
    repo: {},
    seed: async (d, head) => {
      await setKv(d, "policy", POLICY);
      await setKv(d, "syncedHead", head);
      await putLibrary(d, [A, B]);
      // 两张卡的正文都已在本机（不走「没缓存」那条路）
      for (const c of [A, B]) await setKv(d, `recap:${c.cardId}`, { cardId: c.cardId, recap: `${c.title} 的正文`, recapSha: "s", readAt: 1 });
    },
  });
}

type S = { recap: { cardId: string } | null; recapEditor: { cardId: string } | null; newCard: { url: string } | null; tab: string };
const state = async (h: TickHarness): Promise<S> => (await h.message({ v: 1, type: "getState" })) as S;

it("编辑 A → 有自己卡 B 的页 → 没卡的页 → 回到 B 页：一直显示 A 的编辑器；关掉编辑器才跟着当前页走", async () => {
  const h = await start();
  await h.setTab({ url: A.source!.url, title: A.title });
  await h.message({ v: 1, type: "openEditor", cardId: A.cardId });
  let s = await state(h);
  expect(s.recapEditor?.cardId).toBe(A.cardId);

  // 到了有自己那张卡的页：仍是 A 和 A 的编辑器（不收起），lastProblem 不被路过的 B 改写
  await h.setTab({ url: B.source!.url, title: B.title });
  s = await state(h);
  expect([s.tab, s.recap?.cardId, s.recapEditor?.cardId]).toEqual(["problem", A.cardId, A.cardId]);
  expect(((await getKv<{ cardId: string }>(h.db, "lastProblem")) ?? null)?.cardId).toBe(A.cardId);

  // 没卡的页：还是 A 的编辑器，不是 B 的阅读态
  await h.setTab(CARDLESS);
  s = await state(h);
  expect([s.recap?.cardId, s.recapEditor?.cardId, s.newCard]).toEqual([A.cardId, A.cardId, null]);

  // 回到 B 页：还是 A
  await h.setTab({ url: B.source!.url, title: B.title });
  s = await state(h);
  expect([s.recap?.cardId, s.recapEditor?.cardId]).toEqual([A.cardId, A.cardId]);

  // 关掉编辑器（放弃）：跟着当前页 → B 的阅读态
  await h.message({ v: 1, type: "discardDraft", cardId: A.cardId });
  s = await state(h);
  expect([s.recap?.cardId, s.recapEditor]).toEqual([B.cardId, null]);
  // 再去没卡的页：「写一条」
  await h.setTab(CARDLESS);
  s = await state(h);
  expect([s.recap, s.newCard?.url]).toEqual([null, CARDLESS.url]);
  // 全程零请求
  expect(h.log).toEqual([]);
});

it("编辑着的卡已经不在题库里：不压，跟着当前标签页走（草稿还在 kv 里）", async () => {
  const h = await start();
  await h.setTab({ url: A.source!.url, title: A.title });
  await h.message({ v: 1, type: "openEditor", cardId: A.cardId });
  await h.db.delete("library", A.cardId);
  await h.setTab({ url: B.source!.url, title: B.title });
  const s = await state(h);
  expect([s.recap?.cardId, s.recapEditor]).toEqual([B.cardId, null]);
  expect(await getKv(h.db, `draft:${A.cardId}`)).not.toBeNull();
});
