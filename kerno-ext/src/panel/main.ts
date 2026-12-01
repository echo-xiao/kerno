import { renderPanel, type Send } from "./dom.js";
import { viewFor, type PanelState } from "./view.js";
import { STATE_CHANGED } from "../domain/messages.js";

const root = document.querySelector("#root") as HTMLElement;

const send: Send = (msg) => {
  // 面板不发网络请求，只发消息（数据流 D7）。发完就重画，状态由后台说了算。
  void chrome.runtime.sendMessage(msg).then(() => paint());
};

async function paint(): Promise<void> {
  const state = (await chrome.runtime.sendMessage({ v: 1, type: "getState" })) as PanelState;
  renderPanel(root, viewFor(state), send);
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
