import { describe, expect, it, vi } from "vitest";
import { runSources, type SourceRun } from "../../src/background/runSources.js";
import { BudgetExceeded, type SourceHost } from "../../src/platforms/host.js";
import type { AdapterJob, JobFacts, PlatformAdapter } from "../../src/platforms/types.js";

/**
 * 心跳里的来源 job 调度器（spec 2026-12-03-kerno-adapters-pipeline §6）。
 * 这里用假适配器测调度本身；LeetCode 四个 job 的条件在 tests/platforms/leetcode/jobs.test.ts，
 * 整轮的请求序列在 tests/platforms/requestLock.test.ts。
 */

/** 只有 kv 和 fetch 是调度器碰的；其余口子调到就抛（调度器不该碰） */
function fakeHost(kv: Record<string, unknown> = {}, log: string[] = []): SourceHost {
  const no = () => {
    throw new Error("调度器不该碰这个口子");
  };
  return {
    now: () => 1000,
    sleep: async () => {},
    kv: { get: async <T>(k: string) => (kv[k] ?? null) as T | null, put: async (k, v) => void (kv[k] = v) },
    coreKv: { get: no },
    library: no,
    putLibrary: no,
    readMeta: no,
    intake: no,
    submissions: { knownIds: no },
    fetch: (async (url: RequestInfo | URL) => {
      log.push(`fetch ${String(url)}`);
      return new Response("{}");
    }) as typeof fetch,
  };
}

type JobSpec = Partial<AdapterJob> & { name: string; calls?: number };

/** 一个 job：跑起来发 `calls` 个请求，记下它看到的 facts */
function job(spec: JobSpec, ran: string[], seen: Record<string, JobFacts> = {}): AdapterJob {
  return {
    alarmOnly: false,
    maxRequests: null,
    allowed: () => true,
    async run(host, f) {
      ran.push(spec.name);
      seen[spec.name] = structuredClone(f);
      for (let i = 0; i < (spec.calls ?? 0); i++) await host.fetch(`https://x/${spec.name}/${i}`);
      return { requests: spec.calls ?? 0 };
    },
    ...spec,
  };
}

function source(jobs: AdapterJob[], over: Partial<SourceRun> & { platform?: string } = {}) {
  const log: string[] = [];
  const kv: Record<string, unknown> = {};
  const host = fakeHost(kv, log);
  const adapter: PlatformAdapter = {
    platform: over.platform ?? "src",
    displayName: "Src",
    kvPrefix: "src:",
    match: () => null,
    cardIdFor: () => null,
    jobs,
  };
  const built = vi.fn(async () => host);
  const run: SourceRun = { adapter, enabled: true, capture: true, local: host, host: built, ...over };
  return { run, log, kv, built };
}

describe("runSources：每个来源按声明顺序跑 job", () => {
  it("顺序 = 声明顺序；allowed 为 false 的跳过", async () => {
    const ran: string[] = [];
    const s = source([job({ name: "a" }, ran), job({ name: "b", allowed: () => false }, ran), job({ name: "c" }, ran)]);
    expect(await runSources([s.run], { reason: "alarm", legacy: false })).toEqual([]);
    expect(ran).toEqual(["a", "c"]);
  });

  it("earlier：前面的 job 有请求 → 后面写着「前面 0 请求才跑」的 job 不跑（tags 问过就不翻历史）", async () => {
    const ran: string[] = [];
    const later = (name: string) =>
      job({ name, allowed: (f) => (f.earlier.tags?.requests ?? 0) === 0 }, ran);
    const busy = source([job({ name: "tags", calls: 2 }, ran), later("history")]);
    await runSources([busy.run], { reason: "alarm", legacy: false });
    expect(ran).toEqual(["tags"]);

    ran.length = 0;
    const idle = source([job({ name: "tags", calls: 0 }, ran), later("history")]);
    await runSources([idle.run], { reason: "alarm", legacy: false });
    expect(ran).toEqual(["tags", "history"]);
  });

  it("alarmOnly 的 job 只在 alarm 跑", async () => {
    const ran: string[] = [];
    const jobs = [job({ name: "always" }, ran), job({ name: "alarmy", alarmOnly: true }, ran)];
    for (const reason of ["panel", "online", "startup", "lcSubmissionObserved", "retry", "connect"]) {
      ran.length = 0;
      await runSources([source(jobs).run], { reason, legacy: false });
      expect([reason, ran]).toEqual([reason, ["always"]]);
    }
    ran.length = 0;
    await runSources([source(jobs).run], { reason: "alarm", legacy: false });
    expect(ran).toEqual(["always", "alarmy"]);
  });

  it("facts：reason / capture / legacy / enabled 照给；loginState 先读来源 kv，前面 job 的结果会更新它", async () => {
    const ran: string[] = [];
    const seen: Record<string, JobFacts> = {};
    const first: AdapterJob = { ...job({ name: "capture" }, ran, seen), run: async () => ({ requests: 1, loginState: "signedOut" }) };
    const s = source([job({ name: "before" }, ran, seen), first, job({ name: "after" }, ran, seen)], {
      enabled: false,
      capture: false,
    });
    s.kv.loginState = "ok";
    await runSources([s.run], { reason: "panel", legacy: true });
    expect(seen.before).toEqual({ reason: "panel", capture: false, legacy: true, enabled: false, loginState: "ok", earlier: {} });
    expect(seen.after).toMatchObject({ loginState: "signedOut", earlier: { before: { requests: 0 }, capture: { requests: 1, loginState: "signedOut" } } });
  });

  it("host 按需建：一个 job 都不跑就不建（原来每一步要跑才取 writerId 等）；跑几个都只建一次", async () => {
    const ran: string[] = [];
    const none = source([job({ name: "a", allowed: () => false }, ran)]);
    await runSources([none.run], { reason: "alarm", legacy: false });
    expect(none.built).not.toHaveBeenCalled();
    const two = source([job({ name: "a" }, ran), job({ name: "b" }, ran)]);
    await runSources([two.run], { reason: "alarm", legacy: false });
    expect(two.built).toHaveBeenCalledTimes(1);
  });
});

describe("maxRequests：调度器给 job 的 fetch 包一层计数", () => {
  it("超了 → 第 N+1 个请求**发出去之前**抛 BudgetExceeded、本 job 停、记一行日志；不重试，本来源后面的 job 也不跑", async () => {
    const ran: string[] = [];
    const s = source([job({ name: "greedy", calls: 5, maxRequests: 3 }, ran), job({ name: "next" }, ran)]);
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const errors = await runSources([s.run], { reason: "alarm", legacy: false });
    const lines = out.mock.calls.map((c) => c.join(" "));
    out.mockRestore();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(BudgetExceeded);
    expect(s.log).toEqual(["fetch https://x/greedy/0", "fetch https://x/greedy/1", "fetch https://x/greedy/2"]);
    expect(ran).toEqual(["greedy"]);
    expect(lines.filter((l) => l.includes("预算"))).toHaveLength(1);
    expect(lines.find((l) => l.includes("预算"))).toContain("src.greedy");
  });

  it("正好用满不算超", async () => {
    const ran: string[] = [];
    const s = source([job({ name: "exact", calls: 3, maxRequests: 3 }, ran), job({ name: "next" }, ran)]);
    await runSources([s.run], { reason: "alarm", legacy: false });
    expect(s.log).toHaveLength(3);
    expect(ran).toEqual(["exact", "next"]);
  });

  it("null = 不设上限（job 自己有上限）", async () => {
    const ran: string[] = [];
    const s = source([job({ name: "free", calls: 50, maxRequests: null }, ran)]);
    await runSources([s.run], { reason: "alarm", legacy: false });
    expect(s.log).toHaveLength(50);
  });

  it("每个 job 各算各的预算", async () => {
    const ran: string[] = [];
    const s = source([job({ name: "a", calls: 2, maxRequests: 2 }, ran), job({ name: "b", calls: 2, maxRequests: 2 }, ran)]);
    await runSources([s.run], { reason: "alarm", legacy: false });
    expect(s.log).toHaveLength(4);
    expect(ran).toEqual(["a", "b"]);
  });

  it("BudgetExceeded 带上是哪个 job、上限多少", () => {
    const e = new BudgetExceeded("leetcode.tags", 20);
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toContain("leetcode.tags");
    expect(e.message).toContain("20");
  });
});

describe("一个来源抛错", () => {
  it("它剩下的 job 跳过；别的来源照跑；runSources 本身不抛、把错交回去（tickBody 跑完核心和 flush 再抛）", async () => {
    const ran: string[] = [];
    const boom: AdapterJob = { ...job({ name: "capture" }, ran), run: async () => { ran.push("capture"); throw new Error("LC HTTP 429"); } };
    const lc = source([boom, job({ name: "tags" }, ran), job({ name: "history" }, ran)], { platform: "leetcode" });
    const other = source([job({ name: "other" }, ran)], { platform: "other" });
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const errors = await runSources([lc.run, other.run], { reason: "alarm", legacy: false });
    expect(errors.map(String)).toEqual(["Error: LC HTTP 429"]);
    const lines = out.mock.calls.map((c) => c.join(" "));
    out.mockRestore();
    expect(ran).toEqual(["capture", "other"]);
    expect(lines.some((l) => l.includes("leetcode.capture") && l.includes("LC HTTP 429"))).toBe(true);
  });

  it("建 host 抛错也一样：本来源停，不往外抛，错交回去", async () => {
    const ran: string[] = [];
    const s = source([job({ name: "a" }, ran)], { host: async () => { throw new Error("idb"); } });
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const errors = await runSources([s.run], { reason: "alarm", legacy: false });
    out.mockRestore();
    expect(errors.map(String)).toEqual(["Error: idb"]);
    expect(ran).toEqual([]);
  });
});

describe("来源列表从注册表生成（闸和调度器同一份）", () => {
  it("有 job 的适配器才进来源列表；现在只有 LeetCode", async () => {
    const { jobSources, gateSources } = await import("../../src/background/runSources.js");
    const { ADAPTERS } = await import("../../src/platforms/registry.js");
    const { leetcode } = await import("../../src/platforms/leetcode/index.js");
    expect(jobSources(ADAPTERS)).toEqual([leetcode]);
    expect(gateSources(ADAPTERS, 60)).toEqual([
      { platform: "leetcode", minGap: 60, urgentReasons: ["lcSubmissionObserved"] },
    ]);
  });

  it("适配器的 enabled(host)：LeetCode 读自己的 `enabled`（host 加前缀）；没写过 = 开着", async () => {
    const { leetcode } = await import("../../src/platforms/leetcode/index.js");
    expect(await leetcode.enabled!(fakeHost({}))).toBe(true);
    expect(await leetcode.enabled!(fakeHost({ enabled: false }))).toBe(false);
  });
});
