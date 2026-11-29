import { renderText, type PanelState } from "./render.js";

const root = document.querySelector("#root") as HTMLElement;

async function send<T>(msg: Record<string, unknown>): Promise<T> {
  return (await chrome.runtime.sendMessage({ v: 1, ...msg })) as T;
}

async function paint(): Promise<void> {
  const state = await send<PanelState>({ type: "getState" });
  const view = renderText(state);
  root.textContent = "";

  const h = document.createElement("strong");
  h.textContent = view.title;
  root.append(h);

  for (const line of view.lines) {
    const p = document.createElement("div");
    p.textContent = line;
    root.append(p);
  }

  if (view.action === "retry") {
    const btn = document.createElement("button");
    btn.textContent = "重试同步";
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      await send({ type: "retry" });
      await paint();
    });
    root.append(btn);
  }

  if (view.action === "authorize") {
    const btn = document.createElement("button");
    btn.textContent = "授权 GitHub";
    btn.addEventListener("click", async () => {
      const dc = await send<{
        userCode: string;
        verificationUri: string;
        deviceCode: string;
        interval: number;
      }>({ type: "startAuth" });
      const note = document.createElement("div");
      note.textContent = `打开 ${dc.verificationUri} 输入 ${dc.userCode}`;
      root.append(note);
      const timer = setInterval(async () => {
        const r = await send<{ kind: string }>({ type: "pollAuth", deviceCode: dc.deviceCode });
        if (r.kind === "ok") {
          clearInterval(timer);
          await send({ type: "connect" });
          await paint();
        } else if (r.kind === "error") {
          clearInterval(timer);
          note.textContent = "授权失败或被拒绝，重试一次";
        }
      }, dc.interval * 1000);
    });
    root.append(btn);
  }
}

// 面板打开这一刻的新鲜度最值钱 —— 但请求由后台发，面板只要状态。
void paint();
