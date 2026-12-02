import { beforeEach, describe, expect, it } from "vitest";
import { putNotice, recentNotice } from "../../src/background/notice.js";
import { openDb, type KernoDb } from "../../src/store/db.js";

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-notice-${n++}`);
});

describe("一句一次性的话", () => {
  it("刚放进去的读得出来", async () => {
    await putNotice(db, "打不开编辑器", true, 1000);
    expect(await recentNotice(db, 1060)).toEqual({ text: "打不开编辑器", bad: true, at: 1000 });
  });

  it("过了两分钟就不说了 —— 不用写清理代码（和 lastOverwrite 同一个心智）", async () => {
    await putNotice(db, "打不开编辑器", true, 1000);
    expect(await recentNotice(db, 1121)).toBeNull();
  });

  it("从来没放过 → null", async () => {
    expect(await recentNotice(db, 1000)).toBeNull();
  });
});
