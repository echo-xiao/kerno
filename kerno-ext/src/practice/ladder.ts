/**
 * 间隔阶梯的刻度盘和三条约束。
 *
 * **刻度盘**（有哪些档可选）和**梯子**（当前选了哪几档）是两件事 —— 2A 的占位件
 * 把两者混成一个数组，于是每一档都显示为选中。
 */
export const LADDER_STEPS = [1, 2, 3, 5, 7, 10, 14, 21, 30, 45, 60, 90] as const;

/**
 * 稿子第 2245 行。三条约束各有理由，不是随手定的数：
 *
 * - 档数 3–6：少于 3 档不成阶梯，多于 6 档记不住也没收益
 * - 首档 ≤ 3 天：第一次复习必须快，否则起不到巩固作用
 * - 末档 ≥ 30 天：拉不到长期的话，和固定间隔就没区别了
 */
export const MIN_STEPS = 3;
export const MAX_STEPS = 6;
export const FIRST_MAX = 3;
export const LAST_MIN = 30;

export function ladderOK(n: number[]): boolean {
  if (n.length < MIN_STEPS || n.length > MAX_STEPS) return false;
  // 长度过了关就一定有首末两项，但还是用 ?? 兜着 —— 这个函数被用在
  // 「点下去之后会怎样」的判据上，它抛异常等于整排药丸渲染不出来。
  return (n[0] ?? Infinity) <= FIRST_MAX && (n[n.length - 1] ?? 0) >= LAST_MIN;
}

/**
 * 在不在梯子里，点一下换一边。
 *
 * 加进去要**排序**而不是追加：梯子的顺序就是它的语义（第 n 次复习用第 n 档），
 * 追加到末尾会让「末档 ≥ 30」这条约束判在一个不是末档的数上。
 * 不改原数组 —— 调用方要拿结果和当前规则比。
 */
export function toggleStep(ladder: number[], days: number): number[] {
  return ladder.includes(days)
    ? ladder.filter((d) => d !== days)
    : [...ladder, days].sort((a, b) => a - b);
}

export interface StepState {
  days: number;
  on: boolean;
  /**
   * 点下去会得到一条不合法的梯子 → 这一档**直接禁掉**。
   *
   * 判据是「点下去之后那条梯子」，不是「现在这条」—— 稿子第 2241 行：
   * 「违反的档位直接 disabled，而不是点了没反应」。
   */
  disabled: boolean;
}

export function stepStates(ladder: number[]): StepState[] {
  return LADDER_STEPS.map((days) => ({
    days,
    on: ladder.includes(days),
    disabled: !ladderOK(toggleStep(ladder, days)),
  }));
}
