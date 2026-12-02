import { describe, expect, it, vi } from "vitest";
import { makeRepoWatcher, WATCH_EVERY_MS, WATCH_MAX_MS, type WatchDeps } from "../../src/background/repoWatch.js";
import type { RepoChoice } from "../../src/background/repos.js";

const r = (repo: string, priv = true): RepoChoice => ({ owner: "me", repo, branch: "main", private: priv });

/**
 * 假钟 + 假 sleep：sleep 把钟拨过去，再让出一拍。
 * lists 依次回（第一个是开始时的快照），用完就一直回最后一个。
 */
function rig(lists: Array<RepoChoice[] | null>, over: Partial<WatchDeps> = {}) {
  let t = 0;
  const sleeps: number[] = [];
  const seq = [...lists];
  const deps: WatchDeps = {
    now: () => t,
    sleep: vi.fn(async (ms: number) => {
      sleeps.push(ms);
      t += ms;
      await Promise.resolve();
    }),
    list: vi.fn(async () => (seq.length > 1 ? seq.shift()! : seq[0]!)),
    choose: vi.fn(async () => {}),
    stopped: vi.fn(),
    ...over,
  };
  return { deps, sleeps, w: makeRepoWatcher(deps) };
}

/** 让 run 循环把能跑的都跑完 */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 500; i++) await Promise.resolve();
};

describe("repoWatch —— 等新仓库出现（有闸的轮询）", () => {
  it("间隔不小于 5 秒，上限 10 分钟", () => {
    expect(WATCH_EVERY_MS).toBeGreaterThanOrEqual(5000);
    expect(WATCH_MAX_MS).toBe(10 * 60 * 1000);
  });

  it("先拍快照，之后每 5 秒列一次；恰好出现一个新的 → 停、选它", async () => {
    const { deps, sleeps, w } = rig([[r("a")], [r("a")], [r("a"), r("kerno-data")]]);
    w.start();
    expect(w.watching()).toBe(true);
    await settle();
    expect(deps.list).toHaveBeenCalledTimes(3);
    expect(sleeps.every((ms) => ms >= 5000)).toBe(true);
    expect(deps.choose).toHaveBeenCalledWith(r("kerno-data"));
    expect(deps.stopped).toHaveBeenCalledWith("picked");
    expect(w.watching()).toBe(false);
  });

  it("10 分钟后不管有没有都停，最多列 1 + 120 次", async () => {
    const { deps, w } = rig([[r("a")]]);
    w.start();
    await settle();
    await settle();
    expect(deps.stopped).toHaveBeenCalledWith("timeout");
    expect(w.watching()).toBe(false);
    expect((deps.list as ReturnType<typeof vi.fn>).mock.calls.length).toBeLessThanOrEqual(1 + WATCH_MAX_MS / WATCH_EVERY_MS);
    expect(deps.choose).not.toHaveBeenCalled();
  });

  it("新出现不止一个 → 停，不选（留给人在列表里挑）", async () => {
    const { deps, w } = rig([[r("a")], [r("a"), r("x"), r("y")]]);
    w.start();
    await settle();
    expect(deps.choose).not.toHaveBeenCalled();
    expect(deps.stopped).toHaveBeenCalledWith("ambiguous", null);
    expect(w.watching()).toBe(false);
  });

  it("快照没拍成（列失败）→ 直接停：没有「之前」就分不出哪个是新的", async () => {
    const { deps, w } = rig([null]);
    w.start();
    await settle();
    expect(deps.stopped).toHaveBeenCalledWith("noSnapshot");
    expect(deps.list).toHaveBeenCalledTimes(1);
  });

  it("中途列失败 → 下一轮接着等（仍受 10 分钟管）", async () => {
    const { deps, w } = rig([[r("a")], null, [r("a"), r("kerno-data")]]);
    w.start();
    await settle();
    expect(deps.choose).toHaveBeenCalledWith(r("kerno-data"));
  });

  it("新出现一个公开的 → 不选；停下，把它交给列表压着（人点「开始迁移」才算）", async () => {
    const { deps, w } = rig([[r("a")], [r("a"), r("kerno-data", false)]]);
    w.start();
    await settle();
    expect(deps.choose).not.toHaveBeenCalled();
    expect(deps.stopped).toHaveBeenCalledWith("ambiguous", r("kerno-data", false));
  });

  it("新出现一个私有的但不叫 kerno-data → 不选，交给列表压着", async () => {
    const { deps, w } = rig([[], [r("my-notes")]]);
    w.start();
    await settle();
    expect(deps.choose).not.toHaveBeenCalled();
    expect(deps.stopped).toHaveBeenCalledWith("ambiguous", r("my-notes"));
  });

  /** sleep 由测试手动放行，好在中间插一脚 */
  function gated(lists: Array<RepoChoice[] | null>) {
    let t = 0;
    const wake: Array<() => void> = [];
    const seq = [...lists];
    const deps: WatchDeps = {
      now: () => t,
      sleep: vi.fn(
        (ms: number) =>
          new Promise<void>((res) => {
            wake.push(() => {
              t += ms;
              res();
            });
          }),
      ),
      list: vi.fn(async () => (seq.length > 1 ? seq.shift()! : seq[0]!)),
      choose: vi.fn(async () => {}),
      stopped: vi.fn(),
    };
    const tick = async (): Promise<void> => {
      await settle();
      wake.shift()?.();
      await settle();
    };
    return { deps, wake, tick, w: makeRepoWatcher(deps) };
  }

  it("stop('off') → 睡醒后不再发请求", async () => {
    const { deps, tick, w } = gated([[r("a")]]);
    w.start();
    await settle(); // 快照
    expect(deps.list).toHaveBeenCalledTimes(1);
    w.stop("off");
    expect(w.watching()).toBe(false);
    expect(deps.stopped).toHaveBeenCalledWith("off");
    await tick();
    await tick();
    expect(deps.list).toHaveBeenCalledTimes(1);
  });

  it("面板断开（stop('panelClosed')）同理", async () => {
    const { deps, tick, w } = gated([[r("a")]]);
    w.start();
    await tick();
    const n = (deps.list as ReturnType<typeof vi.fn>).mock.calls.length;
    w.stop("panelClosed");
    await tick();
    await tick();
    expect(deps.list).toHaveBeenCalledTimes(n);
    expect(deps.stopped).toHaveBeenCalledWith("panelClosed");
  });

  it("没在跑时 stop 不报「停了」（不白推一声）", () => {
    const { deps, w } = rig([[r("a")]]);
    w.stop("off");
    expect(deps.stopped).not.toHaveBeenCalled();
  });

  it("第二次 start 不起第二个循环：同一时刻只有一个在睡", async () => {
    const { deps, tick, w } = gated([[r("a")]]);
    w.start();
    w.start();
    await settle();
    expect(deps.list).toHaveBeenCalledTimes(1); // 只拍了一次快照
    await tick();
    expect(deps.list).toHaveBeenCalledTimes(2);
    expect(deps.sleep).toHaveBeenCalledTimes(2);
  });

  it("停了马上再开：旧循环睡醒就退，只剩新的那一个在列", async () => {
    const { deps, wake, w } = gated([[r("a")]]);
    w.start();
    await settle(); // 旧循环拍完快照，睡着
    w.stop("off");
    w.start();
    await settle(); // 新循环拍完快照，也睡着
    expect(deps.list).toHaveBeenCalledTimes(2);
    expect(wake).toHaveLength(2);
    wake.shift()!(); // 叫醒旧的 —— 它该直接退
    await settle();
    expect(deps.list).toHaveBeenCalledTimes(2);
    wake.shift()!(); // 叫醒新的 —— 列一次
    await settle();
    expect(deps.list).toHaveBeenCalledTimes(3);
    expect(w.watching()).toBe(true);
  });
});
