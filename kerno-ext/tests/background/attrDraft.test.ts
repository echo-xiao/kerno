import { beforeEach, describe, expect, it } from "vitest";
import { t } from "../../src/i18n/index.js";
import {
  applyAttrEdits, applyAttrRename, applyLayout, attrDraft, attrDraftDue, commitAttrDraft, mergeEdit, removeAttrValue, serial,
} from "../../src/background/attrDraft.js";
import { allLibrary, getKv, openDb, putLibrary, setKv, type KernoDb, type LibraryEntry } from "../../src/store/db.js";
import { ANY_SCOPE } from "../../src/practice/candidates.js";

const NOW = 1_800_000_000;
let db: KernoDb;
let n = 0;
const card = (i: number, groups?: Record<string, string[]>): LibraryEntry => ({
  cardId: `n-${i}`, kind: "note",
  path: `cards/n-${i}/meta.json`, blobSha: "m", title: `笔记 ${i}`,
  attrs: groups ?? {}, tags: [], createdAt: null, updatedAt: null, lastCompletedAt: null,
  schedule: { method: null, state: "waitingForFirstReview", stage: null, dueAt: null, lastCompletedAt: null, timezone: null, policyVersion: null, projectionVersion: 1 },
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
  it("本地题库当场变；公司和用户属性都在 attrs 里", async () => {
    await putLibrary(db, [card(1)]);
    await applyAttrEdits(db, [{ cardId: "n-1", group: "课程", add: ["书"], remove: [] }, { cardId: "n-1", group: "公司", add: ["Meta"], remove: [] }], NOW);
    const e = await byId("n-1");
    expect(e.attrs).toEqual({ 课程: ["书"], 公司: ["Meta"] });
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
    expect((await byId("n-7")).attrs).toEqual({});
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
    await setKv(db, "scope", { ...ANY_SCOPE, tags: ["课程/书"], attrs: { 课程: ["书"] } });
    await setKv(db, "journey", { scopeRows: ["课程", "公司"] });
    await applyAttrEdits(db, [{ cardId: "n-1", group: "课程", add: ["课"], remove: [] }], NOW);
    await applyAttrRename(db, "课程", "出处", NOW);
    expect((await byId("n-1")).attrs).toEqual({ 出处: ["书", "课"] });
    expect((await getKv<{ tags: string[] }>(db, "scope"))!.tags).toEqual(["出处/书"]);
    expect((await getKv<{ attrs: Record<string, string[]> }>(db, "scope"))!.attrs).toEqual({ 出处: ["书"] });
    expect((await getKv<{ scopeRows: string[] }>(db, "journey"))!.scopeRows).toEqual(["出处", "公司"]);
    await commitAttrDraft(db, "w", NOW);
    const ops = (await outbox())[0]!.ops;
    expect(ops.map((o) => o.kind)).toEqual(["attrRename", "attrEdit", "journeyKeys"]);
    expect(ops[1]).toMatchObject({ edits: [{ group: "出处", add: ["课"] }] });
  });

  it("公司改名只写显示名", async () => {
    await putLibrary(db, [card(1, { 公司: ["Meta"] })]);
    await applyAttrRename(db, "公司", "雇主", NOW);
    expect((await byId("n-1")).attrs["公司"]).toEqual(["Meta"]);
    expect((await getKv<{ attrNames: Record<string, string> }>(db, "journey"))!.attrNames).toEqual({ 公司: "雇主" });
  });

  it("隐藏属性 → 它的已选筛选清掉（不留看不见的条件），别的留着", async () => {
    await setKv(db, "scope", { ...ANY_SCOPE, tags: ["课程/书", "易错"], attrs: { 难度: ["Hard"], 公司: ["Meta"] } });
    expect(await applyLayout(db, { scopeHidden: ["课程", "难度"] }, NOW)).toBe(true);
    const s = (await getKv<{ tags: string[]; attrs: Record<string, string[]> }>(db, "scope"))!;
    expect(s.tags).toEqual(["易错"]);
    expect(s.attrs).toEqual({ 公司: ["Meta"] });
  });

  it("旧的 @difficulty 隐藏也认（换成 难度 写回）", async () => {
    await setKv(db, "scope", { ...ANY_SCOPE, attrs: { 难度: ["Hard"] } });
    expect(await applyLayout(db, { scopeHidden: ["@difficulty"] }, NOW)).toBe(true);
    expect((await getKv<{ attrs: Record<string, string[]> }>(db, "scope"))!.attrs).toEqual({});
    expect((await getKv<{ scopeHidden: string[] }>(db, "journey"))!.scopeHidden).toEqual(["难度"]);
  });

  it("removeValue 清掉筛选里选着的这个属性值", async () => {
    const { applyAttrChange } = await import("../../src/background/attrDraft.js");
    await putLibrary(db, [card(1, { 课程: ["书", "课"] })]);
    await setKv(db, "scope", { ...ANY_SCOPE, attrs: { 课程: ["书", "课"] } });
    expect(await applyAttrChange(db, { op: "removeValue", group: "课程", value: "书" }, NOW)).toEqual({ ok: true, scopeChanged: true });
    expect((await getKv<{ attrs: Record<string, string[]> }>(db, "scope"))!.attrs).toEqual({ 课程: ["课"] });
  });

  it("难度可编辑：值只能是 Easy / Medium / Hard；单值（加一个就换掉旧的）；属性本身不能改名", async () => {
    const { applyAttrChange } = await import("../../src/background/attrDraft.js");
    await putLibrary(db, [card(1, { 难度: ["Easy"] })]);
    expect(await applyAttrChange(db, { op: "edit", cardId: "n-1", group: "难度", add: ["Hard"], remove: [] }, NOW)).toEqual({ ok: true, scopeChanged: false });
    expect((await byId("n-1")).attrs).toEqual({ 难度: ["Hard"] });
    expect((await attrDraft(db)).edits).toEqual([{ cardId: "n-1", group: "难度", add: ["Hard"], remove: ["Easy"] }]);
    expect(await applyAttrChange(db, { op: "edit", cardId: "n-1", group: "难度", add: ["Super hard"], remove: [] }, NOW)).toMatchObject({ ok: false });
    expect(await applyAttrChange(db, { op: "edit", cardId: "n-1", group: "难度", add: ["Easy", "Medium"], remove: [] }, NOW)).toMatchObject({ ok: false });
    expect((await byId("n-1")).attrs).toEqual({ 难度: ["Hard"] });
    expect(await applyAttrChange(db, { op: "rename", from: "难度", to: "级别" }, NOW)).toMatchObject({ ok: false });
    expect((await byId("n-1")).attrs).toEqual({ 难度: ["Hard"] });
  });

  it("笔记自己的 groups.难度 又能改、能移除了（Task 3 的回归）", async () => {
    const { applyAttrChange } = await import("../../src/background/attrDraft.js");
    await putLibrary(db, [card(1, { 难度: ["Hard"] }), card(2, { 难度: ["Hard"] })]);
    expect(await applyAttrChange(db, { op: "edit", cardId: "n-1", group: "难度", add: ["Medium"], remove: ["Hard"] }, NOW)).toMatchObject({ ok: true });
    expect((await byId("n-1")).attrs).toEqual({ 难度: ["Medium"] });
    expect(await applyAttrChange(db, { op: "edit", cardId: "n-1", group: "难度", add: [], remove: ["Medium"] }, NOW)).toMatchObject({ ok: true });
    expect((await byId("n-1")).attrs).toEqual({});
  });

  it("难度只能换不能清：removeValue 一律拒（不然一下改几百张卡）；LeetCode 卡单张也不能只减不加；笔记能清", async () => {
    const { applyAttrChange } = await import("../../src/background/attrDraft.js");
    const lc = (i: number, d: string): LibraryEntry => ({
      ...card(i, { 难度: [d] }), cardId: `lc-${i}`, kind: "leetcode", path: `cards/lc-${i}/meta.json`,
      lc: { problemId: i, slug: `p-${i}` },
    } as LibraryEntry);
    await putLibrary(db, [lc(1, "Medium"), lc(2, "Medium"), card(3, { 难度: ["Medium"] })]);
    const noClear = { ok: false, reason: "难度只能换成另一个值，不能清空" };
    expect(await applyAttrChange(db, { op: "removeValue", group: "难度", value: "Medium" }, NOW)).toEqual(noClear);
    expect(await applyAttrChange(db, { op: "edit", cardId: "lc-1", group: "难度", add: [], remove: ["Medium"] }, NOW)).toEqual(noClear);
    expect((await byId("lc-1")).attrs).toEqual({ 难度: ["Medium"] });
    expect((await byId("n-3")).attrs).toEqual({ 难度: ["Medium"] });
    expect(await getKv(db, "attrDraft")).toBeNull();
    expect(await applyAttrChange(db, { op: "edit", cardId: "lc-1", group: "难度", add: ["Hard"], remove: ["Medium"] }, NOW)).toMatchObject({ ok: true });
    expect((await byId("lc-1")).attrs).toEqual({ 难度: ["Hard"] });
    expect(await applyAttrChange(db, { op: "edit", cardId: "n-3", group: "难度", add: [], remove: ["Medium"] }, NOW)).toMatchObject({ ok: true });
    expect((await byId("n-3")).attrs).toEqual({});
  });
});

describe("拖动排序落到 journey", async () => {
  const { applyAttrChange } = await import("../../src/background/attrDraft.js");
  it("属性卡 → scopeRows（隐藏的留在原位）；旧卡 → cardRows.review", async () => {
    await setKv(db, "journey", { scopeRows: ["@platform", "公司", "题型", "@difficulty", "@lists"], scopeHidden: ["题型"] });
    await applyAttrChange(db, { op: "layout", cardRows: { attrs: ["@lists", "@platform", "公司", "难度"] } }, NOW);
    const j = (await getKv<{ scopeRows: string[] }>(db, "journey"))!;
    // 本地旧的 "@difficulty" 写回时成了 "难度"
    expect(j.scopeRows).toEqual(["@lists", "@platform", "题型", "公司", "难度"]);
    await applyAttrChange(db, { op: "layout", cardRows: { review: ["cap", "time", "method", "ladder"] } }, NOW);
    expect((await getKv<{ cardRows: Record<string, string[]> }>(db, "journey"))!.cardRows).toEqual({ review: ["cap", "time", "method", "ladder"] });
    expect((await attrDraft(db)).journey).toMatchObject({ scopeRows: j.scopeRows, cardRows: { review: ["cap", "time", "method", "ladder"] } });
  });
});

describe("没变就不记", async () => {
  const { applyAttrChange } = await import("../../src/background/attrDraft.js");
  it("拖回原位 / 隐藏列表没变：草稿不动", async () => {
    await setKv(db, "journey", { scopeHidden: ["题型"] });
    await applyAttrChange(db, { op: "layout", cardRows: { attrs: ["@platform", "公司", "题型", "难度", "@lists"] } }, NOW);
    await applyAttrChange(db, { op: "layout", scopeHidden: ["题型"] }, NOW);
    expect(await getKv(db, "attrDraft")).toBeNull();
  });
  it("本地 journey 还是旧的 @difficulty、拖回同一顺序：不算变了", async () => {
    await setKv(db, "journey", { scopeRows: ["@platform", "公司", "题型", "@difficulty", "@lists"], scopeHidden: ["@difficulty"] });
    await applyAttrChange(db, { op: "layout", cardRows: { attrs: ["@platform", "公司", "题型", "@lists"] } }, NOW);
    await applyAttrChange(db, { op: "layout", scopeHidden: ["难度"] }, NOW);
    expect(await getKv(db, "attrDraft")).toBeNull();
  });
});

describe("笔记页属性面板的一阵改动（spec 2026-12-03-kerno-generic-ui §3.3）", () => {
  it("勾、取消、新建值、换难度、新建属性再给它值：都进同一份草稿，停手后只入队一个 outbox 条目", async () => {
    const { applyAttrChange } = await import("../../src/background/attrDraft.js");
    await putLibrary(db, [card(1, { 公司: ["Google"] }), card(2, { 公司: ["Meta"] })]);
    // 面板发的就是这几条（attrEditor.ts 的 attrChip：× / 勾选 / 新建「…」/ 难度单选 / 新建属性…）
    const burst = [
      { op: "edit", cardId: "n-1", group: "公司", add: ["Meta"], remove: [] },
      { op: "edit", cardId: "n-1", group: "公司", add: [], remove: ["Google"] },
      { op: "edit", cardId: "n-1", group: "公司", add: ["Stripe"], remove: [] },
      { op: "edit", cardId: "n-1", group: "难度", add: ["Easy"], remove: [] },
      { op: "edit", cardId: "n-1", group: "难度", add: ["Hard"], remove: [] },
      { op: "new", name: "课程" },
      { op: "edit", cardId: "n-1", group: "课程", add: ["6.006"], remove: [] },
    ] as const;
    for (const [i, c] of burst.entries()) {
      expect(await serial(() => applyAttrChange(db, c as never, NOW + i))).toMatchObject({ ok: true });
      // 改动之间都不到 3 秒：心跳不会中途交
      expect(await attrDraftDue(db, NOW + i + 1)).toBe(false);
    }
    expect(await outbox()).toHaveLength(0);
    expect((await byId("n-1")).attrs).toEqual({ 公司: ["Meta", "Stripe"], 难度: ["Hard"], 课程: ["6.006"] });
    expect(await attrDraftDue(db, NOW + burst.length - 1 + 3)).toBe(true);
    expect(await commitAttrDraft(db, "w", NOW + 10)).toBe(true);
    const all = await outbox();
    expect(all).toHaveLength(1);
    expect(all[0]!.ops.map((o) => o.kind)).toEqual(["attrEdit", "journeyKeys"]);
    expect((all[0]!.ops[0] as unknown as { edits: unknown[] }).edits).toEqual([
      { cardId: "n-1", group: "公司", add: ["Meta", "Stripe"], remove: ["Google"] },
      { cardId: "n-1", group: "难度", add: ["Hard"], remove: [] },
      { cardId: "n-1", group: "课程", add: ["6.006"], remove: [] },
    ]);
    // 第二张卡没动
    expect((await byId("n-2")).attrs).toEqual({ 公司: ["Meta"] });
  });
});

describe("来源改名 → journey.json.platformNames（spec 2026-12-03-kerno-generic-ui §5）", async () => {
  const { applyAttrChange } = await import("../../src/background/attrDraft.js");
  it("改名走 scopeRows 那条路：本机 journey 当场变，停手后一个 journeyKeys commit", async () => {
    await setKv(db, "journey", { scopeRows: ["@platform", "公司"] });
    expect(await applyAttrChange(db, { op: "platformName", platform: "note", name: " 读书 " }, NOW)).toEqual({ ok: true, scopeChanged: false });
    expect((await getKv<{ platformNames: unknown; scopeRows: unknown }>(db, "journey"))).toEqual({ scopeRows: ["@platform", "公司"], platformNames: { note: "读书" } });
    expect(await outbox()).toHaveLength(0);
    expect(await commitAttrDraft(db, "w", NOW + 3)).toBe(true);
    const all = await outbox();
    expect(all).toHaveLength(1);
    expect(all[0]!.ops).toEqual([{ kind: "journeyKeys", set: { platformNames: { note: "读书" } } }]);
  });

  it("清空 = 恢复默认（不留这个键）；写回默认名也是", async () => {
    await setKv(db, "journey", { platformNames: { note: "读书", web: "文章" } });
    await applyAttrChange(db, { op: "platformName", platform: "note", name: "  " }, NOW);
    expect((await getKv<{ platformNames: unknown }>(db, "journey"))!.platformNames).toEqual({ web: "文章" });
    await applyAttrChange(db, { op: "platformName", platform: "web", name: "网页" }, NOW);
    expect((await getKv<{ platformNames: unknown }>(db, "journey"))!.platformNames).toEqual({});
  });

  it("没改的设置操作零 commit：原名回车、空名对默认、默认名对默认", async () => {
    await setKv(db, "journey", { platformNames: { note: "读书" } });
    for (const c of [
      { platform: "note", name: "读书" },
      { platform: "note", name: " 读书 " },
      { platform: "web", name: "" },
      { platform: "leetcode", name: "LeetCode" },
    ]) {
      expect(await applyAttrChange(db, { op: "platformName", ...c }, NOW)).toEqual({ ok: true, scopeChanged: false });
    }
    expect(await getKv(db, "attrDraft")).toBeNull();
    expect(await commitAttrDraft(db, "w", NOW + 10)).toBe(false);
    expect(await outbox()).toHaveLength(0);
  });

  it("和别的来源现在的名字撞了（不分大小写；含改过的名字）：拒绝，不写", async () => {
    await setKv(db, "journey", { platformNames: { note: "读书" } });
    for (const c of [
      { platform: "note", name: "leetcode" },
      { platform: "web", name: "读书" },
      { platform: "web", name: "LEETCODE" },
    ]) {
      expect(await applyAttrChange(db, { op: "platformName", ...c }, NOW)).toEqual({ ok: false, reason: t("bg.platformNameTaken") });
    }
    // note 原来的默认名「笔记」现在没人用了：web 可以叫它
    expect(await applyAttrChange(db, { op: "platformName", platform: "web", name: "笔记" }, NOW)).toEqual({ ok: true, scopeChanged: false });
    expect((await getKv<{ platformNames: unknown }>(db, "journey"))!.platformNames).toEqual({ note: "读书", web: "笔记" });
  });
});
