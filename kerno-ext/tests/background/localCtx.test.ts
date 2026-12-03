import { beforeEach, describe, expect, it } from "vitest";
import { localCtxFor, makeLocalCtx } from "../../src/background/localCtx.js";
import { leetcode } from "../../src/platforms/leetcode/index.js";
import { web } from "../../src/platforms/web/index.js";
import { LC_KEY } from "../../src/platforms/leetcode/keys.js";
import { openDb, setKv, type KernoDb } from "../../src/store/db.js";

/**
 * LocalCtx.kv 和 SourceHost.kv 一样自动加适配器前缀（子项目 2 总审查：原来一个要全名、一个要短名，
 * 写错只会静默读空）。
 */
let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-localctx-${n++}`);
});

describe("LocalCtx.kv 自动加前缀", () => {
  it("短名读到 `<前缀>` 下的值；全名读不到（不会 lc:lc:）", () => {
    const ctx = makeLocalCtx([], { "lc:slugMap": { a: 1 }, slugMap: "核心同名键" }, "lc:");
    expect(ctx.kv(LC_KEY.slugMap)).toEqual({ a: 1 });
    expect(ctx.kv("lc:slugMap")).toBeUndefined();
  });

  it("localCtxFor 只读这个适配器前缀下的键，题库原样给", async () => {
    await setKv(db, "lc:slugMap", { "two-sum": 1 });
    await setKv(db, "slugMap", "核心键，不归 LeetCode");
    await setKv(db, "web:x", 1);
    const lc = await localCtxFor(db, leetcode, []);
    expect(lc.kv("slugMap")).toEqual({ "two-sum": 1 });
    expect(lc.kv("x")).toBeUndefined();
    const w = await localCtxFor(db, web, []);
    expect(w.kv("x")).toBe(1);
    expect(w.kv("slugMap")).toBeUndefined();
  });

  it("给了 keys 只读这几个短名（加前缀），别的键不进 ctx", async () => {
    await setKv(db, "lc:slugMap", { "two-sum": 1 });
    await setKv(db, "lc:catalog", { items: [] });
    const lc = await localCtxFor(db, leetcode, [], ["slugMap", "missing"]);
    expect(lc.kv("slugMap")).toEqual({ "two-sum": 1 });
    expect(lc.kv("catalog")).toBeUndefined();
    expect(lc.kv("missing")).toBeUndefined();
  });

  it("每个适配器都有 kvPrefix（以冒号结尾，互不相同）", async () => {
    const { ADAPTERS } = await import("../../src/platforms/registry.js");
    const prefixes = ADAPTERS.map((a) => a.kvPrefix);
    for (const p of prefixes) expect(p).toMatch(/^[a-z]+:$/);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    expect(leetcode.kvPrefix).toBe("lc:");
  });
});
