import { describe, expect, it } from "vitest";
import { remoteChangedWhileEditing } from "../../src/background/notice.js";

describe("编辑中远端变了", () => {
  it("在编辑这道题，而远端 sha 和开编辑器时那份不一样 → 要说一句", () => {
    expect(
      remoteChangedWhileEditing({ editing: { cardId: "c33" }, cardId: "c33", baseSha: "a", freshSha: "b" }),
    ).toBe(true);
  });

  it("sha 一样 → 不说", () => {
    expect(
      remoteChangedWhileEditing({ editing: { cardId: "c33" }, cardId: "c33", baseSha: "a", freshSha: "a" }),
    ).toBe(false);
  });

  it("没在编辑 → 不说（阅读态下内容直接换成新的就对了）", () => {
    expect(
      remoteChangedWhileEditing({ editing: null, cardId: "c33", baseSha: "a", freshSha: "b" }),
    ).toBe(false);
  });

  it("在编辑另一道题 → 不说", () => {
    expect(
      remoteChangedWhileEditing({ editing: { cardId: "c34" }, cardId: "c33", baseSha: "a", freshSha: "b" }),
    ).toBe(false);
  });

  it("baseSha 是 null（开编辑器时仓库里还没这个文件）→ 别人新建了它，要说", () => {
    expect(
      remoteChangedWhileEditing({ editing: { cardId: "c33" }, cardId: "c33", baseSha: null, freshSha: "b" }),
    ).toBe(true);
  });
});
