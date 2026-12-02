import { describe, expect, it } from "vitest";
import { makeTickGate } from "../../src/background/tickGate.js";

const clock = (start = 1000) => {
  let t = start;
  return { now: () => t, advance: (s: number) => (t += s) };
};

describe("tick 的闸 —— 同一时刻只跑一轮，采集有最小间隔", () => {
  it("正在跑的时候再来 → 并进正在跑的那一轮，不另起", async () => {
    const c = clock();
    const gate = makeTickGate(c.now, 60);
    let runs = 0;
    let release!: () => void;
    const body = () => {
      runs++;
      return new Promise<void>((r) => (release = r));
    };
    const a = gate.run("panel", body);
    const b = gate.run("alarm", body);
    expect(runs).toBe(1);
    release();
    await Promise.all([a, b]);
  });

  it("跑完之后再来 → 能再跑", async () => {
    const c = clock();
    const gate = makeTickGate(c.now, 60);
    let runs = 0;
    await gate.run("panel", async () => void runs++);
    await gate.run("panel", async () => void runs++);
    expect(runs).toBe(2);
  });

  it("间隔不到 60 秒 → 这一轮**不采集**（其余照跑）", async () => {
    const c = clock();
    const gate = makeTickGate(c.now, 60);
    const seen: boolean[] = [];
    await gate.run("panel", async (capture) => void seen.push(capture));
    c.advance(30);
    await gate.run("panel", async (capture) => void seen.push(capture));
    c.advance(31);
    await gate.run("panel", async (capture) => void seen.push(capture));
    expect(seen).toEqual([true, false, true]);
  });

  it("刚交过题（lcSubmissionObserved）/ 点了重试 → 不受间隔限制", async () => {
    const c = clock();
    const gate = makeTickGate(c.now, 60);
    const seen: boolean[] = [];
    await gate.run("panel", async (capture) => void seen.push(capture));
    c.advance(5);
    await gate.run("lcSubmissionObserved", async (capture) => void seen.push(capture));
    c.advance(5);
    await gate.run("retry", async (capture) => void seen.push(capture));
    expect(seen).toEqual([true, true, true]);
  });

  it("body 抛了 → 闸照样放开，下一轮能跑", async () => {
    const c = clock();
    const gate = makeTickGate(c.now, 60);
    await expect(gate.run("panel", async () => { throw new Error("x"); })).rejects.toThrow("x");
    let ran = false;
    await gate.run("panel", async () => void (ran = true));
    expect(ran).toBe(true);
  });
});
