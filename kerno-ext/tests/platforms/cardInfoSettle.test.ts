// tests/platforms/cardInfoSettle.test.ts
//
// 改标题 / 改来源连着点几下：停手 5 秒推一次（flushSoon），来回改并进同一条 cardInfo（db.amendPendingCardInfo）——
// 一个 commit，不是一下一个（spec 2026-12-03-kerno-generic-ui §10「来回改来源」）。跑真的 background/index.ts。
import { afterEach, expect, it } from "vitest";
import { putLibrary, setKv } from "../../src/store/db.js";
import { defaultPolicyParams } from "../../src/practice/policy.js";
import { encodeMeta } from "../../src/domain/metaCodec.js";
import { entryFrom } from "../../src/background/library.js";
import type { CardMeta } from "../../src/domain/types.js";
import { startBackground, stopBackground } from "./tickHarness.js";

const POLICY = { schemaVersion: 1 as const, policyVersion: "pol-info", createdAt: 1, ...defaultPolicyParams("UTC") };
const ID = "n-20261201-1000-post";
const PATH = `cards/${ID}/meta.json`;
const meta: CardMeta = {
  schemaVersion: 1, cardId: ID, kind: "web", title: "一篇", source: { url: "https://a.example.com/post", platform: "web" },
  attrs: {}, tags: [], createdAt: 1, updatedAt: 1, firstCompletedAt: 1, lastCompletedAt: 1, solutions: [],
  schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null,
    timezone: null, policyVersion: null, projectionVersion: 1 },
} as unknown as CardMeta;

afterEach(() => stopBackground());

it("网页 ↔ 笔记来回点、再改两次标题：停手之后一个 commit，最后的样子", async () => {
  const raw = JSON.stringify(encodeMeta(meta));
  const h = await startBackground({
    lc: { login: "signedIn", submissions: [], details: {} },
    repo: { [PATH]: raw },
    seed: async (d, head) => {
      await setKv(d, "policy", POLICY);
      await setKv(d, "syncedHead", head);
      await putLibrary(d, [entryFrom(PATH, "sha", raw)!]);
    },
  });
  for (const m of [
    { type: "setSource", cardId: ID, kind: "note" },
    { type: "setSource", cardId: ID, kind: "web" },
    { type: "setSource", cardId: ID, kind: "note" },
    { type: "setTitle", cardId: ID, title: "改一次" },
    { type: "setTitle", cardId: ID, title: "改两次" },
  ]) {
    await h.post({ v: 1, ...m });
    h.advance(1);
  }
  await h.drain();
  expect(h.log.filter((l) => l === "gh.POST /git/commits")).toHaveLength(1);
  const pushed = JSON.parse(h.repoFiles().get(PATH)!) as { kind: string; title: string };
  expect([pushed.kind, pushed.title]).toEqual(["note", "改两次"]);
});
