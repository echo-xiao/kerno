import { describe, expect, it } from "vitest";
import { viewFor, type PanelState } from "../../src/panel/view.js";
import { emptyDaily, emptyScope } from "./fixtures.js";

const base: PanelState = {
  tab: "today", notice: null, currentCard: null,
  connection: { kind: "connected", owner: "o", repo: "r" },
  sync: { kind: "synced", at: 1 }, capture: { kind: "ok" },
  policy: { method: "interval", intervals: [1, 3, 7], dailyCap: 20, timezone: "UTC", policyVersion: "p", roundSize: 0 },
  round: null, appearance: "system", practiceMode: "review", newGoal: 0, scope: emptyScope(),
  queue: {
    kind: "ready", date: "2026-12-02",
    items: [{
      cardId: "lc-0022-generate-parentheses", problemId: 22, slug: "generate-parentheses", title: "括号生成", label: "22. 括号生成", platform: "leetcode",
      difficulty: "Medium", kind: "review", done: false, nextDueAt: null, overdueDays: 0, inPlan: true, eventId: null,
      attrs: { 来源: ["LeetCode"], 公司: ["Google", "Meta"] },
    }],
  } as unknown as PanelState["queue"],
  todayAc: [], daily: emptyDaily(), recap: null, recapEditor: null,
};

describe("属性显示位（今天 ··· › 属性，spec any-content §7）", () => {
  it("缺省显示难度", () => {
    const v = viewFor(base);
    expect(v.rows[0]).toMatchObject({ difficulty: { label: "Med.", cls: "medium" } });
    expect(v.rows[0]!.attr).toBeUndefined();
  });

  it("选了公司：值并排，不画难度；这张卡没有的属性就空着", () => {
    expect(viewFor({ ...base, attrSlot: "公司" }).rows[0]).toMatchObject({ difficulty: null, attr: "Google · Meta" });
    expect(viewFor({ ...base, attrSlot: "题型" }).rows[0]).toMatchObject({ difficulty: null, attr: null });
  });

  it("··· 里五个单选，当前那一个 checked，顺序同属性卡", () => {
    const menu = viewFor({ ...base, attrSlot: "公司" }).todayMenu!;
    const radios = menu.filter((m) => m.action === "pickAttr");
    expect(radios.map((m) => m.value)).toEqual(["来源", "公司", "题型", "难度", "清单"]);
    expect(radios.filter((m) => m.checked).map((m) => m.value)).toEqual(["公司"]);
  });
});

describe("属性卡「难度」行", () => {
  it("有难度数据才出；已选按 Easy / Med. / Hard 显示", () => {
    const sc = { ...base.scope, byAttr: { 难度: ["Medium"] }, attrOptions: { ...base.scope.attrOptions, 难度: { values: ["Easy", "Medium"], counts: { Easy: 1, Medium: 2 }, reason: null } } };
    const rows = viewFor({ ...base, tab: "settings", scope: sc }).settings!.attrs!.rows;
    expect(rows.find((r) => r.title === "难度")).toMatchObject({ tags: ["Med."], action: "openPicker:difficulties", disabled: false });
    expect(viewFor({ ...base, tab: "settings" }).settings!.attrs!.rows.find((r) => r.title === "难度")).toBeUndefined();
  });
});
