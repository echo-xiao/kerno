import { newRepos, pickNewRepo, type RepoChoice } from "./repos.js";

/**
 * 「新建私有仓库」之后等那个仓库出现。
 *
 * 这是一条**新的 GitHub 请求路径**，所以闸写死在这里（用户的底线：不许让 GitHub 限流）：
 * - 每 5 秒列一次（一次 = `/user/installations` + 每个安装一页仓库，通常 2~3 个请求），
 * - 最长 10 分钟（最多 1 + 120 轮），
 * - 收到 `watchNewRepo on:false`、面板断开、认出了新仓库 → 立刻停，
 * - 只自动选「恰好一个、私有、叫 kerno-data」的新仓库（pickNewRepo），别的新仓库停下交给人挑，
 * - 同一时刻只有一个循环：再 start 一次是空操作；停了马上再开，旧循环睡醒就退
 *   （靠 gen 代数 —— 旧循环可能正睡在 sleep 里，叫不醒它，只能让它醒来自己走）。
 *
 * 为什么放后台而不是像 pollRemote 那样「面板计时」：开始时那份「之前的列表」得有人拿着，
 * 而结果是「选仓库 + connect」—— 都是后台的活。worker 被杀的话循环和快照一起没了，
 * 状态里 watching 变回 false，面板退到「选一个仓库」那一屏（人自己挑），不会卡死。
 * 面板开着时它每 5 秒发一次 pollRemote，worker 本来也不会因空闲被杀。
 *
 * 钟、sleep、列表、选择都注入：循环的每个停止条件都要能单测。
 */
export const WATCH_EVERY_MS = 5_000;
export const WATCH_MAX_MS = 10 * 60_000;

export type StopReason = "off" | "panelClosed" | "timeout" | "picked" | "ambiguous" | "noSnapshot" | "error";

export interface WatchDeps {
  /** 毫秒 */
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** 列一次能选的仓库（真发请求）。失败回 null */
  list: () => Promise<RepoChoice[] | null>;
  /** 认出了那一个：选它 + connect */
  choose: (repo: RepoChoice) => Promise<void>;
  /**
   * 停了，不管为什么 —— 后台据此推一声，让面板换屏。
   * ambiguous 时带上「恰好新出现的那一个」（没有或不止一个就是 null）：面板列表里压着它
   */
  stopped: (why: StopReason, suggested?: RepoChoice | null) => void;
}

export interface RepoWatcher {
  start: () => void;
  stop: (why: StopReason) => void;
  watching: () => boolean;
}

export function makeRepoWatcher(deps: WatchDeps): RepoWatcher {
  let gen = 0;
  let running = false;

  const stop = (why: StopReason): void => {
    if (!running) return;
    running = false;
    gen++;
    console.log(`[kerno] 等新仓库：停了（${why}）`);
    deps.stopped(why);
  };

  async function run(my: number): Promise<void> {
    const deadline = deps.now() + WATCH_MAX_MS;
    const before = await deps.list();
    if (my !== gen) return;
    if (before === null) return stop("noSnapshot");
    for (;;) {
      await deps.sleep(WATCH_EVERY_MS);
      if (my !== gen) return;
      if (deps.now() >= deadline) return stop("timeout");
      const after = await deps.list();
      if (my !== gen) return;
      if (after === null) continue; // 断网之类：下一轮再说，仍受 10 分钟管
      const hit = pickNewRepo(before, after);
      if (hit) {
        // 先停再选：选仓库 + connect 要好几秒，这期间不该再有一轮
        running = false;
        gen++;
        console.log(`[kerno] 等新仓库：认出了 ${hit.owner}/${hit.repo}`);
        await deps.choose(hit);
        deps.stopped("picked");
        return;
      }
      // 新出现了但不够格自动选（不止一个 / 公开的 / 不叫 kerno-data）→ 停，交给人挑
      const fresh = newRepos(before, after);
      if (fresh.length > 0) {
        running = false;
        gen++;
        console.log(`[kerno] 等新仓库：新出现 ${fresh.length} 个，不自动选`);
        deps.stopped("ambiguous", fresh.length === 1 ? (fresh[0] ?? null) : null);
        return;
      }
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      const my = ++gen;
      console.log("[kerno] 等新仓库：开始（每 5 秒一次，最长 10 分钟）");
      run(my).catch((err: unknown) => {
        console.log("[kerno] 等新仓库出错:", String(err));
        if (my === gen) stop("error");
      });
    },
    stop,
    watching: () => running,
  };
}
