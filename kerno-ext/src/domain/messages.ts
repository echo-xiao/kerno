/**
 * 后台和面板之间的协议常量。
 *
 * 放在 `domain/` 是因为**两边都要认它**：面板不许依赖后台、后台可以依赖面板的
 * 视图类型（数据流 §5.1 的依赖方向）。把它放在任何一端，另一端就得反向 import。
 */

/** 后台 → 面板：「状态变了，自己来拉一次」。它不带状态本身，见 notify.ts 的注释。 */
export const STATE_CHANGED = "stateChanged";

/**
 * 后台 → 面板：「打开反馈卡」。工具栏图标右键菜单的「反馈…」（用户 2026-12-02 定：
 * 反馈不放标题栏，放 Chrome 自己的界面上）。面板刚被这一下打开时还没挂上监听，
 * 所以同时在 storage.session 里留一个 FEEDBACK_REQUEST，面板启动时读一次。
 */
export const OPEN_FEEDBACK = "openFeedback";
export const FEEDBACK_REQUEST = "feedbackRequestedAt";

/**
 * 面板 → 后台的长连接名。只在「新建私有仓库」之后等新仓库时才连（repoWatch.ts）：
 * 侧栏一关，这条连接就断，后台据此停掉轮询 —— 「面板不在了还在列仓库」是白花 GitHub 配额。
 */
export const PANEL_PORT = "kerno-panel";
