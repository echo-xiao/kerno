// src/background/sourceHost.ts
import { LC_PREFIX } from "../platforms/leetcode/keys.js";
import type { SourceHost } from "../platforms/host.js";
import type { CardId, CardMeta, UnixSeconds } from "../domain/types.js";
import { intake, type IntakeDeps } from "./intake.js";
import { allLibrary, commitCapture, getKv, knownSubmissionIds, putLibrary, setKv, type KernoDb } from "../store/db.js";

/**
 * SourceHost 的实现（spec 2026-12-03-kerno-adapters-pipeline §4）：适配器经它碰本机数据。
 *
 * 读写的就是原来各模块直接调的那几个 store/db.ts 函数，一个不多 —— 搬家前后本机读写的顺序、
 * outbox 条目的形状逐字一样（captureGolden / requestLock 快照锁着）。
 */
export interface HostOpts {
  now?: () => UnixSeconds;
  /** 不给就是真的 setTimeout —— 测试要给一个不停的，否则回溯 / 标签回填真的会等上几秒 */
  sleep?: (ms: number) => Promise<void>;
  newId?: (prefix: string) => string;
  /**
   * 排队署名。只有要 queueOps 的调用方（心跳里的回溯 / 标签回填）给 —— 它们原来就是先
   * `await getWriterId(d)` 再开跑，这里照旧由调用方先取好，不改 writerId 第一次落盘的时机。
   */
  writerId?: string;
  /** 读仓库里的 meta（index.ts 用 GitHub 读）。只有采集要；没给的 host 调 readMeta 会抛错 */
  readMeta?: (cardId: CardId) => Promise<CardMeta | null>;
  /** 收件分类要的：policy、接入时间、当前轮次。只有采集要；只归档 / 只排 op 的批用不到 */
  classify?: IntakeDeps["classify"];
}

const realNow = (): UnixSeconds => Math.floor(Date.now() / 1000);
const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const realNewId = (prefix: string): string => `${prefix}-${crypto.randomUUID()}`;

/** `prefix` 是 kv 前缀（含冒号）：LeetCode 是 "lc:" */
export function makeSourceHost(d: KernoDb, prefix: string, opts: HostOpts = {}): SourceHost {
  const now = opts.now ?? realNow;
  const newId = opts.newId ?? realNewId;
  return {
    now,
    sleep: opts.sleep ?? realSleep,
    kv: {
      get: <T>(key: string) => getKv<T>(d, prefix + key),
      put: (key, value) => setKv(d, prefix + key, value),
    },
    coreKv: {
      get: <T>(key: string) => getKv<T>(d, key),
    },
    library: () => allLibrary(d),
    putLibrary: (entries) => putLibrary(d, entries),
    async queueOps({ records, ops }) {
      if (opts.writerId === undefined) throw new Error("SourceHost.queueOps：这个 host 没给 writerId，不能排队");
      await commitCapture(d, {
        records,
        events: [],
        advances: [],
        entry: {
          opId: newId("op"),
          writerId: opts.writerId,
          ops,
          status: "pending",
          attempts: 0,
          nextAttemptAt: null,
          lastError: null,
          createdAt: now(),
        },
      });
    },
    async readMeta(cardId) {
      if (!opts.readMeta) throw new Error("SourceHost.readMeta：这个 host 没给 readMeta");
      return opts.readMeta(cardId);
    },
    async intake(batch) {
      if (opts.writerId === undefined) throw new Error("SourceHost.intake：这个 host 没给 writerId，不能排队");
      return intake(d, prefix, { now, newId, writerId: opts.writerId, classify: opts.classify }, batch);
    },
    submissions: { knownIds: () => knownSubmissionIds(d) },
  };
}

/** LeetCode 的 host：kv 自动加 `lc:` */
export function lcHost(d: KernoDb, opts: HostOpts = {}): SourceHost {
  return makeSourceHost(d, LC_PREFIX, opts);
}
