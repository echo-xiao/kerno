import { renderPanel, type Send } from "./dom.js";
import { viewFor, type PanelState } from "./view.js";
import { STATE_CHANGED } from "../domain/messages.js";

const root = document.querySelector("#root") as HTMLElement;

/**
 * 和后台断了的时候说出来。
 *
 * 扩展重载之后，**已经开着的侧栏仍然跑着旧代码**，而它到后台的通道已经断了 ——
 * 于是点什么都发不出去。原先这件事是**静默**的（`sendMessage` 的 promise 悄悄
 * 拒绝），表现为「整个面板点不动」，而用户没有任何线索。
 * MV3 的 worker 本来就会休眠重启，这条路径不是开发期才有的。
 */
function disconnected(err: unknown): void {
  root.textContent = "";
  const p = document.createElement("p");
  p.className = "note bad";
  p.textContent = "面板和后台断开了 —— 把侧栏关掉重新打开一次。";
  const why = document.createElement("p");
  why.className = "empty";
  why.textContent = String(err);
  root.append(p, why);
}

const send: Send = (msg) => {
  // 面板不发网络请求，只发消息（数据流 D7）。状态由后台说了算。
  //
  // **响应就是新状态，直接用它重画** —— 原先这里扔掉响应又发一次 getState，
  // 于是点一下算两遍全量状态（每遍要读 414 条题库、数一遍各维候选值的计数…）。
  // 真机上的表现是「切 tab 有点卡」。
  // 少数几条消息回的不是状态（connect / startAuth / pollAuth / previewPolicy…），
  // 那时候退回去拉一次。
  void chrome.runtime
    .sendMessage(msg)
    .then((res: unknown) => {
      if (res && typeof res === "object" && "tab" in res) {
        renderPanel(root, viewFor(res as PanelState), send);
        return;
      }
      return paint();
    })
    .catch(disconnected);
};

async function paint(): Promise<void> {
  try {
    const state = (await chrome.runtime.sendMessage({ v: 1, type: "getState" })) as PanelState;
    renderPanel(root, viewFor(state), send);
  } catch (err) {
    disconnected(err);
  }
}

void paint();

// 后台干完一轮活会推一声「状态变了」（notify.ts），面板自己来拉。
// 这取代了原先那句「4 秒后再取一次」的将就 —— 定时器猜的是「网络活大概多久」，
// 猜短了白取一次，猜长了还是看不见；而回填要跑十几轮，定时器根本盖不住。
chrome.runtime.onMessage.addListener((msg: unknown) => {
  if ((msg as { type?: string } | null)?.type !== STATE_CHANGED) return;
  // picker 开着时**不重画**：它的勾选是只存在于 DOM 里的草稿（§7：点完成才提交），
  // 重画一次就把人正在选的东西清了。它关掉时会发消息，那一下自然会重画。
  if (document.querySelector("#scope-picker")) return;
  void paint();
});
