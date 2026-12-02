import { describe, expect, it } from "vitest";
import { svgFor } from "../../src/panel/export/png.js";

const o = { css: ":root{--ink:#111}", theme: "dark" as const, width: 700, height: 1234 };

describe("svgFor：把一段 XHTML 和面板的 CSS 装进一张 SVG", () => {
  it("尺寸取传进来的完整宽高 —— 不是预览容器的可视高度", () => {
    const svg = svgFor("<body xmlns=\"http://www.w3.org/1999/xhtml\"></body>", o);
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="700" height="1234"/);
  });

  it("主题写在 SVG 根上 —— panel.css 的 :root[data-theme] 在 SVG 里匹配的就是它", () => {
    expect(svgFor("", o)).toContain('data-theme="dark"');
    expect(svgFor("", { ...o, theme: "light" })).toContain('data-theme="light"');
  });

  it("CSS 包在 CDATA 里，内容装进 foreignObject", () => {
    const svg = svgFor("<p>hi</p>", o);
    expect(svg).toContain("<style><![CDATA[:root{--ink:#111}]]></style>");
    expect(svg).toContain('<foreignObject x="0" y="0" width="100%" height="100%"><p>hi</p></foreignObject>');
  });

  it("CSS 里有 ]]> 时拒绝 —— CDATA 包不住，静默截断会得到一张没样式的图", () => {
    expect(() => svgFor("", { ...o, css: "a{} ]]> b{}" })).toThrow(/\]\]>/);
  });
});
