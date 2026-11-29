import { viewFor, type PanelState } from "./view.js";

// 过渡实现：视图模型已经就位，DOM 渲染在下一个任务里。
// 先把链路接通，免得这一版的面板引用一个已经删掉的模块。
const root = document.querySelector("#root") as HTMLElement;

async function paint(): Promise<void> {
  const state = (await chrome.runtime.sendMessage({ v: 1, type: "getState" })) as PanelState;
  const view = viewFor(state);
  root.textContent = [view.empty ?? "", ...view.notes.map((n) => n.text)].filter(Boolean).join("\n");
}

void paint();
