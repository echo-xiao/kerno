import { STATE_CHANGED } from "../domain/messages.js";

export interface NotifyApi {
  sendMessage(message: unknown): Promise<unknown>;
}

/**
 * 告诉面板「状态变了，自己来拉一次」。
 *
 * 为什么要有这条路：面板只在**打开时**和**发完一条消息后**拉状态，而 `getState`
 * 不等 tick（第一帧不能被网络挡住）。于是 tick 里发生的一切 —— 采集到新 AC、
 * 题库刷新、公司标签回填补了 40 道 —— 在界面上都要等下一次打开才看得见。
 * 实测就撞上了：回填明明在跑，公司那行的「还剩 N 题」一直不出现。
 *
 * 推的是「变了」这个事实，不是状态本身：状态由 `getState` 一处产出（数据流 §4.3），
 * 广播里再塞一份就会有两个产地。
 *
 * 面板没开着时 `sendMessage` 会拒绝（没有接收端）—— 那是常态不是故障，
 * 所以这里一律吞掉：推不动一次状态，不值得把采集和同步带崩。
 */
export async function notifyPanel(api: NotifyApi): Promise<void> {
  try {
    await api.sendMessage({ v: 1, type: STATE_CHANGED });
  } catch {
    // 面板没开着，或者这一次没人收
  }
}
