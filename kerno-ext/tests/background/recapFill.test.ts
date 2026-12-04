import { beforeEach, describe, expect, it } from "vitest";
import { openDb, putLibrary, setKv, getKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import { awaitingRemote, fillRecapOnce, FILL_WINDOW, type FillDeps } from "../../src/background/recapFill.js";
import { recapKey } from "../../src/background/content.js";

const card = (cardId: string, cardSha: string | null = "sha"): LibraryEntry => ({
  kind: "note", cardId, path: `cards/${cardId}/meta.json`, blobSha: "a", title: cardId, attrs: {}, tags: [],
  createdAt: 1, updatedAt: 1, lastCompletedAt: 1, cardSha,
  schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null,
    timezone: null, policyVersion: null, projectionVersion: 1 },
});

let db: KernoDb;
let t: number;
let reads: string[];
/** 读一次：ok → 写缓存（同 refreshRecap 读到了）；fail → 什么都不写（同 refreshRecap 吞掉错误回退缓存） */
let outcome: "ok" | "fail";
const deps = (): FillDeps => ({
  db,
  now: () => t,
  online: () => true,
  read: async (cardId, ref) => {
    reads.push(`${cardId}@${ref}`);
    if (outcome === "ok") await setKv(db, recapKey(cardId), { cardId, recap: "正文", recapSha: "s", readAt: t });
  },
});

beforeEach(async () => {
  db = await openDb(`kerno-fill-${Math.random()}`);
  t = 1_000_000;
  reads = [];
  outcome = "ok";
  await setKv(db, "tokens", { accessToken: "a" });
  await setKv(db, "syncedHead", "head1");
  await putLibrary(db, [card("n-a"), card("n-b"), card("n-none", null)]);
});

describe("awaitingRemote", () => {
  it("没读过（readAt 0、没正文）且题库记着 cardSha 才算", () => {
    const never = { cardId: "x", recap: null, recapSha: null, readAt: 0 };
    expect(awaitingRemote(never, card("x"))).toBe(true);
    expect(awaitingRemote(never, card("x", null))).toBe(false);
    expect(awaitingRemote(never, null)).toBe(false);
    expect(awaitingRemote({ ...never, readAt: 5 }, card("x"))).toBe(false);
  });
});

describe("fillRecapOnce：一张卡的一次读（带闸）", () => {
  it("读一次（按 syncedHead，不另问 HEAD），读到了之后再来零请求", async () => {
    expect(await fillRecapOnce(deps(), "n-a")).toBe(true);
    expect(await fillRecapOnce(deps(), "n-a")).toBe(false);
    t += FILL_WINDOW * 10;
    expect(await fillRecapOnce(deps(), "n-a")).toBe(false);
    expect(reads).toEqual(["n-a@head1"]);
  });

  it("同一张同时来两下：单飞，一个请求", async () => {
    const [x, y] = await Promise.all([fillRecapOnce(deps(), "n-a"), fillRecapOnce(deps(), "n-a")]);
    expect([x, y]).toEqual([true, true]);
    expect(reads).toHaveLength(1);
  });

  it("读失败：这张卡窗口内不再试，别的卡也停（GitHub 不通时这条路窗口内最多一个请求）；过了窗口再试一次", async () => {
    outcome = "fail";
    expect(await fillRecapOnce(deps(), "n-a")).toBe(false);
    expect(await fillRecapOnce(deps(), "n-a")).toBe(false);
    expect(await fillRecapOnce(deps(), "n-b")).toBe(false);
    expect(reads).toEqual(["n-a@head1"]);
    // 记在 kv 里：worker 被杀重来也照样挡
    expect(await getKv(db, "recapFill")).toMatchObject({ tried: { "n-a": t }, pausedUntil: t + FILL_WINDOW });
    t += FILL_WINDOW;
    outcome = "ok";
    expect(await fillRecapOnce(deps(), "n-b")).toBe(true);
    expect(reads).toEqual(["n-a@head1", "n-b@head1"]);
  });

  it("不读：有缓存、远端没有 card.md、断网、没授权、还没同步过题库", async () => {
    await setKv(db, recapKey("n-a"), { cardId: "n-a", recap: null, recapSha: null, readAt: 5 });
    expect(await fillRecapOnce(deps(), "n-a")).toBe(false);
    expect(await fillRecapOnce(deps(), "n-none")).toBe(false);
    expect(await fillRecapOnce({ ...deps(), online: () => false }, "n-b")).toBe(false);
    await setKv(db, "tokens", null);
    expect(await fillRecapOnce(deps(), "n-b")).toBe(false);
    await setKv(db, "tokens", { accessToken: "a" });
    await setKv(db, "syncedHead", null);
    expect(await fillRecapOnce(deps(), "n-b")).toBe(false);
    expect(reads).toEqual([]);
  });
});

describe("fix round 2", () => {
  it("远端 404（题库记着 cardSha，读到的却是没有 —— 多半是同步到一半、syncedHead 还是旧的）：不算读到、不整条停，这张卡窗口内不再试", async () => {
    const missing: FillDeps = { ...deps(), read: async (cardId, ref) => { reads.push(`${cardId}@${ref}`); return { missing: true }; } };
    expect(await fillRecapOnce(missing, "n-a")).toBe(false);
    expect(await getKv(db, recapKey("n-a"))).toBeNull();
    expect(await fillRecapOnce(missing, "n-a")).toBe(false);
    // 404 不是 GitHub 不通：别的卡照读
    expect(await fillRecapOnce(deps(), "n-b")).toBe(true);
    expect(reads).toEqual(["n-a@head1", "n-b@head1"]);
    expect((await getKv<{ pausedUntil: number | null }>(db, "recapFill"))!.pausedUntil).toBeNull();
    t += FILL_WINDOW;
    expect(await fillRecapOnce(deps(), "n-a")).toBe(true);
  });

  it("几张卡同时来：闸的记录不互相盖掉（谁试过、谁没读到停了整条）", async () => {
    outcome = "fail";
    await putLibrary(db, ["n-c", "n-d", "n-e"].map((id) => card(id)));
    await Promise.all(["n-a", "n-b", "n-c", "n-d", "n-e"].map((id) => fillRecapOnce(deps(), id)));
    const gate = (await getKv<{ tried: Record<string, number>; pausedUntil: number | null }>(db, "recapFill"))!;
    expect(Object.keys(gate.tried).sort()).toEqual(["n-a", "n-b", "n-c", "n-d", "n-e"]);
    expect(gate.pausedUntil).toBe(t + FILL_WINDOW);
  });
});
