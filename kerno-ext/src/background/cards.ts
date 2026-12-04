import { normalizeUrl } from "../domain/cardIdOf.js";
import { cardDir, cardMetaPath, noteCardId } from "../domain/paths.js";
import type { CardId, CardMeta, OutboxOp, Policy, UnixSeconds } from "../domain/types.js";
import { encodeMeta } from "../domain/metaCodec.js";
import { createdNoteEdit } from "../practice/noteEdits.js";
import { platformOf } from "../practice/candidates.js";
import { detectTab } from "../platforms/registry.js";
import { allLibrary, amendCreateSeed, amendPendingCardInfo, commitCapture, getKv, lastAdvanceDay, putLibrary, setKv, type KernoDb } from "../store/db.js";
import { t } from "../i18n/index.js";
import type { ShownCard } from "./activeProblem.js";
import { shownCardId } from "./cardIds.js";
import type { LibraryEntry } from "../domain/libraryEntry.js";
import { cachedRecap, recapKey, type ProblemContent } from "./content.js";
import { awaitingRemote } from "./recapFill.js";
import { cacheImages } from "./images.js";
import { entryFrom, seedNoteMetaFromCard } from "./library.js";
import { commitNoteEdits } from "./noteEdits.js";
import { reviewPlatformsOf } from "./scope.js";
import { clearNewDraft, draftKey, getDraft, getNewDraft, joinKept, putDraft } from "./draft.js";
import { cardIdsOfOps, jsonFile } from "../sync/commitPlan.js";
import { ID_TAKEN_ERROR, ID_TAKEN_KEY, idTakenCards, withoutCard } from "../sync/outbox.js";
import { titleFromText } from "../content/importRecaps.js";

/**
 * 笔记页建卡 / 改卡（spec 2026-12-03-kerno-generic-ui §3.4）：createCard / setTitle / setSource / showCard。
 *
 * 都只写本机 + outbox，跟 saveRecap 一样一条 outbox、一次 commit，**不发任何请求**（推送由调用方
 * flushNow；LeetCode 一个请求都不碰）。本地题库当场改，面板不等同步就看得见。
 */
export interface CardDeps {
  db: KernoDb;
  now: () => UnixSeconds;
  writerId: string;
  newId: (prefix: string) => string;
  /** cardId 里的 YYYYMMDD-HHmm 按哪个时区（规则的时区；还没连上用本机的） */
  timezone: string;
}

export type CardResult = { ok: true } | { ok: false; reason: string };

/** 面板的当前标签页：钉卡的上下文（地址）+ 它上面「本题」那张卡（手动 tab 记的是它，见 activeProblem.tabFor） */
export interface TabContext {
  url: string | null;
  cardId: CardId | null;
}

const NOWHERE: TabContext = { url: null, cardId: null };
const TITLE_MAX = 200;
/** 面板粘的图：`assets/<内容哈希>.<扩展名>`（panel/dom.ts takeImages）。建卡之前面板不知道 cardId，路径由这里补 */
const ASSET = /^assets\/[0-9a-f]{1,64}\.[a-z0-9]{1,5}$/;

/** git 的 blob sha（= GitHub 树里 card.md 的 sha）：sha1("blob <字节数>\0" + UTF-8 内容) */
export async function gitBlobSha(text: string): Promise<string> {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  const digest = await crypto.subtle.digest("SHA-1", all);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const cleanTitle = (title: unknown): string | null => {
  if (typeof title !== "string") return null;
  const s = title.replace(/\s+/g, " ").trim();
  return s.length > 0 && s.length <= TITLE_MAX ? s : null;
};

/** 截到 TITLE_MAX 个 UTF-16 单元（cleanTitle 按它数），不从一个字中间截断（emoji 是两个单元） */
function capTitle(title: string): string {
  const s = title.replace(/\s+/g, " ").trim();
  if (s.length <= TITLE_MAX) return s;
  let out = "";
  for (const ch of s) {
    if (out.length + ch.length > TITLE_MAX) break;
    out += ch;
  }
  return out.trim();
}

/**
 * 写一条 = 建卡。有 url → `web` 卡（source = 归一化网址）；没有 → `note` 卡。cardId 按建卡时刻 + 标题。
 * 同一归一化网址已有卡 → 不建，返回那张（any-content §5「同一网址再写 → 打开已有那张」）。
 *
 * 写出的仓库文件和手建一张笔记（只放 card.md、插件补 meta）最后的样子一样：一条 outbox 里
 * seedCards（meta 种子）→ recap（card.md）→ noteEdited（cardSha + 「保存 = 完成」）。
 * cardSha 是本机按 git 规则算的 card.md blob sha：推上去之后同步看到树里那份 sha 和它相同，
 * detectNoteEdits 不会再把这次建卡当成一次修改（不重复计完成、不多一个 commit）。
 */
export async function createCard(
  deps: CardDeps,
  input: {
    url?: string;
    title: string;
    text: string;
    images: ReadonlyArray<{ path: string; base64: string }>;
    /** 「重新建一张」：撞号放弃掉的那张（resolveIdTaken 留下的 idTakenDrafts 的键）。建成 / 并进已有那张后清掉它 */
    fromIdTaken?: CardId;
    /** 重建的是导入的那张（IdTakenDraft.imported）：照导入那样建 —— 种子带 cardSha、不记完成、没有 noteEdited */
    imported?: boolean;
  },
  at: TabContext = NOWHERE,
): Promise<{ ok: true; cardId: CardId; created: boolean } | { ok: false; reason: string }> {
  const d = deps.db;
  // 标题缺省是网页标题（面板标题框没改就带它）：网页标题可以很长，截到上限而不是拒 —— 拒了人就卡在「写一条」上。
  // 改标题（setTitle）是人自己打的字，超了照旧拒
  const title = cleanTitle(typeof input.title === "string" ? capTitle(input.title) : input.title);
  if (!title) return { ok: false, reason: t("bg.badTitle") };
  if (typeof input.text !== "string") return { ok: false, reason: t("bg.badCard") };
  if (!input.images.every((img) => ASSET.test(img.path) && typeof img.base64 === "string")) return { ok: false, reason: t("bg.badCard") };
  let url: string | null = null;
  if (input.url !== undefined) {
    // 只建网页卡：LeetCode 的题目页上写的是那道题的卡（一题一卡），不另起一张网页卡
    if (detectTab({ url: input.url, title })?.adapter.platform !== "web") return { ok: false, reason: t("bg.notWebPage") };
    url = normalizeUrl(input.url);
  }

  const library = await allLibrary(d);
  if (url !== null) {
    const known = library.find((e) => e.source?.url && normalizeUrl(e.source.url) === url);
    if (known) {
      // 同一网址已有卡（多半是另一台建的那张，同步读进来了）：照 §5 打开它。写的东西**接进它的草稿**
      // （appendToCardDraft，已有草稿就接在后面）—— 不管是「重新建一张」留下的那份，还是「写一条」
      // 保存那一下撞上了刚同步进来的卡（created:false）。先落下，再扔掉留下的那份（不丢字，fix round 1）。
      // 「重新建一张」：留下的那份已经没了（连点两下）→ 第二下不再写一遍
      const fresh = input.fromIdTaken === undefined || input.fromIdTaken in (await idTakenDrafts(d));
      const wrote = input.text.trim() !== "" || input.images.length > 0;
      if (fresh && wrote) await appendToCardDraft(d, deps.now(), known.cardId, input.text, input.images);
      if (input.fromIdTaken !== undefined) await dropIdTakenDraft(d, input.fromIdTaken);
      // 「写一条」那份：面板发来的就是它的最新版（保存那一下）→ 已经接进去了，清掉；
      // 别的来路（重新建一张）→ 它是另写的一份，也接进去
      if (input.fromIdTaken === undefined && wrote) await clearNewDraft(d, url);
      else await adoptNewDraft(d, deps.now(), url, known.cardId);
      await pin(d, known.cardId, at);
      return { ok: true, cardId: known.cardId, created: false };
    }
  }

  const now = deps.now();
  const ids = await takenCardIds(d, library);
  const cardId = noteCardId(title, now, deps.timezone, (id) => ids.has(id));
  // cardSha 不放进种子 —— noteEdited 写它（种子里已经有这个 sha 的话，planCommit 会当成「另一台记过了」把 noteEdited 整条丢掉）
  const imported = input.imported === true;
  const seeded = await seedOfNewCard(cardId, title, input.text, now, url, imported);
  if (!seeded) return { ok: false, reason: t("bg.badCard") };
  const { entry, meta, sha } = seeded;

  const images = input.images.map((img) => ({ path: `${cardDir(cardId)}/${img.path}`, base64: img.base64 }));
  const lead: OutboxOp[] = [
    // fromCreate：远端已有这个 cardId 而不是自己推的（另一台同一分钟同名）→ 整条不写（commitPlan.idCollisions）
    { kind: "seedCards", cards: [{ cardId, meta, fromCreate: true }] },
    { kind: "recap", cardId, text: input.text, baseText: null, images, savedAt: now },
  ];
  const policy = await getKv<Policy>(d, "policy");
  if (imported) {
    // 导入的旧笔记撞号后重建：和 importNoteCards 一样不算完成（不记完成事件、不碰计划 / 轮次、没有 noteEdited）
    await commitCapture(d, { records: [], events: [], advances: [], entry: outboxEntry(deps, lead), library: [{ ...entry, cardSha: sha }] });
  } else if (policy) {
    const advanced = await lastAdvanceDay(d, cardId);
    const edit = createdNoteEdit(entry, sha, {
      reviewPlatforms: await reviewPlatformsOf(d),
      now,
      policy,
      advancedOn: () => advanced,
      writerId: deps.writerId,
      newEventId: () => deps.newId("evt"),
    });
    // 本地题库在 commitNoteEdits 里写（带上 cardSha / schedule），计划项、轮次照笔记改动那样抵扣
    await commitNoteEdits(deps, { policy, library: [...library, entry], edits: [edit], lead });
  } else {
    // 还没连上：没有规则就算不了完成（同 recordNoteEdits），只记下 cardSha
    const edit: OutboxOp = { kind: "noteEdited", cardId, cardSha: sha, updatedAt: now, schedule: null, event: null };
    await commitCapture(d, { records: [], events: [], advances: [], entry: outboxEntry(deps, [...lead, edit]), library: [{ ...entry, cardSha: sha }] });
  }
  // 阅读态马上是这份正文、图马上看得见（同 saveRecap；推上去之前远端刷新不会冲掉它，content.ts hasUnpushedRecap）
  await setKv(d, recapKey(cardId), { ...(await cachedRecap(d, cardId)), recap: input.text, recapSha: null, readAt: now });
  await cacheImages(d, images);
  // 纯笔记没有网页，不钉的话面板找不到它；网页卡钉在这一页上，和「当前标签页 = 这张卡」是同一张
  await pin(d, cardId, at);
  if (input.fromIdTaken !== undefined) await dropIdTakenDraft(d, input.fromIdTaken);
  // 「写一条」那份按网址存的草稿（draft.saveNewDraft）：建卡的正是它 → 不再需要；
  // 「重新建一张」建的是留下的那份，这一页另写的不能跟着清掉 → 接进新卡的草稿
  if (url !== null) {
    if (input.fromIdTaken === undefined) await clearNewDraft(d, url);
    else await adoptNewDraft(d, now, url, cardId);
  }
  return { ok: true, cardId, created: true };
}

/** 建卡要避开的 cardId：题库里有的 + 放弃掉的撞号 id（同一分钟再建同名的，不会又落回别人那张卡上；远端那张要等下次同步才进题库） */
async function takenCardIds(d: KernoDb, library: ReadonlyArray<LibraryEntry>): Promise<Set<string>> {
  return new Set([...library.map((e) => e.cardId), ...Object.keys(await idTakenDrafts(d))]);
}

/**
 * 新卡的 meta 种子 + 本地题库那一条（createCard 和导入共用）。种子和插件给手建笔记补的那份同一个函数。
 * withSha：种子里带不带 cardSha。建卡不带（noteEdited 写它）；导入带 —— 导入不记 noteEdited，
 * 不带的话推上去之后同步会把它当成「从没记过 cardSha」再排一条（多一个 commit）。
 */
async function seedOfNewCard(
  cardId: CardId,
  title: string,
  text: string,
  now: UnixSeconds,
  url: string | null,
  withSha: boolean,
): Promise<{ meta: CardMeta; entry: LibraryEntry; sha: string } | null> {
  const sha = await gitBlobSha(text);
  const platform = url !== null ? "web" : "note";
  const { cardSha: _sha, ...seed } = seedNoteMetaFromCard(cardId, text, now, sha);
  const meta: CardMeta = { ...seed, ...(withSha ? { cardSha: sha } : {}), kind: platform, title, ...(url !== null ? { source: { url, platform } } : {}) };
  const entry = entryFrom(cardMetaPath(cardId), "", JSON.stringify(encodeMeta(meta)));
  return entry ? { meta, entry, sha } : null;
}

/** 导入：一条 outbox（= 一个 commit）最多放几张新卡（spec 2026-12-03-kerno-onboarding-import-daily §4.2） */
export const IMPORT_BATCH = 50;

/**
 * 导入看不出题号的笔记：每篇建一张自己的笔记卡（kind note，没有 source.url）。spec §4.1.2 / §4.2。
 *
 * 和 createCard 同一套：cardId 生成（导入时刻 + 标题，撞名加后缀）、seedCards(fromCreate) + recap ——
 * 所以撞号保护照样生效（远端已是别的卡 → 整条隔离，不覆盖）。
 * 和 createCard 不同：**不算完成** —— 导入的是旧笔记，不记完成事件、不碰今天的计划和本轮进度、没有 noteEdited。
 * 每 IMPORT_BATCH 张一条 outbox；不发请求（推送由调用方 flushNow，outbox 串行一条一条推）。返回建了几张。
 */
export async function importNoteCards(
  deps: CardDeps,
  notes: ReadonlyArray<{ title: string; text: string; fileName?: string }>,
  opts: {
    /**
     * 跟每一批同一个事务落盘的 kv（drain 用：等待队列摘掉已建成的那几篇）。参数是到这一批为止建成了的下标。
     * 同一个事务 —— 中途断了，下次 drain 不会把建成的再建一遍
     */
    kvAfter?: (made: ReadonlySet<number>) => Record<string, unknown>;
  } = {},
): Promise<number> {
  const d = deps.db;
  const library = await allLibrary(d);
  const ids = await takenCardIds(d, library);
  const now = deps.now();
  let made = 0;
  const madeIdx = new Set<number>();
  for (let i = 0; i < notes.length; i += IMPORT_BATCH) {
    const seeds: Array<{ cardId: CardId; meta: CardMeta; fromCreate: true }> = [];
    const recaps: OutboxOp[] = [];
    const entries: LibraryEntry[] = [];
    const kv: Record<string, unknown> = {};
    const madeHere: number[] = [];
    for (const [j, note] of notes.slice(i, i + IMPORT_BATCH).entries()) {
      if (typeof note.text !== "string") continue;
      // 标题被拒（空、太长）不丢这篇：换成正文开头、再不行文件名（fix round 3）
      const title =
        cleanTitle(note.title) ??
        cleanTitle(titleFromText(note.text)) ??
        cleanTitle(note.fileName?.replace(/^.*[\\/]/, "").replace(/\.md$/i, "")) ??
        "Untitled";
      const cardId = noteCardId(title, now, deps.timezone, (id) => ids.has(id));
      const seeded = await seedOfNewCard(cardId, title, note.text, now, null, true);
      if (!seeded) continue;
      ids.add(cardId);
      madeHere.push(i + j);
      seeds.push({ cardId, meta: seeded.meta, fromCreate: true });
      recaps.push({ kind: "recap", cardId, text: note.text, baseText: null, images: [], savedAt: now });
      entries.push({ ...seeded.entry, cardSha: seeded.sha });
      // 阅读态马上是这份正文（同 createCard；推上去之前远端刷新不会冲掉它），也不用为它读 GitHub
      kv[recapKey(cardId)] = { ...(await cachedRecap(d, cardId)), recap: note.text, recapSha: null, readAt: now };
    }
    if (seeds.length === 0) continue;
    madeHere.forEach((k) => madeIdx.add(k));
    // 题库条目、阅读缓存和 outbox 一个事务（同 commitCapture）：不会出现「卡在面板上、却没排上推送」
    const after = opts.kvAfter?.(new Set(madeIdx)) ?? {};
    await commitCapture(d, { records: [], events: [], advances: [], entry: outboxEntry(deps, [{ kind: "seedCards", cards: seeds }, ...recaps]), kv: { ...kv, ...after }, library: entries });
    made += seeds.length;
  }
  return made;
}

/**
 * 推上去之后：新卡（建卡 / 导入）的 meta.json 已经在仓库里，本地题库那条的 blobSha 还空着 ——
 * 下一次同步会把它们全读一遍（一批 50 张就是 50 份 meta）。这里按 git 规则算推上去那份字节的 blob sha 回填。
 *
 * 只在「推上去那份读回来，和本地这条一模一样」时才填：中途改过名 / 改过来源 / 本机推算过自动升级的，
 * 本地这条和仓库那份不一样，填了 sha 下次同步就不会去读，本地就一直是错的 → 留空，照旧让同步重读。
 */
export async function backfillPushedMetaShas(
  d: KernoDb,
  pushed: ReadonlyArray<{ cardId: CardId; path: string; content: string }>,
): Promise<number> {
  let filled = 0;
  for (const p of pushed) {
    const local = (await d.get("library", p.cardId)) as LibraryEntry | undefined;
    if (!local || local.path !== p.path || local.blobSha !== "") continue;
    const sha = await gitBlobSha(p.content);
    const remote = entryFrom(p.path, sha, p.content);
    // metaSchedule = meta.json 里那份（schedule 可能是本机推算的自动升级，同步重读之后也会再推算一次）
    const { metaSchedule, ...rest } = local;
    const asInMeta = { ...rest, schedule: metaSchedule ?? local.schedule };
    if (!remote || jsonFile({ ...remote, blobSha: "" }) !== jsonFile(asInMeta)) continue;
    await putLibrary(d, [{ ...local, blobSha: sha }]);
    filled += 1;
  }
  return filled;
}

/**
 * 把一段写的东西接进一张已有卡的草稿（fix round 1：写的字不许悄悄没了）。
 * - 已有草稿：接在它后面（draft.joinKept，中间一条分隔线），图并进去
 * - 没有：和点「编辑」开出来的一样，从这张卡现在的正文起（基准 = 它此刻的 card.md），再接上 ——
 *   存下去两份都在，不会把另一台写的那份盖掉
 * 然后打开编辑（没在编辑别的卡时）：人马上看见自己写的东西去了哪。images 是相对卡片目录的 `assets/…`。
 */
async function appendToCardDraft(
  d: KernoDb,
  now: UnixSeconds,
  cardId: CardId,
  text: string,
  images: ReadonlyArray<{ path: string; base64: string }>,
): Promise<void> {
  const pendingImages = images.map((img) => ({ path: `${cardDir(cardId)}/${img.path}`, base64: img.base64 }));
  const draft = await getDraft(d, cardId);
  if (!draft && (await awaitingRemoteCard(d, cardId))) {
    // 这张卡本机还没读过、远端有 card.md：没有基准可起草稿（拿空的起，保存就盖掉远端那份，spec §10）。
    // 写的另存一份（同 idTakenDrafts / newDraft 的做法），缓存补上之后由 adoptPendingAppend 并进去
    const all = await pendingAppends(d);
    const had = all[cardId];
    all[cardId] = {
      text: had ? joinKept(had.text, text) : text,
      images: [...(had?.images ?? []), ...images].filter((img, i, xs) => xs.findIndex((x) => x.path === img.path) === i),
      at: now,
    };
    await setKv(d, PENDING_APPENDS_KEY, all);
    await cacheImages(d, pendingImages);
    return;
  }
  if (draft) {
    await putDraft(d, {
      ...draft,
      text: joinKept(draft.text, text),
      pendingImages: [...draft.pendingImages, ...pendingImages].filter((img, i, all) => all.findIndex((x) => x.path === img.path) === i),
      updatedAt: now,
    });
  } else {
    const cached = await cachedRecap(d, cardId);
    await putDraft(d, {
      cardId,
      text: joinKept(cached.recap ?? "", text),
      baseText: cached.recap,
      baseSha: cached.recapSha,
      pendingImages,
      updatedAt: now,
    });
  }
  await cacheImages(d, pendingImages);
  if (!(await getKv<{ cardId: string }>(d, "editing"))) await setKv(d, "editing", { cardId });
}

/** 本机没读过、远端有 card.md 的卡（recapFill.awaitingRemote） */
async function awaitingRemoteCard(d: KernoDb, cardId: CardId): Promise<boolean> {
  const cached = await getKv<ProblemContent>(d, recapKey(cardId));
  if (cached) return false;
  return awaitingRemote(await cachedRecap(d, cardId), (await d.get("library", cardId)) as LibraryEntry | undefined);
}

/**
 * 要接进一张还没读过的卡、只好先另存的那几段（appendToCardDraft）。键 = cardId。
 * images 是相对卡片目录的 `assets/…`（appendToCardDraft 的形状）。
 */
export const PENDING_APPENDS_KEY = "pendingAppends";
interface PendingAppend {
  text: string;
  images: Array<{ path: string; base64: string }>;
  at: UnixSeconds;
}

async function pendingAppends(d: KernoDb): Promise<Record<CardId, PendingAppend>> {
  return (await getKv<Record<CardId, PendingAppend>>(d, PENDING_APPENDS_KEY)) ?? {};
}

/**
 * 另存着的那段（pendingAppends）这张卡的缓存补上了：并进草稿（基准 = 读回来的那份，同点「编辑」），打开编辑，清掉另存的。
 * 缓存还空着、或者没有另存的 → 什么都不做（返回 false）。state 建面板时对显示着的那张调。
 */
export async function adoptPendingAppend(d: KernoDb, now: UnixSeconds, cardId: CardId): Promise<boolean> {
  const all = await pendingAppends(d);
  const kept = all[cardId];
  if (!kept || (await awaitingRemoteCard(d, cardId))) return false;
  // 缓存有了：appendToCardDraft 这回按它起草稿（或接在已有草稿后面）。先接进去再清，中途断了也不丢
  await appendToCardDraft(d, now, cardId, kept.text, kept.images);
  delete all[cardId];
  await setKv(d, PENDING_APPENDS_KEY, all);
  return true;
}

/**
 * 这一页「写一条」那份草稿（newDraft:<网址>）有了卡：接进那张卡的草稿，再清掉 newDraft。
 * 什么时候会这样：写到一半，另一台建的同一网址的卡同步进来了（state 建页面时调），
 * 或者「重新建一张」建 / 打开了这一网址的卡（createCard）。没有 newDraft 就什么都不做。
 */
export async function adoptNewDraft(d: KernoDb, now: UnixSeconds, url: string, cardId: CardId): Promise<void> {
  const nd = await getNewDraft(d, url);
  if (!nd) return;
  if (nd.text.trim() !== "" || nd.pendingImages.length > 0) await appendToCardDraft(d, now, cardId, nd.text, nd.pendingImages);
  await clearNewDraft(d, url);
}

/**
 * 撞号放弃掉的那张卡留下的正文（resolveIdTaken）：不挂在任何 cardId 上，面板据此给「重新建一张」
 * （按钮 Task 4 画；重新建 = createCard 带上 fromIdTaken）。键 = 放弃掉的那个 cardId。
 */
export const ID_TAKEN_DRAFTS_KEY = "idTakenDrafts";
export interface IdTakenDraft {
  title: string;
  /** 原来那张的种类（web / note）和归一化网址：「重新建一张」照这个建（网页卡 → 同一网址） */
  kind: string;
  url: string | null;
  text: string;
  /** 相对卡片目录的 `assets/…`（createCard 的 images 形状） */
  images: Array<{ path: string; base64: string }>;
  at: UnixSeconds;
  /** 撞号的是导入建的那张（种子没跟 noteEdited）：「重新建一张」照导入那样建，不记完成 */
  imported?: true;
}

export async function idTakenDrafts(d: KernoDb): Promise<Record<string, IdTakenDraft>> {
  return (await getKv<Record<string, IdTakenDraft>>(d, ID_TAKEN_DRAFTS_KEY)) ?? {};
}

async function dropIdTakenDraft(d: KernoDb, cardId: CardId): Promise<boolean> {
  const all = await idTakenDrafts(d);
  if (!(cardId in all)) return false;
  delete all[cardId];
  await setKv(d, ID_TAKEN_DRAFTS_KEY, all);
  return true;
}

/**
 * 建卡撞号的出口（spec 2026-12-03-kerno-generic-ui §3.4）：action "discard" = 放弃本机这张。
 *
 * 一个事务里：outbox 里碰这张卡的条目摘掉它那部分（只有它的整条删；一批里还有别的卡的照推，
 * 被拒那条剩下的退回 pending）、它的完成事件和推进记录删掉（没推上去过，留着会占今天的额度）、
 * 本机题库这条、阅读缓存、草稿、钉卡清掉、移出隔离。写的东西（草稿优先 —— 它比最后一次保存新或一样；
 * 没有就用最后一次保存的正文）留进 idTakenDrafts，面板「重新建一张」用。
 * 远端那张下次同步按「本机没有」读进题库，再建同名的 cardId 就会带后缀。零请求。
 */
export type IdTakenAction = "discard" | "drop" | "recreate";

/**
 * 面板笔记页上那两个按钮（子项目 3 Task 4）：
 * - `drop`「丢弃」：还在隔离就先 discard，再把留下的那份（idTakenDrafts）也扔掉 —— 一下点完，不留看不见的残余
 * - `recreate`「重新建一张」：还在隔离就先 discard，再拿留下的那份 createCard（带 fromIdTaken，新 cardId 会带后缀）
 * `discard` 照旧只放弃本机这张、留下写的东西。零请求（推送由调用方 flushNow）。
 */
export async function resolveIdTaken(
  deps: CardDeps,
  cardId: unknown,
  action: unknown,
  at: TabContext = NOWHERE,
): Promise<CardResult> {
  const d = deps.db;
  if (typeof cardId !== "string" || (action !== "discard" && action !== "drop" && action !== "recreate")) {
    return { ok: false, reason: t("bg.badCard") };
  }
  const quarantined = (await idTakenCards(d)).has(cardId);
  if (action === "discard") return quarantined ? discardIdTaken(deps, cardId) : { ok: false, reason: t("bg.badCard") };
  if (quarantined) {
    const r = await discardIdTaken(deps, cardId);
    if (!r.ok) return r;
  }
  const kept = (await idTakenDrafts(d))[cardId];
  if (!kept) return { ok: false, reason: t("bg.badCard") };
  if (action === "drop") {
    await dropIdTakenDraft(d, cardId);
    return { ok: true };
  }
  const r = await createCard(
    deps,
    {
      ...(kept.kind === "web" && kept.url ? { url: kept.url } : {}),
      title: kept.title,
      text: kept.text,
      images: kept.images,
      fromIdTaken: cardId,
      ...(kept.imported ? { imported: true } : {}),
    },
    at,
  );
  return r.ok ? { ok: true } : r;
}

async function discardIdTaken(deps: CardDeps, cardId: CardId): Promise<CardResult> {
  const d = deps.db;
  const taken = await idTakenCards(d);
  if (!taken.has(cardId)) return { ok: false, reason: t("bg.badCard") };
  const entry = (await allLibrary(d)).find((e) => e.cardId === cardId);
  const draft = await getDraft(d, cardId);
  const pinned = await getKv<Pinned>(d, PINNED_KEY);
  const editing = await getKv<{ cardId: string }>(d, "editing");
  const kept = await idTakenDrafts(d);

  const tx = d.transaction(["outbox", "events", "advances", "library", "kv"], "readwrite");
  const outbox = tx.objectStore("outbox");
  const touching = (await outbox.getAll())
    .filter((e) => e.status !== "synced" && cardIdsOfOps(e.ops).has(cardId))
    .sort((a, b) => a.createdAt - b.createdAt || (a.seq ?? 0) - (b.seq ?? 0));
  const recaps: Array<Extract<OutboxOp, { kind: "recap" }>> = [];
  // 导入建的卡：种子在，没有 noteEdited（createCard 建的总跟着一条 noteEdited，见 createCard / importNoteCards）
  const allOps = touching.flatMap((e) => e.ops);
  const imported =
    allOps.some((op) => op.kind === "seedCards" && op.cards.some((c) => c.cardId === cardId && c.fromCreate)) &&
    !allOps.some((op) => op.kind === "noteEdited" && op.cardId === cardId);
  for (const e of touching) {
    for (const op of e.ops) if (op.kind === "recap" && op.cardId === cardId) recaps.push(op);
    const ops = withoutCard(e.ops, cardId);
    if (ops.length === 0) await outbox.delete(e.opId);
    else await outbox.put({ ...e, ops, ...(e.lastError === ID_TAKEN_ERROR ? { status: "pending" as const, lastError: null, nextAttemptAt: null } : {}) });
  }
  const events = tx.objectStore("events");
  for (const ev of await events.getAll()) if (ev.cardId === cardId) await events.delete(ev.eventId);
  await tx.objectStore("advances").delete(cardId);
  await tx.objectStore("library").delete(cardId);

  const prefix = `${cardDir(cardId)}/`;
  const images = [...recaps.flatMap((r) => r.images), ...(draft?.pendingImages ?? [])]
    .map((img) => ({ path: img.path.startsWith(prefix) ? img.path.slice(prefix.length) : img.path, base64: img.base64 }))
    .filter((img, i, all) => ASSET.test(img.path) && all.findIndex((x) => x.path === img.path) === i);
  const text = draft?.text ?? recaps[recaps.length - 1]?.text ?? "";
  kept[cardId] = {
    title: entry?.title ?? cardId,
    kind: entry?.kind ?? "note",
    url: entry?.source?.url ? normalizeUrl(entry.source.url) : null,
    text,
    images,
    at: deps.now(),
    ...(imported ? { imported: true as const } : {}),
  };
  const kv = tx.objectStore("kv");
  await kv.put({ key: ID_TAKEN_DRAFTS_KEY, value: kept });
  await kv.put({ key: ID_TAKEN_KEY, value: [...taken].filter((id) => id !== cardId) });
  await kv.put({ key: draftKey(cardId), value: null });
  await kv.put({ key: recapKey(cardId), value: null });
  if (pinned?.cardId === cardId) await kv.put({ key: PINNED_KEY, value: null });
  if (editing?.cardId === cardId) await kv.put({ key: "editing", value: null });
  await tx.done;
  return { ok: true };
}

/**
 * 改标题：只改 meta.title，cardId 不变（链接不断，spec any-content「笔记页的属性」）。
 * LeetCode 卡拒绝：题名照原文（英文）写，公司回填还会把它改回去。
 */
export async function setTitle(deps: CardDeps, cardId: CardId, title: unknown): Promise<CardResult> {
  const clean = cleanTitle(title);
  if (!clean) return { ok: false, reason: t("bg.badTitle") };
  const entry = (await allLibrary(deps.db)).find((e) => e.cardId === cardId);
  if (!entry) return { ok: false, reason: t("bg.badCard") };
  if (entry.lc) return { ok: false, reason: t("bg.titleLocked") };
  if (entry.title === clean) return { ok: true };
  await putLibrary(deps.db, [{ ...entry, title: clean }]);
  await queueCardInfo(deps, { kind: "cardInfo", cardId, title: clean }, (m) => ({ ...m, title: clean }));
  return { ok: true };
}

/**
 * 建卡那条还没推上去：直接改它的种子（db.amendCreateSeed，一个 commit，也不会被先推的 cardInfo
 * 当成「远端没有」丢掉）；推上去了、或者正在推 → 另排一条 cardInfo（flush 让它等那条种子，outbox.waitsForSeed）——
 * 已经排着一条没领走的 cardInfo 就并进那条（db.amendPendingCardInfo），来回点不一下一条。
 */
async function queueCardInfo(deps: CardDeps, op: Extract<OutboxOp, { kind: "cardInfo" }>, patch: (m: CardMeta) => CardMeta): Promise<void> {
  if (await amendCreateSeed(deps.db, op.cardId, patch)) return;
  if (await amendPendingCardInfo(deps.db, op)) return;
  await commitCapture(deps.db, { records: [], events: [], advances: [], entry: outboxEntry(deps, [op]) });
}

/**
 * 来源：网页 ↔ 笔记（spec §3.2「自己的笔记」：kind note，source.url 保留）。
 * LeetCode 卡拒绝（身份来自题号）；没有网址的笔记改不成网页。
 */
export async function setSource(deps: CardDeps, cardId: CardId, platform: "web" | "note"): Promise<CardResult> {
  const entry = (await allLibrary(deps.db)).find((e) => e.cardId === cardId);
  if (!entry) return { ok: false, reason: t("bg.badCard") };
  if (entry.lc) return { ok: false, reason: t("bg.sourceLocked") };
  if (platform === "web" && !entry.source?.url) return { ok: false, reason: t("bg.sourceNoUrl") };
  if (platformOf(entry) === platform) return { ok: true };
  const { source: _s, ...rest } = entry;
  await putLibrary(deps.db, [{ ...rest, kind: platform, ...(entry.source?.url ? { source: { url: entry.source.url, platform } } : {}) }]);
  // 和 commitPlan 的 cardInfo 同一条规则：kind 换掉，source.url 有就留着、平台跟着换
  await queueCardInfo(deps, { kind: "cardInfo", cardId, platform }, (m) =>
    ({ ...m, kind: platform, ...(m.source?.url ? { source: { ...m.source, platform } } : {}) }));
  return { ok: true };
}

/** kv：面板钉住显示的卡 + 钉的时候当前标签页的地址（离开那个地址就作废） */
export const PINNED_KEY = "pinnedCard";
interface Pinned {
  cardId: CardId;
  url: string | null;
}

async function pin(d: KernoDb, cardId: CardId, at: TabContext): Promise<void> {
  await setKv(d, PINNED_KEY, { cardId, url: at.url });
  // tab 切到「笔记」：手动选择只在做出它的那张卡上有效（activeProblem.tabFor），和 setTab 记法一样
  await setKv(d, "manualTab", { tab: "problem", cardId: at.cardId });
}

/**
 * 今天列表的笔记行（没有网页可开）：侧栏切到「笔记」并显示这张卡（spec §2、§3.4）。
 * 纯本地：钉到 kv，下一次 getState / refreshShownRecap 都先看它（pinnedCard）。
 */
export async function showCard(d: KernoDb, cardId: CardId, at: TabContext): Promise<CardResult> {
  if (!(await allLibrary(d)).some((e) => e.cardId === cardId)) return { ok: false, reason: t("bg.badCard") };
  await pin(d, cardId, at);
  return { ok: true };
}

/**
 * 钉住的那张卡（ShownCard 形状，照题库现算：标题改了跟着变）。只在钉它时的那个标签页地址上有效 ——
 * 用户换了页面（到了有自己那张卡、或者「这页还没有笔记」的地方）就作废并清掉，再回来也不复活。
 * 手动选 tab 是同一个思路（activeProblem.tabFor：手动选择只在做出它的上下文里有效）。
 *
 * 地址变成 null 不算换页：焦点到了非浏览器窗口、标签页还没有地址，都是一时的 —— 钉子留着、照样显示。
 * 编辑着的时候不走到这里（heldCard 先给编辑着的那张）：钉子在编辑期间不作废，保存 / 放弃之后下一次再看地址。
 */
export async function pinnedCard(d: KernoDb, url: string | null): Promise<ShownCard & { cardId: CardId } | null> {
  return pinnedFrom(d, await getKv<Pinned>(d, PINNED_KEY), url);
}

async function pinnedFrom(d: KernoDb, p: Pinned | null, url: string | null): Promise<ShownCard & { cardId: CardId } | null> {
  if (!p) return null;
  if (url !== null && p.url !== url) {
    await setKv(d, PINNED_KEY, null);
    return null;
  }
  const entry = (await allLibrary(d)).find((e) => e.cardId === p.cardId);
  return entry ? shownOfEntry(entry) : null;
}

/**
 * 压在当前标签页前面显示的那张卡（activeProblem.shownProblem 的 held）。一条规则管两种：
 *
 * 1. **编辑着的卡**（kv editing）：切标签页不收起 —— LeetCode 卡和自己的笔记同一条规则（spec §10「正在编辑的卡
 *    切标签页不收起」）。哪怕新页面有自己的卡也一样：草稿虽然在，光标、撤销栈、输入法组合都只活在那个编辑器里。
 *    照题库现算；题库里没有：还没入库的 LeetCode 题 → 上次显示的那张恰好是它就用它；别的（卡被删了）→
 *    不压，跟当前标签页走（草稿还在 kv 里，下次打开这张卡的编辑照旧接上，不丢字）。
 * 2. 没在编辑：钉住的卡（pinnedCard）。
 *
 * 保存 / 关掉编辑器（editing 置 null）之后下一次重算就跟着当前标签页走。纯本地。
 */
export async function heldCard(d: KernoDb, url: string | null, last: ShownCard | null): Promise<ShownCard | null> {
  // 两个键一起读：心跳里这条路（index.ts shownCard）的读写节拍和请求锁快照绑在一起 ——
  // 多一次先后的 await 会让并发的两条 GitHub 请求换个先后（没编辑、没钉时和原来只读钉子一样快）
  const [editing, pinned] = await Promise.all([getKv<{ cardId: string }>(d, "editing"), getKv<Pinned>(d, PINNED_KEY)]);
  if (editing) {
    const entry = (await allLibrary(d)).find((e) => e.cardId === editing.cardId);
    if (entry) return shownOfEntry(entry);
    // 还没入库的 LeetCode 题（题目页上直接点了编辑）：题库里本来就没有，认上次显示的那张。
    // 网页 / 笔记卡一建就进题库，题库里没有 = 被删了 → 不压
    if (last?.lc && (await shownCardId(d, last)) === editing.cardId) return { ...last, cardId: editing.cardId };
  }
  return pinnedFrom(d, pinned, url);
}

function shownOfEntry(entry: LibraryEntry): ShownCard & { cardId: CardId } {
  return {
    cardId: entry.cardId,
    platform: platformOf(entry),
    title: entry.title,
    url: entry.source?.url ?? "",
    ...(entry.lc ? { lc: { problemId: entry.lc.problemId, slug: entry.lc.slug } } : {}),
  };
}

function outboxEntry(deps: Pick<CardDeps, "now" | "writerId" | "newId">, ops: OutboxOp[]) {
  return {
    opId: deps.newId("op"),
    writerId: deps.writerId,
    ops,
    status: "pending" as const,
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
    createdAt: deps.now(),
  };
}
