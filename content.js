/*
 * 云谷任务 · 换肤 —— 内容脚本
 * 在 task.yungu.org 的所有 frame 里运行，只对「我的任务」列表（#/task）做这些事：
 *   1. 给每张任务卡追加日期列；未交的再追加倒计时，并写入紧急度与时间桶
 *   2. 在页签下方追加一条工具条：
 *        待完成页签     → 快捷筛选 + 往后两周的日期条（都只作用于当前页）
 *        已交 / 已归档  → 排序（默认 / 提交时间 / 截止时间 / 发布时间）
 *        右侧常驻       → 总数、排序后的翻页
 *   3. 按插件开关切换 <html> 上的 yts-on / yts-dark
 * 不改站点原有 DOM 结构，只做追加；样式全部在 content.css。
 *
 * 排序的做法：把整张已交列表取回来排好，再写回应用自己的 store（task/save），
 * 卡片仍然由平台自己渲染，所以点击、状态、评价这些行为都不受影响。
 * 提交时间来自 /api/studentHomeworkCourseStatistics 的 submitTime 字段。
 *
 * 注意：内容脚本在隔离世界，读不到页面的 window.g_app._store，
 * 所以 store 的读写由同目录的 bridge.js（manifest 里 world: "MAIN"）代理。
 */
(() => {
  'use strict';
  if (window.__YTS_LOADED__) return;
  window.__YTS_LOADED__ = true;

  const isTop = window === window.top;
  const doc = document;
  let root = doc.documentElement;

  const KEY = 'yts-settings';
  // theme 是三态：system 跟随系统 / light 固定浅色 / dark 固定深色。
  // dark 字段是「此刻实际是不是深色」，页面内的开关和旧版本读它。
  const THEMES = [
    { key: 'system', label: '跟随系统' },
    { key: 'light', label: '浅色' },
    { key: 'dark', label: '深色' },
  ];
  const DEFAULT = {
    enabled: true,
    theme: 'system',
    themeExplicit: false,
    dark: false,
    sort: 'default',
    sortDir: 'desc',
    splash: true,
    splashEvery: 'always',
    view: 'card',
    insights: false,
    motion: 'full',
    markAll: false, // 所有任务都可标记为已交（插件自己补按钮）
    pasteSubmit: false, // 粘贴文件传完是否直接提交（默认只上传，提交留给用户点）
    tz: 'beijing', // 截止时间与倒计时用哪个时区：beijing 北京时间（默认）/ local 电脑时区
  };
  const hasExt = typeof chrome !== 'undefined' && !!chrome.storage && !!chrome.storage.local;

  // 组件切换时盖在上面的旧画面（.yts-held）是列表的副本，不能算进来
  const CARD = '[class*="studentTabCardBox___"]:not(.yts-held *)';
  const GROUP = '[class*="studentSortCard___"]:not(.yts-held *)';
  const HEAD = '[class*="taskHead___"]';
  const TABBAR = '[class*="tabbar___"]';
  const CONTENT = '[class*="taskContent___"]:not(.yts-held):not(.yts-held *)';
  // 界面切成英文后状态文案也变了（To submit / Submitted / Confirmed / Archived），
  // 两套语言都要认；带 not 的（Not Submitted）不能算已完成
  const DONE = /已交|已确认|已归档|已上交|(?<!not\s)(submitted|confirmed|archived)/i;
  const DAY = 86400000;
  const PAGE = 10;
  const SUBMIT_TTL = 10 * 60 * 1000;

  const CHIPS = [
    { key: 'all', label: '全部' },
    { key: 'week', label: '7 天内' },
    { key: 'overdue', label: '已逾期' },
  ];
  // 日期条画几天；再往后的合成一格「更晚」。筛选键：d:YYYY-MM-DD 某一天，late 更晚
  const STRIP_DAYS = 14;
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  // short：合并下拉被挤窄时占位文字用的短名（见 fitMergeText）
  const SORTS = [
    { key: 'default', label: '默认', short: '默认' },
    { key: 'submit', label: '提交时间', short: '提交' },
    { key: 'deadline', label: '截止时间', short: '截止' },
    { key: 'publish', label: '发布时间', short: '发布' },
  ];

  // 窄窗口下胶囊会收成图标圆钮（见 fitBar 的档位）。图标跟界面里其它图标同一套：24×24 描边。
  const ICONS = {
    sort_default: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    sort_submit: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
    sort_deadline: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    sort_publish: '<path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z"/>',
    filter_all: '<path d="M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    filter_week: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    filter_overdue: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0zM12 9v4M12 17h.01"/>',
    dir_up: '<path d="M12 19V5M5 12l7-7 7 7"/>',
    dir_down: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
  };

  function iconSvg(name) {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
  }

  const state = {
    enabled: true,
    theme: 'system',
    dark: false,
    splash: true,
    splashEvery: 'always',
    view: 'card',
    insights: false,
    motion: 'full',
    markAll: false,
    pasteSubmit: false,
    tz: 'beijing',
    course: '',
    filter: 'all',
    sort: 'default',
    sortDir: 'desc',
    page: 1,
  };

  // 排序用的缓存与状态
  const sort = {
    all: null, // 当前页签的完整任务数组（服务端顺序）
    sig: '', // 这份数据对应的查询条件
    submitMap: null, // taskPublishId -> 提交时间（毫秒）
    submitAt: 0,
    ours: null, // 我们写进 store 的那份数据
    owning: false, // store 里现在是不是我们的数据
    loading: false,
    error: '',
    total: 0,
    pages: 1,
    missing: 0,
  };

  let bar = null;
  let parts = null;
  let fab = null;
  let emptyEl = null;
  let timer = 0;

  // 连续曲率圆角的贝塞尔系数。页面上的圆角走 CSS 的 corner-shape，这里只给课表导出图片
  // 的 canvas 用（schedSquircle）
  const SQ_K = { e: 1.528665, a: 1.088493, b: 0.868407, p1: 0.074911, p2: 0.631494, c: 0.169060, d: 0.372824 };

  // 阻尼弹簧的位移曲线，采样成 linear()：给滑块和卡片重排用
  function springEasing(duration, stiffness, damping, steps) {
    const w = Math.sqrt(stiffness);
    const z = damping / (2 * w);
    const wd = w * Math.sqrt(Math.max(0.0001, 1 - z * z));
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * duration;
      const v = 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + ((z * w) / wd) * Math.sin(wd * t));
      pts.push(+v.toFixed(4));
    }
    pts[0] = 0;
    pts[steps] = 1;
    return 'linear(' + pts.join(', ') + ')';
  }

  function injectTokens() {
    if (!root || root.__ytsTokens) return;
    root.__ytsTokens = true;
    // 浏览器不支持 linear() 时退回一条带轻微回弹的贝塞尔
    const spring = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('transition-timing-function', 'linear(0, 1)')
      ? springEasing(0.42, 340, 32, 24)
      : 'cubic-bezier(0.34, 1.36, 0.64, 1)';
    const st = doc.createElement('style');
    st.id = 'yts-tokens';
    st.textContent = 'html.yts-on{--yts-spring:' + spring + '}';
    (doc.head || doc.documentElement).appendChild(st);
  }

  /* ---------- 开关与设置 ---------- */
  function normalize(s) {
    const out = Object.assign({}, DEFAULT, s || {});
    if (!SORTS.some((x) => x.key === out.sort)) out.sort = 'default';
    if (out.sortDir !== 'asc' && out.sortDir !== 'desc') out.sortDir = 'desc';
    if (out.view !== 'card' && out.view !== 'row') out.view = 'card';
    out.insights = out.insights === true;
    if (!MOTIONS.some((x) => x.key === out.motion)) out.motion = 'full';
    out.markAll = out.markAll === true;
    if (typeof out.pasteSubmit !== 'boolean') out.pasteSubmit = false;
    if (out.tz !== 'local') out.tz = 'beijing';
    // 启动动画的两项也要原样带回来：写设置时漏掉它们会被重置成默认
    if (typeof out.splash !== 'boolean') out.splash = true;
    if (out.splashEvery !== 'daily' && out.splashEvery !== 'session') out.splashEvery = 'always';
    if (!THEMES.some((x) => x.key === out.theme)) out.theme = 'system';
    // 固定档必须带 themeExplicit 标记才算数。v1.4–v1.6 里在页面内点一下深色开关就会
    // 把主题永久写死（更早的版本只有 dark 布尔值），那些都不是在设置页里选过的，
    // 一律回到跟随系统；在设置页 / 弹窗里明确选过浅色或深色的，照旧保留。
    if (out.theme !== 'system' && !(s && s.themeExplicit === true)) out.theme = 'system';
    out.themeExplicit = out.theme !== 'system';
    return out;
  }

  /* ---------- 深色模式：跟随系统 ---------- */
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function systemDark() {
    return !!(mq && mq.matches);
  }

  function effectiveDark(theme) {
    return theme === 'dark' || (theme === 'system' && systemDark());
  }

  function themeLabel() {
    const t = THEMES.find((x) => x.key === state.theme) || THEMES[0];
    return t.label;
  }

  function themeTip() {
    if (state.theme !== 'system') return '深色模式：' + themeLabel();
    return '深色模式：跟随系统（当前' + (state.dark ? '深色' : '浅色') + '）';
  }

  function readSettings(cb) {
    if (hasExt) {
      chrome.storage.local.get([KEY], (res) => {
        const raw = (res && res[KEY]) || {};
        const s = normalize(raw);
        mirror(s); // 顺手把镜像补上：只在设置页改过设置时，页面里原本没有镜像
        healStorage(raw, s);
        cb(s);
      });
      return;
    }
    let local = null;
    try { local = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { local = null; }
    cb(normalize(window.__YTS_SETTINGS__ || local || {}));
  }

  // 启动动画（splash.js）在 document_start 要同步读设置，等不起 chrome.storage 的异步回调，
  // 所以每次写设置都顺手镜像一份到 localStorage
  function mirror(s) {
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* 隐私模式下忽略 */ }
  }

  // 读到「没带标记的固定档」时把它落回存储（normalize 已经把它当回跟随系统），
  // 免得这份旧值一直留在那儿
  function healStorage(raw, norm) {
    if (!hasExt || !raw) return;
    if (raw.theme === norm.theme && raw.themeExplicit === norm.themeExplicit) return;
    chrome.storage.local.set({ [KEY]: norm });
  }

  function writeSettings() {
    const payload = {
      enabled: state.enabled,
      theme: state.theme,
      themeExplicit: state.theme !== 'system',
      dark: state.dark,
      sort: state.sort,
      sortDir: state.sortDir,
      splash: state.splash,
      splashEvery: state.splashEvery,
      view: state.view,
      insights: state.insights,
      motion: state.motion,
      markAll: state.markAll,
      pasteSubmit: state.pasteSubmit,
      tz: state.tz,
    };
    mirror(payload);
    if (hasExt) {
      chrome.storage.local.set({ [KEY]: payload });
      return;
    }
    try { localStorage.setItem(KEY, JSON.stringify(payload)); } catch (e) { /* 隐私模式下忽略 */ }
    window.dispatchEvent(new CustomEvent('yts-settings', { detail: payload }));
  }

  function adopt(s) {
    state.enabled = !!s.enabled;
    state.theme = s.theme;
    state.dark = effectiveDark(s.theme);
    state.sort = s.sort;
    state.sortDir = s.sortDir;
    state.splash = s.splash !== false;
    state.splashEvery = s.splashEvery;
    state.view = 'card';
    state.insights = !!s.insights;
    state.motion = s.motion;
    state.markAll = !!s.markAll;
    state.pasteSubmit = s.pasteSubmit === true;
    state.tz = s.tz === 'local' ? 'local' : 'beijing';
  }

  // 深色模式要连外层外壳一起压暗，所以把状态同步到顶层文档
  function syncTop() {
    if (isTop) return;
    try {
      const top = window.top;
      const el = top && top.document && top.document.documentElement;
      if (!el) return;
      el.classList.toggle('yts-on', !!state.enabled);
      el.classList.toggle('yts-dark', !!state.enabled && !!state.dark);
      el.classList.toggle('yts-hide-insights', !!state.enabled && !state.insights);
      const lv = motionLevel();
      if (el.dataset.ytsMotion !== lv) el.dataset.ytsMotion = lv;
    } catch (e) { /* 跨域时忽略 */ }
  }

  function applySettings() {
    const on = !!state.enabled;
    root.classList.toggle('yts-on', on);
    root.classList.toggle('yts-dark', on && !!state.dark);
    if (root.dataset.ytsView !== state.view) root.dataset.ytsView = state.view;
    root.classList.toggle('yts-hide-insights', on && !state.insights);
    const lv = motionLevel();
    if (root.dataset.ytsMotion !== lv) root.dataset.ytsMotion = lv;
    syncTop();
    syncRoute();
    if (on && state.dark) scheduleInk();
    else clearInk();
    if (!on) pageCancel();
    schedule();
  }

  if (hasExt && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[KEY]) return;
      const raw = changes[KEY].newValue || {};
      const s = normalize(raw);
      mirror(s);
      healStorage(raw, s);
      const lookChanged = !!s.enabled !== !!state.enabled || effectiveDark(s.theme) !== !!state.dark;
      if (!lookChanged) {
        adopt(s);
        applySettings();
        return;
      }
      if (!isTop) {
        // 顶层正在做整页扩散：先别动，等它来喊；等不到就自己切
        const wasDark = !!state.dark;
        const wasOn = !!state.enabled;
        adopt(s);
        state.dark = wasDark;
        state.enabled = wasOn;
        if (themeDefer) clearTimeout(themeDefer);
        themeDefer = setTimeout(() => { themeDefer = 0; adopt(s); applySettings(); }, 260);
        return;
      }
      themeReveal(() => { adopt(s); applySettings(); });
    });
  }
  window.addEventListener('yts-settings', (e) => {
    adopt(normalize((e && e.detail) || {}));
    applySettings();
  });
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY) return;
    readSettings((s) => { adopt(s); applySettings(); });
  });

  // 系统外观切了（跟随系统时）跟着切。
  // 不能只靠每个 frame 自己的 matchMedia 事件：实测有 frame 收不到（跨域 iframe 尤其明显），
  // 而云谷课堂的任务列表 / 日历 / 统计都在 iframe 里。所以任何一处感知到变化，都把
  // 「此刻实际是不是深色」写回存储，其他 frame 和标签页靠 storage 变更事件一起跟上；
  // 页面重新可见时和每分钟的自检再对一次账，漏掉的事件能自己补上。
  function syncSystem() {
    if (state.theme !== 'system') return;
    const d = systemDark();
    if (d === !!state.dark) return;
    if (isTop) {
      themeReveal(() => { state.dark = d; applySettings(); writeSettings(); });
      return;
    }
    state.dark = d;
    applySettings();
    writeSettings();
  }

  if (mq) {
    if (mq.addEventListener) mq.addEventListener('change', syncSystem);
    else if (mq.addListener) mq.addListener(syncSystem);
  }
  doc.addEventListener('visibilitychange', () => { if (!doc.hidden) syncSystem(); });

  // 平台的 <html lang> 恒为 en，所以按外壳导航的文案判断当前语言
  function pageLang() {
    const labels = doc.querySelectorAll('[class*="PcParentStudentLayout_navButtonLabel-"]');
    for (let i = 0; i < labels.length; i++) {
      const t = (labels[i].textContent || '').trim();
      if (!t) continue;
      return /[\u4e00-\u9fa5]/.test(t) ? 'cn' : 'en';
    }
    return '';
  }

  // 设置页会来问当前语言和主题
  if (hasExt && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || msg.type !== 'yts-info') return;
      sendResponse({
        lang: pageLang(),
        theme: state.theme,
        dark: state.dark,
        enabled: state.enabled,
        route: routeOf(),
      });
    });
  }

  /* ---------- 路由：任务列表 / 日历 / 统计 / 任务详情 + 全站其他板块 ---------- */
  function onTaskRoute() {
    return /^#\/task(\?|$)/.test(location.hash || '');
  }

  // 外壳（task.yungu.org）走 hash；内嵌应用有的走 pathname，有的走自己的 hash，
  // 还有两个跨域子应用（evaluation / further-education）嵌在 iframe 里。
  function routeOf() {
    const host = location.hostname || '';
    const p = location.pathname || '';
    const h = location.hash || '';
    if (host === 'evaluation.yungu.org') return 'eval';
    if (host === 'further-education.yungu.org') return 'planning';
    if (/^\/classroom\/student\/tasks\//.test(p)) return 'detail';
    if (/^\/classroom\/student\/course/.test(p)) return 'course';
    if (/^\/newSchoolCalendar/.test(p)) return 'schoolcal';
    if (/^\/exam(\/|$)/.test(p)) return 'exam';
    if (/^\/umiTask/.test(p)) {
      if (/^#\/standardizedExam/.test(h)) return 'examlist';
      if (/^#\/taskCalendar/.test(h)) return 'calendar';
      if (/^#\/taskDetail/.test(h)) return 'insights';
      if (/^#\/task(\?|$)/.test(h)) return 'task';
      return '';
    }
    if (/^#\/task(\?|$)/.test(h)) return 'task';
    if (/^#\/taskCalendar/.test(h)) return 'calendar';
    if (/^#\/taskDetail/.test(h)) return 'insights';
    if (/^#\/student\/course/.test(h)) return 'classroom';
    if (/^#\/station\/notice(\?|$|\/)/.test(h)) return 'notice';
    if (/^#\/studentTargetDetail/.test(h)) return 'goal';
    if (/^#\/archives/.test(h)) return 'portfolio';
    if (/^#\/studentTemplate/.test(h)) return 'behavior';
    if (/^#\/studentCourse/.test(h)) return 'academic';
    if (/^#\/(stage|literacy|defense|literacyReportCardOfStudent)(\?|$|\/)/.test(h)) return 'assessment';
    if (/^#\/furtherEducationPlanning/.test(h)) return 'future';
    if (/^#\/mistakesCollection/.test(h)) return 'tests';
    if (/^#\/treasureChest/.test(h)) return 'tools';
    if (/^#\/(calendar|schoolcalendar)(\?|$)/.test(h)) return 'caltop';
    return '';
  }

  const ROUTE_CLASS = {
    task: 'yts-route-task',
    calendar: 'yts-route-cal',
    insights: 'yts-route-insights',
    detail: 'yts-route-detail',
    classroom: 'yts-route-classroom',
    course: 'yts-route-course',
    goal: 'yts-route-goal',
    portfolio: 'yts-route-portfolio',
    behavior: 'yts-route-behavior',
    academic: 'yts-route-academic',
    assessment: 'yts-route-assessment',
    eval: 'yts-route-eval',
    future: 'yts-route-future',
    examlist: 'yts-route-examlist',
    planning: 'yts-route-planning',
    tests: 'yts-route-tests',
    exam: 'yts-route-exam',
    tools: 'yts-route-tools',
    schoolcal: 'yts-route-schoolcal',
    caltop: 'yts-route-caltop',
    notice: 'yts-route-notice',
  };

  // 这四页有自己的一套排版；其余页面统一走「全站层」（content-app.css）
  // 站内信页只做深色适配，不走「全站层」的通用排版（浅色下保持平台原样）
  const BESPOKE = { task: 1, calendar: 1, insights: 1, detail: 1, notice: 1 };

  function syncRoute() {
    if (!root) return;
    const r = routeOf();
    Object.keys(ROUTE_CLASS).forEach((k) => {
      root.classList.toggle(ROUTE_CLASS[k], k === r);
    });
    root.classList.toggle('yts-app', !!r && !BESPOKE[r]);
  }

  /* ---------- 时区 ---------- */
  // 平台卡片上的截止时间永远按北京时间写（服务端写死 Asia/Shanghai；实测和接口的
  // deadlineTimeMillis 逐条对得上）。倒计时以前拿这段文字按电脑时区去解析，于是整个
  // 时区差都被算进去了。现在解析一律按北京时间还原成「真正的时刻」，倒计时对着这个时刻算；
  // 选了「电脑时区」时，再把卡片上的截止文字换算过去——两处永远同一个时区。
  const BJ = 8 * 3600000; // 北京时间固定 UTC+8，没有夏令时

  function useLocalTz() {
    return state.tz === 'local';
  }

  // 显示时区下的年月日时分
  function tzParts(ts) {
    if (useLocalTz()) {
      const d = new Date(ts);
      return { y: d.getFullYear(), mo: d.getMonth() + 1, d: d.getDate(), hh: d.getHours(), mm: d.getMinutes() };
    }
    const d = new Date(ts + BJ);
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes() };
  }

  // 显示时区下「now 那天」的 0 点，再往后数 addDays 天。
  // 电脑时区走本地 Date（夏令时切换那天也准），北京时间是固定偏移，直接算。
  function dayStart(now, addDays) {
    if (useLocalTz()) {
      const d = new Date(now);
      d.setHours(0, 0, 0, 0);
      if (addDays) d.setDate(d.getDate() + addDays);
      return d.getTime();
    }
    const d = new Date(now + BJ);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + addDays * DAY - BJ;
  }

  /* ---------- 截止时间解析 ---------- */
  // 平台写的文字 → 真正的时刻（毫秒）。文字按北京时间读，不管设置里选的是哪个时区。
  function parseDeadline(text) {
    if (!text) return null;
    let y = null, mo = null, d = null;
    const full = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
    if (full) {
      y = +full[1]; mo = +full[2]; d = +full[3];
    } else {
      const short = /(\d{1,2})[-/.](\d{1,2})/.exec(text);
      if (!short) return null;
      mo = +short[1]; d = +short[2];
      // 平台只有「今年」的日期才省略年份（往年、明年的都带年份，实测接口数据如此），
      // 所以没写年份就是北京时间的今年，哪怕已经过去大半年。
      // 唯一的例外：页面开着跨了年，卡片上还是去年写的「12-30」，按今年算会变成快一年之后
      const today = new Date(Date.now() + BJ);
      y = today.getUTCFullYear();
      const todayTs = Date.UTC(y, today.getUTCMonth(), today.getUTCDate());
      if (Date.UTC(y, mo - 1, d) - todayTs > 330 * DAY) y -= 1;
    }
    const time = /(\d{1,2}):(\d{2})/.exec(text);
    const hh = time ? +time[1] : 23;
    const mm = time ? +time[2] : 59;
    const ts = Date.UTC(y, mo - 1, d, hh, mm, 0, 0) - BJ;
    return Number.isFinite(ts) ? ts : null;
  }

  function describe(ts, now) {
    const diff = ts - now;
    const abs = Math.abs(diff);
    const mins = Math.floor(abs / 60000); // 不能四舍五入：59.5 分会进到 60，落进「0 小时」
    const hours = Math.floor(abs / 3600000);
    const days = Math.floor(abs / DAY);
    let label;
    if (diff < 0) {
      if (mins < 60) label = '刚逾期';
      else if (hours < 24) label = '逾期 ' + hours + ' 小时';
      else label = '逾期 ' + days + ' 天';
    } else if (mins < 60) {
      label = '还剩 ' + Math.max(1, mins) + ' 分钟';
    } else if (hours < 24) {
      label = '还剩 ' + hours + ' 小时';
    } else if (days < 7) {
      label = '还剩 ' + days + ' 天';
    } else {
      label = days + ' 天后';
    }
    let level;
    if (diff < 0) level = 'overdue';
    else if (hours < 6) level = 'critical';
    else if (hours < 24) level = 'soon';
    else if (days < 3) level = 'week';
    else level = 'later';
    return { label: label, level: level };
  }

  // 「7 天内」按显示时区划天，和卡片上写的截止时间对得上
  function bucket(ts, now) {
    if (ts < now) return 'overdue';
    if (ts < dayStart(now, 8)) return 'week';
    return 'later';
  }

  // 显示时区下的日期键（YYYY-MM-DD），日期列和日期条都用它对
  function dayKey(ts) {
    const p = tzParts(ts);
    return p.y + '-' + pad(p.mo) + '-' + pad(p.d);
  }

  function weekday(ts) {
    const p = tzParts(ts);
    return WEEK[new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay()];
  }

  function setData(el, name, value) {
    if (el.dataset[name] !== value) el.dataset[name] = value;
  }

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function pad(n) {
    return n < 10 ? '0' + n : '' + n;
  }

  function fmtShort(ts) {
    const p = tzParts(ts);
    return pad(p.mo) + '-' + pad(p.d) + ' ' + pad(p.hh) + ':' + pad(p.mm);
  }

  // 只用来拼统计接口的查询区间（前后各留 30 天），不是给人看的，按本机时区就行
  function fmtDate(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /* ---------- 卡片上的截止时间文字 ---------- */
  // 平台那个 <div class="deadTime___"> 里只有一个文本节点，是 React 管的：只改 nodeValue，
  // 不换节点——换成新节点会让 React 手里的引用失效，平台之后再改截止时间就写不回来了。
  function setDeadlineText(el, text) {
    const node = el.firstChild;
    if (node && node.nodeType === 3 && el.childNodes.length === 1) {
      if (node.nodeValue !== text) node.nodeValue = text;
      return;
    }
    if (el.textContent !== text) el.textContent = text;
  }

  // 平台写的原文。改写后原文存在 data-yts-orig 里；平台自己把截止时间改了（React 写回新文字）
  // 就以新文字为准。
  function deadlineRaw(el) {
    const cur = el.textContent || '';
    if (el.dataset.ytsOrig === undefined) return cur;
    if (cur !== el.dataset.ytsShown && cur !== el.dataset.ytsOrig) {
      delete el.dataset.ytsOrig;
      delete el.dataset.ytsShown;
      return cur;
    }
    return el.dataset.ytsOrig;
  }

  // 把北京时间的截止文字换算成电脑时区，格式跟着原文走（带不带年份、用哪种分隔符）
  function localDeadlineText(raw, ts) {
    if (!/\d{1,2}:\d{2}/.test(raw)) return null; // 没写时间的极少见，不凭空补一个时间
    const p = tzParts(ts);
    const full = /(\d{4})([-/.])(\d{1,2})\2(\d{1,2})/.exec(raw);
    let date;
    if (full) {
      date = p.y + full[2] + pad(p.mo) + full[2] + pad(p.d);
    } else {
      const short = /(\d{1,2})([-/.])(\d{1,2})/.exec(raw);
      date = pad(p.mo) + (short ? short[2] : '-') + pad(p.d);
    }
    return date + ' ' + pad(p.hh) + ':' + pad(p.mm);
  }

  // 按显示时区把截止文字写回卡片；北京时区下原样不动（平台写的本来就是北京时间）
  function renderDeadline(el, raw, ts) {
    const want = useLocalTz() && ts !== null ? localDeadlineText(raw, ts) : raw;
    setDeadlineText(el, want === null ? raw : want);
    if (want === null || want === raw) {
      delete el.dataset.ytsOrig;
      delete el.dataset.ytsShown;
      return;
    }
    el.dataset.ytsOrig = raw;
    el.dataset.ytsShown = want;
  }

  /* ---------- 强调色标记 ---------- */
  // 老师粘过来的正文、统计表里的数字都带内联颜色。CSS 用 !important 统一成正文色，
  // 但那样会把「红色强调」一起抹掉，所以先在这里认出强调色，打上 data-yts-accent。
  function parseRgb(str) {
    if (!str) return null;
    let m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(str);
    if (m) return [+m[1], +m[2], +m[3]];
    m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(str.trim());
    if (!m) return null;
    let h = m[1];
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }

  // 返回色相与饱和度；灰阶返回 null
  function hueOf(rgb) {
    const r = rgb[0] / 255;
    const g = rgb[1] / 255;
    const b = rgb[2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    if (d < 0.08) return null;
    let h;
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
    const l = (max + min) / 2;
    const s = d / (1 - Math.abs(2 * l - 1) || 1);
    return { h: h, s: s };
  }

  function markAccents(scope) {
    if (!scope) return;
    scope.querySelectorAll('[style]').forEach((el) => {
      if (el.dataset.ytsRt) return;
      el.dataset.ytsRt = '1';
      const rgb = parseRgb(el.style.color);
      if (!rgb) return;
      const hs = hueOf(rgb);
      if (!hs || hs.s < 0.35) return;
      // 蓝紫是标题色，按正文处理；红 / 橙 / 绿才算强调
      if (hs.h <= 45 || hs.h >= 330) el.dataset.ytsAccent = 'red';
      else if (hs.h <= 75) el.dataset.ytsAccent = 'amber';
      else if (hs.h <= 170) el.dataset.ytsAccent = 'green';
    });
  }

  /* ---------- 悬浮深色开关 ---------- */
  // 列表页的深色开关在工具条里；日历 / 统计 / 详情页没有工具条，给一个悬浮按钮。
  const ICON_MOON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';
  const ICON_SUN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4"/></svg>';

  function ensureFab() {
    // 只在顶层文档放一个：iframe 里再放一个会叠出两个按钮
    if (!isTop || !doc.body) return;
    if (!fab || !fab.isConnected) {
      fab = doc.createElement('button');
      fab.type = 'button';
      fab.className = 'yts-fab';
      fab.setAttribute('aria-label', '切换深色模式');
      fab.addEventListener('click', toggleDark);
      doc.body.appendChild(fab);
    }
    const icon = state.dark ? 'sun' : 'moon';
    if (fab.dataset.icon !== icon) {
      fab.dataset.icon = icon;
      fab.innerHTML = state.dark ? ICON_SUN : ICON_MOON;
    }
    const pressed = String(!!state.dark);
    if (fab.getAttribute('aria-pressed') !== pressed) fab.setAttribute('aria-pressed', pressed);
    const tip = themeTip();
    if (fab.title !== tip) fab.title = tip;
  }

  function removeFab() {
    if (fab) {
      fab.remove();
      fab = null;
    }
  }

  /* ---------- 日期列 ---------- */
  // 每条任务最左边写截止那天：几号 + 月份星期。隔了半年以上的写年份，星期已经没意义了。
  function renderDate(card, ts, now) {
    let el = card.querySelector('.yts-date');
    if (ts === null) {
      if (el) el.remove();
      return;
    }
    if (!el) {
      el = doc.createElement('span');
      el.className = 'yts-date';
      el.appendChild(doc.createElement('b'));
      el.appendChild(doc.createElement('small'));
      card.appendChild(el);
    }
    const p = tzParts(ts);
    setText(el.firstChild, String(p.d));
    setText(el.lastChild, Math.abs(ts - now) < 180 * DAY ? p.mo + '月 ' + weekday(ts) : p.y + '/' + p.mo);
  }

  // 同一天的几条挨在一起时，日期只在第一条写（像日程本那样）。
  // 被筛掉的不算：第一条藏起来了，日期要顺到下一条。
  function markSameDay() {
    let prev = '';
    let group = null;
    doc.querySelectorAll(CARD).forEach((box) => {
      if (box.classList.contains('yts-hidden') || box.classList.contains('yts-flip-out')) return;
      const g = box.closest(GROUP);
      const day = box.dataset.ytsDay || '';
      if (day && day === prev && g === group) setData(box, 'ytsSame', '1');
      else if (box.dataset.ytsSame) delete box.dataset.ytsSame;
      prev = day;
      group = g;
    });
  }

  /* ---------- 倒计时标记 ---------- */
  function enhance() {
    const now = Date.now();
    const todo = isTodoTab();
    let index = 0;
    doc.querySelectorAll(CARD).forEach((box) => {
      const card = box.querySelector('[class*="studentCard___"]');
      if (!card) return;
      // 入场动画的错峰序号
      if (box.style.getPropertyValue('--yts-i') !== String(index)) box.style.setProperty('--yts-i', String(index));
      index += 1;
      // 评论数 / 目标标记：没有文字就不占位置
      ['news', 'goals'].forEach((k) => {
        const el = card.querySelector('[class*="' + k + '___"]');
        if (!el) return;
        if ((el.textContent || '').trim()) el.setAttribute('data-yts-has', '1');
        else el.removeAttribute('data-yts-has');
      });
      const deadEl = card.querySelector('[class*="deadTime___"]');
      const statusEl = card.querySelector('[class*="status___"]');
      const status = statusEl ? statusEl.textContent.trim() : '';
      const raw = deadEl ? deadlineRaw(deadEl) : '';
      const ts = parseDeadline(raw);
      if (deadEl && ts !== null) renderDeadline(deadEl, raw, ts);
      renderDate(card, ts, now);
      if (ts !== null) setData(box, 'ytsDay', dayKey(ts));
      else if (box.dataset.ytsDay) delete box.dataset.ytsDay;
      // 「待完成」里的「未交」不用每条都写
      if (statusEl) {
        const plain = todo && /^(未交|to submit|not submitted)$/i.test(status);
        if (plain !== statusEl.hasAttribute('data-yts-plain')) statusEl.toggleAttribute('data-yts-plain', plain);
      }
      const pending = ts !== null && !DONE.test(status);
      let chip = card.querySelector('.yts-due');

      if (!pending) {
        if (chip) chip.remove();
        if (box.dataset.ytsLevel) delete box.dataset.ytsLevel;
        setData(box, 'ytsBucket', 'none');
        return;
      }
      const info = describe(ts, now);
      if (!chip) {
        chip = doc.createElement('span');
        chip.className = 'yts-due';
        card.appendChild(chip);
      }
      setText(chip, info.label);
      setData(box, 'ytsLevel', info.level);
      setData(box, 'ytsBucket', bucket(ts, now));
    });
    if (!todo) markSameDay(); // 待完成页签在筛选之后再算（applyFilter）
  }

  /* ---------- 两周条 ---------- */
  // 往后 14 天每天一格，格子里的点是那天要交几项；点一格只看那一天，再点一次看全部。
  let strip = null;

  function ensureStrip() {
    const show = isTodoTab();
    if (!strip || !strip.isConnected) {
      strip = doc.createElement('div');
      strip.className = 'yts-strip';
      strip.hidden = true;
      const box = doc.createElement('div');
      box.className = 'yts-strip-in';
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', '按截止日期查看');
      box.addEventListener('click', (e) => {
        const b = e.target && e.target.closest ? e.target.closest('.yts-day') : null;
        if (!b || (b.dataset.n === '0' && b.getAttribute('aria-pressed') !== 'true')) return;
        state.filter = state.filter === b.dataset.key ? 'all' : b.dataset.key;
        applyFilter();
      });
      strip.appendChild(box);
      doc.body.appendChild(strip);
    }
    if (strip.hidden !== !show) strip.hidden = !show;
  }

  // list：[{ day, level }]，当前课程下还没到期的任务
  function renderStrip(list) {
    if (!strip || strip.hidden) return;
    const box = strip.firstChild;
    const now = Date.now();
    const cells = [];
    for (let i = 0; i < STRIP_DAYS; i++) {
      // 取当天正午，夏令时切换那天也不会跨到隔壁
      const ts = dayStart(now, i) + DAY / 2;
      const p = tzParts(ts);
      cells.push({ key: 'd:' + dayKey(ts), top: i === 0 ? '今天' : i === 1 ? '明天' : weekday(ts), num: p.d === 1 ? p.mo + '/1' : String(p.d), full: p.mo + '月' + p.d + '日 ' + weekday(ts), items: [] });
    }
    const last = cells[STRIP_DAYS - 1].key.slice(2);
    const late = { key: 'late', top: '更晚', num: '', full: '两周以后', items: [] };
    list.forEach((t) => {
      const c = cells.find((x) => x.key === 'd:' + t.day);
      if (c) c.items.push(t);
      else if (t.day > last) late.items.push(t);
    });
    late.num = String(late.items.length);
    cells.push(late);
    // 选中的那天已经不在条上了（跨了零点）：回到全部
    if (/^d:/.test(state.filter) && !cells.some((c) => c.key === state.filter)) {
      state.filter = 'all';
      schedule();
    }
    const sig = cells.map((c) => c.key).join('|');
    if (box.dataset.sig !== sig) {
      box.dataset.sig = sig;
      box.textContent = '';
      cells.forEach((c, i) => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'yts-day' + (i === 0 ? ' is-today' : '') + (c.key === 'late' ? ' is-late' : '');
        b.dataset.key = c.key;
        ['yts-day-w', 'yts-day-n', 'yts-day-d'].forEach((cls) => {
          const s = doc.createElement('span');
          s.className = cls;
          b.appendChild(s);
        });
        box.appendChild(b);
      });
    }
    const ORDER = ['critical', 'soon', 'week', 'later'];
    cells.forEach((c, i) => {
      const b = box.children[i];
      const n = c.items.length;
      setText(b.children[0], c.top);
      setText(b.children[1], c.num);
      setData(b, 'n', String(n));
      setData(b, 'level', ORDER.find((l) => c.items.some((t) => t.level === l)) || 'later');
      const label = c.full + (n ? '，' + n + ' 项' : '，没有任务');
      if (b.getAttribute('aria-label') !== label) { b.setAttribute('aria-label', label); b.title = label; }
      const on = String(state.filter === c.key);
      if (b.getAttribute('aria-pressed') !== on) b.setAttribute('aria-pressed', on);
      const off = String(n === 0 && on !== 'true');
      if (b.getAttribute('aria-disabled') !== off) b.setAttribute('aria-disabled', off);
      const tab = off === 'true' ? -1 : 0;
      if (b.tabIndex !== tab) b.tabIndex = tab;
      const dots = b.children[2];
      const want = c.key === 'late' ? 0 : Math.min(n, 4);
      if (dots.childElementCount !== want) {
        dots.textContent = '';
        for (let k = 0; k < want; k++) {
          const dot = doc.createElement('i');
          if (k === 3) dot.className = 'is-more';
          dots.appendChild(dot);
        }
      }
    });
  }

  /* ---------- 提交时间标记（只在按提交时间排序时出现） ---------- */
  // 平台重绘列表有延迟：卡片和任务对不上时宁可不标，也不要把时间贴到别的任务上
  function sameTask(card, task) {
    if (!task) return false;
    const el = card.querySelector('[class*="title___"]');
    const dom = el ? (el.textContent || '').trim() : '';
    const want = String(task.title || '').trim();
    if (!dom || !want) return false;
    if (dom === want) return true;
    const n = Math.min(dom.length, want.length, 24); // 平台可能截断超长标题
    return n >= 8 && dom.slice(0, n) === want.slice(0, n);
  }

  function enhanceSubmit() {
    const show = sort.owning && state.sort === 'submit' && !!sort.submitMap && isSortableTab();
    const group = show && sort.ours && sort.ours.data[0] ? sort.ours.data[0].taskList : null;
    const cards = doc.querySelectorAll(CARD);
    const mapped = !!group && group.length === cards.length;
    cards.forEach((box, i) => {
      const card = box.querySelector('[class*="studentCard___"]');
      if (!card) return;
      let chip = card.querySelector('.yts-submit');
      const task = mapped && sameTask(card, group[i]) ? group[i] : null;
      const ts = task ? sort.submitMap.get(task.taskPublishId) : null;
      if (!ts) {
        if (chip) chip.remove();
        return;
      }
      if (!chip) {
        chip = doc.createElement('span');
        chip.className = 'yts-submit';
        card.appendChild(chip);
      }
      setText(chip, '提交 ' + fmtShort(ts));
    });
  }

  /* ---------- 与页面主世界的桥 ---------- */
  // 内容脚本跑在隔离世界，读不到页面自己的 window.g_app._store（平台的任务列表数据在里面）。
  // 排序需要的 store 读写由 manifest 里 world: "MAIN" 的 bridge.js 代理：
  // 它把状态快照 postMessage 过来，我们把 dispatch 也 postMessage 过去。
  const BRIDGE_TAG = 'yts-bridge';
  const bridge = { snap: null, seq: 0, pending: {}, lastPing: 0 };
  const bootAt = Date.now();

  function postToPage(name, payload) {
    const id = ++bridge.seq;
    try {
      window.postMessage({ yts: BRIDGE_TAG, dir: 'c2p', id: id, name: name, payload: payload }, '*');
    } catch (e) { /* 忽略 */ }
    return id;
  }

  function pingBridge() {
    const now = Date.now();
    if (now - bridge.lastPing < 1000) return;
    bridge.lastPing = now;
    postToPage('ping', null);
  }

  function dispatchToPage(action, ours) {
    return new Promise((resolve) => {
      const id = postToPage('dispatch', { action: action, ours: !!ours });
      bridge.pending[id] = resolve;
      setTimeout(() => {
        if (bridge.pending[id]) {
          delete bridge.pending[id];
          resolve(false);
        }
      }, 3000);
    });
  }

  // 和 dispatchToPage 同一套回执机制，只是消息名不同（不会碰排序用的 ours 标记）
  function askPage(name, payload) {
    return new Promise((resolve) => {
      const id = postToPage(name, payload);
      bridge.pending[id] = resolve;
      setTimeout(() => {
        if (bridge.pending[id]) {
          delete bridge.pending[id];
          resolve(false);
        }
      }, 3000);
    });
  }

  window.addEventListener('message', (e) => {
    const msg = e.data;
    if (!msg || msg.yts !== BRIDGE_TAG) return;
    // 站内信有时开在 iframe 里：子 frame 把「已读」转发上来，由顶层去对未读数
    if (msg.dir === 'c2p' && msg.name === 'notice-read') {
      if (e.source !== window && e.origin === location.origin) noticeOnRead();
      return;
    }
    if (e.source !== window || msg.dir !== 'p2c') return;
    if (msg.name === 'state') {
      const p = msg.payload || {};
      bridge.snap = p.ready ? p : null;
      // 平台自己刷了列表（切页签、搜索、刷新）：交还控制权并让缓存失效
      if (sort.owning && bridge.snap && !bridge.snap.ours) {
        sort.owning = false;
        sort.ours = null;
        sort.all = null;
        sort.sig = '';
        if (root) root.classList.remove('yts-own');
      }
      schedule();
      return;
    }
    if (msg.name === 'net') {
      net.busy = !!(msg.payload && msg.payload.busy);
      return;
    }
    if (msg.name === 'wrote') {
      if (inDetailLayer()) frameTell('yts-dv-wrote');
      return;
    }
    if (msg.name === 'overview') {
      xqOnData(msg.payload);
      return;
    }
    if (msg.name === 'achievement') {
      scoreRateOnData(msg.payload);
      markOnData(msg.payload);
      return;
    }
    if (msg.name === 'notice-read') {
      noticeOnRead();
      return;
    }
    if (msg.name === 'res' && msg.payload && bridge.pending[msg.payload.id]) {
      const done = bridge.pending[msg.payload.id];
      delete bridge.pending[msg.payload.id];
      done(!!msg.payload.ok);
    }
  });

  /* ---------- 平台状态（来自桥的快照） ---------- */
  function taskState() {
    return bridge.snap;
  }

  function activeTabEl() {
    return doc.querySelector(TABBAR + ' li[class*="active___"]');
  }

  // 页签对应的任务状态：待完成 0、已交 2、已归档 1（已归档的请求要带学期）
  function statusOf() {
    const st = bridge.snap;
    const a = st && typeof st.status === 'number' ? st.status : null;
    if (a === 0 || a === 1 || a === 2) return a;
    const el = activeTabEl();
    if (!el) return -1;
    return el.id === 'tab1' ? 2 : el.id === 'tab2' ? 1 : 0;
  }

  function isTodoTab() {
    const el = activeTabEl();
    if (el) return el.id === 'tab0';
    return statusOf() === 0;
  }

  // 只有真正渲染任务列表的 frame 才有页签栏；外层外壳即使也有自己的 store 也不参与排序
  function isListFrame() {
    return !!doc.querySelector(TABBAR);
  }

  function isSortableTab() {
    if (!isListFrame()) return false;
    const s = statusOf();
    return s === 1 || s === 2;
  }

  function paramsOf(st) {
    const status = statusOf();
    const s = st || bridge.snap || {};
    return {
      status: status,
      courseId: s.courseId || '',
      keyword: s.keyWord || '',
      semesterId: status === 1 ? s.semesterId || '' : '',
    };
  }

  function sigOf(p) {
    return p.status + '|' + p.courseId + '|' + p.keyword + '|' + p.semesterId;
  }

  /* ---------- 数据加载 ---------- */
  async function fetchJson(url) {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    if (!j || j.status === false) throw new Error((j && j.message) || '接口返回失败');
    return j.content;
  }

  function listUrl(p, pageNum, pageSize) {
    let url = '/api/getAllTasks?courseId=' + encodeURIComponent(p.courseId) +
      '&includeContentLike=' + encodeURIComponent(p.keyword) +
      '&inCludeTaskStatus=' + p.status +
      '&pageNum=' + pageNum +
      '&pageSize=' + pageSize;
    if (p.semesterId !== '' && p.semesterId !== null && p.semesterId !== undefined) {
      url += '&semesterId=' + encodeURIComponent(p.semesterId);
    }
    return url;
  }

  function flatten(content) {
    const all = [];
    ((content && content.data) || []).forEach((g) => (g.taskList || []).forEach((t) => all.push(t)));
    return all;
  }

  // 一次取回整张列表（服务端 pageSize 上限足够大，不够再翻）
  async function loadAll(p) {
    const first = await fetchJson(listUrl(p, 1, 500));
    const all = flatten(first);
    const total = Number(first && first.total) || all.length;
    let page = 2;
    while (all.length < total && page <= 20) {
      const more = flatten(await fetchJson(listUrl(p, page, 500)));
      if (!more.length) break;
      more.forEach((t) => all.push(t));
      page += 1;
    }
    return all;
  }

  const ahead = { sig: '', at: 0, job: null };

  // 鼠标移到「已交」「已归档」上：整张列表先取起来，点下去就不用等排序
  function loadAhead(e) {
    const li = e.target && e.target.closest ? e.target.closest(TABBAR + ' li') : null;
    if (!li || !state.enabled || !isListFrame() || (state.sort === 'default' && !state.course)) return;
    const status = li.id === 'tab1' ? 2 : li.id === 'tab2' ? 1 : 0;
    if (!status || status === statusOf()) return;
    const s = taskState() || {};
    const p = { status: status, courseId: s.courseId || '', keyword: s.keyWord || '', semesterId: status === 1 ? s.semesterId || '' : '' };
    const sig = sigOf(p);
    if (ahead.sig === sig && Date.now() - ahead.at < 8000) return;
    ahead.sig = sig;
    ahead.at = Date.now();
    ahead.job = loadAll(p).catch(() => null);
  }

  async function currentUserId() {
    const c = await fetchJson('/api/currentUser');
    return c && c.userId ? c.userId : null;
  }

  // 提交时间只在统计接口里，字段是 submitTime（毫秒）
  async function loadSubmitMap(all) {
    const stuId = (all[0] && all[0].stuId) || (await currentUserId());
    if (!stuId) throw new Error('拿不到学生 ID');
    let minPub = Infinity;
    let maxDl = -Infinity;
    all.forEach((t) => {
      if (t.publishTimeMillis) minPub = Math.min(minPub, t.publishTimeMillis);
      if (t.deadlineTimeMillis) maxDl = Math.max(maxDl, t.deadlineTimeMillis);
    });
    const now = Date.now();
    if (!Number.isFinite(minPub)) minPub = now - 400 * DAY;
    if (!Number.isFinite(maxDl)) maxDl = now + 400 * DAY;
    const url = '/api/studentHomeworkCourseStatistics?studentId=' + encodeURIComponent(stuId) +
      '&weekType=4&startTime=' + fmtDate(minPub - 30 * DAY) +
      '&endTime=' + fmtDate(maxDl + 30 * DAY);
    const content = await fetchJson(url);
    const map = new Map();
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 8) return;
      if (Array.isArray(o)) {
        o.forEach((x) => walk(x, depth + 1));
        return;
      }
      const id = o.taskPublishId;
      if (id !== undefined && id !== null && o.submitTime) {
        const n = Number(o.submitTime);
        if (Number.isFinite(n) && !map.has(id)) map.set(id, n);
      }
      Object.keys(o).forEach((k) => walk(o[k], depth + 1));
    };
    walk(content, 0);
    return map;
  }

  /* ---------- 排序 ---------- */
  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function valueOf(task, key) {
    if (key === 'submit') {
      const v = sort.submitMap ? sort.submitMap.get(task.taskPublishId) : undefined;
      return v === undefined ? null : v;
    }
    if (key === 'deadline') return num(task.deadlineTimeMillis);
    if (key === 'publish') return num(task.publishTimeMillis);
    return null;
  }

  function sortTasks(all) {
    if (state.sort === 'default') return all.slice();
    const dir = state.sortDir === 'asc' ? 1 : -1;
    const key = state.sort;
    return all.slice().sort((a, b) => {
      const va = valueOf(a, key);
      const vb = valueOf(b, key);
      if (va === null && vb === null) return 0;
      if (va === null) return 1; // 没有时间的永远排在最后
      if (vb === null) return -1;
      if (va === vb) return 0;
      return va > vb ? dir : -dir;
    });
  }

  function applyPage() {
    if (!sort.all) return;
    const base = state.course
      ? sort.all.filter((t) => cleanCourse(t.courseName) === state.course)
      : sort.all;
    const sorted = sortTasks(base);
    sort.total = sorted.length;
    sort.pages = Math.max(1, Math.ceil(sort.total / PAGE));
    if (state.page > sort.pages) state.page = sort.pages;
    if (state.page < 1) state.page = 1;
    const slice = sorted.slice((state.page - 1) * PAGE, state.page * PAGE);
    sort.missing = state.sort === 'submit' && sort.submitMap
      ? sorted.filter((t) => !sort.submitMap.has(t.taskPublishId)).length
      : 0;
    if (!bridge.snap) return;
    const content = { pageSize: PAGE, pageNum: state.page, total: sort.total, data: [{ groupName: 'list', taskList: slice }] };
    sort.ours = content;
    sort.owning = true;
    root.classList.add('yts-own');
    dispatchToPage({ type: 'task/save', AllTasks: content }, true).then((ok) => {
      // 桥没接上：别假装已经排好序，让工具条把问题说出来
      if (ok || sort.ours !== content) return;
      sort.owning = false;
      sort.ours = null;
      if (root) root.classList.remove('yts-own');
      sort.error = '写回列表失败';
      renderBar();
    });
    // 列表内容整个换掉了，回到顶部
    const scroller = doc.querySelector(CONTENT);
    if (scroller) scroller.scrollTop = 0;
    if (emptyEl) emptyEl.hidden = !(state.course && sort.total === 0);
  }

  // 把列表交还给平台：按平台自己的参数取回第一页
  function restorePlatform() {
    sort.owning = false;
    sort.ours = null;
    state.page = 1;
    if (root) root.classList.remove('yts-own');
    const st = taskState();
    if (!st) return;
    const p = paramsOf(st);
    fetchJson(listUrl(p, 1, PAGE))
      .then((content) => {
        if (!content || sort.owning) return;
        const n = (content.data || []).reduce((a, g) => a + ((g && g.taskList) || []).length, 0);
        // 我们拼的地址拿不到数据（平台这个页签走的是别的接口）：宁可留着现在的列表，也不要把它清空
        if (!n && Number(content.total) > 0) return;
        // 平台自己已经刷过列表了：别用我们的结果盖掉它
        if (bridge.snap && !bridge.snap.ours) return;
        dispatchToPage({ type: 'task/save', AllTasks: content }, false);
      })
      .catch(() => { /* 交还失败就保持现状，平台下次刷新会自己恢复 */ });
  }

  // 查询条件变了（切页签、搜索、筛课程）：平台会自己刷列表，这里只交还控制权，不再发请求去盖它
  function handBack() {
    sort.owning = false;
    sort.ours = null;
    state.page = 1;
    if (root) root.classList.remove('yts-own');
    // 万一平台没刷（store 里还是我们那份数据），再按平台参数取回第一页
    setTimeout(() => {
      if (sort.owning || !state.enabled) return;
      if (bridge.snap && bridge.snap.ours) restorePlatform();
    }, 1500);
  }

  function refreshSort(reapply) {
    if (!state.enabled || !root || !root.classList.contains('yts-route-task')) return;
    const st = taskState();
    if (!st) {
      pingBridge();
      return;
    }
    const p = paramsOf(st);
    const sig = sigOf(p);
    const wantOwn = isSortableTab() && (state.sort !== 'default' || !!state.course);
    if (!wantOwn) {
      if (sort.owning) {
        if (sort.sig && sig !== sort.sig) handBack();
        else restorePlatform();
      }
      return;
    }
    if (sort.loading) return;
    const needSubmit = state.sort === 'submit';
    const staleData = !sort.all || sort.sig !== sig;
    const staleSubmit = needSubmit && (!sort.submitMap || Date.now() - sort.submitAt > SUBMIT_TTL);
    if (staleData || staleSubmit) {
      loadSorted(p, sig, needSubmit);
      return;
    }
    if (reapply || !sort.owning) applyPage();
    renderBar();
    enhanceSubmit();
  }

  async function loadSorted(p, sig, needSubmit) {
    sort.loading = true;
    sort.error = '';
    renderBar();
    try {
      if (!sort.all || sort.sig !== sig) {
        // 鼠标移到页签上时已经先取了一份
        const early = ahead.sig === sig && Date.now() - ahead.at < 8000 ? await ahead.job : null;
        ahead.sig = '';
        const all = early || await loadAll(p);
        const st = taskState();
        if (!st || sigOf(paramsOf(st)) !== sig) {
          // 加载期间查询条件又变了：丢掉这份数据，等下一轮重新取
          sort.loading = false;
          schedule();
          return;
        }
        sort.all = all;
        sort.sig = sig;
      }
      if (needSubmit && (!sort.submitMap || Date.now() - sort.submitAt > SUBMIT_TTL)) {
        sort.submitMap = await loadSubmitMap(sort.all);
        sort.submitAt = Date.now();
      }
      sort.loading = false;
    } catch (e) {
      sort.loading = false;
      sort.error = (e && e.message) || '加载失败';
      renderBar();
      return;
    }
    // 加载期间页签或排序可能又变了：按最新状态决定要不要接管列表
    if (!state.enabled || !root || !root.classList.contains('yts-route-task') || !isListFrame() || !isSortableTab() || (state.sort === 'default' && !state.course)) {
      if (sort.owning) {
        const now = taskState();
        const nowSig = now ? sigOf(paramsOf(now)) : '';
        if (sort.sig && nowSig && nowSig !== sort.sig) handBack();
        else restorePlatform();
      }
      renderBar();
      return;
    }
    // 刚取到新数据，无论之前是否接管过，都要按最新设置重新写回
    applyPage();
    renderBar();
    enhanceSubmit();
    // 加载期间切到了「提交时间」但提交时间还没拿到：再补一次
    if (state.sort === 'submit' && !sort.submitMap) refreshSort(true);
  }

  /* ---------- 合并下拉：窄窗口下把几个控件收进一个下拉 ---------- */
  // 第一项是占位项，显示当前状态的摘要；选中任何真实选项后都会回到它，
  // 所以下拉里永远能靠「✓」看到每个分组当前选的是哪一项。
  function buildMerge(kind, label) {
    const wrap = doc.createElement('div');
    wrap.className = 'yts-merge-wrap yts-merge-' + kind;
    const sel = doc.createElement('select');
    sel.className = 'yts-merge';
    sel.setAttribute('aria-label', label);
    sel.addEventListener('change', () => {
      const v = sel.value;
      sel.selectedIndex = 0;
      if (!v) return;
      const i = v.indexOf(':');
      const k = v.slice(0, i);
      const val = v.slice(i + 1);
      if (k === 'sort') setSort(val);
      else if (k === 'dir') setDir(val);
      else if (k === 'course') setCourse(val);
      else if (k === 'filter') { state.filter = val; applyFilter(); }
      renderBar();
    });
    wrap.appendChild(sel);
    return { wrap: wrap, sel: sel };
  }

  function mergeBase(v) {
    const i = v.indexOf(':');
    const k = v.slice(0, i);
    const val = v.slice(i + 1);
    if (k === 'sort') { const s = SORTS.find((x) => x.key === val); return s ? s.label : val; }
    if (k === 'dir') return val === 'asc' ? '最早在前' : '最新在前';
    if (k === 'filter') {
      const c = CHIPS.find((x) => x.key === val);
      const n = bar && bar.querySelector('.yts-chip[data-key="' + val + '"] .yts-chip-n');
      const t = n ? n.textContent.trim() : '';
      return (c ? c.label : val) + (t ? '（' + t + '）' : '');
    }
    if (k === 'course') return val || '全部课程';
    return val;
  }

  function mergeOn(v) {
    const i = v.indexOf(':');
    const k = v.slice(0, i);
    const val = v.slice(i + 1);
    if (k === 'sort') return state.sort === val;
    if (k === 'dir') return state.sortDir === val;
    if (k === 'filter') return state.filter === val;
    if (k === 'course') return state.course === val;
    return false;
  }

  // 结构（分组和选项）变了才重建；文案和勾选每次都刷，但不碰 DOM 结构，
  // 这样下拉开着的时候也不会被关掉。summaries 是占位文字的候选（完整 → 最短），
  // 实际显示哪一条由 fitMergeText 按下拉当下的宽度挑。
  function syncMerge(sel, groups, summaries) {
    sel.summaries = summaries;
    const sig = groups.map((g) => g.label + '>' + g.items.join(',')).join('|');
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.textContent = '';
      const ph = doc.createElement('option');
      ph.value = '';
      sel.appendChild(ph);
      groups.forEach((g) => {
        const og = doc.createElement('optgroup');
        og.label = g.label;
        g.items.forEach((v) => {
          const o = doc.createElement('option');
          o.value = v;
          og.appendChild(o);
        });
        sel.appendChild(og);
      });
      sel.selectedIndex = 0;
    }
    const ph = sel.options[0];
    if (ph && ph.textContent !== summaries[0]) ph.textContent = summaries[0];
    for (let i = 1; i < sel.options.length; i++) {
      const o = sel.options[i];
      const t = (mergeOn(o.value) ? '✓ ' : '') + mergeBase(o.value);
      if (o.textContent !== t) o.textContent = t;
    }
  }

  function uniq(list) {
    return Array.from(new Set(list.filter(Boolean)));
  }

  // 量一段文字在合并下拉里占多宽：用一个看不见的 span，字体跟下拉一致
  let measureEl = null;
  const MERGE_PAD = 40; // 下拉左右内边距 12 + 26，再留 2px 富余

  function textW(text) {
    if (!measureEl || !measureEl.isConnected) {
      measureEl = doc.createElement('span');
      measureEl.className = 'yts-measure';
      measureEl.setAttribute('aria-hidden', 'true');
      (bar || doc.body).appendChild(measureEl);
    }
    measureEl.textContent = text;
    return measureEl.getBoundingClientRect().width;
  }

  // 下拉被挤窄时，占位文字退到放得下的那一版，别被截成「排序 · …」这种半截话。
  // 下拉开着（拿着焦点）的时候不动它，免得把弹层关掉。
  function fitMergeText() {
    if (!bar || !parts || !parts.mergeSort) return;
    [parts.mergeSort, parts.mergeAll, parts.mergeFilter].forEach((m) => {
      const sel = m.sel;
      const ph = sel.options[0];
      const list = sel.summaries;
      if (!ph || !list || !list.length || !sel.clientWidth) return; // 看不见：先留完整文案，等显示出来再挑
      if (doc.activeElement === sel) return;
      const avail = sel.clientWidth - MERGE_PAD;
      let text = list[list.length - 1];
      for (let i = 0; i < list.length; i++) {
        if (textW(list[i]) <= avail) { text = list[i]; break; }
      }
      if (ph.textContent !== text) ph.textContent = text;
    });
  }

  function renderMerge() {
    if (!bar || !parts || !parts.mergeSort) return;
    const list = courseOptions();
    const courseItems = ['course:'].concat(list.map((n) => 'course:' + n));
    const sortItems = SORTS.map((s) => 'sort:' + s.key);
    const dirItems = ['dir:desc', 'dir:asc'];
    const filterItems = CHIPS.map((c) => 'filter:' + c.key);
    const s = SORTS.find((x) => x.key === state.sort);
    const arrow = state.sort === 'default' ? '' : (state.sortDir === 'asc' ? ' ↑' : ' ↓');
    const sLabel = s ? s.label : '';
    const sShort = s ? s.short : '';
    syncMerge(parts.mergeSort.sel, [
      { label: '排序方式', items: sortItems },
      { label: '方向', items: dirItems },
    ], uniq(['排序 · ' + sLabel + arrow, sLabel + arrow, sShort + arrow]));
    syncMerge(parts.mergeAll.sel, [
      { label: '课程', items: courseItems },
      { label: '排序方式', items: sortItems },
      { label: '方向', items: dirItems },
    ], ['筛选与排序', '筛选排序', '筛选']);
    const f = CHIPS.find((x) => x.key === state.filter);
    const fLabel = f ? f.label : state.filter === 'late' ? '更晚' : state.filter.slice(7).replace(/^0/, '').replace(/-0?/, '月') + '日';
    syncMerge(parts.mergeFilter.sel, [
      { label: '时间', items: filterItems },
      { label: '课程', items: courseItems },
    ], uniq(['筛选 · ' + fLabel, fLabel]));
    fitMergeText();
  }

  /* ---------- 图标按钮的提示 ---------- */
  // 工具条自己会裁掉溢出（横向滚动兜底），所以提示不能放在按钮里用 ::after 画，
  // 统一挂在 body 上，鼠标移上去时按按钮的位置定位。
  let tipEl = null;

  function hideTip() {
    if (tipEl) tipEl.classList.remove('is-in');
  }

  function showTip(target) {
    const btn = target && target.closest ? target.closest('.yts-chip, .yts-seg, .yts-dir') : null;
    if (!btn || !bar || !bar.contains(btn)) return hideTip();
    const txt = btn.querySelector('.yts-txt, .yts-dir-text');
    if (txt && getComputedStyle(txt).display !== 'none') return hideTip(); // 文字还在，不用提示
    const text = btn.dataset.tip || '';
    if (!text) return hideTip();
    if (!tipEl || !tipEl.isConnected) {
      tipEl = doc.createElement('div');
      tipEl.className = 'yts-tip';
      doc.body.appendChild(tipEl);
    }
    if (tipEl.textContent !== text) tipEl.textContent = text;
    const b = btn.getBoundingClientRect();
    tipEl.style.left = Math.round(b.left + b.width / 2) + 'px';
    tipEl.style.top = Math.round(b.bottom + 8) + 'px';
    tipEl.classList.add('is-in');
  }

  /* ---------- 工具条 ---------- */
  function buildBar() {
    bar = doc.createElement('div');
    bar.className = 'yts-bar';

    const left = doc.createElement('div');
    left.className = 'yts-left';

    const chips = doc.createElement('div');
    chips.className = 'yts-chips';
    CHIPS.forEach((c) => {
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'yts-chip';
      b.dataset.key = c.key;
      b.setAttribute('aria-label', c.label);
      b.dataset.tip = c.label;
      const ico = doc.createElement('span');
      ico.className = 'yts-ico';
      ico.innerHTML = iconSvg('filter_' + c.key);
      const t = doc.createElement('span');
      t.className = 'yts-txt';
      t.textContent = c.label;
      const n = doc.createElement('span');
      n.className = 'yts-chip-n';
      b.appendChild(ico);
      b.appendChild(t);
      b.appendChild(n);
      b.addEventListener('click', () => {
        state.filter = c.key;
        applyFilter();
      });
      chips.appendChild(b);
    });
    left.appendChild(chips);

    const sortBox = doc.createElement('div');
    sortBox.className = 'yts-sort';
    const sortLabel = doc.createElement('span');
    sortLabel.className = 'yts-sort-label';
    sortLabel.textContent = '排序';
    sortBox.appendChild(sortLabel);
    SORTS.forEach((s) => {
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'yts-seg';
      b.dataset.key = s.key;
      b.setAttribute('aria-label', s.label);
      b.dataset.tip = s.label;
      const ico = doc.createElement('span');
      ico.className = 'yts-ico';
      ico.innerHTML = iconSvg('sort_' + s.key);
      const t = doc.createElement('span');
      t.className = 'yts-txt';
      t.textContent = s.label;
      b.appendChild(ico);
      b.appendChild(t);
      b.addEventListener('click', () => setSort(s.key));
      sortBox.appendChild(b);
    });
    const dir = doc.createElement('button');
    dir.type = 'button';
    dir.className = 'yts-dir';
    dir.setAttribute('aria-label', '排序方向');
    // 箭头和文字分开：窄窗口下只留箭头（CSS 把文字收起来）。
    // 图标档用跟其它图标同一套的描边箭头（dir_up / dir_down）：字形箭头太细，撑不起一个圆钮
    const dirArrow = doc.createElement('span');
    dirArrow.className = 'yts-dir-arrow';
    const dirSvg = doc.createElement('span');
    dirSvg.className = 'yts-dir-svg';
    const dirText = doc.createElement('span');
    dirText.className = 'yts-dir-text';
    dir.appendChild(dirArrow);
    dir.appendChild(dirSvg);
    dir.appendChild(dirText);
    dir.addEventListener('click', toggleDir);
    sortBox.appendChild(dir);
    left.appendChild(sortBox);

    const right = doc.createElement('div');
    right.className = 'yts-right';
    const sum = doc.createElement('span');
    sum.className = 'yts-bar-label';
    right.appendChild(sum);

    const pager = doc.createElement('div');
    pager.className = 'yts-pager';
    const prev = doc.createElement('button');
    prev.type = 'button';
    prev.className = 'yts-page-btn';
    prev.textContent = '‹';
    prev.setAttribute('aria-label', '上一页');
    const numEl = doc.createElement('span');
    numEl.className = 'yts-page-n';
    const next = doc.createElement('button');
    next.type = 'button';
    next.className = 'yts-page-btn';
    next.textContent = '›';
    next.setAttribute('aria-label', '下一页');
    prev.addEventListener('click', () => gotoPage(state.page - 1));
    next.addEventListener('click', () => gotoPage(state.page + 1));
    pager.appendChild(prev);
    pager.appendChild(numEl);
    pager.appendChild(next);
    right.appendChild(pager);

    // 深色开关已经拿掉：外观统一在扩展弹层 / 设置页里改，页面内不再放开关

    // 课程下拉：平台自带的那个隐藏了，这里补一个（数据来自同一个接口）
    const courseWrap = doc.createElement('div');
    courseWrap.className = 'yts-course-wrap';
    courseWrap.hidden = true;
    const courseSel = doc.createElement('select');
    courseSel.className = 'yts-course';
    courseSel.setAttribute('aria-label', '按课程筛选');
    courseSel.addEventListener('change', () => setCourse(courseSel.value));
    courseWrap.appendChild(courseSel);
    left.appendChild(courseWrap);

    // 窄窗口用的合并下拉：排序 + 方向、课程 + 排序 + 方向、筛选 + 课程（见 fitBar 的档位）
    const mergeSort = buildMerge('sort', '排序方式与方向');
    const mergeAll = buildMerge('all', '筛选与排序');
    const mergeFilter = buildMerge('filter', '筛选与课程');
    left.appendChild(mergeSort.wrap);
    left.appendChild(mergeAll.wrap);
    left.appendChild(mergeFilter.wrap);

    // 视图切换也拿掉了：只保留卡片视图

    bar.appendChild(left);
    bar.appendChild(right);
    // 工具条并进平台的顶栏（页签之后、右侧操作区之前），顶栏整体固定在顶部
    const head = doc.querySelector(HEAD);
    const rightArea = head && head.querySelector('[class*="rightOperarea___"]');
    if (head && rightArea) head.insertBefore(bar, rightArea);
    else if (head) head.appendChild(bar);
    else doc.body.appendChild(bar);
    parts = {
      chips: chips, sortBox: sortBox, dir: dir, dirArrow: dirArrow, dirSvg: dirSvg, dirText: dirText, sum: sum, pager: pager,
      prev: prev, next: next, num: numEl,
      courseWrap: courseWrap, course: courseSel,
      mergeSort: mergeSort, mergeAll: mergeAll, mergeFilter: mergeFilter,
    };
    bar.addEventListener('mouseover', (e) => showTip(e.target));
    bar.addEventListener('mouseout', (e) => {
      // 还在工具条里换子元素（按钮里的图标 ↔ 按钮自己）：交给 mouseover 处理，别让提示闪一下
      const to = e.relatedTarget;
      if (to && bar.contains(to)) return;
      hideTip();
    });
    bar.addEventListener('mousedown', hideTip);
  }

  function setSort(key) {
    // 上次加载失败时，再点一次同一个排序键可以重试
    if (state.sort === key && !sort.error) return;
    state.sort = key;
    state.page = 1;
    writeSettings();
    flipCapture();
    flipPending();
    refreshSort(true);
  }

  function setDir(d) {
    if (state.sortDir === d) return;
    state.sortDir = d;
    state.page = 1;
    writeSettings();
    flipCapture();
    flipPending();
    refreshSort(true);
  }

  function toggleDir() {
    setDir(state.sortDir === 'asc' ? 'desc' : 'asc');
  }

  function gotoPage(n) {
    if (n < 1 || n > sort.pages || n === state.page) return;
    state.page = n;
    flipCapture();
    flipPending();
    refreshSort(true);
  }

  function platformTotal() {
    const st = taskState();
    return (st && Number(st.total)) || 0;
  }

  // 桥没起来（拿不到平台总数）时退回当前页卡片的数量
  function domTotal() {
    return doc.querySelectorAll(CARD).length;
  }

  // 工具条右侧只写总数
  function countLabel(n) {
    return n > 0 ? '共 ' + n + ' 项' : '';
  }

  /* ---------- 课程筛选 ---------- */
  const course = { list: [], sig: '', loading: false };

  // 卡片上课程名前面那个 <i class="iconfont2"> 里装的是图标字体的私用区字符（U+E68C 之类）。
  // 卡片上有图标字体兜着，看起来是个小图标；可下拉选项是原生 <select>，没有那个字体，
  // 会显示成一个没人认识的方块。选项文本和筛选比对都用去掉这些字符之后的名字。
  function cleanCourse(name) {
    return String(name || '').replace(/[\uE000-\uF8FF\u200B-\u200D\uFEFF]/g, '').trim();
  }

  function cardCourse(box) {
    const el = box.querySelector('[class*="courseName___"]');
    return el ? cleanCourse(el.textContent) : '';
  }

  function domCourses() {
    const set = new Set();
    doc.querySelectorAll(CARD).forEach((box) => {
      const name = cardCourse(box);
      if (name) set.add(name);
    });
    return Array.from(set).sort();
  }

  // 待完成页签的接口不返回数据（total 有值、data 为空），所以那里只能用当前页的卡片；
  // 已交 / 已归档走整表接管，课程列表从整表里取。
  function ensureCourses() {
    const st = taskState();
    if (!st) {
      // 桥还没把平台状态送过来（刚进页面，或者桥被禁用）：先用当前页卡片上的课程名，
      // 待完成页签本来也只能这么筛，不必等桥
      const list = domCourses();
      if (course.sig !== 'dom' || course.list.join('|') !== list.join('|')) {
        course.list = list;
        course.sig = 'dom';
        renderCourse();
      }
      return;
    }
    const p = paramsOf(st);
    const sig = sigOf(p);
    if (!isSortableTab()) {
      // 卡片是陆续画出来的，刚切页签时 DOM 里还是上一个页签的卡片：每次都对一遍，不能只取一次
      const list = domCourses();
      if (course.sig !== sig || course.list.join('|') !== list.join('|')) {
        course.list = list;
        course.sig = sig;
        renderCourse();
      }
      return;
    }
    if (course.sig === sig && course.list.length) return;
    if (course.loading) return;
    course.loading = true;
    const done = (list) => {
      course.list = list;
      course.sig = sig;
      course.loading = false;
      renderCourse();
    };
    try {
      const cached = sort.all && sort.sig === sig ? sort.all : null;
      (cached ? Promise.resolve(cached) : loadAll(p))
        .then((all) => done(Array.from(new Set(all.map((t) => cleanCourse(t.courseName)).filter(Boolean))).sort()))
        .catch(() => done(domCourses()));
    } catch (e) {
      done(domCourses());
    }
  }

  // 下拉里的课程：当前选中的那门即使不在这个页签里也要列出来，否则下拉会显示成空白
  function courseOptions() {
    const list = course.list || [];
    return state.course && list.indexOf(state.course) < 0 ? list.concat(state.course) : list;
  }

  function setCourse(name) {
    const v = cleanCourse(name);
    if (state.course === v) return;
    state.course = v;
    state.page = 1;
    if (isTodoTab()) applyFilter();
    else { flipCapture(); flipPending(); }
    refreshSort(true);
    renderBar();
  }

  function renderCourse() {
    if (!parts || !parts.course) return;
    const list = courseOptions();
    if (parts.courseWrap.hidden !== !list.length) parts.courseWrap.hidden = !list.length;
    const sig = list.join('|');
    if (parts.course.dataset.sig !== sig) {
      parts.course.dataset.sig = sig;
      parts.course.textContent = '';
      const all = doc.createElement('option');
      all.value = '';
      all.textContent = '全部课程';
      parts.course.appendChild(all);
      list.forEach((name) => {
        const o = doc.createElement('option');
        o.value = name;
        o.textContent = name;
        parts.course.appendChild(o);
      });
    }
    if (parts.course.value !== state.course) parts.course.value = state.course;
  }

  /* ---------- 视图：只保留卡片视图 ---------- */
  // 界面上已经没有切换按钮；旧设置里存着「行视图」的也一律回到卡片
  function renderView() {
    if (state.view !== 'card') state.view = 'card';
    if (root.dataset.ytsView !== 'card') root.dataset.ytsView = 'card';
  }

  /* ---------- 页签下那条会滑动的选中底 ---------- */
  let tabInd = null;

  function syncTabInd() {
    const tb = doc.querySelector(TABBAR);
    if (!tb) {
      if (tabInd) { tabInd.remove(); tabInd = null; }
      return;
    }
    if (!tabInd || !tabInd.isConnected) {
      tabInd = doc.createElement('div');
      tabInd.className = 'yts-tab-ind';
      tb.appendChild(tabInd);
    }
    const act = tb.querySelector('li[class*="active___"]');
    if (!act) return;
    const a = act.getBoundingClientRect();
    const b = tb.getBoundingClientRect();
    tabInd.style.width = Math.round(a.width) + 'px';
    tabInd.style.transform = 'translateX(' + Math.round(a.left - b.left) + 'px)';
  }

  /* ---------- 顶栏投影：列表滚起来之后加一层 ---------- */
  function bindScroll() {
    const sc = doc.querySelector(CONTENT);
    if (!sc || sc.dataset.ytsScroll) return;
    sc.dataset.ytsScroll = '1';
    sc.addEventListener('scroll', () => {
      root.classList.toggle('yts-scrolled', sc.scrollTop > 4);
    }, { passive: true });
  }

  function renderBar() {
    if (!bar || !parts) return;
    renderView();
    renderCourse();
    const todo = isTodoTab();
    const sortableTab = isSortableTab();
    bar.classList.toggle('yts-bar-todo', todo);
    if (parts.chips.hidden !== !todo) parts.chips.hidden = !todo;
    if (parts.sortBox.hidden !== !sortableTab) parts.sortBox.hidden = !sortableTab;

    parts.sortBox.querySelectorAll('.yts-seg').forEach((b) => {
      const on = b.dataset.key === state.sort;
      if (b.getAttribute('aria-pressed') !== String(on)) b.setAttribute('aria-pressed', String(on));
    });
    const showDir = state.sort !== 'default';
    if (parts.dir.hidden !== !showDir) parts.dir.hidden = !showDir;
    const dirAsc = state.sortDir === 'asc';
    if (parts.dirArrow.textContent !== (dirAsc ? '↑' : '↓')) parts.dirArrow.textContent = dirAsc ? '↑' : '↓';
    const dirIco = dirAsc ? 'dir_up' : 'dir_down';
    if (parts.dirSvg.dataset.ico !== dirIco) {
      parts.dirSvg.dataset.ico = dirIco;
      parts.dirSvg.innerHTML = iconSvg(dirIco);
    }
    setText(parts.dirText, dirAsc ? '最早在前' : '最新在前');
    parts.dir.dataset.tip = dirAsc ? '最早在前' : '最新在前';

    let label = '';
    let showPager = false;
    if (!todo && sortableTab) {
      if (!bridge.snap && state.sort !== 'default') {
        // 桥没起来（浏览器太旧不支持 world: "MAIN"，或页面数据还没到）
        label = Date.now() - bootAt < 8000 ? '正在读取页面数据…' : '排序不可用：读不到页面数据';
      } else if (sort.loading) {
        label = '正在加载全部任务…';
      } else if (sort.error) {
        label = '排序失败：' + sort.error;
      } else if (state.sort === 'default' && !state.course) {
        label = countLabel(platformTotal() || domTotal());
      } else {
        // 这里只写总数：课程名和排序方式都不写，排序状态看左边的排序按钮
        label = countLabel(sort.total || domTotal());
        showPager = sort.pages > 1;
      }
      tickText(parts.sum, label);
    }
    if (parts.pager.hidden !== !showPager) parts.pager.hidden = !showPager;
    if (showPager) {
      tickText(parts.num, state.page + ' / ' + sort.pages);
      const prevOff = state.page <= 1;
      const nextOff = state.page >= sort.pages;
      if (parts.prev.disabled !== prevOff) parts.prev.disabled = prevOff;
      if (parts.next.disabled !== nextOff) parts.next.disabled = nextOff;
    }
    renderMerge();
    fitBar();
  }

  function ensureBar() {
    const head = doc.querySelector(HEAD);
    if (!head) {
      if (bar) { bar.remove(); bar = null; parts = null; }
      if (emptyEl) { emptyEl.remove(); emptyEl = null; }
      if (strip) { strip.remove(); strip = null; }
      root.classList.remove('yts-has-bar');
      root.style.setProperty('--yts-bar-h', '0px');
      return;
    }
    if (!bar || !bar.isConnected) buildBar();
    if (!emptyEl || !emptyEl.isConnected) {
      emptyEl = doc.createElement('div');
      emptyEl.className = 'yts-empty';
      const text = doc.createElement('span');
      text.textContent = '这个筛选下没有任务';
      const back = doc.createElement('button');
      back.type = 'button';
      back.textContent = '看全部任务';
      back.addEventListener('click', () => {
        state.filter = 'all';
        if (state.course) setCourse('');
        else applyFilter();
      });
      emptyEl.appendChild(text);
      emptyEl.appendChild(back);
      emptyEl.hidden = true;
      doc.body.appendChild(emptyEl);
    }
    root.classList.add('yts-has-bar');
    ensureStrip();
    layoutBar();
    fitBar();
    if (!isTodoTab()) {
      // 筛选只对「待完成」有意义
      state.filter = 'all';
      if (root.dataset.ytsFilter && root.dataset.ytsFilter !== 'all') root.dataset.ytsFilter = 'all';
      // 已交 / 已归档：按课程筛完一项都没有时，提示要留着
      if (emptyEl) emptyEl.hidden = !(sort.owning && state.course && sort.total === 0);
    }
  }

  function layoutBar() {
    const head = doc.querySelector(HEAD);
    if (!head) return;
    // 顶栏是固定定位的：把它（加上两周条）的高度写回变量，列表容器据此把内容顶下去
    const h = head.offsetHeight + (strip && !strip.hidden ? strip.offsetHeight : 0);
    root.style.setProperty('--yts-head-h', h + 'px');
  }

  /* ---------- 窄窗口：工具条逐级折叠（不让位、不折行） ---------- */
  // 0 全宽 → 1 方向按钮收成图标 → 2 胶囊全部收成图标圆钮 → 3 两个控件合成一个下拉
  // → 4 三个控件合成一个总下拉（待完成页签没有排序，最多到 3）。
  // 每一档都实际量一遍「左边这组放不放得下」，放不下就降一档；折到最窄还放不下，
  // 才把平台自己的搜索框藏掉腾地方（窗口放宽后自动还回去）。
  // 数量文字和翻页全程保留；工具条始终一行。
  let fitSig = '';
  let searchW = 0;

  function applyStage(s) {
    if (bar.dataset.ytsStage === String(s)) return;
    bar.dataset.ytsStage = String(s);
    bar.classList.toggle('yts-dir-ico', s >= 1);
    bar.classList.toggle('yts-ico-mode', s >= 2);
    bar.classList.toggle('yts-merged', s >= 3);
    bar.classList.toggle('yts-merged-all', s >= 4);
  }

  function pickStage(left, max) {
    for (let s = 0; s < max; s++) {
      applyStage(s);
      if (left.scrollWidth <= left.clientWidth + 1) return s;
    }
    applyStage(max);
    return max;
  }

  function contentWidth(left) {
    let w = 0;
    let n = 0;
    for (const c of left.children) {
      if (c.hidden || getComputedStyle(c).display === 'none') continue;
      w += c.getBoundingClientRect().width;
      n++;
    }
    return w + Math.max(0, n - 1) * 4; // .yts-left 的 gap 是 4px
  }

  function fitBar() {
    if (!bar || !bar.isConnected || !parts) {
      root.classList.remove('yts-need-room');
      fitSig = '';
      return;
    }
    const left = bar.querySelector('.yts-left');
    const right = bar.querySelector('.yts-right');
    if (!left || !right) return;
    const max = isTodoTab() ? 3 : 4;
    const hidden = root.classList.contains('yts-need-room');
    // 宽度、页签、显隐和数量都没变就不重算：renderBar 每次都会调 fitBar
    const sig = [bar.clientWidth, max, hidden, parts.chips.hidden, parts.sortBox.hidden, parts.dir.hidden,
      parts.pager.hidden, parts.courseWrap.hidden, parts.sum.textContent, (course.list || []).length].join('|');
    if (sig === fitSig) return;
    fitSig = sig;

    const search = doc.querySelector('[class*="searchMain___"]');
    if (search && search.offsetWidth) searchW = search.offsetWidth + 14;
    // 先按当前宽度选一档
    let s = pickStage(left, max);
    // 再量「最窄一档」需要多宽：放不下才藏平台搜索框腾地方，而且档位不回头
    // （否则窗口更窄反而会多出控件来）；窗口放宽到还回去也放得下时，再按新宽度重选。
    applyStage(max);
    const needMax = contentWidth(left) + 10 + right.offsetWidth;
    const avail = bar.clientWidth;
    if (avail < needMax - 1) {
      if (!hidden && searchW) {
        root.classList.add('yts-need-room');
        fitSig = '';
      }
      s = max;
    } else if (hidden && avail - searchW >= needMax + 40) {
      root.classList.remove('yts-need-room');
      fitSig = '';
      s = pickStage(left, max);
    }
    applyStage(s);
    fitMergeText();
    hideTip();
    syncChipInd();
  }

  function applyFilter() {
    const key = state.filter;
    const sig = key + '|' + state.course;
    const changed = root.dataset.ytsFilterSig !== undefined && root.dataset.ytsFilterSig !== sig;
    if (changed) flipCapture();
    if (root.dataset.ytsFilter !== key) root.dataset.ytsFilter = key;
    const counts = { all: 0, week: 0, overdue: 0 };
    const days = [];
    const lastDay = dayKey(dayStart(Date.now(), STRIP_DAYS - 1) + DAY / 2);
    let shown = 0;
    const groups = doc.querySelectorAll(GROUP);

    if (!groups.length) {
      doc.querySelectorAll(CARD).forEach((box) => box.classList.remove('yts-hidden'));
    }

    groups.forEach((group) => {
      let n = 0;
      let leaving = 0;
      group.querySelectorAll(CARD).forEach((box) => {
        const b = box.dataset.ytsBucket || 'none';
        const day = box.dataset.ytsDay || '';
        const courseOk = !state.course || cardCourse(box) === state.course;
        if (courseOk) {
          counts.all += 1;
          if (b !== 'none') counts[b] = (counts[b] || 0) + 1;
          if (b === 'week' || b === 'later') days.push({ day: day, level: box.dataset.ytsLevel });
        }
        const byTime = key === 'all'
          ? true
          : key === 'late'
            ? b === 'later' && day > lastDay
            : /^d:/.test(key)
              ? (b === 'week' || b === 'later') && day === key.slice(2)
              : b === key;
        const show = courseOk && byTime;
        const out = box.classList.contains('yts-flip-out');
        if (show) {
          if (out) flipCancel(box, changed);
          box.classList.remove('yts-hidden');
          n += 1;
        } else if (out) {
          leaving += 1; // 正在淡出：算作已经筛掉
        } else if (!box.classList.contains('yts-hidden')) {
          exitCard(box);
          leaving += 1;
        }
      });
      if (n === 0 && leaving) {
        // 组里只剩正在淡出的卡片：等它们淡完再把整组收掉
        if (!group._ytsOut) {
          group._ytsOut = setTimeout(() => {
            group._ytsOut = 0;
            if (!group.querySelector(CARD + ':not(.yts-hidden):not(.yts-flip-out)')) group.classList.add('yts-hidden');
          }, 210);
        }
      } else {
        if (group._ytsOut) { clearTimeout(group._ytsOut); group._ytsOut = 0; }
        group.classList.toggle('yts-hidden', n === 0);
      }
      const span = group.querySelector(':scope > [class*="title___"] > span');
      if (span) {
        if (span.dataset.ytsRaw === undefined) span.dataset.ytsRaw = span.textContent;
        const m = /\d+/.exec(span.dataset.ytsRaw);
        rollAttr(span, 'ytsCount', key === 'all' ? (m ? m[0] : '') : String(n));
      }
      shown += n;
    });

    if (bar) {
      bar.querySelectorAll('.yts-chip').forEach((b) => {
        const k = b.dataset.key;
        b.setAttribute('aria-pressed', String(k === key));
        const n = b.querySelector('.yts-chip-n');
        setData(b, 'n', String(counts[k] || 0));
        rollText(n, String(counts[k] || 0));
      });
      const sum = bar.querySelector('.yts-bar-label');
      // 平台一页只给 10 项，筛选和日期条都只看得到这一页：多于一页时说清楚
      const more = platformTotal() > domTotal();
      tickText(sum, key === 'all' && !state.course
        ? '共 ' + (more ? platformTotal() + ' 项 · 日期条只算本页' : counts.all + ' 项')
        : '显示 ' + shown + ' / ' + domTotal() + ' 项');
      // 数量文字变了、筛选变了，合并下拉的文案和档位都要跟着刷新
      renderMerge();
      fitBar();
    }
    renderStrip(days);
    markSameDay();
    if (emptyEl) emptyEl.hidden = !((key !== 'all' || state.course) && shown === 0);
    if (root.dataset.ytsFilterSig !== sig) root.dataset.ytsFilterSig = sig;
    if (changed) flipPlay();
  }

  /* ---------- 关闭 / 离开列表时清理追加的节点 ---------- */
  function teardown(keepFab) {
    if (sort.owning) {
      if (onTaskRoute()) restorePlatform();
      else {
        sort.owning = false;
        sort.ours = null;
      }
    }
    sort.all = null;
    sort.sig = '';
    sort.submitMap = null;
    sort.submitAt = 0;
    sort.loading = false;
    sort.error = '';
    sort.total = 0;
    sort.pages = 1;
    sort.missing = 0;
    if (!keepFab) removeFab();
    // 电脑时区模式下改写过的截止时间要还原：关掉插件后云谷课堂得完全恢复原样
    doc.querySelectorAll('[class*="deadTime___"][data-yts-orig]').forEach((el) => {
      setDeadlineText(el, el.dataset.ytsOrig);
      delete el.dataset.ytsOrig;
      delete el.dataset.ytsShown;
    });

    const dirty = bar || tabInd || doc.querySelector('.yts-date, .yts-due, .yts-bar, .yts-strip, .yts-empty, .yts-submit, .yts-hidden, [data-yts-level], [data-yts-count]');
    if (!dirty) return;
    if (bar) { bar.remove(); bar = null; parts = null; }
    if (emptyEl) { emptyEl.remove(); emptyEl = null; }
    if (strip) { strip.remove(); strip = null; }
    if (tabInd) { tabInd.remove(); tabInd = null; }
    flipReset();
    root.classList.remove('yts-has-bar', 'yts-own', 'yts-scrolled', 'yts-flip-pending', 'yts-need-room');
    if (tipEl) { tipEl.remove(); tipEl = null; }
    if (measureEl) { measureEl.remove(); measureEl = null; }
    fitSig = '';
    root.style.removeProperty('--yts-head-h');
    doc.querySelectorAll('[data-yts-scroll]').forEach((n) => { delete n.dataset.ytsScroll; });
    doc.querySelectorAll('[data-yts-has]').forEach((n) => n.removeAttribute('data-yts-has'));
    state.course = '';
    doc.querySelectorAll('.yts-date, .yts-due, .yts-submit').forEach((n) => n.remove());
    doc.querySelectorAll('.yts-hidden').forEach((n) => n.classList.remove('yts-hidden'));
    doc.querySelectorAll('[data-yts-plain]').forEach((n) => n.removeAttribute('data-yts-plain'));
    doc.querySelectorAll('[data-yts-level], [data-yts-bucket], [data-yts-day]').forEach((n) => {
      delete n.dataset.ytsDay;
      delete n.dataset.ytsSame;
      delete n.dataset.ytsLevel;
      delete n.dataset.ytsBucket;
    });
    doc.querySelectorAll('[data-yts-count], [data-yts-raw]').forEach((n) => {
      delete n.dataset.ytsCount;
      delete n.dataset.ytsRaw;
    });
    state.filter = 'all';
    state.page = 1;
    if (root.dataset.ytsFilter !== 'all') root.dataset.ytsFilter = 'all';
  }

  /* ---------- 深色模式：把「暗字压暗底」的元素提亮 ---------- */
  // 平台在很多页面把正文颜色写死成深蓝（rgb(1,17,61)），深色模式下整屏看不见。
  // 这里按色相把暗色文字映射到深色模式的对应颜色：灰阶→正文灰，蓝紫→强调色，
  // 红 / 绿 / 橙保留语义。只处理「祖先链上没有浅色底、没有背景图」的元素，
  // 图片、渐变、白卡里的字一律不动；校历那一页走整块反相，也不参与。
  const INK_SKIP = { schoolcal: 1 };
  const INK_TAGS = { SCRIPT: 1, STYLE: 1, SVG: 1, PATH: 1, IMG: 1, CANVAS: 1, IFRAME: 1, NOSCRIPT: 1 };
  let inkTimer = 0;

  // 名字要和后面巡检用的 lumOf(颜色字符串) 错开：同名函数会互相覆盖
  function lumRgb(rgb) {
    return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  }

  function alphaOf(str) {
    const m = /rgba?\(([^)]+)\)/.exec(str || '');
    if (!m) return 1;
    const p = m[1].split(',');
    return p.length > 3 ? parseFloat(p[3]) : 1;
  }

  function hasLightBackdrop(el) {
    let n = el;
    for (let i = 0; i < 20 && n && n.nodeType === 1; i++) {
      const cs = getComputedStyle(n);
      const rgb = parseRgb(cs.backgroundColor);
      if (rgb && alphaOf(cs.backgroundColor) > 0.4 && lumRgb(rgb) > 0.6) return true;
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return true;
      n = n.parentElement;
    }
    return false;
  }

  function inkTokenFor(rgb) {
    const r = rgb[0] / 255;
    const g = rgb[1] / 255;
    const b = rgb[2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    const l = (max + min) / 2;
    const s = d / (1 - Math.abs(2 * l - 1) || 1);
    const L = lumRgb(rgb);
    if (s < 0.18) return L < 0.18 ? 'text' : 'text2';
    let h;
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
    // 平台默认正文色是很暗的深蓝（rgb(1,17,61)），按正文处理；
    // 中等亮度的蓝紫才是链接 / 强调色
    if (h >= 200 && h <= 290) return L < 0.15 ? 'text' : 'accent';
    if (h > 90 && h < 175) return 'green';
    if (h <= 45 || h >= 330) return 'red';
    if (h <= 90) return 'amber';
    return 'text';
  }

  function fixInk() {
    inkTimer = 0;
    if (!root || !state.enabled || !state.dark || !doc.body) return;
    const route = routeOf();
    if (!route || BESPOKE[route] || INK_SKIP[route]) return;
    const els = doc.body.querySelectorAll('*');
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      if (el.dataset.ytsInk || INK_TAGS[el.tagName]) continue;
      // 输入框的字是 value，不是文本节点，也要看
      let hasText = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
      if (!hasText) {
        for (let k = 0; k < el.childNodes.length; k++) {
          const n = el.childNodes[k];
          if (n.nodeType === 3 && n.nodeValue && n.nodeValue.trim()) { hasText = true; break; }
        }
      }
      if (!hasText) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) continue;
      const rgb = parseRgb(cs.color);
      if (!rgb || lumRgb(rgb) > 0.34) continue;
      if (hasLightBackdrop(el)) continue;
      el.dataset.ytsInk = inkTokenFor(rgb);
    }
  }

  function scheduleInk() {
    if (inkTimer) return;
    inkTimer = setTimeout(fixInk, 400);
  }

  function clearInk() {
    if (inkTimer) { clearTimeout(inkTimer); inkTimer = 0; }
    doc.querySelectorAll('[data-yts-ink]').forEach((el) => { delete el.dataset.ytsInk; });
  }

  /* ---------- 页面内的深色开关 ---------- */
  // 点一下就是显式选择：离开「跟随系统」，固定成当前相反的那一档
  function toggleDark() {
    state.theme = state.dark ? 'light' : 'dark';
    state.dark = !state.dark;
    applySettings();
    writeSettings();
  }

  /* ---------- 用户弹层里的「插件设置」入口 ---------- */
  const ICON_GEAR = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>';

  function openOptions() {
    if (hasExt && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ type: 'yts-open-options' });
    }
  }

  function popoverParts() {
    const pop = doc.querySelector('[class*="PcParentStudentLayout_userPopoverMenu-"]');
    if (!pop) return null;
    return {
      pop: pop,
      row: pop.querySelector('.yts-pop-row'),
      title: pop.querySelector('.yts-pop-title'),
      divider: pop.querySelector('.yts-pop-divider'),
    };
  }

  function removePopoverRow() {
    const p = popoverParts();
    if (!p) return;
    [p.row, p.title, p.divider].forEach((el) => { if (el) el.remove(); });
  }

  // 平台弹层是 React 渲染的，每次开关都可能重建，所以每次调度都补一次
  function ensurePopoverRow() {
    if (!isTop || !doc.body) return;
    const p = popoverParts();
    if (!p) return;
    if (p.row) {
      const v = p.row.querySelector('[class*="PcParentStudentLayout_userPopoverActionValue-"]');
      if (v && v.textContent !== themeLabel()) v.textContent = themeLabel();
      return;
    }
    const rows = p.pop.querySelectorAll('[class*="PcParentStudentLayout_userPopoverAction-"]');
    if (rows.length < 2) return;

    // 借「语言」那一行的结构（左边图标 + 标签，右边一个值），样式和平台完全一致
    const src = p.pop.querySelector('[class*="PcParentStudentLayout_userPopoverActionWithValue-"]') || rows[0];
    const row = src.cloneNode(true);
    row.classList.add('yts-pop-row');
    row.removeAttribute('id');
    const icon = row.querySelector('i');
    if (icon) {
      icon.setAttribute('aria-label', 'icon: setting');
      icon.innerHTML = ICON_GEAR;
    }
    const label = row.querySelector('[class*="PcParentStudentLayout_userPopoverActionLabel-"]');
    if (label) label.textContent = '插件设置';
    const value = row.querySelector('[class*="PcParentStudentLayout_userPopoverActionValue-"]');
    if (value) value.textContent = themeLabel();
    row.addEventListener('click', openOptions);

    const anchor = p.pop.querySelector('[class*="PcParentStudentLayout_userPopoverLogoutAction-"]');
    const dividerSrc = p.pop.querySelector('[class*="PcParentStudentLayout_userPopoverDivider-"]');
    const titleSrc = p.pop.querySelector('[class*="PcParentStudentLayout_userPopoverSectionTitle-"]');
    if (dividerSrc) {
      const d = dividerSrc.cloneNode(true);
      d.classList.add('yts-pop-divider');
      p.pop.insertBefore(d, anchor);
    }
    if (titleSrc) {
      const t = titleSrc.cloneNode(true);
      t.classList.add('yts-pop-title');
      t.textContent = '云谷任务 · 换肤';
      p.pop.insertBefore(t, anchor);
    }
    p.pop.insertBefore(row, anchor);
  }

  /* ---------- 学情总览（#/studentCourse）：把课程成绩明细列出来 ---------- */
  // 平台把「我的成绩 / 最高分 / 平均分 / 最低分 / 中位数」用 RSA 密文下发（服务端私钥加密，
  // 响应里每门课带一个公钥），页面自己解密后画成 canvas 雷达图，而且那个图没配 tooltip，
  // 所以界面上读不到数值。这里把页面自己那次 /api/listLearningOverview 的响应接过来
  // （bridge.js 转发，不额外发请求），用同一个算法解密，再在内容区最前面追加一张表。
  // 只解密要显示的几列：最高分 / 最低分不显示，也就不解密（每门课省两次大数模幂）。
  const XQ_FIELDS = ['radarMapScore', 'totalScore', 'courseAverage', 'medianScore'];
  const xq = {
    rows: null, // 解密后的课程数组
    sig: '', // 已经画到面板上的那份数据的签名
    panel: null,
    asked: false,
    collapsed: false,
    note: '',
    uid: '', // 面板这份数据对应的 studentUserId（成绩组成要用同一个）
    semId: '', // 同上，semesterId
    courseKey: '', // 课程集合的签名：换了学期就把展开状态和缓存清掉
    open: {}, // 展开了成绩组成的 courseId
    comp: {}, // courseId → { state, cats, level, levelColor }
    compVer: 0, // 任何一门课的成绩组成变了就 +1，用来触发重画
  };

  function xqEl(tag, cls, text) {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }

  function xqNum(v) {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
  }

  // 成绩等第（5 / 4 / 3 / 2 / 1 / F）：平台在 listLearningOverview 里直接给了官方的
  // courseScoreLevel（"Advanced [4]" / "超越 [5]" / "F"）和等级颜色 color，不用另发请求。
  // 也别自己按分数套阶梯：官方等第和「我的成绩」那个数不保证落在同一档（94.55 官方就是 5）。
  function xqGrade(level) {
    const s = String(level || '').trim();
    if (!s) return '';
    const m = /\[(\d+)\]/.exec(s);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 5) return String(n);
      return n === 0 ? 'F' : '';
    }
    return /^F$/i.test(s) ? 'F' : '';
  }

  // 分数左边的小标签：等第文字 + 平台自己的等级色；hover 看完整的等级名
  function xqGradeEl(row) {
    const g = xqGrade(row && row.courseScoreLevel);
    if (!g) return null;
    const el = xqEl('span', 'yts-xq-grade', g);
    el.dataset.lv = g;
    if (row.color) el.style.setProperty('--yts-lv', String(row.color));
    el.title = String(row.courseScoreLevel).trim();
    return el;
  }

  // 读一个 DER TLV，返回 [内容起点, 内容终点]
  function xqDer(b, i) {
    let n = b[i + 1];
    let c = i + 2;
    if (n & 128) {
      const k = n & 127;
      n = 0;
      for (let x = 0; x < k; x++) n = n * 256 + b[c + x];
      c += k;
    }
    return [c, c + n];
  }

  function xqB64(s) {
    const bin = atob(String(s).replace(/-----[^-]+-----/g, '').replace(/\s/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function xqHex(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i++) s += u8[i].toString(16).padStart(2, '0');
    return s;
  }

  function xqModPow(base, exp, mod) {
    let r = 1n;
    let b = base % mod;
    let e = exp;
    while (e > 0n) {
      if (e & 1n) r = (r * b) % mod;
      b = (b * b) % mod;
      e >>= 1n;
    }
    return r;
  }

  // m = c^e mod n，再去掉 PKCS#1 padding —— 和页面 bundle 里的 rsaPublicDecrypt 同一套
  function xqDecrypt(cipher, key) {
    try {
      const b = xqB64(key);
      const s1 = xqDer(b, 0)[0];
      const e2 = xqDer(b, s1)[1];
      const bit = xqDer(b, e2);
      const inner = b.slice(bit[0] + 1, bit[1]);
      const i1 = xqDer(inner, 0)[0];
      const nT = xqDer(inner, i1);
      const eT = xqDer(inner, nT[1]);
      const n = BigInt('0x' + xqHex(inner.slice(nT[0], nT[1])));
      const e = BigInt('0x' + xqHex(inner.slice(eT[0], eT[1])));
      const m = xqModPow(BigInt('0x' + xqHex(xqB64(cipher))), e, n);
      let h = m.toString(16);
      if (h.length % 2) h = '0' + h;
      h = h.padStart(Math.ceil(n.toString(2).length / 8) * 2, '0');
      let d = new Uint8Array(h.length / 2);
      for (let i = 0; i < d.length; i++) d[i] = parseInt(h.substr(i * 2, 2), 16);
      if (d.length > 2 && d[0] === 0 && (d[1] === 1 || d[1] === 2)) {
        const z = d.indexOf(0, 2);
        if (z > -1) d = d.slice(z + 1);
      }
      return new TextDecoder('utf-8').decode(d);
    } catch (err) {
      return '';
    }
  }

  function xqDecryptAll(list) {
    const out = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const row = Object.assign({}, item);
      if (item.key) {
        for (const f of XQ_FIELDS) {
          if (item[f]) row[f] = xqDecrypt(item[f], item.key);
        }
      }
      out.push(row);
    }
    return out;
  }

  function xqOnData(payload) {
    let list = null;
    try {
      const j = JSON.parse(payload && payload.body ? payload.body : '');
      list = j && j.content;
    } catch (e) {
      list = null;
    }
    if (!Array.isArray(list)) return;
    // 成绩组成必须跟面板这份数据走同一个学期、同一个学生
    const url = payload && payload.url ? String(payload.url) : '';
    const mS = /[?&]semesterId=([^&]+)/.exec(url);
    const mU = /[?&]studentUserId=([^&]+)/.exec(url);
    if (mS) xq.semId = mS[1];
    if (mU) xq.uid = mU[1];
    // 学期也算进签名：两个学期的课程可能完全一样，成绩组成不能沿用上学期的
    const key = xq.uid + '|' + xq.semId + '|' + list.map((r) => r.courseId).join(',');
    if (key !== xq.courseKey) {
      xq.courseKey = key;
      xq.open = {};
      xq.comp = {};
    }
    xq.rows = xqDecryptAll(list);
    xq.sig = ''; // 让下一次调度重画
    schedule();
  }

  // 正常情况下 bridge.js 会把页面自己的那次请求转过来；万一没收到（平台换了请求层、
  // 或者这个 frame 里没有桥），4 秒后按同样的参数自己取一次。
  function xqAsk() {
    setTimeout(() => {
      if (xq.rows) return;
      if (!state.enabled || routeOf() !== 'academic') {
        xq.asked = false; // 中途离开了：下次再进来要重新等
        return;
      }
      xqFetchSelf();
    }, 4000);
  }

  function xqFetchSelf() {
    if (!isTop) return;
    const j = (u) => fetch(u, { credentials: 'include' }).then((r) => r.json());
    Promise.resolve()
      .then(() => j('/api/currentUser'))
      .then((me) => {
        const uid = me && me.content && me.content.userId;
        if (!uid) throw new Error('no user');
        return j('/api/listYearAndSemester').then((sem) => {
          const all = (sem && sem.content) || [];
          const cur = all.find((s) => s.ifCurrentSemester) || all[0];
          if (!cur) throw new Error('no semester');
          const url = '/api/listLearningOverview?semesterId=' + cur.id + '&identityType=2&studentUserId=' + uid;
          return j(url).then((res) => ({ url: url, body: JSON.stringify(res) }));
        });
      })
      .then((p) => {
        xq.note = '（本次数据由插件自己请求了一次接口）';
        xqOnData(p);
      })
      .catch(() => {
        xq.note = '读取失败：既没接到页面自己的请求，自己请求也没成功。';
        xq.sig = '';
        schedule();
      });
  }

  function xqSemLabel() {
    // 优先用页面上那个学期下拉显示的文字（跟着界面语言走）
    try {
      const area = doc.querySelector('[class*="index_leftArea"]');
      if (area) {
        const els = area.querySelectorAll('*');
        for (let i = 0; i < els.length; i++) {
          const el = els[i];
          if (el.children.length) continue;
          const t = (el.innerText || '').trim().replace(/\s+/g, ' ');
          if (t && t.length <= 30 && /学期|Semester/.test(t)) return t;
        }
      }
    } catch (e) { /* 忽略 */ }
    const first = xq.rows && xq.rows[0];
    return first && first.semesterName ? first.semesterName : '';
  }

  function xqCsv() {
    const head = ['课程', '我的成绩', '满分', '课程平均分', '中位数', '难度系数', '出勤率', '任务提交率', '任务准时提交率', '高光时刻'];
    const esc = (v) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [head.join(',')];
    for (const r of xq.rows || []) {
      lines.push([
        r.courseName, r.radarMapScore, r.totalScore, r.courseAverage, r.medianScore,
        r.difficultyFactor, r.attendanceRate, r.taskSubmissionRate, r.punctualitySubmissionRate,
        r.highlightNum === null || r.highlightNum === undefined ? '' : r.highlightNum,
      ].map(esc).join(','));
    }
    return '\ufeff' + lines.join('\r\n');
  }

  function xqCopyFallback(text, done) {
    try {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      doc.body.appendChild(ta);
      ta.select();
      const ok = doc.execCommand('copy');
      ta.remove();
      done(!!ok);
    } catch (e) {
      done(false);
    }
  }

  function xqCopy(btn) {
    const text = xqCsv();
    const done = (ok) => {
      if (!btn) return;
      const old = btn.textContent;
      btn.textContent = ok ? '已复制' : '复制失败';
      setTimeout(() => { btn.textContent = old; }, 1600);
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => done(true), () => xqCopyFallback(text, done));
        return;
      }
    } catch (e) { /* 落到兜底 */ }
    xqCopyFallback(text, done);
  }

  /* ---------- 学情面板：点课程名，就地展开这门课的成绩组成 ---------- */
  // 平台把「总成绩由哪些成绩组成」放在课程成绩页里（类别 → 评价项），学情总览页只有一个
  // 雷达图。这里点课程名就地展开：/api/studentInfoAndCourseScore 给官方总成绩（等级），
  // /api/listEvaluationScoreByStuId 给类别树。两支接口都要同一个 studentUserId /
  // courseId / semesterId；组合不成立时返回 code=1001「用户无权限」，统一当「没有数据」。
  function xqIds() {
    if (xq.uid && xq.semId) return Promise.resolve();
    const j = (u) => fetch(u, { credentials: 'include' }).then((r) => r.json());
    return j('/api/currentUser')
      .then((me) => {
        const uid = me && me.content && me.content.userId;
        if (!uid) throw new Error('no user');
        return j('/api/listYearAndSemester').then((sem) => {
          const all = (sem && sem.content) || [];
          const cur = all.find((s) => s.ifCurrentSemester) || all[0];
          if (!cur) throw new Error('no semester');
          xq.uid = String(uid);
          xq.semId = String(cur.id);
        });
      });
  }

  function xqCompFetch(cid) {
    if (xq.comp[cid] && xq.comp[cid].state !== 'err') return; // 上次读取失败的，再展开时重试
    const slot = { state: 'loading', cats: [] };
    xq.comp[cid] = slot;
    const j = (u) => fetch(u, { credentials: 'include' }).then((r) => r.json());
    xqIds()
      .then(() => {
        const q = 'studentUserId=' + xq.uid + '&courseId=' + cid + '&semesterId=' + xq.semId;
        const tpl = j('/evaluation/api/evaluation/getTemplateByCourseIdAndSemesterId?courseId=' + cid + '&semesterId=' + xq.semId).catch(() => null);
        return Promise.all([
          j('/api/studentInfoAndCourseScore?' + q + '&ifStudentView=true'),
          j('/api/listEvaluationScoreByStuId?' + q + '&status=1&ifStudentView=true'),
          tpl,
        ]);
      })
      .then((res) => {
        if (xq.comp[cid] !== slot) return; // 等的时候换了学期：这份结果作废
        const info = res[0] && res[0].content ? res[0].content : null;
        const comp = res[1] || null;
        const cats = comp && Array.isArray(comp.content) ? comp.content : null;
        xq.comp[cid] = {
          state: cats && cats.length ? 'ok' : cats ? 'empty' : comp && comp.code ? 'empty' : 'err',
          cats: cats || [],
          // 只取总成绩这两项；接口里还带着姓名 / 学号 / 头像，不往外拿
          level: info && info.courseScore ? String(info.courseScore) : '',
          levelColor: info && info.scoreColor ? String(info.scoreColor) : '',
          // 等级阶梯（每档上下限 + 绩点）：提分估算要用
          ladder: xqLadderFrom(res[2] && res[2].content ? res[2].content : null),
        };
      })
      .catch(() => {
        if (xq.comp[cid] === slot) xq.comp[cid] = { state: 'err', cats: [] };
      })
      .then(() => {
        xq.compVer++;
        xq.sig = '';
        schedule();
      });
  }

  // 等级标签：颜色用平台自己给的 scoreColor
  function xqLv(text, color) {
    const el = xqEl('span', 'yts-xq-lv2', text);
    if (color) el.style.setProperty('--yts-lv', color);
    return el;
  }

  // 评价项得分：数值分写成「得分 / 满分」，只有等级的就显示等级
  function xqItemScore(it) {
    const got = xqNum(it.score);
    const full = xqNum(it.totalScore);
    if (got !== null && full !== null && full > 0) return { num: got + ' / ' + full };
    if (got !== null) return { num: String(it.score) };
    if (it.levelName) return { lv: String(it.levelName), color: it.scoreColor };
    return {};
  }

  /* ---------- 提分榜：按等权估算「提升哪一项最能涨分」 ---------- */
  // 学生端拿不到小项权重（listEvaluationScoreByStuId 的 weights 全为 null，模板里的
  // gradeShow.weight 也只是一个显示开关），所以这里按「已评分小项等权」估算：
  // 某个小项升一档的分差 ÷ 小项数 ≈ 这门课总成绩的估计提升。界面上标注「等权估算」。
  // 等级阶梯（每档上下限 + 绩点）来自模板接口的 evaluationCriterionItemResponseModels。

  function xqLadderFrom(tpl) {
    const raw = tpl && tpl.evaluationCriterionItemResponseModels;
    if (!Array.isArray(raw)) return null;
    const out = [];
    const seen = {};
    for (let i = 0; i < raw.length; i++) {
      const it = raw[i];
      if (!it) continue;
      const lo = xqNum(it.lowerLimit);
      const hi = xqNum(it.upperLimit);
      if (lo === null || hi === null || hi <= lo) continue;
      const id = it.id === null || it.id === undefined ? '' : String(it.id);
      const key = id || lo + '|' + hi + '|' + (it.levelName || it.levelEName || '');
      if (seen[key]) continue;
      seen[key] = 1;
      out.push({
        id: id,
        zh: it.levelName ? String(it.levelName) : '',
        en: it.levelEName ? String(it.levelEName) : '',
        lo: lo,
        hi: hi,
        mid: (lo + hi) / 2,
        color: it.color ? String(it.color) : '',
        gp: it.gradePoint === null || it.gradePoint === undefined ? '' : String(it.gradePoint),
      });
    }
    if (out.length < 2) return null;
    out.sort((a, b) => b.lo - a.lo); // 最高档在前
    return out;
  }

  function xqLvNorm(s) {
    return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  // 评价项现在在哪一档（0 = 最高档）；对不上阶梯返回 -1
  function xqLvIdx(it, ladder) {
    const raw = it.evaluationCriteriaItemId;
    if (raw !== null && raw !== undefined && raw !== '') {
      const id = String(raw);
      for (let i = 0; i < ladder.length; i++) {
        if (ladder[i].id === id) return i;
      }
    }
    const names = [it.levelName, it.levelEnName].filter(Boolean).map(xqLvNorm);
    if (names.length) {
      for (let i = 0; i < ladder.length; i++) {
        if (names.indexOf(xqLvNorm(ladder[i].zh)) > -1 || names.indexOf(xqLvNorm(ladder[i].en)) > -1) return i;
      }
    }
    // 名字里的 [n] 一般就是档位序号（超越 [5] ↔ gradePoint 5）
    const m = /\[(\d+)\]/.exec(String(it.levelName || it.levelEnName || ''));
    if (m) {
      for (let i = 0; i < ladder.length; i++) {
        if (ladder[i].gp === m[1]) return i;
      }
    }
    return -1;
  }

  // 百分制得分 pct 落在哪一档（0 = 最高档）
  function xqLvAt(pct, ladder) {
    for (let i = 0; i < ladder.length; i++) {
      if (pct >= ladder[i].lo && pct < ladder[i].hi) return i;
    }
    return pct >= ladder[0].lo ? 0 : ladder.length - 1;
  }

  // 界面语言：平台给的是英文等级名就用英文，中文就用中文
  function xqLadEn(ladder, sample) {
    const s = xqLvNorm(sample);
    if (s) {
      for (let i = 0; i < ladder.length; i++) {
        if (xqLvNorm(ladder[i].en) === s) return true;
        if (xqLvNorm(ladder[i].zh) === s) return false;
      }
      return !/[\u4e00-\u9fff]/.test(sample);
    }
    return false;
  }

  function xqLvName(L, en) {
    return en ? L.en || L.zh : L.zh || L.en;
  }

  function xqFmtNum(v) {
    return String(Math.round(v * 100) / 100);
  }

  function xqFmtPct(v) {
    return String(Math.round(v * 10) / 10);
  }

  function xqFmtGain(v) {
    if (!(v > 0)) return '0';
    if (v < 0.005) return '<0.01';
    return (Math.round(v * 100) / 100).toFixed(2).replace(/\.?0+$/, '');
  }

  function xqBoostRank(cats, ladder, sample) {
    if (!ladder || ladder.length < 2 || !cats || !cats.length) return null;
    const items = [];
    const walk = (list, path) => {
      for (let i = 0; i < (list || []).length; i++) {
        const cat = list[i];
        if (!cat) continue;
        const cname = cat.categoryName ? String(cat.categoryName) : '';
        const p = cname ? (path ? path + ' / ' + cname : cname) : path;
        const its = cat.evaluationItemList || [];
        for (let j = 0; j < its.length; j++) {
          if (its[j]) items.push({ it: its[j], cat: p });
        }
        if (cat.childrenList && cat.childrenList.length) walk(cat.childrenList, p);
      }
    };
    walk(cats, '');

    let n = 0;
    let sampleText = sample || '';
    const rows = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i].it;
      const got = xqNum(it.score);
      const full = xqNum(it.totalScore);
      const hasNum = got !== null && full !== null && full > 0;
      let idx = -1;
      if (!hasNum) {
        const lvName = it.levelName || it.levelEnName || '';
        if (!lvName) continue; // 未评分：不算进等权分母
        idx = xqLvIdx(it, ladder);
        if (idx < 0) continue;
        if (!sampleText) sampleText = String(lvName);
      }
      n++;
      const name = it.evaluationItemName ? String(it.evaluationItemName) : '—';
      if (hasNum) {
        const pct = Math.max(0, Math.min(100, (got / full) * 100));
        const cur = xqLvAt(pct, ladder);
        if (cur < 1) continue; // 已经在最高一档
        const up = ladder[cur - 1];
        const gain = up.mid - pct;
        if (!(gain > 0)) continue;
        rows.push({
          num: true,
          name: name,
          cat: items[i].cat,
          val: xqFmtNum(got) + ' / ' + xqFmtNum(full),
          pct: pct,
          up: up,
          gain: gain,
        });
      } else {
        if (idx < 1) continue; // 已经在最高一档
        const cur = ladder[idx];
        const up = ladder[idx - 1];
        rows.push({
          num: false,
          name: name,
          cat: items[i].cat,
          lvName: String(it.levelName || it.levelEnName || ''),
          lvColor: cur.color,
          lo: cur.lo,
          hi: cur.hi,
          loMid: cur.mid,
          up: up,
          gain: up.mid - cur.mid,
        });
      }
    }
    if (!n) return null;
    for (let i = 0; i < rows.length; i++) rows[i].est = rows[i].gain / n;
    rows.sort((a, b) => b.est - a.est);
    return { n: n, rows: rows, en: xqLadEn(ladder, sampleText) };
  }

  function xqBoostRow(row, i, n, en) {
    const li = xqEl('li', 'yts-xq-boost-row');
    li.appendChild(xqEl('span', 'yts-xq-boost-rank', String(i + 1)));
    const main = xqEl('span', 'yts-xq-boost-main');
    main.appendChild(xqEl('span', 'yts-xq-boost-name', row.name));
    if (row.cat) main.appendChild(xqEl('span', 'yts-xq-boost-cat', row.cat));
    li.appendChild(main);

    const upName = xqLvName(row.up, en);
    const flow = xqEl('span', 'yts-xq-boost-flow');
    if (row.num) {
      flow.appendChild(xqEl('span', 'yts-xq-boost-val', row.val + '（' + xqFmtPct(row.pct) + '%）'));
    } else {
      flow.appendChild(xqLv(row.lvName, row.lvColor));
    }
    flow.appendChild(xqEl('span', 'yts-xq-boost-arrow', '→'));
    flow.appendChild(xqLv(upName, row.up.color));
    li.appendChild(flow);

    const est = xqEl('span', 'yts-xq-boost-est');
    est.appendChild(xqEl('span', 'yts-xq-boost-tilde', '≈'));
    est.appendChild(xqEl('span', 'yts-xq-boost-gain', '+' + xqFmtGain(row.est)));
    li.appendChild(est);

    // 悬停看算法（等权假设下的分差和除数）
    const tail = ' 分差 ' + xqFmtNum(row.gain) + ' ÷ ' + n + ' 个小项 ≈ +' + xqFmtGain(row.est) + ' 分（等权估算）';
    if (row.num) {
      li.title = '当前 ' + row.val + '（' + xqFmtPct(row.pct) + '%）→ 更高一档 ' + upName +
        '（' + xqFmtNum(row.up.lo) + '–' + xqFmtNum(row.up.hi) + '，按中点 ' + xqFmtNum(row.up.mid) + ' 计）' + tail;
    } else {
      li.title = '当前 ' + row.lvName + '（' + xqFmtNum(row.lo) + '–' + xqFmtNum(row.hi) + '，按中点 ' + xqFmtNum(row.loMid) +
        ' 计）→ 更高一档 ' + upName + '（' + xqFmtNum(row.up.lo) + '–' + xqFmtNum(row.up.hi) + '，按中点 ' + xqFmtNum(row.up.mid) + ' 计）' + tail;
    }
    return li;
  }

  function xqBoostEl(c) {
    if (!c || !c.ladder || !c.cats || !c.cats.length) return null;
    const rank = xqBoostRank(c.cats, c.ladder, c.level || '');
    if (!rank) return null;
    const box = xqEl('div', 'yts-xq-boost');
    const head = xqEl('div', 'yts-xq-boost-head');
    head.appendChild(xqEl('span', 'yts-xq-boost-title', '提分榜'));
    head.appendChild(xqEl('span', 'yts-xq-est', '等权估算'));
    head.appendChild(xqEl('span', 'yts-xq-boost-sub',
      rank.n + ' 个已评分小项等权 · ' + (rank.rows.length ? rank.rows.length + ' 项有提升空间' : '都已到最高档')));
    box.appendChild(head);

    if (!rank.rows.length) {
      box.appendChild(xqEl('p', 'yts-xq-boost-empty', '已评分的小项都在最高档，没有可提升的空间。'));
      return box;
    }

    const top = 5;
    const first = Math.min(top, rank.rows.length);
    const list = xqEl('ol', 'yts-xq-boost-list');
    for (let i = 0; i < first; i++) list.appendChild(xqBoostRow(rank.rows[i], i, rank.n, rank.en));
    box.appendChild(list);

    if (rank.rows.length > top) {
      const more = xqEl('details', 'yts-xq-boost-more');
      more.appendChild(xqEl('summary', 'yts-xq-boost-sum', '展开其余 ' + (rank.rows.length - top) + ' 项'));
      const rest = xqEl('ol', 'yts-xq-boost-list');
      for (let i = top; i < rank.rows.length; i++) rest.appendChild(xqBoostRow(rank.rows[i], i, rank.n, rank.en));
      more.appendChild(rest);
      box.appendChild(more);
    }

    box.appendChild(xqEl('p', 'yts-xq-boost-note',
      '平台不下发小项权重，这里按等权假设估算：把某个小项提升一档（到更高一档区间中点），总成绩（百分制）大约涨「分差 ÷ 小项数」。只是参考。'));
    return box;
  }

  function xqCatEl(cat) {
    const box = xqEl('details', 'yts-xq-cat');
    box.open = true;
    const items = cat.evaluationItemList || [];
    const kids = cat.childrenList || [];
    const sum = xqEl('summary', 'yts-xq-cat-head');
    sum.appendChild(xqEl('span', 'yts-xq-cat-name', cat.categoryName || '未命名类别'));
    const lv = cat.levelName || '';
    if (lv) sum.appendChild(xqLv(String(lv), cat.scoreColor));
    sum.appendChild(xqEl('span', 'yts-xq-cat-n', items.length ? items.length + ' 项' : '没有评价项'));
    box.appendChild(sum);
    if (items.length) {
      const ul = xqEl('ul', 'yts-xq-items');
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const li = xqEl('li', 'yts-xq-item');
        li.appendChild(xqEl('span', 'yts-xq-item-name', it.evaluationItemName || '—'));
        const sc = xqItemScore(it);
        if (sc.num) li.appendChild(xqEl('span', 'yts-xq-item-num', sc.num));
        else if (sc.lv) li.appendChild(xqLv(sc.lv, sc.color));
        else li.appendChild(xqEl('span', 'yts-xq-none', '未评分'));
        // 评语按纯文本渲染（保留换行）；evidence 里是学生自己的附件，不往外拿
        const fb = it.content ? String(it.content).trim() : '';
        if (fb) {
          const p = xqEl('p', 'yts-xq-item-fb', fb);
          p.title = fb;
          li.appendChild(p);
        }
        ul.appendChild(li);
      }
      box.appendChild(ul);
    }
    for (let i = 0; i < kids.length; i++) box.appendChild(xqCatEl(kids[i]));
    return box;
  }

  function xqCompRow(cid) {
    const tr = xqEl('tr', 'yts-xq-drow');
    const td = xqEl('td');
    td.colSpan = 4;
    tr.appendChild(td);
    const c = xq.comp[cid];
    const box = xqEl('div', 'yts-xq-comp');
    const head = xqEl('div', 'yts-xq-comp-head');
    head.appendChild(xqEl('span', 'yts-xq-comp-title', '成绩组成'));
    if (c && c.level) head.appendChild(xqLv(c.level, c.levelColor));
    head.appendChild(xqEl('span', 'yts-xq-comp-note', '课程总成绩 · 点类别名可折叠'));
    box.appendChild(head);
    if (!c || c.state === 'loading') {
      box.appendChild(xqEl('p', 'yts-xq-note', '正在读取这门课的成绩组成…'));
    } else if (c.state === 'err') {
      box.appendChild(xqEl('p', 'yts-xq-note', '读取失败：接口没返回数据。收起再点一次试试。'));
    } else if (!c.cats.length) {
      box.appendChild(xqEl('p', 'yts-xq-note', '这门课在成绩册里还没有组成明细。'));
    } else {
      const boost = xqBoostEl(c);
      if (boost) box.appendChild(boost);
      const wrap = xqEl('div', 'yts-xq-cats');
      for (let i = 0; i < c.cats.length; i++) wrap.appendChild(xqCatEl(c.cats[i]));
      box.appendChild(wrap);
    }
    td.appendChild(box);
    return tr;
  }

  function xqPaint() {
    const p = xq.panel;
    if (!p) return;
    p.textContent = '';
    p.classList.toggle('yts-xq-collapsed', !!xq.collapsed);

    const head = xqEl('div', 'yts-xq-head');
    const title = xqEl('div', 'yts-xq-title');
    title.appendChild(xqEl('span', 'yts-xq-h', '学情数据'));
    title.appendChild(xqEl('span', 'yts-xq-sub', xq.rows ? '课程成绩明细 · 满分 100 · 实时' : '正在读取…'));
    head.appendChild(title);

    const acts = xqEl('div', 'yts-xq-actions');
    const sem = xqSemLabel();
    if (sem) acts.appendChild(xqEl('span', 'yts-xq-sem', sem));
    if (xq.rows) {
      const copy = xqEl('button', 'yts-xq-btn', '复制 CSV');
      copy.type = 'button';
      copy.dataset.act = 'copy';
      acts.appendChild(copy);
    }
    const tog = xqEl('button', 'yts-xq-btn', xq.collapsed ? '展开' : '收起');
    tog.type = 'button';
    tog.dataset.act = 'toggle';
    acts.appendChild(tog);
    head.appendChild(acts);
    p.appendChild(head);

    const body = xqEl('div', 'yts-xq-body');
    if (!xq.rows) {
      body.appendChild(xqEl('p', 'yts-xq-note', xq.note || '正在读取页面自己的学情数据…'));
      p.appendChild(body);
      return;
    }

    const table = xqEl('table', 'yts-xq-table');
    const thead = xqEl('thead');
    const hr = xqEl('tr');
    ['课程', '我的成绩', '平均分', '中位数'].forEach((t) => {
      hr.appendChild(xqEl('th', '', t));
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = xqEl('tbody');
    for (const r of xq.rows) {
      const tr = xqEl('tr');
      const me = xqNum(r.radarMapScore);
      const avg = xqNum(r.courseAverage);

      const cid = r.courseId === null || r.courseId === undefined ? '' : String(r.courseId);
      const tdName = xqEl('td');
      const nameBtn = xqEl('button', 'yts-xq-name-btn');
      nameBtn.type = 'button';
      nameBtn.dataset.act = 'comp';
      nameBtn.dataset.cid = cid;
      nameBtn.setAttribute('aria-expanded', xq.open[cid] ? 'true' : 'false');
      nameBtn.appendChild(xqEl('span', 'yts-xq-caret', xq.open[cid] ? '▾' : '▸'));
      nameBtn.appendChild(xqEl('span', 'yts-xq-name', r.courseName || '—'));
      tdName.appendChild(nameBtn);
      if (r.difficultyFactor) tdName.appendChild(xqEl('span', 'yts-xq-diff', r.difficultyFactor));
      tr.appendChild(tdName);

      const tdMe = xqEl('td');
      if (me === null) {
        tdMe.appendChild(xqEl('span', 'yts-xq-none', '暂无成绩'));
      } else {
        const grade = xqGradeEl(r);
        if (grade) tdMe.appendChild(grade);
        tdMe.appendChild(xqEl('span', 'yts-xq-me', String(r.radarMapScore)));
        if (avg !== null) {
          const d = me - avg;
          tdMe.appendChild(xqEl('span', 'yts-xq-delta ' + (d >= 0 ? 'yts-xq-up' : 'yts-xq-down'), (d >= 0 ? '+' : '') + d.toFixed(2)));
        }
      }
      tr.appendChild(tdMe);

      ['courseAverage', 'medianScore'].forEach((f) => {
        tr.appendChild(xqEl('td', '', xqNum(r[f]) === null ? '—' : String(r[f])));
      });

      tbody.appendChild(tr);
      if (cid && xq.open[cid]) tbody.appendChild(xqCompRow(cid));
    }
    table.appendChild(tbody);
    body.appendChild(table);

    const note = xqEl('p', 'yts-xq-note');
    note.textContent =
      '雷达图上的三条线就是「最高分 / 平均分 / 我的成绩」除以满分；那个图没有配 tooltip，所以平时悬停也看不到数值。' +
      (xq.note ? ' ' + xq.note : '');
    body.appendChild(note);
    p.appendChild(body);
  }

  function xqRemove() {
    if (xq.panel && xq.panel.parentNode) xq.panel.parentNode.removeChild(xq.panel);
    xq.panel = null;
    xq.sig = '';
  }

  function xqEnsure() {
    if (!state.enabled || routeOf() !== 'academic' || !doc.body) {
      xqRemove();
      return;
    }
    const host = doc.querySelector('[class*="academicOverview_overviewMain"]');
    if (!host) return; // 页面还没渲染出容器，等下一次调度
    if (!xq.panel || !xq.panel.isConnected || xq.panel.parentNode !== host) {
      xq.panel = xqEl('section', 'yts-xq');
      xq.panel.setAttribute('data-yts', 'xq');
      xq.panel.addEventListener('click', (e) => {
        const t = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
        if (!t) return;
        const act = t.dataset.act;
        if (act === 'toggle') {
          xq.collapsed = !xq.collapsed;
          if (xq.panel) xq.panel.classList.toggle('yts-xq-collapsed', xq.collapsed);
          t.textContent = xq.collapsed ? '展开' : '收起';
        } else if (act === 'copy') {
          xqCopy(t);
        } else if (act === 'comp') {
          const cid = t.dataset.cid;
          if (!cid) return;
          if (xq.open[cid]) delete xq.open[cid];
          else {
            xq.open[cid] = true;
            xqCompFetch(cid);
          }
          xq.sig = '';
          schedule();
        }
      });
      // 固定放在内容区最前面（雷达图之上）：打开页面第一眼就是具体数值，
      // 不用先滚过那张很高的 canvas
      host.insertBefore(xq.panel, host.firstChild || null);
      xq.sig = '';
    } else if (host.firstChild !== xq.panel) {
      // React 重排过容器里的节点：把面板挪回最前面，位置不随重渲染飘
      host.insertBefore(xq.panel, host.firstChild || null);
    }
    const sig = xq.rows
      ? JSON.stringify(xq.rows.map((r) => [r.courseId, r.radarMapScore, r.courseAverage, r.medianScore, r.courseScoreLevel])) +
        '|' + Object.keys(xq.open).sort().join(',') + '|' + xq.compVer
      : 'loading';
    if (sig !== xq.sig) {
      xq.sig = sig;
      xqPaint();
    }
    if (!xq.rows && !xq.asked) {
      xq.asked = true;
      xqAsk();
    }
  }

  /* ---------- 任务详情页：得分率（得分 / 满分）+ 进度条 ---------- */
  // 平台详情页只画「4.5 / 5」这样一个数，得分率得自己心算。这里接住页面自己那次
  // /api/student/getAchievementDetail 的响应（bridge.js 转发，不额外发请求）：
  // 数值分（scoreType = 1）就在分数旁边补一个百分比 + 进度条；等级分没有数值，不动。
  const scoreRate = { rate: null, sig: '', pub: '' };

  function scoreRateOnData(payload) {
    let c = null;
    try {
      const j = JSON.parse(payload && payload.body ? payload.body : '');
      c = j && j.content;
    } catch (e) {
      c = null;
    }
    if (!c) return;
    const ev = c.evaluationItemResultResponse || {};
    const it = (ev.itemResultResponses || [])[0] || null;
    let rate = null;
    if (it && Number(it.scoreType) === 1) {
      const got = parseFloat(it.score);
      const full = parseFloat(ev.totalScore);
      if (Number.isFinite(got) && Number.isFinite(full) && full > 0) rate = got / full;
    }
    scoreRate.rate = rate;
    scoreRate.sig = '';
    schedule();
  }

  function scoreRateRemove() {
    const els = doc.querySelectorAll('.yts-score-rate');
    for (let i = 0; i < els.length; i++) els[i].remove();
    scoreRate.sig = '';
  }

  function scoreRateEnsure() {
    if (!state.enabled || routeOf() !== 'detail' || !doc.body) {
      scoreRateRemove();
      return;
    }
    // 详情页之间客户端跳转时，旧任务的得分率不能先顶上去
    const m = /\/classroom\/student\/tasks\/(\d+)/.exec(location.pathname || '');
    const pub = m ? m[1] : '';
    if (pub && scoreRate.pub && pub !== scoreRate.pub) scoreRate.rate = null;
    if (pub) scoreRate.pub = pub;

    const head = doc.querySelector('.student-task-feedback__evaluation-heading');
    const strong = head ? head.querySelector('.student-task-feedback__score') : null;
    if (!head || !strong || scoreRate.rate === null) {
      scoreRateRemove();
      return;
    }
    const pct = Math.round(scoreRate.rate * 1000) / 10; // 保留一位小数
    const sig = (strong.textContent || '').trim() + '|' + pct;
    const cur = head.querySelector('.yts-score-rate');
    if (cur && scoreRate.sig === sig) return;
    if (cur) cur.remove();
    const box = doc.createElement('span');
    box.className = 'yts-score-rate';
    const num = doc.createElement('b');
    num.textContent = (Math.abs(pct - Math.round(pct)) < 0.05 ? String(Math.round(pct)) : pct.toFixed(1)) + '%';
    const bar = doc.createElement('i');
    bar.className = 'yts-score-bar';
    const fill = doc.createElement('em');
    fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
    bar.appendChild(fill);
    box.appendChild(num);
    box.appendChild(bar);
    strong.insertAdjacentElement('afterend', box);
    scoreRate.sig = sig;
  }

  /* ---------- 任务详情页的时间 ---------- */
  // 详情页顶上的「截止时间」和标题下的「发布于」也是平台按北京时间写的。设置选了「电脑时区」
  // 时跟着换算，和任务列表写的是同一个时刻。只认「年-月-日 时:分」这一段，前后的文案
  // （中英文都有）原样留着；只改 nodeValue、不换节点，原文记在 WeakMap 里，切回来或关掉插件时还原。
  // 老师写在正文里的时间不归平台管，不动。
  const DETAIL_TIME = /\d{4}[-/.]\d{1,2}[-/.]\d{1,2} +\d{1,2}:\d{2}/;
  const detailTimes = new WeakMap(); // 文本节点 → { raw 平台原文, shown 我们写上去的 }

  function detailTimeNodes() {
    const out = [];
    doc.querySelectorAll('.student-task-meta > span, .student-task-publisher').forEach((el) => {
      el.childNodes.forEach((n) => { if (n.nodeType === 3) out.push(n); });
    });
    return out;
  }

  function detailTimesEnsure() {
    const local = useLocalTz();
    detailTimeNodes().forEach((n) => {
      const cur = n.nodeValue || '';
      const rec = detailTimes.get(n);
      // 和我们写的对不上，说明平台自己改过这段文字（React 复用节点换任务），以新文字为准
      const raw = rec && rec.shown === cur ? rec.raw : cur;
      const want = local
        ? raw.replace(DETAIL_TIME, (m) => localDeadlineText(m, parseDeadline(m)) || m)
        : raw;
      if (want === raw) detailTimes.delete(n);
      else detailTimes.set(n, { raw: raw, shown: want });
      if (cur !== want) n.nodeValue = want;
    });
  }

  function detailTimesRemove() {
    detailTimeNodes().forEach((n) => {
      const rec = detailTimes.get(n);
      if (rec && rec.shown === n.nodeValue) n.nodeValue = rec.raw;
      detailTimes.delete(n);
    });
  }

  /* ---------- 任务详情页：把正文里的链接认出来（蓝色 + 左侧 icon + 新开标签页） ---------- */
  // 平台正文里的 <a> 没有 target，颜色和正文一样、也没有下划线，点一下就把详情页整个跳走；
  // 直接粘进来的裸链接更只是一段普通文字。这里统一打上 data-yts-link：颜色和左侧 icon 交给
  // CSS，target="_blank" 交给脚本。平台要是在祖先上挂了委托点击，捕获阶段先拦掉，让浏览器按
  // target 原生新开标签页（不 preventDefault，中键 / Ctrl+点击 / 右键菜单都还是原生行为）。
  const LINK_SCOPE = '.student-task-rich-text';
  // 中英文标点、括号、引号都不算地址的一部分：否则「www.x.com，结束」会把整句吞进链接
  const BARE_URL = /(?:https?:\/\/|www\.)[^\s<>"'“”‘’\`«»()（）[\]【】{}，。、；：！？「」『』《》〈〉…—～]+/i;
  const BARE_URL_G = /(?:https?:\/\/|www\.)[^\s<>"'“”‘’\`«»()（）[\]【】{}，。、；：！？「」『』《》〈〉…—～]+/gi;
  const URL_TAIL = /[.,;:!?、。，；：！？)>»"']+$/;

  // 只认真正的地址：方案后面什么都没有的不算（模板里的 https://<用户名>.github.io 之类）
  function linkHref(kept) {
    const m = /^(?:https?:\/\/|www\.)(.+)$/i.exec(kept);
    if (!m || !m[1] || /^[./?#&=-]+$/.test(m[1])) return '';
    return /^www\./i.test(kept) ? 'https://' + kept : kept;
  }

  function linkMark(a, made) {
    if (a.dataset.ytsLink) return;
    const href = a.getAttribute('href') || '';
    if (!href || href.charAt(0) === '#' || /^\s*javascript:/i.test(href)) return;
    a.dataset.ytsLink = made ? 'bare' : '1';
    if (a.getAttribute('target') !== '_blank') a.setAttribute('target', '_blank');
    if (a.getAttribute('rel') !== 'noopener noreferrer') a.setAttribute('rel', 'noopener noreferrer');
  }

  function linkBare(root) {
    const walk = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        const v = n.nodeValue;
        if (!v || !BARE_URL.test(v)) return NodeFilter.FILTER_REJECT;
        const p = n.parentElement;
        // 已经在链接里、或落在代码块里的文字不动
        if (!p || p.closest('a,code,pre,script,style')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes = [];
    let n;
    while ((n = walk.nextNode())) nodes.push(n);
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const v = node.nodeValue;
      const re = new RegExp(BARE_URL_G.source, 'gi');
      let last = 0;
      let frag = null;
      let m;
      while ((m = re.exec(v))) {
        // 句末的标点不算链接的一部分，留回正文
        const kept = m[0].replace(URL_TAIL, '');
        const href = linkHref(kept);
        if (!href) continue;
        if (!frag) frag = doc.createDocumentFragment();
        if (m.index > last) frag.appendChild(doc.createTextNode(v.slice(last, m.index)));
        const a = doc.createElement('a');
        a.setAttribute('href', href);
        a.textContent = kept;
        linkMark(a, true);
        frag.appendChild(a);
        last = m.index + kept.length;
      }
      if (!frag || !node.parentNode) continue;
      if (last < v.length) frag.appendChild(doc.createTextNode(v.slice(last)));
      node.parentNode.replaceChild(frag, node);
    }
  }

  function linkifyDetail() {
    if (!state.enabled || routeOf() !== 'detail' || !doc.body) {
      linkifyRemove();
      return;
    }
    const roots = doc.querySelectorAll(LINK_SCOPE);
    for (let i = 0; i < roots.length; i++) {
      const list = roots[i].querySelectorAll('a[href]');
      for (let k = 0; k < list.length; k++) linkMark(list[k], false);
      linkBare(roots[i]);
    }
  }

  // 关掉插件：把标过的链接还原（自己包出来的裸链接拆回纯文本）
  function linkifyRemove() {
    const list = doc.querySelectorAll(LINK_SCOPE + ' a[data-yts-link]');
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      const made = a.dataset.ytsLink === 'bare';
      delete a.dataset.ytsLink;
      if (a.getAttribute('target') === '_blank') a.removeAttribute('target');
      if (a.getAttribute('rel') === 'noopener noreferrer') a.removeAttribute('rel');
      if (made && a.parentNode) a.parentNode.replaceChild(doc.createTextNode(a.textContent || ''), a);
    }
  }

  doc.addEventListener('click', (e) => {
    if (e.button !== 0 || !e.target || !e.target.closest) return;
    const a = e.target.closest('a[data-yts-link]');
    if (!a || !a.closest(LINK_SCOPE) || !a.getAttribute('href')) return;
    e.stopPropagation();
  }, true);

  /* ---------- 通知徽标：已读后立刻把未读数对上 ---------- */
  // 左下角通知按钮上的徽标读的是 dva store 里的 user.unreadTotal，而它只在外层布局挂载时
  // 拉一次；站内信页面标记已读走的是新版 stationNoticeService，只改自己的 state，不回写
  // store —— 于是「已读」之后红点还在，得刷新整个页面才消失。
  // 这里在捕获到「已读 / 全部已读」请求后，让平台自己重新拉一次未读数（徽标由 React 重渲染）。
  const notice = { timer: 0, known: null, lastAsk: 0, busy: false };

  function noticeBadge() {
    const btn = doc.querySelector('button[class*="noticeNavButton"]');
    return btn ? btn.querySelector('span[class*="navButtonBadge"]') : null;
  }

  function noticeApply(n) {
    const b = noticeBadge();
    if (!b) return;
    if (n <= 0) {
      b.classList.add('yts-notice-zero');
      return;
    }
    b.classList.remove('yts-notice-zero');
    const t = String(n);
    // 只改文本节点的值：换掉 React 手里的节点，之后来的新消息就写不进来了
    if ((b.textContent || '').trim() !== t) setDeadlineText(b, t);
  }

  // 对账：以 /api/messageCenter/count 的真实未读数为准，再修正徽标。
  // 平台自己的 action 失败（接口回「请刷新！」）时也能修好；外层布局拿不到 store 时这是主路径。
  async function noticeSync() {
    if (!state.enabled || notice.busy) return;
    notice.busy = true;
    notice.lastAsk = Date.now();
    let n = null;
    try {
      const res = await fetch('/api/messageCenter/count', { credentials: 'include', headers: { domain: 'task' } });
      if (res.ok) {
        const j = await res.json();
        const c = (j && j.content) || {};
        n = Number(c.unreadTotal) || 0;
      }
    } catch (e) {
      n = null;
    }
    notice.busy = false;
    if (n === null) return;
    notice.known = n;
    noticeApply(n);
    schedule();
  }

  // 安排一次对账；8 秒内不重复发请求（徽标停在错数字上的那几秒不会去碰它）
  function noticeAsk(force) {
    if (notice.timer) return;
    const wait = force ? 0 : Math.max(0, 8000 - (Date.now() - notice.lastAsk));
    notice.timer = setTimeout(() => {
      notice.timer = 0;
      noticeSync();
    }, wait);
  }

  function noticeOnRead() {
    try {
      if (window.top && window.top !== window) {
        // 已读发生在 iframe 里：顶层那个徽标不会自己更新，转给顶层处理
        if (location.origin === 'https://task.yungu.org') {
          window.top.postMessage({ yts: BRIDGE_TAG, dir: 'c2p', name: 'notice-read', payload: null }, '*');
        }
        return;
      }
    } catch (e) { /* 跨域时忽略 */ }
    clearTimeout(notice.timer);
    notice.timer = setTimeout(() => {
      notice.timer = 0;
      // 先让平台自己重新拉一次未读数（能拿到 store 时徽标由 React 自己更新），再自己对账
      askPage('notice-refresh', null).then(() => {
        setTimeout(() => {
          notice.timer = 0;
          noticeSync();
        }, 900);
      });
    }, 180);
  }

  function noticeEnsure() {
    if (!state.enabled) return;
    const b = noticeBadge();
    if (!b) return; // 平台自己认为没有未读，不动
    const t = (b.textContent || '').trim();
    if (notice.known !== null) {
      if (notice.known <= 0) {
        // 已按「未读 0」藏好；平台重渲染出新的徽标（没有我们的标记）时才会再对账
        if (b.classList.contains('yts-notice-zero')) return;
      } else if (t === String(notice.known)) {
        if (b.classList.contains('yts-notice-zero')) b.classList.remove('yts-notice-zero');
        return;
      }
    }
    // 数字和最近一次对账对不上：可能是过期徽标，也可能是新消息 —— 先对账再动手，不误删
    noticeAsk(false);
  }

  // 通知可能在另一个标签页里被读掉了：切回这个标签页时再核一次账（30 秒内不重复）
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState !== 'visible' || !state.enabled) return;
    if (Date.now() - notice.lastAsk < 30000) return;
    if (!noticeBadge()) return;
    noticeAsk(true);
  });

  function noticeTeardown() {
    notice.known = null;
    notice.lastAsk = 0;
    clearTimeout(notice.timer);
    notice.timer = 0;
    const els = doc.querySelectorAll('.yts-notice-zero');
    for (let i = 0; i < els.length; i++) els[i].classList.remove('yts-notice-zero');
  }

  /* ---------- 校历：给事件块打错峰序号，入场动画才不会一齐闪 ---------- */
  function markCalEvents() {
    if (!doc.body) return;
    const list = doc.querySelectorAll('[class*="timelineSegment___"], [class*="pointRoutine___"]');
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      const v = String(i % 20);
      if (el.style.getPropertyValue('--yts-i') !== v) el.style.setProperty('--yts-i', v);
    }
  }

  /* ---------- 统计页：默认不显示 ---------- */
  // 菜单文字前面可能带零宽字符，所以用包含匹配而不是全等
  const INSIGHTS_LABEL = /(Task Insights|任务统计|Task Statistics)/i;

  function hideInsightsNav() {
    if (!isTop || !doc.body) return;
    const items = doc.querySelectorAll('[class*="secondaryMenuItem"]');
    for (let i = 0; i < items.length; i++) {
      const t = (items[i].textContent || '').trim();
      if (INSIGHTS_LABEL.test(t)) items[i].setAttribute('data-yts-insights', '1');
      else if (items[i].hasAttribute('data-yts-insights')) items[i].removeAttribute('data-yts-insights');
    }
  }

  /* ---------- 任务日历：不再提供 ---------- */
  // 平台的任务日历页（#/taskCalendar）用不上，直接跳回任务列表
  function redirectTaskCalendar() {
    const h = location.hash || '';
    if (!/^#\/taskCalendar/.test(h)) return false;
    try { location.hash = '#/task'; } catch (e) { /* 忽略 */ }
    return true;
  }

  /* ---------- 下载 ---------- */
  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    a.style.display = 'none';
    (doc.body || doc.documentElement).appendChild(a);
    a.click();
    setTimeout(() => {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    }, 4000);
  }

  /* =====================================================================
   * 课表（学校校历 iframe）：只留日历视图 + 自己重做的导出
   * ===================================================================== */
  const SCHED = { btn: null, menu: null };
  const ICON_CARET = '<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"/></svg>';
  const KIND_LABEL = { course: '课程', active: '活动', public: '公共', point: '例行', compact: '例行', other: '' };

  function schedParseTime(t) {
    const m = /(\d{1,2}):(\d{2})/.exec(t || '');
    return m ? (+m[1]) * 60 + (+m[2]) : null;
  }

  function schedRange(t) {
    const m = /(\d{1,2}):(\d{2})\s*[-–~]\s*(\d{1,2}):(\d{2})/.exec(t || '');
    if (!m) return null;
    return { s: (+m[1]) * 60 + (+m[2]), e: (+m[3]) * 60 + (+m[4]) };
  }

  function fmtMin(v) {
    const h = Math.floor(v / 60);
    const mi = v % 60;
    return (h < 10 ? '0' : '') + h + ':' + (mi < 10 ? '0' : '') + mi;
  }

  // 事件块里的文字：标题（加粗）/ 时间 / 地点 / 其他
  function schedLines(el) {
    const main = el.querySelector('[class*="colMain___"]') || el;
    const spans = main.querySelectorAll('span');
    const out = [];
    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      if (sp.querySelector('span')) continue;
      const t = (sp.textContent || '').replace(/ /g, ' ').trim();
      if (!t) continue;
      if (sp.querySelector('i')) { out.push({ t: t, kind: 'room' }); continue; }
      const st = sp.getAttribute('style') || '';
      let kind = 'extra';
      if (/font-weight:\s*(900|800|700|bold)/.test(st)) kind = 'title';
      else if (schedRange(t)) kind = 'time';
      out.push({ t: t, kind: kind });
    }
    return out;
  }

  function schedEvent(el) {
    const cn = (el.className || '').toString();
    const kind = /courseEl___/.test(cn) ? 'course'
      : /activeEl___/.test(cn) ? 'active'
      : /publicStyle___/.test(cn) ? 'public'
      : /pointRoutine___/.test(cn) ? 'point' : 'other';
    let title = '';
    let time = '';
    let room = '';
    const extra = [];
    const box = el.querySelector('[class*="compactRoutine___"]') || el.querySelector('[class*="pointRoutineLabel___"]');
    if (box) {
      const n = box.querySelector('[class*="Name___"]');
      const t = box.querySelector('[class*="Time___"]');
      title = n ? (n.textContent || '').trim() : '';
      time = t ? (t.textContent || '').trim() : '';
    } else {
      schedLines(el).forEach((l) => {
        if (l.kind === 'title' && !title) title = l.t;
        else if (l.kind === 'time' && !time) time = l.t;
        else if (l.kind === 'room' && !room) room = l.t;
        else extra.push(l.t);
      });
    }
    const cs = getComputedStyle(el);
    let bg = cs.backgroundColor;
    if (!bg || /rgba\(0, 0, 0, 0\)|transparent/.test(bg)) {
      const m = /rgba?\([^)]+\)/.exec(cs.backgroundImage || '');
      bg = m ? m[0] : 'rgba(0,0,0,0)';
    }
    const mainEl = el.querySelector('[class*="colMain___"]');
    const fg = mainEl ? getComputedStyle(mainEl).color : cs.color;
    return { kind: kind, title: title, time: time, room: room, extra: extra, bg: bg, fg: fg };
  }

  // 把当前这一周读成一个数据模型：列 / 时间轴 / 事件（带几何位置）
  function schedModel() {
    const sc = doc.querySelector('[class*="calendarScrollContainer___"]');
    if (!sc) return null;
    const keepTop = sc.scrollTop;
    const keepLeft = sc.scrollLeft;
    // 表头是 sticky 的：先滚回顶部，量出来的才是内容坐标
    sc.scrollTop = 0;
    sc.scrollLeft = 0;
    const base = sc.getBoundingClientRect();
    const rel = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height };
    };
    const m = { range: '', width: sc.scrollWidth, height: sc.scrollHeight, cols: [], hours: [], events: [], watermark: '' };
    const dr = doc.querySelector('[class*="plr_10___"]');
    if (dr) m.range = (dr.textContent || '').trim();

    const head = doc.querySelector('[class*="colTitle___"]');
    if (head && head.children.length > 1) {
      const g = rel(head.children[0]);
      m.gutter = { x: g.x, w: g.w };
      for (let i = 1; i < head.children.length; i++) {
        const kid = head.children[i];
        const r = rel(kid);
        const inner = kid.firstElementChild;
        m.cols.push({
          x: r.x, y: r.y, w: r.w, h: r.h,
          label: (kid.textContent || '').trim(),
          today: !!(inner && /currentCol___/.test((inner.className || '').toString())),
        });
      }
    }

    const hours = doc.querySelectorAll('[class*="positionBox___"]');
    for (let i = 0; i < hours.length; i++) {
      const r = rel(hours[i]);
      const t = (hours[i].textContent || '').trim();
      if (!t || r.w < 2) continue;
      m.hours.push({ x: r.x, y: r.y, w: r.w, h: r.h, text: t });
    }

    const rows = doc.querySelectorAll('[class*="tableBody___"]');
    for (let i = 0; i < rows.length; i++) {
      const kids = rows[i].children;
      for (let c = 1; c < kids.length; c++) {
        const box = kids[c].querySelector('[class*="timeLineBox___"]') || kids[c];
        const items = box.querySelectorAll('[class*="timelineSegment___"], [class*="pointRoutine___"]');
        for (let k = 0; k < items.length; k++) {
          const r = rel(items[k]);
          if (r.w < 4 || r.h < 4) continue;
          const info = schedEvent(items[k]);
          const cx = r.x + r.w / 2;
          let col = -1;
          for (let d = 0; d < m.cols.length; d++) {
            if (cx >= m.cols[d].x && cx <= m.cols[d].x + m.cols[d].w) { col = d; break; }
          }
          m.events.push(Object.assign({ col: col, x: r.x, y: r.y, w: r.w, h: r.h }, info));
        }
      }
    }

    const wm = doc.querySelector('[class*="calendarScrollContainer___"] > [class*="borderBox___"]');
    if (wm) {
      const bi = getComputedStyle(wm).backgroundImage || '';
      const mm = /watermark\?text=([^&"')]+)/.exec(bi);
      if (mm) {
        try { m.watermark = decodeURIComponent(mm[1]); } catch (e) { m.watermark = mm[1]; }
      }
    }

    sc.scrollTop = keepTop;
    sc.scrollLeft = keepLeft;
    return m;
  }

  function schedFileName(m, ext) {
    const r = (m.range || '').replace(/[\\/:*?"<>|]/g, '-').trim();
    return '云谷课表' + (r ? ' ' + r : '') + '.' + ext;
  }

  /* ---------- 导出：图片 ---------- */
  function schedSquircle(g, x, y, w, h, r) {
    const E = SQ_K.e * r, A = SQ_K.a * r, B = SQ_K.b * r;
    const P1 = SQ_K.p1 * r, P2 = SQ_K.p2 * r, C = SQ_K.c * r, D = SQ_K.d * r;
    const x0 = x, y0 = y, x1 = x + w, y1 = y + h;
    g.beginPath();
    g.moveTo(x0, y0 + E);
    g.bezierCurveTo(x0, y0 + A, x0, y0 + B, x0 + P1, y0 + P2);
    g.bezierCurveTo(x0 + C, y0 + D, x0 + D, y0 + C, x0 + P2, y0 + P1);
    g.bezierCurveTo(x0 + B, y0, x0 + A, y0, x0 + E, y0);
    g.lineTo(x1 - E, y0);
    g.bezierCurveTo(x1 - A, y0, x1 - B, y0, x1 - P2, y0 + P1);
    g.bezierCurveTo(x1 - D, y0 + C, x1 - C, y0 + D, x1 - P1, y0 + P2);
    g.bezierCurveTo(x1, y0 + B, x1, y0 + A, x1, y0 + E);
    g.lineTo(x1, y1 - E);
    g.bezierCurveTo(x1, y1 - A, x1, y1 - B, x1 - P1, y1 - P2);
    g.bezierCurveTo(x1 - C, y1 - D, x1 - D, y1 - C, x1 - P2, y1 - P1);
    g.bezierCurveTo(x1 - B, y1, x1 - A, y1, x1 - E, y1);
    g.lineTo(x0 + E, y1);
    g.bezierCurveTo(x0 + A, y1, x0 + B, y1, x0 + P2, y1 - P1);
    g.bezierCurveTo(x0 + D, y1 - C, x0 + C, y1 - D, x0 + P1, y1 - P2);
    g.bezierCurveTo(x0, y1 - B, x0, y1 - A, x0, y1 - E);
    g.closePath();
  }

  function schedTokens(s) {
    const out = [];
    let buf = '';
    for (const ch of s) {
      if (/\s/.test(ch)) { if (buf) { out.push(buf); buf = ''; } out.push(' '); }
      else if (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch)) { if (buf) { out.push(buf); buf = ''; } out.push(ch); }
      else buf += ch;
    }
    if (buf) out.push(buf);
    return out;
  }

  function schedWrap(g, text, maxW) {
    const lines = [];
    let line = '';
    schedTokens(text).forEach((tk) => {
      const next = line + tk;
      if (line && g.measureText(next).width > maxW) {
        lines.push(line.replace(/\s+$/, ''));
        line = tk === ' ' ? '' : tk;
      } else line = next;
    });
    if (line.trim()) lines.push(line.replace(/\s+$/, ''));
    return lines;
  }

  function schedExportPng() {
    const m = schedModel();
    if (!m || !m.cols.length) return;
    const SCALE = 2;
    const PAD = 28;
    const HEAD = 46;
    const W = Math.round(m.width + PAD * 2);
    const H = Math.round(HEAD + m.height + PAD * 2);
    const cv = doc.createElement('canvas');
    cv.width = W * SCALE;
    cv.height = H * SCALE;
    const g = cv.getContext('2d');
    if (!g) return;
    g.scale(SCALE, SCALE);
    const FONT = '"PingFang SC","Microsoft YaHei","Segoe UI",system-ui,sans-serif';
    const ox = PAD;
    const oy = PAD + HEAD;
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, W, H);

    // 标题
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.fillStyle = '#161b26';
    g.font = '600 18px ' + FONT;
    g.fillText('课表' + (m.range ? '  ' + m.range : ''), ox, PAD + 12);

    // 水印：平台那张图是不透明白底，导出的图不能带它，所以用同样的文字自己画一层
    if (m.watermark) {
      g.save();
      g.beginPath();
      g.rect(ox, oy, m.width, m.height);
      g.clip();
      g.globalAlpha = 0.07;
      g.fillStyle = '#161b26';
      g.font = '14px ' + FONT;
      g.translate(ox, oy);
      g.rotate(-Math.PI / 14);
      const stepX = 300;
      const stepY = 110;
      for (let yy = -m.height; yy < m.height * 2; yy += stepY) {
        const shift = (Math.round(yy / stepY) % 2) ? stepX / 2 : 0;
        for (let xx = -m.width; xx < m.width * 2; xx += stepX) g.fillText(m.watermark, xx + shift, yy);
      }
      g.restore();
    }

    // 表头
    m.cols.forEach((c) => {
      const x = ox + c.x;
      const y = oy + c.y;
      g.fillStyle = c.today ? '#e6edfd' : '#f2f4f8';
      g.fillRect(x, y, c.w, c.h);
      g.fillStyle = c.today ? '#2b5bd7' : '#161b26';
      g.font = (c.today ? '600 ' : '500 ') + '13px ' + FONT;
      g.textAlign = 'center';
      g.fillText(c.label, x + c.w / 2, y + c.h / 2);
      g.textAlign = 'left';
    });

    // 列分隔线
    g.strokeStyle = '#e3e7ef';
    g.lineWidth = 1;
    m.cols.forEach((c) => {
      const x = Math.round(ox + c.x) + 0.5;
      g.beginPath();
      g.moveTo(x, oy + (m.cols[0] ? m.cols[0].y : 0));
      g.lineTo(x, oy + m.height);
      g.stroke();
    });

    // 时间轴
    g.fillStyle = '#677084';
    g.font = '12px ' + FONT;
    m.hours.forEach((hr) => { g.fillText(hr.text, ox + hr.x, oy + hr.y + hr.h / 2); });

    // 事件块
    m.events.forEach((ev) => {
      const x = ox + ev.x + 1;
      const y = oy + ev.y + 1;
      const w = ev.w - 2;
      const h = ev.h - 2;
      if (w < 6 || h < 6) return;
      const r = Math.min(6, w / 2, h / (2 * SQ_K.e));
      schedSquircle(g, x, y, w, h, Math.max(1, r));
      g.fillStyle = ev.bg && !/rgba\(0, 0, 0, 0\)/.test(ev.bg) ? ev.bg : '#f2f4f8';
      g.fill();
      g.strokeStyle = 'rgba(15, 15, 15, 0.14)';
      g.lineWidth = 1;
      g.stroke();
      g.save();
      g.beginPath();
      g.rect(x + 2, y + 2, w - 4, h - 4);
      g.clip();
      const lines = [];
      if (ev.title) lines.push({ t: ev.title, bold: true });
      if (ev.time) lines.push({ t: ev.time, bold: false });
      if (ev.room) lines.push({ t: ev.room, bold: false });
      ev.extra.forEach((t) => lines.push({ t: t, bold: false }));
      const LH = 15;
      let ty = y + 5;
      lines.forEach((ln) => {
        g.font = (ln.bold ? '600 ' : '400 ') + '11.5px ' + FONT;
        g.fillStyle = ev.fg || '#161b26';
        const wrapped = schedWrap(g, ln.t, w - 10);
        for (let i = 0; i < wrapped.length; i++) {
          if (ty + LH > y + h - 2) return;
          g.fillText(wrapped[i], x + 5, ty + LH / 2);
          ty += LH;
        }
      });
      g.restore();
    });

    cv.toBlob((blob) => {
      if (blob) downloadBlob(blob, schedFileName(m, 'png'));
    }, 'image/png');
  }

  /* ---------- 导出：真 xlsx（自己拼的最小 zip，不依赖任何库） ---------- */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(u8) {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function zipBuild(files) {
    const enc = new TextEncoder();
    const parts = files.map((f) => ({ name: enc.encode(f.name), data: f.data }));
    let localSize = 0;
    let cdSize = 0;
    parts.forEach((p) => { localSize += 30 + p.name.length + p.data.length; cdSize += 46 + p.name.length; });
    const out = new Uint8Array(localSize + cdSize + 22);
    const dv = new DataView(out.buffer);
    const now = new Date();
    const time = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
    const date = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;
    const offsets = [];
    let o = 0;
    parts.forEach((p) => {
      const crc = crc32(p.data);
      offsets.push(o);
      dv.setUint32(o, 0x04034b50, true); o += 4;
      dv.setUint16(o, 20, true); o += 2;
      dv.setUint16(o, 0, true); o += 2;
      dv.setUint16(o, 0, true); o += 2;
      dv.setUint16(o, time, true); o += 2;
      dv.setUint16(o, date, true); o += 2;
      dv.setUint32(o, crc, true); o += 4;
      dv.setUint32(o, p.data.length, true); o += 4;
      dv.setUint32(o, p.data.length, true); o += 4;
      dv.setUint16(o, p.name.length, true); o += 2;
      dv.setUint16(o, 0, true); o += 2;
      out.set(p.name, o); o += p.name.length;
      out.set(p.data, o); o += p.data.length;
    });
    const cdStart = o;
    parts.forEach((p, i) => {
      const crc = crc32(p.data);
      dv.setUint32(o, 0x02014b50, true); o += 4;
      dv.setUint16(o, 20, true); o += 2;
      dv.setUint16(o, 20, true); o += 2;
      dv.setUint16(o, 0, true); o += 2;
      dv.setUint16(o, 0, true); o += 2;
      dv.setUint16(o, time, true); o += 2;
      dv.setUint16(o, date, true); o += 2;
      dv.setUint32(o, crc, true); o += 4;
      dv.setUint32(o, p.data.length, true); o += 4;
      dv.setUint32(o, p.data.length, true); o += 4;
      dv.setUint16(o, p.name.length, true); o += 2;
      dv.setUint16(o, 0, true); o += 2;
      dv.setUint16(o, 0, true); o += 2;
      dv.setUint16(o, 0, true); o += 2;
      dv.setUint16(o, 0, true); o += 2;
      dv.setUint32(o, 0, true); o += 4;
      dv.setUint32(o, offsets[i], true); o += 4;
      out.set(p.name, o); o += p.name.length;
    });
    const cdLen = o - cdStart;
    dv.setUint32(o, 0x06054b50, true); o += 4;
    dv.setUint16(o, 0, true); o += 2;
    dv.setUint16(o, 0, true); o += 2;
    dv.setUint16(o, parts.length, true); o += 2;
    dv.setUint16(o, parts.length, true); o += 2;
    dv.setUint32(o, cdLen, true); o += 4;
    dv.setUint32(o, cdStart, true); o += 4;
    dv.setUint16(o, 0, true); o += 2;
    return out;
  }

  function xEsc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }

  function xCol(n) {
    let s = '';
    while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }

  function xSheet(rows, opts) {
    const o = opts || {};
    const p = [];
    p.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
    p.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">');
    if (o.freeze) {
      p.push('<sheetViews><sheetView workbookViewId="0"><pane ySplit="' + o.freeze + '" topLeftCell="A' + (o.freeze + 1) + '" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>');
    }
    if (o.cols && o.cols.length) {
      p.push('<cols>' + o.cols.map((c) => '<col min="' + c.min + '" max="' + c.max + '" width="' + c.width + '" customWidth="1"/>').join('') + '</cols>');
    }
    p.push('<sheetData>');
    rows.forEach((row, ri) => {
      p.push('<row r="' + (ri + 1) + '"' + (row.h ? ' ht="' + row.h + '" customHeight="1"' : '') + '>');
      (row.cells || []).forEach((c, ci) => {
        const ref = xCol(ci + 1) + (ri + 1);
        const s = c.s ? ' s="' + c.s + '"' : '';
        if (c.v == null || c.v === '') { p.push('<c r="' + ref + '"' + s + '/>'); return; }
        if (typeof c.v === 'number') { p.push('<c r="' + ref + '"' + s + '><v>' + c.v + '</v></c>'); return; }
        p.push('<c r="' + ref + '"' + s + ' t="inlineStr"><is><t xml:space="preserve">' + xEsc(c.v) + '</t></is></c>');
      });
      p.push('</row>');
    });
    p.push('</sheetData>');
    if (o.merges && o.merges.length) {
      p.push('<mergeCells count="' + o.merges.length + '">' + o.merges.map((mm) => '<mergeCell ref="' + mm + '"/>').join('') + '</mergeCells>');
    }
    p.push('</worksheet>');
    return p.join('');
  }

  const X_STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="4">' +
    '<font><sz val="11"/><color rgb="FF37352F"/><name val="等线"/></font>' +
    '<font><b/><sz val="14"/><color rgb="FF37352F"/><name val="等线"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="等线"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF37352F"/><name val="等线"/></font>' +
    '</fonts>' +
    '<fills count="4">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FF2383E2"/><bgColor indexed="64"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF1F1EF"/><bgColor indexed="64"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="2">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border><left style="thin"><color rgb="FFE3E3E1"/></left><right style="thin"><color rgb="FFE3E3E1"/></right>' +
    '<top style="thin"><color rgb="FFE3E3E1"/></top><bottom style="thin"><color rgb="FFE3E3E1"/></bottom><diagonal/></border>' +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="6">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
    '<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
    '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>';

  function schedExportXlsx() {
    const m = schedModel();
    if (!m || !m.cols.length) return;
    const SLOT = 30;
    const startOf = (ev) => { const r = schedRange(ev.time); return r ? r.s : schedParseTime(ev.time); };
    const endOf = (ev) => { const r = schedRange(ev.time); return r ? r.e : null; };

    let minS = 24 * 60;
    let maxE = 0;
    m.events.forEach((ev) => {
      const s = startOf(ev);
      if (s == null) return;
      const e = endOf(ev);
      minS = Math.min(minS, s);
      maxE = Math.max(maxE, e != null && e > s ? e : s + SLOT);
    });
    if (maxE <= minS) { minS = 7 * 60; maxE = 22 * 60; }
    const axisS = Math.floor(minS / 60) * 60;
    const axisE = Math.ceil(maxE / 60) * 60;
    const slots = Math.max(1, Math.round((axisE - axisS) / SLOT));

    const list = m.events.filter((e) => e.col >= 0);
    list.sort((a, b) => (a.col - b.col) || ((startOf(a) || 0) - (startOf(b) || 0)));

    // 每个半小时格被哪一格占着（记合并区最上面那格的序号，-1 是空）
    const occ = m.cols.map(() => new Array(slots).fill(-1));
    const cellText = {};
    const merges = [];
    list.forEach((ev) => {
      const s = startOf(ev);
      if (s == null) return;
      let e = endOf(ev);
      if (e == null || e <= s) e = s + SLOT;
      const s0 = Math.max(0, Math.floor((s - axisS) / SLOT));
      const e0 = Math.min(slots, Math.max(s0 + 1, Math.ceil((e - axisS) / SLOT)));
      const d = ev.col;
      const text = [ev.title, ev.time, ev.room].filter(Boolean).join('\n');
      let free = true;
      for (let i = s0; i < e0; i++) if (occ[d][i] >= 0) { free = false; break; }
      if (free) {
        for (let i = s0; i < e0; i++) occ[d][i] = s0;
        cellText[d + ':' + s0] = text;
        if (e0 - s0 > 1) merges.push(xCol(d + 2) + (s0 + 3) + ':' + xCol(d + 2) + (e0 + 2));
      } else {
        let put = -1;
        for (let i = s0; i < e0; i++) if (occ[d][i] < 0) { put = i; break; }
        // 时段全被占了：并进占着它的那一格。合并单元格只有最上面那格的字看得见
        if (put < 0) put = occ[d][s0];
        else occ[d][put] = put;
        const k = d + ':' + put;
        cellText[k] = cellText[k] ? cellText[k] + '\n—\n' + text : text;
      }
    });

    const lastCol = xCol(m.cols.length + 1);
    const rows1 = [];
    rows1.push({ h: 30, cells: [{ v: '云谷课表' + (m.range ? ' · ' + m.range : ''), s: 1 }] });
    const headCells = [{ v: '时间', s: 2 }];
    m.cols.forEach((c) => headCells.push({ v: c.label, s: 2 }));
    rows1.push({ h: 24, cells: headCells });
    for (let i = 0; i < slots; i++) {
      const cells = [{ v: fmtMin(axisS + i * SLOT), s: 4 }];
      for (let d = 0; d < m.cols.length; d++) cells.push({ v: cellText[d + ':' + i] || '', s: 3 });
      rows1.push({ h: 30, cells: cells });
    }

    const rows2 = [];
    rows2.push({ h: 30, cells: [{ v: '云谷课表明细' + (m.range ? ' · ' + m.range : ''), s: 1 }] });
    rows2.push({ h: 24, cells: ['日期', '星期', '开始', '结束', '课程 / 事项', '地点', '类型'].map((t) => ({ v: t, s: 2 })) });
    list.forEach((ev) => {
      const s = startOf(ev);
      const e = endOf(ev);
      const lab = (m.cols[ev.col] || {}).label || '';
      const sp = lab.split(/\s+/);
      rows2.push({ cells: [
        { v: sp.slice(1).join(' '), s: 5 },
        { v: sp[0] || '', s: 5 },
        { v: s != null ? fmtMin(s) : '', s: 5 },
        { v: e != null ? fmtMin(e) : '', s: 5 },
        { v: [ev.title].concat(ev.extra).filter(Boolean).join(' / '), s: 3 },
        { v: ev.room || '', s: 3 },
        { v: KIND_LABEL[ev.kind] || '', s: 5 },
      ] });
    });

    const enc = new TextEncoder();
    const files = [
      { name: '[Content_Types].xml', data: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>') },
      { name: '_rels/.rels', data: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>') },
      { name: 'xl/workbook.xml', data: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="课表" sheetId="1" r:id="rId1"/><sheet name="明细" sheetId="2" r:id="rId2"/></sheets></workbook>') },
      { name: 'xl/_rels/workbook.xml.rels', data: enc.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>') },
      { name: 'xl/styles.xml', data: enc.encode(X_STYLES) },
      { name: 'xl/worksheets/sheet1.xml', data: enc.encode(xSheet(rows1, {
        freeze: 2,
        cols: [{ min: 1, max: 1, width: 10 }].concat([{ min: 2, max: m.cols.length + 1, width: 24 }]),
        merges: ['A1:' + lastCol + '1'].concat(merges),
      })) },
      { name: 'xl/worksheets/sheet2.xml', data: enc.encode(xSheet(rows2, {
        freeze: 2,
        cols: [{ min: 1, max: 1, width: 12 }, { min: 2, max: 2, width: 10 }, { min: 3, max: 4, width: 8 },
               { min: 5, max: 5, width: 40 }, { min: 6, max: 6, width: 16 }, { min: 7, max: 7, width: 8 }],
        merges: ['A1:G1'],
      })) },
    ];
    const bytes = zipBuild(files);
    downloadBlob(
      new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      schedFileName(m, 'xlsx')
    );
  }

  /* ---------- 课表工具条上的按钮 ---------- */
  function schedCloseMenu() {
    if (SCHED.menu) { SCHED.menu.remove(); SCHED.menu = null; }
  }

  function schedTeardown() {
    schedCloseMenu();
    if (SCHED.btn) { SCHED.btn.remove(); SCHED.btn = null; }
    schedSwitchRemove();
  }

  function schedToggleMenu() {
    if (SCHED.menu && SCHED.menu.isConnected) { schedCloseMenu(); return; }
    const btn = SCHED.btn;
    if (!btn) return;
    const wrap = doc.createElement('div');
    wrap.className = 'yts-menu-wrap';
    const menu = doc.createElement('div');
    menu.className = 'yts-export-menu';
    [['xlsx', '导出 Excel（.xlsx）'], ['png', '下载课表图片（.png）']].forEach(([key, label]) => {
      const it = doc.createElement('button');
      it.type = 'button';
      it.className = 'yts-export-item';
      it.textContent = label;
      it.addEventListener('click', () => {
        schedCloseMenu();
        if (key === 'xlsx') schedExportXlsx(); else schedExportPng();
      });
      menu.appendChild(it);
    });
    wrap.appendChild(menu);
    doc.body.appendChild(wrap);
    const r = btn.getBoundingClientRect();
    const w = wrap.offsetWidth || 200;
    wrap.style.top = Math.round(r.bottom + 6) + 'px';
    wrap.style.left = Math.max(8, Math.round(r.right - w)) + 'px';
    SCHED.menu = wrap;
  }

  function schedEnsure() {
    if (!state.enabled || routeOf() !== 'schoolcal' || !doc.body) { schedTeardown(); return; }
    // 平台有四个视图按钮（日历 / 列表 / 表格 / 网格），只留日历那个
    const box = doc.querySelector('[class*="tabbleCheck___"]');
    if (box) {
      const items = box.querySelectorAll('[class*="viewToggleItem___"]');
      if (items.length && !/cur___/.test((items[0].className || '').toString())) {
        try { items[0].click(); } catch (e) { /* 忽略 */ }
      }
    }
    const cluster = doc.querySelector('[class*="studentToolbarActions___"]');
    if (!cluster) return;
    if (!SCHED.btn || !SCHED.btn.isConnected || SCHED.btn.parentNode !== cluster) {
      if (SCHED.btn) SCHED.btn.remove();
      const btn = doc.createElement('span');
      btn.className = 'yts-export-btn';
      btn.setAttribute('role', 'button');
      btn.setAttribute('tabindex', '0');
      btn.innerHTML = '<span>导出</span>' + ICON_CARET;
      btn.addEventListener('click', (e) => { e.stopPropagation(); schedToggleMenu(); });
      cluster.appendChild(btn);
      SCHED.btn = btn;
    }
    if (SCHED.menu && !SCHED.menu.isConnected) SCHED.menu = null;
  }

  /* ---------- 视图切换：我的日程 / 校历 ----------
   * 平台把这两个入口放在顶层的二级导航栏上。插件把那条栏整条收掉（content-app.css），
   * 改成在 iframe 里自己画一组按钮：
   *   周视图（#/index）          → 工具条左侧那个空槽 leftContent___
   *   校历视图（#/schoolcalendar）→ 页头左侧 titleLeftBox___
   * 校历视图没有周工具条，所以两边都要能落点，否则进去就出不来了。
   * 点击时改顶层的 hash，壳层会照着换 iframe 的 src；按钮文字直接读壳层那两个菜单项，
   * 跟随平台语言，读不到（跨域 / 壳层不在）才退回中文。
   */
  const SCHED_VIEWS = [
    { hash: '#/calendar', frame: '#/index', fallback: '我的日程' },
    { hash: '#/schoolcalendar', frame: '#/schoolcalendar', fallback: '校历' },
  ];
  const SCHED_SWITCH = { el: null };

  function schedTopDoc() {
    try {
      const t = window.top;
      if (t && t !== window && t.document && t.document.body) return t.document;
    } catch (e) { /* 跨域：拿不到壳层 */ }
    return null;
  }

  // 当前是哪个视图：看 iframe 自己的路由
  function schedViewIndex() {
    const h = (location.hash || '').replace(/^#/, '');
    return /^\/schoolcalendar(\?|$)/.test(h) ? 1 : 0;
  }

  function schedLabels() {
    const out = SCHED_VIEWS.map((v) => v.fallback);
    const td = schedTopDoc();
    if (!td) return out;
    try {
      const items = td.querySelectorAll('[class*="secondaryMenuItem"]');
      for (let i = 0; i < items.length && i < out.length; i++) {
        const t = (items[i].textContent || '').replace(/\s+/g, ' ').trim();
        if (t) out[i] = t;
      }
    } catch (e) { /* 忽略 */ }
    return out;
  }

  function schedSwitchHost() {
    return doc.querySelector('[class*="leftContent___"]') || doc.querySelector('[class*="titleLeftBox___"]');
  }

  function schedGo(i) {
    const v = SCHED_VIEWS[i];
    if (!v || i === schedViewIndex()) return;
    try {
      window.top.location.hash = v.hash;
      return;
    } catch (e) { /* 壳层拿不到：退而求其次，改自己的路由 */ }
    try { location.hash = v.frame; } catch (e2) { /* 忽略 */ }
  }

  function schedSwitchRemove() {
    if (SCHED_SWITCH.el) { SCHED_SWITCH.el.remove(); SCHED_SWITCH.el = null; }
  }

  function schedSwitchEnsure() {
    if (!state.enabled || routeOf() !== 'schoolcal' || !doc.body) { schedSwitchRemove(); return; }
    const host = schedSwitchHost();
    if (!host) { schedSwitchRemove(); return; }
    let el = SCHED_SWITCH.el;
    if (!el || !el.isConnected || el.parentNode !== host) {
      if (el) el.remove();
      el = doc.createElement('div');
      el.className = 'yts-sched-switch';
      SCHED_VIEWS.forEach((v, i) => {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'yts-sched-switch__btn';
        b.setAttribute('data-yts-view', String(i));
        b.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          schedGo(i);
        });
        el.appendChild(b);
      });
      host.insertBefore(el, host.firstChild);
      SCHED_SWITCH.el = el;
    }
    const labels = schedLabels();
    const active = schedViewIndex();
    for (let i = 0; i < el.children.length; i++) {
      const b = el.children[i];
      const t = labels[i] || '';
      if (b.textContent !== t) b.textContent = t;
      b.classList.toggle('is-active', i === active);
    }
  }

  /* =====================================================================
   * 任务提交区：一次可以选多个文件
   * ---------------------------------------------------------------------
   * 平台的 input 没有 multiple，change 处理也只取 files[0]；upload 还带互斥锁
   * （正在传的时候再调会抛「保存中」，被外层的 .catch 吞掉），所以不能并发派发。
   * 这里在 capture 阶段把一次多选拦下来，拆成「一次一个」的 change 依次派发：
   *   - 平台每传完一个就把上传面板关掉（onCompleted），所以下一个文件之前先把面板
   *     重新点开；面板没关（上传失败）就接着用同一个 input。
   *   - 派发前先把 input.value 清空：React 的 value tracker 记的是上一次的假路径，
   *     清掉才一定算「变了」，否则同名文件会被当成没变化而丢掉。
   * ===================================================================== */
  const UPLOAD_INPUT = '.student-achievement__upload-types input[type="file"]';
  const UPLOAD = { running: false, queue: [], note: null, noteTimer: 0 };
  let uploadDispatching = false;

  function uploadWait(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // 面板每次重开都是新的 input：补上 multiple
  function uploadEnsure() {
    if (!state.enabled || !doc.body) return;
    const list = doc.querySelectorAll(UPLOAD_INPUT);
    for (let i = 0; i < list.length; i++) {
      if (!list[i].multiple) list[i].multiple = true;
    }
  }

  function uploadNote(text) {
    if (!doc.body) return;
    let el = UPLOAD.note;
    if (!el || !el.isConnected) {
      el = doc.createElement('div');
      el.className = 'yts-upload-note';
      doc.body.appendChild(el);
      UPLOAD.note = el;
    }
    el.textContent = text;
    el.classList.add('is-on');
    clearTimeout(UPLOAD.noteTimer);
    UPLOAD.noteTimer = setTimeout(() => { el.classList.remove('is-on'); }, 7000);
  }

  // 等平台把当前这个文件传完：面板被关掉（成功）或 input 从 disabled 变回可用（失败）
  async function uploadSettle(input, timeout) {
    const t0 = Date.now();
    let sawBusy = false;
    while (Date.now() - t0 < timeout) {
      if (!input.isConnected) return 'closed';
      if (input.disabled) sawBusy = true;
      else if (sawBusy) return 'idle';
      await uploadWait(120);
    }
    return 'timeout';
  }

  // 上传面板被平台关掉了：重新点开「添加附件」，等新的 input 出来
  async function uploadReopen(sel) {
    const add = doc.querySelector('button.student-achievement-file--add');
    if (!add) return null;
    try { add.click(); } catch (e) { return null; }
    for (let i = 0; i < 40; i++) {
      const inp = doc.querySelector(sel || UPLOAD_INPUT);
      if (inp) return inp;
      await uploadWait(100);
    }
    return null;
  }

  // 平台当前挂在作业上的成果文件数（编辑态的文件卡片，「添加附件」那张不算）
  function uploadAttached() {
    let n = 0;
    const list = doc.querySelectorAll('.student-achievement-file');
    for (let i = 0; i < list.length; i++) {
      if (!list[i].classList.contains('student-achievement-file--add')) n++;
    }
    return n;
  }

  // 面板关掉后 React 还要再提交一次渲染，等文件卡片真的多出来
  async function uploadAttachedWait(expect, timeout) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (uploadAttached() >= expect) return true;
      await uploadWait(120);
    }
    return false;
  }

  async function uploadBatch(files, sel) {
    const q = sel || UPLOAD_INPUT;
    let inp = doc.querySelector(q);
    let done = 0;
    for (let i = 0; i < files.length; i++) {
      if (!inp || !inp.isConnected) {
        inp = await uploadReopen(q);
        if (!inp) break;
      }
      const dt = new DataTransfer();
      dt.items.add(files[i]);
      try { inp.value = ''; } catch (e) { /* 忽略 */ }
      inp.files = dt.files;
      uploadDispatching = true;
      try { inp.dispatchEvent(new Event('change', { bubbles: true })); }
      finally { uploadDispatching = false; }
      // 只有面板被平台关掉（onCompleted）才算这个文件传上去了；
      // input 从 disabled 变回可用是失败、超时是未知，两种都不计数
      if (await uploadSettle(inp, 180000) === 'closed') done++;
    }
    return done;
  }

  async function uploadDrain() {
    UPLOAD.running = true;
    try {
      while (UPLOAD.queue.length) {
        const files = UPLOAD.queue.shift();
        const done = await uploadBatch(files);
        if (done < files.length) {
          uploadNote('还有 ' + (files.length - done) + ' 个文件没能传上去，请再选一次。');
        }
      }
    } finally {
      UPLOAD.running = false;
    }
  }

  function uploadEnqueue(files) {
    UPLOAD.queue.push(files);
    if (!UPLOAD.running) uploadDrain();
  }

  doc.addEventListener('change', (e) => {
    if (!state.enabled || uploadDispatching) return;
    const t = e.target;
    if (!t || t.tagName !== 'INPUT' || t.type !== 'file') return;
    if (!t.matches || !t.matches(UPLOAD_INPUT)) return;
    const files = t.files ? Array.from(t.files) : [];
    if (!files.length) return;
    // 上一批还在传：平台自己的 upload 有互斥锁，放过去会被静默丢掉，先排队
    if (!UPLOAD.running && files.length < 2) return;   // 单选：照常走平台自己的流程
    e.stopPropagation();
    e.preventDefault();
    uploadEnqueue(files);
  }, true);

  /* =====================================================================
   * 任务详情页：两个开关
   * ---------------------------------------------------------------------
   * 1) 「所有任务都可标记为已交」（state.markAll）
   *    平台只在「未交 + 不要求附件」时给「Mark as Submitted」按钮；要求附件的任务
   *    直接进上传面板，按钮根本不存在（taskRubric.js 里写死 needEnclosure ? null）。
   *    这里补一个自己的按钮，走平台同一个接口 /api/users/taskPublish/status（status=4），
   *    成功后清掉草稿再刷新页面。学生端没有撤回接口，所以这是单向的。
   * 2) 剪贴板粘贴文件（state.pasteSubmit 决定传完是否直接提交）
   *    把剪贴板里的文件喂给平台自己的上传 input（一次一个，沿用上面那条多选通道），
   *    传完点平台自己的提交按钮 —— 提交逻辑还是平台的，不自己拼提交接口。
   * ===================================================================== */
  const PASTE_INPUT = '.student-achievement__upload-types label[data-kind="file"] input[type="file"]';
  const mark = { info: null, uid: '', busy: false, armAt: 0, armPub: '', armTimer: 0 };
  const paste = { busy: false };

  function markOnData(payload) {
    let c = null;
    try {
      const j = JSON.parse(payload && payload.body ? payload.body : '');
      c = j && j.content;
    } catch (e) {
      c = null;
    }
    if (!c) return;
    mark.info = {
      pub: c.taskPublishId,
      taskId: c.taskId,
      dist: c.distributionType,
      status: c.achievementStatus,
      relId: c.taskUserRelationId,
    };
    schedule();
  }

  // 平台自己的「Mark as Submitted」在不在
  function platformMarkBtn() {
    const list = doc.querySelectorAll('.student-achievement__upload-entry button');
    for (let i = 0; i < list.length; i++) {
      const t = (list[i].textContent || '').trim();
      if (/mark as submitted|标记为已交|标记已交/i.test(t)) return list[i];
    }
    return null;
  }

  function markRemove() {
    const els = doc.querySelectorAll('.yts-mark-bar');
    for (let i = 0; i < els.length; i++) els[i].remove();
  }

  function markEnsure() {
    if (!state.enabled || !state.markAll || routeOf() !== 'detail' || !doc.body) {
      markRemove();
      return;
    }
    const info = mark.info;
    const m = /\/classroom\/student\/tasks\/(\d+)/.exec(location.pathname || '');
    const pub = m ? m[1] : '';
    // 只管「还没交」的任务；平台自己已经给了按钮的不重复加；换了任务（客户端跳转）先撤掉
    if (!info || !info.taskId || (pub && String(info.pub) !== pub) || Number(info.status) !== 1 || platformMarkBtn()) {
      markRemove();
      return;
    }
    const host = doc.querySelector('.student-achievement__scroll-content') || doc.querySelector('.student-achievement');
    const anchor = doc.querySelector('.student-achievement__result');
    if (!host || !anchor) {
      markRemove();
      return;
    }
    let bar = doc.querySelector('.yts-mark-bar');
    if (!bar) {
      bar = doc.createElement('div');
      bar.className = 'yts-mark-bar';
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'yts-mark-btn';
      btn.textContent = '标记为已交';
      btn.addEventListener('click', () => { markClick(btn); });
      bar.appendChild(btn);
      const tip = doc.createElement('span');
      tip.className = 'yts-mark-tip';
      tip.textContent = '插件加的按钮 · 标记之后学生端撤不回来';
      bar.appendChild(tip);
    }
    if (bar.parentNode !== host || bar.previousElementSibling !== anchor) {
      host.insertBefore(bar, anchor.nextSibling);
    }
  }

  function markUid() {
    if (mark.uid) return Promise.resolve(mark.uid);
    return fetch('/api/currentUser', { credentials: 'include' })
      .then((r) => r.json())
      .then((j) => {
        const uid = j && j.content && j.content.userId;
        if (!uid) throw new Error('没读到当前账号');
        mark.uid = uid;
        return uid;
      });
  }

  // 标记之后撤不回来，所以要点两次：第一次只是问一句，6 秒内再点才真的提交。
  // 两次之间至少隔 0.6 秒，手快双击不算确认；换了任务也要重新问。
  function markClick(btn) {
    if (mark.busy) return;
    const now = Date.now();
    const pub = mark.info ? String(mark.info.pub) : '';
    const armed = mark.armAt && mark.armPub === pub && now - mark.armAt < 6000;
    if (armed && now - mark.armAt < 600) return;
    clearTimeout(mark.armTimer);
    if (armed) {
      markDisarm(btn);
      markRun(btn);
      return;
    }
    mark.armAt = now;
    mark.armPub = pub;
    btn.classList.add('is-armed');
    btn.textContent = '确认标记？再点一次';
    mark.armTimer = setTimeout(() => { markDisarm(btn); }, 6000);
  }

  function markDisarm(btn) {
    mark.armAt = 0;
    mark.armPub = '';
    btn.classList.remove('is-armed');
    btn.textContent = '标记为已交';
  }

  function markRun(btn) {
    const info = mark.info;
    if (mark.busy) return;
    if (!info || !info.taskId) {
      uploadNote('没读到任务信息，刷新页面再试一次。');
      return;
    }
    mark.busy = true;
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = '正在标记…';
    const post = (url, body) =>
      fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }).then((r) => r.json());
    markUid()
      .then((uid) => {
        if (Number(info.dist) !== 2) return { teamIds: null, userIds: [uid] };
        return fetch('/api/task/studentGrouping?taskPublishId=' + info.pub, { credentials: 'include' })
          .then((r) => r.json())
          .then((g) => {
            const tid = g && g.content && g.content.teamId;
            if (!tid) throw new Error('这是分组任务，你还没被分到组');
            return { teamIds: [tid], userIds: null };
          });
      })
      .then((who) =>
        post('/api/users/taskPublish/status', {
          status: 4,
          taskId: info.taskId,
          teamIds: who.teamIds,
          userIds: who.userIds,
        })
      )
      .then((j) => {
        const ok = j && (j.status === true || Number(j.code) === 0);
        if (!ok) throw new Error((j && j.message) || '接口没有接受这次标记');
        if (!info.relId) return null;
        return post('/api/student/clearAchievementDrafts', { taskUserRelationId: info.relId }).catch(() => null);
      })
      .then(() => {
        uploadNote('已标记为已交，正在刷新页面…');
        setTimeout(() => {
          try { location.reload(); } catch (e) { /* 忽略 */ }
        }, 800);
      })
      .catch((e) => {
        mark.busy = false;
        btn.disabled = false;
        btn.textContent = old;
        uploadNote('标记失败：' + (e && e.message ? e.message : '未知错误'));
      });
  }

  /* ---------- 剪贴板粘贴文件 ---------- */
  function pasteFiles(dt) {
    let list = [];
    try { list = Array.from(dt.files || []); } catch (e) { list = []; }
    if (!list.length) {
      try {
        const items = Array.from(dt.items || []);
        for (let i = 0; i < items.length; i++) {
          if (items[i].kind !== 'file') continue;
          const f = items[i].getAsFile();
          if (f) list.push(f);
        }
      } catch (e) { /* 忽略 */ }
    }
    return list;
  }

  // 上传面板没开就先点开：未交任务是「Upload Work」，已经传过文件的任务是「Add More」
  async function pasteOpen() {
    let inp = doc.querySelector(PASTE_INPUT);
    if (inp) return inp;
    const entry = doc.querySelector('.student-achievement__upload-entry button');
    const add = doc.querySelector('button.student-achievement-file--add');
    const btn = entry || add;
    if (!btn) return null;
    try { btn.click(); } catch (e) { return null; }
    for (let i = 0; i < 60; i++) {
      inp = doc.querySelector(PASTE_INPUT);
      if (inp) return inp;
      await uploadWait(100);
    }
    return null;
  }

  // 传完点平台自己的提交按钮（editing + 文件视图里那个 primary 按钮）
  // expect：点提交之前平台上至少要有这么多文件。少一张就说明上传没成功 ——
  // 这时候点提交，对不要求附件的任务等于把作业标成「已交、无附件」，学生端撤不回来，所以宁可不点。
  async function pasteSubmit(expect) {
    for (let i = 0; i < 100; i++) {
      const box = doc.querySelector('.student-achievement__result--editing .student-achievement__edit-actions');
      const btn = box ? box.querySelector('button.ant-btn-primary') : null;
      if (btn && !btn.disabled) {
        if (expect > 0 && uploadAttached() < expect) {
          uploadNote('文件没能传上去，没有点提交，请再粘贴一次。');
          return false;
        }
        try { btn.click(); } catch (e) { /* 忽略 */ }
        uploadNote('已粘贴并提交。');
        return true;
      }
      await uploadWait(100);
    }
    uploadNote('文件已经传好，但没等到提交按钮，请自己点一下提交。');
    return false;
  }

  async function pasteRun(files) {
    if (paste.busy || UPLOAD.running || UPLOAD.queue.length) {
      uploadNote('还有文件在传，等它传完再粘贴。');
      return;
    }
    paste.busy = true;
    try {
      const before = uploadAttached();
      const inp = await pasteOpen();
      if (!inp) {
        uploadNote('这个任务现在不能传附件（已交、已归档或不可编辑）。');
        return;
      }
      await uploadBatch(files, PASTE_INPUT);
      // 以平台的文件卡片为准：面板被关掉只说明平台结束了这次上传，文件不一定真的挂上了
      const ok = await uploadAttachedWait(before + files.length, 4000);
      const landed = Math.max(0, uploadAttached() - before);
      if (!ok || landed < files.length) {
        uploadNote('还有 ' + (files.length - landed) + ' 个文件没能传上去，请再粘贴一次。');
        return;
      }
      if (!state.pasteSubmit) {
        uploadNote('已上传 ' + landed + ' 个文件，点提交按钮完成提交。');
        return;
      }
      await pasteSubmit(before + files.length);
    } finally {
      paste.busy = false;
    }
  }

  doc.addEventListener('paste', (e) => {
    if (!state.enabled || routeOf() !== 'detail') return;
    const dt = e.clipboardData;
    if (!dt) return;
    const files = pasteFiles(dt);
    if (!files.length) return;
    // 输入框里的粘贴照常走（评论框、在线文档编辑器）
    const t = e.target;
    if (t && t.closest && t.closest('input,textarea,[contenteditable="true"],[contenteditable=""]')) return;
    e.preventDefault();
    e.stopPropagation();
    pasteRun(files);
  }, true);

  /* =====================================================================
   * 问题反馈：点开先选「云谷课堂」还是「美化插件」
   * ===================================================================== */
  const FB = { menu: null };
  const FEEDBACK_MAIL = 'raymond.dengruihan@yungu.org';

  function fbClose() {
    if (FB.menu) { FB.menu.remove(); FB.menu = null; }
  }

  function fbOpenMail() {
    const subject = encodeURIComponent('云谷课堂美化插件 · 问题反馈');
    const body = encodeURIComponent('页面：' + location.href + '\n\n问题描述：\n');
    const a = doc.createElement('a');
    a.href = 'mailto:' + FEEDBACK_MAIL + '?subject=' + subject + '&body=' + body;
    a.style.display = 'none';
    (doc.body || doc.documentElement).appendChild(a);
    a.click();
    setTimeout(() => { if (a.parentNode) a.parentNode.removeChild(a); }, 2000);
  }

  // 平台反馈页的 route 参数：只有少数板块有专属值，其余一律 task（与平台自身行为一致）
  function fbRouteParam() {
    const h = location.hash || '';
    if (/^#\/(taskCalendar|calendar|schoolcalendar)(\?|$)/.test(h)) return 'calendar';
    if (/^#\/student\/course/.test(h)) return 'course';
    if (/^#\/archives/.test(h)) return 'archives';
    return 'task';
  }

  // 平台按钮绑的是 React 的合成事件，合成 click() 触发不了，所以这里自己拼链接开新标签
  function fbOpenPlatform() {
    const a = doc.createElement('a');
    a.href = 'https://leave.yungu.org/feedBack#/?url=' + location.href + '&&route=' + fbRouteParam();
    a.target = '_blank';
    a.rel = 'noopener';
    a.style.display = 'none';
    (doc.body || doc.documentElement).appendChild(a);
    a.click();
    setTimeout(() => { if (a.parentNode) a.parentNode.removeChild(a); }, 2000);
  }

  function fbToggle(btn) {
    if (FB.menu && FB.menu.isConnected) { fbClose(); return; }
    const wrap = doc.createElement('div');
    wrap.className = 'yts-menu-wrap';
    const menu = doc.createElement('div');
    menu.className = 'yts-fb-menu';
    [['platform', '云谷课堂问题反馈'], ['plugin', '美化插件问题反馈']].forEach(([key, label]) => {
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'yts-fb-item';
      b.textContent = label;
      b.addEventListener('click', () => {
        fbClose();
        if (key === 'plugin') fbOpenMail(); else fbOpenPlatform();
      });
      menu.appendChild(b);
    });
    wrap.appendChild(menu);
    doc.body.appendChild(wrap);
    const r = btn.getBoundingClientRect();
    const w = wrap.offsetWidth || 190;
    wrap.style.left = Math.max(8, Math.round(r.right - w)) + 'px';
    wrap.style.top = Math.round(r.bottom + 8) + 'px';
    FB.menu = wrap;
  }

  function fbEnsure() {
    if (!isTop || !doc.body) return;
    const btn = doc.querySelector('[class*="publicService_feedbackBtn"]');
    if (!btn || btn.dataset.ytsFb) return;
    btn.dataset.ytsFb = '1';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      fbToggle(btn);
    }, true);
  }

  // 两个菜单都在点外面时收起
  doc.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    if (SCHED.menu && SCHED.menu.isConnected && !SCHED.menu.contains(t) && !t.closest('.yts-export-btn')) schedCloseMenu();
    if (FB.menu && FB.menu.isConnected && !FB.menu.contains(t) && !t.closest('[class*="publicService_feedbackBtn"]')) fbClose();
  }, true);

  /* =====================================================================
   * 深色模式巡检：把还停在浅色配色的文字 / 图标标出来，交给 CSS 统一改色
   * ===================================================================== */
  const ink = { at: 0 };

  function lumOf(str) {
    const m = /rgba?\(([^)]+)\)/.exec(str || '');
    if (!m) return null;
    const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    if (p.length < 3 || p.some((v) => !Number.isFinite(v))) return null;
    const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(p[0]) + 0.7152 * f(p[1]) + 0.0722 * f(p[2]);
  }

  // 往上找第一个不透明的底色；碰到图片底就放弃判断（宁可漏掉也不误改）
  function inkBgLum(el) {
    let n = el;
    while (n && n !== doc.documentElement) {
      const s = getComputedStyle(n);
      const bi = s.backgroundImage;
      if (bi && bi !== 'none' && /url\(/.test(bi)) return null;
      if (s.backgroundColor && !/rgba\(0, 0, 0, 0\)|transparent/.test(s.backgroundColor)) return lumOf(s.backgroundColor);
      if (bi && bi !== 'none') {
        const m = /rgba?\([^)]+\)/.exec(bi);
        if (m) return lumOf(m[0]);
      }
      n = n.parentElement;
    }
    return lumOf(getComputedStyle(doc.body).backgroundColor);
  }

  function inkScan() {
    if (!state.enabled || !state.dark || !doc.body) return;
    const all = doc.body.querySelectorAll('*');
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (el.hasAttribute('data-yts-dim')) continue;
      if (el.closest && el.closest('[class*="yts-"]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < 0.2) continue;
      const tag = el.tagName.toLowerCase();
      let bad = false;
      if (tag === 'svg' || tag === 'path' || tag === 'use' || tag === 'rect' || tag === 'circle' || tag === 'polygon') {
        const fl = lumOf(s.fill);
        bad = fl !== null && fl < 0.25;
      } else {
        let hasText = false;
        for (let k = 0; k < el.childNodes.length; k++) {
          const nd = el.childNodes[k];
          if (nd.nodeType === 3 && nd.textContent.trim()) { hasText = true; break; }
        }
        if (hasText) { const cl = lumOf(s.color); bad = cl !== null && cl < 0.25; }
      }
      if (!bad) continue;
      const bg = inkBgLum(el);
      if (bg === null || bg > 0.2) continue;
      el.setAttribute('data-yts-dim', '1');
    }
  }

  function inkEnsure() {
    if (!state.enabled || !state.dark) return;
    const now = Date.now();
    if (now - ink.at < 2500) return;
    ink.at = now;
    inkScan();
  }

  /* =====================================================================
   * 动效（v2.2）
   * ---------------------------------------------------------------------
   * 档位挂在 <html data-yts-motion> 上：full 完整 / lite 精简（只留淡变）/ off 关闭；
   * 系统开了「减少动态效果」时按 lite 处理。
   * 所有动画都只是视觉层：不拦截点击；内容迟迟不来时有硬上限，不会把页面一直藏着。
   * ===================================================================== */

  /* ---------- 档位 ---------- */
  const MOTIONS = [
    { key: 'full', label: '完整' },
    { key: 'lite', label: '精简' },
    { key: 'off', label: '关闭' },
  ];
  const reduceMq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function reducedMotion() {
    return !!(reduceMq && reduceMq.matches);
  }

  function motionLevel() {
    if (!state.enabled || state.motion === 'off') return 'off';
    if (state.motion === 'lite' || reducedMotion()) return 'lite';
    return 'full';
  }

  function motionFull() {
    return motionLevel() === 'full';
  }

  function restartAnim(el, cls) {
    el.classList.remove(cls);
    void el.offsetWidth; // 强制重排，动画才会重新开始
    el.classList.add(cls);
  }

  // 页面上还有没有正在转的加载态（骨架屏 / spinner / loading 占位）
  function hasLoading(el) {
    if (!el || !el.querySelectorAll) return false;
    const list = el.querySelectorAll('.ant-spin-spinning, [class*="skeleton"], [class*="Skeleton"], [class*="_loading"], [class*="classmode-loading"]');
    for (let i = 0; i < list.length; i++) {
      if (list[i].getClientRects().length) return true;
    }
    return false;
  }

  /* ---------- 骨架屏微光 ---------- */
  const SHIMMER_SEL = '.ant-skeleton-title, .ant-skeleton-paragraph > li, .ant-skeleton-avatar, .ant-skeleton-button, .ant-skeleton-input, .ant-skeleton-image, [class*="skeleton"], [class*="Skeleton"]';

  function markShimmers() {
    if (!doc.body) return;
    const list = doc.body.querySelectorAll(SHIMMER_SEL);
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      const on = el.children.length === 0 && el.getClientRects().length > 0;
      if (on !== el.classList.contains('yts-shimmer')) el.classList.toggle('yts-shimmer', on);
    }
  }

  /* ---------- 侧栏 / 二级栏：选中底 ---------- */
  // 选中底（.yts-nav-slider）是插件自己插进去的节点，位置跟着「当前选中项的盒子」走；
  // 选中项换了，它就滑过去。
  const sliders = new Map();
  const SLIDERS = [
    {
      host: '[class*="PcParentStudentLayout_primaryNav-"]',
      list: '[class*="PcParentStudentLayout_primaryNavList-"]',
      active: '[class*="PcParentStudentLayout_navButtonActive-"]',
      axis: 'y',
    },
    {
      host: '[class*="PcParentStudentLayout_utilityNav-"]',
      list: '[class*="PcParentStudentLayout_utilityNavList-"]',
      active: '[class*="PcParentStudentLayout_navButtonActive-"]',
      axis: 'y',
    },
    {
      host: '[class*="PcParentStudentLayout_secondaryBarInner-"]:not(.yts-bar-ghost *)',
      list: '[class*="PcParentStudentLayout_secondaryMenuList-"]',
      active: '[class*="PcParentStudentLayout_secondaryMenuItemActive-"]',
      axis: 'x',
    },
  ];

  function boxOf(host, el) {
    const h = host.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left - h.left - host.clientLeft + host.scrollLeft),
      y: Math.round(r.top - h.top - host.clientTop + host.scrollTop),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  }

  function placeBox(el, b) {
    el.style.width = b.w + 'px';
    el.style.height = b.h + 'px';
    el.style.transform = 'translate(' + b.x + 'px,' + b.y + 'px)';
  }

  function syncSlider(cfg) {
    const host = doc.querySelector(cfg.host);
    if (!host) return;
    const list = host.querySelector(cfg.list);
    if (!list) return;
    let rec = sliders.get(host);
    if (!rec || !rec.slider.isConnected) {
      const slider = doc.createElement('div');
      slider.className = 'yts-nav-slider is-init';
      slider.setAttribute('aria-hidden', 'true');
      host.appendChild(slider);
      rec = { slider: slider, key: '', sig: '', box: '', ready: false, timer: 0 };
      sliders.set(host, rec);
    }
    const buttons = list.querySelectorAll('button');
    const act = list.querySelector(cfg.active);
    const sig = Array.prototype.map.call(buttons, (b) => (b.textContent || '').trim()).join('|');
    const swapped = rec.sig !== '' && rec.sig !== sig; // 整组菜单换掉了（换了板块）
    rec.sig = sig;
    if (!act || !act.getClientRects().length) {
      rec.key = '';
      rec.box = '';
      rec.slider.classList.remove('is-in');
      return;
    }
    const key = Array.prototype.indexOf.call(buttons, act) + ':' + (act.textContent || '').trim();
    const box = boxOf(host, act);
    const boxKey = box.x + ',' + box.y + ',' + box.w + ',' + box.h;
    if (key === rec.key) {
      if (boxKey !== rec.box) {
        // 选中项没换，但它的盒子变了（窗口缩放 / 侧栏变宽 / 条目被压矮）：原地重排，不播滑动
        rec.box = boxKey;
        rec.slider.classList.add('is-init');
        placeBox(rec.slider, box);
        clearTimeout(rec.timer);
        const s = rec.slider;
        rec.timer = setTimeout(() => s.classList.remove('is-init'), 80);
      }
      return;
    }
    const first = !rec.ready || swapped;
    rec.key = key;
    rec.box = boxKey;
    rec.ready = true;
    placeBox(rec.slider, box);
    if (first) {
      // 第一次出现 / 整组菜单换掉了：原地淡入，不滑
      rec.slider.classList.add('is-init');
      rec.slider.classList.remove('is-in');
      const show = () => { rec.slider.classList.remove('is-init'); rec.slider.classList.add('is-in'); };
      requestAnimationFrame(() => requestAnimationFrame(show));
      setTimeout(show, 140);
    } else {
      rec.slider.classList.remove('is-init');
      rec.slider.classList.add('is-in');
    }
    if (swapped) restartAnim(list, 'yts-swap-in');
  }

  /* 二级栏只有综合评价 / 未来规划 / 评估练习有。在它们之间切换时，平台会把它拆掉、隔几帧再装一条新的，
   * 下面的内容就跟着上下跳。点下去时先占住它的高度，盖一份旧的在原位；新的一装上就原地换过去。 */
  const BAR_ROUTES = ['behavior', 'academic', 'assessment', 'future', 'tests'];
  const bar2 = { ghost: null, timer: 0 };

  function bar2El() {
    return doc.querySelector('[class*="PcParentStudentLayout_main-"] > [class*="PcParentStudentLayout_secondaryBar-"]');
  }

  function bar2Hold() {
    const b = bar2El();
    if (!b || b.offsetHeight < 20) return;
    bar2Free(true);
    const r = b.getBoundingClientRect();
    const g = b.cloneNode(true);
    g.classList.add('yts-bar-ghost');
    g.classList.remove('yts-bar-in');
    g.setAttribute('aria-hidden', 'true');
    g.inert = true;
    g.style.cssText = 'left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
    doc.body.appendChild(g);
    bar2.ghost = g;
    root.style.setProperty('--yts-bar-h', r.height + 'px');
    root.classList.add('yts-bar-hold');
    clearTimeout(bar2.timer);
    bar2.timer = setTimeout(() => bar2Free(false), 700);
  }

  function bar2Free(now) {
    clearTimeout(bar2.timer);
    if (root) root.classList.remove('yts-bar-hold');
    const g = bar2.ghost;
    bar2.ghost = null;
    if (!g) return;
    if (now || !g.animate || motionLevel() === 'off') { g.remove(); return; }
    g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: 'ease', fill: 'forwards' });
    setTimeout(() => g.remove(), 190);
  }

  // 在 MutationObserver 里直接调：赶在这一帧画出来之前把新的二级栏摆好
  function bar2Scan() {
    const b = bar2El();
    if (!b || b.dataset.ytsSeen) return;
    b.dataset.ytsSeen = '1';
    if (!bar2.ghost) restartAnim(b, 'yts-bar-in');
    syncSlider(SLIDERS[2]);
    bar2Free(false);
    stageSync();
  }

  function syncSliders() {
    if (!isTop || !doc.body) return;
    for (let i = 0; i < SLIDERS.length; i++) syncSlider(SLIDERS[i]);
  }

  /* ---------- 页面切换：不露加载过程 ---------- */
  // 平台切板块时先把旧内容整个卸掉，再从头加载新的：学习 / 任务 / 日程 / 评估练习是 iframe，
  // 每次进入都整页重载；其余板块要等接口。中间那段空白和骨架屏就是「不流畅」的来源。
  // 这里在内容区上面盖一层舞台（.yts-stage），切换全部在舞台上完成：
  //   · iframe 板块：加载好的 iframe 留在舞台里不销毁，下次进入直接亮出来；常用的几个空闲时
  //     先备好。平台自己新建的那个 iframe 用不上，置空，不会多加载一遍。
  //   · 其余板块：离开时留一份画面，再进入先显示它，真内容就绪后原位换上。
  //   · 都没有（本次打开后第一次进）：短暂显示占位块，就绪后换上。
  // 旧内容在平台卸载之前就抢下来，才有东西可以淡出。
  const page = { on: false, boot: false, t0: 0, timer: 0, lastMut: 0, key: '', dir: 1, first: false };
  const flow = {
    stage: null,
    frames: [], // { el, src, ready, touched, at }
    active: null, // 正在显示的那个 frames 成员
    out: null, // 平台卸载前抢下来的旧画面
    outAt: 0,
    snaps: new Map(), // 板块 key → 画面
    cover: null, // 真内容就绪前盖在上面的东西（画面或占位块）
    native: null, // 平台自己的 iframe
    nativeSrc: '',
    warming: null,
    warmQ: [],
    ro: null,
  };
  const frameInfo = new WeakMap(); // 平台自己的 iframe → { ready, touched }
  const FRAMES_KEY = 'yts-frames';
  const KEEP_MAX = 6;
  const STALE = 90000; // 留着的 iframe 超过这么久，亮出来的同时在后面换一份新的
  const COVER_CAP = 8000;
  // 空闲时先备好的板块。地址以平台实际用的为准（learnFrame 会记下来），对不上就不用
  const WARM = {
    '#/task': { src: '/umiTask#/task', inset: [0, 0, 0, 0] },
    '#/student/course': { src: '/classroom/student/course', inset: [0, 0, 0, 0] },
    '#/calendar': { src: '/newSchoolCalendar/#/index', inset: [0, 0, 0, 0] },
    '#/mistakesCollection': { src: '/exam#/mistakesCollection/true', inset: [8, 2, 8, 1] },
  };
  let frameMap = null;

  function contentEl() {
    return doc.querySelector('[class*="PcParentStudentLayout_content-"]:not(.yts-ghost)');
  }

  function pageKey() {
    return (location.hash || '#/').split('?')[0];
  }

  function absUrl(u) {
    try { return new URL(u, location.href).href; } catch (e) { return ''; }
  }

  function frames() {
    if (frameMap) return frameMap;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(FRAMES_KEY) || 'null'); } catch (e) { saved = null; }
    frameMap = Object.assign({}, WARM);
    // 只认本站的路径，存坏了的不要
    Object.keys(WARM).forEach((k) => {
      const v = saved && saved[k];
      if (v && typeof v.src === 'string' && /^\/[^/]/.test(v.src) && Array.isArray(v.inset) && v.inset.length === 4) frameMap[k] = v;
    });
    return frameMap;
  }

  function learnFrame(key, src, el) {
    const main = contentEl();
    if (!main || !key) return;
    const m = main.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const inset = [r.left - m.left, r.top - m.top, m.right - r.right, m.bottom - r.bottom].map((n) => Math.max(0, Math.round(n)));
    const u = new URL(src);
    const val = { src: u.origin === location.origin ? u.pathname + u.search + u.hash : src, inset: inset };
    const old = frames()[key];
    if (old && old.src === val.src && old.inset.join() === inset.join()) return;
    frameMap[key] = val;
    if (!WARM[key]) return;
    const save = {};
    Object.keys(WARM).forEach((k) => { save[k] = frameMap[k]; });
    try { localStorage.setItem(FRAMES_KEY, JSON.stringify(save)); } catch (e) { /* 隐私模式下忽略 */ }
  }

  /* 舞台：盖在内容区正上方，跟着它的位置走 */
  function stageEl() {
    if (flow.stage && flow.stage.isConnected) return flow.stage;
    const s = doc.createElement('div');
    s.className = 'yts-stage';
    doc.body.appendChild(s);
    flow.stage = s;
    stageSync();
    return s;
  }

  function stageSync() {
    const main = contentEl();
    if (!flow.stage || !main) return;
    const r = main.getBoundingClientRect();
    const sig = [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10).join();
    if (flow.stage.dataset.sig !== sig) {
      flow.stage.dataset.sig = sig;
      const st = flow.stage.style;
      // 舞台上下挪了：正在退场的那份留在原处，不跟着跳
      const dy = (parseFloat(st.top) || r.top) - r.top;
      if (dy) {
        flow.stage.querySelectorAll(':scope > [data-yts-out]').forEach((n) => {
          n.style.translate = '0 ' + ((parseFloat((n.style.translate || '0 0').split(' ')[1]) || 0) + dy) + 'px';
        });
      }
      st.left = r.left + 'px';
      st.top = r.top + 'px';
      st.width = r.width + 'px';
      st.height = r.height + 'px';
    }
    if (flow.ro && flow.ro.target !== main) { flow.ro.disconnect(); flow.ro = null; }
    if (!flow.ro && typeof ResizeObserver === 'function') {
      flow.ro = new ResizeObserver(() => requestAnimationFrame(stageSync));
      flow.ro.target = main;
      flow.ro.observe(main);
    }
  }

  // 二级栏出现 / 收起时内容区在动，这段时间逐帧跟
  function stageFollow(ms) {
    const until = performance.now() + ms;
    const step = () => {
      stageSync();
      if (performance.now() < until) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';

  // 进场 / 离场。方向跟着侧栏走：往下切，新内容从下面上来；往上切，从上面下来
  /* 祖先一带 transform，里面 position: fixed 的东西就改成相对它定位，动画开始和结束时各跳一次。
   * 里面有这种东西的，只淡入淡出，不挪位置 */
  function hasFixed(el) {
    if (el.tagName === 'IFRAME' || el.classList.contains('yts-ghost')) return false;
    const list = el.getElementsByTagName('*');
    for (let i = 0; i < list.length && i < 3000; i++) {
      if (getComputedStyle(list[i]).position === 'fixed') return true;
    }
    return false;
  }

  function playIn(el) {
    const lv = motionLevel();
    if (lv === 'off' || !el.animate) return;
    const y = lv === 'lite' || hasFixed(el) ? 0 : page.dir * 14;
    el.animate(
      [{ opacity: 0, transform: 'translateY(' + y + 'px)' }, { opacity: 1, transform: 'none' }],
      { duration: 320, delay: 40, easing: EASE_OUT, fill: 'backwards' }
    );
  }

  function playOut(el, done, soft) {
    const lv = motionLevel();
    if (lv === 'off' || !el.animate) { done(); return; }
    const y = lv === 'lite' || soft ? 0 : page.dir * -8;
    const a = el.animate(
      [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(' + y + 'px)' }],
      { duration: soft ? 200 : 130, easing: soft ? 'ease' : 'ease-in', fill: 'forwards' }
    );
    el.dataset.ytsOut = '1';
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      delete el.dataset.ytsOut;
      el.style.translate = '';
      done();
      a.cancel();
    };
    a.onfinish = end;
    setTimeout(end, soft ? 260 : 190); // 标签页切到后台时 onfinish 会迟到
  }

  /* 画面：把内容区整个复制一份（canvas 的像素要另外拷） */
  function takeSnap() {
    const main = contentEl();
    if (!main || !main.firstElementChild || root.classList.contains('yts-page-pending')) return null;
    if (main.querySelector('iframe')) return null; // 里面的内容复制不出来
    if (main.getElementsByTagName('*').length > 9000) return null;
    const g = main.cloneNode(true);
    const a = main.querySelectorAll('canvas');
    const b = g.querySelectorAll('canvas');
    for (let i = 0; i < a.length; i++) {
      try { b[i].getContext('2d').drawImage(a[i], 0, 0); } catch (e) { /* 空画布 */ }
    }
    g.querySelectorAll('video, audio').forEach((n) => n.remove());
    g.classList.add('yts-ghost');
    g.setAttribute('aria-hidden', 'true');
    g.inert = true;
    // 滚动位置不会跟着复制，插进文档之后再还原
    const from = main.getElementsByTagName('*');
    const to = g.getElementsByTagName('*');
    g.__ytsScroll = [];
    if (main.scrollTop) g.__ytsScroll.push([g, main.scrollTop]);
    if (from.length === to.length) {
      for (let i = 0; i < from.length; i++) {
        if (from[i].scrollTop) g.__ytsScroll.push([to[i], from[i].scrollTop]);
        if (getComputedStyle(from[i]).position === 'fixed') pinFixed(main, from[i], to[i]);
      }
    }
    return g;
  }

  // 目标页整页是 position: fixed。画面要带着动画挪动，里面的得改成跟着画面走
  function pinFixed(main, el, copy) {
    let cb = el.parentElement;
    while (cb && cb !== main) {
      const c = getComputedStyle(cb);
      if (c.position !== 'static' || c.transform !== 'none') break;
      cb = cb.parentElement;
    }
    if (!cb) return;
    const r = el.getBoundingClientRect();
    const b = cb.getBoundingClientRect();
    const set = (k, v) => copy.style.setProperty(k, v, 'important');
    set('position', 'absolute');
    set('left', r.left - b.left - cb.clientLeft + cb.scrollLeft + 'px');
    set('top', r.top - b.top - cb.clientTop + cb.scrollTop + 'px');
    set('right', 'auto');
    set('bottom', 'auto');
    set('width', r.width + 'px');
    set('height', r.height + 'px');
    set('margin', '0');
    set('box-sizing', 'border-box');
  }

  function placeSnap(g, keepScroll) {
    stageEl().appendChild(g);
    (g.__ytsScroll || []).forEach((p) => { p[0].scrollTop = keepScroll ? p[1] : 0; });
  }

  function saveSnap(key, g) {
    flow.snaps.delete(key);
    flow.snaps.set(key, g);
    if (flow.snaps.size > 8) flow.snaps.delete(flow.snaps.keys().next().value);
  }

  function skeletonEl() {
    const s = doc.createElement('div');
    s.className = 'yts-skel';
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = '<i class="h"></i><i class="r"></i><i class="r"></i><i class="r"></i><i class="r"></i><i class="r"></i>';
    return s;
  }

  function setCover(el) {
    dropCover(true);
    flow.cover = el;
  }

  function dropCover(now) {
    const c = flow.cover;
    flow.cover = null;
    if (!c) return;
    if (now) c.remove();
    else playOut(c, () => c.remove(), true);
  }

  /* 舞台里的 iframe */
  function infoOf(el) {
    let i = frameInfo.get(el);
    if (!i) { i = { ready: false, touched: false }; frameInfo.set(el, i); }
    return i;
  }

  function keepAdd(el, src, ready, touched, inset) {
    const rec = { el: el, src: src, ready: ready, touched: touched, at: Date.now() };
    el.classList.add('yts-kf');
    const i = inset || [0, 0, 0, 0];
    el.style.cssText = 'left:' + i[0] + 'px;top:' + i[1] + 'px;width:calc(100% - ' + (i[0] + i[2]) + 'px);height:calc(100% - ' + (i[1] + i[3]) + 'px)';
    flow.frames.push(rec);
    while (flow.frames.length > KEEP_MAX) {
      const old = flow.frames.find((f) => f !== flow.active && f !== rec);
      if (!old) break;
      keepDrop(old);
    }
    return rec;
  }

  function keepDrop(rec) {
    flow.frames = flow.frames.filter((f) => f !== rec);
    if (flow.active === rec) flow.active = null;
    if (flow.warming === rec) flow.warming = null;
    rec.el.remove();
  }

  function keepNew(src, inset) {
    const el = doc.createElement('iframe');
    el.setAttribute('allow', 'camera; microphone; fullscreen; clipboard-read; clipboard-write; autoplay');
    el.setAttribute('allowfullscreen', '');
    el.src = src;
    const rec = keepAdd(el, absUrl(src), false, false, inset);
    stageEl().appendChild(el);
    return rec;
  }

  function keepFind(src) {
    return flow.frames.find((f) => f.src === src && f.ready) || flow.frames.find((f) => f.src === src) || null;
  }

  function keepShow(rec) {
    flow.active = rec;
    rec.el.classList.add('is-on');
  }

  function keepHide(rec) {
    rec.el.classList.remove('is-on');
    if (flow.active === rec) flow.active = null;
  }

  // 用过的（换过页签、翻过页）下次进来应该是干净的，和平台一样：丢掉，空闲时重新备一份
  function keepRecycle(rec) {
    if (!rec.touched) return;
    const src = rec.src;
    keepDrop(rec);
    const key = Object.keys(frames()).find((k) => WARM[k] && absUrl(frames()[k].src) === src);
    if (key) warmLater([key], 1500);
  }

  // 亮出来的这份有点旧：后面悄悄加载一份新的，好了原位换上。用户已经动手了就不换
  // must：刚写过东西，正在换的那份可能还是旧的，丢掉重来
  function keepRefresh(rec, force, must) {
    if (!must && Date.now() - (rec.again || 0) < 8000) return; // 已经在换了
    if (rec.next && !rec.next.ready) keepDrop(rec.next);
    rec.again = Date.now();
    const fresh = keepNew(rec.src, null);
    rec.next = fresh;
    fresh.el.style.cssText = rec.el.style.cssText;
    fresh.onready = () => {
      rec.again = 0;
      if (flow.active !== rec || (rec.touched && !force)) { keepDrop(fresh); return; }
      keepHide(rec);
      keepShow(fresh);
      rec.el.classList.add('is-out');
      playOut(rec.el, () => keepDrop(rec), true);
    };
  }

  function warmLater(keys, wait) {
    keys.forEach((k) => { if (flow.warmQ.indexOf(k) < 0) flow.warmQ.push(k); });
    setTimeout(warmNext, wait);
  }

  function warmNext() {
    if (!isTop || !state.enabled || flow.warming || !flow.warmQ.length) return;
    if (doc.hidden || page.on || dv.el) { setTimeout(warmNext, 1500); return; }
    const c = navigator.connection;
    if (c && c.saveData) { flow.warmQ = []; return; }
    const key = flow.warmQ.shift();
    const conf = frames()[key];
    if (!conf || key === page.key || keepFind(absUrl(conf.src))) { warmNext(); return; }
    const go = () => {
      if (!state.enabled || flow.warming) return;
      const rec = keepNew(conf.src, conf.inset);
      flow.warming = rec;
      const next = () => {
        if (flow.warming !== rec) return;
        flow.warming = null;
        setTimeout(warmNext, 300);
      };
      rec.onready = next;
      setTimeout(next, 12000);
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 2500 });
    else setTimeout(go, 200);
  }

  /* 平台自己的 iframe 出现（或换了地址）：舞台上有现成的就把它置空，没有就等它 */
  function scanNative() {
    if (!isTop || !state.enabled) return;
    const main = contentEl();
    const n = main ? main.querySelector('iframe') : null;
    if (!n) { flow.native = null; flow.nativeSrc = ''; return; }
    const raw = n.getAttribute('src') || '';
    if (!raw || raw === 'about:blank') return;
    const src = absUrl(raw);
    if (n === flow.native && src === flow.nativeSrc) return;
    flow.native = n;
    flow.nativeSrc = src;
    if (!n.__ytsWatch) {
      n.__ytsWatch = true;
      // 「我的日程 / 校历」是同一个 iframe 换地址
      new MutationObserver(scanNative).observe(n, { attributes: true, attributeFilter: ['src'] });
    }
    if (page.first) { infoOf(n).ready = false; return; }
    const rec = keepFind(src);
    if (rec) {
      n.dataset.ytsIdle = src;
      n.src = 'about:blank';
      if (flow.active !== rec) {
        if (flow.active) keepHide(flow.active);
        enterFrame(rec);
      }
      return;
    }
    delete n.dataset.ytsIdle;
    infoOf(n).ready = false;
    if (flow.active) { keepHide(flow.active); setCoverSkel(0); pageWait(); }
  }

  function setCoverSkel(delay) {
    const s = skeletonEl();
    setCover(s);
    stageEl().appendChild(s);
    if (motionLevel() !== 'off') {
      s.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: delay, fill: 'backwards', easing: 'ease' });
    }
  }

  function pageWait() {
    page.on = true;
    page.t0 = Date.now();
    page.lastMut = page.t0;
    root.classList.add('yts-page-pending');
    if (!page.timer) page.timer = setInterval(pageCheck, 40);
  }

  function enterFrame(rec) {
    dropCover(true);
    keepShow(rec);
    playIn(rec.el);
    pageDone();
    if (Date.now() - rec.at > STALE) keepRefresh(rec, false);
  }

  // 点了侧栏 / 二级栏：抢在平台卸载旧内容之前（捕获阶段）把它留下来
  function navGrab(e) {
    if (!isTop || !state.enabled || !doc.body) return;
    const b = e.target && e.target.closest ? e.target.closest('button, a') : null;
    if (!b || !b.closest('[class*="PcParentStudentLayout_"]') || b.closest('[class*="PcParentStudentLayout_content-"]')) return;
    if (navAgain(b)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    if (motionLevel() === 'off') return;
    const y = b.getBoundingClientRect().top;
    const act = doc.querySelector('.yts-nav-slider.is-in');
    const side = !b.closest('[class*="secondaryBar-"]');
    bar2Hold();
    page.dir = side && act ? (y >= act.getBoundingClientRect().top - 4 ? 1 : -1) : 1;
    if (flow.active || (flow.out && Date.now() - flow.outAt < 300)) return;
    const main = contentEl();
    const n = main && main.querySelector('iframe');
    if (n) {
      const src = absUrl(n.getAttribute('src') || '');
      // moveBefore 能把 iframe 原样搬走而不重载（Chrome 133 起）；没有就只能让平台卸掉
      if (!infoOf(n).ready || !n.offsetWidth || typeof doc.body.moveBefore !== 'function') return;
      learnFrame(page.key, src, n);
      const conf = frames()[page.key];
      try {
        stageEl().moveBefore(n, null);
      } catch (err) { return; }
      const rec = keepAdd(n, src, true, infoOf(n).touched, conf ? conf.inset : null);
      rec.at = infoOf(n).at || rec.at;
      flow.native = null;
      flow.nativeSrc = '';
      keepShow(rec);
      return;
    }
    const g = takeSnap();
    if (!g) return;
    learnSize(page.key, g);
    placeSnap(g, true);
    flow.out = g;
    flow.outAt = Date.now();
    setTimeout(() => {
      // 点的是当前板块，什么都没换：撤掉
      if (flow.out === g) { flow.out = null; g.remove(); }
    }, 500);
  }

  // 平台先换好内容，hashchange 事件要晚几帧才到。等它的话，新板块会先按旧板块的样式画几帧再跳。
  // 所以内容一动就看一眼地址，赶在画出来之前把板块换过去
  function navSync() {
    if (!state.enabled || pageKey() === page.key) return;
    syncRoute();
    pageStart(false);
  }

  /* 再点一次当前板块的图标：平台自己的做法是 location.reload()，整个网站从头加载。
   * 改成只把这个板块悄悄换一份新的；不是 iframe 的板块没法单独重载，回到顶部就好。 */
  function navAgain(b) {
    if (!b.matches('[class*="navButtonActive-"], [class*="secondaryMenuItemActive-"]')) return false;
    if (page.on) return true;
    const rec = flow.active;
    if (rec) { keepRefresh(rec, true); return true; }
    const n = flow.native;
    if (n && n.isConnected && n.offsetWidth) {
      if (flow.frames.some((f) => Date.now() - (f.again || 0) < 8000)) return true;
      const src = absUrl(n.getAttribute('src') || '');
      const key = page.key;
      const a = contentEl().getBoundingClientRect();
      const c = n.getBoundingClientRect();
      const fresh = keepNew(src, [c.left - a.left, c.top - a.top, a.right - c.right, a.bottom - c.bottom].map((v) => Math.round(v)));
      fresh.again = Date.now();
      fresh.onready = () => {
        fresh.again = 0;
        if (page.key !== key || flow.active || flow.native !== n) { keepDrop(fresh); return; }
        keepShow(fresh);
        if (motionLevel() !== 'off') fresh.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease' });
        setTimeout(() => {
          if (flow.active !== fresh || !n.isConnected) return;
          n.dataset.ytsIdle = src;
          n.src = 'about:blank';
        }, 220);
      };
      return true;
    }
    const main = contentEl();
    const smooth = motionLevel() === 'full' ? 'smooth' : 'auto';
    if (main) [main].concat(Array.from(main.querySelectorAll('*')).filter((x) => x.scrollTop > 0)).forEach((x) => x.scrollTo({ top: 0, behavior: smooth }));
    return true;
  }

  function pageStart(first) {
    if (!isTop || !state.enabled || !root || !doc.body) return;
    const key = pageKey();
    if (!first && key === page.key) return; // 只是地址里的参数变了
    if (dv.el) dvClose(true);
    const prev = page.key;
    page.key = key;
    // 去的板块有二级栏、但平台还没装上：高度先留出来，等它装上时内容不用往下挪
    if (!bar2.ghost && !bar2El() && BAR_ROUTES.indexOf(routeOf()) >= 0) {
      root.style.setProperty('--yts-bar-h', '51px');
      root.classList.add('yts-bar-hold');
      clearTimeout(bar2.timer);
      bar2.timer = setTimeout(() => bar2Free(false), 2500);
    }
    // 去的板块没有二级栏：不用占着
    if (BAR_ROUTES.indexOf(routeOf()) < 0 && /^#\/(task|calendar|schoolcalendar|student\/course|studentTargetDetail|archives|treasureChest)/.test(location.hash)) bar2Free(false);
    page.first = !!first;
    if (!contentEl()) return;
    stageEl();
    stageFollow(700);
    if (first) {
      pageWait();
      warmLater(Object.keys(WARM), 2500);
      return;
    }

    // 旧的离场
    const was = flow.active;
    if (was) {
      flow.active = null;
      was.el.classList.add('is-out');
      was.el.classList.remove('is-on');
      playOut(was.el, () => { was.el.classList.remove('is-out'); if (flow.active !== was) keepRecycle(was); });
    }
    // 还没等到真内容就又切走了：这份画面下次还能用
    const held = flow.cover;
    dropCover(true);
    if (held && held.classList.contains('yts-ghost')) saveSnap(prev, held);
    const out = flow.out;
    flow.out = null;
    if (out) playOut(out, () => { out.remove(); saveSnap(prev, out); });

    // 新的进场
    const conf = frames()[key];
    const rec = conf ? keepFind(absUrl(conf.src)) : null;
    if (rec && rec.ready) {
      enterFrame(rec);
      scanNative();
      return;
    }
    const snap = conf ? null : flow.snaps.get(key);
    if (snap) {
      flow.snaps.delete(key);
      setCover(snap);
      placeSnap(snap, false);
      playIn(snap);
    } else {
      setCoverSkel(140);
    }
    pageWait();
    scanNative();
  }

  const SIZE_KEY = 'yts-sizes';
  let sizeMap = null;

  function sizes() {
    if (!sizeMap) {
      try { sizeMap = JSON.parse(localStorage.getItem(SIZE_KEY)) || {}; } catch (e) { sizeMap = {}; }
    }
    return sizeMap;
  }

  // 只记每个板块大概有多少字，不记内容
  function learnSize(key, el) {
    const n = textSize(el);
    if (!key || Math.abs((sizes()[key] || 0) - n) < 20) return;
    sizes()[key] = n;
    try { localStorage.setItem(SIZE_KEY, JSON.stringify(sizeMap)); } catch (e) { /* 隐私模式下忽略 */ }
  }

  const textSize = (el) => (el.textContent || '').replace(/\s+/g, '').length + el.getElementsByTagName('img').length * 20;

  function pageCheck() {
    if (!page.on) {
      if (page.timer) { clearInterval(page.timer); page.timer = 0; }
      return;
    }
    scanNative();
    if (!page.on) return;
    const main = contentEl();
    const now = Date.now();
    const waited = now - page.t0;
    const child = main ? main.firstElementChild : null;
    // 盖着旧画面时换得勤没关系；第一次进的多等一拍，有的页面空一下才开始转圈
    const snap = flow.cover && flow.cover.classList.contains('yts-ghost') ? flow.cover : null;
    const quiet = now - page.lastMut > (snap ? 110 : 220);
    let ready = false;
    if (!child) {
      ready = waited > 4000; // 什么都没有：不等了
    } else if (flow.native && flow.native.isConnected && flow.native.offsetWidth) {
      ready = infoOf(flow.native).ready;
    } else {
      ready = waited > 170 && quiet && !net.busy && !hasLoading(main);
      // 有轮询之类一直不停的请求：内容在、加载态没了，就不等它
      if (!ready && waited > 1500 && now - page.lastMut > 500 && !hasLoading(main)) ready = true;
    }
    // 真内容比旧画面少一大截：还有东西没到，先别掀开，不然会先缺一块再补上
    // 第一次进没有旧画面，就和上次离开时的内容量比
    if (ready && !flow.native && child && waited < 2500 && textSize(main) < (snap ? textSize(snap) : sizes()[page.key] || 0) * 0.8) ready = false;
    if (waited > (page.first ? 2800 : COVER_CAP)) ready = true; // 硬上限：再慢也把页面交出来
    if (ready) pageReveal(child);
  }

  function pageReveal(child) {
    if (!page.on) return;
    if (flow.native && flow.native.offsetWidth) learnFrame(page.key, flow.nativeSrc, flow.native);
    const c = flow.cover;
    const fromSnap = !!(c && c.classList.contains('yts-ghost'));
    pageDone();
    // 盖着的是同一页的旧画面：原位换上，不再升一遍
    if (child && !fromSnap) playIn(child);
    // 里面自己的入场动画（数字增长、条目依次出现）已经在旧画面里有结果了，直接到终点
    if (child && fromSnap && child.getAnimations) {
      child.getAnimations({ subtree: true }).forEach((a) => {
        try { if (Number.isFinite(a.effect.getComputedTiming().endTime)) a.finish(); } catch (e) { /* 忽略 */ }
      });
    }
    dropCover(false);
  }

  function pageDone() {
    page.on = false;
    page.first = false;
    if (page.timer) { clearInterval(page.timer); page.timer = 0; }
    if (root) root.classList.remove('yts-page-pending');
  }

  function pageCancel() {
    pageDone();
    if (!state.enabled) swapStop();
    if (!isTop) return;
    if (!state.enabled) bar2Free(true);
    dvClose(true);
    // 关掉插件：平台的 iframe 还给它，舞台整个拆掉
    const main = contentEl();
    if (main) {
      main.querySelectorAll('iframe[data-yts-idle]').forEach((n) => {
        n.src = n.dataset.ytsIdle;
        delete n.dataset.ytsIdle;
      });
    }
    if (flow.ro) { flow.ro.disconnect(); flow.ro = null; }
    if (flow.stage) { flow.stage.remove(); flow.stage = null; }
    flow.frames = [];
    flow.active = null;
    flow.out = null;
    flow.cover = null;
    flow.native = null;
    flow.nativeSrc = '';
    flow.warming = null;
    flow.warmQ = [];
    flow.snaps.clear();
    page.boot = false;
    page.key = '';
  }

  /* 子 frame 报到：内容就绪了 / 用户动过了 */
  const net = { busy: false };

  function frameTell(name, extra) {
    try { window.top.postMessage(Object.assign({ name: name }, extra || {}), '*'); } catch (e) { /* 忽略 */ }
  }

  function frameWatch() {
    if (isTop) return;
    const t0 = Date.now();
    const timerId = setInterval(() => {
      if (!doc.body || doc.readyState === 'loading') return;
      const now = Date.now();
      const still = now - page.lastMut;
      const has = (doc.body.innerText || '').trim().length > 12 || !!doc.querySelector('canvas');
      const calm = has && !hasLoading(doc.body);
      if ((calm && still > 160 && !net.busy) || (calm && still > 1200) || now - t0 > 12000) {
        clearInterval(timerId);
        frameTell('yts-frame-ready');
      }
    }, 60);
    const touch = () => {
      ['pointerdown', 'keydown', 'wheel'].forEach((t) => window.removeEventListener(t, touch, true));
      frameTell('yts-frame-touch');
    };
    ['pointerdown', 'keydown', 'wheel'].forEach((t) => window.addEventListener(t, touch, { capture: true, passive: true }));
  }

  window.addEventListener('message', (e) => {
    const d = e && e.data;
    if (!isTop || !d || typeof d !== 'object' || (d.name !== 'yts-frame-ready' && d.name !== 'yts-frame-touch')) return;
    if (dv.frame && e.source === dv.frame.contentWindow) {
      if (d.name === 'yts-frame-ready') dvReady();
      return;
    }
    const rec = flow.frames.find((f) => f.el.contentWindow === e.source);
    if (rec) {
      if (d.name === 'yts-frame-touch') { rec.touched = true; return; }
      if (rec.ready) return;
      rec.ready = true;
      rec.at = Date.now();
      if (rec.onready) rec.onready();
      return;
    }
    const n = flow.native;
    if (n && n.contentWindow === e.source) {
      if (d.name === 'yts-frame-touch') infoOf(n).touched = true;
      else { infoOf(n).ready = true; infoOf(n).at = Date.now(); }
    }
  });

  /* ---------- 任务详情：在当前页展开，不另开标签页 ---------- */
  // 平台点任务是新开一个标签页，从头加载。bridge.js 拦下那次打开，把地址和列表里已有的信息
  // （标题、截止时间、说明）交过来：先用这些信息把页面铺出来，从点的那一行展开；真正的详情页
  // 在后面加载，就绪后原位换上。按住 Ctrl / ⌘ / Shift 或中键点，照旧新开标签页。
  const dv = { el: null, frame: null, pre: null, rect: null, title: '', status: null, ready: false, closing: false };
  const DV_NAME = 'yts-detail';
  const DV_PATH = /^\/classroom\/student\/tasks\/\d+\/?$/;

  function inDetailLayer() {
    return !isTop && window.name === DV_NAME;
  }

  function plainText(html) {
    // DOMParser 出来的文档不会执行脚本，也不会加载图片；只取文字
    const d = new DOMParser().parseFromString(String(html || ''), 'text/html');
    d.querySelectorAll('script, style').forEach((n) => n.remove());
    d.querySelectorAll('br').forEach((n) => n.replaceWith('\n'));
    d.querySelectorAll('p, div, li, h1, h2, h3, h4, tr').forEach((n) => n.append('\n'));
    return (d.body ? d.body.textContent : '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1600);
  }

  function dvPreview(p) {
    const el = doc.createElement('div');
    el.className = 'yts-dv-pre';
    el.innerHTML = '<header><button type="button" aria-label="返回"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg></button><b></b></header><div class="yts-dv-cols"><section><div class="m"></div><h2></h2><div class="t"></div></section><section><div class="m"></div><i class="r"></i><i class="r"></i><i class="r"></i></section></div>';
    const title = String(p.title || '').slice(0, 200);
    el.querySelector('b').textContent = title;
    el.querySelector('header button').addEventListener('click', dvBack);
    el.querySelector('h2').textContent = title;
    const meta = el.querySelector('.m');
    const ts = Number(p.deadline);
    if (Number.isFinite(ts) && ts > 0) {
      const q = tzParts(ts);
      const s = doc.createElement('span');
      s.textContent = '截止时间：' + q.y + '-' + pad(q.mo) + '-' + pad(q.d) + ' ' + pad(q.hh) + ':' + pad(q.mm);
      meta.appendChild(s);
    }
    const text = plainText(p.html);
    const t = el.querySelector('.t');
    if (text) t.textContent = text;
    else t.innerHTML = '<i class="r"></i><i class="r"></i><i class="r"></i>';
    return el;
  }

  function dvClip(r) {
    if (!r) return 'inset(24px 24px 24px 24px round 16px)';
    return 'inset(' + [r.y, innerWidth - r.x - r.w, innerHeight - r.y - r.h, r.x].map((n) => Math.max(0, Math.round(n)) + 'px').join(' ') + ' round 12px)';
  }

  function dvOpen(p, from) {
    if (!isTop || !state.enabled || dv.el || !doc.body) return;
    let u = null;
    try { u = new URL(String(p.url || ''), location.href); } catch (e) { return; }
    if (u.origin !== location.origin || !DV_PATH.test(u.pathname)) return;
    // 卡片位置是在列表 iframe 里量的，加上 iframe 自己的位置
    let rect = null;
    if (p.rect && from) {
      const f = from.getBoundingClientRect();
      const n = ['x', 'y', 'w', 'h'].map((k) => Number(p.rect[k]));
      if (n.every(Number.isFinite)) rect = { x: f.left + n[0], y: f.top + n[1], w: n[2], h: n[3] };
    }
    const el = doc.createElement('div');
    el.className = 'yts-dv';
    const frame = doc.createElement('iframe');
    frame.name = DV_NAME;
    frame.title = String(p.title || '任务详情');
    frame.setAttribute('allow', 'camera; microphone; display-capture; fullscreen; clipboard-read; clipboard-write; autoplay');
    frame.setAttribute('allowfullscreen', '');
    frame.src = u.href;
    const pre = dvPreview(p);
    el.append(frame, pre);
    doc.body.appendChild(el);
    dv.el = el;
    dv.frame = frame;
    dv.pre = pre;
    dv.rect = rect;
    dv.from = from || null;
    dv.ready = false;
    dv.closing = false;
    dv.wrote = false;
    dv.title = doc.title;
    if (p.title) doc.title = String(p.title);
    try { history.pushState({ ytsDv: 1 }, ''); dv.pushed = true; } catch (e) { dv.pushed = false; }
    const lv = motionLevel();
    if (lv === 'full') {
      el.animate(
        [{ clipPath: dvClip(rect), opacity: 0.4 }, { opacity: 1, offset: 0.25 }, { clipPath: 'inset(0px 0px 0px 0px round 0px)', opacity: 1 }],
        { duration: 420, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
      );
      pre.querySelector('.yts-dv-cols').animate(
        [{ opacity: 0, transform: 'translateY(16px)' }, { opacity: 1, transform: 'none' }],
        { duration: 380, delay: 60, easing: EASE_OUT, fill: 'backwards' }
      );
    } else if (lv === 'lite') {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease' });
    }
    setTimeout(() => { if (dv.frame === frame) dvReady(); }, COVER_CAP);
  }

  function dvReady() {
    if (!dv.el || dv.ready) return;
    dv.ready = true;
    const pre = dv.pre;
    dv.pre = null;
    if (pre) playOut(pre, () => pre.remove(), true);
    try { dv.frame.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
  }

  function dvClose(now) {
    const el = dv.el;
    if (!el || dv.closing) return;
    dv.closing = true;
    doc.title = dv.title;
    const from = dv.from;
    const wrote = dv.wrote;
    const finish = () => {
      el.remove();
      if (dv.el === el) { dv.el = null; dv.frame = null; dv.pre = null; }
      // 在详情里交过、改过东西：列表悄悄换一份新的
      if (!wrote || now) return;
      const rec = flow.active; // 开着详情时后面那份列表可能已经换过，认现在亮着的
      if (rec) keepRefresh(rec, true, true);
      else if (from && from === flow.native) { try { from.contentWindow.location.reload(); } catch (e) { /* 忽略 */ } }
    };
    const lv = motionLevel();
    if (now || lv === 'off' || !el.animate) { finish(); return; }
    const a = lv === 'full'
      ? el.animate(
        [{ clipPath: 'inset(0px 0px 0px 0px round 0px)', opacity: 1 }, { opacity: 1, offset: 0.55 }, { clipPath: dvClip(dv.rect), opacity: 0 }],
        { duration: 300, easing: 'cubic-bezier(0.3, 0.7, 0.1, 1)', fill: 'forwards' }
      )
      : el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease', fill: 'forwards' });
    let ended = false;
    const end = () => { if (!ended) { ended = true; finish(); } };
    a.onfinish = end;
    setTimeout(end, 380);
  }

  // 返回按钮、Esc、浏览器后退都走同一条路：退一格历史，由 popstate 收起
  function dvBack() {
    if (!dv.el) return;
    if (dv.pushed && history.state && history.state.ytsDv) history.back();
    else dvClose(false);
  }

  if (isTop) {
    window.addEventListener('popstate', () => { if (dv.el) dvClose(false); });
    window.addEventListener('message', (e) => {
      const d = e && e.data;
      if (!d || typeof d !== 'object' || e.origin !== location.origin) return;
      if (d.yts === BRIDGE_TAG && d.name === 'detail-open') {
        const from = Array.from(doc.querySelectorAll('iframe')).find((f) => f.contentWindow === e.source) || null;
        dvOpen(d.payload || {}, from);
        return;
      }
      if (!dv.frame || e.source !== dv.frame.contentWindow) return;
      if (d.name === 'yts-dv-back') dvBack();
      else if (d.name === 'yts-dv-wrote') dv.wrote = true;
    });
    // 列表页没点进详情层、焦点还在外壳上时，Esc 也能收
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dv.el) dvBack(); });
  } else if (window.name === DV_NAME) {
    if (!DV_PATH.test(location.pathname)) {
      // 平台交完作业会跳回列表：别在这一层里再开一个外壳，直接收起
      frameTell('yts-dv-back');
    } else {
      doc.addEventListener('click', (e) => {
        const b = e.target && e.target.closest ? e.target.closest('.student-task-header > button') : null;
        if (!b || !state.enabled) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        frameTell('yts-dv-back');
      }, true);
      window.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        const t = e.target;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
        if (Array.from(doc.querySelectorAll('.ant-modal-wrap, .ant-image-preview-wrap, .ant-popover, .ant-dropdown, [role="dialog"]')).some((n) => n.getClientRects().length)) return;
        frameTell('yts-dv-back');
      });
    }
  }

  /* ---------- 外观切换（深色 / 开关）：整页从头像处圆形扩散 ---------- */
  // 用 View Transitions：顶层把整个视口（含 iframe）拍成新旧两张快照，新快照用
  // clip-path 从头像处画一个越来越大的圆。iframe 里的内容脚本等顶层来喊再一起切，
  // 这样两张快照里 iframe 的颜色才一致。
  let themeDefer = 0;
  let themeSeq = 0;

  function revealOrigin() {
    const a = doc.querySelector('[class*="PcParentStudentLayout_userEntryAvatar-"]');
    if (a) {
      const r = a.getBoundingClientRect();
      if (r.width) return [r.left + r.width / 2, r.top + r.height / 2];
    }
    return [52, 52];
  }

  function themeWaitFrames() {
    const token = ++themeSeq;
    const ifrs = Array.from(doc.querySelectorAll('iframe'));
    return new Promise((resolve) => {
      let left = ifrs.length;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        window.removeEventListener('message', onAck);
        setTimeout(resolve, 40);
      };
      const onAck = (e) => {
        const d = e && e.data;
        if (d && d.name === 'yts-theme-ack' && d.token === token) {
          left -= 1;
          if (left <= 0) finish();
        }
      };
      window.addEventListener('message', onAck);
      ifrs.forEach((f) => {
        try { f.contentWindow.postMessage({ name: 'yts-theme-now', token: token, dark: !!state.dark, enabled: !!state.enabled }, '*'); } catch (e) { left -= 1; }
      });
      setTimeout(finish, 180);
      if (left <= 0) finish();
    });
  }

  function themeReveal(apply) {
    if (!isTop || !motionFull() || typeof doc.startViewTransition !== 'function') { apply(); return; }
    const o = revealOrigin();
    const R = Math.ceil(Math.hypot(Math.max(o[0], innerWidth - o[0]), Math.max(o[1], innerHeight - o[1]))) + 8;
    let vt = null;
    try {
      vt = doc.startViewTransition(() => { apply(); return themeWaitFrames(); });
    } catch (e) { apply(); return; }
    vt.updateCallbackDone.catch(() => {});
    vt.finished.catch(() => {});
    vt.ready.then(() => {
      root.animate(
        { clipPath: ['circle(0px at ' + o[0] + 'px ' + o[1] + 'px)', 'circle(' + R + 'px at ' + o[0] + 'px ' + o[1] + 'px)'] },
        { duration: 560, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' }
      );
    }).catch(() => { /* 过渡被跳过：状态已经改好了 */ });
  }

  window.addEventListener('message', (e) => {
    const d = e && e.data;
    if (!d || typeof d !== 'object' || typeof d.name !== 'string') return;
    if (isTop) return;
    if (d.name === 'yts-theme-now') {
      if (themeDefer) { clearTimeout(themeDefer); themeDefer = 0; }
      state.enabled = !!d.enabled;
      state.dark = !!d.dark;
      applySettings();
      try { window.top.postMessage({ name: 'yts-theme-ack', token: d.token }, '*'); } catch (err) { /* 忽略 */ }
    }
  });

  /* ---------- 任务列表：页签方向滑动 / 筛选排序翻页的 FLIP / 数字滚动 ---------- */
  function cardKey(box) {
    const t = box.querySelector('[class*="title___"]');
    const c = box.querySelector('[class*="courseName___"]');
    return ((t && t.textContent) || '').trim().slice(0, 48) + '|' + ((c && c.textContent) || '').trim().slice(0, 32);
  }

  function titleKey(t) {
    let s = '';
    for (let i = 0; i < t.childNodes.length; i++) {
      const n = t.childNodes[i];
      if (n.nodeType === 3) s += n.nodeValue;
    }
    return s.trim().slice(0, 48);
  }

  function listSig() {
    const cards = doc.querySelectorAll(CARD);
    let s = String(cards.length);
    for (let i = 0; i < Math.min(cards.length, 4); i++) s += '|' + cardKey(cards[i]);
    return s;
  }

  // 平台把新列表画完没有：签名换了，并且稳定了一小会儿。只看列表签名，不看整个文档的
  // mutation —— 页面上别处的小动静不该把过渡卡住。
  const settle = { sig: '', at: 0, timer: 0 };

  function listSettled(base) {
    const sig = listSig();
    const now = Date.now();
    if (sig !== settle.sig) { settle.sig = sig; settle.at = now; }
    return sig !== base && now - settle.at >= 120;
  }

  // 过渡期间主动轮询：DOM 静默下来之后就没有 mutation，run() 不会再被叫醒，
  // 只靠它的话「稳定了一小会儿」这个条件永远等不到。
  function settleWatch(ms) {
    settle.sig = '';
    settle.at = Date.now();
    if (settle.timer) clearInterval(settle.timer);
    settle.timer = setInterval(schedule, 45);
    setTimeout(() => {
      if (!settle.timer) return;
      clearInterval(settle.timer);
      settle.timer = 0;
    }, ms);
  }

  /* ---------- 组件之间的切换（页签、分页、换周、换课程……） ----------
   * 平台的做法是：点下去旧内容立刻清空，转圈，再把新内容塞进来，常常还要再重排一两次。
   * 这里在点下去的那一刻把旧内容复制一份盖在原位，等下面的新内容画完、稳定了，再一次性换过去。
   * 去过的页签留着上次的画面，再点时直接滑到那份画面，真内容好了在原位接上。
   * 内容没变（按钮只是开个弹窗之类），盖着的那份和原来一模一样，悄悄撤掉就行。
   */
  const SWAP_CTL = [
    '[role="tab"]', '.ant-tabs-tab', '.ant-segmented-item', '.ant-radio-button-wrapper',
    '.ant-pagination-item', '.ant-pagination-prev', '.ant-pagination-next', 'nav button', TABBAR + ' li',
  ].join(', ');
  // 这几页的切换按钮没有统一的标记：课程页的课程 / 单元 / 页签，日程的换周，错题集的学科
  const SWAP_BTN = { course: 'button', schoolcal: 'button', exam: 'button, li' };
  // 不碰：弹层、插件自己的控件、外壳的导航（那是板块切换）、上传区
  const SWAP_SKIP = '.ant-modal-root, .ant-popover, .ant-dropdown, .ant-select, .ant-select-dropdown, .ant-picker-dropdown, [role="dialog"], .yts-bar, .yts-fab, .yts-held, .yts-dv, .student-achievement__upload-types, [class*="PcParentStudentLayout_sider"], [class*="PcParentStudentLayout_secondary"], input';
  const SWAP_CAP = 2600;
  const swap = { on: null, shots: new Map() };

  // 从控件往外找：第一个「后面跟着一大块内容」的位置，那块内容就是要换的东西
  function swapBox(ctl) {
    const tabs = ctl.closest('.ant-tabs');
    if (tabs) {
      const h = tabs.querySelector(':scope > .ant-tabs-content-holder');
      if (h) return h;
    }
    if (ctl.closest(TABBAR) || (routeOf() === 'task' && ctl.closest('.ant-pagination'))) return doc.querySelector(CONTENT);
    const pager = ctl.closest('.ant-pagination');
    for (let p = pager || ctl; p && p !== doc.body; p = p.parentElement) {
      let n = pager ? p.previousElementSibling : p.nextElementSibling;
      for (; n; n = pager ? n.previousElementSibling : n.nextElementSibling) {
        const r = n.getBoundingClientRect();
        if (r.width > 200 && r.height > 100) return n;
      }
    }
    return null;
  }

  const labelOf = (el) => (el.textContent || '').replace(/[\d\s]+/g, '').slice(0, 24);

  // 同一组控件：当前选中的是谁、点的是第几个
  function swapGroup(ctl) {
    let g = ctl.parentElement;
    for (let i = 0; g && i < 2 && g.children.length < 2; i++) g = g.parentElement;
    const items = g ? Array.from(g.children) : [];
    const hit = (n) => n.matches('[aria-selected="true"], [aria-current="true"], [class*="active"], [class*="Active"], [class*="checked"], [class*="selected"]')
      || !!n.querySelector('[aria-selected="true"], [class*="-active"]');
    const from = items.findIndex(hit);
    const to = items.findIndex((n) => n.contains(ctl));
    const same = items.length > 1 && items.length < 12;
    return { from: same ? from : -1, to: same ? to : -1, cur: same && from >= 0 ? labelOf(items[from]) : '', next: labelOf(ctl) };
  }

  // 复制眼前这一屏：屏幕外的只留个等高的空壳，长列表也不费劲
  function swapClone(el, depth) {
    const h = doc.defaultView.innerHeight;
    if (depth > 0 && el.children.length) {
      const c = el.cloneNode(false);
      el.childNodes.forEach((n) => {
        if (n.nodeType !== 1) { c.appendChild(n.cloneNode(false)); return; }
        const r = n.getBoundingClientRect();
        if (r.height && (r.bottom < -80 || r.top > h + 80)) {
          const s = n.cloneNode(false);
          s.style.height = n.offsetHeight + 'px';
          c.appendChild(s);
        } else c.appendChild(swapClone(n, depth - 1));
      });
      if (el.scrollTop || el.scrollLeft) c._ytsScroll = [el.scrollLeft, el.scrollTop];
      return c;
    }
    const c = el.cloneNode(true);
    const a = [el].concat(Array.from(el.querySelectorAll('*')));
    const b = [c].concat(Array.from(c.querySelectorAll('*')));
    a.forEach((n, i) => {
      if (n.scrollTop || n.scrollLeft) b[i]._ytsScroll = [n.scrollLeft, n.scrollTop];
      if (n.tagName === 'CANVAS') { try { b[i].getContext('2d').drawImage(n, 0, 0); } catch (e) { /* 空画布 */ } }
      if (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA') b[i].value = n.type === 'file' ? '' : n.value;
    });
    return c;
  }

  function opaqueBg(el) {
    for (let p = el; p; p = p.parentElement) {
      const c = getComputedStyle(p).backgroundColor;
      if (c && c !== 'transparent' && !/,\s*0\)$/.test(c)) return c;
    }
    return 'var(--yts-bg)';
  }

  function swapShot(box) {
    if (box.querySelector('iframe, video, embed, object') || box.getElementsByTagName('*').length > 12000) return null;
    const c = swapClone(box, 5);
    c.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    c.querySelectorAll('input[name]').forEach((n) => n.removeAttribute('name')); // 单选框同名会互相取消
    c.removeAttribute('id');
    c.classList.add('yts-held');
    c.setAttribute('aria-hidden', 'true');
    c.inert = true;
    c.style.setProperty('--yts-held-bg', opaqueBg(box));
    return c;
  }

  function swapPlace(st, el) {
    const h = st.host.getBoundingClientRect();
    el.style.left = Math.round(st.rect.left - h.left - st.host.clientLeft + st.host.scrollLeft) + 'px';
    el.style.top = Math.round(st.rect.top - h.top - st.host.clientTop + st.host.scrollTop) + 'px';
    el.style.width = st.rect.width + 'px';
    el.style.height = st.rect.height + 'px';
    st.host.appendChild(el);
    [el].concat(Array.from(el.querySelectorAll('*'))).forEach((n) => {
      if (n._ytsScroll) { n.scrollLeft = n._ytsScroll[0]; n.scrollTop = n._ytsScroll[1]; }
    });
  }

  function swapSlide(el, inn, st, soft) {
    if (!el || !el.animate) return null;
    const x = motionLevel() === 'lite' || soft || hasFixed(el) ? 0 : st.dir * (inn ? 22 : -14);
    const a = { opacity: 0, transform: 'translateX(' + x + 'px)' };
    const b = { opacity: 1, transform: 'none' };
    return inn
      ? el.animate([a, b], { duration: 300, delay: 40, easing: EASE_OUT, fill: 'backwards' })
      : el.animate([b, a], { duration: soft ? 200 : 140, easing: soft ? 'ease' : 'ease-in', fill: 'forwards' });
  }

  function swapLeave(el, st, soft) {
    const a = swapSlide(el, false, st, soft);
    if (!a) { el.remove(); return; }
    a.onfinish = () => el.remove();
    setTimeout(() => el.remove(), 320); // 后台标签页里 onfinish 会迟到
  }

  // now：立刻撤掉（用户又点了别处、滚动了、关了插件）
  function swapEnd(now) {
    const st = swap.on;
    if (!st) return;
    swap.on = null;
    clearInterval(st.timer);
    st.mo.disconnect();
    st.host.classList.remove('yts-swapping');
    if (st.pos) st.host.style.position = st.posWas;
    if (now || !st.last) { st.old.remove(); if (st.shot) st.shot.remove(); }
    else if (st.shot) swapLeave(st.shot, st, true); // 已经滑到上次的画面了，真内容原位接上
    else {
      const box = st.box.isConnected ? st.box : swapBox(st.ctl);
      if (box && box !== st.old && st.host.contains(box)) swapSlide(box, true, st);
      swapLeave(st.old, st);
    }
  }

  function swapClick(e) {
    if (!state.enabled || flip.map || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const t = e.target;
    if (!t || !t.closest || motionLevel() === 'off' || t.closest(SWAP_SKIP)) return;
    const extra = SWAP_BTN[routeOf()];
    const ctl = t.closest(SWAP_CTL) || (extra ? t.closest(extra) : null);
    // 外壳里只管内容区：侧栏和二级栏是板块切换，另有一套
    if (ctl && isTop && routeOf() !== 'detail' && !ctl.closest('[class*="PcParentStudentLayout_content-"]')) return;
    if (!ctl || ctl.disabled || ctl.getAttribute('aria-disabled') === 'true') return;
    const box = swapBox(ctl);
    if (!box || box.contains(ctl) || !box.parentElement) return;
    const g = swapGroup(ctl);
    if (g.from >= 0 && g.from === g.to) return;
    // 上一次还没换完又点了：接着用当时盖着的那份，别把半截的内容拍下来
    const prev = swap.on;
    let old = null;
    if (prev && prev.box === box) old = (prev.shot || prev.old).cloneNode(true);
    if (prev) swapEnd(true);
    if (!old) old = swapShot(box);
    if (!old) return;
    const host = box.parentElement;
    const st = {
      ctl: ctl, box: box, host: host, old: old, shot: null, rect: box.getBoundingClientRect(),
      dir: g.from >= 0 ? (g.to > g.from ? 1 : -1) : /上|prev|left/i.test(ctl.textContent + ' ' + ctl.className) ? -1 : 1,
      t0: Date.now(), last: 0, timer: 0, mo: null, pos: false, posWas: host.style.position,
    };
    if (getComputedStyle(host).position === 'static') { host.style.position = 'relative'; st.pos = true; }
    host.classList.add('yts-swapping');
    swapPlace(st, old);
    const base = routeOf() + '|' + location.hash.split('?')[0] + '|';
    if (!prev && g.cur) {
      swap.shots.delete(base + g.cur);
      swap.shots.set(base + g.cur, { el: old.cloneNode(true), w: st.rect.width, at: Date.now() });
      if (swap.shots.size > 8) swap.shots.delete(swap.shots.keys().next().value);
    }
    // 去过的页签：上次的画面直接滑进来
    const hit = g.cur && ctl.closest(TABBAR) ? swap.shots.get(base + g.next) : null;
    if (hit && Math.abs(hit.w - st.rect.width) < 2 && Date.now() - hit.at < 300000) {
      st.shot = hit.el.cloneNode(true);
      swapPlace(st, st.shot);
      swapSlide(st.shot, true, st);
      const a = swapSlide(old, false, st);
      if (a) a.onfinish = () => old.remove();
    }
    st.mo = new MutationObserver((list) => {
      for (const m of list) {
        const n = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        if (!n || (n.closest && n.closest('.yts-held'))) continue;
        const own = Array.from(m.addedNodes).concat(Array.from(m.removedNodes));
        if (own.length && own.every((x) => x.nodeType === 1 && x.classList.contains('yts-held'))) continue;
        if (n !== host && !st.box.contains(n) && st.box.isConnected) continue;
        st.last = Date.now();
        return;
      }
    });
    st.mo.observe(host, { childList: true, characterData: true, subtree: true });
    st.timer = setInterval(() => {
      const now = Date.now();
      const el = now - st.t0;
      if (!host.isConnected) { swapEnd(true); return; }
      if (!st.last) { if (el > 700 && !net.busy || el > 1500) swapEnd(true); return; }
      if (!st.shot && el > 320) old.classList.add('is-wait');
      const spin = Array.from(host.querySelectorAll('.ant-spin-spinning, [class*="skeleton"], [class*="Skeleton"], [class*="_loading"]'))
        .some((n) => !n.closest('.yts-held') && n.getClientRects().length);
      const calm = now - st.last;
      // 还有请求在路上：日程的课是晚一步才填进来的，多等等；任务列表只等插件自己的排序
      const r = routeOf();
      const late = r === 'schoolcal' ? 1500 : r === 'task' ? 110 : 450;
      const idle = !spin && calm > 110 && (!net.busy || calm > late) && !(r === 'task' && sort.loading);
      if (idle || el > SWAP_CAP) swapEnd(false);
    }, 40);
    swap.on = st;
  }

  function swapStop() { if (swap.on) swapEnd(true); }

  // 筛选胶囊下面那块会滑的深色底
  function syncChipInd() {
    if (!bar) return;
    const box = bar.querySelector('.yts-chips');
    if (!box) return;
    let ind = box.querySelector('.yts-chip-ind');
    const cur = box.querySelector('.yts-chip[aria-pressed="true"]');
    if (!cur || !box.getClientRects().length) {
      if (ind) ind.classList.remove('is-in');
      return;
    }
    if (!ind) {
      ind = doc.createElement('div');
      ind.className = 'yts-chip-ind is-init';
      ind.setAttribute('aria-hidden', 'true');
      box.appendChild(ind);
    }
    placeBox(ind, boxOf(box, cur));
    if (ind.classList.contains('is-init')) {
      const show = () => { ind.classList.remove('is-init'); ind.classList.add('is-in'); };
      requestAnimationFrame(() => requestAnimationFrame(show));
      setTimeout(show, 140);
    } else ind.classList.add('is-in');
  }

  // FLIP：先记下每张卡片的位置（First），改完 DOM 再量新位置（Last），
  // 用 transform 把卡片从旧位置拉回新位置并播放（Invert + Play）。
  const flip = { map: null, sig: '', t: 0 };

  function flipCapture() {
    if (!motionFull() || !doc.body) { flip.map = null; return; }
    const sc = doc.querySelector(CONTENT);
    if (!sc) { flip.map = null; return; }
    const base = sc.getBoundingClientRect();
    const map = new Map();
    doc.querySelectorAll(CARD).forEach((box) => {
      if (box.classList.contains('yts-hidden') || box.classList.contains('yts-flip-out')) return;
      const r = box.getBoundingClientRect();
      if (!r.width) return;
      map.set(cardKey(box), { x: r.left - base.left + sc.scrollLeft, y: r.top - base.top + sc.scrollTop });
    });
    doc.querySelectorAll(GROUP).forEach((g) => {
      if (g.classList.contains('yts-hidden')) return;
      const t = g.querySelector(':scope > [class*="title___"]');
      if (!t) return;
      const r = t.getBoundingClientRect();
      if (!r.width) return;
      map.set('g:' + titleKey(t), { x: r.left - base.left + sc.scrollLeft, y: r.top - base.top + sc.scrollTop });
    });
    flip.map = map;
    flip.sig = listSig();
    flip.t = Date.now();
  }

  function flipPending() {
    if (!flip.map) return;
    if (root) root.classList.add('yts-flip-pending');
    settleWatch(5200);
  }

  function flipMove(el, old, sc, base) {
    const r = el.getBoundingClientRect();
    const dx = Math.round(old.x - (r.left - base.left + sc.scrollLeft));
    const dy = Math.round(old.y - (r.top - base.top + sc.scrollTop));
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    // 用 Web Animations 直接播：内联样式 + rAF 的老写法在后台标签页里 rAF 不触发，
    // 卡片会停在偏移位置不动；而且中途被平台重绘换掉节点时，动画还没开始就没了。
    let easing = 'cubic-bezier(0.34, 1.36, 0.64, 1)';
    try {
      const v = getComputedStyle(root).getPropertyValue('--yts-spring').trim();
      if (v) easing = v;
    } catch (e) { /* 用兜底曲线 */ }
    try {
      el.animate(
        [{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'translate(0px,0px)' }],
        { duration: 440, easing: easing }
      );
      return;
    } catch (e) { /* 落到下面的老办法 */ }
    el.style.transition = 'none';
    el.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
    requestAnimationFrame(() => {
      el.style.transition = 'transform 440ms var(--yts-spring)';
      el.style.transform = '';
      setTimeout(() => { if (el.style.transform === '') el.style.transition = ''; }, 480);
    });
  }

  function flipPlay() {
    const map = flip.map;
    flip.map = null;
    if (!map || !motionFull() || !doc.body) return;
    const sc = doc.querySelector(CONTENT);
    if (!sc) return;
    const base = sc.getBoundingClientRect();
    let i = 0;
    doc.querySelectorAll(CARD).forEach((box) => {
      if (box.classList.contains('yts-hidden') || box.classList.contains('yts-flip-out')) return;
      const old = map.get(cardKey(box));
      if (old) flipMove(box, old, sc, base);
      else {
        box.style.setProperty('--yts-i', String(Math.min(i, 8)));
        i += 1;
        restartAnim(box, 'yts-flip-in');
      }
    });
    doc.querySelectorAll(GROUP).forEach((g) => {
      if (g.classList.contains('yts-hidden')) return;
      const t = g.querySelector(':scope > [class*="title___"]');
      if (!t) return;
      const old = map.get('g:' + titleKey(t));
      if (old) flipMove(t, old, sc, base);
    });
  }

  // 排序 / 翻页要等平台重绘：重绘前先把卡片的入场动画压住，重绘后再 FLIP
  function flipSettle() {
    if (!flip.map) {
      if (root && root.classList.contains('yts-flip-pending')) root.classList.remove('yts-flip-pending');
      return;
    }
    if (!listSettled(flip.sig) && Date.now() - flip.t < 5000) return;
    if (root) root.classList.remove('yts-flip-pending');
    flipPlay();
  }

  // 被筛掉的卡片：原地缩小淡出（脱离文档流，下面的卡片立刻补位）
  function exitCard(box) {
    const g = box.closest(GROUP);
    if (!g || !motionFull()) { box.classList.add('yts-hidden'); return; }
    const gr = g.getBoundingClientRect();
    const r = box.getBoundingClientRect();
    box.style.left = Math.round(r.left - gr.left) + 'px';
    box.style.top = Math.round(r.top - gr.top) + 'px';
    box.style.width = Math.round(r.width) + 'px';
    box.style.height = Math.round(r.height) + 'px';
    box.classList.add('yts-flip-out');
    box._ytsOut = setTimeout(() => {
      box._ytsOut = 0;
      box.classList.remove('yts-flip-out');
      box.style.left = box.style.top = box.style.width = box.style.height = '';
      box.classList.add('yts-hidden');
    }, 190);
  }

  function flipCancel(box, animate) {
    if (box._ytsOut) { clearTimeout(box._ytsOut); box._ytsOut = 0; }
    box.classList.remove('yts-flip-out');
    box.style.left = box.style.top = box.style.width = box.style.height = '';
    if (animate) restartAnim(box, 'yts-flip-in');
  }

  function flipReset() {
    flip.map = null;
    if (root) root.classList.remove('yts-flip-pending');
    doc.querySelectorAll('.yts-flip-out').forEach((box) => {
      if (box._ytsOut) { clearTimeout(box._ytsOut); box._ytsOut = 0; }
      box.classList.remove('yts-flip-out');
      box.style.left = box.style.top = box.style.width = box.style.height = '';
    });
    doc.querySelectorAll(GROUP).forEach((g) => {
      if (g._ytsOut) { clearTimeout(g._ytsOut); g._ytsOut = 0; }
    });
    doc.querySelectorAll(CARD).forEach((box) => {
      box.classList.remove('yts-flip-in');
      if (box.style.transform === '') box.style.transition = '';
    });
  }

  /* ---------- 数字滚动 ---------- */
  const rollRaf = new WeakMap();
  const rollLast = new WeakMap();

  function rollTo(el, text, apply) {
    if (!el) return;
    if (rollLast.get(el) === text) return;
    const from = parseInt(rollLast.get(el), 10);
    rollLast.set(el, text);
    const to = parseInt(text, 10);
    const prev = rollRaf.get(el);
    if (prev) cancelAnimationFrame(prev);
    if (!motionFull() || !isFinite(to) || !isFinite(from) || from === to || String(to) !== text) { apply(text); return; }
    const t0 = performance.now();
    const dur = 260 + Math.min(240, Math.abs(to - from) * 14);
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      apply(String(Math.round(from + (to - from) * e)));
      if (k < 1) rollRaf.set(el, requestAnimationFrame(step));
      else { apply(text); rollRaf.delete(el); }
    };
    rollRaf.set(el, requestAnimationFrame(step));
  }

  function rollText(el, text) {
    rollTo(el, text, (v) => { if (el.textContent !== v) el.textContent = v; });
  }

  function rollAttr(el, name, text) {
    rollTo(el, text, (v) => { if (el.dataset[name] !== v) el.dataset[name] = v; });
  }

  // 文案换了：轻轻跳一下
  function tickText(el, text) {
    if (!el || el.textContent === text) return;
    el.textContent = text;
    if (motionFull()) restartAnim(el, 'yts-tick');
  }

  /* ---------- 调度 ---------- */
  function run() {
    timer = 0;
    if (!root) return;
    if (!state.enabled) {
      teardown();
      pageCancel();
      xqRemove();
      scoreRateRemove();
      detailTimesRemove();
      linkifyRemove();
      markRemove();
      removePopoverRow();
      noticeTeardown();
      return;
    }
    if (isTop) {
      syncSliders();
      if (!page.on && !page.boot && contentEl()) { page.boot = true; pageStart(true); }
    }
    markShimmers();
    noticeEnsure();
    uploadEnsure();
    ensurePopoverRow();
    hideInsightsNav();
    fbEnsure();
    inkEnsure();
    if (redirectTaskCalendar()) return;
    if (state.dark) scheduleInk();
    const route = routeOf();
    if (route === 'insights' && !state.insights && isTop) {
      // 统计页默认不显示：直接跳回任务列表
      try { location.hash = '#/task'; } catch (e) { /* 忽略 */ }
      return;
    }
    if (route !== 'task') {
      if (route !== 'schoolcal') schedTeardown();
      // 其他页面：不要工具条和倒计时，只做这些页面自己的排版
      // （keepFab：悬浮开关本来就该留在这些页面上，不要每次都拆掉重建）
      teardown(true);
      if (!doc.body) return;
      if (route === 'detail') {
        // 详情页是独立文档，没有外壳的内容区：首屏挂上的 pending 没人来收，这里收掉
        pageCancel();
        markAccents(doc.querySelector('.student-task-rich-text'));
        scoreRateEnsure();
        detailTimesEnsure();
        linkifyDetail();
        markEnsure();
      }
      else if (route === 'insights') markAccents(doc.querySelector('[class*="detail_content-"]'));
      else if (route === 'schoolcal') { markCalEvents(); schedEnsure(); schedSwitchEnsure(); }
      xqEnsure();
      ensureFab();
      return;
    }
    if (!doc.body) return;
    if (!bridge.snap) pingBridge();
    ensureBar();
    bindScroll();
    syncTabInd();
    enhance();
    ensureCourses();
    if (isTodoTab()) applyFilter();
    refreshSort(false);
    renderBar();
    enhanceSubmit();
    syncChipInd();
    flipSettle();
  }

  // 用定时器而不是 requestAnimationFrame：iframe 不可见时 rAF 可能一直不触发
  function schedule() {
    if (timer) return;
    timer = setTimeout(run, 60);
  }

  new MutationObserver(() => {
    page.lastMut = Date.now();
    if (isTop && page.boot) { navSync(); bar2Scan(); scanNative(); }
    schedule();
  }).observe(doc, { childList: true, subtree: true, characterData: true });
  window.addEventListener('hashchange', () => { syncRoute(); pageStart(false); schedule(); });
  window.addEventListener('resize', () => {
    stageSync();
    if (bar) { fitBar(); layoutBar(); }
    syncTabInd();
    syncChipInd();
    syncSliders();
  });
  setInterval(() => { syncSystem(); schedule(); }, 60000); // 倒计时随时间刷新 + 对一次系统外观的账

  function boot() {
    root = doc.documentElement;
    if (!root) return;
    // 详情层里的详情页按整页排版，和单独打开时一样
    root.classList.add(isTop || inDetailLayer() ? 'yts-top' : 'yts-frame');
    if (inDetailLayer()) root.classList.add('yts-embed');
    frameWatch();
    doc.addEventListener('click', swapClick, true);
    doc.addEventListener('pointerover', loadAhead, { passive: true });
    // 滚动了、在内容里点了：旧画面不能挡着
    doc.addEventListener('wheel', swapStop, { capture: true, passive: true });
    if (isTop) doc.addEventListener('click', navGrab, true);
    injectTokens();
    syncRoute();
    // 先按默认的启用状态挂上，避免首屏闪烁；读到存储后再校正
    root.classList.add('yts-on');
    // 首屏：内容区先别露脸，等就绪再升起（脚本没跑起来时 CSS 里有 2.8 秒的兜底）
    if (isTop) root.classList.add('yts-page-pending');
    readSettings((s) => {
      adopt(s);
      applySettings();
    });
  }

  if (root) boot();
  else {
    const wait = new MutationObserver(() => {
      if (!doc.documentElement) return;
      wait.disconnect();
      boot();
    });
    wait.observe(doc, { childList: true });
  }
})();
