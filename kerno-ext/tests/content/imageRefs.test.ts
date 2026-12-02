import { describe, expect, it } from "vitest";
import { imageRefs, imageRepoPath, mimeOf } from "../../src/content/imageRefs.js";

describe("题解里引用了哪些仓库内的图", () => {
  it("相对路径的图都收进来，去重，保持出现顺序", () => {
    const md = "# t\n\n一段 ![](assets/a.png) 和 ![图](assets/b.jpg)\n\n- ![](assets/a.png)\n";
    expect(imageRefs(md)).toEqual(["assets/a.png", "assets/b.jpg"]);
  });

  it("http(s) / data: 的图不收 —— 它们不在仓库里，也不用我们去读", () => {
    expect(imageRefs("![](https://x.com/a.png) ![](data:image/png;base64,AA==)")).toEqual([]);
  });

  it("没有图 → 空", () => {
    expect(imageRefs("只有字")).toEqual([]);
  });
});

describe("相对路径 → 仓库路径", () => {
  it("相对于题目目录（GitHub 渲染 review.md 时就是这么解析的）", () => {
    expect(imageRepoPath("problems/0101-symmetric-tree", "assets/a.png")).toBe(
      "problems/0101-symmetric-tree/assets/a.png",
    );
  });
  it("./ 开头的一样", () => {
    expect(imageRepoPath("problems/0101-x", "./assets/a.png")).toBe("problems/0101-x/assets/a.png");
  });
  it("往上走出题目目录的（../）不认 —— 不去读题目目录以外的东西", () => {
    expect(imageRepoPath("problems/0101-x", "../0100-y/assets/a.png")).toBeNull();
  });
});

describe("mime", () => {
  it("按扩展名", () => {
    expect(mimeOf("a.png")).toBe("image/png");
    expect(mimeOf("a.JPG")).toBe("image/jpeg");
    expect(mimeOf("a.jpeg")).toBe("image/jpeg");
    expect(mimeOf("a.gif")).toBe("image/gif");
    expect(mimeOf("a.webp")).toBe("image/webp");
    expect(mimeOf("a.svg")).toBeNull(); // svg 能带脚本，不认
  });
});
