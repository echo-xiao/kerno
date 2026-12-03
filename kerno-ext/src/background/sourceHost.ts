// src/background/sourceHost.ts
import { LC_PREFIX } from "../platforms/leetcode/keys.js";
import type { SourceHost } from "../platforms/host.js";
import type { UnixSeconds } from "../domain/types.js";
import { allLibrary, commitCapture, getKv, knownSubmissionIds, putLibrary, setKv, type KernoDb } from "../store/db.js";

/**
 * SourceHost 的实现（spec 2026-12-03-kerno-adapters-pipeline §4）：适配器经它碰本机数据。
 *
 * 读写的就是原来各模块直接调的那几个 store/db.ts 函数，一个不多 —— 搬家前后本机读写的顺序、
 * outbox 条目的形状逐字一样（captureGolden / requestLock 快照锁着）。
 */
export interface HostOpts {
  now?: () => UnixSeconds;
  sleep?: (ms: number) => Promise<void>;
  newId?: (prefix: string) => string;
  /**
   * 排队署名。只有要 queueOps 的调用方（心跳里的回溯 / 标签回填）给 —— 它们原来就是先
   * `await getWriterId(d)` 再开跑，这里照旧由调用方先取好，不改 writerId 第一次落盘的时机。
   */
  writerId?: string;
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
    submissions: { knownIds: () => knownSubmissionIds(d) },
  };
}

/** LeetCode 的 host：kv 自动加 `lc:` */
export function lcHost(d: KernoDb, opts: HostOpts = {}): SourceHost {
  return makeSourceHost(d, LC_PREFIX, opts);
}
