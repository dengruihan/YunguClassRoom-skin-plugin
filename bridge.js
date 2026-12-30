/*
 * 云谷任务 · 换肤 —— 页面主世界桥
 *
 * 内容脚本跑在隔离世界，读不到页面自己的 window.g_app._store（平台的任务列表数据在里
 * 面），所以排序必须由这个文件代劳：它由 manifest 以 world: "MAIN" 注入，和平台代码在
 * 同一个 JS 环境里。
 *
 * 协议（都用 window.postMessage，同一个 frame 内隔离世界与主世界互相可达）：
 *   内容脚本 → 桥：{ yts: 'yts-bridge', dir: 'c2p', id, name: 'ping' | 'dispatch', payload }
 *   桥 → 内容脚本：{ yts: 'yts-bridge', dir: 'p2c', name: 'state', payload: 快照 }
 *                 { yts: 'yts-bridge', dir: 'p2c', name: 'res', payload: { id, ok } }
 *                 { yts: 'yts-bridge', dir: 'p2c', name: 'overview', payload: { url, body } }
 */
(() => {
  'use strict';
  if (window.__YTS_BRIDGE__) return;
  window.__YTS_BRIDGE__ = true;

  const TAG = 'yts-bridge';
  let ours = null; // 我们写进 store 的那份 AllTasks，用来判断平台有没有自己刷过列表
  let subbed = false;

  function getStore() {
    try {
      const g = window.g_app;
      return g && g._store ? g._store : null;
    } catch (e) {
      return null;
    }
  }

  function snapshot() {
    const s = getStore();
    if (!s) return { ready: false };
    let st = null;
    try {
      st = s.getState().task || null;
    } catch (e) {
      st = null;
    }
    if (!st) return { ready: false };
    const all = st.AllTasks || null;
    return {
      ready: true,
      status: typeof st.activeTab === 'number' ? st.activeTab : null,
      courseId: st.courseId === null || st.courseId === undefined ? '' : String(st.courseId),
      keyWord: st.keyWord === null || st.keyWord === undefined ? '' : String(st.keyWord),
      semesterId: st.semesterId === null || st.semesterId === undefined ? '' : String(st.semesterId),
      total: all && Number(all.total) ? Number(all.total) : 0,
      ours: !!ours && all === ours,
    };
  }

  function post(name, payload) {
    try {
      window.postMessage({ yts: TAG, dir: 'p2c', name: name, payload: payload }, '*');
    } catch (e) { /* 忽略 */ }
  }

  function push() {
    post('state', snapshot());
  }

  function ensureSub() {
    if (subbed) return;
    const s = getStore();
    if (!s || typeof s.subscribe !== 'function') return;
    subbed = true;
    s.subscribe(push);
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.yts !== TAG || e.data.dir !== 'c2p') return;
    const msg = e.data;
    if (msg.name === 'ping') {
      ensureSub();
      post('res', { id: msg.id, ok: true });
      push();
      return;
    }
    if (msg.name === 'notice-refresh') {
      // 让平台自己重新拉一次未读数：徽标是 React 读 store 渲染的，store 变了它自己会更新。
      // 单独一个消息名，不走 dispatch 分支，免得把排序用的 ours 标记清掉。
      const s = getStore();
      let ok = false;
      try {
        if (s) {
          s.dispatch({ type: 'user/getNoticeNumber' });
          ok = true;
        }
      } catch (err) {
        ok = false;
      }
      post('res', { id: msg.id, ok: ok });
      return;
    }
    if (msg.name === 'dispatch') {
      const s = getStore();
      const p = msg.payload || {};
      if (!s || !p.action) {
        post('res', { id: msg.id, ok: false });
        return;
      }
      ours = p.ours ? p.action.AllTasks || null : null;
      try {
        s.dispatch(p.action);
        post('res', { id: msg.id, ok: true });
      } catch (err) {
        post('res', { id: msg.id, ok: false });
      }
      push();
    }
  });

  ensureSub();
  setInterval(ensureSub, 1000); // 平台的 store 可能比这个脚本晚出现
  push();
})();

/*
 * 学情总览（#/studentCourse）的雷达图数据来自 /api/listLearningOverview，其中
 * 「我的成绩 / 最高分 / 平均分 / 最低分 / 中位数」是 RSA 密文，页面拿到后自己解密再画成
 * canvas，而且那个图没配 tooltip，界面上读不到数值。
 *
 * 这里只做一件事：把页面自己那次请求的响应原样转给内容脚本（不额外发请求、不改响应），
 * 由内容脚本用同一个算法解密后追加一张表。fetch 和 XHR 都挂，平台换请求层也不怕。
 */
(() => {
  'use strict';
  if (window.__YTS_XQ__) return;
  window.__YTS_XQ__ = true;

  const TAG = 'yts-bridge';
  const HIT = 'listLearningOverview';
  // 站内信的「已读 / 全部已读」：新版站内信页面标记已读后只改自己的 state，不回写外层布局
  // 读着的 user.unreadTotal，所以左下角那个未读徽标要刷新页面才会消失。
  const READ = /\/api\/messageCenter\/(read|readAll)(\?|$)/i;

  function hit(u) {
    return typeof u === 'string' && u.indexOf(HIT) > -1;
  }

  function isRead(u) {
    return typeof u === 'string' && READ.test(u);
  }

  function post(url, body) {
    try {
      window.postMessage({ yts: TAG, dir: 'p2c', name: 'overview', payload: { url: String(url), body: body } }, '*');
    } catch (e) { /* 忽略 */ }
  }

  // 任务详情页的成绩数据（得分 / 满分 / 等级 / 评语 / 分指标）：同样原样转给内容脚本，
  // 不额外发请求。fileList 和 comment 是它的子路径，这边用不上。
  const HIT_ACH = '/api/student/getAchievementDetail';

  function hitAch(u) {
    return typeof u === 'string' && u.indexOf(HIT_ACH) > -1 && u.indexOf('fileList') < 0 && u.indexOf('comment') < 0;
  }

  function postAch(url, body) {
    try {
      window.postMessage({ yts: TAG, dir: 'p2c', name: 'achievement', payload: { url: String(url), body: body } }, '*');
    } catch (e) { /* 忽略 */ }
  }

  function postRead(url) {
    try {
      window.postMessage({ yts: TAG, dir: 'p2c', name: 'notice-read', payload: { url: String(url) } }, '*');
    } catch (e) { /* 忽略 */ }
  }

  try {
    const of = window.fetch;
    if (typeof of === 'function') {
      window.fetch = function (input) {
        let url = '';
        try {
          url = typeof input === 'string' ? input : (input && input.url) || '';
        } catch (e) {
          url = '';
        }
        const p = of.apply(this, arguments);
        if (hit(url) && p && typeof p.then === 'function') {
          p.then(
            (res) => {
              try {
                res.clone().text().then((t) => { post(url, t); }, () => {});
              } catch (e) { /* 忽略 */ }
            },
            () => {}
          );
        }
        if (hitAch(url) && p && typeof p.then === 'function') {
          p.then(
            (res) => {
              try {
                res.clone().text().then((t) => { postAch(url, t); }, () => {});
              } catch (e) { /* 忽略 */ }
            },
            () => {}
          );
        }
        if (isRead(url) && p && typeof p.then === 'function') {
          p.then(
            (res) => { if (res && res.ok) postRead(url); },
            () => {}
          );
        }
        return p;
      };
    }
  } catch (e) { /* 忽略 */ }

  try {
    const P = XMLHttpRequest.prototype;
    const oOpen = P.open;
    const oSend = P.send;
    P.open = function (method, url) {
      try { this.__ytsUrl = url; } catch (e) { /* 忽略 */ }
      return oOpen.apply(this, arguments);
    };
    P.send = function () {
      try {
        if (hit(this.__ytsUrl)) {
          const xhr = this;
          xhr.addEventListener('load', () => {
            let t = '';
            try { t = xhr.responseText; } catch (e) { t = ''; }
            if (t) post(xhr.__ytsUrl, t);
          });
        }
        if (hitAch(this.__ytsUrl)) {
          const xhr = this;
          xhr.addEventListener('load', () => {
            let t = '';
            try { t = xhr.responseText; } catch (e) { t = ''; }
            if (t) postAch(xhr.__ytsUrl, t);
          });
        }
        if (isRead(this.__ytsUrl)) {
          const xhr = this;
          xhr.addEventListener('load', () => {
            if (xhr.status >= 200 && xhr.status < 300) postRead(xhr.__ytsUrl);
          });
        }
      } catch (e) { /* 忽略 */ }
      return oSend.apply(this, arguments);
    };
  } catch (e) { /* 忽略 */ }
})();

/*
 * 两件和「切换不露加载」有关的事：
 * 1) 数一数还有几个请求在路上，告诉内容脚本。页面「就绪」要等请求都回来才算，不然会把
 *    只加载了一半的内容亮出来。只计数，不看内容。
 * 2) 平台点任务是建一个 <a target="_blank"> 再 .click()，新开标签页从头加载。这里拦下来，
 *    交给外壳在当前页展开。Ctrl / ⌘ / Shift / 中键点的照旧新开。
 */
(() => {
  'use strict';
  if (window.__YTS_FLOW__) return;
  window.__YTS_FLOW__ = true;

  const TAG = 'yts-bridge';
  let flying = 0;
  let told = false;
  let timer = 0;

  function say(name, payload) {
    try {
      window.postMessage({ yts: TAG, dir: 'p2c', name: name, payload: payload }, '*');
    } catch (e) { /* 忽略 */ }
  }

  function tell() {
    timer = 0;
    const busy = flying > 0;
    if (busy === told) return;
    told = busy;
    say('net', { busy: busy });
  }

  function count(n) {
    flying = Math.max(0, flying + n);
    // 开始立刻说；结束等一拍，接口常常一个接一个
    if (flying > 0) { clearTimeout(timer); tell(); }
    else if (!timer || told) { clearTimeout(timer); timer = setTimeout(tell, 60); }
  }

  // 提交、修改、撤回成果：收起详情后列表要换新的。埋点和读接口不算
  const WRITE = /\/api\/(?!.*(?:log|track|monitor|report|pageView)).*(?:submit|commit|save|update|delete|remove|confirm|modify|finish)/i;

  function wrote(method, url) {
    if (!/^(POST|PUT|DELETE|PATCH)$/i.test(method || 'GET') || !WRITE.test(String(url || ''))) return;
    say('wrote', {});
  }

  try {
    const of = window.fetch;
    if (typeof of === 'function') {
      window.fetch = function (input, init) {
        let url = '';
        let method = 'GET';
        try {
          url = typeof input === 'string' ? input : String((input && input.url) || input || '');
          method = (init && init.method) || (input && input.method) || 'GET';
        } catch (e) { url = ''; }
        const p = of.apply(this, arguments);
        if (p && typeof p.then === 'function') {
          count(1);
          p.then((res) => { count(-1); if (res && res.ok) wrote(method, url); }, () => count(-1));
        }
        return p;
      };
    }
  } catch (e) { /* 忽略 */ }

  try {
    const P = XMLHttpRequest.prototype;
    const oOpen = P.open;
    const oSend = P.send;
    P.open = function (method, url) {
      try { this.__ytsReq = [method, url]; } catch (e) { /* 忽略 */ }
      return oOpen.apply(this, arguments);
    };
    P.send = function () {
      const xhr = this;
      let on = false;
      try {
        xhr.addEventListener('loadend', () => {
          if (on) count(-1);
          on = false;
          const q = xhr.__ytsReq || [];
          if (xhr.status >= 200 && xhr.status < 300) wrote(q[0], q[1]);
        }, { once: true });
      } catch (e) { /* 忽略 */ }
      const r = oSend.apply(this, arguments); // 抛错就不计数
      on = true;
      count(1);
      return r;
    };
  } catch (e) { /* 忽略 */ }

  /* ---- 点任务 ---- */
  const PATH = /^\/classroom\/student\/tasks\/(\d+)\/?$/;
  let last = { t: 0, el: null, mod: false };

  document.addEventListener('click', (e) => {
    last = { t: Date.now(), el: e.target, mod: e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0 };
  }, true);

  // 列表里已有的信息：标题、截止时间、说明。拿不到就算了，外壳会用占位块
  function known(id) {
    let hit = null;
    try {
      const all = window.g_app._store.getState().task.AllTasks;
      const walk = (o, d) => {
        if (hit || !o || typeof o !== 'object' || d > 5) return;
        if (Array.isArray(o)) { o.forEach((x) => walk(x, d + 1)); return; }
        if (String(o.taskPublishId) === id) { hit = o; return; }
        if (o.data) walk(o.data, d + 1);
        if (o.taskList) walk(o.taskList, d + 1);
      };
      walk(all, 0);
    } catch (e) { hit = null; }
    return hit;
  }

  function hand(href) {
    let u = null;
    try { u = new URL(href, location.href); } catch (e) { return false; }
    const m = PATH.exec(u.pathname);
    if (!m || u.origin !== location.origin) return false;
    if (!document.documentElement.classList.contains('yts-on')) return false;
    if (Date.now() - last.t < 1500 && last.mod) return false;
    try {
      // 只有外壳页接得住；详情页单独开着时照旧
      const p = window.top.location.pathname;
      if ((p !== '/' && p !== '/index.html') || !window.top.document.documentElement.classList.contains('yts-on')) return false;
    } catch (e) { return false; }
    if (window.name === 'yts-detail') return false;
    const el = last.el && last.el.isConnected && Date.now() - last.t < 1500 ? last.el : null;
    const card = el && el.closest ? el.closest('[class*="studentTabCardBox___"], [class*="studentCard___"], [role="button"], li, button') : null;
    const r = card ? card.getBoundingClientRect() : null;
    const k = known(m[1]);
    try {
      window.top.postMessage({
        yts: TAG,
        dir: 'p2c',
        name: 'detail-open',
        payload: {
          url: u.href,
          rect: r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null,
          title: k ? k.title : '',
          deadline: k ? k.deadlineTimeMillis : null,
          html: k ? k.taskDescription : '',
        },
      }, location.origin);
      return true;
    } catch (e) { return false; }
  }

  try {
    const oClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.target === '_blank' && hand(this.href)) return undefined;
      return oClick.apply(this, arguments);
    };
    const oOpenWin = window.open;
    window.open = function (url, target) {
      if (url && (!target || target === '_blank') && hand(String(url))) return null;
      return oOpenWin.apply(this, arguments);
    };
  } catch (e) { /* 忽略 */ }
})();
