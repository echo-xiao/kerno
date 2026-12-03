/**
 * card.md 正文里的 #标签（spec §3 / §13）。
 *
 * - `#` 后跟非空白字符，`/` 分层：`#面试/字节`。
 * - 行首 `# ` / `## ` 是标题，不算；``` 代码块里的不算（`#include`）。
 * - `#` 前面紧挨着字母数字的不算（`C#`、URL 里的锚点 `a#b`）。
 * - 尾部标点去掉：`#回溯，` → 回溯。
 */
const TAG = /(^|[^\p{L}\p{N}_&/#])#([^\s#<>*\[\]()（）"'`]+)/gu;
const TRAILING = /[，。；、！？,.;:：!?)）\]」』"'`*]+$/u;

export function parseCardTags(md: string): string[] {
  const out: string[] = [];
  let fence = false;
  for (const line of md.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    if (/^\s{0,3}#{1,6}\s/.test(line)) continue;
    // 行内代码里的也不算
    const text = line.replace(/`[^`]*`/g, " ");
    for (const m of text.matchAll(TAG)) {
      const tag = m[2]!.replace(TRAILING, "").replace(/\/+$/, "");
      if (tag && !/^\d+$/.test(tag) && !out.includes(tag)) out.push(tag);
    }
  }
  return out;
}
