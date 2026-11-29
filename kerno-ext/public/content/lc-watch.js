// 发现「提交结果出现了」就通知后台。不解析代码，不读编辑器，不插入 UI。
// 选择器哪天失效也只是退回到 alarms 心跳，不会丢数据。
let last = 0;
function ping(reason) {
  const now = Date.now();
  if (now - last < 2000) return;
  last = now;
  chrome.runtime.sendMessage({ v: 1, type: "lcSubmissionObserved", reason });
}
const observer = new MutationObserver(() => {
  if (location.pathname.includes("/submissions/")) return ping("url");
  if (document.querySelector('[data-e2e-locator="submission-result"]')) ping("dom");
});
observer.observe(document.documentElement, { childList: true, subtree: true });
