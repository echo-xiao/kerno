import { getKv, setKv, type KernoDb } from "../store/db.js";
import type { CardId, UnixSeconds } from "../domain/types.js";

/**
 * 正在编辑、还没保存的题解。
 *
 * §6.3：「生产版本**先保存为耐久草稿**再加入同步队列。离开不静默丢失未保存内容。」
 * 所以它落在 IndexedDB 而不是内存里 —— MV3 的 worker 随时被杀，这条不是容错是正路。
 *
 * 草稿**不进 outbox**：它不是要推给 GitHub 的东西，是「你还在写」。
 */
export interface RecapDraft {
  cardId: CardId;
  /** 正在编辑的源文本 */
  text: string;
  /**
   * 打开编辑器那一刻那份 `card.md` 的原文；null = 当时仓库里还没有这个文件。
   *
   * 保存时拿它和远端的**内容**比 —— 乐观并发的基准。比内容不比 blob SHA：
   * `planCommit` 手里只有内容，而且比内容顺带消掉一类假冲突（别人改了又改回来）。
   */
  baseText: string | null;
  /** 开编辑器时那一版 card.md 的 blob sha。null = 当时仓库里还没有这个文件（B-3 用它） */
  baseSha: string | null;
  /** 这一轮粘进来、还没推上去的图。它们必须跟着正文一起推（§8） */
  pendingImages: Array<{ path: string; base64: string }>;
  updatedAt: UnixSeconds;
}

export const draftKey = (cardId: CardId): string => `draft:${cardId}`;

export async function putDraft(db: KernoDb, draft: RecapDraft): Promise<void> {
  await setKv(db, draftKey(draft.cardId), draft);
}

export async function getDraft(db: KernoDb, cardId: CardId): Promise<RecapDraft | null> {
  return getKv<RecapDraft>(db, draftKey(cardId));
}

/**
 * 清掉草稿。写 `null` 而不是删键 —— `getKv` 对「存了 null」和「没存过」都返回 null，
 * 对调用方是同一件事，而 `setKv` 是现成的。真要删键再加 `delKv`。
 */
export async function clearDraft(db: KernoDb, cardId: CardId): Promise<void> {
  await setKv(db, draftKey(cardId), null);
}

/**
 * 建卡撞号被拒的正文（outbox.flush 的 refused）留进那个 cardId 的草稿：推不上去的那条是唯一一份，
 * 不能只躺在 outbox 里。已有草稿（用户正写着）不盖。baseText 是远端那张卡的 card.md ——
 * 真要存进这个 cardId 就是一次看得见的覆盖（overwroteRemote），被盖那版在 git 历史里还在。
 */
export async function keepRefusedText(
  db: KernoDb,
  refused: ReadonlyArray<{ cardId: CardId; text: string; baseText: string | null; images: Array<{ path: string; base64: string }> }>,
  now: UnixSeconds,
): Promise<void> {
  for (const r of refused) {
    if (await getDraft(db, r.cardId)) continue;
    await putDraft(db, { cardId: r.cardId, text: r.text, baseText: r.baseText, baseSha: null, pendingImages: r.images, updatedAt: now });
  }
}

/**
 * 网页「写一条」还没存成卡时的草稿（spec 2026-12-03-kerno-generic-ui §3.2）。还没有 cardId（建卡那一刻才定），
 * 所以按这一页的**归一化网址**存；和题解草稿同一个理由落在 IndexedDB：面板重开、worker 被杀都不丢字。
 * 建成卡（createCard created）就清掉。图是 `assets/<哈希>.<扩展名>`（createCard 要的形状），本地只存在这里。
 */
export interface NewCardDraft {
  url: string;
  title: string;
  text: string;
  pendingImages: Array<{ path: string; base64: string }>;
  updatedAt: UnixSeconds;
}

export const newDraftKey = (url: string): string => `newDraft:${url}`;

export async function getNewDraft(db: KernoDb, url: string): Promise<NewCardDraft | null> {
  return getKv<NewCardDraft>(db, newDraftKey(url));
}

/** 存一版：图累加（这一轮粘的每一张都要跟着建卡一起推），同一路径只留一份 */
export async function saveNewDraft(
  db: KernoDb,
  input: { url: string; title: string; text: string; images: ReadonlyArray<{ path: string; base64: string }> },
  now: UnixSeconds,
): Promise<void> {
  const prev = await getNewDraft(db, input.url);
  const pendingImages = [...(prev?.pendingImages ?? []), ...input.images].filter(
    (img, i, all) => all.findIndex((x) => x.path === img.path) === i,
  );
  await setKv(db, newDraftKey(input.url), { url: input.url, title: input.title, text: input.text, pendingImages, updatedAt: now });
}

export async function clearNewDraft(db: KernoDb, url: string): Promise<void> {
  await setKv(db, newDraftKey(url), null);
}
