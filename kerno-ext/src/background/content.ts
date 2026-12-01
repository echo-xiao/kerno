import { recapPath } from "../domain/paths.js";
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
  tree: (sha: string) => Promise<Array<{ path: string; sha: string }>>;
  readText: (sha: string, paths: string[]) => Promise<Record<string, string | null>>;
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
 */
export async function refreshRecap(deps: ContentDeps): Promise<ProblemContent> {
  const cached = await getKv<ProblemContent>(deps.db, recapKey(deps.problemId));
  const path = recapPath(deps.problemId, deps.slug);

  try {
    const head = await deps.head();
    const sha = (await deps.tree(head)).find((e) => e.path === path)?.sha ?? null;

    // 文件不在树里 = 这道题还没写题解。null 和空字符串不是一回事：
    // 空字符串会让面板渲染出一张空白的卡，而不是「还没写」的空态。
    if (sha === null) {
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

    if (cached && cached.recapSha === sha) return cached;

    const got = await deps.readText(head, [path]);
    const fresh: ProblemContent = {
      problemId: deps.problemId,
      slug: deps.slug,
      recap: got[path] ?? null,
      recapSha: sha,
      readAt: deps.now(),
    };
    await setKv(deps.db, recapKey(deps.problemId), fresh);
    return fresh;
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
