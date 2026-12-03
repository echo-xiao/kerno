import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cachedRecap,
  recapKey,
  refreshRecap,
  type ProblemContent,
} from "../../src/background/content.js";
import { commitCapture, getKv, openDb, setKv, type KernoDb } from "../../src/store/db.js";
import { cardIdFor } from "../../src/domain/paths.js";

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-content-${n++}`);
});

const PATH = "cards/lc-0033-p33/card.md";
const deps = (over: Partial<Parameters<typeof refreshRecap>[0]> = {}) => ({
  db,
  cardId: "lc-0033-p33",
  head: vi.fn(async () => "HEAD1"),
  readOne: vi.fn(async (_ref: string, _path: string) => ({ sha: "sha-1", text: "# 33\n\n正文" }) as {
    sha: string;
    text: string;
  } | null),
  now: () => 1000,
  ...over,
});

describe("按需读题解", () => {
  it("第一次：读回来，连 SHA 一起落盘", async () => {
    const got = await refreshRecap(deps());
    expect(got).toEqual({
      cardId: "lc-0033-p33",
      recap: "# 33\n\n正文",
      recapSha: "sha-1",
      readAt: 1000,
    } satisfies ProblemContent);
    expect(await getKv<ProblemContent>(db, recapKey("lc-0033-p33"))).toEqual(got);
  });

  it("SHA 没变：不落盘、readAt 不动、返回缓存那一份", async () => {
    await refreshRecap(deps());
    const d = deps({ now: () => 2000 });
    const got = await refreshRecap(d);
    expect(got.recap).toBe("# 33\n\n正文");
    // 还是上次读到的时刻，不是现在 —— 面板要说得出「这份是什么时候的」
    expect(got.readAt).toBe(1000);
  });

  it("SHA 变了：重读", async () => {
    await refreshRecap(deps());
    const d = deps({
      readOne: vi.fn(async () => ({ sha: "sha-2", text: "改过了" })),
      now: () => 3000,
    });
    expect((await refreshRecap(d)).recap).toBe("改过了");
    expect(d.readOne).toHaveBeenCalledOnce();
  });

  it("仓库里没有这个文件：recap 和 recapSha 都是 null，不是空字符串", async () => {
    const got = await refreshRecap(deps({ readOne: vi.fn(async () => null) }));
    expect(got.recap).toBeNull();
    expect(got.recapSha).toBeNull();
  });

  it("断网：返回上次缓存的那份，带原来的 readAt", async () => {
    await refreshRecap(deps());
    const got = await refreshRecap(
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
    const got = await refreshRecap(
      deps({
        head: vi.fn(async () => {
          throw new Error("offline");
        }),
      }),
    );
    expect(got.recap).toBeNull();
  });

  it("读失败（head 拿到了、readOne 抛）也回退到缓存 —— 旧的比没有强", async () => {
    await refreshRecap(deps());
    const got = await refreshRecap(
      deps({
        readOne: vi.fn(async () => {
          throw new Error("500");
        }),
      }),
    );
    expect(got.recap).toBe("# 33\n\n正文");
  });

  it("只发**一个**请求", async () => {
    const d = deps();
    await refreshRecap(d);
    expect(d.readOne).toHaveBeenCalledTimes(1);
    expect(d.head).toHaveBeenCalledTimes(1);
  });

  it("传了 ref 就不问 head —— B-2 已经知道快照是哪个了", async () => {
    const d = deps();
    await refreshRecap(d, "c0ffee");
    expect(d.head).not.toHaveBeenCalled();
    expect(d.readOne).toHaveBeenCalledWith("c0ffee", PATH);
  });

  it("不传 ref 时用 head 问到的那个 commit sha，不是分支名", async () => {
    const d = deps();
    await refreshRecap(d);
    expect(d.readOne).toHaveBeenCalledWith("HEAD1", PATH);
  });
});

describe("面板那条路：纯本地，零网络", () => {
  it("有缓存就给缓存 —— 一个请求都不发（切 tab 不能等 GitHub）", async () => {
    await refreshRecap(deps());
    const got = await cachedRecap(db, "lc-0033-p33");
    expect(got.recap).toBe("# 33\n\n正文");
    expect(got.recapSha).toBe("sha-1");
  });

  it("没缓存就给空壳，不抛也不读网络 —— 面板据此画「还没写」", async () => {
    const got = await cachedRecap(db, "lc-0999-p999");
    expect(got).toEqual({
      cardId: "lc-0999-p999",
      recap: null,
      recapSha: null,
      readAt: 0,
    } satisfies ProblemContent);
  });
});

describe("GitHub 上改了，Chrome 这边看得见", () => {
  it("远端内容变了（SHA 跟着变）→ 下一次刷新就读回新的那份", async () => {
    await refreshRecap(deps());
    const after = await refreshRecap(
      deps({
        readOne: vi.fn(async () => ({ sha: "sha-github", text: "# 33\n\n在 GitHub 网页上改的" })),
        now: () => 5000,
      }),
    );
    expect(after.recap).toContain("在 GitHub 网页上改的");
    // 面板那条路（零网络）跟着看到新的 —— 它读的就是这份缓存
    expect((await cachedRecap(db, "lc-0033-p33")).recap).toContain("在 GitHub 网页上改的");
  });
});

describe("题解里的图跟着题解一起读", () => {
  const withImg = { sha: "sha-img", text: "# 33\n\n![](assets/a.png)\n" };

  it("读题解时顺手把缺的图读下来，返回读到几张（调用方据此推一声）", async () => {
    const readBinary = vi.fn(async () => "B64");
    const got = await refreshRecap(deps({ readOne: vi.fn(async () => withImg), readBinary }), "c9");
    expect(readBinary).toHaveBeenCalledWith("c9", "cards/lc-0033-p33/assets/a.png");
    expect(got.imagesFetched).toBe(1);
  });

  it("**题解没变（sha 一样）也补读缺的图** —— 修之前存下的题解，图从来没读过", async () => {
    await refreshRecap(deps({ readOne: vi.fn(async () => withImg) })); // 没给 readBinary：图没读
    const readBinary = vi.fn(async () => "B64");
    const got = await refreshRecap(deps({ readOne: vi.fn(async () => withImg), readBinary }));
    expect(readBinary).toHaveBeenCalledOnce();
    expect(got.imagesFetched).toBe(1);
  });

  it("图都在缓存里 → 一个图请求都不发", async () => {
    const readBinary = vi.fn(async () => "B64");
    await refreshRecap(deps({ readOne: vi.fn(async () => withImg), readBinary }));
    readBinary.mockClear();
    await refreshRecap(deps({ readOne: vi.fn(async () => withImg), readBinary }));
    expect(readBinary).not.toHaveBeenCalled();
  });

  it("imagesFetched 不落盘 —— 它说的是这一次，不是这份题解", async () => {
    await refreshRecap(deps({ readOne: vi.fn(async () => withImg), readBinary: vi.fn(async () => "B") }));
    expect(await getKv<Record<string, unknown>>(db, "recap:lc-0033-p33")).not.toHaveProperty("imagesFetched");
  });
});


describe("刚保存、还没推上去的题解，不被远端旧版覆盖", () => {
  const pending = async (status: "pending" | "synced") =>
    commitCapture(db, {
      records: [], events: [], advances: [],
      entry: {
        opId: "op-1", writerId: "w", status, attempts: 0, nextAttemptAt: null, lastError: null, createdAt: 1,
        ops: [{ kind: "recap", cardId: cardIdFor(33, "p33"), problemId: 33, slug: "p33", text: "新写的", baseText: "旧的", images: [] }],
      },
    });

  it("**outbox 里还压着这道题的题解 → 远端读到的（旧版）不写进缓存**", async () => {
    // 保存不再等推送（2026-12-02：点保存要等 3 秒）。推上去之前那几秒里
    // 心跳 / 打开面板去读远端，读到的是旧版 —— 写进缓存的话面板会闪回旧内容。
    await setKv(db, "recap:lc-0033-p33", { cardId: "lc-0033-p33", recap: "新写的", recapSha: null, readAt: 900 });
    await pending("pending");
    const got = await refreshRecap(deps({ readOne: vi.fn(async () => ({ sha: "old", text: "旧的" })) }));
    expect(got.recap).toBe("新写的");
    expect((await getKv<{ recap: string }>(db, "recap:lc-0033-p33"))!.recap).toBe("新写的");
  });

  it("推上去了（synced）→ 照常按远端刷新", async () => {
    await setKv(db, "recap:lc-0033-p33", { cardId: "lc-0033-p33", recap: "新写的", recapSha: null, readAt: 900 });
    await pending("synced");
    const got = await refreshRecap(deps({ readOne: vi.fn(async () => ({ sha: "new", text: "新写的v2" })) }));
    expect(got.recap).toBe("新写的v2");
  });
});
