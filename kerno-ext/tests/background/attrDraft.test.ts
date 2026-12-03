import { beforeEach, describe, expect, it } from "vitest";
import {
  applyAttrEdits, applyAttrRename, applyLayout, attrDraft, attrDraftDue, commitAttrDraft, mergeEdit, removeAttrValue, serial,
} from "../../src/background/attrDraft.js";
import { allLibrary, getKv, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import { ANY_SCOPE } from "../../src/practice/candidates.js";

const NOW = 1_800_000_000;
let db: KernoDb;
let n = 0;
const card = (i: number, groups?: Record<string, string[]>): LibraryEntry => ({
  cardId: `n-${i}`, problemId: null, platform: "note", url: null,
  path: `cards/n-${i}/meta.json`, blobSha: "m", slug: "", title: `笔记 ${i}`, difficulty: null,
  techniques: null, companies: null, lastAcceptedAt: null,
  schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 },
  ...(groups ? { groups } : {}),
});
const byId = async (id: string) => (await allLibrary(db)).find((e) => e.cardId === id)!;
const outbox = () => db.getAll("outbox");

beforeEach(async () => {
  db = await openDb(`kerno-attr-${n++}`);
});

describe("mergeEdit", () => {
  const empty = { edits: [], renames: [], journey: null, touchedAt: 0 };
  it("先加后减抵消；不同卡分开", () => {
    let d = mergeEdit(empty, { cardId: "a", group: "课程", add: ["书"], remove: [] });
    d = mergeEdit(d, { cardId: "b", group: "课程", add: ["书"], remove: [] });
    d = mergeEdit(d, { cardId: "a", group: "课程", add: [], remove: ["书"] });
    expect(d.edits).toEqual([{ cardId: "b", group: "课程", add: ["书"], remove: [] }]);
  });
});

describe("applyAttrEdits / commitAttrDraft", () => {
  it("本地题库当场变；公司走 companies 字段", async () => {
    await putLibrary(db, [card(1)]);
    await applyAttrEdits(db, [{ cardId: "n-1", group: "课程", add: ["书"], remove: [] }, { cardId: "n-1", group: "公司", add: ["Meta"], remove: [] }], NOW);
    const e = await byId("n-1");
    expect(e.groups).toEqual({ 课程: ["书"] });
    expect(e.companies).toEqual(["Meta"]);
  });

  it("300 张卡改完 → outbox 里只有一个条目、一个 attrEdit op", async () => {
    await putLibrary(db, Array.from({ length: 300 }, (_, i) => card(i, { 课程: ["书"] })));
    expect(await removeAttrValue(db, "课程", "书", NOW)).toBe(300);
    expect(await commitAttrDraft(db, "w", NOW + 3)).toBe(true);
    const all = await outbox();
    expect(all).toHaveLength(1);
    expect(all[0]!.ops).toHaveLength(1);
    expect(all[0]!.ops[0]).toMatchObject({ kind: "attrEdit" });
    expect((all[0]!.ops[0] as unknown as { edits: unknown[] }).edits).toHaveLength(300);
    expect(await getKv(db, "attrDraft")).toBeNull();
    expect((await byId("n-7")).groups).toBeUndefined();
  });

  it("空草稿不入队；加了又减回去也不入队", async () => {
    await putLibrary(db, [card(1)]);
    expect(await commitAttrDraft(db, "w", NOW)).toBe(false);
    await applyAttrEdits(db, [{ cardId: "n-1", group: "课程", add: ["书"], remove: [] }], NOW);
    await applyAttrEdits(db, [{ cardId: "n-1", group: "课程", add: [], remove: ["书"] }], NOW);
    expect(await commitAttrDraft(db, "w", NOW)).toBe(false);
    expect(await outbox()).toHaveLength(0);
  });

  it("停手 3 秒才算到期（心跳兜底）", async () => {
    await putLibrary(db, [card(1)]);
    await applyAttrEdits(db, [{ cardId: "n-1", group: "课程", add: ["书"], remove: [] }], NOW);
    expect(await attrDraftDue(db, NOW + 2)).toBe(false);
    expect(await attrDraftDue(db, NOW + 3)).toBe(true);
  });

  it("并发两条：排队执行，两条都在草稿里", async () => {
    await putLibrary(db, [card(1), card(2)]);
    await Promise.all([
      serial(() => applyAttrEdits(db, [{ cardId: "n-1", group: "课程", add: ["书"], remove: [] }], NOW)),
      serial(() => applyAttrEdits(db, [{ cardId: "n-2", group: "课程", add: ["书"], remove: [] }], NOW)),
    ]);
    expect((await attrDraft(db)).edits).toHaveLength(2);
  });
});

describe("改名 / 隐藏", () => {
  it("用户属性：本地键改掉、已选筛选换名、排列换名、草稿先改名后加减", async () => {
    await putLibrary(db, [card(1, { 课程: ["书"] })]);
    await setKv(db, "scope", { ...ANY_SCOPE, techniques: ["课程/书"], v: 3 });
    await setKv(db, "journey", { scopeRows: ["课程", "公司"] });
    await applyAttrEdits(db, [{ cardId: "n-1", group: "课程", add: ["课"], remove: [] }], NOW);
    await applyAttrRename(db, "课程", "出处", NOW);
    expect((await byId("n-1")).groups).toEqual({ 出处: ["书", "课"] });
    expect((await getKv<{ techniques: string[] }>(db, "scope"))!.techniques).toEqual(["出处/书"]);
    expect((await getKv<{ scopeRows: string[] }>(db, "journey"))!.scopeRows).toEqual(["出处", "公司"]);
    await commitAttrDraft(db, "w", NOW);
    const ops = (await outbox())[0]!.ops;
    expect(ops.map((o) => o.kind)).toEqual(["attrRename", "attrEdit", "journeyKeys"]);
    expect(ops[1]).toMatchObject({ edits: [{ group: "出处", add: ["课"] }] });
  });

  it("公司改名只写显示名", async () => {
    await putLibrary(db, [{ ...card(1), companies: ["Meta"] }]);
    await applyAttrRename(db, "公司", "雇主", NOW);
    expect((await byId("n-1")).companies).toEqual(["Meta"]);
    expect((await getKv<{ attrNames: Record<string, string> }>(db, "journey"))!.attrNames).toEqual({ 公司: "雇主" });
  });

  it("隐藏属性 → 它的已选筛选清掉（不留看不见的条件），别的留着", async () => {
    await setKv(db, "scope", { ...ANY_SCOPE, techniques: ["课程/书", "易错"], difficulties: ["Hard"], v: 3 });
    expect(await applyLayout(db, { scopeHidden: ["课程", "@difficulty"] }, NOW)).toBe(true);
    const s = (await getKv<{ techniques: string[]; difficulties: string[] }>(db, "scope"))!;
    expect(s.techniques).toEqual(["易错"]);
    expect(s.difficulties).toEqual([]);
  });
});

describe("拖动排序落到 journey", async () => {
  const { applyAttrChange } = await import("../../src/background/attrDraft.js");
  it("属性卡 → scopeRows（隐藏的留在原位）；旧卡 → cardRows.review", async () => {
    await setKv(db, "journey", { scopeRows: ["@platform", "公司", "题型", "@difficulty", "@lists"], scopeHidden: ["题型"] });
    await applyAttrChange(db, { op: "layout", cardRows: { attrs: ["@lists", "@platform", "公司", "@difficulty"] } }, NOW);
    const j = (await getKv<{ scopeRows: string[] }>(db, "journey"))!;
    expect(j.scopeRows).toEqual(["@lists", "@platform", "题型", "公司", "@difficulty"]);
    await applyAttrChange(db, { op: "layout", cardRows: { review: ["cap", "time", "method", "ladder"] } }, NOW);
    expect((await getKv<{ cardRows: Record<string, string[]> }>(db, "journey"))!.cardRows).toEqual({ review: ["cap", "time", "method", "ladder"] });
    expect((await attrDraft(db)).journey).toMatchObject({ scopeRows: j.scopeRows, cardRows: { review: ["cap", "time", "method", "ladder"] } });
  });
});

describe("没变就不记", async () => {
  const { applyAttrChange } = await import("../../src/background/attrDraft.js");
  it("拖回原位 / 隐藏列表没变：草稿不动", async () => {
    await setKv(db, "journey", { scopeHidden: ["题型"] });
    await applyAttrChange(db, { op: "layout", cardRows: { attrs: ["@platform", "公司", "题型", "@difficulty", "@lists"] } }, NOW);
    await applyAttrChange(db, { op: "layout", scopeHidden: ["题型"] }, NOW);
    expect(await getKv(db, "attrDraft")).toBeNull();
  });
});
