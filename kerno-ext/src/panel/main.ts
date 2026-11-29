import { renderText, type PanelState } from "./render.js";

const root = document.querySelector("#root") as HTMLElement;

/** 正在跑的授权轮询。再点一次授权要先把上一次停掉，否则两串 device code 会同时轮询。 */
let authPoll: ReturnType<typeof setInterval> | null = null;

function stopAuthPoll(): void {
  if (authPoll !== null) {
    clearInterval(authPoll);
    authPoll = null;
  }
}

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
    const note = document.createElement("div");
    root.append(btn, note);

    btn.addEventListener("click", async () => {
      // 一次只认一串 device code：先停掉上一轮，再把按钮锁上。
      stopAuthPoll();
      btn.disabled = true;
      btn.textContent = "等待你在 GitHub 上确认…";

      const dc = await send<{
        userCode: string;
        verificationUri: string;
        deviceCode: string;
        interval: number;
      }>({ type: "startAuth" });
      note.textContent = `打开 ${dc.verificationUri} 输入 ${dc.userCode}`;

      authPoll = setInterval(async () => {
        const r = await send<{ kind: string }>({ type: "pollAuth", deviceCode: dc.deviceCode });
        if (r.kind === "ok") {
          stopAuthPoll();
          await send({ type: "connect" });
          await paint();
        } else if (r.kind === "error") {
          stopAuthPoll();
          note.textContent = "授权失败或被拒绝，再点一次重来";
          btn.disabled = false;
          btn.textContent = "授权 GitHub";
        }
      }, dc.interval * 1000);
    });
  }
}

// 面板打开这一刻的新鲜度最值钱 —— 但请求由后台发，面板只要状态。
void paint();
