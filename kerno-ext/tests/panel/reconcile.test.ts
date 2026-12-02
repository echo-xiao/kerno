// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { reconcile, type Block } from "../../src/panel/reconcile.js";

/** 造一个带标记的块。`build` 每次调用都给一个**新**节点，这样才量得出复用。 */
function block(key: string, over: Partial<Block> = {}): Block {
  return {
    key,
    build: () => {
      const n = document.createElement("div");
      n.textContent = key;
      return n;
    },
    ...over,
  };
}

describe("reconcile", () => {
  it("第一次：按顺序建出来，每个节点带上自己的 key", () => {
    const parent = document.createElement("div");
    reconcile(parent, [block("a"), block("b")]);
    expect([...parent.children].map((n) => (n as HTMLElement).dataset.key)).toEqual(["a", "b"]);
  });

  it("声明了 update 的块：节点**原地不动**，只跑 update", () => {
    const parent = document.createElement("div");
    const update = vi.fn();
    reconcile(parent, [block("a", { update })]);
    const first = parent.children[0];
    reconcile(parent, [block("a", { update })]);
    expect(parent.children[0]).toBe(first);
    expect(update).toHaveBeenCalledTimes(1); // 第一次是 build，第二次才是 update
  });

  it("**没声明 update 的块照旧整个重建** —— 复用不是普遍开启的", () => {
    const parent = document.createElement("div");
    reconcile(parent, [block("a")]);
    const first = parent.children[0];
    reconcile(parent, [block("a")]);
    expect(parent.children[0]).not.toBe(first);
    expect(parent.children).toHaveLength(1); // 老的那个被清掉了，不是留着
  });

  it("key 变了 → 老老实实重建（换一道题不许把上一道的编辑框留在屏幕上）", () => {
    const parent = document.createElement("div");
    const update = vi.fn();
    reconcile(parent, [block("editor:33", { update })]);
    const first = parent.children[0];
    reconcile(parent, [block("editor:34", { update })]);
    expect(parent.children[0]).not.toBe(first);
    expect((parent.children[0] as HTMLElement).dataset.key).toBe("editor:34");
    expect(update).not.toHaveBeenCalled();
  });

  it("块少了：多出来的节点被清掉", () => {
    const parent = document.createElement("div");
    reconcile(parent, [block("a"), block("b"), block("c")]);
    reconcile(parent, [block("a")]);
    expect([...parent.children].map((n) => n.textContent)).toEqual(["a"]);
  });

  it("顺序变了：复用的节点被移到对位上，不是重建", () => {
    const parent = document.createElement("div");
    const u = vi.fn();
    reconcile(parent, [block("a", { update: u }), block("b", { update: u })]);
    const a = parent.children[0];
    const b = parent.children[1];
    reconcile(parent, [block("b", { update: u }), block("a", { update: u })]);
    expect(parent.children[0]).toBe(b);
    expect(parent.children[1]).toBe(a);
  });

  it("重建的块和复用的块混在一起，位置也要对 —— 陈旧节点是最后才清的", () => {
    const parent = document.createElement("div");
    const u = vi.fn();
    reconcile(parent, [block("a"), block("b", { update: u })]);
    const b = parent.children[1];
    reconcile(parent, [block("a"), block("b", { update: u })]);
    expect([...parent.children].map((n) => (n as HTMLElement).dataset.key)).toEqual(["a", "b"]);
    expect(parent.children[1]).toBe(b);
    expect(parent.children).toHaveLength(2);
  });

  it("不认识的节点（没有 data-key）不参与复用，也会被清掉", () => {
    const parent = document.createElement("div");
    parent.append(document.createElement("span")); // 别人塞进来的
    reconcile(parent, [block("a")]);
    expect([...parent.children].map((n) => n.tagName)).toEqual(["DIV"]);
  });
});
