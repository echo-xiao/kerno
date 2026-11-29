import { describe, expect, it, vi } from "vitest";
import { openPanelOnIconClick } from "../../src/background/panelBehavior.js";

describe("openPanelOnIconClick", () => {
  it("显式要求点图标就开面板 —— MV3 默认不开，点了什么都不会发生", async () => {
    const setPanelBehavior = vi.fn(async (_o: { openPanelOnActionClick: boolean }) => {});
    await openPanelOnIconClick({ setPanelBehavior });
    expect(setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: true });
  });

  it("老版本 Chrome 上这个调用会被拒 —— 不能因此把整个 worker 带崩", async () => {
    const setPanelBehavior = vi.fn(async () => {
      throw new Error("not supported");
    });
    await expect(openPanelOnIconClick({ setPanelBehavior })).resolves.toBeUndefined();
  });
});
