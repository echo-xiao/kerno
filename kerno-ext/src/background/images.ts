import { imageRefs, imageRepoPath, mimeOf } from "../content/imageRefs.js";
import { getKv, setKv, type KernoDb } from "../store/db.js";

/**
 * 题解里的图：本地缓存，按仓库路径存 base64。
 *
 * **图按路径不可变**：文件名是内容哈希（粘图时算的），同一路径永远是同一张图，
 * 所以读过一次就不再读 —— 这条路上**没有**「变了没有」的请求。
 *
 * 请求只发生在读题解的那一刻（refreshRecap），只读缺的，一次最多 MAX_PER_CALL 张。
 * 算面板状态（imageMap）**零网络**。见 memory: never-risk-rate-limits-or-bans。
 */
const key = (path: string): string => `img:${path}`;
const MAX_PER_CALL = 10;

export interface ImageDeps {
  db: KernoDb;
  readBinary: (ref: string, path: string) => Promise<string | null>;
}

export async function cacheImages(
  db: KernoDb,
  images: ReadonlyArray<{ path: string; base64: string }>,
): Promise<void> {
  for (const img of images) {
    if (mimeOf(img.path)) await setKv(db, key(img.path), img.base64);
  }
}

/** 读缺的图，返回读到了几张。一张失败不挡别的，也不让整份题解失败。 */
export async function fetchMissingImages(
  deps: ImageDeps,
  ref: string,
  dir: string,
  md: string,
): Promise<number> {
  let got = 0;
  let asked = 0;
  for (const src of imageRefs(md)) {
    const path = imageRepoPath(dir, src);
    if (!path || !mimeOf(path)) continue;
    if ((await getKv<string>(deps.db, key(path))) !== null) continue;
    if (asked >= MAX_PER_CALL) break; // 剩下的下一次读题解时再读
    asked++;
    try {
      const b64 = await deps.readBinary(ref, path);
      if (b64 === null) {
        console.log(`[kerno] 图不在仓库里：${path}`);
        continue;
      }
      await setKv(deps.db, key(path), b64);
      got++;
    } catch (err) {
      console.log(`[kerno] 读图失败 ${path}:`, String(err));
    }
  }
  return got;
}

/** 题解里写的相对路径 → 能直接放进 <img src> 的 data URL。只读本地缓存。 */
export async function imageMap(db: KernoDb, dir: string, md: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const src of imageRefs(md)) {
    const path = imageRepoPath(dir, src);
    const mime = path ? mimeOf(path) : null;
    if (!path || !mime) continue;
    const b64 = await getKv<string>(db, key(path));
    if (b64 !== null) out[src] = `data:${mime};base64,${b64}`;
  }
  return out;
}
