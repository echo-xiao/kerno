/**
 * IndexedDB v7：LeetCode 的 kv 收到 `lc:` 前缀下（spec 2026-12-03-kerno-adapters-pipeline §7）。
 *
 * 新旧名都**写死在这里**，不引 platforms/leetcode/keys.ts：迁移是冻结的历史步骤，
 * 以后 keys.ts 再改名得另加一步，不能让这一步跟着变。测试保证两边现在一致。
 *
 * 本机、零网络、可重复跑（中间构建可能已经升过一半）：
 * - 旧键在、新键不在 → 值原样搬过去，删旧键；
 * - 新键已在 → 只删旧键，新值不动；
 * - 旧键不在 → 不动。
 * 值一个字节都不改 —— 在途的 historyBackfill（offset / archived / oldestSeen / pausedUntil / backoff …）
 * 接着翻，不从头、不当成补完。
 *
 * 跑在 versionchange 事务里，**不抛**：抛了整个升级回滚、扩展打不开库。单个键出错只打一行日志，
 * 那个键留在旧名下（下次 openDb 不会再跑这一步，但留着的只是一份读不到的旧值，不坏别的）。
 */
export const LC_KV_V7: ReadonlyArray<readonly [old: string, next: string]> = [
  ["leetcodeEnabled", "lc:enabled"],
  ["lcLastRunAt", "lc:lastRunAt"],
  ["lastLoginState", "lc:loginState"],
  ["firstRunDone", "lc:firstRunDone"],
  ["firstCapture", "lc:firstCapture"],
  ["coverage", "lc:coverage"],
  ["slugMap", "lc:slugMap"],
  ["historyBackfill", "lc:historyBackfill"],
  ["lcCatalog", "lc:catalog"],
  ["lcCatalogFailedAt", "lc:catalogFailedAt"],
  ["lcSolvedCount", "lc:solvedCount"],
  ["lcTopicsDone", "lc:topicsDone"],
  ["lcTopicsFailCount", "lc:topicsFailCount"],
  ["companyFailedAt", "lc:companyFailedAt"],
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function upgradeKvV7(tx: any): Promise<void> {
  const kv = tx.objectStore("kv");
  for (const [old, next] of LC_KV_V7) {
    try {
      const row = (await kv.get(old)) as { key: string; value: unknown } | undefined;
      if (row === undefined) continue;
      // 用 getKey 判「在不在」：新键的值可能就是 null / false / 0
      if ((await kv.getKey(next)) === undefined) await kv.put({ key: next, value: row.value });
      await kv.delete(old);
    } catch (err) {
      console.log(`[kerno] v7 升级：${old} → ${next} 没搬成，留在旧名下`, err);
    }
  }
}
