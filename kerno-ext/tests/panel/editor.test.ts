import { describe, expect, it } from "vitest";
import { countChars, extForMime, pasteLink, prefixLines, wrap } from "../../src/panel/editor.js";

describe("工具按钮：包住选中的那段", () => {
  it("有选中：包起来，选区跟着包住的内容走", () => {
    expect(wrap("前粗后", 1, 2, "**")).toEqual({ text: "前**粗**后", start: 3, end: 4 });
  });

  it("没选中：插入一对标记，光标放中间 —— 接着打字就在里面", () => {
    expect(wrap("前后", 2, 2, "==")).toEqual({ text: "前后====".slice(0, 2) + "====", start: 4, end: 4 });
  });

  it("已经包着的再点一次 → 去掉（和 flomo 的 ⌘B 一样是开关）", () => {
    expect(wrap("前**粗**后", 3, 4, "**")).toEqual({ text: "前粗后", start: 1, end: 2 });
  });

  it("空文本上点也不炸", () => {
    expect(() => wrap("", 0, 0, "**")).not.toThrow();
  });
});

describe("列表：行首加前缀", () => {
  it("单行", () => {
    expect(prefixLines("一", 0, 1, "- ").text).toBe("- 一");
  });

  it("多行时每行都加", () => {
    expect(prefixLines("一\n二", 0, 3, "- ").text).toBe("- 一\n- 二");
  });

  it("已经有前缀的那一行不重复加", () => {
    expect(prefixLines("- 一", 0, 3, "- ").text).toBe("- 一");
  });

  it("光标在行中间也作用于整行", () => {
    expect(prefixLines("一二三", 1, 1, "1. ").text).toBe("1. 一二三");
  });
});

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

describe("粘 URL", () => {
  it("选中了文字 → 包成 markdown 链接", () => {
    const got = pasteLink("见这里吧", 1, 3, "https://x.dev");
    expect(got.text).toBe("见[这里](https://x.dev)吧");
  });

  it("没选中 → 原样插进去，不编一个标题出来", () => {
    expect(pasteLink("见", 1, 1, "https://x.dev").text).toBe("见https://x.dev");
  });

  it("插完之后光标在链接后面", () => {
    const got = pasteLink("", 0, 0, "https://x.dev");
    expect(got.start).toBe(got.text.length);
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
