import { describe, expect, it } from "vitest";
import { makeTickGate, type GateSource } from "../../src/background/tickGate.js";
import { leetcode } from "../../src/platforms/leetcode/index.js";

const clock = (start = 1000) => {
  let t = start;
  return { now: () => t, advance: (s: number) => (t += s) };
};

/** LeetCode：60 秒、交题绕过（index.ts 就是这样从注册表配的） */
const LC: GateSource = { platform: "leetcode", minGap: 60, urgentReasons: leetcode.urgentReasons ?? [] };

describe("tick 的闸 —— 同一时刻只跑一轮，每个来源有最小间隔", () => {
  it("正在跑的时候再来 → 并进正在跑的那一轮，不另起", async () => {
    const c = clock();
    const gate = makeTickGate(c.now, [LC]);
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
    const gate = makeTickGate(c.now, [LC]);
    let runs = 0;
    await gate.run("panel", async () => void runs++);
    await gate.run("panel", async () => void runs++);
    expect(runs).toBe(2);
  });

  it("间隔不到 60 秒 → 这一轮 LeetCode **不采集**（其余照跑）", async () => {
    const c = clock();
    const gate = makeTickGate(c.now, [LC]);
    const seen: boolean[] = [];
    await gate.run("panel", async (capture) => void seen.push(capture.has("leetcode")));
    c.advance(30);
    await gate.run("panel", async (capture) => void seen.push(capture.has("leetcode")));
    c.advance(31);
    await gate.run("panel", async (capture) => void seen.push(capture.has("leetcode")));
    expect(seen).toEqual([true, false, true]);
  });

  it("刚交过题（lcSubmissionObserved）/ 点了重试 / 刚连上 → 不受间隔限制", async () => {
    const c = clock();
    const gate = makeTickGate(c.now, [LC]);
    const seen: boolean[] = [];
    await gate.run("panel", async (capture) => void seen.push(capture.has("leetcode")));
    for (const reason of ["lcSubmissionObserved", "retry", "connect"]) {
      c.advance(5);
      await gate.run(reason, async (capture) => void seen.push(capture.has("leetcode")));
    }
    expect(seen).toEqual([true, true, true, true]);
  });

  it("LeetCode 的 urgentReasons 就是 lcSubmissionObserved（来自适配器声明）", () => {
    expect(leetcode.urgentReasons).toEqual(["lcSubmissionObserved"]);
  });

  it("alarm / online / panel / startup 都**不**绕过 60 秒", async () => {
    for (const reason of ["alarm", "online", "panel", "startup"]) {
      const c = clock();
      const gate = makeTickGate(c.now, [LC]);
      await gate.run("panel", async () => {});
      c.advance(59);
      let got: boolean | null = null;
      await gate.run(reason, async (capture) => void (got = capture.has("leetcode")));
      expect([reason, got]).toEqual([reason, false]);
    }
  });

  // startup 过了闸就记一次「刚采过」—— 哪怕 LeetCode 的 capture job 在 startup 不跑（今天就是这样，场景 12 锁着）
  it("startup 也占掉 60 秒：10 秒后的 alarm 过不了闸", async () => {
    const c = clock();
    const gate = makeTickGate(c.now, [LC]);
    const seen: boolean[] = [];
    await gate.run("startup", async (capture) => void seen.push(capture.has("leetcode")));
    c.advance(10);
    await gate.run("alarm", async (capture) => void seen.push(capture.has("leetcode")));
    expect(seen).toEqual([true, false]);
  });

  it("每个来源各算各的间隔、各认各的 urgentReasons", async () => {
    const c = clock();
    const other: GateSource = { platform: "x", minGap: 300, urgentReasons: ["xPing"] };
    const gate = makeTickGate(c.now, [LC, other]);
    const seen: string[][] = [];
    const body = async (capture: ReadonlySet<string>) => void seen.push([...capture].sort());
    await gate.run("alarm", body);
    c.advance(61);
    await gate.run("alarm", body); // LeetCode 过了 60 秒，x 没过 300 秒
    c.advance(1);
    await gate.run("xPing", body); // 只有 x 认这个
    c.advance(1);
    await gate.run("lcSubmissionObserved", body); // 只有 LeetCode 认这个
    expect(seen).toEqual([["leetcode", "x"], ["leetcode"], ["x"], ["leetcode"]]);
  });

  it("body 抛了 → 闸照样放开，下一轮能跑", async () => {
    const c = clock();
    const gate = makeTickGate(c.now, [LC]);
    await expect(gate.run("panel", async () => { throw new Error("x"); })).rejects.toThrow("x");
    let ran = false;
    await gate.run("panel", async () => void (ran = true));
    expect(ran).toBe(true);
  });
});
