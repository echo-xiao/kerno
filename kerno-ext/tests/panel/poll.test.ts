import { describe, expect, it, vi } from "vitest";
import { makeAuthPoller, makeRepoLister, startRemotePolling, type PollHost } from "../../src/panel/poll.js";

function fakeHost(hidden = false) {
  let isHidden = hidden;
  const listeners: Array<() => void> = [];
  const timers = new Map<number, () => void>();
  let nextId = 1;
  const host: PollHost = {
    hidden: () => isHidden,
    on: (_type, fn) => listeners.push(fn),
    setInterval: (fn) => {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearInterval: (id) => timers.delete(id),
  };
  return {
    host,
    /** 把可见性切成另一个样，并派发 visibilitychange */
    flip: (to: boolean) => {
      isHidden = to;
      listeners.forEach((f) => f());
    },
    /** 让所有在跑的表各响一次 */
    fire: () => timers.forEach((f) => f()),
    running: () => timers.size,
  };
}

describe("面板只负责计时", () => {
  it("可见 → 表在跑，每一下发一条", () => {
    const f = fakeHost(false);
    const tick = vi.fn();
    startRemotePolling(f.host, tick, 5000);
    expect(f.running()).toBe(1);
    f.fire();
    f.fire();
    expect(tick).toHaveBeenCalledTimes(2);
  });

  it("一开始就 hidden → 表不起（切到别的窗口时打开侧栏）", () => {
    const f = fakeHost(true);
    startRemotePolling(f.host, vi.fn(), 5000);
    expect(f.running()).toBe(0);
  });

  it("变 hidden → 停表，不再发", () => {
    const f = fakeHost(false);
    const tick = vi.fn();
    startRemotePolling(f.host, tick, 5000);
    f.flip(true);
    expect(f.running()).toBe(0);
    f.fire();
    expect(tick).not.toHaveBeenCalled();
  });

  it("**回到可见 → 立刻问一次，不等下一个 5 秒**", () => {
    const f = fakeHost(true);
    const tick = vi.fn();
    startRemotePolling(f.host, tick, 5000);
    f.flip(false);
    expect(tick).toHaveBeenCalledTimes(1); // 立刻那一次
    expect(f.running()).toBe(1);
  });

  it("反复切不会攒下两张表", () => {
    const f = fakeHost(false);
    startRemotePolling(f.host, vi.fn(), 5000);
    f.flip(true);
    f.flip(false);
    f.flip(false); // 同一个状态再来一次
    expect(f.running()).toBe(1);
  });
});

describe("授权轮询：面板计时，后台发请求（spec §3.2）", () => {
  const timers = () => {
    const live = new Map<number, { fn: () => void; ms: number }>();
    let id = 1;
    return {
      host: {
        setInterval: (fn: () => void, ms: number) => {
          live.set(id, { fn, ms });
          return id++;
        },
        clearInterval: (n: number) => void live.delete(n),
      },
      live,
      fire: () => live.forEach((t) => t.fn()),
    };
  };
  const auth = (interval: number, error: string | null = null) =>
    ({ kind: "authorizing", userCode: "C", verificationUri: "u", expiresAt: 9, interval, error }) as never;
  const other = { kind: "needsAuth", reason: "never" } as never;

  it("侧栏打开时已经在授权中 → 立刻问一次，再按 interval 起表", () => {
    const t = timers();
    const tick = vi.fn();
    const p = makeAuthPoller(t.host, tick);
    p.sync(auth(5));
    expect(tick).toHaveBeenCalledTimes(1);
    expect([...t.live.values()].map((x) => x.ms)).toEqual([5000]);
  });

  it("面板开着时才进入授权中（刚点了连接）→ 不立刻问（码刚发，问太快 GitHub 回 slow_down）", () => {
    const t = timers();
    const tick = vi.fn();
    const p = makeAuthPoller(t.host, tick);
    p.sync(other);
    p.sync(auth(5));
    expect(tick).not.toHaveBeenCalled();
    expect(t.live.size).toBe(1);
  });

  it("同一个 interval 反复重画 → 不攒第二张表", () => {
    const t = timers();
    const p = makeAuthPoller(t.host, vi.fn());
    p.sync(auth(5));
    p.sync(auth(5));
    p.sync(auth(5));
    expect(t.live.size).toBe(1);
  });

  it("slow_down 之后 interval 变了 → 按新的重新起表", () => {
    const t = timers();
    const p = makeAuthPoller(t.host, vi.fn());
    p.sync(auth(5));
    p.sync(auth(10));
    expect([...t.live.values()].map((x) => x.ms)).toEqual([10000]);
  });

  it("离开授权中（成功 / 取消）或者码出错了 → 停表", () => {
    for (const next of [other, auth(5, "expired")]) {
      const t = timers();
      const p = makeAuthPoller(t.host, vi.fn());
      p.sync(auth(5));
      p.sync(next);
      expect(t.live.size).toBe(0);
    }
  });
});

describe("选仓库那一屏：没列过就列一次", () => {
  const needsRepo = (repos: unknown, listError: string | null = null) =>
    ({ kind: "needsRepo", repos, listError }) as never;

  it("repos 为 null 且没有错 → 发一次 listRepos；重画多少次都只发一次", () => {
    const list = vi.fn();
    const l = makeRepoLister(list);
    l.sync(needsRepo(null));
    l.sync(needsRepo(null));
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("列过了 / 列失败了 → 不自己再发（失败要人点「重试」）", () => {
    const list = vi.fn();
    const l = makeRepoLister(list);
    l.sync(needsRepo([]));
    l.sync(needsRepo(null, "断网"));
    expect(list).not.toHaveBeenCalled();
  });

  it("列完之后列表又没了（worker 被杀、内存缓存丢了）→ 再列一次，不卡在「正在列」", () => {
    const list = vi.fn();
    const l = makeRepoLister(list);
    l.sync(needsRepo(null));
    l.sync(needsRepo([]));
    l.sync(needsRepo(null));
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("离开再回来（比如「换一个仓库」）→ 再列一次", () => {
    const list = vi.fn();
    const l = makeRepoLister(list);
    l.sync(needsRepo(null));
    l.sync({ kind: "failed" } as never);
    l.sync(needsRepo(null));
    expect(list).toHaveBeenCalledTimes(2);
  });
});
