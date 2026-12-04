import { monthKey } from "../domain/dates.js";
import { cardMetaFromStored, decodeMeta, decodeMetaAt, encodeMeta } from "../domain/metaCodec.js";
import { COMPANY_ATTR, DIFFICULTIES, DIFFICULTY_ATTR, TECHNIQUE_ATTR, difficultyEditOk } from "../domain/attrNames.js";
import { parseCardTags } from "../content/cardTags.js";
import {
  coveragePath,
  dailyPlanPath,
  journeyPath,
  planVersionPath,
  policyPath,
  cardIdOfMetaPath,
  cardMetaPath,
  cardRecapPath,
  opCardId,
  problemIdOfCard,
  reviewsPath,
  roundPath,
  submissionsPath,
} from "../domain/paths.js";
import type {
  CapturedOp,
  CivilDate,
  OutboxOp,
  CardMeta,
  RepoFile,
} from "../domain/types.js";

export { opCardId };

/** 和迁移管线逐字节一致：键名排序、缩进 1、非 ASCII 不转义、带尾换行。 */
export function jsonFile(value: unknown): string {
  return JSON.stringify(sortDeep(value), null, 1) + "\n";
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, sortDeep((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

/**
 * captured op 落到哪张卡（spec 2026-12-03 §5「cardId 只有一条规则」）：收件时算好的 `cardId` 优先；
 * 旧队列里没带的照旧按题号 + slug（opCardId 的回退）。题号没解析出来 → null，不碰 meta。
 */
function capturedCardId(op: CapturedOp): string | null {
  if (op.cardId) return op.cardId;
  if (op.record.problemId === null) return null;
  return opCardId({ problemId: op.record.problemId, slug: op.record.slug });
}

export function requiredPaths(ops: readonly OutboxOp[], timezone: string): string[] {
  const paths = new Set<string>();
  const addMeta = (x: Parameters<typeof opCardId>[0]): void => {
    const id = opCardId(x);
    if (id !== null) paths.add(cardMetaPath(id));
  };
  for (const op of ops) {
    if (op.kind === "captured") {
      const month = monthKey(op.record.submittedAt, timezone);
      paths.add(submissionsPath(month));
      if (op.event) paths.add(reviewsPath(month));
      const id = capturedCardId(op);
      if (id !== null) paths.add(cardMetaPath(id));
    } else if (op.kind === "connect") {
      paths.add(journeyPath());
      if (op.event) paths.add(reviewsPath(monthKey(op.event.occurredAt, timezone)));
    } else if (op.kind === "plan") {
      paths.add(dailyPlanPath(op.plan.date));
      if (op.version) paths.add(planVersionPath(op.plan.planId, op.plan.revision));
    } else if (op.kind === "round") {
      paths.add(roundPath(op.round.roundId));
    } else if (op.kind === "companies") {
      for (const u of op.updates) addMeta(u);
    } else if (op.kind === "seedCards") {
      for (const c of op.cards) addMeta(c);
    } else if (op.kind === "recap") {
      const id = opCardId(op);
      if (id === null) continue;
      paths.add(cardRecapPath(id));
      paths.add(cardMetaPath(id));
      // 图的路径也要读 —— 不读就不知道它在不在远端，会重复写一遍
      for (const img of op.images) paths.add(img.path);
    } else if (op.kind === "review" || op.kind === "cardInfo") {
      paths.add(cardMetaPath(op.cardId));
    } else if (op.kind === "attrEdit") {
      for (const e of op.edits) paths.add(cardMetaPath(e.cardId));
    } else if (op.kind === "attrRename") {
      for (const id of op.cardIds) paths.add(cardMetaPath(id));
    } else if (op.kind === "journeyKeys") {
      paths.add(journeyPath());
    } else if (op.kind === "noteEdited") {
      paths.add(cardMetaPath(op.cardId));
      if (op.event) paths.add(reviewsPath(monthKey(op.event.occurredAt, timezone)));
    } else if (op.kind === "reschedule" || op.kind === "void") {
      addMeta(op);
      paths.add(reviewsPath(monthKey(op.event.occurredAt, timezone)));
    }
  }
  return [...paths];
}

/**
 * 这一条碰到哪些卡（写它的 meta / card.md / 图）。撞号隔离用（outbox.flush 按它整条扣下）：
 * 和 requiredPaths 认的是同一批 op，外加 recapImport 的各项（它靠树判断，不读文件）。
 */
export function cardIdsOfOps(ops: readonly OutboxOp[]): Set<string> {
  const ids = new Set<string>();
  const add = (x: Parameters<typeof opCardId>[0]): void => {
    const id = opCardId(x);
    if (id !== null) ids.add(id);
  };
  for (const op of ops) {
    if (op.kind === "captured") {
      const id = capturedCardId(op);
      if (id !== null) ids.add(id);
    } else if (op.kind === "companies") for (const u of op.updates) add(u);
    else if (op.kind === "seedCards") for (const c of op.cards) add(c);
    else if (op.kind === "recapImport") for (const it of op.items) add(it);
    else if (op.kind === "attrEdit") for (const e of op.edits) ids.add(e.cardId);
    else if (op.kind === "attrRename") for (const id of op.cardIds) ids.add(id);
    else if (
      op.kind === "recap" || op.kind === "review" || op.kind === "cardInfo" ||
      op.kind === "noteEdited" || op.kind === "reschedule" || op.kind === "void"
    ) add(op);
  }
  return ids;
}

export interface CommitInput {
  ops: readonly OutboxOp[];
  /** 基础提交上这些路径的当前内容；null 表示远端没有这个文件 */
  existing: Record<string, string | null>;
  writerId: string;
  opId: string;
  timezone: string;
  today: CivilDate;
  /**
   * 基础提交那棵树里所有文件的路径（只用 recapImport：判「已有 card.md」）。
   * 来自 treeEntries，和 readPaths 共用同一次树请求，不逐个读 blob。
   */
  remotePaths?: ReadonlySet<string>;
}

/**
 * 建卡的种子（fromCreate）落在远端已有 meta 的 cardId 上，而那份不是自己这条推上去的 → 撞号。
 *
 * 「自己的」：createdAt 和种子一样（建卡时刻到秒），或远端 card.md 就是这条要写的正文 ——
 * 上一次其实推成了、只是响应丢了，这次重试照常（种子跳过，其余各 op 是幂等的）。
 *
 * 为什么不在这里换一个后缀重写整条（re-id）：cardId 已经进了本机题库、阅读缓存、钉住的卡、图缓存，
 * 还有同一条里的完成事件和计划 / 轮次抵扣；只在 commit 里换号，本机和仓库就是两张卡。
 * 拒绝这一条、把正文交还给用户，不丢字也不盖别人。
 */
function createIdCollisions(ops: readonly OutboxOp[], existing: Record<string, string | null>): string[] {
  const out: string[] = [];
  for (const op of ops) {
    if (op.kind !== "seedCards") continue;
    for (const c of op.cards) {
      if (!c.fromCreate) continue;
      const key = cardMetaPath(c.cardId);
      const remote = readMetaAt(existing[key], key);
      if (!remote) continue;
      const text = ops.find((o) => o.kind === "recap" && opCardId(o) === c.cardId);
      const mine =
        (remote.createdAt != null && remote.createdAt === c.meta.createdAt) ||
        // 空正文不算证据：两张空卡的 card.md 一样，说明不了远端那张是这条推的
        (text?.kind === "recap" && text.text !== "" && existing[cardRecapPath(c.cardId)] === text.text);
      if (!mine) out.push(c.cardId);
    }
  }
  return out;
}

export function planCommit(input: CommitInput): {
  files: RepoFile[];
  message: string;
  /**
   * 撞上「远端那一版和我的基准对不上」的那些路径。**照样写**，只是报出来
   * 让面板说一句。
   *
   * 2026-12-01 改口：原先是「一个字都不写，标成 conflict，等人选」。
   * 改的理由是用 git 当存储白得的那件事 —— **被覆盖的那一版在 git 历史里还在**，
   * 所以「覆盖」在这里不等于「丢失」，不值得为它拦住一个人问一句。
   * 架构规格 §10 的「不能自动覆盖」跟着改口（见那一节的改口记录）。
   */
  overwritten: string[];
  /**
   * 建卡撞号（spec 2026-12-03-kerno-generic-ui §3.4）：建卡的种子要写的 cardId，远端已经是别的卡。
   * 非空时**一个文件都不写**（files 空）—— 照写的话 recap 会盖掉人家的 card.md、noteEdited 写进人家的 meta。
   * 由 flushOne 停下这条、把正文留进草稿。
   */
  idCollisions: string[];
} {
  const { ops, existing, timezone } = input;
  const idCollisions = createIdCollisions(ops, existing);
  if (idCollisions.length > 0) return { files: [], message: "", overwritten: [], idCollisions };
  const appended = new Map<string, string[]>();
  const written = new Map<string, string>();
  const metas = new Map<string, CardMeta>();
  /** 二进制文件（图）。和 written 分开，因为它们推上去时要标 base64 */
  const binary = new Map<string, string>();
  const overwritten: string[] = [];
  let archived = 0;
  let completed = 0;
  let recapCount = 0;
  let seeded = 0;
  let voidCount = 0;

  /** 这张卡当前的 meta（本 commit 里改过的优先，否则读远端）；op 认不出卡、或远端没有 → null */
  const metaOf = (op: Parameters<typeof opCardId>[0]): { key: string; base: CardMeta } | null => {
    const id = opCardId(op);
    if (id === null) return null;
    const key = cardMetaPath(id);
    const base = metas.get(key) ?? readMetaAt(existing[key], key);
    return base ? { key, base } : null;
  };

  const idsIn = (path: string, field: "submissionId" | "eventId"): Set<string> => {
    const raw = existing[path];
    const ids = new Set<string>();
    if (!raw) return ids;
    for (const line of raw.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      try {
        const v = JSON.parse(t) as Record<string, unknown>;
        const id = v[field];
        if (typeof id === "string") ids.add(id);
      } catch {
        // 坏行隔离：留着不动，也不因为它放弃追加
      }
    }
    return ids;
  };

  const appendOnce = (
    path: string,
    field: "submissionId" | "eventId",
    id: string,
    line: string,
  ): void => {
    const pending = appended.get(path) ?? [];
    if (idsIn(path, field).has(id)) return; // 远端已有，重试不补第二份
    if (pending.some((l) => (JSON.parse(l) as Record<string, unknown>)[field] === id)) return;
    pending.push(line);
    appended.set(path, pending);
  };

  const applyCaptured = (op: CapturedOp): void => {
    const { record } = op;
    const month = monthKey(record.submittedAt, timezone);
    archived += 1;
    appendOnce(submissionsPath(month), "submissionId", record.submissionId, JSON.stringify(record));

    if (op.event) {
      completed += 1;
      appendOnce(reviewsPath(month), "eventId", op.event.eventId, JSON.stringify(op.event));
    }
    const id = capturedCardId(op);
    if (id === null) return;

    const key = cardMetaPath(id);
    const base = metas.get(key) ?? readMetaAt(existing[key], key) ?? (op.metaSeed ? cardMetaFromStored(op.metaSeed) : null);
    if (!base) return; // 没有既有 meta 也没有种子：这条留给待分类，不凭空造一道题

    // 不存代码（2026-12-02 用户定）：不再追加 solutions、不写解法文件。
    // 旧字段不在这里删（会让只归档的提交也改 meta）—— kerno-data 已一次性清过
    const meta: CardMeta = { ...base };
    if (record.accepted) {
      meta.firstCompletedAt = minOrNull(meta.firstCompletedAt, record.submittedAt);
      meta.lastCompletedAt = maxOrNull(meta.lastCompletedAt, record.submittedAt);
      // 笔记层的两个时间（spec §13）：AC 也算一次修改
      meta.createdAt = minOrNull(meta.createdAt ?? null, record.submittedAt);
      meta.updatedAt = maxOrNull(meta.updatedAt ?? null, record.submittedAt);
    }
    if (op.schedule) meta.schedule = op.schedule;
    metas.set(key, meta);
  };

  for (const op of ops) {
    if (op.kind === "seedCards") {
      // 补 meta：远端已有（另一台电脑补过、或者用户自己写了）就不碰
      for (const c of op.cards) {
        const id = opCardId(c);
        if (id === null) continue;
        const key = cardMetaPath(id);
        const seed = cardMetaFromStored(c.meta);
        const remote = metas.get(key) ?? readMetaAt(existing[key], key);
        if (remote) {
          // 建卡的种子走到这里，远端那份就是自己上次推的（撞号的在 createIdCollisions 已经整条拒了）：
          // 上次推成了、响应丢了，重试之前改了名 / 改了来源（amendCreateSeed 改的是种子）——
          // 照 cardInfo 的样子把标题、kind、source 搬到远端那份上，不然这次改动就丢了。没变就不写（见下面）
          if (c.fromCreate && seed) metas.set(key, withSeedInfo(remote, seed));
          continue;
        }
        if (!seed) continue;
        metas.set(key, seed);
        seeded += 1;
      }
      continue;
    }
    if (op.kind === "companies") continue; // 第二遍处理，见下面
    if (op.kind === "coverage") {
      written.set(coveragePath(), jsonFile(op.coverage));
      continue;
    }
    if (op.kind === "plan") {
      // 当前计划会被覆盖（它就是「现在的样子」），版本快照不会 ——
      // 新 revision 写新文件，旧的一字不动（§7）。
      //
      // 但**只能前进**：outbox 里同一秒排队的两条会失序（见 db.ts 的 seq），
      // 而且另一端也可能比我新。实测撞过一次 —— revision 10 先推、9 后推，
      // 远端的「当前计划」最后停在 9，还带着一份过期的新题额度。
      // 一个会倒退的「当前」没法回答「现在该做哪些题」。
      const dailyPath = dailyPlanPath(op.plan.date);
      const remote = parseJson<{ revision?: unknown }>(existing[dailyPath]);
      const remoteRevision = typeof remote?.revision === "number" ? remote.revision : -1;
      // **同一个 revision 也要写，只要内容变了**（2026-12-02）。抵扣、撤销、
      // 跨午夜那一发改的是某一项的状态，不升 revision（设置和顺序都没变，
      // 没有新快照）。原先是严格的 >，于是远端那份一旦建好，这些改动
      // **永远推不上去** —— 本地对，iOS 读到的一直是「全部待做」。
      // 内容一字不差时仍然不写：重试不该把同一份再写一遍。
      // 同 revision 的两份谁先谁后由 outbox 的 seq 定（单写端，§11）。
      const body = jsonFile(op.plan);
      if (
        op.plan.revision > remoteRevision ||
        (op.plan.revision === remoteRevision && body !== existing[dailyPath])
      ) {
        written.set(dailyPath, body);
      }
      // version 为 null 是「只抵扣了一项」：设置和题目顺序都没变，没有新快照要写。
      if (op.version) {
        written.set(planVersionPath(op.plan.planId, op.plan.revision), jsonFile(op.version));
      }
      continue;
    }
    if (op.kind === "round") {
      // order / scope 开轮后不改；done 是投影，取并集 —— 重试、两端各记一笔都不丢。
      // 先看 written：同一批两条 round op（停旧轮 + 开新轮不同文件；同文件连记两次）后者叠在前者上。
      const path = roundPath(op.round.roundId);
      const remote = parseJson<{ done?: unknown }>(written.get(path) ?? existing[path]);
      // 换键之前推上去的轮次文件里 done 是题号：按单子里同题号的那张卡片换回来，认不出就丢
      const remoteDone = Array.isArray(remote?.done)
        ? (remote.done as unknown[])
            .map((id) =>
              typeof id === "string" ? id : op.round.order.find((c) => problemIdOfCard(c) === id) ?? null,
            )
            .filter((id): id is string => id !== null)
        : [];
      const done = [...remoteDone, ...op.round.done.filter((id) => !remoteDone.includes(id))];
      const body = jsonFile({ ...op.round, done });
      if (body !== existing[path]) written.set(path, body);
      continue;
    }
    if (op.kind === "recap") {
      const id = opCardId(op);
      if (id === null) continue; // 既没有 cardId 也没有题号的坏条目：不造 cards/lc-undefined-…
      const path = cardRecapPath(id);
      // **写之前先比**，但比出来不一样时**照样写**，只记一笔「覆盖了」。
      //
      // 比的是**内容**不是 blob SHA：planCommit 手里只有内容，而且比内容顺带
      // 消掉一类假冲突 —— 别人改了又改回来时 SHA 变过而内容没变，那不该报成覆盖。
      //
      // 为什么不再停下来问人（2026-12-01 改口）：**被覆盖的那一版在 git 历史里
      // 还在**。拦住一个人问「用你的还是用远端的」，代价是他必须当场想明白
      // 两版差在哪 —— 而答案几乎总是「用我正在写的这一版」。
      if ((existing[path] ?? null) !== op.baseText) overwritten.push(path);
      written.set(path, op.text);
      // 同一个 commit 更新 meta 的正文标签和修改时间（spec §13）。没有 meta 就不造
      const key = cardMetaPath(id);
      const base = metas.get(key) ?? readMetaAt(existing[key], key);
      if (base) {
        metas.set(key, {
          ...base,
          tags: parseCardTags(op.text),
          updatedAt: op.savedAt != null ? maxOrNull(base.updatedAt ?? null, op.savedAt) : base.updatedAt ?? null,
        });
      }
      // 图和正文进同一个 commit（§8）—— 半推上去的正文配不上图才是垃圾。
      for (const img of op.images) binary.set(img.path, img.base64);
      recapCount += 1;
      continue;
    }
    if (op.kind === "recapImport") {
      // 已有 card.md（树里有，或这一批里前面已经排了）→ 跳过，一个字不动。
      // 判断用的是这个 commit 所基于的树，不是本地猜的，别的设备写过也算。
      for (const it of op.items) {
        const id = opCardId(it);
        if (id === null) continue;
        const path = cardRecapPath(id);
        if (input.remotePaths?.has(path) !== false || written.has(path)) continue;
        written.set(path, it.text);
        recapCount += 1;
      }
      continue;
    }
    if (op.kind === "void") {
      // 照 reschedule 那一支：投影和产生它的事件进同一个 commit（§5.3 b）。
      // 原来那条完成事件**一个字不动** —— 撤销是追加的事实，不是删一行（§8）。
      const hit = metaOf(op);
      // 远端没有这道题：一次撤销不构成「新建一道题」的理由
      if (hit) metas.set(hit.key, { ...hit.base, schedule: op.schedule });
      appendOnce(
        reviewsPath(monthKey(op.event.occurredAt, timezone)),
        "eventId",
        op.event.eventId,
        JSON.stringify(op.event),
      );
      voidCount += 1;
      continue;
    }
    if (op.kind === "reschedule") {
      const hit = metaOf(op);
      // 远端没有这道题：一次改期不构成「新建一道题」的理由
      if (hit) metas.set(hit.key, { ...hit.base, schedule: op.schedule });
      // 投影和产生它的事件进同一个 commit —— 分两次推，中间崩一次仓库里就会出现
      // 一个没有来源的 dueAt，或者一条没有生效的事件（§5.3 a 对完成事件同理）。
      appendOnce(
        reviewsPath(monthKey(op.event.occurredAt, timezone)),
        "eventId",
        op.event.eventId,
        JSON.stringify(op.event),
      );
      continue;
    }
    if (op.kind === "review") {
      const key = cardMetaPath(op.cardId);
      const base = metas.get(key) ?? readMetaAt(existing[key], key) ?? null;
      if (!base) continue; // 远端没有这张卡的 meta：不凭一个开关造一张卡
      const { review: _r, ...rest } = base;
      metas.set(key, op.review ? (rest as typeof base) : { ...rest, review: false });
      continue;
    }
    if (op.kind === "cardInfo") {
      const key = cardMetaPath(op.cardId);
      const base = metas.get(key) ?? readMetaAt(existing[key], key) ?? null;
      if (!base) continue; // 远端没有这张卡的 meta：不凭一个标题造一张卡
      let next: CardMeta = op.title ? { ...base, title: op.title } : base;
      // 来源：LeetCode 卡不改；改成网页要有网址（笔记可以没有，source.url 有就留着）
      if (op.platform && !base.lc && (op.platform === "note" || base.source?.url)) {
        next = { ...next, kind: op.platform, ...(base.source?.url ? { source: { ...base.source, platform: op.platform } } : {}) };
      }
      metas.set(key, next);
      continue;
    }
    if (op.kind === "attrEdit") {
      for (const e of op.edits) {
        const key = cardMetaPath(e.cardId);
        const base = metas.get(key) ?? readMetaAt(existing[key], key) ?? null;
        if (!base || e.group.startsWith("@")) continue; // 远端没有这张卡：不凭属性造卡
        if (e.group === DIFFICULTY_ATTR) {
          // 难度单值、只认三个存储值：加了就是换掉远端那个（远端可能已被另一台改过）；坏值整条不写
          const add = e.add.filter((v) => (DIFFICULTIES as readonly string[]).includes(v));
          if (add.length !== e.add.length) continue;
          // LeetCode 卡只减不加（排着的旧 op）：不写 null（difficultyEditOk）
          if (!difficultyEditOk(base.lc !== undefined, add)) continue;
          metas.set(key, withAttrValues(base, e.group, (vs) => (add.length > 0 ? [add[add.length - 1]!] : vs.filter((v) => !e.remove.includes(v)))));
          continue;
        }
        metas.set(key, withAttrValues(base, e.group, (vs) => [...vs.filter((v) => !e.remove.includes(v)), ...e.add.filter((v) => !vs.includes(v) && !e.remove.includes(v))]));
      }
      continue;
    }
    if (op.kind === "attrRename") {
      if (isBuiltinGroup(op.from) || isBuiltinGroup(op.to)) {
        console.log(`[kerno] 公司 / 题型只改显示名，不改 meta 的键：${op.from} → ${op.to} 没写`);
        continue;
      }
      for (const id of op.cardIds) {
        const key = cardMetaPath(id);
        const base = metas.get(key) ?? readMetaAt(existing[key], key) ?? null;
        const from = base?.attrs[op.from];
        if (!base || !from) continue;
        const { [op.from]: _old, ...rest } = base.attrs;
        const merged = [...new Set([...(rest[op.to] ?? []), ...from])];
        metas.set(key, { ...base, attrs: { ...rest, [op.to]: merged } });
      }
      continue;
    }
    if (op.kind === "journeyKeys") {
      const base = parseJson<Record<string, unknown>>(existing[journeyPath()]);
      if (!base) continue; // 没连过的仓库：不凭一个排序造 journey.json
      const prev = written.get(journeyPath());
      written.set(journeyPath(), jsonFile({ ...(prev ? (JSON.parse(prev) as Record<string, unknown>) : base), ...op.set }));
      continue;
    }
    if (op.kind === "noteEdited") {
      const key = cardMetaPath(op.cardId);
      const base = metas.get(key) ?? readMetaAt(existing[key], key) ?? null;
      // 远端没有这张卡的 meta：不凭一次修改造一张卡。
      // 远端的 cardSha 已经是这一版：另一台电脑先记过了 —— 整条丢掉，完成也不重复写（spec §3）
      if (!base || base.cardSha === op.cardSha) continue;
      metas.set(key, {
        ...base,
        cardSha: op.cardSha,
        updatedAt: maxOrNull(base.updatedAt ?? null, op.updatedAt),
        ...(op.schedule ? { schedule: op.schedule } : {}),
      });
      if (op.event) {
        appendOnce(
          reviewsPath(monthKey(op.event.occurredAt, timezone)),
          "eventId",
          op.event.eventId,
          JSON.stringify(op.event),
        );
        completed += 1;
      }
      continue;
    }
    if (op.kind === "connect") {
      const base = parseJson<Record<string, unknown>>(existing[journeyPath()]) ?? {};
      written.set(journeyPath(), jsonFile({ ...base, ...op.journey }));
      written.set(policyPath(op.policy.policyVersion), jsonFile(op.policy));
      if (op.event) {
        // 规则快照和「它被启用了」这条记录进同一个 commit：
        // clone 下来的人在同一处看到规则本身和启用它的事实（§8.1）。
        const month = monthKey(op.event.occurredAt, timezone);
        appendOnce(reviewsPath(month), "eventId", op.event.eventId, JSON.stringify(op.event));
      }
      continue;
    }
    applyCaptured(op);
  }

  // 公司标签走第二遍：这样它和同一轮采集落在同一个 meta 上，而且**不依赖 ops 的先后**。
  // 放在第一遍里的话，「公司 op 排在采集 op 前面」就会读不到 metaSeed，那道新题的
  // 公司会被静默丢掉 —— 一个只在顺序变了之后才出现的 bug。
  let companyCount = 0;
  let withTopics = false;
  for (const op of ops) {
    if (op.kind !== "companies") continue;
    for (const u of op.updates) {
      const id = opCardId(u);
      if (id === null) continue;
      const key = cardMetaPath(id);
      const base = metas.get(key) ?? readMetaAt(existing[key], key) ?? null;
      // 远端没有这道题，这一轮也没有它的种子：公司查询不构成「新建一道题」的理由。
      if (!base) continue;
      // LeetCode 回 [] 时不抹掉已有的公司（回填会重问已经有公司的题）；
      // 没问过（null）的照旧写 []：「问过了，没有」是结论。
      const had = base.attrs[COMPANY_ATTR];
      const companies = u.companies.length > 0 || !had ? [...u.companies] : had;
      metas.set(key, {
        ...base,
        attrs: {
          ...base.attrs,
          [COMPANY_ATTR]: companies,
          ...(u.techniques !== undefined ? { [TECHNIQUE_ATTR]: [...u.techniques] } : {}),
          ...(u.difficulty ? { [DIFFICULTY_ATTR]: [u.difficulty] } : {}),
        },
        ...(u.title ? { title: u.title } : {}),
      });
      companyCount += 1;
      if (u.techniques !== undefined) withTopics = true;
    }
  }

  // 一律写 v3（spec §13）：碰过的 meta 就换新格式
  // 但**内容没变就不写**：只为换格式而改文件，会让「什么都没变」的重试产生一个 commit。
  // 存量由迁移脚本一次转完，不靠这里顺手改。
  for (const [key, meta] of metas) {
    const body = jsonFile(encodeMeta(meta));
    const before = readMetaAt(existing[key], key);
    if (before && jsonFile(encodeMeta(before)) === body) continue;
    written.set(key, body);
  }

  // 和远端一字不差的文件不进计划。重推一条已经到过远端的队列（响应丢了、worker 被杀）
  // 否则会产生一个内容完全相同的空 commit。
  const files: RepoFile[] = [...written]
    .filter(([path, content]) => existing[path] !== content)
    .map(([path, content]) => ({ path, content }));
  for (const [path, content] of binary) {
    // 已经在远端的图不重复写（同一张图粘两次是同一个哈希、同一条内容）
    if (existing[path] === content) continue;
    files.push({ path, content, encoding: "base64" });
  }
  for (const [path, lines] of appended) {
    if (lines.length === 0) continue;
    const prev = existing[path] ?? "";
    const head = prev.length === 0 || prev.endsWith("\n") ? prev : prev + "\n";
    files.push({ path, content: head + lines.join("\n") + "\n" });
  }

  // 回填那一轮一条提交都没归档、一题都没完成，报成「归档 0 条 · 完成 0 题」
  // 等于在 git log 里留一排看不出干了什么的提交。
  const companySegment =
    companyCount > 0 ? ` · ${withTopics ? "LeetCode 标签" : "公司标签"} ${companyCount} 题` : "";
  const recapSegment =
    (recapCount > 0 ? ` · 题解 ${recapCount} 题` : "") + (seeded > 0 ? ` · 补 meta ${seeded} 题` : "");
  // 只有撤销的那一笔不报「归档 0 条 · 完成 0 题」—— 在 git log 里它读起来像
  // 「什么都没干」，而它干的恰恰是把一次完成收回去。
  const voidSegment = voidCount > 0 ? `撤销 ${voidCount} 次完成` : "";
  // 改设置、开 / 停轮次、重排今天这些也不是「归档 0 条 · 完成 0 题」（真机 2026-12-02：
  // 来回切了几次复习方式，git log 里一排 18 条看不出干了什么的提交）。
  const extras = changeSegments(ops);
  const head =
    archived === 0 && completed === 0 && (voidCount > 0 || extras.length > 0)
      ? [voidSegment, ...extras].filter(Boolean).join(" · ") + companySegment + recapSegment
      : `归档 ${archived} 条提交 · 完成 ${completed} 题${companySegment}${recapSegment}` +
        (voidCount > 0 ? ` · ${voidSegment}` : "");
  const message =
    `kerno: ${head} · ${input.today}\n\n` +
    `Kerno-Op-Id: ${input.opId}\n` +
    `Kerno-Writer: ${input.writerId}\n`;

  return { files, message, overwritten, idCollisions };
}

/** 提交说明里「这一笔改了什么」—— 只用在没有归档、没有完成的那些提交上 */
function changeSegments(ops: readonly OutboxOp[]): string[] {
  const out: string[] = [];
  let rescheduled = 0;
  for (const op of ops) {
    if (op.kind === "connect") out.push(op.event ? "改设置" : "连接仓库");
    else if (op.kind === "round") {
      const r = op.round;
      out.push(
        r.status === "stopped" ? `停第 ${r.number} 轮`
          : r.status === "finished" ? `第 ${r.number} 轮做完`
            : r.done.length === 0 ? `开第 ${r.number} 轮` : `第 ${r.number} 轮进度`,
      );
    } else if (op.kind === "plan") out.push(op.version ? `今天的计划第 ${op.plan.revision} 版` : "今天的计划");
    else if (op.kind === "reschedule") rescheduled += 1;
    else if (op.kind === "attrEdit") out.push(`改属性 ${new Set(op.edits.map((e) => e.cardId)).size} 张卡`);
    else if (op.kind === "cardInfo") out.push(op.platform ? "改来源" : "改标题");
    else if (op.kind === "attrRename") out.push(`属性改名 ${op.from} → ${op.to}`);
    else if (op.kind === "journeyKeys") out.push("改属性排列");
  }
  if (rescheduled > 0) out.push(`改期 ${rescheduled} 题`);
  return [...new Set(out)];
}

const isBuiltinGroup = (g: string): boolean => g === COMPANY_ATTR || g === TECHNIQUE_ATTR;

/**
 * 仓库里 `path` 那份 meta。cardId 取路径里的文件夹名：没写 cardId 的旧笔记 meta
 * 也照样读得出来（改造前 decodeMeta 不要 cardId；core-generic §3.1）。
 */
/** 建卡种子里用户能改的那几项（标题、kind、source）搬到远端那份 meta 上（cardInfo 的规则：网址有就留着） */
function withSeedInfo(remote: CardMeta, seed: CardMeta): CardMeta {
  const { source: _s, ...rest } = remote;
  const source = seed.source ?? remote.source;
  return { ...rest, title: seed.title, kind: seed.kind, ...(source ? { source } : {}) };
}

function readMetaAt(raw: string | null | undefined, path: string): CardMeta | null {
  const id = cardIdOfMetaPath(path);
  return id ? decodeMetaAt(raw, id) : decodeMeta(raw);
}

/**
 * 改一张卡某个属性的值。公司 / 题型减到空也留 `[]`（键存在 = 用户改过，LeetCode 不再填，
 * spec any-content §7）；用户建的属性减到空就去掉这个键（meta 里不留空键）。
 */
function withAttrValues(meta: CardMeta, group: string, f: (vs: string[]) => string[]): CardMeta {
  const { [group]: cur, ...rest } = meta.attrs;
  const next = f(cur ?? []);
  if (isBuiltinGroup(group)) return { ...meta, attrs: { ...meta.attrs, [group]: next } };
  return { ...meta, attrs: next.length > 0 ? { ...rest, [group]: next } : rest };
}

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function maxOrNull(a: number | null, b: number): number {
  return a === null ? b : Math.max(a, b);
}

function minOrNull(a: number | null, b: number): number {
  return a === null ? b : Math.min(a, b);
}
