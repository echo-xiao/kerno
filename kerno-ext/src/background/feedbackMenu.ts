import { FEEDBACK_REQUEST, OPEN_FEEDBACK } from "../domain/messages.js";

/**
 * 工具栏 Kerno 图标的右键菜单里加一项「反馈…」。
 * 点了：打开侧栏 → 面板显示反馈卡 → 写完跳到 GitHub 预填好的 issue 页。
 * 全程零网络请求。
 */
export const FEEDBACK_MENU_ID = "kerno-feedback";

export interface FeedbackMenuApi {
  /** 菜单标题（已按界面语言取好）。缺省中文，老调用不用改 */
  title?: string;
  contextMenus: {
    removeAll(): Promise<void> | void;
    create(p: { id: string; title: string; contexts: ["action"] }): unknown;
  };
}

/** onInstalled 时调：先清再建，重载扩展不会报「id 重复」 */
export async function installFeedbackMenu(api: FeedbackMenuApi): Promise<void> {
  await api.contextMenus.removeAll();
  api.contextMenus.create({ id: FEEDBACK_MENU_ID, title: api.title || "反馈…", contexts: ["action"] });
}

export interface FeedbackClickApi {
  sidePanel: { open(o: { windowId: number }): Promise<void> };
  session: { set(items: Record<string, unknown>): Promise<void> };
  sendMessage(m: unknown): Promise<unknown>;
  now: () => number;
}

/**
 * **sidePanel.open 必须是第一件事、不能先 await 别的** —— 它只认用户手势，
 * 前面 await 一下手势就过期了，Chrome 会拒绝打开。
 */
export function onFeedbackMenuClick(
  info: { menuItemId: string | number },
  tab: { windowId: number } | undefined,
  api: FeedbackClickApi,
): void {
  if (info.menuItemId !== FEEDBACK_MENU_ID || !tab) return;
  api.sidePanel.open({ windowId: tab.windowId }).catch((err) => console.log("[kerno] 侧栏没打开:", String(err)));
  // 面板刚被打开：它启动时读这个；已经开着：它收这条消息
  void api.session.set({ [FEEDBACK_REQUEST]: api.now() });
  api.sendMessage({ v: 1, type: OPEN_FEEDBACK }).catch(() => undefined);
}
