import { describe, expect, it } from "vitest";
import { countChars, extForMime } from "../../src/panel/editor.js";

describe("字数", () => {
  it("按非空白字符算 —— 中文没有空格分词，按词数算永远是 1", () => {
    expect(countChars("关键是「不用真的翻转」")).toBe(11);
  });

  it("空白一律不算", () => {
    expect(countChars("a b\nc\t")).toBe(3);
  });

  it("空文本是 0", () => {
    expect(countChars("")).toBe(0);
  });
});

describe("图片扩展名", () => {
  it("认得常见的几种", () => {
    expect(extForMime("image/png")).toBe(".png");
    expect(extForMime("image/jpeg")).toBe(".jpg");
    expect(extForMime("image/gif")).toBe(".gif");
    expect(extForMime("image/webp")).toBe(".webp");
  });

  it("认不出的给 null —— 拒收并说明原因，不猜一个扩展名", () => {
    expect(extForMime("image/vnd.weird")).toBeNull();
    expect(extForMime("text/plain")).toBeNull();
    expect(extForMime("")).toBeNull();
  });

  it("带参数的 MIME 也认（剪贴板有时会带 charset）", () => {
    expect(extForMime("image/png; charset=binary")).toBe(".png");
  });
});
