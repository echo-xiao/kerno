import { describe, expect, it } from "vitest";
import { parseCardTags } from "../../src/content/cardTags.js";

describe("parseCardTags", () => {
  it("正文标签，分层，去重保序", () => {
    expect(parseCardTags("# 22. 括号生成\n\n正文\n\n#组合 #面试/字节 #组合")).toEqual(["组合", "面试/字节"]);
  });
  it("标题行、代码块、行内代码不算", () => {
    const md = "## 小节\n```cpp\n#include <x>\n```\n用 `#define` 和 #回溯";
    expect(parseCardTags(md)).toEqual(["回溯"]);
  });
  it("C#、URL 锚点、纯数字不算；尾部标点去掉", () => {
    expect(parseCardTags("C# 和 https://a.com/x#frag 还有 #1 和 #堆，")).toEqual(["堆"]);
  });
  it("标签紧贴着 **</mark> 也切得开", () => {
    expect(parseCardTags("<mark>**#擂台模型**</mark> 和 #双指针**</mark>")).toEqual(["擂台模型", "双指针"]);
  });
  it("mark 里的加粗不受影响", () => {
    expect(parseCardTags("这个是<mark>**路径填充**</mark>的问题 #回溯")).toEqual(["回溯"]);
  });
});
