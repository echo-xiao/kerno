/**
 * 按 key 对位复用顶层节点。
 *
 * **这不是 vdom。** 没有 props 比对、没有生命周期、没有任意树的 diff。
 * 它只回答一个问题：「这一块还是上次那一块吗」—— 是，而且这一块说了
 * 「我自己管」（声明了 `update`），那就把节点原地留着。
 *
 * 它换掉的是四条散在各处的豁免（`openPicker` / `ladderDraft` / `ladderScroll` /
 * 「picker 开着就 return」）。那四条救的是同一个病：**重画是全量的，
 * 而瞬时状态（光标、选区、撤销栈、输入法组合、菜单开没开）只活在 DOM 里。**
 * 规矩从「四个 if」变成「一条写在一个地方的规矩」。
 */
export interface Block {
  /** 这一块是谁。**key 里带 problemId 不是装饰，它是安全条件** —— 换一道题 key 就变，
      老老实实重建，不会把上一道题的编辑框留在屏幕上。 */
  key: string;
  /** 没有这一块、或者 key 变了 → 造一个新的。 */
  build: () => HTMLElement;
  /**
   * key 没变**且**声明了它 → 只跑这个，节点原地不动。
   *
   * **不声明就是照旧整个重建**，和 keyed 复用之前一模一样。复用不是普遍开启的：
   * 只有「这一块声明了自己有瞬时状态」时才保节点，于是风险面被框死在
   * 声明过 `update` 的那几块里，不像旧那个病在全局随机发作。
   *
   * 代价是换了一个病：`update` 写漏一样东西 = 「状态变了而屏幕没变」。
   * 处置写在 spec 风险 1：每块的 `update` 里逐项列清它负责哪几样，列不清的
   * 就不要声明 `update`。
   */
  update?: (node: HTMLElement) => void;
}

/**
 * 节点被拿掉之前，带 `data-detach` 的后代（含自己）收到这个事件。被拿掉的节点上浏览器不一定发 blur ——
 * 有瞬时状态、得在拿掉前交出去的（标题框改了一半要提交）靠它，不靠 blur。
 */
export const DETACH = "kerno:detach";

function detach(node: Element): void {
  const marked = node.matches("[data-detach]") ? [node, ...node.querySelectorAll("[data-detach]")] : [...node.querySelectorAll("[data-detach]")];
  for (const n of marked) n.dispatchEvent(new Event(DETACH));
  node.remove();
}

export function reconcile(parent: HTMLElement, blocks: Block[]): void {
  const have = new Map<string, HTMLElement>();
  for (const node of [...parent.children]) {
    const key = (node as HTMLElement).dataset.key;
    if (key !== undefined) have.set(key, node as HTMLElement);
  }

  blocks.forEach((b, i) => {
    const old = have.get(b.key);
    let node: HTMLElement;
    if (old && b.update) {
      b.update(old);
      // 从 have 里摘掉 = 「它还在用」，末尾那轮清理不要动它
      have.delete(b.key);
      node = old;
    } else {
      node = b.build();
    }
    node.dataset.key = b.key;
    // 放到第 i 位。陈旧节点这时还在树上（它们要到最后才清），但它们只会被
    // 挤到 i 的右边 —— 0..i 这一段每轮结束都是对的，按归纳法整棵就是对的。
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] ?? null);
  });

  // 没对上的（key 没了，或者 key 还在但那一块选择了重建）—— 清掉
  for (const stale of have.values()) detach(stale);

  // 也要清掉没有 data-key 的陌生节点
  for (const node of [...parent.children]) {
    if ((node as HTMLElement).dataset.key === undefined) {
      detach(node);
    }
  }
}
