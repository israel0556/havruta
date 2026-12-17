'use strict';
/* חברותא — שרת Express: הרשמה/התחברות, פיד, שורטס, צ'אטים, קבוצות, התראות. */
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const db = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const MAX_MEDIA_BYTES = 10 * 1024 * 1024; // 10MB לתמונה/וידאו
const SESSION_DAYS = 30;

app.disable('x-powered-by');
app.use(express.json({ limit: '16mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function publicUser(u) {
  return {
    id: u.id, username: u.username, displayName: u.display_name,
    bio: u.bio || '', avatarUrl: u.avatar_media_id ? '/api/media/' + u.avatar_media_id : null,
    createdAt: u.created_at,
  };
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
async function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await db.q('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
    [sha256(token), userId, expires, now()]);
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie',
    `khbrvt_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`);
}
async function auth(req, res, next) {
  try {
    const token = parseCookies(req).khbrvt_session;
    if (!token) return res.status(401).json({ error: 'צריך להתחבר' });
    const row = await db.one(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`, [sha256(token), now()]);
    if (!row) return res.status(401).json({ error: 'ההתחברות פגה, התחברו שוב' });
    req.user = row;
    next();
  } catch (e) { next(e); }
}
async function notify(userId, actorId, type, text, refId) {
  if (!userId || userId === actorId) return;
  await db.q(`INSERT INTO notifications (id, user_id, actor_id, type, text, ref_id, is_read, created_at)
              VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
    [uid(), userId, actorId, type, text, refId || null, now()]);
}
// הגבלת ניסיונות התחברות/הרשמה לפי IP
const attempts = new Map();
function rateLimit(req, res, next) {
  const key = req.ip || 'unknown';
  const t = Date.now();
  const list = (attempts.get(key) || []).filter((x) => t - x < 10 * 60 * 1000);
  if (list.length >= 30) return res.status(429).json({ error: 'יותר מדי ניסיונות, נסו שוב בעוד כמה דקות' });
  list.push(t); attempts.set(key, list); next();
}
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

app.get('/api/health', (req, res) => res.json({ ok: true, db: db.mode, time: now() }));

app.post('/api/auth/register', rateLimit, wrap(async (req, res) => {
  const username = clean(req.body.username, 24);
  const displayName = clean(req.body.displayName, 40) || username;
  const password = String(req.body.password || '');
  if (!/^[\p{L}\p{N}._-]{3,24}$/u.test(username))
    return res.status(400).json({ error: 'שם משתמש: 3–24 תווים, אותיות/מספרים/._- בלבד' });
  if (password.length < 6)
    return res.status(400).json({ error: 'הסיסמה חייבת להכיל לפחות 6 תווים' });
  const exists = await db.one('SELECT id FROM users WHERE username_lower = ?', [username.toLowerCase()]);
  if (exists) return res.status(409).json({ error: 'שם המשתמש תפוס, בחרו אחר' });
  const salt = crypto.randomBytes(16).toString('hex');
  const user = {
    id: uid(), username, username_lower: username.toLowerCase(), display_name: displayName,
    bio: '', avatar_media_id: null, created_at: now(),
  };
  await db.q(`INSERT INTO users (id, username, username_lower, display_name, bio, avatar_media_id, pass_salt, pass_hash, created_at)
              VALUES (?, ?, ?, ?, '', NULL, ?, ?, ?)`,
    [user.id, username, user.username_lower, displayName, salt, hashPassword(password, salt), user.created_at]);
  await startSession(res, user.id);
  res.status(201).json({ user: publicUser(user) });
}));

app.post('/api/auth/login', rateLimit, wrap(async (req, res) => {
  const username = clean(req.body.username, 24).toLowerCase();
  const password = String(req.body.password || '');
  const user = await db.one('SELECT * FROM users WHERE username_lower = ?', [username]);
  if (!user) return res.status(401).json({ error: 'שם משתמש או סיסמה שגויים' });
  const candidate = Buffer.from(hashPassword(password, user.pass_salt), 'hex');
  const actual = Buffer.from(user.pass_hash, 'hex');
  if (candidate.length !== actual.length || !crypto.timingSafeEqual(candidate, actual))
    return res.status(401).json({ error: 'שם משתמש או סיסמה שגויים' });
  await startSession(res, user.id);
  res.json({ user: publicUser(user) });
}));

app.post('/api/auth/logout', wrap(async (req, res) => {
  const token = parseCookies(req).khbrvt_session;
  if (token) await db.q('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
  res.setHeader('Set-Cookie', 'khbrvt_session=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
}));

app.get('/api/me', auth, (req, res) => res.json({ user: publicUser(req.user) }));

app.patch('/api/me', auth, wrap(async (req, res) => {
  const displayName = clean(req.body.displayName, 40) || req.user.display_name;
  const bio = clean(req.body.bio, 200);
  let avatar = req.user.avatar_media_id;
  if (req.body.avatarMediaId !== undefined) {
    avatar = req.body.avatarMediaId || null;
    if (avatar) {
      const m = await db.one('SELECT id FROM media WHERE id = ? AND owner_id = ?', [avatar, req.user.id]);
      if (!m) return res.status(400).json({ error: 'תמונת הפרופיל לא נמצאה' });
    }
  }
  await db.q('UPDATE users SET display_name = ?, bio = ?, avatar_media_id = ? WHERE id = ?',
    [displayName, bio, avatar, req.user.id]);
  const fresh = await db.one('SELECT * FROM users WHERE id = ?', [req.user.id]);
  res.json({ user: publicUser(fresh) });
}));

app.get('/api/users/search', auth, wrap(async (req, res) => {
  const term = '%' + clean(req.query.q, 40).toLowerCase() + '%';
  const rows = await db.q(
    `SELECT * FROM users WHERE id <> ? AND (username_lower LIKE ? OR LOWER(display_name) LIKE ?)
     ORDER BY display_name LIMIT 20`, [req.user.id, term, term]);
  res.json({ users: rows.map(publicUser) });
}));

// ---- מדיה (תמונה/וידאו נשמרים במסד הנתונים, עד 10MB) ----
app.post('/api/media', auth, wrap(async (req, res) => {
  const mime = clean(req.body.mime, 60);
  const data = String(req.body.data || '');
  if (!/^(image|video)\//.test(mime)) return res.status(400).json({ error: 'אפשר להעלות רק תמונה או וידאו' });
  if (!/^[A-Za-z0-9+/=]+$/.test(data)) return res.status(400).json({ error: 'הקובץ פגום' });
  if (data.length * 0.75 > MAX_MEDIA_BYTES) return res.status(413).json({ error: 'הקובץ גדול מדי (מקסימום 10MB)' });
  const id = uid();
  await db.q('INSERT INTO media (id, owner_id, mime, data_b64, created_at) VALUES (?, ?, ?, ?, ?)',
    [id, req.user.id, mime, data, now()]);
  res.status(201).json({ id, url: '/api/media/' + id, mime });
}));

app.get('/api/media/:id', wrap(async (req, res) => {
  const m = await db.one('SELECT mime, data_b64 FROM media WHERE id = ?', [req.params.id]);
  if (!m) return res.status(404).json({ error: 'לא נמצא' });
  const buf = Buffer.from(m.data_b64, 'base64');
  res.setHeader('Content-Type', m.mime);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('Content-Length', buf.length);
  res.send(buf);
}));

// ---- פוסטים ושורטס ----
function postJson(r) {
  return {
    id: r.id, kind: r.kind, text: r.text,
    mediaUrl: r.media_id ? '/api/media/' + r.media_id : null, mediaType: r.media_type,
    createdAt: r.created_at, likeCount: Number(r.like_count), commentCount: Number(r.comment_count),
    likedByMe: Number(r.liked) > 0,
    author: { id: r.user_id, username: r.username, displayName: r.display_name,
              avatarUrl: r.avatar_media_id ? '/api/media/' + r.avatar_media_id : null },
  };
}
const POST_SELECT = `SELECT p.*, u.username, u.display_name, u.avatar_media_id,
  (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id) AS like_count,
  (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comment_count,
  (SELECT COUNT(*) FROM likes l2 WHERE l2.post_id = p.id AND l2.user_id = ?) AS liked
  FROM posts p JOIN users u ON u.id = p.user_id`;

app.get('/api/posts', auth, wrap(async (req, res) => {
  const kind = req.query.kind === 'short' ? 'short' : 'post';
  const rows = await db.q(POST_SELECT + ' WHERE p.kind = ? ORDER BY p.created_at DESC LIMIT 100',
    [req.user.id, kind]);
  res.json({ posts: rows.map(postJson) });
}));

app.get('/api/users/:id/posts', auth, wrap(async (req, res) => {
  const rows = await db.q(POST_SELECT + ' WHERE p.user_id = ? ORDER BY p.created_at DESC LIMIT 100',
    [req.user.id, req.params.id]);
  res.json({ posts: rows.map(postJson) });
}));

app.post('/api/posts', auth, wrap(async (req, res) => {
  const kind = req.body.kind === 'short' ? 'short' : 'post';
  const text = clean(req.body.text, 1000);
  const mediaId = req.body.mediaId || null;
  let mediaType = null;
  if (mediaId) {
    const m = await db.one('SELECT mime FROM media WHERE id = ? AND owner_id = ?', [mediaId, req.user.id]);
    if (!m) return res.status(400).json({ error: 'המדיה לא נמצאה' });
    mediaType = m.mime.startsWith('video/') ? 'video' : 'image';
  }
  if (kind === 'short' && mediaType !== 'video')
    return res.status(400).json({ error: 'שורטס חייב לכלול וידאו' });
  if (!text && !mediaId) return res.status(400).json({ error: 'כתבו משהו או צרפו תמונה/וידאו' });
  const id = uid();
  await db.q('INSERT INTO posts (id, user_id, kind, text, media_id, media_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, req.user.id, kind, text, mediaId, mediaType, now()]);
  const row = await db.one(POST_SELECT + ' WHERE p.id = ?', [req.user.id, id]);
  res.status(201).json({ post: postJson(row) });
}));

app.delete('/api/posts/:id', auth, wrap(async (req, res) => {
  const post = await db.one('SELECT * FROM posts WHERE id = ?', [req.params.id]);
  if (!post) return res.status(404).json({ error: 'הפוסט לא נמצא' });
  if (post.user_id !== req.user.id) return res.status(403).json({ error: 'אפשר למחוק רק פוסטים שלך' });
  await db.q('DELETE FROM likes WHERE post_id = ?', [post.id]);
  await db.q('DELETE FROM comments WHERE post_id = ?', [post.id]);
  await db.q('DELETE FROM posts WHERE id = ?', [post.id]);
  res.json({ ok: true });
}));

app.post('/api/posts/:id/like', auth, wrap(async (req, res) => {
  const post = await db.one('SELECT * FROM posts WHERE id = ?', [req.params.id]);
  if (!post) return res.status(404).json({ error: 'הפוסט לא נמצא' });
  const existing = await db.one('SELECT post_id FROM likes WHERE post_id = ? AND user_id = ?',
    [post.id, req.user.id]);
  let liked;
  if (existing) {
    await db.q('DELETE FROM likes WHERE post_id = ? AND user_id = ?', [post.id, req.user.id]);
    liked = false;
  } else {
    await db.q('INSERT INTO likes (post_id, user_id, created_at) VALUES (?, ?, ?)', [post.id, req.user.id, now()]);
    liked = true;
    await notify(post.user_id, req.user.id, 'like', req.user.display_name + ' אהב/ה את הפוסט שלך ❤️', post.id);
  }
  const c = await db.one('SELECT COUNT(*) AS n FROM likes WHERE post_id = ?', [post.id]);
  res.json({ liked, likeCount: Number(c.n) });
}));

app.get('/api/posts/:id/comments', auth, wrap(async (req, res) => {
  const rows = await db.q(
    `SELECT c.*, u.username, u.display_name, u.avatar_media_id FROM comments c
     JOIN users u ON u.id = c.user_id WHERE c.post_id = ? ORDER BY c.created_at ASC LIMIT 200`,
    [req.params.id]);
  res.json({ comments: rows.map((r) => ({
    id: r.id, text: r.text, createdAt: r.created_at,
    author: { id: r.user_id, username: r.username, displayName: r.display_name,
              avatarUrl: r.avatar_media_id ? '/api/media/' + r.avatar_media_id : null },
  })) });
}));

app.post('/api/posts/:id/comments', auth, wrap(async (req, res) => {
  const text = clean(req.body.text, 500);
  if (!text) return res.status(400).json({ error: 'כתבו תגובה' });
  const post = await db.one('SELECT * FROM posts WHERE id = ?', [req.params.id]);
  if (!post) return res.status(404).json({ error: 'הפוסט לא נמצא' });
  const id = uid();
  await db.q('INSERT INTO comments (id, post_id, user_id, text, created_at) VALUES (?, ?, ?, ?, ?)',
    [id, post.id, req.user.id, text, now()]);
  await notify(post.user_id, req.user.id, 'comment',
    req.user.display_name + ' הגיב/ה: ' + text.slice(0, 60), post.id);
  res.status(201).json({ ok: true, id });
}));

// ---- צ'אטים פרטיים וקבוצות ----
function msgJson(r) {
  return {
    id: r.id, text: r.text, createdAt: r.created_at, readAt: r.read_at,
    sender: { id: r.sender_id, username: r.username, displayName: r.display_name,
              avatarUrl: r.avatar_media_id ? '/api/media/' + r.avatar_media_id : null },
  };
}
const MSG_SELECT = `SELECT m.*, u.username, u.display_name, u.avatar_media_id
  FROM messages m JOIN users u ON u.id = m.sender_id`;

app.get('/api/chats', auth, wrap(async (req, res) => {
  const me = req.user.id;
  const rows = await db.q(
    `SELECT m.*, u.username, u.display_name, u.avatar_media_id FROM messages m
     JOIN users u ON u.id = CASE WHEN m.sender_id = ? THEN m.recipient_id ELSE m.sender_id END
     WHERE m.group_id IS NULL AND (m.sender_id = ? OR m.recipient_id = ?)
     ORDER BY m.created_at DESC LIMIT 500`, [me, me, me]);
  const byPartner = new Map();
  for (const r of rows) {
    const partnerId = r.sender_id === me ? r.recipient_id : r.sender_id;
    if (!byPartner.has(partnerId)) {
      byPartner.set(partnerId, {
        user: { id: partnerId, username: r.username, displayName: r.display_name,
                avatarUrl: r.avatar_media_id ? '/api/media/' + r.avatar_media_id : null },
        lastText: r.text, lastAt: r.created_at, unread: 0,
      });
    }
    if (r.recipient_id === me && !r.read_at) byPartner.get(partnerId).unread++;
  }
  res.json({ chats: [...byPartner.values()] });
}));

app.get('/api/messages/dm/:userId', auth, wrap(async (req, res) => {
  const other = await db.one('SELECT * FROM users WHERE id = ?', [req.params.userId]);
  if (!other) return res.status(404).json({ error: 'המשתמש לא נמצא' });
  await db.q('UPDATE messages SET read_at = ? WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL',
    [now(), other.id, req.user.id]);
  const rows = await db.q(
    MSG_SELECT + ` WHERE m.group_id IS NULL AND
      ((m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?))
      ORDER BY m.created_at ASC LIMIT 300`,
    [req.user.id, other.id, other.id, req.user.id]);
  res.json({ user: publicUser(other), messages: rows.map(msgJson) });
}));

app.post('/api/messages/dm/:userId', auth, wrap(async (req, res) => {
  const text = clean(req.body.text, 2000);
  if (!text) return res.status(400).json({ error: 'כתבו הודעה' });
  if (req.params.userId === req.user.id) return res.status(400).json({ error: 'אי אפשר לשלוח הודעה לעצמך' });
  const other = await db.one('SELECT id FROM users WHERE id = ?', [req.params.userId]);
  if (!other) return res.status(404).json({ error: 'המשתמש לא נמצא' });
  const id = uid();
  await db.q(`INSERT INTO messages (id, sender_id, recipient_id, group_id, text, read_at, created_at)
              VALUES (?, ?, ?, NULL, ?, NULL, ?)`, [id, req.user.id, other.id, text, now()]);
  await notify(other.id, req.user.id, 'message',
    req.user.display_name + ' שלח/ה לך הודעה 💬', req.user.id);
  res.status(201).json({ ok: true, id });
}));

app.get('/api/groups', auth, wrap(async (req, res) => {
  const rows = await db.q(
    `SELECT g.*,
       (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS member_count,
       (SELECT COUNT(*) FROM group_members gm2 WHERE gm2.group_id = g.id AND gm2.user_id = ?) AS is_member,
       (SELECT m.text FROM messages m WHERE m.group_id = g.id ORDER BY m.created_at DESC LIMIT 1) AS last_text,
       (SELECT m.created_at FROM messages m WHERE m.group_id = g.id ORDER BY m.created_at DESC LIMIT 1) AS last_at
     FROM groups_tbl g ORDER BY g.created_at ASC`, [req.user.id]);
  res.json({ groups: rows.map((r) => ({
    id: r.id, name: r.name, emoji: r.emoji, description: r.description,
    memberCount: Number(r.member_count), isMember: Number(r.is_member) > 0,
    lastText: r.last_text, lastAt: r.last_at,
  })) });
}));

app.post('/api/groups', auth, wrap(async (req, res) => {
  const name = clean(req.body.name, 50);
  if (name.length < 2) return res.status(400).json({ error: 'שם קבוצה קצר מדי' });
  const id = uid();
  await db.q('INSERT INTO groups_tbl (id, name, emoji, description, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id, name, clean(req.body.emoji, 8) || '💬', clean(req.body.description, 200), req.user.id, now()]);
  await db.q('INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)', [id, req.user.id, now()]);
  res.status(201).json({ ok: true, id });
}));

app.post('/api/groups/:id/join', auth, wrap(async (req, res) => {
  const g = await db.one('SELECT id FROM groups_tbl WHERE id = ?', [req.params.id]);
  if (!g) return res.status(404).json({ error: 'הקבוצה לא נמצאה' });
  const member = await db.one('SELECT group_id FROM group_members WHERE group_id = ? AND user_id = ?',
    [g.id, req.user.id]);
  if (!member) await db.q('INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)',
    [g.id, req.user.id, now()]);
  res.json({ ok: true });
}));

app.post('/api/groups/:id/leave', auth, wrap(async (req, res) => {
  await db.q('DELETE FROM group_members WHERE group_id = ? AND user_id = ?', [req.params.id, req.user.id]);
  res.json({ ok: true });
}));

async function requireMember(req, res) {
  const g = await db.one('SELECT * FROM groups_tbl WHERE id = ?', [req.params.id]);
  if (!g) { res.status(404).json({ error: 'הקבוצה לא נמצאה' }); return null; }
  const member = await db.one('SELECT group_id FROM group_members WHERE group_id = ? AND user_id = ?',
    [g.id, req.user.id]);
  if (!member) { res.status(403).json({ error: 'צריך להצטרף לקבוצה קודם' }); return null; }
  return g;
}

app.get('/api/messages/group/:id', auth, wrap(async (req, res) => {
  const g = await requireMember(req, res);
  if (!g) return;
  const rows = await db.q(MSG_SELECT + ' WHERE m.group_id = ? ORDER BY m.created_at ASC LIMIT 300', [g.id]);
  const members = await db.q(
    `SELECT u.* FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = ?`, [g.id]);
  res.json({
    group: { id: g.id, name: g.name, emoji: g.emoji, description: g.description },
    members: members.map(publicUser), messages: rows.map(msgJson),
  });
}));

app.post('/api/messages/group/:id', auth, wrap(async (req, res) => {
  const g = await requireMember(req, res);
  if (!g) return;
  const text = clean(req.body.text, 2000);
  if (!text) return res.status(400).json({ error: 'כתבו הודעה' });
  const id = uid();
  await db.q(`INSERT INTO messages (id, sender_id, recipient_id, group_id, text, read_at, created_at)
              VALUES (?, ?, NULL, ?, ?, NULL, ?)`, [id, req.user.id, g.id, text, now()]);
  res.status(201).json({ ok: true, id });
}));

// ---- התראות ותגים ----
app.get('/api/notifications', auth, wrap(async (req, res) => {
  const rows = await db.q(
    `SELECT n.*, u.display_name AS actor_name, u.avatar_media_id AS actor_avatar
     FROM notifications n LEFT JOIN users u ON u.id = n.actor_id
     WHERE n.user_id = ? ORDER BY n.created_at DESC LIMIT 100`, [req.user.id]);
  res.json({ notifications: rows.map((r) => ({
    id: r.id, type: r.type, text: r.text, refId: r.ref_id,
    isRead: Number(r.is_read) > 0, createdAt: r.created_at,
    actor: r.actor_id ? { id: r.actor_id, displayName: r.actor_name,
      avatarUrl: r.actor_avatar ? '/api/media/' + r.actor_avatar : null } : null,
  })) });
}));

app.post('/api/notifications/read', auth, wrap(async (req, res) => {
  await db.q('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0', [req.user.id]);
  res.json({ ok: true });
}));

app.get('/api/badges', auth, wrap(async (req, res) => {
  const m = await db.one(
    'SELECT COUNT(*) AS n FROM messages WHERE recipient_id = ? AND group_id IS NULL AND read_at IS NULL',
    [req.user.id]);
  const n = await db.one(
    'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0', [req.user.id]);
  res.json({ messages: Number(m.n), notifications: Number(n.n) });
}));

// ---- ממשק ----
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'לא נמצא' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  if (err && err.type === 'entity.too.large')
    return res.status(413).json({ error: 'הקובץ גדול מדי (מקסימום 10MB)' });
  res.status(500).json({ error: 'שגיאת שרת, נסו שוב' });
});

db.init()
  .then(() => app.listen(PORT, () => {
    console.log(`חברותא רצה על פורט ${PORT} | מסד נתונים: ${db.mode}`);
  }))
  .catch((e) => { console.error('שגיאה באתחול מסד הנתונים:', e); process.exit(1); });
