import { describe, expect, it, vi } from "vitest";
import { FEEDBACK_MENU_ID, installFeedbackMenu, onFeedbackMenuClick } from "../../src/background/feedbackMenu.js";
import { FEEDBACK_REQUEST, OPEN_FEEDBACK } from "../../src/domain/messages.js";

describe("图标右键菜单「反馈…」", () => {
  it("先清再建，只挂在图标上", async () => {
    const calls: string[] = [];
    const api = { contextMenus: {
      removeAll: vi.fn(async () => { calls.push("removeAll"); }),
      create: vi.fn((p: unknown) => { calls.push(JSON.stringify(p)); }),
    } };
    await installFeedbackMenu(api);
    expect(calls).toEqual(["removeAll", JSON.stringify({ id: FEEDBACK_MENU_ID, title: "反馈…", contexts: ["action"] })]);
  });

  const api = () => {
    const order: string[] = [];
    return {
      order,
      sidePanel: { open: vi.fn(async () => { order.push("open"); }) },
      session: { set: vi.fn(async (_: Record<string, unknown>) => { order.push("session"); }) },
      sendMessage: vi.fn(async (_: unknown) => { order.push("msg"); }),
      now: () => 123,
    };
  };

  it("点了：先开侧栏（手势还在），再留记号、发消息", () => {
    const a = api();
    onFeedbackMenuClick({ menuItemId: FEEDBACK_MENU_ID }, { windowId: 7 }, a);
    expect(a.order[0]).toBe("open");
    expect(a.sidePanel.open).toHaveBeenCalledWith({ windowId: 7 });
    expect(a.session.set).toHaveBeenCalledWith({ [FEEDBACK_REQUEST]: 123 });
    expect(a.sendMessage).toHaveBeenCalledWith({ v: 1, type: OPEN_FEEDBACK });
  });

  it("别的菜单项不管", () => {
    const a = api();
    onFeedbackMenuClick({ menuItemId: "x" }, { windowId: 7 }, a);
    expect(a.order).toEqual([]);
  });
});

describe("菜单标题", () => {
  it("用注入的标题；没有就回退中文", async () => {
    const create = vi.fn();
    await installFeedbackMenu({ title: "Feedback…", contextMenus: { removeAll: vi.fn(), create } });
    expect(create).toHaveBeenCalledWith({ id: FEEDBACK_MENU_ID, title: "Feedback…", contexts: ["action"] });
    const create2 = vi.fn();
    await installFeedbackMenu({ title: "", contextMenus: { removeAll: vi.fn(), create: create2 } });
    expect(create2.mock.calls[0]![0].title).toBe("反馈…");
  });
});
