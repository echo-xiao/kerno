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

type Connection = import("../background/uiState.js").ConnectionStatus;

/**
 * 授权中那段时间的轮询（spec §3.2）。和 pollRemote 同一个心智：**面板计时，后台发请求**。
 *
 * 为什么不放后台 setTimeout：MV3 worker 空闲 30 秒就可能被杀，循环会悄无声息地断掉；
 * alarms 最短 30 秒，太慢。表在面板里，侧栏一关表就没了 —— 重开时状态仍是
 * authorizing，表重新起，**立刻问一次**：授权在关着侧栏的时候完成了也没关系。
 *
 * 「立刻问」只在侧栏刚打开时做。面板开着时才进入授权中，说明人刚点了「连接」，
 * 码是这一秒发的 —— 这时候问，GitHub 只会回 slow_down，而 slow_down 会把
 * 往后每一轮都拉长 5 秒。
 *
 * 每次拿到新状态都调 `sync`；它只在「要不要表 / 多快」变了的时候动表。
 */
export function makeAuthPoller(
  host: Pick<PollHost, "setInterval" | "clearInterval">,
  tick: () => void,
): { sync: (c: Connection) => void } {
  let timer: number | null = null;
  let every: number | null = null;
  let first = true;
  return {
    sync(c) {
      const want = c.kind === "authorizing" && c.error === null ? c.interval : null;
      const opening = first;
      first = false;
      if (want === every) return;
      if (timer !== null) host.clearInterval(timer);
      timer = null;
      every = want;
      if (want === null) return;
      if (opening) tick();
      timer = host.setInterval(tick, want * 1000);
    },
  };
}

/**
 * 选仓库那一屏：列表没列过（repos 为 null 且没有错）就让后台列一次。
 *
 * 只发一次：listRepos 要等列完才回状态，这期间别的推送会让面板重画好几次，
 * 每次都发就是好几次「列全部安装 × 每个安装的仓库」。列失败了不自己再发 ——
 * 要人点「重试」，否则断网时就是每次重画一次请求。
 */
export function makeRepoLister(list: () => void): { sync: (c: Connection) => void } {
  let asked = false;
  return {
    sync(c) {
      // 离开这一屏、或者列完了（成没成都算）→ 下一次见到「没列过」就再问。
      // 后者要紧：worker 被杀之后内存里的列表没了，状态会从「有列表」退回 null ——
      // 不复位的话那一屏就永远停在「正在列」，而那一态没有按钮。
      if (c.kind !== "needsRepo" || c.repos !== null || c.listError !== null) {
        asked = false;
        return;
      }
      if (asked) return;
      asked = true;
      list();
    },
  };
}
