/**
 * 把一个 DOM 节点导成 PNG。和卡的内容无关 —— 清单卡用它，下一片的题解卡也用它。
 *
 * **为什么是 SVG foreignObject → canvas（spec 2026-12-02 share-daily，方案 C）**：
 * 排版交给浏览器自己，预览和导出是同一套 CSS 的同一次渲染，§12 要的「同一组 token」
 * 自动成立；零依赖。前提是字体全是系统字体、图片都是 data URL —— 这两条面板都满足。
 */

/** 导出宽度。卡按这个宽度排版；预览里缩着看（share.ts 的 fitPreview） */
/** 和 panel.css 的 --panel-w 一样：分享卡和面板里那张一样宽，换行也一样（用户 2026-12-02） */
export const EXPORT_WIDTH = 330;

export type ExportTheme = "light" | "dark";

export function svgFor(
  markup: string,
  o: { css: string; theme: ExportTheme; width: number; height: number },
): string {
  if (o.css.includes("]]>")) throw new Error("panel.css 里出现了 ]]>，CDATA 包不住");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${o.width}" height="${o.height}" data-theme="${o.theme}">` +
    `<style><![CDATA[${o.css}]]></style>` +
    `<foreignObject x="0" y="0" width="100%" height="100%">${markup}</foreignObject>` +
    `</svg>`
  );
}

/**
 * 1. 克隆节点放进一个**离屏、定宽**的容器里量完整高度（预览里那份可能被滚动、被 zoom）
 * 2. 等克隆里的图解码完（§12：导出前要等图加载完，否则是一张缺图的卡）
 * 3. 包一层 `<body>`：panel.css 的字体、字号是挂在 body 上的
 * 4. SVG → Image → `scale` 倍 canvas → PNG
 */
export async function nodeToPng(
  node: HTMLElement,
  o: { css: string; theme: ExportTheme; width?: number; scale?: number },
): Promise<Blob> {
  const width = o.width ?? EXPORT_WIDTH;
  const scale = o.scale ?? 2;

  const stage = document.createElement("div");
  stage.style.cssText = `position:fixed;left:-100000px;top:0;width:${width}px;`;
  const clone = node.cloneNode(true) as HTMLElement;
  // 预览为了塞进面板缩过一次，导出要原尺寸
  clone.style.removeProperty("zoom");
  stage.append(clone);
  document.body.append(stage);

  try {
    await Promise.all(
      [...clone.querySelectorAll("img")].map((img) => img.decode().catch(() => undefined)),
    );
    const height = Math.ceil(clone.getBoundingClientRect().height);
    const markup =
      `<body xmlns="http://www.w3.org/1999/xhtml" style="margin:0;background:transparent">` +
      new XMLSerializer().serializeToString(clone) +
      `</body>`;
    const svg = svgFor(markup, { css: o.css, theme: o.theme, width, height });

    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await img.decode();

    const canvas = document.createElement("canvas");
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("拿不到 canvas 2d 上下文");
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);

    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob 返回空"))), "image/png"),
    );
  } finally {
    stage.remove();
  }
}
