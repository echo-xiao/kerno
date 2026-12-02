import { getKv, setKv, type KernoDb } from "../store/db.js";
import type { UnixSeconds } from "../domain/types.js";

/**
 * 正在编辑、还没保存的题解。
 *
 * §6.3：「生产版本**先保存为耐久草稿**再加入同步队列。离开不静默丢失未保存内容。」
 * 所以它落在 IndexedDB 而不是内存里 —— MV3 的 worker 随时被杀，这条不是容错是正路。
 *
 * 草稿**不进 outbox**：它不是要推给 GitHub 的东西，是「你还在写」。
 */
export interface RecapDraft {
  problemId: number;
  slug: string;
  /** 正在编辑的源文本 */
  text: string;
  /**
   * 打开编辑器那一刻那份 `review.md` 的原文；null = 当时仓库里还没有这个文件。
   *
   * 保存时拿它和远端的**内容**比 —— 乐观并发的基准。比内容不比 blob SHA：
   * `planCommit` 手里只有内容，而且比内容顺带消掉一类假冲突（别人改了又改回来）。
   */
  baseText: string | null;
  /** 开编辑器时那一版 review.md 的 blob sha。null = 当时仓库里还没有这个文件（B-3 用它） */
  baseSha: string | null;
  /** 这一轮粘进来、还没推上去的图。它们必须跟着正文一起推（§8） */
  pendingImages: Array<{ path: string; base64: string }>;
  updatedAt: UnixSeconds;
}

export const draftKey = (problemId: number): string => `draft:${problemId}`;

export async function putDraft(db: KernoDb, draft: RecapDraft): Promise<void> {
  await setKv(db, draftKey(draft.problemId), draft);
}

export async function getDraft(db: KernoDb, problemId: number): Promise<RecapDraft | null> {
  return getKv<RecapDraft>(db, draftKey(problemId));
}

/**
 * 清掉草稿。写 `null` 而不是删键 —— `getKv` 对「存了 null」和「没存过」都返回 null，
 * 对调用方是同一件事，而 `setKv` 是现成的。真要删键再加 `delKv`。
 */
export async function clearDraft(db: KernoDb, problemId: number): Promise<void> {
  await setKv(db, draftKey(problemId), null);
}
