import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, setKv, type KernoDb } from "../../src/store/db.js";
import { currentLang } from "../../src/background/lang.js";

let db: KernoDb;
beforeEach(async () => { db = await openDb(`lang-${Math.random()}`); });
afterEach(() => { delete (globalThis as { chrome?: unknown }).chrome; });
const ui = (l: string) => { (globalThis as { chrome?: unknown }).chrome = { i18n: { getUILanguage: () => l } }; };

describe("currentLang", () => {
  it("跟随系统：en-US → en，zh-CN → zh", async () => {
    await setKv(db, "language", "system");
    ui("en-US");
    expect(await currentLang(db)).toBe("en");
    ui("zh-CN");
    expect(await currentLang(db)).toBe("zh");
  });
  it("没设过当作跟随系统", async () => {
    ui("en-US");
    expect(await currentLang(db)).toBe("en");
  });
  it("显式选了 en 就是 en，不看系统", async () => {
    await setKv(db, "language", "en");
    ui("zh-CN");
    expect(await currentLang(db)).toBe("en");
  });
});
