import type { LocalCard, LocalCtx, PlatformAdapter } from "../platforms/types.js";
import type { KernoDb } from "../store/db.js";

/**
 * LocalCtx 的生产构建（spec 2026-12-03-kerno-adapters-pipeline §3）：适配器的 cardIdFor / detectTab 只看本机数据。
 *
 * `kv` 和 SourceHost.kv 一样自动加适配器前缀 —— 适配器只写短名（LeetCode 是 LC_KEY）。
 * `rows` 是本机 kv 的真键名 → 值。
 */
export function makeLocalCtx(library: readonly LocalCard[], rows: Readonly<Record<string, unknown>>, prefix: string): LocalCtx {
  return { library, kv: (key) => rows[prefix + key] };
}

/**
 * 读出这个适配器前缀下的 kv，连同给定的题库包成 LocalCtx。纯本地、零网络。
 * 给了 `keys`（短名）就只按键读这几个；不给读整个前缀（一次按键范围的 getAll）。
 * 题库由调用方给：它多半已经读过了（allLibrary 要补难度，不该为这里再读一遍）。
 */
export async function localCtxFor(
  d: KernoDb,
  adapter: PlatformAdapter,
  library: readonly LocalCard[],
  keys?: readonly string[],
): Promise<LocalCtx> {
  const prefix = adapter.kvPrefix;
  const got = keys
    ? (await Promise.all(keys.map((k) => d.get("kv", prefix + k)))).filter((r) => r !== undefined)
    : await d.getAll("kv", IDBKeyRange.bound(prefix, `${prefix}\uffff`));
  const rows: Record<string, unknown> = {};
  for (const r of got) rows[r.key] = r.value;
  return makeLocalCtx(library, rows, prefix);
}
