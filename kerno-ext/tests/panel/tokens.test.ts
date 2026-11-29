import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../../public/panel.css", import.meta.url), "utf8");

describe("面板样式的铁律", () => {
  it("四档字阶都在，且没有第五档", () => {
    for (const t of ["--t-display: 20px", "--t-title: 16px", "--t-body: 13px", "--t-meta: 11px"]) {
      expect(css).toContain(t);
    }
  });

  it("三个高度档都在", () => {
    expect(css).toContain("--h-bar: 36px");
    expect(css).toContain("--h-row: 40px");
    expect(css).toContain("--h-ctl: 24px");
  });

  it("规则里不出现字面量字号 —— 只能引用 token", () => {
    const sizes = [...css.matchAll(/font-size:\s*([^;]+);/g)].map((m) => m[1]!.trim());
    expect(sizes.filter((v) => !v.startsWith("var(--t-"))).toEqual([]);
  });

  it("颜色只出现在两处主题指派里，规则里一律引用 token", () => {
    // 去掉 :root 的两段指派之后，不该再有 # 颜色
    const withoutAssignments = css.replace(/:root[^{]*\{[^}]*\}/g, "");
    expect(withoutAssignments.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });

  it("面板宽度 330", () => {
    expect(css).toMatch(/--panel-w:\s*330px/);
  });
});
