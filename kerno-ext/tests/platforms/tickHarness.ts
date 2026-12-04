// tests/platforms/tickHarness.ts
//
// 把**真的** background/index.ts 整个跑起来（tick → tickGate → tickBody → flush），
// 外面只换掉三样东西：chrome.*、全局 fetch（LeetCode + GitHub）、计时器。
// 请求序列在 fetch 这一层记 —— 那是扩展真正发出去的东西，和代码怎么分模块无关：
// 子项目 2 把 tickBody 的 9–12 步换成「来源 job」之后，这里一行都不用改，快照照样对得上。
//
// 绝不发真请求（记忆 never-risk-rate-limits）：没认出来的 URL 直接抛错并记一行 UNHANDLED。
import { createHash } from "node:crypto";
import { vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import type { RawSubmission } from "../../src/platforms/leetcode/cursor.js";
import type { KernoDb } from "../../src/store/db.js";
import { openV6, putKvV6, type V6Db } from "./dbV6.js";

/** 2026-11-29 10:00 UTC */
export const NOW = Math.floor(Date.UTC(2026, 10, 29, 10, 0) / 1000);

export interface LcScript {
  login: "signedIn" | "signedOut";
  /** 新的在前，和 LeetCode 一样按 offset 切页（一页 20） */
  submissions: RawSubmission[];
  /** submissionDetail 的答案：提交 id → 题号 + slug */
  details: Record<string, { problemId: number; slug: string }>;
  /** 某个请求回 HTTP 错误（比如 429）。参数是日志里那一行 */
  failWith?: (label: string) => number | null;
}

/**
 * 各条触发入口，都走 index.ts 真注册的监听器：
 * alarm = onAlarm；startup = runtime.onStartup；online = self 的 "online" 事件；
 * panel = getState{refresh}；lcSubmissionObserved / retry / connect = onMessage。
 */
export type Trigger = "alarm" | "startup" | "online" | "panel" | "lcSubmissionObserved" | "retry" | "connect";

export interface TickHarness {
  /** 按发生顺序：LeetCode / GitHub 请求，以及 ≥1 秒的停顿 */
  log: string[];
  db: KernoDb;
  /** 触发一轮 tick 并等它（或它并进去的那一轮）结束；返回那条消息的回应 */
  fire(trigger: Trigger): Promise<unknown>;
  /** 面板发一条消息（走 index.ts 真注册的 onMessage），等回应，再跑到安静 —— 回应之后的请求也记进 log */
  message(msg: Record<string, unknown>): Promise<unknown>;
  /** 墙钟往前走（模拟两次触发之间隔了多久） */
  advance(seconds: number): void;
  /** GitHub 仓库现在的文件 */
  repoFiles(): Map<string, string>;
  /**
   * 面板发一条消息、等回应，**计时器不往前拨**（message 会拨：它跑到安静）。连着点几下用它，
   * 停手的那几秒（flushSoon）还挂着；最后 drain() 再跑到安静
   */
  post(msg: Record<string, unknown>): Promise<unknown>;
  /** 跑到安静：挂着的计时器（停手 5 秒那种）都拨过去 */
  drain(): Promise<void>;
  /** 换到这个标签页（null = 没有可读的标签页）：走 index.ts 真注册的 tabs.onActivated，跑到安静 */
  setTab(tab: { url: string; title: string } | null): Promise<void>;
}

const OWNER = "o";
const REPO = "r";
const REPO_BASE = `https://api.github.com/repos/${OWNER}/${REPO}`;

/** git 的 blob sha：sha1("blob <字节数>\0" + 内容) —— 和 GitHub 一样，本机算的 cardSha 才对得上 */
function gitBlobSha(content: string): string {
  const body = Buffer.from(content, "utf8");
  return createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body])).digest("hex");
}

/**
 * 极简的内存 GitHub：一条分支，sha 用计数器（确定性）。
 * 例外：推上来的 blob（tree 里内联的 content、POST /git/blobs）用真的 git blob sha，像 GitHub 那样按内容寻址 ——
 * 不然本机按 git 规则算的 cardSha / meta 的 blobSha 永远对不上。计数器照样往前走一格，tree / commit 的编号
 * 和以前一样（请求锁快照里有 t10、c11 这种编号，不能动）。
 */
function fakeGitHub(initial: Record<string, string>) {
  let n = 0;
  const id = (p: string) => `${p}${++n}`;
  const blobs = new Map<string, string>();
  const trees = new Map<string, Map<string, string>>(); // tree sha → path → blob sha
  const commits = new Map<string, { tree: string; message: string }>();
  const blobOf = (content: string) => {
    const sha = id("b");
    blobs.set(sha, content);
    return sha;
  };
  const pushedBlob = (content: string) => {
    id("b");
    const sha = gitBlobSha(content);
    blobs.set(sha, content);
    return sha;
  };
  const t0 = new Map(Object.entries(initial).map(([p, c]) => [p, blobOf(c)]));
  const t0sha = id("t");
  trees.set(t0sha, t0);
  let head = id("c");
  commits.set(head, { tree: t0sha, message: "init" });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  async function handle(method: string, path: string, body: unknown): Promise<Response> {
    const [pathname = "", query = ""] = path.split("?");
    const params = new URLSearchParams(query);
    let m: RegExpMatchArray | null;
    if (method === "GET" && pathname === "/git/ref/heads/main") return json({ object: { sha: head } });
    if (method === "GET" && (m = pathname.match(/^\/git\/commits\/(\w+)$/))) {
      const c = commits.get(m[1]!);
      return c ? json({ sha: m[1], tree: { sha: c.tree } }) : json({ message: "Not Found" }, 404);
    }
    if (method === "GET" && (m = pathname.match(/^\/git\/trees\/(\w+)$/))) {
      const t = trees.get(m[1]!);
      if (!t) return json({ message: "Not Found" }, 404);
      return json({ sha: m[1], truncated: false, tree: [...t].map(([p, sha]) => ({ path: p, type: "blob", sha })) });
    }
    if (method === "GET" && (m = pathname.match(/^\/git\/blobs\/(\w+)$/))) {
      const c = blobs.get(m[1]!);
      if (c === undefined) return json({ message: "Not Found" }, 404);
      return json({ sha: m[1], encoding: "base64", content: Buffer.from(c, "utf8").toString("base64") });
    }
    if (method === "GET" && (m = pathname.match(/^\/contents\/(.+)$/))) {
      const ref = params.get("ref") ?? head;
      const commit = commits.get(ref);
      const sha = commit ? trees.get(commit.tree)?.get(m[1]!) : undefined;
      if (!sha) return json({ message: "Not Found" }, 404);
      return json({ sha, encoding: "base64", content: Buffer.from(blobs.get(sha)!, "utf8").toString("base64") });
    }
    if (method === "GET" && pathname === "/commits") return json([]);
    if (method === "POST" && pathname === "/git/blobs") {
      const b = body as { content: string; encoding?: string };
      const text = b.encoding === "base64" ? Buffer.from(b.content, "base64").toString("utf8") : b.content;
      return json({ sha: pushedBlob(text) }, 201);
    }
    if (method === "POST" && pathname === "/git/trees") {
      const b = body as {
        base_tree?: string;
        tree: { path: string; sha?: string | null; content?: string }[];
      };
      const next = new Map(b.base_tree ? trees.get(b.base_tree) : []);
      for (const e of b.tree) {
        if (e.content !== undefined) next.set(e.path, pushedBlob(e.content));
        else if (e.sha === null) next.delete(e.path);
        else if (e.sha) next.set(e.path, e.sha);
      }
      const sha = id("t");
      trees.set(sha, next);
      return json({ sha }, 201);
    }
    if (method === "POST" && pathname === "/git/commits") {
      const b = body as { tree: string; message: string };
      const sha = id("c");
      commits.set(sha, { tree: b.tree, message: b.message });
      return json({ sha }, 201);
    }
    if (method === "PATCH" && pathname === "/git/refs/heads/main") {
      head = (body as { sha: string }).sha;
      return json({ object: { sha: head } });
    }
    return json({ message: `fake GitHub 不认得 ${method} ${path}` }, 501);
  }

  function graphql(query: string): Response {
    // library client 的批量读：f0: object(expression: "sha:path")
    const out: Record<string, { text: string; isTruncated: boolean } | null> = {};
    for (const mm of query.matchAll(/(f\d+): object\(expression: ("[^"]*")\)/g)) {
      const [commitSha, ...rest] = (JSON.parse(mm[2]!) as string).split(":");
      const p = rest.join(":");
      const commit = commits.get(commitSha!);
      const sha = commit ? trees.get(commit.tree)?.get(p) : undefined;
      out[mm[1]!] = sha ? { text: blobs.get(sha)!, isTruncated: false } : null;
    }
    return json({ data: { repository: out } });
  }

  function files(): Map<string, string> {
    const t = trees.get(commits.get(head)!.tree)!;
    return new Map([...t].map(([p, sha]) => [p, blobs.get(sha)!]));
  }

  return { handle, graphql, files, head: () => head };
}

function fakeLeetCode(script: LcScript, log: string[]) {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const fail = (label: string): Response | null => {
    const status = script.failWith?.(label) ?? null;
    return status === null ? null : new Response("", { status });
  };
  // 认不出来的请求**先记一行再抛**（和 GitHub 那边的 UNHANDLED 一样）：不记的话，
  // 一个多出来的 GET 或别的 query 会在读 body 时抛 TypeError，被 tickBody 的 try/catch 吞掉，
  // 快照里一个字都看不见 —— 那正是这份测试要拦的「多出来的请求」。
  const unhandled = (method: string, url: string, what = ""): never => {
    log.push(`lc.UNHANDLED ${method} ${url}${what}`);
    throw new Error(`假 LeetCode 不认得：${method} ${url}${what}`);
  };
  return async (method: string, url: string, body: { query?: unknown; variables?: Record<string, unknown> } | null) => {
    if (method === "GET" && url === "https://leetcode.com/api/problems/all/") {
      const label = "lc.catalog()";
      log.push(label);
      return (
        fail(label) ??
        json({
          num_solved: 2,
          stat_status_pairs: [
            { stat: { frontend_question_id: 1, question__title: "Two Sum", question__title_slug: "two-sum" }, difficulty: { level: 1 }, paid_only: false },
          ],
        })
      );
    }
    if (method !== "POST" || url !== "https://leetcode.com/graphql" || typeof body?.query !== "string") {
      return unhandled(method, url);
    }
    const q = body.query;
    const v = body.variables ?? {};
    let label: string;
    if (q.includes("userStatus")) label = "lc.userStatus()";
    else if (q.includes("submissionList")) label = `lc.submissionList(${v.offset})`;
    else if (q.includes("submissionDetails")) label = `lc.submissionDetail(${v.id})`;
    else if (q.includes("companyTags")) label = `lc.questionTags(${v.s})`;
    else return unhandled(method, url, ` (${q.replace(/\s+/g, " ").slice(0, 60)})`);
    log.push(label);
    const failed = fail(label);
    if (failed) return failed;
    if (label === "lc.userStatus()") {
      return json({
        data: { userStatus: { isSignedIn: script.login === "signedIn", username: script.login === "signedIn" ? "echo" : null, userId: 1 } },
      });
    }
    if (label.startsWith("lc.submissionList")) {
      const offset = Number(v.offset);
      return json({ data: { submissionList: { submissions: script.submissions.slice(offset, offset + 20) } } });
    }
    if (label.startsWith("lc.submissionDetail")) {
      const d = script.details[String(v.id)];
      if (!d) return json({ errors: [{ message: "no such submission" }] });
      return json({
        data: {
          submissionDetails: {
            code: "",
            lang: { name: "python3" },
            question: { questionFrontendId: String(d.problemId), titleSlug: d.slug },
          },
        },
      });
    }
    if (label.startsWith("lc.questionTags")) {
      return json({
        data: {
          question: {
            title: `Title ${v.s}`,
            companyTags: [{ name: "Google" }],
            topicTags: [{ name: "Array" }],
            difficulty: "Easy",
          },
        },
      });
    }
    return json({ errors: [{ message: "unknown query" }] });
  };
}

/** 最小的 chrome.*：监听器收起来给测试触发；别的调用一律空转 */
function fakeChrome() {
  const notified: { wake: (() => void) | null } = { wake: null };
  // 当前标签页：缺省没有（tabs.query 回 []，请求锁的场景都这样跑）；setTab 换它
  const current: { tab: { url: string; title: string } | null } = { tab: null };
  const listeners = new Map<string, ((...a: unknown[]) => unknown)[]>();
  const event = (name: string) => ({
    addListener: (fn: (...a: unknown[]) => unknown) => {
      listeners.set(name, [...(listeners.get(name) ?? []), fn]);
    },
    removeListener: () => {},
  });
  const chrome = {
    runtime: {
      id: "kerno-test",
      onInstalled: event("onInstalled"),
      onStartup: event("onStartup"),
      onConnect: event("onConnect"),
      onMessage: event("onMessage"),
      // tick 的最后一步 notifyPanel 走这里：数它就知道一轮跑完了（panel 那条路不让人 await）
      sendMessage: async () => {
        notified.wake?.();
      },
      getURL: (p: string) => `chrome-extension://kerno-test/${p}`,
    },
    alarms: { create: () => {}, onAlarm: event("onAlarm") },
    tabs: {
      query: async () => (current.tab ? [{ ...current.tab, active: true }] : []),
      onActivated: event("tabs.onActivated"),
      onUpdated: event("tabs.onUpdated"),
      reload: async () => {},
    },
    sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
    contextMenus: { onClicked: event("contextMenus.onClicked"), removeAll: async () => {}, create: () => {} },
    storage: {
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    },
    i18n: { getMessage: () => "", getUILanguage: () => "zh-CN" },
  };
  return { chrome, listeners, notified, current };
}

/**
 * 起一个干净的 background：新的 IndexedDB、新的模块实例（tickGate / 单飞都是模块级的）。
 * `seed` 在 background 模块载入**之前**写本机数据。
 *
 * 两种起点，给且只给一个：
 * - `seed`：库已经是当前版本（openDb 建的），写新键名（`lc:` 下）。
 * - `seedV6`：真机现在的样子 —— 冻结的 v6 库（dbV6.ts）、kv 里是旧键名（`historyBackfill`、`lcCatalog`、
 *   `slugMap`、`lcTopicsDone`……）。写完关掉，再让**真的** openDb 升到 v7（store/migrateV7.ts 搬键），
 *   然后 background 才载入。锁的是「升级之后头几轮发出去的请求」（spec 2026-12-03-kerno-adapters-pipeline §7）。
 */
export async function startBackground(opts: {
  lc: LcScript;
  repo: Record<string, string>;
  /** head = 假仓库现在的 HEAD（写 syncedHead 用：等于它就不重读题库） */
  seed?: (db: KernoDb, head: string) => Promise<void>;
  seedV6?: (db: V6Db, head: string) => Promise<void>;
}): Promise<TickHarness> {
  if ((opts.seed === undefined) === (opts.seedV6 === undefined)) throw new Error("seed / seedV6 给且只给一个");
  vi.resetModules();
  (globalThis as { indexedDB: unknown }).indexedDB = new IDBFactory();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: NOW * 1000 });
  const log: string[] = [];

  // 停顿也记：节奏是请求闸的一部分（≥ 1 秒的才算，0 毫秒的调度不记）
  const fakeSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    if ((ms ?? 0) >= 1000) log.push(`sleep(${ms})`);
    return fakeSetTimeout(fn, ms, ...(rest as []));
  }) as typeof setTimeout;

  const gh = fakeGitHub(opts.repo);
  const lc = fakeLeetCode(opts.lc, log);
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    if (url.startsWith("https://leetcode.com/")) return lc(method, url, body as Parameters<typeof lc>[2]);
    if (url === "https://api.github.com/graphql") {
      log.push("gh.POST graphql");
      return gh.graphql((body as { query: string }).query);
    }
    if (url.startsWith(REPO_BASE)) {
      const path = url.slice(REPO_BASE.length);
      log.push(`gh.${method} ${path}`);
      return gh.handle(method, path, body);
    }
    log.push(`UNHANDLED ${method} ${url}`);
    throw new Error(`测试里不许发真请求：${method} ${url}`);
  });

  const { chrome, listeners, notified, current } = fakeChrome();
  vi.stubGlobal("chrome", chrome);
  // index.ts 顶层 self.addEventListener("online", …)：收起来，fire("online") 用
  vi.stubGlobal("self", {
    addEventListener: (type: string, fn: (...a: unknown[]) => unknown) => {
      listeners.set(`self.${type}`, [...(listeners.get(`self.${type}`) ?? []), fn]);
    },
  });
  // 后台的日志只是噪音
  vi.spyOn(console, "log").mockImplementation(() => {});

  // 连接相关的三个键 v6 / v7 同名（不归 LeetCode），两种起点都这样写
  const connection: Array<[string, unknown]> = [
    ["tokens", { accessToken: "gho_test", expiresAt: NOW + 86_400 * 365, refreshToken: "ghr_test", refreshExpiresAt: NOW + 86_400 * 365 }],
    ["repo", { owner: OWNER, repo: REPO, branch: "main" }],
    ["writerId", "w-test"],
  ];
  const { openDb, setKv } = await import("../../src/store/db.js");
  if (opts.seedV6) {
    const v6 = await openV6();
    for (const [k, v] of connection) await putKvV6(v6, k, v);
    await opts.seedV6(v6, gh.head());
    v6.close();
  }
  // seedV6 时这一步就是 v6 → v7 的真升级
  const db = await openDb();
  if (opts.seed) {
    for (const [k, v] of connection) await setKv(db, k, v);
    await opts.seed(db, gh.head());
  }

  await import("../../src/background/index.js");

  const send = (msg: unknown, sender: { id?: string; url?: string }) =>
    new Promise<unknown>((resolve) => {
      for (const fn of listeners.get("onMessage") ?? []) fn(msg, sender, resolve);
    });
  const internal = { id: "kerno-test" };

  /** 等 p 落定：真的 setImmediate 让 IndexedDB 跑，假的计时器只在有停顿挂着时往前拨 */
  async function settle<T>(p: Promise<T>): Promise<T> {
    let done = false;
    p.then(
      () => (done = true),
      () => (done = true),
    );
    for (let i = 0; i < 200_000 && !done; i++) {
      await new Promise((r) => setImmediate(r));
      if (!done && vi.getTimerCount() > 0) await vi.advanceTimersToNextTimerAsync();
    }
    if (!done) throw new Error("tick 没跑完");
    return p;
  }

  /**
   * 一直跑到没事可做：连续 QUIET 轮 setImmediate 里没有计时器挂着、日志也没长。
   * 用在两处：connect 的那一轮是 fire-and-forget（router 先回话，tick 在后面跑），
   * 只能等它跑空；每次 fire 之后再跑一遍，确认没有漏在回应之后的请求。
   */
  const QUIET = 50;
  async function drain(): Promise<void> {
    let quiet = 0;
    for (let i = 0; i < 200_000; i++) {
      const before = log.length;
      await new Promise((r) => setImmediate(r));
      if (vi.getTimerCount() > 0) {
        await vi.advanceTimersToNextTimerAsync();
        quiet = 0;
        continue;
      }
      quiet = log.length === before ? quiet + 1 : 0;
      if (quiet >= QUIET) return;
    }
    throw new Error("后台一直停不下来");
  }

  /** 触发并等这一轮的结局（不含收尾检查） */
  async function trigger(kind: Trigger): Promise<unknown> {
    // 起跑这一轮，再发一条 retry 并进**正在跑的那一轮**（tickGate 单飞：run 返回 running），
    // 借它的回应拿到这一轮的结局（含抛错）。alarm / startup / online 自己不回应、不让人 await。
    // 三个监听器都是同步调 tick(...)，所以发 retry 时那一轮一定已经在跑了。
    const merge = (listener: string, ...args: unknown[]) => {
      const fns = listeners.get(listener) ?? [];
      if (fns.length === 0) throw new Error(`index.ts 没注册 ${listener}`);
      for (const fn of fns) fn(...args);
      return settle(send({ v: 1, type: "retry" }, internal));
    };
    if (kind === "alarm") return merge("onAlarm", { name: "kerno-heartbeat" });
    if (kind === "startup") return merge("onStartup");
    if (kind === "online") return merge("self.online", new Event("online"));
    if (kind === "panel") {
      // getState 不等 tick（router）：等 tickBody 最后那一声 notifyPanel
      const done = new Promise<void>((r) => (notified.wake = r));
      const state = send({ v: 1, type: "getState", refresh: true }, internal);
      await settle(done);
      notified.wake = null;
      return settle(state);
    }
    if (kind === "lcSubmissionObserved") {
      return settle(send({ v: 1, type: "lcSubmissionObserved" }, { url: "https://leetcode.com/problems/two-sum/" }));
    }
    if (kind === "connect") {
      // connect 先回话，然后 void flushNow + void tick("connect")（index.ts routerDeps.connect）：
      // 没有可 await 的东西，只能跑到后台安静下来
      const r = await settle(send({ v: 1, type: "connect" }, internal));
      await drain();
      return r;
    }
    return settle(send({ v: 1, type: "retry" }, internal));
  }

  return {
    log,
    db,
    advance(seconds) {
      vi.setSystemTime(Date.now() + seconds * 1000);
    },
    repoFiles: () => gh.files(),
    async post(msg) {
      const p = send(msg, internal);
      let done = false;
      void p.then(() => (done = true));
      for (let i = 0; i < 200_000 && !done; i++) await new Promise((r) => setImmediate(r));
      if (!done) throw new Error("消息没回应（不拨计时器）");
      return p;
    },
    drain,
    async setTab(tab) {
      current.tab = tab;
      for (const fn of listeners.get("tabs.onActivated") ?? []) fn({ tabId: 1, windowId: 1 });
      await drain();
    },
    async message(msg) {
      const r = await settle(send(msg, internal));
      await drain();
      return r;
    },
    async fire(kind) {
      const r = await trigger(kind);
      // 收尾：回应之后再跑到安静，日志不许再长 —— fire-and-forget 的请求也逃不掉
      const n = log.length;
      await drain();
      if (log.length !== n) throw new Error(`fire("${kind}") 回应之后还有请求：${log.slice(n).join(" | ")}`);
      return r;
    },
  };
}

export function stopBackground(): void {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}
