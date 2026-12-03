// @vitest-environment jsdom
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../../src/content/markdown.js";
import { renderBlocks } from "../../src/panel/markdownDom.js";
import { domToMarkdown } from "../../src/panel/domToMarkdown.js";

/**
 * 这一片的主闸门。
 *
 * 稿子注释点名过这个风险：「两个方向都走这里，不能一边手写一边正则，
 * **否则反复编辑几轮高亮就丢了**」。拿真语料逐份比，那句担心就变成一条
 * 跑得起来的红绿灯 —— 所见即所得的全部正确性压在这里。
 *
 * 仓库不在就只剩第一条会红（它就是来说「这一跑什么都没验」的）。
 */
const DATA = `${process.env.HOME}/Desktop/code/kerno-data/cards`;
const files = existsSync(DATA)
  ? readdirSync(DATA)
      .map((d) => `${DATA}/${d}/card.md`)
      .filter((f) => existsSync(f))
  : [];

/** 比的是「规范化之后的正文」：文件尾那个 \n 不该让 336 条全红 */
const normalize = (md: string): string => md.replace(/\r\n?/g, "\n").replace(/\n+$/, "");

const trip = (md: string): string => {
  const host = document.createElement("div");
  host.append(renderBlocks(parseMarkdown(md)));
  return domToMarkdown(host);
};

describe("336 份真题解的往返", () => {
  it("语料在 —— 这一条红就说明下面两条什么都没验", () => {
    expect(files.length).toBeGreaterThan(300);
  });

  /**
   * **这才是那条不变量。**
   *
   * 一开始我写的是「往返逐字节等于原文」，被语料打脸了两次：
   *
   * 1. 101 份 `==高亮==` 回来是 `<mark>高亮</mark>` —— 那是**要的**（写新语法），
   *    不是损耗。
   * 2. `0254-factor-combinations` 里写的是 `==**3. 数学运算…i==`（`**` 没闭合），
   *    而前文有个 `target**0.5` —— 解析器把那两个 `**` 配成一对，把 `==` 吃进了
   *    粗体里。于是「拿正则把 == 换成 <mark>」和「解析器怎么读这段」打架了。
   *
   * 字节相等答不了这件事，**语义相等**能：一份题解存回去之后，再读出来
   * 必须是同一棵树。它正是「反复编辑几轮高亮就丢了」那个风险的反面。
   */
  it("存回去再读出来是同一棵树 —— 一轮编辑不改变语义", () => {
    const bad: string[] = [];
    for (const f of files) {
      const md = normalize(readFileSync(f, "utf8"));
      if (JSON.stringify(parseMarkdown(trip(md))) !== JSON.stringify(parseMarkdown(md))) {
        bad.push(f.split("/").slice(-2)[0]!);
      }
    }
    expect(bad).toEqual([]);
  });

  it("再存一轮不会再变（幂等）—— 「编辑几轮之后就面目全非」的反面", () => {
    const bad: string[] = [];
    for (const f of files) {
      const once = trip(normalize(readFileSync(f, "utf8")));
      if (trip(once) !== once) bad.push(f.split("/").slice(-2)[0]!);
    }
    expect(bad).toEqual([]);
  });

  it("第一次保存时字节会变的，只有高亮那一种写法", () => {
    const changed: Array<{ 题: string; 原文: string; 回来: string }> = [];
    for (const f of files) {
      const md = normalize(readFileSync(f, "utf8"));
      const back = trip(md);
      if (back === md) continue;
      // 把两边的高亮都归一到 `==` 再比 —— 剩下的差异才是真差异
      // 行尾空格也归一：编辑器存一次会去掉（2026-12-02 真数据：LC 22 末行「#组合 」），不改内容
      const flat = (t: string): string =>
        t.replace(/<mark>/g, "==").replace(/<\/mark>/g, "==").replace(/[ \t]+$/gm, "").replace(/\s+$/, "");
      if (flat(back) !== flat(md)) {
        let k = 0;
        while (k < md.length && md[k] === back[k]) k += 1;
        changed.push({
          题: f.split("/").slice(-2)[0]!,
          原文: md.slice(Math.max(0, k - 30), k + 30),
          回来: back.slice(Math.max(0, k - 30), k + 30),
        });
      }
    }
    expect(changed).toEqual([]);
  });

  it("一份都不落到 raw —— 落到 raw 的题解编辑器会拒绝打开", () => {
    const raw = files.filter((f) =>
      parseMarkdown(readFileSync(f, "utf8")).some((b) => b.kind === "raw"),
    );
    expect(raw.map((f) => f.split("/").slice(-2)[0])).toEqual([]);
  });
});
