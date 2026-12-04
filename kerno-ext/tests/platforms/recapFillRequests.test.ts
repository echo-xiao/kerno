// tests/platforms/recapFillRequests.test.ts
//
// 没读过的卡「读一次」那条路的请求数（spec 2026-12-03-kerno-generic-ui §10；记忆 never-risk-rate-limits，用户硬规则）。
// 跑**真的** background/index.ts（tickHarness），请求在全局 fetch 这一层记：GitHub / LeetCode 任何一条都算。
//
// 10 张本机没缓存、远端有 card.md 的笔记卡，侧栏开着，一分钟里来回切：每张最多读一次（一共 ≤ 10 个请求），
// 读到了之后再回来零请求。切页 = tabs.onActivated（真注册的那个）+ 面板随后来拉一次 getState（推一声之后它就这么做）。
import { afterEach, expect, it } from "vitest";
import { getKv, putLibrary, setKv, type LibraryEntry } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import { startBackground, stopBackground, type TickHarness } from "./tickHarness.js";

const POLICY = { schemaVersion: 1 as const, policyVersion: "pol-fill", createdAt: 1, ...defaultPolicyParams("UTC") };

const cards: LibraryEntry[] = Array.from({ length: 10 }, (_, i) => ({
  kind: "web", cardId: `n-20261201-100${i}-c${i}`, path: `cards/n-20261201-100${i}-c${i}/meta.json`, blobSha: "a",
  title: `卡 ${i}`, source: { url: `https://site${i}.example.com/post`, platform: "web" }, attrs: {}, tags: [],
  createdAt: 1, updatedAt: 1, lastCompletedAt: 1, cardSha: `sha-${i}`,
  schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null,
    timezone: null, policyVersion: null, projectionVersion: 1 },
}));

afterEach(() => stopBackground());

async function start(): Promise<TickHarness> {
  return startBackground({
    lc: { login: "signedIn", submissions: [], details: {} },
    repo: Object.fromEntries(cards.map((c) => [`cards/${c.cardId}/card.md`, `${c.title} 的正文`])),
    seed: async (d, head) => {
      await setKv(d, "policy", POLICY);
      await setKv(d, "syncedHead", head);
      await putLibrary(d, cards);
    },
  });
}

type S = { recap: { cardId: string; empty: string | null } | null };
async function visit(h: TickHarness, c: LibraryEntry): Promise<S> {
  await h.setTab({ url: c.source!.url, title: c.title });
  return (await h.message({ v: 1, type: "getState" })) as S;
}

it("10 张没缓存的卡一分钟里来回切：每张最多读一次（≤ 10 个请求），读到了之后再回来零请求", async () => {
  const h = await start();
  // 第一次看到：「正在读」，后台读一次
  const first = await visit(h, cards[0]!);
  expect(first.recap).toMatchObject({ cardId: cards[0]!.cardId, empty: "loading" });
  // 一分钟里来回切 40 次（每 1.5 秒一下）
  for (let i = 1; i < 40; i++) {
    h.advance(1.5);
    await visit(h, cards[(i * 7) % 10]!);
  }
  const reads = h.log.filter((l) => l.startsWith("gh.GET /contents/"));
  expect(reads.length).toBeLessThanOrEqual(10);
  // 别的请求一条都没有（不另问 HEAD、不碰 LeetCode）
  expect(h.log.filter((l) => !l.startsWith("gh.GET /contents/"))).toEqual([]);
  // 每张都读到了：再回来是正文，零请求
  const n = h.log.length;
  for (const c of cards) {
    h.advance(1);
    const s = await visit(h, c);
    expect(s.recap).toMatchObject({ cardId: c.cardId, empty: null });
  }
  expect(h.log.length).toBe(n);
  expect(new Set(reads).size).toBe(reads.length);
  expect(await getKv(h.db, `recap:${cards[3]!.cardId}`)).toMatchObject({ recap: "卡 3 的正文" });
});

it("断网：一个请求都不发，照旧「正在读」", async () => {
  const h = await start();
  const nav = globalThis.navigator;
  Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
  try {
    for (const c of cards) expect((await visit(h, c)).recap?.empty).toBe("loading");
  } finally {
    Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
  }
  expect(h.log).toEqual([]);
});

it("还在读的卡：openEditor 再挡一道（面板禁了，消息可能从别处来）—— 不拿空基准起草稿、不进编辑", async () => {
  const h = await start();
  const nav = globalThis.navigator;
  Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
  try {
    await visit(h, cards[0]!);
    await h.message({ v: 1, type: "openEditor", cardId: cards[0]!.cardId });
  } finally {
    Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
  }
  expect(await getKv(h.db, `draft:${cards[0]!.cardId}`)).toBeNull();
  expect(await getKv(h.db, "editing")).toBeNull();
});

// fix round 2 ——————————————————————————————————————————————————————————————

it("card.md 里引用了图：读一次就是 1 个请求（图不在这条路上读，留给面板上那张卡原来的刷新）", async () => {
  const c = cards[0]!;
  const h = await startBackground({
    lc: { login: "signedIn", submissions: [], details: {} },
    repo: { [`cards/${c.cardId}/card.md`]: "正文\n\n![a](assets/a.png)\n\n![b](assets/b.png)\n\n![c](./assets/c.jpg)" },
    seed: async (d, head) => {
      await setKv(d, "policy", POLICY);
      await setKv(d, "syncedHead", head);
      await putLibrary(d, [c]);
    },
  });
  expect((await visit(h, c)).recap).toMatchObject({ cardId: c.cardId, empty: "loading" });
  expect(h.log).toEqual([expect.stringMatching(new RegExp(`^gh\\.GET /contents/cards/${c.cardId}/card\\.md\\?ref=`))]);
  expect(await getKv(h.db, `recap:${c.cardId}`)).toMatchObject({ recap: expect.stringContaining("正文") });
});

it("同步到一半（题库已按新 HEAD 写了这张卡、syncedHead 还是旧的）：旧 ref 上 404 不记成「还没写」，照旧「正在读」、不许编辑，窗口过了再读", async () => {
  const c = cards[0]!;
  let realHead = "";
  const h = await startBackground({
    lc: { login: "signedIn", submissions: [], details: {} },
    repo: { [`cards/${c.cardId}/card.md`]: "另一台写的正文" },
    seed: async (d, head) => {
      realHead = head;
      await setKv(d, "policy", POLICY);
      // 旧 HEAD：它的树里还没有这张卡（假 GitHub 对不认识的 ref 回 404，同「那一版里没这个文件」）
      await setKv(d, "syncedHead", "c999");
      await putLibrary(d, [c]);
    },
  });
  expect((await visit(h, c)).recap).toMatchObject({ empty: "loading" });
  expect(h.log).toEqual([`gh.GET /contents/cards/${c.cardId}/card.md?ref=c999`]);
  expect(await getKv(h.db, `recap:${c.cardId}`)).toBeNull();
  // 还是「正在读」：编辑挡着（拿空基准存 = 盖掉远端那份）
  h.advance(1);
  expect((await visit(h, c)).recap).toMatchObject({ empty: "loading" });
  await h.message({ v: 1, type: "openEditor", cardId: c.cardId });
  expect(await getKv(h.db, `draft:${c.cardId}`)).toBeNull();
  // 窗口内这张卡不再试
  expect(h.log).toHaveLength(1);
  // 同步收尾（syncedHead 到了新 HEAD），窗口过了：再读一次就读到了
  await setKv(h.db, "syncedHead", realHead);
  h.advance(10 * 60);
  await visit(h, c);
  expect(h.log).toHaveLength(2);
  expect(await getKv(h.db, `recap:${c.cardId}`)).toMatchObject({ recap: "另一台写的正文" });
  expect(((await h.message({ v: 1, type: "getState" })) as S).recap).toMatchObject({ empty: null });
});
