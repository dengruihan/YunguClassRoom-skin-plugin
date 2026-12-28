/*
 * 云谷任务 · 换肤 —— 弹出面板
 * 和设置页共用同一份设置（chrome.storage.local 的 yts-settings）。
 */
(() => {
  'use strict';

  const KEY = 'yts-settings';
  const DEFAULT = {
    enabled: true,
    theme: 'system',
    themeExplicit: false,
    dark: false,
    sort: 'default',
    sortDir: 'desc',
    splash: true,
    splashEvery: 'always',
  };
  const THEMES = ['system', 'light', 'dark'];

  const enabled = document.getElementById('enabled');
  const hint = document.getElementById('themeHint');
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  let current = Object.assign({}, DEFAULT);

  function normalize(s) {
    const out = Object.assign({}, DEFAULT, s || {});
    if (!THEMES.includes(out.theme)) out.theme = 'system';
    // 固定档必须带 themeExplicit 标记才算数（见 content.js 的说明）
    if (out.theme !== 'system' && !(s && s.themeExplicit === true)) out.theme = 'system';
    out.themeExplicit = out.theme !== 'system';
    if (out.sortDir !== 'asc' && out.sortDir !== 'desc') out.sortDir = 'desc';
    return out;
  }

  function effectiveDark(theme) {
    return theme === 'dark' || (theme === 'system' && mq.matches);
  }

  function render() {
    enabled.checked = !!current.enabled;
    document.body.classList.toggle('is-off', !current.enabled);
    document.getElementById('stateHint').textContent = current.enabled ? '已启用' : '已关闭，云谷课堂是原样';
    document.querySelectorAll('#themeSeg button').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.v === current.theme));
    });
    document.documentElement.dataset.theme = effectiveDark(current.theme) ? 'dark' : 'light';
    hint.textContent = current.theme === 'system'
      ? '系统现在是' + (mq.matches ? '深色' : '浅色') + '，跟着它变'
      : '已固定为' + (current.theme === 'dark' ? '深色' : '浅色');
  }

  function save() {
    const payload = Object.assign({}, current, {
      dark: effectiveDark(current.theme),
      themeExplicit: current.theme !== 'system',
    });
    chrome.storage.local.set({ [KEY]: payload });
  }

  chrome.storage.local.get([KEY], (res) => {
    current = normalize(res && res[KEY]);
    render();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[KEY]) return;
    current = normalize(changes[KEY].newValue);
    render();
  });

  enabled.addEventListener('change', () => {
    current.enabled = enabled.checked;
    save();
    render();
  });

  document.getElementById('themeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !b.dataset.v) return;
    current.theme = b.dataset.v;
    save();
    render();
  });

  document.getElementById('openOptions').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  document.getElementById('openSite').addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://task.yungu.org/' });
  });

  if (mq.addEventListener) mq.addEventListener('change', render);
  else if (mq.addListener) mq.addListener(render);
})();
