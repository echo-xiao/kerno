import { problemDir, recapPath } from "../domain/paths.js";
import { fetchMissingImages } from "./images.js";
import { getKv, setKv, type KernoDb } from "../store/db.js";
import type { UnixSeconds } from "../domain/types.js";

export interface ProblemContent {
  problemId: number;
  slug: string;
  /** review.md 的原文；null = 仓库里没有这个文件（414 道里有 78 道还没写） */
  recap: string | null;
  /** 读到这份内容时它的 blob SHA。2C-2 的乐观并发检查靠它 */
  recapSha: string | null;
  /** 这份内容是什么时候读回来的。断网时面板要说得出「这是什么时候的」 */
  readAt: UnixSeconds;
}

export interface ContentDeps {
  db: KernoDb;
  problemId: number;
  slug: string;
  head: () => Promise<string>;
  readOne: (ref: string, path: string) => Promise<{ sha: string; text: string } | null>;
  /** 读题解里引用的图。不给就不读图（测试、以及不需要图的调用方） */
  readBinary?: (ref: string, path: string) => Promise<string | null>;
  now: () => UnixSeconds;
}

export const recapKey = (problemId: number): string => `recap:${problemId}`;

/**
 * **纯本地**读这道题的题解。零网络。
 *
 * `panelState` 只能走这条：它是「打开面板 / 切 tab / 任何一次重画」都会跑的路径，
 * 里面挂一个 `getHead()` 就等于每切一次 tab 等一次 GitHub 往返 —— 真机上的表现是
 * 「切 tab 不丝滑」，断网时直接卡住。`todayQueue` 的注释早就写过这条规矩：
 * 「三样都从本地取 —— 不读网络」，是我写 2C-1 时破的例。
 *
 * 真正的刷新交给 `refreshRecap`，它跟着心跳跑（那本来就是读网络的地方）。
 */
export async function cachedRecap(
  db: KernoDb,
  problemId: number,
  slug: string,
): Promise<ProblemContent> {
  const cached = await getKv<ProblemContent>(db, recapKey(problemId));
  return cached ?? { problemId, slug, recap: null, recapSha: null, readAt: 0 };
}

/**
 * 读这道题的题解，按 blob SHA 增量 —— 和题库索引同一套心智（`library/index.ts`）。
 *
 * 任何一步失败都回退到本地缓存：**旧的比没有强**。§2 说「离线可用指已经下载的
 * 内容可阅读」，这条回退路径就是它的实现，不是容错的附带品。
 *
 * `ref` 传进来 = 「我已经知道快照是哪个了」（B-2 的轮询刚拿到 HEAD）。
 * 不传就自己问一次 head。
 *
 * **注意「sha 没变就一个字节都不读」这句话在 readOne 之后不成立了**：contents
 * 接口一次给齐 sha 和内容，省掉的是请求数（四个 → 一个）不是字节数。
 * 没变的时候省掉的是落盘和推送；而真正「一个字节都不读」的那一层在 B-2 ——
 * 304 的时候这个函数根本不会被调到。
 */
export async function refreshRecap(
  deps: ContentDeps,
  ref?: string,
): Promise<ProblemContent & { imagesFetched?: number }> {
  const cached = await getKv<ProblemContent>(deps.db, recapKey(deps.problemId));
  const path = recapPath(deps.problemId, deps.slug);

  try {
    const at = ref ?? (await deps.head());
    const got = await deps.readOne(at, path);

    // 文件不在仓库里 = 这道题还没写题解。null 和空字符串不是一回事：
    // 空字符串会让面板渲染出一张空白的卡，而不是「还没写」的空态。
    if (!got) {
      const fresh: ProblemContent = {
        problemId: deps.problemId,
        slug: deps.slug,
        recap: null,
        recapSha: null,
        readAt: deps.now(),
      };
      await setKv(deps.db, recapKey(deps.problemId), fresh);
      return fresh;
    }

    // 还是上次那一版：什么都不做。readAt 也不动 —— 面板要说得出
    // 「这份是什么时候的」，而那说的是内容的年纪不是请求的年纪。
    // 题解里的图：只读缺的（图按路径不可变）。**题解没变也要补** ——
    // 2026-12-02 之前存下的题解，图从来没被读过。读到几张告诉调用方，
    // 它据此决定要不要推一声（不落盘：它说的是这一次）。
    const imagesFetched = deps.readBinary
      ? await fetchMissingImages(
          { db: deps.db, readBinary: deps.readBinary },
          at,
          problemDir(deps.problemId, deps.slug),
          got.text,
        )
      : 0;

    // 只在真读到图时带这个字段 —— 返回值的形状和以前一样，调用方不用改
    const extra = imagesFetched > 0 ? { imagesFetched } : {};
    if (cached && cached.recapSha === got.sha) return { ...cached, ...extra };

    // 刚保存、还在 outbox 里没推上去：远端读到的必然是旧版，不许覆盖本地这份。
    // 保存不再等推送（2026-12-02），推上去之前这几秒里来一次刷新就会闪回旧内容。
    // 推成功之后 doFlush 会把缓存写成推上去的那份，下一次刷新再按远端对齐。
    if (cached && (await hasUnpushedRecap(deps.db, deps.problemId))) return { ...cached, ...extra };

    const fresh: ProblemContent = {
      problemId: deps.problemId,
      slug: deps.slug,
      recap: got.text,
      recapSha: got.sha,
      readAt: deps.now(),
    };
    await setKv(deps.db, recapKey(deps.problemId), fresh);
    return { ...fresh, ...extra };
  } catch {
    // 断网、限流、读失败 —— 一律回退到缓存。没有缓存就给一个空的，面板画空态。
    return (
      cached ?? {
        problemId: deps.problemId,
        slug: deps.slug,
        recap: null,
        recapSha: null,
        readAt: deps.now(),
      }
    );
  }
}


/** outbox 里还有没推上去的、这道题的题解改动吗 */
async function hasUnpushedRecap(db: KernoDb, problemId: number): Promise<boolean> {
  const entries = await db.getAll("outbox");
  return entries.some(
    (e) => e.status !== "synced" && e.ops.some((op) => op.kind === "recap" && op.problemId === problemId),
  );
}
