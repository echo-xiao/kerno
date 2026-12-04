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

/**
 * 「写一条」草稿里图的 base64 总长上限（字符数）。题解草稿（saveDraft）和 createCard 只限张数（100），
 * 没有字节上限可照抄；这一份每打半秒字就整份读写一次，又会整份拼进状态（data URL），所以单给一道闸。
 * 20 MiB 的 base64 ≈ 15 MiB 的图。
 */
export const NEW_DRAFT_IMAGES_MAX = 20 * 1024 * 1024;

export const base64Total = (images: ReadonlyArray<{ base64: string }>): number =>
  images.reduce((n, img) => n + img.base64.length, 0);

/**
 * 存一版：图累加（这一轮粘的每一张都要跟着建卡一起推），同一路径只留一份。
 * 图累计超上限（NEW_DRAFT_IMAGES_MAX）→ 返回 false：**字和标题照存**，只是这一下新粘的图不收（不丢字）。
 */
export async function saveNewDraft(
  db: KernoDb,
  input: { url: string; title: string; text: string; images: ReadonlyArray<{ path: string; base64: string }> },
  now: UnixSeconds,
): Promise<boolean> {
  const prev = await getNewDraft(db, input.url);
  const merged = [...(prev?.pendingImages ?? []), ...input.images].filter(
    (img, i, all) => all.findIndex((x) => x.path === img.path) === i,
  );
  const fits = base64Total(merged) <= NEW_DRAFT_IMAGES_MAX;
  const pendingImages = fits ? merged : (prev?.pendingImages ?? []);
  await setKv(db, newDraftKey(input.url), { url: input.url, title: input.title, text: input.text, pendingImages, updatedAt: now });
  return fits;
}

/**
 * 把一段要留下的字接到另一段后面（撞号留下的那份、「写一条」那份并进已有卡的草稿时用）：
 * 中间一条分隔线，哪边空就不加线。**两边都留着** —— 写的字不许悄悄没了。
 */
export const KEPT_SEPARATOR = "\n\n---\n\n";
export function joinKept(before: string, kept: string): string {
  if (kept.trim() === "") return before;
  if (before.trim() === "") return kept;
  // kept 本来就以 before 开头（✓ 之后、建成之前又打了字：晚到的那份 newDraft 是编辑区全文 = 建卡那份 + 新打的）：
  // 用 kept 就是两边都在，不把 before 重复一遍（fix round 2）
  if (kept.startsWith(before.replace(/\s+$/, ""))) return kept;
  return before.replace(/\s+$/, "") + KEPT_SEPARATOR + kept;
}

export async function clearNewDraft(db: KernoDb, url: string): Promise<void> {
  await setKv(db, newDraftKey(url), null);
}
