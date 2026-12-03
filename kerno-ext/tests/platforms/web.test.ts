import { describe, expect, it } from "vitest";
import { web } from "../../src/platforms/web/index.js";
import { note } from "../../src/platforms/note/index.js";
import type { LocalCard, LocalCtx } from "../../src/platforms/types.js";

const ctx = (library: LocalCard[]): LocalCtx => ({ library, kv: () => undefined });

describe("web 适配器（spec §3）", () => {
  it("match：任意 http(s) 链接，externalId 是归一化网址", () => {
    expect(web.match("https://Example.com/a/?utm_source=x#h")).toEqual({
      platform: "web",
      externalId: "https://example.com/a",
      url: "https://Example.com/a/?utm_source=x#h",
    });
    expect(web.match("http://example.com/b?id=1")?.externalId).toBe("http://example.com/b?id=1");
  });

  it("match：不是 http(s) / 坏网址 → null", () => {
    expect(web.match("ftp://example.com/a")).toBeNull();
    expect(web.match("chrome://extensions")).toBeNull();
    expect(web.match("not a url")).toBeNull();
  });

  it("cardIdFor：本机题库里 source.url 归一化相同的卡 → 它的 cardId；没有 → null", () => {
    const lib: LocalCard[] = [
      { cardId: "n-abc", source: { url: "https://example.com/a/#top", platform: "web" } },
      { cardId: "lc-0001-two-sum", lc: { problemId: 1, slug: "two-sum" } },
    ];
    const ref = web.match("https://EXAMPLE.com/a?utm_medium=y")!;
    expect(web.cardIdFor(ref, ctx(lib))).toBe("n-abc");
    expect(web.cardIdFor(web.match("https://example.com/other")!, ctx(lib))).toBeNull();
  });

  it("detectTab 和 match 一样认", () => {
    expect(web.detectTab!({ url: "https://example.com/a/", title: "A" })?.externalId).toBe("https://example.com/a");
  });
});

describe("note 适配器", () => {
  it("match / cardIdFor 永远 null", () => {
    expect(note.match("https://example.com/a")).toBeNull();
    expect(note.cardIdFor({ platform: "note", externalId: "x", url: "" }, ctx([{ cardId: "n-1" }]))).toBeNull();
  });
});
