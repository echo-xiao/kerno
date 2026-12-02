import { parseMarkdown, type Inline } from "./markdown.js";

/**
 * 题解里引用的**仓库内**图片（相对路径），去重、按出现顺序。
 *
 * 只收相对路径：http(s) 的图不在仓库里，data: 的已经是图本身。
 * 写进题解的路径是 `assets/<hash>.png`，相对于题目目录 —— GitHub 渲染
 * review.md 时就是这么解析的；面板里不解析的话 `<img src>` 会相对于
 * chrome-extension://…/ 去找，于是一张都显示不出来（2026-12-02 真机）。
 */
export function imageRefs(md: string): string[] {
  const out: string[] = [];
  const walk = (nodes: Inline[]): void => {
    for (const n of nodes) {
      if (n.kind === "image") {
        if (!/^(https?:|data:)/i.test(n.src) && !out.includes(n.src)) out.push(n.src);
      } else if (n.kind === "strong" || n.kind === "mark" || n.kind === "link") {
        walk(n.children);
      }
    }
  };
  for (const b of parseMarkdown(md)) {
    if (b.kind === "heading" || b.kind === "paragraph") walk(b.inline);
    else if (b.kind === "list") for (const item of b.items) walk(item);
  }
  return out;
}

/** 相对路径 → 仓库路径。走出题目目录（`..`）的不认：不去读题目目录以外的东西。 */
export function imageRepoPath(dir: string, src: string): string | null {
  const rel = src.replace(/^\.\//, "");
  if (rel.split("/").some((seg) => seg === ".." || seg === "")) return null;
  return `${dir}/${rel}`;
}

/** 只认这几种位图。svg 能带脚本，不认。 */
export function mimeOf(path: string): string | null {
  const ext = path.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  switch (ext) {
    case "png": return "image/png";
    case "jpg":
    case "jpeg": return "image/jpeg";
    case "gif": return "image/gif";
    case "webp": return "image/webp";
    default: return null;
  }
}
