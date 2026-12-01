import { describe, expect, it } from "vitest";
import { LADDER_STEPS, ladderOK, stepStates, toggleStep } from "../../src/practice/ladder.js";

const DEFAULT = [1, 3, 7, 14, 30, 60];

describe("梯子合不合法", () => {
  it("默认那条是合法的", () => expect(ladderOK(DEFAULT)).toBe(true));

  it("至少 3 档，上不封顶", () => {
    expect(ladderOK([1, 30])).toBe(false);
    expect(ladderOK([1, 3, 30])).toBe(true);
    expect(ladderOK([1, 2, 3, 5, 7, 30])).toBe(true);
    // 「最多 6 档」那条去掉了：稿子的默认梯子正好 6 档，留着上限会让
    // 设置页一打开就有一半刻度点不动（真机上看到的是「其他天数都没了」）。
    expect(ladderOK([1, 2, 3, 5, 7, 10, 30])).toBe(true);
    expect(ladderOK([...LADDER_STEPS])).toBe(true);
  });

  it("首档 ≤ 3 天 —— 第一次复习必须快", () => {
    expect(ladderOK([5, 7, 30])).toBe(false);
  });

  it("末档 ≥ 30 天 —— 拉不到长期就和固定间隔没区别", () => {
    expect(ladderOK([1, 3, 21])).toBe(false);
  });

  it("空梯子不合法，而且不抛", () => {
    expect(ladderOK([])).toBe(false);
  });
});

describe("拧一档", () => {
  it("加进去是排好序的，不是追加到末尾", () => {
    expect(toggleStep([1, 7, 30], 3)).toEqual([1, 3, 7, 30]);
  });

  it("已经在里面的是移除", () => {
    expect(toggleStep([1, 3, 30], 3)).toEqual([1, 30]);
  });

  it("不改原数组 —— 调用方拿它和当前规则比，比之前被改了就比不出来了", () => {
    const l = [1, 3, 30];
    toggleStep(l, 7);
    expect(l).toEqual([1, 3, 30]);
  });
});

describe("每一档点不点得动", () => {
  const at = (ladder: number[], days: number) => stepStates(ladder).find((s) => s.days === days)!;

  it("刻度盘 12 档一个不少、顺序不变", () => {
    expect(stepStates(DEFAULT).map((s) => s.days)).toEqual([...LADDER_STEPS]);
  });

  it("只剩三档时一个都移不掉，但别的档都能加", () => {
    const l = [1, 3, 30];
    expect(at(l, 1).disabled).toBe(true);
    expect(at(l, 3).disabled).toBe(true);
    expect(at(l, 30).disabled).toBe(true);
    expect(stepStates(l).filter((s) => !s.on).every((s) => !s.disabled)).toBe(true);
  });

  it("默认那条梯子上 12 档**全都点得动** —— 这是真机上报回来的那条", () => {
    // 稿子的默认梯子正好 6 档。上限还在的时候，没选中的 6 档全是死的，
    // 屏幕上看起来就是「其他天数都没了」。
    expect(stepStates(DEFAULT).every((s) => !s.disabled)).toBe(true);
  });

  it("末档仍然守得住：移掉它会让梯子拉不到 30 天时点不动", () => {
    const l = [1, 2, 3, 5, 7, 30];
    expect(at(l, 30).disabled).toBe(true);
    expect(at(l, 1).disabled).toBe(false);
    // 但别的档现在加得进来了
    expect(at(l, 90).disabled).toBe(false);
  });

  it("判据是点下去之后那条梯子，不是「首档不许动」", () => {
    // 移掉 1 之后首档是 3，3 ≤ 3 仍然合法 —— 所以它可移
    expect(at(DEFAULT, 1).disabled).toBe(false);
  });

  it("按下的是传进来那条梯子", () => {
    expect(at(DEFAULT, 7).on).toBe(true);
    expect(at(DEFAULT, 21).on).toBe(false);
  });

  it("梯子里有刻度盘上没有的档（旧规则存过）：不崩，那一档照常按下别的档", () => {
    // 规格没规定 intervals 必须落在刻度盘上。真出现了也只是刻度盘上少一个按钮，
    // 不该让整个设置页白屏。
    const states = stepStates([1, 4, 30]);
    expect(states).toHaveLength(LADDER_STEPS.length);
    expect(states.find((s) => s.days === 1)!.on).toBe(true);
  });
});
