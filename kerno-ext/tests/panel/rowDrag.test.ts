// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderPanel } from "../../src/panel/dom.js";
import { viewFor, type PanelState } from "../../src/panel/view.js";
import { emptyDaily, emptyScope } from "./fixtures.js";

const state = (connected = true, cardRows: Record<string, string[]> = {}): PanelState => ({
  tab: "settings", notice: null, currentProblem: null,
  connection: connected ? { kind: "connected", owner: "o", repo: "r" } : { kind: "needsAuth", reason: "never" },
  sync: { kind: "synced", at: 1 }, capture: { kind: "ok" },
  policy: { method: "interval", intervals: [1, 3, 7], dailyCap: 20, timezone: "UTC", policyVersion: "p", roundSize: 0 },
  round: null, appearance: "system", practiceMode: "review", newGoal: 0,
  scope: { ...emptyScope(), attrs: { order: ["@platform", "公司", "题型", "@difficulty", "@lists"], hidden: [], names: {}, values: {}, titles: {}, cardRows } },
  queue: { kind: "empty" } as unknown as PanelState["queue"],
  todayAc: [], daily: emptyDaily(), recap: null, recapEditor: null,
  connectedBefore: true,
} as PanelState);

const render = (s: PanelState) => {
  const sent: Array<Record<string, unknown>> = [];
  const root = document.createElement("div");
  document.body.replaceChildren(root);
  renderPanel(root, viewFor(s, 1_800_000_000), (m) => sent.push(m));
  return { root, sent };
};
const rowByTitle = (root: HTMLElement, t: string) =>
  [...root.querySelectorAll<HTMLElement>("[data-row-key]")].find((r) => r.querySelector(".ttl")?.textContent?.includes(t))!;

describe("设置页卡内拖动排序", () => {
  it("旧卡 Alt+↓：发 cardRows.review 的新顺序", () => {
    const { root, sent } = render(state());
    rowByTitle(root, "时间").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true }));
    expect(sent.at(-1)).toEqual({ v: 1, type: "attrChange", change: { op: "layout", cardRows: { review: ["cap", "time", "method", "ladder"] } } });
  });

  it("属性卡 Alt+↑：发 attrs 的新顺序（不含 重置 / 属性 两行）", () => {
    const { root, sent } = render(state());
    rowByTitle(root, "清单").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true }));
    const change = (sent.at(-1) as { change: { cardRows: { attrs: string[] } } }).change;
    expect(change.cardRows.attrs.at(-1)).toBe("题型");
    expect(change.cardRows.attrs).not.toContain("重置");
  });

  it("到头了不发；标签卡不能拖；没连仓库不能拖", () => {
    const { root, sent } = render(state());
    const keyed = [...root.querySelectorAll<HTMLElement>(".card")].find((c) => c.textContent?.includes("每日上限"))!.querySelectorAll<HTMLElement>("[data-row-key]");
    keyed[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true }));
    expect(sent).toHaveLength(0);
    expect([...root.querySelectorAll<HTMLElement>("[data-row-key]")].some((r) => r.textContent?.includes("标签"))).toBe(false);
    expect(render(state(false)).root.querySelector("[data-row-key]")).toBeNull();
  });

  it("cardRows 生效：旧卡按存下的顺序画", () => {
    const { root } = render(state(true, { review: ["method", "cap"] }));
    const keys = [...[...root.querySelectorAll<HTMLElement>(".card")].find((c) => c.textContent?.includes("每日上限"))!.querySelectorAll<HTMLElement>("[data-row-key]")].map((r) => r.dataset.rowKey);
    expect(keys).toEqual(["method", "cap", "time", "ladder"]);
  });
});
