import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitError, type GitClient } from "../../src/sync/gitClient.js";
import {
  flush,
  nextBackoff,
  statusForError,
  flushOne,
  OVERWROTE_KEY,
  LEGACY_LAYOUT_ERROR,
  LEGACY_LAYOUT_KEY,
  resumeIfHeadMoved,
  type Overwrote,
} from "../../src/sync/outbox.js";
import {
  commitCapture,
  dueOutbox,
  getKv,
  openDb,
  patchOutbox,
  setKv,
  type KernoDb,
  type OutboxEntry,
} from "../../src/store/db.js";
import type { CapturedOp, SubmissionRecord } from "../../src/domain/types.js";

const TS = Math.floor(Date.UTC(2026, 10, 29, 10, 0) / 1000);

function record(id = "9001"): SubmissionRecord {
  return {
    submissionId: id,
    problemId: 1,
    slug: "two-sum",
    lang: "python3",
    status: "Accepted",
    accepted: true,
    submittedAt: TS,
    capturedAt: TS,
  };
}

function op(id = "9001"): CapturedOp {
  return { kind: "captured", record: record(id), event: null, schedule: null, code: null, metaSeed: null };
}

function entry(opId = "op-1", over: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    opId,
    writerId: "w-1",
    ops: [op()],
    status: "pending",
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
    createdAt: TS,
    seq: 1,
    ...over,
  };
}

function fakeGit(over: Partial<GitClient> = {}): GitClient {
  return {
    getHead: vi.fn(async () => "base1"),
    treeEntries: vi.fn(async () => []),
    readPaths: vi.fn(async () => ({})),
    readOne: vi.fn(async () => null),
    readBinary: vi.fn(async () => null),
    headIfChanged: vi.fn(async () => "unchanged" as const),
    createCommit: vi.fn(async () => "new1"),
    updateRef: vi.fn(async () => {}),
    findCommitByOpId: vi.fn(async () => null),
    createFirstFile: vi.fn(async () => "first1"),
    ...over,
  };
}

let db: KernoDb;
let n = 0;
beforeEach(async () => {
  db = await openDb(`kerno-outbox-${n++}`);
});

const deps = (git: GitClient) => ({
  db,
  git,
  now: () => TS,
  timezone: "UTC",
  today: "2026-11-29",
});

describe("nextBackoff", () => {
  it("指数退避并有上限", () => {
    expect(nextBackoff(1)).toBe(30);
    expect(nextBackoff(2)).toBe(60);
    expect(nextBackoff(3)).toBe(120);
    expect(nextBackoff(10)).toBe(900);
  });
});

describe("statusForError", () => {
  it("五种错误形状各去各的分支", () => {
    expect(statusForError("auth")).toBe("authRequired");
    expect(statusForError("forbidden")).toBe("authRequired");
    expect(statusForError("notFound")).toBe("authRequired");
    expect(statusForError("rateLimited")).toBe("retryWait");
    expect(statusForError("network")).toBe("retryWait");
    expect(statusForError("other")).toBe("retryWait");
  });
});

describe("正常路径", () => {
  it("推成功就标 synced，不再被领走", async () => {
    await commitCapture(db, { records: [record()], events: [], advances: [], entry: entry() });
    const git = fakeGit();
    const r = await flush(deps(git));
    expect(r.synced).toBe(1);
    expect(await dueOutbox(db, TS + 10_000)).toHaveLength(0);
    expect(git.updateRef).toHaveBeenCalledTimes(1);
  });

  it("远端已经有这批内容时计划为空 —— 直接标 synced，不空推一个 commit", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry() });
    const git = fakeGit({
      readPaths: vi.fn(async () => ({
        "activity/submissions/2026-11.jsonl": JSON.stringify(record()) + "\n",
      })),
    });
    const r = await flush(deps(git));
    expect(r.synced).toBe(1);
    expect(git.createCommit).not.toHaveBeenCalled();
  });
});

// fix round 3 #6：推成功后报出的新卡 meta（调用方回填 blobSha）：只收 fromCreate 的种子、只收文本那份
describe("flushOne 的 pushedMetas", () => {
  const seed = (cardId: string) =>
    ({ schemaVersion: 4, cardId, kind: "note", title: cardId, attrs: {}, tags: [], createdAt: TS, updatedAt: TS, schedule: null }) as never;

  it("只收 fromCreate 的种子；同路径只有 base64 那份（encoding 有值）的不收；推上去那份字节原样", async () => {
    const ops = [
      {
        kind: "seedCards",
        cards: [
          { cardId: "n-a", meta: seed("n-a"), fromCreate: true },
          { cardId: "n-b", meta: seed("n-b") },
          // 种子写不出 meta（不是合法 meta）：这条路径上只有下面那个 base64 文件
          { cardId: "n-c", meta: {} as never, fromCreate: true },
        ],
      },
      { kind: "recap", cardId: "n-a", text: "正文", baseText: null, images: [{ path: "cards/n-c/meta.json", base64: "AAAA" }], savedAt: TS },
    ] as never;
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-m", { ops }) });
    const git = fakeGit();
    const pushed: Array<{ cardId: string; path: string; content: string }> = [];
    const [snap] = await dueOutbox(db, TS);
    expect(await flushOne(deps(git), snap!, [], pushed)).toBe("synced");
    const files = (git.createCommit as ReturnType<typeof vi.fn>).mock.calls[0]![0].files as Array<{ path: string; content: string; encoding?: string }>;
    // 前提：三条 meta 路径都进了这个 commit，n-c 那条是 base64
    expect(files.filter((f) => f.path.endsWith("/meta.json")).map((f) => [f.path, f.encoding ?? "text"]).sort()).toEqual([
      ["cards/n-a/meta.json", "text"],
      ["cards/n-b/meta.json", "text"],
      ["cards/n-c/meta.json", "base64"],
    ]);
    expect(pushed).toEqual([{ cardId: "n-a", path: "cards/n-a/meta.json", content: files.find((f) => f.path === "cards/n-a/meta.json")!.content }]);
  });

  it("没推成功不收", async () => {
    const ops = [{ kind: "seedCards", cards: [{ cardId: "n-a", meta: seed("n-a"), fromCreate: true }] }] as never;
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-m", { ops }) });
    const git = fakeGit({ createCommit: vi.fn(async () => { throw new GitError("auth", 401, "no"); }) });
    const pushed: Array<{ cardId: string; path: string; content: string }> = [];
    const [snap] = await dueOutbox(db, TS);
    await flushOne(deps(git), snap!, [], pushed);
    expect(pushed).toEqual([]);
  });
});

describe("422：base 过期", () => {
  it("重读 HEAD 在新 base 上重建，不 force", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry() });
    let pushes = 0;
    const git = fakeGit({
      getHead: vi.fn(async () => (pushes === 0 ? "base1" : "base2")),
      updateRef: vi.fn(async () => {
        if (pushes++ === 0) throw new GitError("notFastForward", 422, "Update is not a fast forward");
      }),
    });
    const r = await flush(deps(git));
    expect(r.synced).toBe(1);
    expect(git.getHead).toHaveBeenCalledTimes(2);
    expect(git.createCommit).toHaveBeenCalledTimes(2); // 在新 base 上重建
  });

  it("一直被拒就进 retryWait，不无限循环", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry() });
    const git = fakeGit({
      updateRef: vi.fn(async () => {
        throw new GitError("notFastForward", 422, "Update is not a fast forward");
      }),
    });
    const r = await flush(deps(git));
    expect(r.retryWait).toBe(1);
    expect(git.updateRef).toHaveBeenCalledTimes(3);
  });
});

describe("授权与限流", () => {
  it("401 进 authRequired，等人重新授权", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry() });
    const git = fakeGit({
      getHead: vi.fn(async () => {
        throw new GitError("auth", 401, "Bad credentials");
      }),
    });
    const r = await flush(deps(git));
    expect(r.authRequired).toBe(1);
    expect(await dueOutbox(db, TS + 10_000)).toHaveLength(0); // 不自动重试
  });

  it("限流进 retryWait 并排好下次时间", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry() });
    const git = fakeGit({
      getHead: vi.fn(async () => {
        throw new GitError("rateLimited", 429, "Too many requests");
      }),
    });
    await flush(deps(git));
    const [e] = await db.getAll("outbox");
    expect(e!.status).toBe("retryWait");
    expect(e!.nextAttemptAt).toBe(TS + 30);
    expect(e!.lastError).toContain("429");
  });

  it("错误信息里不留 token", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry() });
    const git = fakeGit({
      getHead: vi.fn(async () => {
        throw new GitError("other", 500, 'oops {"access_token":"gho_leak"}');
      }),
    });
    await flush(deps(git));
    const [e] = await db.getAll("outbox");
    expect(e!.lastError).not.toContain("gho_leak");
  });
});

describe("响应丢了", () => {
  it("推送其实成功了：先按 op id 查，再决定要不要重试", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-7") });
    const git = fakeGit({
      updateRef: vi.fn(async () => {
        throw new GitError("network", 0, "Failed to fetch");
      }),
      findCommitByOpId: vi.fn(async (opId: string) => (opId === "op-7" ? "c-already" : null)),
    });
    const r = await flush(deps(git));
    expect(r.synced).toBe(1);
    expect(git.findCommitByOpId).toHaveBeenCalledWith("op-7");
  });

  it("查不到才真的重试", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-8") });
    const git = fakeGit({
      updateRef: vi.fn(async () => {
        throw new GitError("network", 0, "Failed to fetch");
      }),
      findCommitByOpId: vi.fn(async () => null),
    });
    const r = await flush(deps(git));
    expect(r.retryWait).toBe(1);
  });
});

describe("串行", () => {
  it("两条队列按入队顺序一条一条推，不并发写同一个分支", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-1", { createdAt: TS }) });
    await commitCapture(db, {
      records: [],
      events: [],
      advances: [],
      entry: entry("op-2", { createdAt: TS + 1 }),
    });
    const order: string[] = [];
    const git = fakeGit({
      createCommit: vi.fn(async (input: { baseSha: string; files: unknown[]; message: string }) => {
        order.push(input.message.match(/Kerno-Op-Id: (\S+)/)![1]!);
        return "c";
      }),
    });
    await flush(deps(git));
    expect(order).toEqual(["op-1", "op-2"]);
  });

  it("重试同一条不生成新的事件 —— ops 原样复用", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-1") });
    const git = fakeGit({
      updateRef: vi.fn(async () => {
        throw new GitError("rateLimited", 429, "x");
      }),
    });
    await flush(deps(git));
    const [e] = await db.getAll("outbox");
    expect(e!.ops).toEqual(entry().ops);
    expect(e!.attempts).toBe(1);
  });
});

describe("写题解撞上「别人改过了」", () => {
  /** 远端那几个路径现在是什么内容 */
  const depsWith = (existing: Record<string, string | null>) =>
    deps(fakeGit({ readPaths: vi.fn(async () => existing) }));

  const REVIEW = "cards/lc-0001-two-sum/card.md";
  const recapEntry = () =>
    entry("op-recap", {
      ops: [
        {
          kind: "recap",
          cardId: "lc-0001-two-sum",
          problemId: 1,
          slug: "two-sum",
          text: "我写的",
          baseText: "我打开时的样子",
          images: [],
        },
      ],
    });

  it("远端改过了也照推，不再停下来问人（2026-12-01 改口）", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: recapEntry() });
    // 远端的内容和 baseText 对不上 = 别处改过了
    const status = await flushOne(depsWith({ [REVIEW]: "别人改的" }), recapEntry());
    expect(status).toBe("synced");
    const [e] = await db.getAll("outbox");
    expect(e!.status).toBe("synced");
  });

  it("覆盖了要记一笔 —— 面板据此说一句，但**不给按钮**", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: recapEntry() });
    await flushOne(depsWith({ [REVIEW]: "别人改的" }), recapEntry());
    expect(await getKv<Overwrote>(db, OVERWROTE_KEY)).toMatchObject({ cardId: "lc-0001-two-sum" });
  });

  it("推成功要报出**这一次推了哪几份题解** —— 调用方据此清草稿、写缓存", async () => {
    // 原先「清草稿」是每次心跳扫一遍整个 outbox 找 synced 条目。而 synced 条目
    // **从来不清**，于是这道题只要存过一次，那条就永远躺在里面：你一开编辑器
    // 建了草稿，下一次心跳就把它删掉 —— 真机上的表现是「点编辑，框框马上跑了」。
    // 改成「谁刚推成功就报谁」，不扫历史。
    await commitCapture(db, { records: [], events: [], advances: [], entry: recapEntry() });
    const r = await flush(depsWith({ [REVIEW]: "我打开时的样子" }));
    expect(r.pushedRecaps).toEqual([{ cardId: "lc-0001-two-sum", text: "我写的" }]);
  });

  it("没推成功就不报 —— 没推上去的草稿是唯一一份，动不得", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: recapEntry() });
    const deps = depsWith({ [REVIEW]: "我打开时的样子" });
    deps.git.createCommit = vi.fn(async () => {
      throw new GitError("rateLimited", 429, "x");
    });
    const r = await flush(deps);
    expect(r.pushedRecaps).toEqual([]);
  });

  it("没撞上就不记 —— 别把每次保存都说成「覆盖了别人」", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: recapEntry() });
    await flushOne(depsWith({ [REVIEW]: "我打开时的样子" }), recapEntry());
    expect(await getKv<Overwrote>(db, OVERWROTE_KEY)).toBeNull();
  });

  it("flush 遇到 conflict 状态的旧条目 → 退回 pending 重新推", async () => {
    // 这是**我自己造的回归**：改口之前撞过一次冲突的人，outbox 里躺着一条
    // `status: "conflict"` 的条目。`dueOutbox` 永远不取它（「要人来决定」），
    // 而「决定」那条路（resolveConflict + 两个按钮）在改口那一笔里删掉了 ——
    // 于是那条永久卡住，面板上一直显示没同步。真机上就是这么报回来的。
    //
    // 这个项目在「旧形状卡死」上栽过一次（manualTab 存成裸字符串），
    // 当时的教训就是：**旧状态要自己降级，不能指望人去清**。
    await commitCapture(db, { records: [], events: [], advances: [], entry: recapEntry() });
    const [e0] = await db.getAll("outbox");
    await patchOutbox(db, e0!.opId, {
      status: "conflict",
      lastError: "这道题的题解在别处改过了",
      nextAttemptAt: null,
    });

    await flush(depsWith({ [REVIEW]: "别人改的" }));

    const [e1] = await db.getAll("outbox");
    expect(e1!.status).toBe("synced");
    expect(e1!.lastError).toBeNull();
  });


  it("基准对得上就照常推", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: recapEntry() });
    const status = await flushOne(depsWith({ [REVIEW]: "我打开时的样子" }), recapEntry());
    expect(status).toBe("synced");
  });

  // 这条是防回归用的：flush 原先把「零个文件」一律当成「远端已经有这批内容」→ synced。
  // 现在撞上了也会**真的产出文件**，所以这条改成「撞上了必须真推一笔」。
  it("撞上了要真推一笔 commit，不是当成「远端已经有了」就算完", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: recapEntry() });
    const deps = depsWith({ [REVIEW]: "别人改的" });
    await flushOne(deps, recapEntry());
    expect(deps.git.createCommit).toHaveBeenCalled();
  });
});

describe("旧格式仓库（problems/ 还没搬）：不写、不重试、停下", () => {
  const legacyTree = [
    { path: "journey.json", sha: "j" },
    { path: "problems/0001-two-sum/meta.json", sha: "m" },
  ];

  it("树是旧格式 → 不 commit，条目要人处理（不进重试），记下旗子，后面的条目不再推", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-a") });
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-b", { createdAt: TS + 1 }) });
    const git = fakeGit({ treeEntries: vi.fn(async () => legacyTree) });
    const t = await flush(deps(git));

    expect(git.createCommit).not.toHaveBeenCalled();
    expect(git.updateRef).not.toHaveBeenCalled();
    // 只看了第一条就停：第二条连 HEAD 都不再问
    expect(git.getHead).toHaveBeenCalledTimes(1);
    const a = (await db.get("outbox", "op-a"))!;
    expect(a.status).toBe("authRequired");
    expect(a.lastError).toBe(LEGACY_LAYOUT_ERROR);
    expect(a.nextAttemptAt).toBeNull();
    expect((await db.get("outbox", "op-b"))!.status).toBe("pending");
    expect(await getKv(db, LEGACY_LAYOUT_KEY)).toEqual({ head: "base1" });
    expect(t.synced).toBe(0);
    // dueOutbox 不再自动领它（不是无限重试）
    expect((await dueOutbox(db, TS + 10_000)).map((e) => e.opId)).toEqual(["op-b"]);
  });

  it("旗子在时 flush 一个请求都不发", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-a") });
    await setKv(db, LEGACY_LAYOUT_KEY, { head: "base1" });
    const git = fakeGit();
    await flush(deps(git));
    expect(git.getHead).not.toHaveBeenCalled();
  });

  it("旧格式判定用的就是 readPaths 共用的那棵树（不额外取别的）", async () => {
    const git = fakeGit({ treeEntries: vi.fn(async () => legacyTree) });
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-a") });
    await flushOne(deps(git), entry("op-a"));
    expect(git.treeEntries).toHaveBeenCalledWith("base1");
    expect(git.readPaths).not.toHaveBeenCalled();
  });

  it("新格式 / 空仓库照常推", async () => {
    const git = fakeGit({ treeEntries: vi.fn(async () => [{ path: "cards/lc-0001-two-sum/meta.json", sha: "m" }]) });
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-a") });
    expect(await flushOne(deps(git), entry("op-a"))).toBe("synced");
    expect(await getKv(db, LEGACY_LAYOUT_KEY)).toBeNull();
  });

  it("resumeIfHeadMoved：HEAD 变了（多半是搬完家推上来了）→ 清旗子、被旧格式挡住的退回待推；没变什么都不动", async () => {
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-a") });
    await patchOutbox(db, "op-a", { status: "authRequired", lastError: LEGACY_LAYOUT_ERROR });
    await commitCapture(db, { records: [], events: [], advances: [], entry: entry("op-auth") });
    await patchOutbox(db, "op-auth", { status: "authRequired", lastError: "401 auth: x" });
    await setKv(db, LEGACY_LAYOUT_KEY, { head: "base1" });

    expect(await resumeIfHeadMoved(db, "base1")).toBe(false);
    expect(await getKv(db, LEGACY_LAYOUT_KEY)).toEqual({ head: "base1" });

    expect(await resumeIfHeadMoved(db, "base2")).toBe(true);
    expect(await getKv(db, LEGACY_LAYOUT_KEY)).toBeNull();
    expect((await db.get("outbox", "op-a"))!).toMatchObject({ status: "pending", lastError: null });
    // 授权挡住的不归它管
    expect((await db.get("outbox", "op-auth"))!.status).toBe("authRequired");
  });

  it("resumeIfHeadMoved：没有旗子 → false", async () => {
    expect(await resumeIfHeadMoved(db, "x")).toBe(false);
  });
});
