import { describe, expect, it, vi } from "vitest";
import { startRemotePolling, type PollHost } from "../../src/panel/poll.js";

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
