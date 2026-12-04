import { t } from "../i18n/index.js";

/** journey.json 的 `platformNames`（spec 2026-12-03-kerno-generic-ui §5）：平台键 → 用户改的显示名 */
export type PlatformNames = Readonly<Record<string, string>>;

/** 从 journey 里取 platformNames。只收非空字串，截到 40 字（同 router 写入的上限：别处改的 journey.json 不受那道闸）；没有 / 坏的就是空表（= 全用缺省名） */
export function platformNamesOf(journey: unknown): PlatformNames {
  const raw = (journey as { platformNames?: unknown } | null | undefined)?.platformNames;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (typeof v === "string" && v.trim() !== "") out[k] = v.trim().slice(0, 40);
  return out;
}

/**
 * 来源标签，全扩展只这一处算（spec §2：原先 queueView / scope / view / dom 四份）。
 *
 * - 网页卡给了地址 → 域名（去 www.，稿子 zhihu.com）。**改名盖不掉域名**：选择页改的是「网页」这个
 *   来源值的名字，而网页卡在今天列表上显示的值本来就是域名，不是「网页」（稿子 demo 3436）。
 * - 其余：platformNames 改过名用改名，否则 LeetCode / 笔记 / 网页，别的平台原样。
 * 不给 url 就是按「平台」说（选择页、属性卡的来源值）。
 */
export function platformLabel(platform: string, opts: { url?: string | null; names?: PlatformNames } = {}): string {
  if (platform === "web" && opts.url) {
    const host = hostOf(opts.url);
    if (host) return host;
  }
  const renamed = opts.names?.[platform];
  if (renamed) return renamed;
  if (platform === "leetcode") return "LeetCode";
  if (platform === "note") return t("platform.note");
  if (platform === "web") return t("platform.web");
  return platform;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}
