import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadRecap, recapKey, type ProblemContent } from "../../src/background/content.js";
import { getKv, openDb, type KernoDb } from "../../src/store/db.js";

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-content-${n++}`);
});

const PATH = "problems/0033-p33/review.md";
const deps = (over: Partial<Parameters<typeof loadRecap>[0]> = {}) => ({
  db,
  problemId: 33,
  slug: "p33",
  head: vi.fn(async () => "HEAD1"),
  tree: vi.fn(async () => [{ path: PATH, sha: "sha-1" }]),
  readText: vi.fn(async () => ({ [PATH]: "# 33\n\n正文" })),
  now: () => 1000,
  ...over,
});

describe("按需读题解", () => {
  it("第一次：读回来，连 SHA 一起落盘", async () => {
    const got = await loadRecap(deps());
    expect(got).toEqual({
      problemId: 33,
      slug: "p33",
      recap: "# 33\n\n正文",
      recapSha: "sha-1",
      readAt: 1000,
    } satisfies ProblemContent);
    expect(await getKv<ProblemContent>(db, recapKey(33))).toEqual(got);
  });

  it("SHA 没变：一个字节都不读（这就是 SHA 当缓存键的全部意义）", async () => {
    await loadRecap(deps());
    const d = deps({ now: () => 2000 });
    const got = await loadRecap(d);
    expect(d.readText).not.toHaveBeenCalled();
    expect(got.recap).toBe("# 33\n\n正文");
    // 还是上次读到的时刻，不是现在 —— 面板要说得出「这份是什么时候的」
    expect(got.readAt).toBe(1000);
  });

  it("SHA 变了：重读", async () => {
    await loadRecap(deps());
    const d = deps({
      tree: vi.fn(async () => [{ path: PATH, sha: "sha-2" }]),
      readText: vi.fn(async () => ({ [PATH]: "改过了" })),
      now: () => 3000,
    });
    expect((await loadRecap(d)).recap).toBe("改过了");
    expect(d.readText).toHaveBeenCalledOnce();
  });

  it("仓库里没有这个文件：recap 和 recapSha 都是 null，不是空字符串", async () => {
    const got = await loadRecap(deps({ tree: vi.fn(async () => []) }));
    expect(got.recap).toBeNull();
    expect(got.recapSha).toBeNull();
  });

  it("断网：返回上次缓存的那份，带原来的 readAt", async () => {
    await loadRecap(deps());
    const got = await loadRecap(
      deps({
        head: vi.fn(async () => {
          throw new Error("offline");
        }),
        now: () => 9000,
      }),
    );
    expect(got.recap).toBe("# 33\n\n正文");
    expect(got.readAt).toBe(1000);
  });

  it("断网且没缓存：recap 为 null，但不抛 —— 面板要能画空态", async () => {
    const got = await loadRecap(
      deps({
        head: vi.fn(async () => {
          throw new Error("offline");
        }),
      }),
    );
    expect(got.recap).toBeNull();
  });

  it("读失败（树里有、取文本时抛）也回退到缓存 —— 旧的比没有强", async () => {
    await loadRecap(deps());
    const got = await loadRecap(
      deps({
        tree: vi.fn(async () => [{ path: PATH, sha: "sha-2" }]),
        readText: vi.fn(async () => {
          throw new Error("500");
        }),
      }),
    );
    expect(got.recap).toBe("# 33\n\n正文");
  });
});
