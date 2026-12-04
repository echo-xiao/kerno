import { describe, expect, it } from "vitest";
import { platformLabel, platformNamesOf } from "../../src/practice/platformLabel.js";

describe("来源标签一处算（spec 2026-12-03-kerno-generic-ui §2、§5）", () => {
  it("缺省：LeetCode / 笔记 / 网页；别的平台原样", () => {
    expect(platformLabel("leetcode")).toBe("LeetCode");
    expect(platformLabel("note")).toBe("笔记");
    expect(platformLabel("web")).toBe("网页");
    expect(platformLabel("deepml")).toBe("deepml");
  });

  it("网页卡给了地址：显示域名，去掉 www.", () => {
    expect(platformLabel("web", { url: "https://www.zhihu.com/question/39948290" })).toBe("zhihu.com");
    expect(platformLabel("web", { url: "https://docs.python.org/3/" })).toBe("docs.python.org");
  });

  it("地址坏了 / 空：退回平台名", () => {
    expect(platformLabel("web", { url: "not a url" })).toBe("网页");
    expect(platformLabel("web", { url: "" })).toBe("网页");
    expect(platformLabel("web", { url: null })).toBe("网页");
  });

  it("platformNames 改名覆盖 LeetCode / 笔记；网页卡的域名不被「网页」的改名盖掉", () => {
    const names = { leetcode: "力扣", note: "我的", web: "文章" };
    expect(platformLabel("leetcode", { names })).toBe("力扣");
    expect(platformLabel("note", { names })).toBe("我的");
    expect(platformLabel("web", { names })).toBe("文章");
    expect(platformLabel("web", { names, url: "https://www.zhihu.com/q" })).toBe("zhihu.com");
  });

  it("platformNamesOf 只收非空字串；没有 / 坏的 → 空表", () => {
    expect(platformNamesOf(null)).toEqual({});
    expect(platformNamesOf({})).toEqual({});
    expect(platformNamesOf({ platformNames: ["x"] })).toEqual({});
    expect(platformNamesOf({ platformNames: { leetcode: " 力扣 ", note: "", web: 3 } })).toEqual({ leetcode: "力扣" });
    // 别处改的 journey.json 不过 router 那道 40 字的闸：读的时候也截
    expect(platformNamesOf({ platformNames: { note: "长".repeat(60) } })).toEqual({ note: "长".repeat(40) });
  });
});
