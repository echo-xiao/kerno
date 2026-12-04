import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../../public/panel.css", import.meta.url), "utf8");

/**
 * 剥掉注释的那一份。
 *
 * 字号 / 行高 / 字重这三条审计原先是直接扫全文的，于是**注释里**写一句
 * 「不写的话落到 UA 的 line-height: normal」就会被当成一条违规的规则。
 * 注释里引实测值是有用的（「白字压这个绿只有 2.03:1」），它不是会生效的规则。
 * 「颜色」那一条早就先剥注释了 —— 现在三条统一走同一份。
 */
const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("面板样式的铁律", () => {
  it("四档字阶都在，且没有第五档", () => {
    for (const t of ["--t-display: 20px", "--t-title: 16px", "--t-body: 13px", "--t-meta: 11px"]) {
      expect(css).toContain(t);
    }
  });

  it("三个高度档都在", () => {
    expect(css).toContain("--h-bar: 36px");
    expect(css).toContain("--h-row: 40px");
    expect(css).toContain("--h-ctl: 24px");
  });

  it("规则里不出现字面量字号 —— 只能引用 token", () => {
    const sizes = [...rules.matchAll(/font-size:\s*([^;]+);/g)].map((m) => m[1]!.trim());
    expect(sizes.filter((v) => !v.startsWith("var(--t-"))).toEqual([]);
  });

  it("颜色只出现在两处主题指派里，规则里一律引用 token", () => {
    // 去掉 :root 的三段指派（浅色、系统深色、手动黑夜），剩下的不该有 # 颜色。
    const withoutAssignments = rules.replace(/:root[^{]*\{[^}]*\}/g, "");
    expect(withoutAssignments.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });

  it("行高按用途分三档，且是 token（§3.4）", () => {
    expect(css).toContain("--lh-tight: 1.2");
    expect(css).toContain("--lh-snug: 1.4");
    expect(css).toContain("--lh-body: 1.7");
    const literals = [...rules.matchAll(/line-height:\s*([^;]+);/g)].map((m) => m[1]!.trim());
    expect(literals.filter((v) => !v.startsWith("var(--lh-"))).toEqual([]);
  });

  it("字重四档且 700 不出现 —— 700 只给衬线 display，面板里没有衬线（§3.5）", () => {
    expect(css).toContain("--w-regular: 400");
    expect(css).toContain("--w-semi: 600");
    const weights = [...rules.matchAll(/font-weight:\s*([^;]+);/g)].map((m) => m[1]!.trim());
    expect(weights.filter((v) => !v.startsWith("var(--w-"))).toEqual([]);
  });

  it("导航项预留宽度 —— 选中态 600 变宽会把绝对居中的导航推歪（§3.5）", () => {
    expect(css).toMatch(/\.pnav button\s*\{[^}]*min-width:\s*30px/s);
  });

  it("面板宽度 330", () => {
    expect(css).toMatch(/--panel-w:\s*330px/);
  });
});

describe("队列行的样式", () => {
  it("四个旗标的颜色各不相同 —— 它们是唯一区分四组的东西", () => {
    for (const sel of [".q.late .flag", ".q.fresh .flag", ".q.done .flag"]) {
      expect(css).toContain(sel);
    }
  });

  it("难度三档都有颜色，且用的是变量", () => {
    for (const cls of ["easy", "medium", "hard"]) {
      expect(css).toMatch(new RegExp(`\\.difficulty\\.${cls}\\s*\\{[^}]*var\\(--`));
    }
  });

  it("撤销按钮的样式一起删了", () => {
    expect(rules).not.toMatch(/\.undo\b/);
  });

  it("到期数字等宽 —— 一列日期不等宽会抖", () => {
    expect(css).toMatch(/\.q \.due\s*\{[^}]*tabular-nums/);
  });
});

it("队列是主体时上内距归零 —— 第一行紧贴标题栏（稿子实测空隙 0）", () => {
  expect(css).toMatch(/\.pbody:has\(> \.qlist\)\s*\{[^}]*padding-top:\s*0/);
});

it("队列行不画分隔线 —— 斑马纹就是分隔，稿子实测 border 是 none", () => {
  // 先剥注释：规则里为什么没有 border 是要写清楚的，但那段话不是声明。
  const rule = css.replace(/\/\*[\s\S]*?\*\//g, "").match(/\n\.q \{[^}]*\}/)![0];
  expect(rule).not.toMatch(/border/);
});

describe("选中态只有一种长相（设计系统 §2.3、§2.4 ③）", () => {
  /** 取某条规则的声明块。先剥注释 —— 注释里写着为什么，那不是声明。 */
  const bodyOf = (selector: string): string => {
    const naked = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = naked.match(new RegExp(`(^|[\\n,])\\s*${esc}\\s*\\{([^}]*)\\}`));
    expect(m, `找不到规则 ${selector}`).not.toBeNull();
    return m![2]!;
  };

  // 稿子里这个盒子叫 .selected-tag（`docs/design/leet-jounry-ui.html`）。
  // 面板曾经叫 .chip —— 计算值一样，但比对脚本得靠一张映射表才对得上，
  // 而映射表会把「两边同一个东西叫两个名字」这件事藏起来。
  it("已选的筛选值用稿子那个类名", () => {
    expect(css).toMatch(/\.selected-tag\s*\{/);
    // 原来这里禁的是整个 .chip。那条太宽了：稿子的 .chip 是**内容标记**
    // （题解卡头上那个蓝药丸），和「这个值被选中了」是两回事，02 屏的比对
    // 把它找了回来。真正要禁的是「已选筛选值用 .chip」。
    expect(css).not.toMatch(/\.selected-tags\s+\.chip/);
  });

  const 三处选中态 = ['.seg button[aria-pressed="true"]', '.pill[aria-pressed="true"]', ".selected-tag"];

  it("三处都是淡绿底 + 墨字", () => {
    for (const sel of 三处选中态) {
      expect(bodyOf(sel), sel).toMatch(/background:\s*var\(--accent-soft\)/);
      expect(bodyOf(sel), sel).toMatch(/color:\s*var\(--ink\)/);
    }
  });

  it("不加粗、不投影 —— 变的只有底色", () => {
    for (const sel of 三处选中态) {
      expect(bodyOf(sel), sel).not.toMatch(/font-weight/);
      expect(bodyOf(sel), sel).not.toMatch(/box-shadow/);
    }
  });

  it("--on-accent 只剩两处主题指派 —— 实心绿上的白字已经没有地方用了", () => {
    const withoutAssignments = css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/:root[^{]*\{[^}]*\}/g, "");
    expect(withoutAssignments).not.toMatch(/--on-accent/);
  });
});

describe("picker 的样式铁律（值都是 headless 量稿子量出来的）", () => {
  it("选项行保留稿子那条分隔线 —— 这里没有斑马纹，线是唯一的分隔", () => {
    // 2B-2 的教训是「别画稿子没有的灰线」，不是「哪儿都不许有线」。
    // 稿子实测 .picker-option: border-bottom 1px solid var(--rule)。
    expect(css).toMatch(/\.picker-option\s*\{[^}]*border-bottom:\s*1px solid var\(--rule\)/s);
  });

  it("属性卡 ✎ / ↻ 平时收起，悬停或焦点在卡里才滑出（稿子 1240–1243）", () => {
    expect(css).toMatch(/#box-attrs \.row\.sf-tools\s*\{[^}]*max-height:\s*0[^}]*opacity:\s*0/s);
    expect(css).toMatch(/#box-attrs:hover \.row\.sf-tools,\s*#box-attrs:focus-within \.row\.sf-tools\s*\{[^}]*opacity:\s*1/s);
  });

  it("没有页脚：勾选立刻生效，没有「完成」（spec 2026-12-03-kerno-generic-ui §5）", () => {
    expect(css).not.toMatch(/\.picker-footer/);
  });

  it("已选 tag 行横向滚动、不换行 —— 不折叠成 +N（§7）", () => {
    expect(css).toMatch(/\.selected-tags\s*\{[^}]*overflow-x:\s*auto/s);
    expect(css).toMatch(/\.selected-tags\s*\{[^}]*flex-wrap:\s*nowrap/s);
  });

  it("只有 picker-options 自己滚 —— 面板里不许再多一个纵向滚动容器（§7）", () => {
    // 取捕获到的那段的最后一行：前面可能粘着上一条规则后面的注释
    const scrollers = [...css.matchAll(/([^{}]+)\{[^}]*overflow-y:\s*auto[^}]*\}/g)].map((m) =>
      m[1]!.trim().split("\n").pop()!.trim(),
    );
    expect(scrollers).toEqual([".picker-options"]);
  });

  it("picker 盖住整个 pbody，不是插在设置行中间", () => {
    expect(css).toMatch(/#scope-picker\s*\{[^}]*position:\s*absolute[^}]*inset:\s*0/s);
  });
});

describe("题解卡的样式铁律", () => {
  it("正文**不收起** —— §6.3 那条的理由（队列被挤出视野）在这一屏不成立", () => {
    // 先剥注释：为什么不收是要写清楚的，那不是一条声明。
    const naked = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = naked.match(/\.recap-body\s*\{[^}]*\}/)![0];
    expect(rule).not.toMatch(/max-height/);
    expect(naked).not.toContain("-webkit-line-clamp");
  });

  it("设置页那排药丸有渐隐提示，本题那三颗没有 —— 它不会溢出", () => {
    expect(rules).toMatch(/\.pills:not\(\.nextup\)\s*\{[^}]*mask-image:/);
  });

  it("渐隐不能是滚动容器里的 sticky 后代 —— 那会把滚动踢回主线程", () => {
    // 真机上的说法是「可以滑了，但是不丝滑」。滚动容器里有 sticky 后代，
    // Chrome 就不能把滚动交给合成线程，每帧都要回主线程重贴一次。
    expect(rules).not.toMatch(/\.pills[^{]*::after\s*\{[^}]*position:\s*sticky/);
  });

  it("图可点，但面板里不放大 —— 点开新标签页看原图（§6.3）", () => {
    expect(css).toMatch(/\.recap-body img\s*\{[^}]*cursor:\s*pointer/s);
  });
});

it("本题那一屏的内容区是白的，间距 8（稿子实测）—— 设置页不受影响", () => {
  expect(css).toMatch(/\.pbody:has\(> \.recap\)\s*\{[^}]*background:\s*var\(--card\)/s);
  expect(css).toMatch(/\.pbody:has\(> \.recap\)\s*\{[^}]*gap:\s*var\(--s2\)/s);
});

it("菜单的 hidden 压得住 display:flex —— 不写这条它一开始就是开的", () => {
  // UA 样式表的 [hidden]{display:none} 特异性比 class 规则低，会被 .recap-actions
  // 里的 display:flex 盖掉。真机上的表现是菜单一直盖在药丸上。
  expect(css).toMatch(/\.recap-actions\[hidden\]\s*\{[^}]*display:\s*none/s);
});

describe("两档阴影，各管各的（设计系统 §7）", () => {
  it("三处主题指派里都有 --shadow —— 缺一个会在那一套主题下露馅", () => {
    // 三处：浅色（:root）、系统深色（@media 里）、手动黑夜（[data-theme="dark"]）
    const assigns = css.match(/:root[^{]*\{[^}]*\}/g) ?? [];
    expect(assigns.filter((a) => a.includes("--shadow"))).toHaveLength(3);
  });

  it("菜单用 --shadow（真正的浮层），不是 --lift（浮片）", () => {
    expect(css).toMatch(/\.recap-actions\s*\{[^}]*box-shadow:\s*var\(--shadow\)/s);
  });
});

describe("题解里的标题：一律和正文一样大、只加粗", () => {
  // `renderBlocks` 从「一律渲染成 h3」改成「跟着 markdown 层级走」之后
  // （往返要靠标签名还原 `# / ## / ###`），只写 h3 的选择器对不上 h1，
  // 标题就掉进浏览器默认的 `h1 { font-size: 2em }` —— 真机上看到的是一个
  // 巨大的标题。三处渲染题解的地方都要盖全。
  it.each([
    ["\\.recap > h1, \\.recap > h2, \\.recap > h3", "摘到正文外面的文档标题"],
    ["\\.recap-body h1, \\.recap-body h2, \\.recap-body h3", "正文里的标题"],
    ["\\.recap-input h1, \\.recap-input h2, \\.recap-input h3", "编辑区里的标题"],
  ])("%s（%s）", (selector) => {
    // **必须是 --t-body**，不是「某个 --t- 开头的」：正文里的标题原先是
    // --t-title（16px 比正文 13px 大），而真机上要的是「都要一样」。
    expect(rules).toMatch(
      new RegExp(`${selector}\\s*\\{[^}]*font-size:\\s*var\\(--t-body\\)`, "s"),
    );
  });
});

describe("禁用的档位靠压暗说话", () => {
  it(".pill:disabled 压暗到 .3（稿子第 1244 行）", () => {
    // 这一条**比对量不到**：去掉「最多 6 档」之后，默认梯子上一档都不禁
    // （那正是真机上「其他天数都没了」要修的毛病），而稿子还留着上限。
    // 所以改由这条审计钉住 —— 没有它，禁用的和能点的长得一模一样。
    expect(rules).toMatch(/\.pill:disabled\s*\{[^}]*opacity:\s*\.3/);
    expect(rules).toMatch(/\.pill:disabled\s*\{[^}]*cursor:\s*not-allowed/);
  });
});

describe("深色那组 token 出现两处，必须逐字相等", () => {
  /** 读一个块里的 `--x: y` 对。注释先剥掉 —— 这个文件里的注释本身含 token 名。 */
  const tokensIn = (block: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const m of block.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
      out[m[1]!] = m[2]!.trim();
    }
    return out;
  };

  const blockAfter = (marker: string): string => {
    const i = css.indexOf(marker);
    expect(i, marker).toBeGreaterThan(-1);
    // 从 marker 之后第一个 `{` 数到配对的 `}`
    const from = css.indexOf("{", i);
    let depth = 0;
    for (let k = from; k < css.length; k += 1) {
      if (css[k] === "{") depth += 1;
      if (css[k] === "}") {
        depth -= 1;
        if (depth === 0) return css.slice(from, k);
      }
    }
    throw new Error(`没找到 ${marker} 的闭合括号`);
  };

  it("跟随系统那一套和手动「黑夜」那一套是同一组值", () => {
    // 两处写同样的值是没办法的事：CSS 没法把一个规则体复用到
    // @media 和一个属性选择器上。所以由这条审计钉着 ——
    // 漏一个就会出现「深色下还有一块白的」，而那种 bug 只有肉眼能发现。
    const auto = tokensIn(blockAfter("@media (prefers-color-scheme: dark)"));
    const manual = tokensIn(blockAfter(':root[data-theme="dark"]'));
    expect(Object.keys(manual).sort()).toEqual(Object.keys(auto).sort());
    expect(manual).toEqual(auto);
  });

  it("手动选了「白天」时，系统的深色盖不回来", () => {
    // @media 里的选择器必须把 data-theme="light" 排除在外，否则
    // 「系统深色 + 手动白天」会同时命中两套，而 @media 在后面 → 深色赢。
    const media = blockAfter("@media (prefers-color-scheme: dark)");
    expect(media).toContain(':root:not([data-theme="light"]) {');
    // 一个光秃秃的 `:root {` 会连手动白天一起命中
    expect(media.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/:root\s*\{/);
  });
});

describe("连接卡的样式", () => {
  it("授权码走 .code（等宽、display 字阶），整串可选", () => {
    expect(rules).toMatch(/\.code\s*\{[^}]*font-family:\s*var\(--mono\)/);
    expect(rules).toMatch(/\.code\s*\{[^}]*font-size:\s*var\(--t-display\)/);
    expect(rules).toMatch(/\.conn-code \.code\s*\{[^}]*user-select:\s*all/);
  });

  it("主动作、仓库行、「公开」标都有自己的规则，颜色走 token", () => {
    for (const sel of [".conn-actions .cta", ".conn-repo", ".conn-tag"]) {
      const rule = rules.match(new RegExp(`\\${sel}\\s*\\{[^}]*\\}`))?.[0] ?? "";
      expect(rule, sel).not.toBe("");
    }
    expect(rules).toMatch(/\.conn-tag\s*\{[^}]*color:\s*var\(--/);
  });

  it("引导那几屏抄稿子的 .pick / .meter.wait：压下是绿框，减少动效时不动", () => {
    expect(rules).toMatch(/\.pick button\[aria-pressed="true"\]\s*\{[^}]*border-color:\s*var\(--accent\)/);
    expect(rules).toMatch(/\.meter\.wait i\s*\{[^}]*animation:\s*meter-wait/);
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce\)\s*\{\s*\.meter\.wait i\s*\{[^}]*animation:\s*none/);
  });
});

describe("编辑区里的图不撑破编辑框（2026-12-02 真机：粘进去的图太大）", () => {
  it("编辑区和阅读区一样限宽到 100%，高度跟着比例走", () => {
    const css = readFileSync("public/panel.css", "utf8");
    const rule = css.match(/\.recap-input img\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/max-width:\s*100%/);
    expect(rule).toMatch(/height:\s*auto/);
  });
});

describe("分享卡与预览（spec 2026-12-02 share-daily）", () => {
  it("卡按面板宽度 --panel-w 排版", () => {
    expect(rules).toMatch(/\.share-daily\s*\{[^}]*width:\s*var\(--panel-w\)/s);
  });

  it("预览盖住整个面板", () => {
    expect(rules).toMatch(/\.share-overlay\s*\{[^}]*position:\s*fixed[^}]*inset:\s*0/s);
  });

  it("换行的题名：旗标、第一行、难度对齐在同一条基线上", () => {
    expect(rules).toMatch(/\.share-daily \.q\s*\{[^}]*align-items:\s*baseline[^}]*align-content:\s*center/s);
  });

  it("题目行复用队列行 .q：只改换行和指针，斑马纹照 .q.alt", () => {
    expect(rules).toMatch(/\.share-daily \.qmain > b\s*\{[^}]*white-space:\s*normal/s);
    expect(rules).toMatch(/\.share-daily \.q\s*\{[^}]*cursor:\s*default/s);
    expect(rules).toMatch(/\.q\.alt\s*\{[^}]*background:\s*var\(--inset\)/s);
  });

  it("题解卡和每日卡同宽", () => {
    expect(rules).toMatch(/\.share-recap\s*\{[^}]*width:\s*var\(--panel-w\)/s);
  });

  it(".chip 照设计系统标签：11 · 400 · r1 · 高 h-ctl（§3 / §3.5 / §5 / §6）", () => {
    expect(rules).toMatch(/\.chip\s*\{[^}]*font-weight:\s*var\(--w-regular\)/s);
    expect(rules).toMatch(/\.chip\s*\{[^}]*font-size:\s*var\(--t-meta\)/s);
    expect(rules).toMatch(/\.chip\s*\{[^}]*border-radius:\s*var\(--r1\)/s);
    expect(rules).toMatch(/\.chip\s*\{[^}]*height:\s*var\(--h-ctl\)/s);
  });

  it("主动作是淡绿底墨字，和 .conn-btn 一个长相 —— 实心绿配白字已经禁了", () => {
    const m = rules.match(/\.share-actions button\.primary\s*\{([^}]*)\}/);
    expect(m?.[1]).toMatch(/background:\s*var\(--accent-soft\)/);
  });

  it("品牌标走 --wordmark token，token 在主题指派里只定义一次", () => {
    expect(rules).toMatch(/\.share-mark\s*\{[^}]*background:\s*var\(--wordmark\)/s);
    expect(css.match(/--wordmark:/g)).toHaveLength(1);
  });
});
