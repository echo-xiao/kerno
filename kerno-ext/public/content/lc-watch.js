// 发现「提交结果出现了」就通知后台。不解析代码，不读编辑器，不插入 UI。
// 选择器哪天失效也只是退回到 alarms 心跳，不会丢数据。
//
// **只报「刚发生」的那一下**（2026-12-02）。原先是「DOM 每变一次就看一眼，
// 是提交记录页 / 结果在页面上就报」，限流 2 秒 —— 而 LeetCode 的页面一直在变，
// 停在提交记录页上就是每 2 秒报一次，每次后台都跑一整轮采集，于是 429。
// 现在按边沿报：URL 刚切进一个新的提交记录页、结果元素从无到有。
let lastPath = null;
let hadResult = false;

function ping(reason) {
  chrome.runtime.sendMessage({ v: 1, type: "lcSubmissionObserved", reason });
}

function check() {
  const path = location.pathname;
  if (path.includes("/submissions/") && path !== lastPath) {
    lastPath = path;
    ping("url");
  } else if (!path.includes("/submissions/")) {
    lastPath = null;
  }
  const hasResult = document.querySelector('[data-e2e-locator="submission-result"]') !== null;
  if (hasResult && !hadResult) ping("dom");
  hadResult = hasResult;
}

new MutationObserver(check).observe(document.documentElement, { childList: true, subtree: true });
check();
