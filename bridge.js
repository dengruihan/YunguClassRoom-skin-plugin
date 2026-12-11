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
