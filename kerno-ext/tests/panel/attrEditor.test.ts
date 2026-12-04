// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { attrEditorError, renderAttrEditor, resetAttrEditor } from "../../src/panel/attrEditor.js";
import type { AttrsView, ScopeView } from "../../src/panel/view.js";
import { emptyScope } from "./fixtures.js";

const attrs: AttrsView = {
  order: ["@platform", "公司", "课程", "难度"],
  hidden: ["难度"],
  names: { 公司: "公司" },
  values: {
    "@platform": { LeetCode: ["lc-1", "lc-2"] },
    公司: { Meta: ["lc-1"], Google: ["lc-1", "lc-2"] },
    课程: { 书: ["n-1"] },
    "难度": { Hard: ["lc-1"] },
  },
  titles: { "lc-1": "1. 两数之和", "lc-2": "2. 两数相加", "n-1": "堆模板" },
};
const scope = (): ScopeView => ({ ...emptyScope(), attrs });

let sent: Array<Record<string, unknown>>;
let root: HTMLElement;
let closed: ReturnType<typeof vi.fn<() => void>>;
const paint = (canEdit = true) => {
  root.replaceChildren(renderAttrEditor(scope(), (m) => sent.push(m), closed, () => paint(canEdit), canEdit));
};
const q = <T extends Element = HTMLElement>(sel: string) => root.querySelector<T & HTMLElement>(sel)!;
const qa = (sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];
const rowOf = (name: string) => qa("#attr-list .attr-row").find((r) => r.querySelector(".ttl")?.textContent === name)!;
const button = (scopeEl: Element, text: string) => [...scopeEl.querySelectorAll("button")].find((b) => b.textContent === text)!;

beforeEach(() => {
  sent = [];
  closed = vi.fn<() => void>();
  root = document.createElement("div");
  document.body.replaceChildren(root);
  resetAttrEditor();
  paint();
});

describe("列表", () => {
  it("每个属性一行：勾选 = 显示；值按笔记数从多到少；只读属性的值没有 ×", () => {
    expect(qa("#attr-list .attr-row .ttl").map((x) => x.textContent)).toEqual(["来源", "公司", "课程", "难度"]);
    expect((rowOf("难度").querySelector(".attr-check") as HTMLInputElement).checked).toBe(false);
    expect(rowOf("难度").classList.contains("off")).toBe(true);
    expect([...rowOf("公司").querySelectorAll(".selected-tag > span")].map((x) => x.textContent)).toEqual(["Google", "Meta"]);
    expect(rowOf("来源").querySelector(".selected-tag button")).toBeNull();
    expect(rowOf("公司").querySelector(".selected-tag button")).not.toBeNull();
    // 难度只能换不能清：没有「从所有卡去掉」
    expect(rowOf("难度").querySelector(".selected-tag button")).toBeNull();
  });

  it("勾掉 → layout 带上新的隐藏列表", () => {
    const chk = rowOf("公司").querySelector<HTMLInputElement>(".attr-check")!;
    chk.checked = false;
    chk.dispatchEvent(new Event("change"));
    expect(sent.at(-1)).toEqual({ v: 1, type: "attrChange", change: { op: "layout", scopeHidden: ["难度", "公司"] } });
  });

  it("值的 × → removeValue", () => {
    rowOf("公司").querySelector<HTMLButtonElement>(".selected-tag button")!.click();
    expect(sent.at(-1)).toEqual({ v: 1, type: "attrChange", change: { op: "removeValue", group: "公司", value: "Google" } });
  });

  it("＋ 新属性：起个不重名的名字发 new，并进它的详情（后台状态回来前不被踢回列表）", () => {
    button(root, "＋ 新属性").click();
    expect(sent.at(-1)).toMatchObject({ change: { op: "new", name: "新属性" } });
    paint();
    expect(q("#attr-title").textContent).toBe("新属性");
  });

  it("返回 = 交草稿并关掉；Esc 一样", () => {
    q<HTMLButtonElement>("#attr-back").click();
    expect(sent.at(-1)).toEqual({ v: 1, type: "commitAttrDraft" });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("没连仓库：改动控件全灰", () => {
    paint(false);
    expect(qa("#attr-list .attr-check").every((c) => (c as HTMLInputElement).disabled)).toBe(true);
    expect((button(root, "＋ 新属性") as HTMLButtonElement).disabled).toBe(true);
    expect(q("#attr-note").textContent).toContain("连上仓库");
  });
});

describe("详情", () => {
  const open = (name: string) => rowOf(name).click();

  it("列表行整行可点（稿子没有「选择 ›」）：点 / Enter 进详情，行尾 ›；点勾选框不进", () => {
    expect(qa("#attr-list .attr-row button.link")).toEqual([]);
    expect(rowOf("课程").getAttribute("role")).toBe("button");
    expect(rowOf("课程").querySelector(".sf-chev")!.textContent).toBe("›");
    rowOf("课程").querySelector<HTMLInputElement>(".attr-check")!.click();
    expect(q("#attr-title").textContent).not.toBe("课程");
    rowOf("课程").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(q("#attr-title").textContent).toBe("课程");
  });

  it("用户属性：名称是输入框，改了发 rename；返回先回列表", () => {
    open("课程");
    expect(q("#attr-title").textContent).toBe("课程");
    const inp = q<HTMLInputElement>("input.attr-name");
    inp.value = "出处";
    inp.dispatchEvent(new Event("change"));
    expect(sent.at(-1)).toMatchObject({ change: { op: "rename", from: "课程", to: "出处" } });
    q<HTMLButtonElement>("#attr-back").click();
    expect(closed).not.toHaveBeenCalled();
  });

  it("只读属性：名字不是输入框，值下面的笔记没有 ×、没有添加", () => {
    open("来源");
    expect(root.querySelector("input.attr-name")).toBeNull();
    qa("#attr-list button.attr-row")[0]!.click();
    expect(qa(".attr-notes .note span").map((x) => x.textContent)).toEqual(["1. 两数之和", "2. 两数相加"]);
    expect(root.querySelector(".attr-notes button")).toBeNull();
  });

  it("展开值：笔记 × 发 edit remove；添加笔记只列还没有这个值的，点一下发 edit add", () => {
    open("公司");
    const meta = qa("#attr-list button.attr-row").find((b) => b.querySelector(".ttl")?.textContent === "Meta")!;
    meta.click();
    q<HTMLButtonElement>(".attr-notes .note button").click();
    expect(sent.at(-1)).toMatchObject({ change: { op: "edit", cardId: "lc-1", group: "公司", add: [], remove: ["Meta"] } });
    button(q(".attr-notes"), "＋ 添加笔记").click();
    const picks = qa(".attr-pick").map((x) => x.textContent);
    expect(picks).toEqual(["2. 两数相加", "堆模板"]);
    const search = q<HTMLInputElement>(".attr-search");
    search.value = "堆";
    search.dispatchEvent(new Event("input"));
    expect(qa(".attr-pick").map((x) => x.textContent)).toEqual(["堆模板"]);
    q<HTMLButtonElement>(".attr-pick").click();
    expect(sent.at(-1)).toMatchObject({ change: { op: "edit", cardId: "n-1", group: "公司", add: ["Meta"], remove: [] } });
  });

  it("＋ 新值：带 / 的不收；合法的进添加笔记", () => {
    open("课程");
    const inp = q<HTMLInputElement>(".attr-add input");
    inp.value = "a/b";
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(q("#attr-note").textContent).toContain("/");
    const inp2 = q<HTMLInputElement>(".attr-add input");
    inp2.value = "面经";
    inp2.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(qa("#attr-list button.attr-row .ttl").map((x) => x.textContent)).toContain("面经");
    expect(root.querySelector(".attr-search")).not.toBeNull();
  });

  it("后台拒绝的原因显示在页底", () => {
    open("课程");
    attrEditorError("已经有这个属性了");
    paint();
    expect(q("#attr-note").textContent).toBe("已经有这个属性了");
  });
});
