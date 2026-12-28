/*
 * 云谷任务 · 换肤 —— 设置页
 *
 * 两块内容：
 *   1. 插件自己的设置（启用换肤 / 深色模式三态 / 已交任务排序），和页面里的开关共用
 *      chrome.storage.local 的 yts-settings；
 *   2. 云谷课堂账号设置（头像、密码、语言、登出）。这四项不重新实现：
 *      头像和密码直接内嵌云谷课堂自己的页面（login.yungu.org/common/page），
 *      语言调用它自己的 /api/set_language，登出走它自己的注销流程。
 * 整个页面不发任何第三方请求。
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
    insights: false,
    motion: 'full',
    markAll: false,
    pasteSubmit: false,
    tz: 'beijing',
  };
  const SPLASH_EVERY = ['always', 'daily', 'session'];
  const TZS = ['beijing', 'local'];
  const MOTIONS = ['full', 'lite', 'off'];
  const THEMES = ['system', 'light', 'dark'];
  const SORTS = ['default', 'submit', 'deadline', 'publish'];
  const YUNGU = [
    'https://task.yungu.org/*',
    'https://evaluation.yungu.org/*',
    'https://further-education.yungu.org/*',
  ];
  const TASK = 'https://task.yungu.org/';
  const LOGOUT_URL = 'https://task.yungu.org/?doLogout=yes';
  const PANELS = {
    portrait: { title: '头像设置', path: 'changePortrait', height: 500, hint: '改完直接关掉就行，头像会自动刷新。' },
    psd: { title: '密码重置', path: 'changePsd', height: 340, hint: '改完直接关掉就行。' },
  };

  const $ = (id) => document.getElementById(id);
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const reduceMq = window.matchMedia('(prefers-reduced-motion: reduce)');
  const frame = $('modalFrame');

  let settings = Object.assign({}, DEFAULT);
  let lang = '';
  let account = null;
  let panelUrl = '';
  let toastTimer = 0;
  let logoutArmed = 0;

  // 设置页自己就在电脑时区里，把时区名和 UTC 偏移写出来，选之前能看清会换成什么
  function localTzLabel() {
    let name = '';
    try { name = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { name = ''; }
    const off = -new Date().getTimezoneOffset(); // 分钟，东区为正
    const abs = Math.abs(off);
    const two = (n) => (n < 10 ? '0' + n : '' + n);
    const utc = 'UTC' + (off < 0 ? '-' : '+') + two(Math.floor(abs / 60)) + (abs % 60 ? ':' + two(abs % 60) : '');
    return name ? name + ' · ' + utc : utc;
  }

  /* ---------- 插件设置 ---------- */
  function normalize(s) {
    const out = Object.assign({}, DEFAULT, s || {});
    if (!THEMES.includes(out.theme)) out.theme = 'system';
    // 固定档必须带 themeExplicit 标记才算数（见 content.js 的说明）
    if (out.theme !== 'system' && !(s && s.themeExplicit === true)) out.theme = 'system';
    out.themeExplicit = out.theme !== 'system';
    if (!SORTS.includes(out.sort)) out.sort = 'default';
    if (out.sortDir !== 'asc' && out.sortDir !== 'desc') out.sortDir = 'desc';
    if (typeof out.splash !== 'boolean') out.splash = true;
    if (!SPLASH_EVERY.includes(out.splashEvery)) out.splashEvery = 'always';
    out.insights = out.insights === true;
    if (!MOTIONS.includes(out.motion)) out.motion = 'full';
    out.markAll = out.markAll === true;
    if (typeof out.pasteSubmit !== 'boolean') out.pasteSubmit = false;
    if (!TZS.includes(out.tz)) out.tz = 'beijing';
    return out;
  }

  function effectiveDark(theme) {
    return theme === 'dark' || (theme === 'system' && mq.matches);
  }

  function save() {
    chrome.storage.local.set({
      [KEY]: Object.assign({}, settings, {
        dark: effectiveDark(settings.theme),
        themeExplicit: settings.theme !== 'system',
      }),
    });
  }

  function segSet(id, v) {
    document.querySelectorAll('#' + id + ' button').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.v === v));
    });
  }

  function render() {
    $('enabled').checked = !!settings.enabled;
    $('splash').checked = settings.splash !== false;
    $('insights').checked = settings.insights === true;
    $('markAll').checked = settings.markAll === true;
    $('pasteSubmit').checked = settings.pasteSubmit === true;
    segSet('splashEverySeg', settings.splashEvery || 'always');
    segSet('themeSeg', settings.theme);
    segSet('sortSeg', settings.sort);
    segSet('dirSeg', settings.sortDir);
    segSet('motionSeg', settings.motion);
    segSet('tzSeg', settings.tz);
    segSet('langSeg', lang);
    $('tzHint').textContent = settings.tz === 'local'
      ? '截止时间换算成 ' + localTzLabel() + '，日期列和倒计时跟着一起变'
      : '和平台写的截止时间一致';
    document.documentElement.dataset.theme = effectiveDark(settings.theme) ? 'dark' : 'light';
    $('motionHint').textContent = reduceMq.matches
      ? '系统开了「减少动态效果」，这里按「精简」处理'
      : '页面切换、侧栏选中底、列表重排时的过渡';
    $('themeHint').textContent = settings.theme === 'system'
      ? '系统现在是' + (mq.matches ? '深色' : '浅色') + '，云谷课堂跟着变'
      : '已固定为' + (settings.theme === 'dark' ? '深色' : '浅色') + '，不随系统变化';
    $('rowEvery').classList.toggle('is-idle', settings.splash === false);
    $('rowDir').classList.toggle('is-idle', settings.sort === 'default');
    const v = 'v' + chrome.runtime.getManifest().version;
    $('ver').textContent = v;
    $('ver2').textContent = v;
  }

  /* ---------- 平台接口 ---------- */
  // 从插件页面直接调平台接口时，平台会先回「请刷新！」(code 1000)：它要求先有一次
  // 站点页面加载（会种下会话 cookie）。所以第一次调用前先拉一次外壳 HTML 预热，
  // 之后如果还遇到 1000 就再预热一次重试。
  let warmed = false;

  async function warm() {
    if (warmed) return;
    warmed = true;
    try {
      await fetch(TASK, { credentials: 'include', cache: 'no-store' });
    } catch (e) { /* 忽略，下面会按未登录处理 */ }
  }

  async function api(path, init) {
    await warm();
    let last = null;
    for (let i = 0; i < 3; i++) {
      const r = await fetch(TASK + path, Object.assign({ credentials: 'include', cache: 'no-store' }, init || {}));
      const txt = await r.text();
      let j = null;
      try { j = JSON.parse(txt); } catch (e) { j = null; }
      last = { r: r, j: j, txt: txt };
      if (j && j.code === 1000) {
        warmed = false;
        await warm();
        await sleep(400);
        continue;
      }
      return last;
    }
    return last;
  }

  /* ---------- 账号 ---------- */
  function setChip(text, cls) {
    const el = $('loginState');
    el.textContent = text;
    el.className = 'chip' + (cls ? ' ' + cls : '');
  }

  function renderAccount() {
    const on = !!account;
    ['rowPortrait', 'rowPsd', 'rowLogout'].forEach((id) => { $(id).disabled = !on; });
    $('langSeg').classList.toggle('busy', !on);
    $('acctActions').hidden = on;
    const av = $('avatar');
    if (on) {
      if (account.avatar) {
        av.src = account.avatar;
        av.hidden = false;
        $('avatarPh').hidden = true;
      } else {
        av.hidden = true;
        $('avatarPh').hidden = false;
      }
      $('acctName').textContent = account.identityShowName || account.name || '已登录';
      const bits = [];
      if (account.schoolName) bits.push(account.schoolName);
      bits.push('学生');
      $('acctSub').textContent = bits.join(' · ');
      setChip('已登录', 'ok');
    } else {
      av.hidden = true;
      $('avatarPh').hidden = false;
      $('acctName').textContent = '未登录';
      $('acctSub').textContent = '登录云谷课堂后，这里可以改头像、密码、语言和退出账号';
      setChip('未登录', 'off');
    }
  }

  async function loadAccount() {
    try {
      const res = await api('api/currentUser');
      const j = res.j;
      account = j && j.ifLogin && j.content && j.content.userId ? j.content : null;
    } catch (e) {
      account = null;
    }
    renderAccount();
  }

  /* ---------- 语言 ---------- */
  function normLang(v) {
    if (!v) return '';
    return /^en/i.test(v) ? 'en' : 'cn';
  }

  // 平台没有「读语言」的接口，但外壳 HTML 里嵌着当前用户的 languageCode；
  // <html lang> 恒为 en，不能用。没有打开云谷课堂页面时也能读。
  async function detectLang() {
    try {
      const r = await fetch(TASK, { credentials: 'include', cache: 'no-store' });
      const html = await r.text();
      const m = /"languageCode"\s*:\s*"([^"]+)"/.exec(html) || /<html[^>]*\slang=["']([^"']+)["']/i.exec(html);
      if (m) return normLang(m[1]);
    } catch (e) { /* 忽略 */ }
    // 兜底：问已打开的云谷课堂页面（内容脚本按界面文案判断）
    try {
      const tabs = await chrome.tabs.query({ url: YUNGU });
      for (const t of tabs) {
        try {
          const info = await chrome.tabs.sendMessage(t.id, { type: 'yts-info' });
          if (info && info.lang) return normLang(info.lang);
        } catch (e) { /* 这个标签页还没注入内容脚本 */ }
      }
    } catch (e) { /* 忽略 */ }
    return '';
  }

  async function reloadYunguTabs() {
    try {
      const tabs = await chrome.tabs.query({ url: YUNGU });
      tabs.forEach((t) => {
        try { chrome.tabs.reload(t.id); } catch (e) { /* 忽略 */ }
      });
    } catch (e) { /* 忽略 */ }
  }

  async function setLanguage(v) {
    if (!account) {
      toast('请先登录云谷课堂', true);
      return;
    }
    if (v === lang) return;
    $('langSeg').classList.add('busy');
    try {
      const res = await api('api/set_language', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ languageCode: v }),
      });
      const j = res.j;
      if (!res.r.ok || (j && j.status === false)) throw new Error((j && j.message) || ('HTTP ' + res.r.status));
      lang = v;
      render();
      await reloadYunguTabs();
      toast('界面语言已切换为' + (v === 'cn' ? '中文' : 'English') + '，已打开的云谷课堂页面会自动刷新');
    } catch (e) {
      toast('切换失败：' + (e && e.message ? e.message : '未知错误'), true);
    } finally {
      $('langSeg').classList.remove('busy');
    }
  }

  /* ---------- 退出登录 ---------- */
  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // 走平台自己的注销流程（task.yungu.org/?doLogout=yes → CAS 注销），用后台标签页跑完再关掉
  async function doLogout() {
    toast('正在退出登录…');
    let tab = null;
    try {
      tab = await chrome.tabs.create({ url: LOGOUT_URL, active: false });
    } catch (e) {
      toast('打不开退出页面：' + (e && e.message ? e.message : '未知错误'), true);
      return;
    }
    const t0 = Date.now();
    let landed = false;
    while (Date.now() - t0 < 15000) {
      await sleep(500);
      try {
        const cur = await chrome.tabs.get(tab.id);
        if (cur.url && /cas\/login/.test(cur.url)) {
          landed = true;
          break;
        }
      } catch (e) {
        landed = true;
        break;
      }
    }
    try { await chrome.tabs.remove(tab.id); } catch (e) { /* 已经关掉了 */ }
    await reloadYunguTabs();
    await loadAccount();
    lang = await detectLang();
    render();
    toast(landed ? '已退出登录' : '已退出登录，如果页面没反应请手动刷新云谷课堂');
  }

  function onLogoutClick() {
    if (!account) return;
    if (Date.now() - logoutArmed > 4000) {
      logoutArmed = Date.now();
      $('rowLogout').classList.add('armed');
      $('logoutSub').textContent = '再点一次确认退出';
      setTimeout(() => {
        if (Date.now() - logoutArmed >= 3900) {
          $('rowLogout').classList.remove('armed');
          $('logoutSub').textContent = '退出当前云谷课堂账号';
        }
      }, 4100);
      return;
    }
    logoutArmed = 0;
    $('rowLogout').classList.remove('armed');
    $('logoutSub').textContent = '退出当前云谷课堂账号';
    doLogout();
  }

  /* ---------- 头像 / 密码：内嵌云谷课堂自己的页面 ---------- */
  function openPanel(kind) {
    if (!account) {
      toast('请先登录云谷课堂', true);
      return;
    }
    const p = PANELS[kind];
    panelUrl = 'https://login.yungu.org/common/page/#/user/' + p.path + '?language=' + (lang || 'cn');
    $('modalTitle').textContent = p.title;
    $('modalHint').textContent = p.hint;
    $('modalFallback').hidden = true;
    $('modalLoading').hidden = false;
    frame.hidden = true;
    frame.style.height = p.height + 'px';
    frame.src = panelUrl;
    $('modal').hidden = false;
    document.body.classList.add('modal-open');
  }

  function closePanel() {
    if ($('modal').hidden) return;
    $('modal').hidden = true;
    frame.src = 'about:blank';
    document.body.classList.remove('modal-open');
    loadAccount();
  }

  function openPanelInTab() {
    if (panelUrl) chrome.tabs.create({ url: panelUrl });
  }

  frame.addEventListener('load', () => {
    if (!panelUrl || frame.src === 'about:blank') return;
    $('modalLoading').hidden = true;
    let state = 'unknown';
    try {
      const d = frame.contentDocument;
      if (d && d.body) {
        const loginish = !!d.querySelector('#submitLogin') || /cas\/login/.test(d.location.href);
        state = loginish ? 'login' : (d.body.innerText.trim() ? 'ok' : 'empty');
      }
    } catch (e) {
      state = 'unknown';
    }
    // 读不到内容（unknown）时先按正常处理，只有确实看到登录页才提示换标签页
    if (state === 'login' || state === 'empty') {
      frame.hidden = true;
      $('modalFallback').hidden = false;
    } else {
      frame.hidden = false;
    }
  });

  /* ---------- 提示 ---------- */
  function toast(msg, bad) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.toggle('bad', !!bad);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3800);
  }

  /* ---------- 事件 ---------- */
  $('enabled').addEventListener('change', () => {
    settings.enabled = $('enabled').checked;
    save();
  });

  $('themeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !b.dataset.v) return;
    settings.theme = b.dataset.v;
    save();
    render();
  });

  $('sortSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !b.dataset.v) return;
    settings.sort = b.dataset.v;
    save();
    render();
  });

  $('dirSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !b.dataset.v) return;
    settings.sortDir = b.dataset.v;
    save();
    render();
  });

  $('langSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b && b.dataset.v) setLanguage(b.dataset.v);
  });

  $('splash').addEventListener('change', () => {
    settings.splash = $('splash').checked;
    save();
    render();
  });

  $('insights').addEventListener('change', () => {
    settings.insights = $('insights').checked;
    save();
  });

  $('markAll').addEventListener('change', () => {
    settings.markAll = $('markAll').checked;
    save();
  });

  $('pasteSubmit').addEventListener('change', () => {
    settings.pasteSubmit = $('pasteSubmit').checked;
    save();
  });

  $('splashEverySeg').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !b.dataset.v) return;
    settings.splashEvery = b.dataset.v;
    save();
    render();
  });

  $('tzSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !b.dataset.v) return;
    settings.tz = b.dataset.v;
    save();
    render();
  });

  $('motionSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !b.dataset.v) return;
    settings.motion = b.dataset.v;
    save();
    render();
  });

  // 预览：新开一个主页标签页，网址带 ?yts-splash=play 强制播一遍
  $('splashPreview').addEventListener('click', () => {
    chrome.tabs.create({ url: TASK + '?yts-splash=play' });
  });

  $('reset').addEventListener('click', () => {
    settings = Object.assign({}, DEFAULT);
    save();
    render();
    toast('插件设置已恢复默认');
  });

  $('rowPortrait').addEventListener('click', () => openPanel('portrait'));
  $('rowPsd').addEventListener('click', () => openPanel('psd'));
  $('rowLogout').addEventListener('click', onLogoutClick);
  $('openSite').addEventListener('click', () => chrome.tabs.create({ url: TASK }));
  $('modalClose').addEventListener('click', closePanel);
  $('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closePanel(); });
  $('modalOpenTab').addEventListener('click', openPanelInTab);
  $('modalOpenTab2').addEventListener('click', openPanelInTab);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePanel(); });

  // 内嵌页面改完头像会通知父窗口
  window.addEventListener('message', (e) => {
    if (e.origin !== 'https://login.yungu.org') return;
    loadAccount();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[KEY]) return;
    settings = normalize(changes[KEY].newValue);
    render();
  });

  if (mq.addEventListener) mq.addEventListener('change', render);
  else if (mq.addListener) mq.addListener(render);

  /* ---------- 左侧目录：滚到哪一节就亮哪一节 ---------- */
  const links = Array.from(document.querySelectorAll('#nav a'));
  function markNav() {
    let cur = links[0];
    links.forEach((a) => {
      const sec = document.querySelector(a.getAttribute('href'));
      if (sec && sec.getBoundingClientRect().top < 160) cur = a;
    });
    links.forEach((a) => a.setAttribute('aria-current', String(a === cur)));
  }
  window.addEventListener('scroll', markNav, { passive: true });
  markNav();

  /* ---------- 启动 ---------- */
  chrome.storage.local.get([KEY], (res) => {
    settings = normalize(res && res[KEY]);
    render();
    renderAccount();
    loadAccount()
      .then(() => detectLang())
      .then((v) => {
        lang = v;
        render();
      });
  });
})();
