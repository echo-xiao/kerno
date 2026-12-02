// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SRC = readFileSync("public/content/lc-watch.js", "utf8");
const tickDom = () => new Promise((r) => setTimeout(r, 0));

let sent: unknown[];
// 每个用例加载一份新脚本；上一份的 observer 不断开的话会往新的 mock 里接着报
const observers: MutationObserver[] = [];
const RealMO = globalThis.MutationObserver;
globalThis.MutationObserver = class extends RealMO {
  constructor(cb: MutationCallback) {
    super(cb);
    observers.push(this);
  }
};
beforeEach(() => {
  for (const o of observers.splice(0)) o.disconnect();
  sent = [];
  document.body.innerHTML = "";
  history.replaceState(null, "", "/problems/two-sum/");
  (globalThis as { chrome?: unknown }).chrome = {
    runtime: { sendMessage: vi.fn((m: unknown) => sent.push(m)) },
  };
  // 每个用例一个新的脚本实例
  new Function(SRC)();
});

describe("内容脚本只在「刚发生」的那一下报", () => {
  it("**停在提交记录页上，页面怎么变都只报一次**（原先每 2 秒一次 = 每 2 秒一轮采集）", async () => {
    history.replaceState(null, "", "/problems/two-sum/submissions/123/");
    for (let i = 0; i < 20; i++) {
      document.body.append(document.createElement("div"));
      await tickDom();
    }
    expect(sent).toHaveLength(1);
  });

  it("提交结果出现 → 报一次；它一直在页面上 → 不再报", async () => {
    const r = document.createElement("div");
    r.setAttribute("data-e2e-locator", "submission-result");
    document.body.append(r);
    await tickDom();
    for (let i = 0; i < 10; i++) {
      document.body.append(document.createElement("span"));
      await tickDom();
    }
    expect(sent).toHaveLength(1);
  });

  it("结果消失又出现（又交了一次）→ 再报一次", async () => {
    const mk = () => {
      const r = document.createElement("div");
      r.setAttribute("data-e2e-locator", "submission-result");
      return r;
    };
    const a = mk();
    document.body.append(a);
    await tickDom();
    a.remove();
    await tickDom();
    document.body.append(mk());
    await tickDom();
    expect(sent).toHaveLength(2);
  });

  it("普通题目页上的 DOM 变化 → 一次都不报", async () => {
    for (let i = 0; i < 10; i++) {
      document.body.append(document.createElement("div"));
      await tickDom();
    }
    expect(sent).toHaveLength(0);
  });
});
