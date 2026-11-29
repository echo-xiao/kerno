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

  if (view.action === "connect") {
    const btn = document.createElement("button");
    btn.textContent = "连接数据仓库";
    const note = document.createElement("div");
    root.append(btn, note);
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      note.textContent = "正在连接…";
      const c = await send<{ ok?: boolean; problem?: string; detail?: string; error?: string }>({
        type: "connect",
      });
      if (c.ok) return void paint();
      note.textContent = c.error
        ? `连接出错：${c.error}`
        : `连接失败：${c.problem ?? "未知"} —— ${c.detail ?? ""}`;
      btn.disabled = false;
    });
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

      // 自己开一个新标签页到验证页。只把网址和码打在面板上，用户屏幕上要是还躺着
      // 上一次的成功页，就会去那个旧页面确认旧的码 —— 那串码没人轮询，token 永远取不到。
      void chrome.tabs.create({ url: dc.verificationUri });

      note.textContent = "";
      const line = document.createElement("div");
      line.textContent = "在刚打开的页面输入这串码：";
      const code = document.createElement("div");
      code.textContent = dc.userCode;
      code.style.cssText = "font:600 20px/1.4 ui-monospace,monospace;letter-spacing:.08em";
      const copy = document.createElement("button");
      copy.textContent = "复制";
      copy.addEventListener("click", () => {
        void navigator.clipboard.writeText(dc.userCode);
        copy.textContent = "已复制";
      });
      note.append(line, code, copy);
      const waiting = document.createElement("div");
      note.append(waiting);

      const giveUp = (why: string): void => {
        stopAuthPoll();
        note.textContent = why;
        btn.disabled = false;
        btn.textContent = "重新授权 / 连接";
      };

      let ticks = 0;
      authPoll = setInterval(async () => {
        ticks += 1;
        const r = await send<{ kind?: string; error?: string }>({
          type: "pollAuth",
          deviceCode: dc.deviceCode,
        });
        if (r.error) return giveUp(`轮询出错：${r.error}`);

        if (r.kind === "ok") {
          stopAuthPoll();
          note.textContent = "已拿到 token，正在连接仓库…";
          // connect 的失败原因必须显示出来。吞掉它只会让界面退回「还没连上」，
          // 看起来像授权没成功，而真正的原因（没装 App、没权限、空仓库）谁都看不见。
          const c = await send<{ ok?: boolean; problem?: string; detail?: string; error?: string }>({
            type: "connect",
          });
          if (c.error) return giveUp(`连接出错：${c.error}`);
          if (!c.ok) return giveUp(`连接失败：${c.problem ?? "未知"} —— ${c.detail ?? ""}`);
          await paint();
          return;
        }

        if (r.kind === "error") return giveUp("授权失败或被拒绝，再点一次重来");
        // pending / slowDown：把等待次数显示出来，免得「没反应」和「正在等」分不清
        waiting.textContent = `等待你在 GitHub 上确认…（已等待 ${ticks * dc.interval} 秒）`;
      }, dc.interval * 1000);
    });
  }
}

// 面板打开这一刻的新鲜度最值钱 —— 但请求由后台发，面板只要状态。
void paint();
// 打开时后台会顺手推一次队列，那是网络活。几秒后再取一次状态，
// 否则刚推成功的结果要等下次打开面板才看得见。
setTimeout(() => void paint(), 4000);
