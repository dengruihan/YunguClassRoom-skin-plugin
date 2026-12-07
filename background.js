/*
 * 云谷任务 · 换肤 —— 后台脚本
 * 只做一件事：内容脚本（页面里的「插件设置」入口）不能直接打开设置页，
 * 由这里代开。没有任何网络请求。
 */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'yts-open-options') return;
  chrome.runtime.openOptionsPage(() => {
    sendResponse({ ok: true });
  });
  return true;
});
