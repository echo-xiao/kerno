export interface PanelBehaviorApi {
  setPanelBehavior(options: { openPanelOnActionClick: boolean }): Promise<void>;
}

/**
 * MV3 下点工具栏图标默认**不会**打开侧边栏：没有 default_popup、没有 onClicked 监听、
 * 又没声明这一条的话，点下去什么都不会发生。必须显式要求。
 *
 * 调用失败不往上抛 —— 这件事办不到也只是图标点不开（用户还能从 Chrome 的侧边栏菜单里开），
 * 不值得把采集和同步一起带崩。
 */
export async function openPanelOnIconClick(api: PanelBehaviorApi): Promise<void> {
  try {
    await api.setPanelBehavior({ openPanelOnActionClick: true });
  } catch {
    // 老版本 Chrome 没有这个 API
  }
}
