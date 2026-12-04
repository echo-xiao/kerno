import { describe, expect, it } from "vitest";
import { viewFor, type AttrsView, type PanelState } from "../../src/panel/view.js";
import { emptyDaily, emptyScope } from "./fixtures.js";

const state = (attrs?: Partial<AttrsView>, techniques: string[] = [], selected: string[] = []): PanelState => {
  const sc = emptyScope();
  return {
    tab: "settings", notice: null, currentCard: null,
    connection: { kind: "connected", owner: "o", repo: "r" },
    sync: { kind: "synced", at: 1 }, capture: { kind: "ok" },
    policy: { method: "interval", intervals: [1, 3, 7], dailyCap: 20, timezone: "UTC", policyVersion: "p", roundSize: 0 },
    round: null, appearance: "system", practiceMode: "review", newGoal: 0,
    scope: {
      ...sc,
      tags: selected,
      options: { ...sc.options, tags: { values: techniques, counts: {}, reason: null } },
      ...(attrs ? { attrs: { order: [], hidden: [], names: {}, values: {}, titles: {}, ...attrs } } : {}),
    },
    queue: { kind: "empty" } as unknown as PanelState["queue"],
    todayAc: [], daily: emptyDaily(), recap: null, recapEditor: null,
  };
};
const rows = (s: PanelState) => viewFor(s).settings!.attrs!.rows;
const tagRow = (s: PanelState) => viewFor(s).settings!.tags!.rows[0]!;

describe("属性卡按 scopeRows（spec 2026-12-03）", () => {
  it("顺序照 order；隐藏的不出；末尾一条 ✎ / ↻（替换原来的「重置」「属性 编辑 ›」两行）", () => {
    const r = rows(state({ order: ["@lists", "题型", "课程", "公司"], hidden: ["公司"] }, ["课程/书"]));
    expect(r.map((x) => x.title)).toEqual(["清单", "题型", "课程", "属性"]);
    expect(r.at(-1)).toMatchObject({ kind: "tools", edit: "openPicker:attrEditor", clearDisabled: true });
    expect(r.some((x) => x.kind === "link")).toBe(false);
  });

  it("↻ 只看属性卡那几维：选了属性值 / 难度 / 清单 / 非缺省来源才能点；只选了正文标签照旧灰着", () => {
    const tools = (s: PanelState) => rows(s).at(-1)!;
    expect(tools(state({ order: ["课程"] }, ["课程/书", "易错"], ["易错"]))).toMatchObject({ clearDisabled: true });
    expect(tools(state({ order: ["课程"] }, ["课程/书", "易错"], ["课程/书"]))).toMatchObject({ clearDisabled: false });
    const s = state({ order: [] });
    expect(tools({ ...s, scope: { ...s.scope, byAttr: { 难度: ["Hard"] } } })).toMatchObject({ clearDisabled: false });
    expect(tools({ ...s, scope: { ...s.scope, lists: [{ listId: "a", title: "A" }] } })).toMatchObject({ clearDisabled: false });
    const plat = (selected: string[]) => ({ ...s, scope: { ...s.scope, platforms: { selected, options: { values: ["leetcode", "note"], counts: {}, reason: null } } } });
    expect(tools(plat(["leetcode"]))).toMatchObject({ clearDisabled: true });
    expect(tools(plat(["leetcode", "note"]))).toMatchObject({ clearDisabled: false });
  });

  it("用户属性一行：已选值去掉前缀，选择页是 attr:<名>；没值灰着", () => {
    const r = rows(state({ order: ["课程", "出处"] }, ["课程/书", "课程/面经"], ["课程/书"]));
    expect(r[0]).toMatchObject({ title: "课程", tags: ["书"], action: "openPicker:attr:课程", disabled: false });
    expect(r[1]).toMatchObject({ title: "出处", disabled: true });
  });

  it("用户属性的值不进标签卡；正文标签照旧在", () => {
    const t = tagRow(state({ order: ["课程"] }, ["课程/书", "易错"], ["课程/书", "易错"]));
    expect(t.kind === "tags" && t.tags).toEqual(["#易错"]);
  });

  it("公司改了显示名 → 行名跟着变", () => {
    expect(rows(state({ order: ["公司"], names: { 公司: "雇主" } }, ["公司/Meta"]))[0]!.title).toBe("雇主");
  });

  it("旧状态（没有 attrs）：照缺省顺序，没有 ✎", () => {
    const r = rows(state(undefined));
    expect(r.map((x) => x.title)).toEqual(["公司", "题型", "清单", "属性"]);
    expect(r.at(-1)).toMatchObject({ kind: "tools", edit: null });
  });
});

describe("··· › 属性 的选项跟属性卡走", () => {
  it("顺序同属性卡、隐藏的不出、用户属性也在、公司用显示名", async () => {
    const { slotOptions } = await import("../../src/panel/view.js");
    expect(slotOptions({ order: ["@platform", "公司", "课程", "难度"], hidden: ["难度"], names: { 公司: "雇主" }, values: {}, titles: {} }))
      .toEqual([{ value: "来源", label: "来源" }, { value: "公司", label: "雇主" }, { value: "课程", label: "课程" }]);
    expect(slotOptions().map((o) => o.value)).toEqual(["来源", "公司", "题型", "难度", "清单"]);
  });
});

describe("已选值的 × 和「不限」（稿子）", () => {
  it("每个值带自己的 ×：只去掉这一个；空行写「不限」", () => {
    const r = rows(state({ order: ["公司", "@lists"] }, ["公司/Meta", "公司/Google"], ["公司/Meta", "公司/Google", "易错"]));
    const company = r[0]!;
    expect(company.kind === "tags" && company.removes?.[0]).toEqual({ v: 1, type: "setScope", target: { kind: "tags" }, values: ["公司/Google", "易错"] });
    const lists = r[1]!;
    expect(lists.kind === "tags" && lists.tags).toEqual([]);
    expect(lists.kind === "tags" && lists.empty).toBe("不限");
  });
});
