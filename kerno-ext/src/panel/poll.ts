/**
 * 「什么时候该问远端」这件事归面板管，**但请求不由面板发**（数据流 D7）。
 *
 * 表放在面板文档里的理由：侧栏关掉时这个文档整个被销毁，表自己就停了 ——
 * 不用写停表的代码。alarm 不行（Chrome 把周期夹到 ≥30 秒，而且 worker
 * 本来就休眠）；常驻 offscreen 不必要（面板关着的时候没人在看 Chrome 这一处）。
 *
 * 环境走参数注入而不是直接碰 document：main.ts 是面板入口，模块级就调
 * chrome.runtime，没有也不会有单元测试 —— 要测的逻辑得先住在一个纯模块里。
 */
export interface PollHost {
  hidden: () => boolean;
  on: (type: "visibilitychange", fn: () => void) => void;
  setInterval: (fn: () => void, ms: number) => number;
  clearInterval: (id: number) => void;
}

export function startRemotePolling(host: PollHost, tick: () => void, ms: number): void {
  let timer: number | null = null;

  const start = (): void => {
    if (timer !== null) return; // 反复切不要攒下两张表
    timer = host.setInterval(tick, ms);
  };
  const stop = (): void => {
    if (timer === null) return;
    host.clearInterval(timer);
    timer = null;
  };

  host.on("visibilitychange", () => {
    if (host.hidden()) return stop();
    // 回到可见**立刻问一次**，不等下一个周期 —— 「从另一个窗口切回来就是新的」
    // 靠的是这一下，不是靠把周期调短。
    tick();
    start();
  });

  if (!host.hidden()) start();
}
