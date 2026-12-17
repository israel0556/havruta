'use strict';
/* חברותא — ממשק לקוח (SPA בעברית RTL) */
const $app = document.getElementById('app');
const $modal = document.getElementById('modal-root');
const state = { user: null, tab: 'home', chatFilter: 'all', conv: null, poll: null,
                badges: { messages: 0, notifications: 0 } };

/* ברירת מחדל: מראה כהה יוקרתי (שחור וזהב), אלא אם המשתמש בחר בהיר */
if (localStorage.getItem('khbrvt-theme') !== 'light') document.body.classList.add('dark');

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'משהו השתבש, נסו שוב');
  return data;
}

let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

const GRADS = ['linear-gradient(135deg,#7c3aed,#db2777)', 'linear-gradient(135deg,#059669,#0ea5e9)',
  'linear-gradient(135deg,#f97316,#eab308)', 'linear-gradient(135deg,#db2777,#f97316)',
  'linear-gradient(135deg,#2563eb,#7c3aed)'];
function avatarHtml(user, cls = '') {
  if (user && user.avatarUrl) return `<img class="avatar ${cls}" src="${esc(user.avatarUrl)}" alt="">`;
  const name = (user && (user.displayName || user.username)) || '?';
  let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % GRADS.length;
  return `<div class="avatar ${cls}" style="background:${GRADS[h]}">${esc(name.trim()[0] || '?')}</div>`;
}
function timeAgo(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'עכשיו';
  if (s < 3600) return 'לפני ' + Math.floor(s / 60) + ' דק׳';
  if (s < 86400) return 'לפני ' + Math.floor(s / 3600) + ' שע׳';
  if (s < 604800) return 'לפני ' + Math.floor(s / 86400) + ' ימים';
  return new Date(iso).toLocaleDateString('he-IL');
}
const clock = (iso) => new Date(iso).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });

/* שלד טעינה מנצנץ במקום טקסט "טוען…" */
const skeletonHtml = (n = 3, media = true) => Array.from({ length: n }, () => `
  <div class="skel" aria-hidden="true">
    <div class="skel-head"><div class="circle"></div>
      <div style="flex:1"><div class="line w40"></div><div class="line w70" style="margin:0"></div></div></div>
    <div class="line w90"></div><div class="line w70"></div>
    ${media ? '<div class="block"></div>' : ''}
  </div>`).join('');
const stagger = (i) => ` style="animation-delay:${Math.min(i, 8) * 65}ms"`;

function stopPoll() { if (state.poll) { clearInterval(state.poll); state.poll = null; } }
async function refreshBadges() {
  if (!state.user) return;
  try {
    state.badges = await api('/api/badges');
    document.querySelectorAll('[data-badge]').forEach((el) => {
      const n = state.badges[el.dataset.badge] || 0;
      el.textContent = n > 99 ? '99+' : n;
      el.style.display = n ? 'grid' : 'none';
    });
  } catch (e) { /* שקט */ }
}

function shell(mainHtml) {
  const t = state.tab;
  const nav = (tab, icon, label, badge) =>
    `<button class="nav-btn ${t === tab ? 'active' : ''}" data-nav="${tab}">
       <span class="ic">${icon}</span>${label}
       ${badge ? `<span class="badge" data-badge="${badge}" style="display:none"></span>` : ''}
     </button>`;
  $app.innerHTML = `
    <header class="topbar">
      <div class="logo">חברותא 💬</div>
      <button class="icon-btn" id="theme-btn" title="מצב כהה/בהיר">${document.body.classList.contains('dark') ? '☀️' : '🌙'}</button>
      <button class="icon-btn" data-nav="notifications" title="התראות">🔔
        <span class="badge" data-badge="notifications" style="display:none"></span></button>
      <button class="icon-btn" data-nav="profile" title="הפרופיל שלי" style="padding:0;overflow:hidden">
        ${avatarHtml(state.user)}</button>
    </header>
    <main id="main">${mainHtml}</main>
    <nav class="bottomnav">
      ${nav('home', '🏠', 'בית')}
      ${nav('shorts', '▶️', 'שורטס')}
      <button class="create-btn" id="create-btn" title="פוסט חדש">+</button>
      ${nav('chats', '💬', "צ'אטים", 'messages')}
      ${nav('profile', '👤', 'פרופיל')}
    </nav>`;
  $app.querySelectorAll('[data-nav]').forEach((b) =>
    b.addEventListener('click', () => go(b.dataset.nav)));
  document.getElementById('create-btn').addEventListener('click', () => openCreate());
  document.getElementById('theme-btn').addEventListener('click', () => {
    document.body.classList.toggle('dark');
    localStorage.setItem('khbrvt-theme', document.body.classList.contains('dark') ? 'dark' : 'light');
    render();
  });
  refreshBadges();
}

function go(tab) { state.tab = tab; state.conv = null; render(); }
function render() {
  stopPoll();
  if (!state.user) return renderAuth();
  if (state.conv) return renderConv();
  ({ home: renderHome, shorts: renderShorts, chats: renderChats,
     notifications: renderNotifications, profile: renderProfile }[state.tab] || renderHome)();
}

/* ---------- הרשמה / התחברות ---------- */
let authMode = 'login';
function renderAuth() {
  $app.innerHTML = `
  <div class="auth-wrap">
    <div class="auth-logo">
      <div class="mark">💬</div><h1>חברותא</h1>
      <p>פיד, שורטס, צ'אטים וקבוצות — הכול בעברית</p>
    </div>
    <form class="auth-card" id="auth-form">
      <div class="auth-tabs">
        <button type="button" data-mode="login" class="${authMode === 'login' ? 'active' : ''}">התחברות</button>
        <button type="button" data-mode="register" class="${authMode === 'register' ? 'active' : ''}">הרשמה</button>
      </div>
      <div id="auth-error"></div>
      ${authMode === 'register' ? '<input type="text" id="f-name" placeholder="שם מלא (איך שיראו אותך)" autocomplete="name">' : ''}
      <input type="text" id="f-username" placeholder="שם משתמש" autocomplete="username" required>
      <input type="password" id="f-password" placeholder="סיסמה (לפחות 6 תווים)"
             autocomplete="${authMode === 'register' ? 'new-password' : 'current-password'}" required>
      <button class="btn block" id="auth-submit">${authMode === 'register' ? 'צור חשבון 🚀' : 'התחבר'}</button>
    </form>
  </div>`;
  $app.querySelectorAll('[data-mode]').forEach((b) =>
    b.addEventListener('click', () => { authMode = b.dataset.mode; renderAuth(); }));
  document.getElementById('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('auth-submit');
    btn.disabled = true;
    try {
      const body = {
        username: document.getElementById('f-username').value.trim(),
        password: document.getElementById('f-password').value,
      };
      if (authMode === 'register')
        body.displayName = document.getElementById('f-name').value.trim();
      const { user } = await api('/api/auth/' + authMode, { method: 'POST', body });
      state.user = user; state.tab = 'home';
      toast(authMode === 'register' ? 'ברוכים הבאים לחברותא! 🎉' : 'שלום ' + user.displayName + ' 👋');
      render();
    } catch (err) {
      document.getElementById('auth-error').innerHTML = `<div class="error">${esc(err.message)}</div>`;
      btn.disabled = false;
    }
  });
}

/* ---------- פוסטים ---------- */
function postHtml(p, i = 0) {
  const mine = p.author.id === state.user.id;
  const media = !p.mediaUrl ? '' : p.mediaType === 'video'
    ? `<video class="post-media" src="${esc(p.mediaUrl)}" controls playsinline preload="metadata"></video>`
    : `<img class="post-media" src="${esc(p.mediaUrl)}" alt="" loading="lazy">`;
  return `<article class="card" data-post="${p.id}"${stagger(i)}>
    <div class="post-head">${avatarHtml(p.author)}
      <div><div class="name">${esc(p.author.displayName)}</div>
      <div class="sub">@${esc(p.author.username)} · ${timeAgo(p.createdAt)}</div></div>
      ${mine ? `<button class="icon-btn" data-del="${p.id}" title="מחיקה" style="margin-inline-start:auto">🗑️</button>` : ''}
    </div>
    ${p.text ? `<p class="post-text">${esc(p.text)}</p>` : ''}${media}
    <div class="post-actions">
      <button class="act-btn ${p.likedByMe ? 'liked' : ''}" data-like="${p.id}">
        ${p.likedByMe ? '❤️' : '🤍'} <span>${p.likeCount || ''}</span></button>
      <button class="act-btn" data-comments="${p.id}">💬 ${p.commentCount || ''} תגובות</button>
      <button class="act-btn" data-share="${p.id}">↗️ שיתוף</button>
    </div>
    <div class="comments" id="comments-${p.id}" hidden></div>
  </article>`;
}
function bindPosts(root) {
  root.querySelectorAll('[data-like]').forEach((b) => b.addEventListener('click', async () => {
    try {
      const r = await api(`/api/posts/${b.dataset.like}/like`, { method: 'POST' });
      b.classList.toggle('liked', r.liked);
      b.innerHTML = `${r.liked ? '❤️' : '🤍'} <span>${r.likeCount || ''}</span>`;
      b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
    } catch (e) { toast(e.message); }
  }));
  root.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('למחוק את הפוסט?')) return;
    try { await api(`/api/posts/${b.dataset.del}`, { method: 'DELETE' }); toast('נמחק'); render(); }
    catch (e) { toast(e.message); }
  }));
  root.querySelectorAll('[data-share]').forEach((b) => b.addEventListener('click', async () => {
    const url = location.origin + location.pathname;
    try {
      if (navigator.share) await navigator.share({ title: 'חברותא', url });
      else { await navigator.clipboard.writeText(url); toast('הקישור הועתק 📋'); }
    } catch (e) { /* בוטל */ }
  }));
  root.querySelectorAll('[data-comments]').forEach((b) =>
    b.addEventListener('click', () => toggleComments(b.dataset.comments)));
}
async function toggleComments(postId) {
  const box = document.getElementById('comments-' + postId);
  if (!box.hidden) { box.hidden = true; return; }
  box.hidden = false; box.innerHTML = '<p class="muted small">טוען תגובות…</p>';
  try {
    const { comments } = await api(`/api/posts/${postId}/comments`);
    box.innerHTML = (comments.length ? comments.map((c) => `
      <div class="comment">${avatarHtml(c.author)}
        <div class="body"><b>${esc(c.author.displayName)}</b>
        <span class="muted small">· ${timeAgo(c.createdAt)}</span>
        <p>${esc(c.text)}</p></div></div>`).join('')
      : '<p class="muted small">אין תגובות עדיין — היו הראשונים!</p>') + `
      <form class="row" data-comment-form="${postId}">
        <input type="text" placeholder="כתבו תגובה…" maxlength="500" required>
        <button class="btn small">שלח</button></form>`;
    box.querySelector('[data-comment-form]').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = e.target.querySelector('input');
      try {
        await api(`/api/posts/${postId}/comments`, { method: 'POST', body: { text: input.value } });
        box.hidden = true; toggleComments(postId);
      } catch (err) { toast(err.message); }
    });
  } catch (e) { box.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}

async function renderHome() {
  shell(skeletonHtml(3));
  try {
    const { posts } = await api('/api/posts?kind=post');
    const main = document.getElementById('main');
    main.innerHTML = posts.length ? posts.map((p, i) => postHtml(p, i)).join('')
      : `<div class="empty"><span class="big">🌱</span>הפיד ריק עדיין.<br>
         לחצו על <b>+</b> ופרסמו את הפוסט הראשון!</div>`;
    bindPosts(main);
  } catch (e) { toast(e.message); }
}

/* ---------- שורטס ---------- */
async function renderShorts() {
  shell('<div class="skel" aria-hidden="true"><div class="block" style="height:calc(100dvh - 280px);min-height:340px"></div></div>');
  try {
    const { posts } = await api('/api/posts?kind=short');
    const main = document.getElementById('main');
    if (!posts.length) {
      main.innerHTML = `<div class="empty"><span class="big">🎬</span>אין שורטס עדיין.<br>
        <button class="btn" id="up-short" style="margin-top:14px">העלה וידאו</button></div>`;
      document.getElementById('up-short').addEventListener('click', () => openCreate('short'));
      return;
    }
    main.innerHTML = `<div class="shorts">${posts.map((p) => `
      <section class="short" data-post="${p.id}">
        <video src="${esc(p.mediaUrl)}" loop playsinline muted preload="metadata"></video>
        <div class="overlay"><b>${esc(p.author.displayName)}</b>
          <span class="small">@${esc(p.author.username)}</span>
          ${p.text ? `<p class="post-text">${esc(p.text)}</p>` : ''}</div>
        <div class="side">
          <button data-like="${p.id}">${p.likedByMe ? '❤️' : '🤍'}</button>
          <span class="cnt">${p.likeCount || 0}</span>
          <button data-sound title="קול">🔇</button>
        </div>
      </section>`).join('')}</div>`;
    const videos = main.querySelectorAll('.short video');
    const io = new IntersectionObserver((entries) => entries.forEach((en) => {
      if (en.isIntersecting) en.target.play().catch(() => {});
      else en.target.pause();
    }), { threshold: 0.6 });
    videos.forEach((v) => {
      io.observe(v);
      v.addEventListener('click', () => v.paused ? v.play() : v.pause());
    });
    main.querySelectorAll('[data-sound]').forEach((b) => b.addEventListener('click', () => {
      const v = b.closest('.short').querySelector('video');
      v.muted = !v.muted; b.textContent = v.muted ? '🔇' : '🔊';
    }));
    bindPosts(main);
  } catch (e) { toast(e.message); }
}

/* ---------- יצירת פוסט / שורטס ---------- */
function fileToMedia(file) {
  return new Promise((resolve, reject) => {
    if (file.size > 10 * 1024 * 1024) return reject(new Error('הקובץ גדול מדי (מקסימום 10MB)'));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('לא הצלחנו לקרוא את הקובץ'));
    reader.onload = async () => {
      try {
        const data = String(reader.result).split(',')[1];
        resolve(await api('/api/media', { method: 'POST', body: { mime: file.type, data } }));
      } catch (e) { reject(e); }
    };
    reader.readAsDataURL(file);
  });
}
function closeModal() { $modal.innerHTML = ''; }
function openCreate(kind = 'post') {
  $modal.innerHTML = `
  <div class="modal-back" id="modal-back"><form class="modal" id="create-form">
    <h2>${kind === 'short' ? '🎬 שורטס חדש' : '✏️ פוסט חדש'}</h2>
    <div class="chips" style="margin:0">
      <button type="button" class="chip ${kind === 'post' ? 'active' : ''}" data-kind="post">פוסט</button>
      <button type="button" class="chip ${kind === 'short' ? 'active' : ''}" data-kind="short">שורטס 🎬</button>
    </div>
    <textarea id="c-text" placeholder="${kind === 'short' ? 'כיתוב לווידאו…' : 'מה חדש?'}" maxlength="1000"></textarea>
    <div id="c-preview"></div>
    <label class="btn ghost block" for="c-file">📸 הוסף תמונה / וידאו (עד 10MB)</label>
    <input type="file" id="c-file" accept="image/*,video/*" hidden>
    <div id="c-error"></div>
    <button class="btn block" id="c-submit">פרסם 🚀</button>
    <button type="button" class="btn ghost block" id="c-cancel">ביטול</button>
  </form></div>`;
  let file = null;
  document.getElementById('modal-back').addEventListener('click', (e) => {
    if (e.target.id === 'modal-back') closeModal();
  });
  document.getElementById('c-cancel').addEventListener('click', closeModal);
  $modal.querySelectorAll('[data-kind]').forEach((b) =>
    b.addEventListener('click', () => openCreate(b.dataset.kind)));
  document.getElementById('c-file').addEventListener('change', (e) => {
    file = e.target.files[0] || null;
    const box = document.getElementById('c-preview');
    if (!file) { box.innerHTML = ''; return; }
    const url = URL.createObjectURL(file);
    box.innerHTML = file.type.startsWith('video/')
      ? `<video class="preview" src="${url}" controls playsinline></video>`
      : `<img class="preview" src="${url}" alt="">`;
  });
  document.getElementById('create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('c-submit');
    btn.disabled = true; btn.textContent = 'מפרסם…';
    try {
      let mediaId = null;
      if (file) mediaId = (await fileToMedia(file)).id;
      await api('/api/posts', { method: 'POST', body: {
        kind, text: document.getElementById('c-text').value, mediaId } });
      closeModal(); toast('פורסם! 🎉');
      state.tab = kind === 'short' ? 'shorts' : 'home'; render();
    } catch (err) {
      document.getElementById('c-error').innerHTML = `<div class="error">${esc(err.message)}</div>`;
      btn.disabled = false; btn.textContent = 'פרסם 🚀';
    }
  });
}

/* ---------- צ'אטים וקבוצות ---------- */
async function renderChats() {
  shell(`<h1 class="page">צ'אטים</h1>
    <div class="row" style="margin-bottom:6px">
      <input type="text" id="user-search" placeholder="🔍 חיפוש משתמש רשום לצ'אט חדש…">
    </div>
    <div id="search-results"></div>
    <div class="chips">
      ${[['all', 'הכול'], ['dm', 'אישי'], ['groups', 'קבוצות']].map(([v, label]) =>
        `<button class="chip ${state.chatFilter === v ? 'active' : ''}" data-filter="${v}">${label}</button>`).join('')}
      <button class="chip" id="new-group" style="margin-inline-start:auto">👥 קבוצה חדשה</button>
    </div>
    <div id="chat-list">${skeletonHtml(4, false)}</div>`);
  const main = document.getElementById('main');
  main.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => {
    state.chatFilter = b.dataset.filter; renderChats();
  }));
  document.getElementById('new-group').addEventListener('click', openNewGroup);
  let searchTimer;
  document.getElementById('user-search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    const box = document.getElementById('search-results');
    if (!q) { box.innerHTML = ''; return; }
    searchTimer = setTimeout(async () => {
      try {
        const { users } = await api('/api/users/search?q=' + encodeURIComponent(q));
        box.innerHTML = users.length ? users.map((u) => `
          <button class="chat-item" data-dm="${u.id}">${avatarHtml(u)}
            <span class="grow"><span class="name">${esc(u.displayName)}</span>
            <span class="last">@${esc(u.username)}</span></span><span>💬</span></button>`).join('')
          : '<p class="muted small" style="padding:4px 6px">לא נמצא משתמש רשום בשם הזה.</p>';
        box.querySelectorAll('[data-dm]').forEach((b) => b.addEventListener('click', () =>
          openConv({ type: 'dm', id: b.dataset.dm })));
      } catch (err) { toast(err.message); }
    }, 300);
  });
  await loadChatList();
  state.poll = setInterval(() => { loadChatList(); refreshBadges(); }, 5000);
}
async function loadChatList() {
  const box = document.getElementById('chat-list');
  if (!box) return;
  try {
    const [{ chats }, { groups }] = await Promise.all([api('/api/chats'), api('/api/groups')]);
    const f = state.chatFilter;
    /* אנימציית כניסה רק בטעינה הראשונה, לא בכל רענון אוטומטי */
    const anim = box.dataset.loaded ? '' : ' anim-in';
    box.dataset.loaded = '1';
    let idx = 0;
    let html = '';
    if (f !== 'dm') html += groups.map((g) => `
      <button class="chat-item${anim}"${stagger(idx++)} data-group="${g.id}" data-member="${g.isMember ? 1 : 0}">
        <div class="avatar" style="background:linear-gradient(135deg,#7c3aed,#f97316)">${esc(g.emoji)}</div>
        <span class="grow"><span class="name">${esc(g.name)}</span>
        <span class="last">${g.isMember
          ? esc(g.lastText || g.description || 'אין הודעות עדיין')
          : esc(g.description || '') + ' · ' + g.memberCount + ' חברים'}</span></span>
        ${g.isMember
          ? `<span class="time">${g.lastAt ? clock(g.lastAt) : ''}</span>`
          : '<span class="btn small">הצטרף</span>'}
      </button>`).join('');
    if (f !== 'groups') html += chats.map((c) => `
      <button class="chat-item${anim}"${stagger(idx++)} data-dm="${c.user.id}">${avatarHtml(c.user)}
        <span class="grow"><span class="name">${esc(c.user.displayName)}</span>
        <span class="last">${esc(c.lastText)}</span></span>
        <span class="time">${clock(c.lastAt)}</span>
        ${c.unread ? `<span class="unread-dot">${c.unread}</span>` : ''}
      </button>`).join('');
    if (!html) html = `<div class="empty"><span class="big">💬</span>
      אין שיחות עדיין.<br>חפשו למעלה משתמש רשום והתחילו לצ'וטט.</div>`;
    box.innerHTML = html;
    box.querySelectorAll('[data-dm]').forEach((b) => b.addEventListener('click', () =>
      openConv({ type: 'dm', id: b.dataset.dm })));
    box.querySelectorAll('[data-group]').forEach((b) => b.addEventListener('click', async () => {
      try {
        if (b.dataset.member !== '1') {
          await api(`/api/groups/${b.dataset.group}/join`, { method: 'POST' });
          toast('הצטרפת לקבוצה 🎉');
        }
        openConv({ type: 'group', id: b.dataset.group });
      } catch (e) { toast(e.message); }
    }));
  } catch (e) { box.innerHTML = `<div class="error">${esc(e.message)}</div>`; }
}
function openNewGroup() {
  $modal.innerHTML = `
  <div class="modal-back" id="modal-back"><form class="modal" id="group-form">
    <h2>👥 קבוצה חדשה</h2>
    <input type="text" id="g-name" placeholder="שם הקבוצה" maxlength="50" required>
    <div class="row">
      <input type="text" id="g-emoji" placeholder="אימוג'י" maxlength="4" style="width:90px;flex:none">
      <input type="text" id="g-desc" placeholder="תיאור קצר (לא חובה)" maxlength="200">
    </div>
    <div id="g-error"></div>
    <button class="btn block">צור קבוצה</button>
    <button type="button" class="btn ghost block" id="g-cancel">ביטול</button>
  </form></div>`;
  document.getElementById('g-cancel').addEventListener('click', closeModal);
  document.getElementById('group-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { id } = await api('/api/groups', { method: 'POST', body: {
        name: document.getElementById('g-name').value,
        emoji: document.getElementById('g-emoji').value,
        description: document.getElementById('g-desc').value } });
      closeModal(); openConv({ type: 'group', id });
    } catch (err) {
      document.getElementById('g-error').innerHTML = `<div class="error">${esc(err.message)}</div>`;
    }
  });
}
function openConv(conv) { state.conv = conv; render(); }

async function renderConv() {
  stopPoll();
  const { type, id } = state.conv;
  $app.innerHTML = `<main>${skeletonHtml(2, false)}</main>`;
  let data;
  try {
    data = await api(type === 'dm' ? `/api/messages/dm/${id}` : `/api/messages/group/${id}`);
  } catch (e) { toast(e.message); state.conv = null; return renderChats(); }
  const title = type === 'dm' ? data.user.displayName : data.group.emoji + ' ' + data.group.name;
  const sub = type === 'dm' ? '@' + data.user.username
    : data.members.length + ' חברים · ' + (data.group.description || '');
  $app.innerHTML = `
    <header class="conv-head">
      <button class="icon-btn" id="back-btn">➡️</button>
      ${type === 'dm' ? avatarHtml(data.user)
        : `<div class="avatar" style="background:linear-gradient(135deg,#7c3aed,#f97316)">${esc(data.group.emoji)}</div>`}
      <div style="flex:1;min-width:0"><div style="font-weight:800">${esc(title)}</div>
      <div class="muted small">${esc(sub)}</div></div>
      ${type === 'group' ? '<button class="btn ghost small" id="leave-btn">עזוב</button>' : ''}
    </header>
    <div class="messages" id="messages"></div>
    <form class="composer" id="composer">
      <input type="text" id="msg-input" placeholder="כתבו הודעה…" maxlength="2000" autocomplete="off">
      <button class="send-btn" title="שלח">➤</button>
    </form>`;
  document.getElementById('back-btn').addEventListener('click', () => go('chats'));
  const leave = document.getElementById('leave-btn');
  if (leave) leave.addEventListener('click', async () => {
    if (!confirm('לעזוב את הקבוצה?')) return;
    await api(`/api/groups/${id}/leave`, { method: 'POST' }); go('chats');
  });
  let drawnCount = -1; /* כדי להנפיש רק הודעות חדשות, לא כל רענון */
  const draw = (messages) => {
    const box = document.getElementById('messages');
    if (!box) return;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
    const freshFrom = drawnCount < 0 ? Math.max(0, messages.length - 6) : drawnCount;
    drawnCount = messages.length;
    box.innerHTML = messages.length ? messages.map((m, i) => {
      const me = m.sender.id === state.user.id;
      return `<div class="bubble ${me ? 'me' : 'them'}${i >= freshFrom ? ' new-msg' : ''}"${i >= freshFrom ? stagger(i - freshFrom) : ''}>
        ${!me && type === 'group' ? `<div class="sender">${esc(m.sender.displayName)}</div>` : ''}
        ${esc(m.text)}
        <div class="meta">${clock(m.createdAt)}${me && type === 'dm' ? (m.readAt ? ' ✓✓' : ' ✓') : ''}</div>
      </div>`;
    }).join('') : '<div class="empty">אין הודעות עדיין — אמרו שלום 👋</div>';
    if (nearBottom) window.scrollTo(0, document.body.scrollHeight);
  };
  draw(data.messages);
  window.scrollTo(0, document.body.scrollHeight);
  refreshBadges();
  document.getElementById('composer').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('msg-input');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    try {
      await api(type === 'dm' ? `/api/messages/dm/${id}` : `/api/messages/group/${id}`,
        { method: 'POST', body: { text } });
      const fresh = await api(type === 'dm' ? `/api/messages/dm/${id}` : `/api/messages/group/${id}`);
      draw(fresh.messages); window.scrollTo(0, document.body.scrollHeight);
    } catch (err) { toast(err.message); input.value = text; }
  });
  state.poll = setInterval(async () => {
    try {
      const fresh = await api(type === 'dm' ? `/api/messages/dm/${id}` : `/api/messages/group/${id}`);
      draw(fresh.messages); refreshBadges();
    } catch (e) { /* שקט */ }
  }, 3000);
}

/* ---------- התראות ---------- */
async function renderNotifications() {
  shell('<h1 class="page">התראות 🔔</h1>' + skeletonHtml(3, false));
  try {
    const { notifications } = await api('/api/notifications');
    const main = document.getElementById('main');
    main.innerHTML = '<h1 class="page">התראות 🔔</h1>' + (notifications.length
      ? notifications.map((n, i) => `
        <div class="notif ${n.isRead ? '' : 'unread'}"${stagger(i)}>${avatarHtml(n.actor || {})}
          <div style="flex:1"><div>${esc(n.text)}</div>
          <div class="muted small">${timeAgo(n.createdAt)}</div></div></div>`).join('')
      : '<div class="empty"><span class="big">🔕</span>אין התראות עדיין.</div>');
    await api('/api/notifications/read', { method: 'POST' });
    refreshBadges();
  } catch (e) { toast(e.message); }
}

/* ---------- פרופיל ---------- */
async function renderProfile() {
  const u = state.user;
  shell(`
    <div class="card profile-head">${avatarHtml(u)}
      <h1 style="margin:0;font-size:24px">${esc(u.displayName)}</h1>
      <div class="muted">@${esc(u.username)}</div>
      ${u.bio ? `<p>${esc(u.bio)}</p>` : ''}
      <div class="row" style="justify-content:center;margin-top:12px">
        <button class="btn ghost small" id="edit-profile">✏️ עריכת פרופיל</button>
        <button class="btn ghost small" id="logout-btn">התנתקות</button>
      </div>
    </div>
    <h2 style="font-size:18px;margin:6px 2px 12px">הפוסטים שלי</h2>
    <div id="my-posts">${skeletonHtml(2)}</div>`);
  document.getElementById('logout-btn').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.user = null; state.tab = 'home'; render();
  });
  document.getElementById('edit-profile').addEventListener('click', openEditProfile);
  try {
    const { posts } = await api(`/api/users/${u.id}/posts`);
    const box = document.getElementById('my-posts');
    box.innerHTML = posts.length ? posts.map((p, i) => postHtml(p, i)).join('')
      : '<div class="empty">עדיין לא פרסמתם כלום.</div>';
    bindPosts(box);
  } catch (e) { toast(e.message); }
}
function openEditProfile() {
  const u = state.user;
  $modal.innerHTML = `
  <div class="modal-back" id="modal-back"><form class="modal" id="profile-form">
    <h2>✏️ עריכת פרופיל</h2>
    <label class="small muted">שם לתצוגה</label>
    <input type="text" id="p-name" value="${esc(u.displayName)}" maxlength="40">
    <label class="small muted">על עצמי</label>
    <textarea id="p-bio" maxlength="200" placeholder="כמה מילים עליכם…">${esc(u.bio)}</textarea>
    <label class="btn ghost block" for="p-avatar">📸 תמונת פרופיל חדשה</label>
    <input type="file" id="p-avatar" accept="image/*" hidden>
    <div id="p-error"></div>
    <button class="btn block" id="p-submit">שמור</button>
    <button type="button" class="btn ghost block" id="p-cancel">ביטול</button>
  </form></div>`;
  document.getElementById('p-cancel').addEventListener('click', closeModal);
  document.getElementById('profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('p-submit');
    btn.disabled = true;
    try {
      const body = { displayName: document.getElementById('p-name').value,
                     bio: document.getElementById('p-bio').value };
      const file = document.getElementById('p-avatar').files[0];
      if (file) body.avatarMediaId = (await fileToMedia(file)).id;
      const { user } = await api('/api/me', { method: 'PATCH', body });
      state.user = user; closeModal(); toast('הפרופיל עודכן ✅'); render();
    } catch (err) {
      document.getElementById('p-error').innerHTML = `<div class="error">${esc(err.message)}</div>`;
      btn.disabled = false;
    }
  });
}

/* ---------- אתחול ---------- */
(async () => {
  try {
    const { user } = await api('/api/me');
    state.user = user;
  } catch (e) { state.user = null; }
  render();
  setInterval(refreshBadges, 15000);
})();
