/*
 * 云谷任务 · 换肤 —— 启动动画（v1.6）
 *
 * 只在云谷课堂主页（task.yungu.org 的外壳页）跑：全屏黑色 + 毛玻璃 → 云谷 logo 从
 * 屏幕中心向上浮起 → 完全露出后向左移动，「云谷课堂」四个字同时从 logo 底下
 * 滑出来，停在 logo 右边 → 遮罩淡出。
 *
 * logo 是学校官网 iconfont（0xe636）里抠出来的矢量，整块用，不再拆活动部件。
 * 文字一开始藏在 logo 右边缘后面：它的裁切边始终等于 logo 的右边缘，logo 往左走
 * 多少，字就从它底下露出多少。
 *
 * 点一下或按 Esc / Enter / 空格可以跳过；系统开了「减少动态效果」时不播。
 *
 * 设置存在 chrome.storage.local 的 yts-settings 里，但内容脚本读存储是异步的，
 * 等不起首屏，所以 content.js 每次写设置都会顺手镜像一份到 localStorage，这里同步读；
 * 镜像不存在时（刚装好、或者改设置时没开着云谷课堂）就等一次 chrome.storage 再决定。
 *
 * 调试：网址加 ?yts-splash=play 强制播一遍，?yts-splash=off 强制不播。
 */
(() => {
  'use strict';
  if (window.top !== window) return;
  if (window.__YTS_SPLASH__) return;
  window.__YTS_SPLASH__ = true;

  // 只在主页播：任务详情页（/classroom/student/tasks/<id>）不播
  const path = location.pathname;
  if (path !== '/' && path !== '/index.html') return;

  const KEY = 'yts-settings';
  const LAST = 'yts-splash-last';
  const DEFAULT = { enabled: true, splash: true, splashEvery: 'always' };

  let forced = '';
  try { forced = new URLSearchParams(location.search).get('yts-splash') || ''; } catch (e) { forced = ''; }
  if (forced === 'off') return;

  function readLocal() {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; }
  }

  function shouldPlay(s) {
    const cfg = Object.assign({}, DEFAULT, s || {});
    if (!cfg.enabled || cfg.splash === false) return false;
    const every = cfg.splashEvery || 'always';
    if (every === 'session') {
      try {
        if (sessionStorage.getItem(LAST)) return false;
        sessionStorage.setItem(LAST, '1');
      } catch (e) { /* 隐私模式下忽略 */ }
      return true;
    }
    if (every === 'daily') {
      // 按本机日期算「一天」：toISOString 是 UTC，北京时间早上 8 点前会算成昨天
      const d = new Date();
      const today = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
      try {
        if (localStorage.getItem(LAST) === today) return false;
        localStorage.setItem(LAST, today);
      } catch (e) { /* 隐私模式下忽略 */ }
      return true;
    }
    return true;
  }

  try {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  } catch (e) { /* 忽略 */ }

  // 学校 logo（iconfont 0xe636）的矢量轮廓，y 已翻成 SVG 坐标
  const VB = '26 -888 977 1008';
  const LOGO = 'M 916 -255 Q 898 -255 875 -264 Q 852 -273 823 -296 Q 781 -330 658.5 -403.5 Q 536 -477 446 -530 L 378 -571 Q 354 -586 327 -585.5 Q 300 -585 277 -565 Q 238 -530 221.5 -507.5 Q 205 -485 183 -463 Q 182 -458 147.5 -441.5 Q 113 -425 64 -461 Q 41 -481 37 -517 Q 33 -553 66 -585 Q 159 -670 224 -747 Q 289 -824 292 -830 Q 314 -865 335.5 -876.5 Q 357 -888 381 -887 Q 398 -888 426.5 -870 Q 455 -852 458 -805 Q 456 -776 445 -764.5 Q 434 -753 431 -753 Q 402 -735 407.5 -719.5 Q 413 -704 422 -701 Q 454 -685 554 -630.5 Q 654 -576 752 -520 Q 807 -490 852.5 -466.5 Q 898 -443 905 -440 Q 966 -416 984.5 -384.5 Q 1003 -353 998 -330 Q 987 -282 958.5 -268 Q 930 -254 916 -255 Z M 746 -53 Q 707 -88 614 -154 L 498 -237 Q 446 -275 417.5 -291 Q 389 -307 365 -306 Q 350 -305 337 -298.5 Q 324 -292 318 -285 L 181 -127 Q 156 -99 127 -93 Q 98 -87 74 -99 Q 26 -127 26 -171.5 Q 26 -216 56 -240 Q 81 -259 151.5 -327 Q 222 -395 258 -439 Q 280 -467 301.5 -480 Q 323 -493 348 -493 Q 363 -495 391.5 -488.5 Q 420 -482 477 -439 Q 547 -385 690.5 -287 Q 834 -189 871 -169 Q 903 -156 933 -121 Q 963 -86 940 -33 Q 924 2 875 12 Q 826 22 746 -53 Z M 164 97 Q 131 60 137 23.5 Q 143 -13 166 -31 Q 191 -52 228.5 -91 Q 266 -130 291 -159 Q 308 -180 329 -196.5 Q 350 -213 381 -213.5 Q 412 -214 429 -205.5 Q 446 -197 469 -181 L 648 -58 Q 688 -40 710 -4.5 Q 732 31 706 79 Q 683 117 634.5 118.5 Q 586 120 537 53 Q 518 25 480.5 -2.5 Q 443 -30 401 -28 Q 369 -22 340.5 10 Q 312 42 294 75 Q 264 120 223 118 Q 182 116 164 97 Z M 868 -545 Q 796 -584 719.5 -629.5 Q 643 -675 557 -710 Q 516 -729 514 -759 Q 512 -789 522 -805 Q 544 -839 573 -841.5 Q 602 -844 615 -834 Q 661 -800 762.5 -746 Q 864 -692 908 -676 Q 944 -661 955.5 -637.5 Q 967 -614 962 -591 Q 957 -568 933 -550 Q 909 -532 868 -545 Z';

  function start() {
    const root = document.documentElement;
    if (!root) return;

    const el = document.createElement('div');
    el.className = 'yts-splash';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML =
      '<div class="yts-splash-lock">' +
        '<span class="yts-splash-mark"><svg viewBox="' + VB + '"><path d="' + LOGO + '"/></svg></span>' +
        '<span class="yts-splash-text">云谷课堂</span>' +
      '</div>';
    root.appendChild(el);

    const lock = el.querySelector('.yts-splash-lock');
    const mark = el.querySelector('.yts-splash-mark');
    const text = el.querySelector('.yts-splash-text');
    const timers = [];
    let done = false;

    function at(ms, fn) {
      timers.push(setTimeout(fn, ms));
    }

    // 量好开场位置：logo 停在屏幕水平正中，字整块藏在它右边缘后面。
    // 裁切边 = logo 右边缘（换算到文字自身坐标），所以 logo 左移多少字就露出多少。
    // document_start 时样式表可能还没生效，量到的是没有 CSS 的退化布局，所以要校验，
    // 不合理就下一帧再量；量不到就宁可晚几帧开场，也不要用错位置。
    function layout() {
      const lockW = lock.offsetWidth;
      const markW = mark.offsetWidth;
      const textW = text.offsetWidth;
      if (!lockW || !markW || !textW) return false;
      const gap = text.offsetLeft - (mark.offsetLeft + markW);
      if (gap <= 0 || gap > 160 || lockW < markW + textW) return false;
      const logoFrom = (lockW - markW) / 2;
      const textFrom = -(logoFrom + 2);
      lock.style.setProperty('--yts-logo-from', logoFrom + 'px');
      lock.style.setProperty('--yts-text-from', textFrom + 'px');
      lock.style.setProperty('--yts-clip-from', (2 * logoFrom - gap + 2) + 'px');
      lock.style.setProperty('--yts-clip-to', (-gap) + 'px');
      return true;
    }

    let tries = 0;
    function boot() {
      tries += 1;
      if (!layout() && tries < 90) {
        requestAnimationFrame(boot);
        return;
      }
      // 一、logo 从屏幕中心向上浮起
      at(320, () => lock.classList.add('is-up'));

      // 二、logo 左移，字从它底下滑出来
      at(1500, () => lock.classList.add('is-open'));

      // 三、收场
      at(3300, finish);
    }
    requestAnimationFrame(boot);

    function onKey(e) {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') finish();
    }

    function finish() {
      if (done) return;
      done = true;
      timers.forEach(clearTimeout);
      window.removeEventListener('keydown', onKey, true);
      el.classList.add('is-out');
      setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 620);
    }

    el.addEventListener('click', finish);
    window.addEventListener('keydown', onKey, true);
  }

  if (forced === 'play') { start(); return; }

  const local = readLocal();
  if (local) {
    if (shouldPlay(local)) start();
    return;
  }

  // 没有镜像：设置可能是在没开着云谷课堂的时候改的，等一次存储再决定
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    let settled = false;
    const decide = (s) => {
      if (settled) return;
      settled = true;
      if (shouldPlay(s)) start();
    };
    try {
      chrome.storage.local.get([KEY], (res) => decide(res && res[KEY]));
    } catch (e) {
      decide(null);
    }
    setTimeout(() => decide(null), 400); // 兜底：存储读不到就按默认
    return;
  }

  if (shouldPlay(null)) start();
})();
