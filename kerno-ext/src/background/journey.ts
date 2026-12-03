/**
 * journey.json 两台电脑一致（spec 2026-12-03-kerno-attr-editor §2）。
 *
 * - 远端变了就拉回本机：树本来就在读（零请求），journey.json 的 blob sha 和 kv `journeySha`
 *   一样就不读；不一样才多 1 个 GraphQL 请求。
 * - 「改设置」（connect op）只带连接 / 规则那几个键 —— commitPlan 是 `{...远端, ...op.journey}`，
 *   带上本机整份就会拿本机旧的 scopeRows 盖掉另一台刚写的。
 */
import type { Journey } from "../domain/types.js";
import { journeyPath } from "../domain/paths.js";
import { getKv, setKv } from "../store/db.js";
import type { LibraryDeps } from "./library.js";

export const JOURNEY_SHA_KEY = "journeySha";

export async function syncJourney(deps: LibraryDeps): Promise<{ read: boolean }> {
  const commitSha = await deps.head();
  const entry = (await deps.tree(commitSha)).find((e) => e.path === journeyPath());
  if (!entry) return { read: false };
  if ((await getKv<string>(deps.db, JOURNEY_SHA_KEY)) === entry.sha) return { read: false };
  const raw = (await deps.readMetas(commitSha, [journeyPath()]))[journeyPath()];
  if (raw === null || raw === undefined) return { read: false };
  let remote: Record<string, unknown>;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("不是对象");
    remote = v as Record<string, unknown>;
  } catch (err) {
    // 读不懂就不动本机那份，也不记 sha（修好了下次照样读）
    console.log("[kerno] journey.json 读不懂，本机设置不动:", String(err));
    return { read: false };
  }
  const local = (await getKv<Record<string, unknown>>(deps.db, "journey")) ?? {};
  await setKv(deps.db, "journey", { ...local, ...remote });
  await setKv(deps.db, JOURNEY_SHA_KEY, entry.sha);
  return { read: true };
}

const CONNECT_KEYS = [
  "schemaVersion",
  "domain",
  "contentRoot",
  "createdAt",
  "activeWriterId",
  "captureEpochStartedAt",
  "currentPolicyVersion",
] as const;

/** connect op 里只放这几个键（本机 kv 照旧整份） */
export function connectJourneyKeys(j: Journey): Journey {
  const out: Record<string, unknown> = {};
  for (const k of CONNECT_KEYS) if (k in j) out[k] = j[k];
  return out as Journey;
}
