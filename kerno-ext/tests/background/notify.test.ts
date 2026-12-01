import { describe, expect, it, vi } from "vitest";
import { notifyPanel } from "../../src/background/notify.js";
import { STATE_CHANGED } from "../../src/domain/messages.js";

describe("后台把「状态变了」推给面板", () => {
  it("推的是一条带版本号的消息 —— 面板按 type 认它", async () => {
    const sendMessage = vi.fn(async () => undefined);
    await notifyPanel({ sendMessage });
    expect(sendMessage).toHaveBeenCalledWith({ v: 1, type: STATE_CHANGED });
  });

  it("面板没开着时沉默 —— 「没人收」是常态，不是故障", async () => {
    const sendMessage = vi.fn(async () => {
      throw new Error("Could not establish connection. Receiving end does not exist.");
    });
    await expect(notifyPanel({ sendMessage })).resolves.toBeUndefined();
  });

  it("别的错误也不往上抛 —— 推不动一次状态，不该把采集和同步带崩", async () => {
    const sendMessage = vi.fn(async () => {
      throw new Error("什么别的毛病");
    });
    await expect(notifyPanel({ sendMessage })).resolves.toBeUndefined();
  });
});
