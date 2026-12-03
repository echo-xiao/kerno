import { describe, expect, it } from "vitest";
import { zh } from "../../src/i18n/zh.js";
import { en } from "../../src/i18n/en.js";
import { resolveLang, setLang, t } from "../../src/i18n/index.js";

describe("i18n", () => {
  it("两份文案的键一模一样", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
  });
  it("英文文案里没有汉字", () => {
    const bad = Object.entries(en).filter(([, v]) => /[一-鿿]/.test(v));
    expect(bad).toEqual([]);
  });
  it("跟随系统：zh 开头是中文，其余英文", () => {
    expect(resolveLang("system", "zh-CN")).toBe("zh");
    expect(resolveLang("system", "en-US")).toBe("en");
    expect(resolveLang("en", "zh-CN")).toBe("en");
  });
  it("t 按当前语言取值并填占位", () => {
    setLang("en");
    expect(t("settings.language")).toBe("Language");
    expect(t("today.overdueDays", { n: 3 })).toBe("3d");
    setLang("zh");
    expect(t("today.overdueDays", { n: 3 })).toBe("3 天");
  });
});
