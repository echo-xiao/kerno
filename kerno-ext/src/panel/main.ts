import { renderPanel, type Send } from "./dom.js";
import { viewFor, type PanelState } from "./view.js";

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
// 打开面板时后台会顺手采集 + 推一次队列，那是网络活。
// 几秒后再取一次，否则刚推成功的结果要等下次打开才看得见。
setTimeout(() => void paint(), 4000);
