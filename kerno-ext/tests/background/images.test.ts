import { beforeEach, describe, expect, it, vi } from "vitest";
import { cacheImages, fetchMissingImages, imageMap } from "../../src/background/images.js";
import { openDb, type KernoDb } from "../../src/store/db.js";

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-images-${n++}`);
});

const DIR = "problems/0101-symmetric-tree";
const MD = "正文\n\n![](assets/a.png)\n\n![](assets/b.png)\n";

describe("图片缓存", () => {
  it("缺的去读，读到的落盘；返回读到了几张", async () => {
    const readBinary = vi.fn(async (_ref: string, path: string) => `B64(${path})`);
    const got = await fetchMissingImages({ db, readBinary }, "c1", DIR, MD);
    expect(got).toBe(2);
    expect(readBinary).toHaveBeenCalledWith("c1", `${DIR}/assets/a.png`);
    expect(await imageMap(db, DIR, MD)).toEqual({
      "assets/a.png": `data:image/png;base64,B64(${DIR}/assets/a.png)`,
      "assets/b.png": `data:image/png;base64,B64(${DIR}/assets/b.png)`,
    });
  });

  it("已经缓存过的不再读 —— 图按路径不可变（文件名是内容哈希）", async () => {
    const readBinary = vi.fn(async () => "X");
    await fetchMissingImages({ db, readBinary }, "c1", DIR, MD);
    readBinary.mockClear();
    expect(await fetchMissingImages({ db, readBinary }, "c2", DIR, MD)).toBe(0);
    expect(readBinary).not.toHaveBeenCalled();
  });

  it("仓库里没有这张（null）→ 跳过，不抛，别的照读", async () => {
    const readBinary = vi.fn(async (_r: string, p: string) => (p.endsWith("a.png") ? null : "Y"));
    expect(await fetchMissingImages({ db, readBinary }, "c1", DIR, MD)).toBe(1);
    expect(Object.keys(await imageMap(db, DIR, MD))).toEqual(["assets/b.png"]);
  });

  it("读一张抛了 → 记一行、跳过，别的照读（一张图不该挡住整份题解）", async () => {
    const readBinary = vi.fn(async (_r: string, p: string) => {
      if (p.endsWith("a.png")) throw new Error("断网");
      return "Y";
    });
    expect(await fetchMissingImages({ db, readBinary }, "c1", DIR, MD)).toBe(1);
  });

  it("粘进来还没推上去的图，直接进缓存 —— 粘完就看得见，不等推送", async () => {
    await cacheImages(db, [{ path: `${DIR}/assets/a.png`, base64: "P" }]);
    expect((await imageMap(db, DIR, MD))["assets/a.png"]).toBe("data:image/png;base64,P");
  });

  it("不认的类型（svg）不缓存也不给 —— 它能带脚本", async () => {
    const md = "![](assets/x.svg)";
    const readBinary = vi.fn(async () => "S");
    expect(await fetchMissingImages({ db, readBinary }, "c1", DIR, md)).toBe(0);
    expect(readBinary).not.toHaveBeenCalled();
    expect(await imageMap(db, DIR, md)).toEqual({});
  });
});
