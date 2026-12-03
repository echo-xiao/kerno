import { describe, expect, it } from "vitest";
import { browserLabel, feedbackUrl, FEEDBACK_REPO } from "../../src/panel/feedback.js";

describe("feedbackUrl", () => {
  const parse = (u: string) => new URL(u);
  it("发到专门的反馈仓库，标题 + 正文 + 版本行", () => {
    const u = parse(feedbackUrl({ title: "搜索慢", body: "输 1004 要等很久", version: "0.1.0", browser: "Chrome 143" }));
    expect(u.origin + u.pathname).toBe(`https://github.com/${FEEDBACK_REPO}/issues/new`);
    expect(u.searchParams.get("title")).toBe("搜索慢");
    expect(u.searchParams.get("body")).toBe("输 1004 要等很久\n\n---\nKerno 0.1.0 · Chrome 143");
  });
  it("没写标题：取正文第一行", () => {
    const u = parse(feedbackUrl({ title: " ", body: "第一行\n第二行", version: "1", browser: "b" }));
    expect(u.searchParams.get("title")).toBe("第一行");
  });
  it("正文太长截断并说明", () => {
    const u = parse(feedbackUrl({ title: "t", body: "x".repeat(9000), version: "1", browser: "b" }));
    expect(u.searchParams.get("body")!.length).toBeLessThan(4200);
    expect(u.searchParams.get("body")).toContain("截掉了");
  });
});

describe("browserLabel", () => {
  it("认得 Chrome / Edge", () => {
    expect(browserLabel("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/143.0.1.2 Safari/537.36")).toBe("Chrome 143");
    expect(browserLabel("… Chrome/143.0 Safari/537.36 Edg/143.0")).toBe("Edge 143");
  });
});

describe("模板", () => {
  it("原样不算写了；改了正文或写了标题算", async () => {
    const { FEEDBACK_TEMPLATE, feedbackWritten } = await import("../../src/panel/feedback.js");
    expect(feedbackWritten("", FEEDBACK_TEMPLATE)).toBe(false);
    expect(feedbackWritten("", "")).toBe(false);
    expect(feedbackWritten("", FEEDBACK_TEMPLATE + "搜索很慢")).toBe(true);
    expect(feedbackWritten("搜索慢", FEEDBACK_TEMPLATE)).toBe(true);
    const { en } = await import("../../src/i18n/en.js");
    expect(feedbackWritten("", en["fb.template"])).toBe(false);
  });
});
