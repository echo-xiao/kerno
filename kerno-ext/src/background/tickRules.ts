// src/background/tickRules.ts
//
// 心跳里两件打 LeetCode 的后台活（标签回填、回溯）什么时候能做。抽成纯函数为了能测
// （记忆 never-risk-rate-limits：请求闸要有测试）。

export interface TickFacts {
  /** "alarm" = 定时心跳；开面板、发消息等别的原因都不做后台回填 */
  reason: string;
  /** 这一轮过了采集间隔闸 */
  capture: boolean;
  legacy: boolean;
  lcOn: boolean;
  loginState: string | null;
}

/** 标签回填（公司 + 题型 + 难度，一轮 ≤ 40 个请求）：只在定时心跳、过了间隔闸、没登出时 */
export function lcTagsBackfillAllowed(f: TickFacts): boolean {
  return f.reason === "alarm" && f.capture && !f.legacy && f.lcOn && f.loginState !== "signedOut";
}

/** 回溯（一页）：另外要求这一轮标签回填没问过 LeetCode —— 两件事不叠在一起打 */
export function historyBackfillAllowed(f: TickFacts & { lcTagsAsked: number }): boolean {
  return f.reason === "alarm" && f.capture && !f.legacy && f.lcOn && f.lcTagsAsked === 0 && f.loginState === "ok";
}
