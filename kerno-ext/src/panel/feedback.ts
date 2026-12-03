/**
 * 「反馈」：面板里写，跳到 GitHub 预填好的新建 issue 页，用户自己点 Submit。
 *
 * 用户 2026-12-02 定：发到专门收反馈的公开仓库（代码仓库可以私有）；以用户自己的
 * GitHub 账号发。零 API 请求、零新权限 —— 只是开一个网页。
 * 附带的只有扩展版本和浏览器版本：不带用户名、仓库名、题目数据。
 */
import { t } from "../i18n/index.js";
import { en } from "../i18n/en.js";
import { zh } from "../i18n/zh.js";

export const FEEDBACK_REPO = "echo-xiao/kerno-feedback";

/**
 * 反馈框里默认填好的模板（用户 2026-12-02 要的）。原样没改就不让发 ——
 * 一条只有模板的 issue 什么都没说。
 */
export const FEEDBACK_TEMPLATE = zh["fb.template"];

/** 当前界面语言的模板 */
export function feedbackTemplate(): string {
  return t("fb.template");
}

/** 用户写了东西没有：标题不空，或者正文和模板不一样 */
export function feedbackWritten(title: string, body: string): boolean {
  return title.trim() !== "" || (body.trim() !== "" && body.trim() !== zh["fb.template"].trim() && body.trim() !== en["fb.template"].trim());
}

/** 网址太长 GitHub 会拒（414），正文截到这里 */
const MAX_BODY = 4000;

export function feedbackUrl(o: { title: string; body: string; version: string; browser: string }): string {
  const title = o.title.trim() || o.body.trim().split("\n")[0]!.slice(0, 60) || t("fb.fallbackTitle");
  let text = o.body.trim();
  if (text.length > MAX_BODY) text = `${text.slice(0, MAX_BODY)}\n\n${t("fb.truncated")}`;
  const body = `${text}\n\n---\nKerno ${o.version} · ${o.browser}`;
  const q = new URLSearchParams({ title: title.slice(0, 200), body });
  return `https://github.com/${FEEDBACK_REPO}/issues/new?${q.toString()}`;
}

/** 「Chrome 143」这样；认不出就写 navigator 给的原串的前一段 */
export function browserLabel(ua: string): string {
  // Edge / Opera 的 UA 里也有 Chrome/…，先认它们
  const m = /(Edg|OPR)\/(\d+)/.exec(ua) ?? /(Chrome)\/(\d+)/.exec(ua);
  if (!m) return ua.slice(0, 60);
  const name = m[1] === "Edg" ? "Edge" : m[1] === "OPR" ? "Opera" : "Chrome";
  return `${name} ${m[2]}`;
}
