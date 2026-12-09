'use strict';

require('dotenv').config();
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const { Server } = require('socket.io');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const storageEnv = {
  endpoint: String(process.env.SUPABASE_S3_ENDPOINT || '').trim(),
  region: String(process.env.SUPABASE_S3_REGION || '').trim(),
  bucket: String(process.env.SUPABASE_S3_BUCKET || '').trim(),
  accessKeyId: String(process.env.AWS_ACCESS_KEY_ID || '').trim(),
  secretAccessKey: String(process.env.AWS_SECRET_ACCESS_KEY || '').trim()
};
const storageValues = Object.values(storageEnv);
const supabaseStorageConfigured = storageValues.every(Boolean);
const hasPartialStorageConfig = storageValues.some(Boolean) && !supabaseStorageConfigured;
if (hasPartialStorageConfig) {
  throw new Error('Supabase Storage is only partly configured. Set the endpoint, region, bucket, AWS access key and secret key together.');
}
if (IS_PRODUCTION && !supabaseStorageConfigured) {
  throw new Error('Production requires Supabase Storage settings. Configure the private chatty-storage bucket and S3 credentials.');
}
const supabaseS3 = supabaseStorageConfigured ? new S3Client({
  region: storageEnv.region,
  endpoint: storageEnv.endpoint,
  forcePathStyle: true,
  credentials: {
    accessKeyId: storageEnv.accessKeyId,
    secretAccessKey: storageEnv.secretAccessKey
  }
}) : null;
const configuredSessionSecret = String(process.env.SESSION_SECRET || '');
const sessionSecret = configuredSessionSecret.length >= 32 && !configuredSessionSecret.includes('replace-this')
  ? configuredSessionSecret
  : (IS_PRODUCTION ? '' : crypto.randomBytes(48).toString('hex'));
if (!sessionSecret) {
  throw new Error('SESSION_SECRET is required. Create a .env file using .env.example.');
}

const db = new DatabaseSync(path.join(DATA_DIR, 'chatty.sqlite'));
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    user_id TEXT NOT NULL UNIQUE COLLATE NOCASE,
    nickname TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS friendships (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    addressee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK(status IN ('pending','accepted')),
    created_at INTEGER NOT NULL,
    UNIQUE(requester_id, addressee_id),
    CHECK(requester_id <> addressee_id)
  );
  CREATE TABLE IF NOT EXISTS servers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    invite_code TEXT NOT NULL UNIQUE,
    is_public INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS memberships (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    server_nickname TEXT,
    last_read_message_id INTEGER NOT NULL DEFAULT 0,
    joined_at INTEGER NOT NULL,
    UNIQUE(server_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS dm_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    read_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS server_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS recovery_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK(purpose IN ('id','password')),
    salt TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS blocked_users (
    blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(blocker_id, blocked_id),
    CHECK(blocker_id <> blocked_id)
  );
  CREATE TABLE IF NOT EXISTS email_change_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    new_email TEXT NOT NULL,
    salt TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    sess TEXT NOT NULL,
    expire INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_dm_recipient_unread ON dm_messages(recipient_id, read_at, sender_id);
  CREATE INDEX IF NOT EXISTS idx_dm_pair ON dm_messages(sender_id, recipient_id, id);
  CREATE INDEX IF NOT EXISTS idx_server_messages ON server_messages(server_id, id);
  CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships(user_id, server_id);
  CREATE INDEX IF NOT EXISTS idx_friendships_people ON friendships(requester_id, addressee_id, status);
  CREATE INDEX IF NOT EXISTS idx_recovery_user ON recovery_codes(user_id, email, purpose, expires_at);
`);

// Additive migrations keep existing Chatty accounts, messages and sessions intact.
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name);
  if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
ensureColumn('users', 'status_text', `TEXT NOT NULL DEFAULT ''`);
ensureColumn('memberships', 'role', `TEXT NOT NULL DEFAULT 'member'`);
ensureColumn('memberships', 'muted_until', `INTEGER NOT NULL DEFAULT 0`);
ensureColumn('servers', 'background', `TEXT NOT NULL DEFAULT 'default'`);
ensureColumn('dm_messages', 'attachment_id', `INTEGER`);
ensureColumn('server_messages', 'attachment_id', `INTEGER`);
db.exec(`
  CREATE TABLE IF NOT EXISTS server_bans (
    server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    banned_by INTEGER NOT NULL REFERENCES users(id),
    reason TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY(server_id,user_id)
  );
  CREATE TABLE IF NOT EXISTS moderation_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    actor_id INTEGER NOT NULL REFERENCES users(id),
    target_id INTEGER NOT NULL REFERENCES users(id),
    action TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS uploads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    storage_name TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    uploader_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope_type TEXT NOT NULL CHECK(scope_type IN ('dm','server')),
    scope_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS server_emojis (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    shortcode TEXT NOT NULL,
    storage_name TEXT NOT NULL UNIQUE,
    mime_type TEXT NOT NULL,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    UNIQUE(server_id,shortcode)
  );
  CREATE INDEX IF NOT EXISTS idx_uploads_scope ON uploads(scope_type,scope_id);
  CREATE INDEX IF NOT EXISTS idx_server_bans_user ON server_bans(server_id,user_id);
`);

// Enforce globally unique Chatty IDs, ignoring letter case. The table's
// UNIQUE constraint already provides this for new databases; this explicit
// index also protects databases created by earlier app versions.
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_user_id_ci_unique ON users(user_id COLLATE NOCASE)');

class SQLiteSessionStore extends session.Store {
  get(sid, callback) {
    try {
      const row = db.prepare('SELECT sess, expire FROM sessions WHERE sid = ?').get(sid);
      if (!row || row.expire <= Date.now()) {
        if (row) db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
        return callback(null, null);
      }
      callback(null, JSON.parse(row.sess));
    } catch (error) { callback(error); }
  }
  set(sid, sess, callback = () => {}) {
    try {
      const expire = sess.cookie && sess.cookie.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + 30 * 24 * 60 * 60 * 1000;
      db.prepare(`INSERT INTO sessions(sid, sess, expire) VALUES(?,?,?)
        ON CONFLICT(sid) DO UPDATE SET sess=excluded.sess, expire=excluded.expire`)
        .run(sid, JSON.stringify(sess), expire);
      callback(null);
    } catch (error) { callback(error); }
  }
  destroy(sid, callback = () => {}) {
    try { db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid); callback(null); }
    catch (error) { callback(error); }
  }
  touch(sid, sess, callback = () => {}) {
    try {
      const expire = sess.cookie && sess.cookie.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + 30 * 24 * 60 * 60 * 1000;
      db.prepare('UPDATE sessions SET expire = ? WHERE sid = ?').run(expire, sid);
      callback(null);
    } catch (error) { callback(error); }
  }
}

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  serveClient: true,
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    if (!origin) return callback(null, true);
    try { callback(null, new URL(origin).host === req.headers.host); }
    catch { callback(null, false); }
  }
});
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(express.json({ limit: '20kb' }));
const normalUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
const emojiUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1 * 1024 * 1024, files: 1 } });
const allowedFiles = new Set(['image/png','image/jpeg','image/gif','image/webp','application/pdf','text/plain','text/csv','application/zip','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.presentationml.presentation']);
const imageTypes = new Set(['image/png','image/jpeg','image/gif','image/webp']);
const extensionForMime = { 'image/png':'.png','image/jpeg':'.jpg','image/gif':'.gif','image/webp':'.webp','application/pdf':'.pdf','text/plain':'.txt','text/csv':'.csv','application/zip':'.zip','application/vnd.openxmlformats-officedocument.wordprocessingml.document':'.docx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'.xlsx','application/vnd.openxmlformats-officedocument.presentationml.presentation':'.pptx' };

async function saveStoredFile(storageName, buffer, mimeType) {
  if (!supabaseS3) {
    fs.writeFileSync(path.join(UPLOAD_DIR, storageName), buffer, { flag: 'wx' });
    return;
  }
  await supabaseS3.send(new PutObjectCommand({
    Bucket: storageEnv.bucket,
    Key: `uploads/${storageName}`,
    Body: buffer,
    ContentType: mimeType
  }));
}
async function loadStoredFile(storageName) {
  if (!supabaseS3) {
    const filePath = path.join(UPLOAD_DIR, storageName);
    return fs.existsSync(filePath) ? fs.readFileSync(filePath) : null;
  }
  try {
    const result = await supabaseS3.send(new GetObjectCommand({
      Bucket: storageEnv.bucket,
      Key: `uploads/${storageName}`
    }));
    if (!result.Body) return null;
    return Buffer.from(await result.Body.transformToByteArray());
  } catch (error) {
    if (error && (error.name === 'NoSuchKey' || error.$metadata?.httpStatusCode === 404)) return null;
    throw error;
  }
}
async function removeStoredFile(storageName) {
  if (!supabaseS3) {
    fs.rmSync(path.join(UPLOAD_DIR, storageName), { force: true });
    return;
  }
  await supabaseS3.send(new DeleteObjectCommand({
    Bucket: storageEnv.bucket,
    Key: `uploads/${storageName}`
  }));
}

const sessionMiddleware = session({
  name: 'chatty.sid',
  secret: sessionSecret,
  store: new SQLiteSessionStore(),
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: IS_PRODUCTION,
    maxAge: 30 * 24 * 60 * 60 * 1000
  }
});
app.use(sessionMiddleware);

function cleanEmail(value) { return String(value || '').trim().toLowerCase(); }
function cleanId(value) { return String(value || '').trim().toLowerCase(); }
function validEmail(value) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) && value.length <= 254; }
function validPassword(value) { return typeof value === 'string' && Buffer.byteLength(value, 'utf8') >= 10 && Buffer.byteLength(value, 'utf8') <= 72; }
function getPublicUser(id) {
  return db.prepare('SELECT id, email, user_id AS userId, nickname, status_text AS statusText, created_at AS createdAt FROM users WHERE id = ?').get(id) || null;
}
function getFriendUser(id) {
  return db.prepare('SELECT id, user_id AS userId, nickname, status_text AS statusText FROM users WHERE id = ?').get(id) || null;
}
function serverRole(serverId, userId) {
  const server = db.prepare('SELECT owner_id FROM servers WHERE id=?').get(serverId);
  if (!server || !membership(serverId, userId)) return null;
  if (Number(server.owner_id) === Number(userId)) return 'admin';
  return membership(serverId, userId).role || 'member';
}
function canManageServer(serverId, userId) { return ['admin','editor'].includes(serverRole(serverId,userId)); }
function canModerateTarget(serverId, actorId, targetId) {
  const actorRole = serverRole(serverId, actorId), targetRole = serverRole(serverId, targetId);
  if (!['admin','editor'].includes(actorRole) || !targetRole) return false;
  if (Number(actorId) === Number(targetId) || targetRole === 'admin') return false;
  return actorRole === 'admin' || targetRole === 'member';
}
function dmScopeId(uploaderId, recipientId) { return Number(recipientId); }
function isFriend(a, b) {
  return !!db.prepare(`SELECT 1 FROM friendships WHERE status='accepted' AND
    ((requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?))`).get(a, b, b, a);
}
function isBlocked(a, b) {
  return !!db.prepare('SELECT 1 FROM blocked_users WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)').get(a, b, b, a);
}
function requireAuth(req, res, next) {
  if (!req.session.userId || !getPublicUser(req.session.userId)) return res.status(401).json({ error: 'Please log in again.' });
  req.userId = req.session.userId;
  next();
}
function csrfProtection(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const expected = req.session.csrfToken;
  const supplied = req.get('x-csrf-token');
  if (!expected || !supplied || supplied !== expected) return res.status(403).json({ error: 'Your session expired. Refresh the page and try again.' });
  next();
}
function makeSession(req, userId) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => {
      if (error) return reject(error);
      req.session.userId = userId;
      req.session.csrfToken = crypto.randomBytes(32).toString('hex');
      req.session.save((saveError) => saveError ? reject(saveError) : resolve(req.session.csrfToken));
    });
  });
}
function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}
async function verifyHuman(req) {
  const siteKey = process.env.TURNSTILE_SITE_KEY;
  const secretKey = process.env.TURNSTILE_SECRET_KEY;
  if (siteKey && secretKey) {
    const token = String(req.body.turnstileToken || '');
    if (!token) return false;
    const payload = new URLSearchParams({ secret: secretKey, response: token });
    if (req.ip) payload.set('remoteip', req.ip);
    try {
      const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: payload
      });
      const result = await response.json();
      return response.ok && result.success === true;
    } catch (error) {
      console.error('Turnstile verification failed:', error.message);
      return false;
    }
  }
  // In production, fail closed: a visible checkbox alone is not reliable bot protection.
  if (IS_PRODUCTION) {
    console.error('Turnstile is not configured. Set TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY before enabling login or registration.');
    return false;
  }
  // Local development fallback only.
  return req.body.humanConfirmed === true;
}
function membership(serverId, userId) {
  return db.prepare('SELECT * FROM memberships WHERE server_id = ? AND user_id = ?').get(serverId, userId) || null;
}
function newInviteCode() { return crypto.randomBytes(5).toString('hex').toUpperCase(); }
function recoveryMailer() {
  const user = process.env.EMAIL_USER;
  const pass = process.env.EMAIL_APP_PASSWORD;
  if (!user || !pass) return null;
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || (host ? 587 : 465));
  const auth = { user, pass };
  return host
    ? nodemailer.createTransport({ host, port, secure: process.env.SMTP_SECURE === 'true' || port === 465, auth })
    : nodemailer.createTransport({ service: process.env.EMAIL_SERVICE || 'gmail', auth });
}
async function sendChattyEmail({ to, subject, text, html, replyTo }) {
  const apiKey = String(process.env.BREVO_API_KEY || '').trim();
  if (apiKey) {
    const senderEmail = String(process.env.BREVO_SENDER_EMAIL || '').trim();
    if (!validEmail(senderEmail)) throw new Error('EMAIL_NOT_CONFIGURED');
    const payload = {
      sender: {
        name: String(process.env.BREVO_SENDER_NAME || 'Chatty').trim().slice(0, 80),
        email: senderEmail
      },
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html
    };
    if (replyTo) payload.replyTo = { email: replyTo };
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      console.error('Brevo email API rejected a message:', response.status, detail.slice(0, 300));
      throw new Error('EMAIL_DELIVERY_FAILED');
    }
    return;
  }
  // Render Free blocks outgoing SMTP ports 25, 465 and 587. SMTP is local-only.
  if (IS_PRODUCTION) throw new Error('EMAIL_NOT_CONFIGURED');
  const mailer = recoveryMailer();
  if (!mailer) throw new Error('EMAIL_NOT_CONFIGURED');
  await mailer.sendMail({
    from: process.env.EMAIL_FROM || `Chatty <${process.env.EMAIL_USER}>`,
    to, replyTo, subject, text, html
  });
}

async function sendRecoveryEmail(to, code, purpose) {
  const action = purpose === 'id' ? 'recover your Chatty ID' : 'reset your Chatty password';
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#202333">
      <div style="font-size:25px;font-weight:800;color:#6256d9;margin:28px 0">chatty</div>
      <h2>Your Chatty verification code</h2>
      <p>Use this code to ${action}:</p>
      <div style="font-size:34px;letter-spacing:9px;font-weight:800;background:#f2f1ff;border-radius:14px;padding:18px;text-align:center;color:#5144c8">${code}</div>
      <p>This code expires in <b>5 minutes</b>. Never share it with anyone.</p>
      <p style="color:#777;font-size:12px">If you did not request this, you can ignore this email.</p>
    </div>`;
  await sendChattyEmail({
    to,
    subject: 'Your Chatty verification code',
    text: `Your Chatty verification code is ${code}. It expires in 5 minutes. If you did not request this, ignore this email.`,
    html
  });
}

async function sendEmailChangeCode(to, code) {
  await sendChattyEmail({
    to,
    subject: 'Confirm your new Chatty email address',
    text: `Your Chatty email-change code is ${code}. It expires in 5 minutes. If you did not request this, ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#202333"><h2>Confirm your new Chatty email</h2><p>Enter this code in Chatty to confirm the change:</p><div style="font-size:34px;letter-spacing:9px;font-weight:800;background:#f2f1ff;border-radius:14px;padding:18px;text-align:center;color:#5144c8">${code}</div><p>This code expires in 5 minutes. Never share it.</p></div>`
  });
}

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a little and try again.' } });
const recoveryLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many recovery requests. Please try again later.' } });
const uploadLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many uploads. Please try again later.' } });
const emojiLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 15, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many emoji uploads. Please try again later.' } });

app.get('/api/bootstrap', (req, res) => {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  res.json({ csrfToken: req.session.csrfToken, user: req.session.userId ? getPublicUser(req.session.userId) : null, turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || '' });
});
app.use('/api', csrfProtection);

app.post('/api/auth/signup', authLimiter, asyncRoute(async (req, res) => {
  const email = cleanEmail(req.body.email);
  const userId = cleanId(req.body.userId);
  const nickname = String(req.body.nickname || '').trim();
  const password = req.body.password;
  if (req.body.website) return res.status(400).json({ error: 'Unable to verify this request.' });
  if (!(await verifyHuman(req))) return res.status(400).json({ error: 'Please complete the human verification check and try again.' });
  if (!validEmail(email)) return res.status(400).json({ error: 'Enter a valid email address. Gmail is not required.' });
  if (!/^[a-z0-9_.-]{3,24}$/.test(userId)) return res.status(400).json({ error: 'Your ID must be 3–24 characters using letters, numbers, dots, dashes or underscores.' });
  if (nickname.length < 1 || nickname.length > 32) return res.status(400).json({ error: 'Your nickname must be 1–32 characters.' });
  if (!validPassword(password)) return res.status(400).json({ error: 'Use a password that is at least 10 characters long.' });
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) return res.status(409).json({ error: 'That email address is already registered.' });
  if (db.prepare('SELECT 1 FROM users WHERE user_id = ? COLLATE NOCASE').get(userId)) return res.status(409).json({ error: 'That Chatty ID is already taken. Please choose a different ID. Nicknames can be shared.' });
  const passwordHash = await bcrypt.hash(password, 12);
  let result;
  try {
    result = db.prepare('INSERT INTO users(email,user_id,nickname,password_hash,created_at) VALUES(?,?,?,?,?)')
      .run(email, userId, nickname, passwordHash, Date.now());
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) {
      // A second signup may claim the same ID between the pre-check and INSERT.
      // The database unique index is authoritative and this gives a clear response.
      if (db.prepare('SELECT 1 FROM users WHERE user_id = ? COLLATE NOCASE').get(userId)) {
        return res.status(409).json({ error: 'That Chatty ID is already taken. Please choose a different ID. Nicknames can be shared.' });
      }
      if (db.prepare('SELECT 1 FROM users WHERE email = ? COLLATE NOCASE').get(email)) {
        return res.status(409).json({ error: 'That email address is already registered.' });
      }
      return res.status(409).json({ error: 'That account detail is already in use. Please check your email and Chatty ID.' });
    }
    throw error;
  }
  const newUserId = Number(result.lastInsertRowid);
  const csrfToken = await makeSession(req, newUserId);
  res.status(201).json({ user: getPublicUser(newUserId), csrfToken });
}));

app.post('/api/auth/login', authLimiter, asyncRoute(async (req, res) => {
  const userId = cleanId(req.body.userId);
  const password = req.body.password;
  if (req.body.website) return res.status(400).json({ error: 'Unable to verify this request.' });
  if (!(await verifyHuman(req))) return res.status(400).json({ error: 'Please complete the human verification check and try again.' });
  if (!userId || typeof password !== 'string') return res.status(400).json({ error: 'Enter your ID and password.' });
  const user = db.prepare('SELECT id,password_hash FROM users WHERE user_id=?').get(userId);
  const matches = user ? await bcrypt.compare(password, user.password_hash) : false;
  if (!matches) return res.status(401).json({ error: 'Your ID or password is incorrect. Check capital letters and try again.' });
  const csrfToken = await makeSession(req, user.id);
  res.json({ user: getPublicUser(user.id), csrfToken });
}));

app.post('/api/auth/logout', requireAuth, (req, res, next) => {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie('chatty.sid', { httpOnly: true, sameSite: 'lax', secure: IS_PRODUCTION });
    res.json({ ok: true });
  });
});

app.post('/api/auth/logout-all', requireAuth, (req, res, next) => {
  const userId = req.userId;
  const rows = db.prepare('SELECT sid,sess FROM sessions').all();
  const remove = db.prepare('DELETE FROM sessions WHERE sid=?');
  for (const row of rows) {
    try { if (Number(JSON.parse(row.sess).userId) === userId) remove.run(row.sid); }
    catch { /* Ignore malformed legacy session rows. */ }
  }
  // Destroy this request's session too, so express-session cannot write it back
  // to the store while sending the response.
  req.session.destroy((error) => {
    if (error) return next(error);
    io.to(`user:${userId}`).emit('auth:logout');
    setTimeout(() => io.in(`user:${userId}`).disconnectSockets(true), 250);
    res.clearCookie('chatty.sid', { httpOnly: true, sameSite: 'lax', secure: IS_PRODUCTION });
    res.json({ ok: true, message: 'You have been logged out on all devices.' });
  });
});

app.post('/api/auth/recovery/request', recoveryLimiter, asyncRoute(async (req, res) => {
  const email = cleanEmail(req.body.email);
  const purpose = req.body.purpose === 'id' ? 'id' : 'password';
  if (!validEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (!process.env.EMAIL_USER || !process.env.EMAIL_APP_PASSWORD) {
    return res.status(503).json({ error: 'Email sending is not configured on this server yet. The server owner must add SMTP settings to .env.' });
  }
  const user = db.prepare('SELECT id,email FROM users WHERE email=?').get(email);
  if (!user) return res.json({ ok: true, message: 'If that address belongs to a Chatty account, a code has been sent.' });
  const code = String(crypto.randomInt(100000, 1000000));
  const salt = crypto.randomBytes(16).toString('hex');
  const codeHash = crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex');
  db.prepare('DELETE FROM recovery_codes WHERE user_id=? AND purpose=?').run(user.id, purpose);
  const codeRow = db.prepare(`INSERT INTO recovery_codes(user_id,email,purpose,salt,code_hash,expires_at,attempts,created_at)
    VALUES(?,?,?,?,?,?,0,?)`).run(user.id, email, purpose, salt, codeHash, Date.now() + 5 * 60 * 1000, Date.now());
  try {
    await sendRecoveryEmail(email, code, purpose);
  } catch (error) {
    db.prepare('DELETE FROM recovery_codes WHERE user_id=? AND purpose=?').run(user.id, purpose);
    if (error.message === 'EMAIL_NOT_CONFIGURED') {
      return res.status(503).json({ error: 'Email sending is not configured on this server yet. The server owner must add SMTP settings to .env.' });
    }
    console.error('Email delivery failed:', error.message);
    return res.status(502).json({ error: 'The email provider could not send the code. Check the server email settings and try again.' });
  }
  const expiresAt = Date.now() + 5 * 60 * 1000;
  db.prepare('UPDATE recovery_codes SET expires_at=? WHERE id=?').run(expiresAt, Number(codeRow.lastInsertRowid));
  res.json({ ok: true, expiresAt, message: 'A six-digit code has been sent if the address is registered.' });
}));

app.post('/api/auth/recovery/verify', recoveryLimiter, asyncRoute(async (req, res) => {
  const email = cleanEmail(req.body.email);
  const purpose = req.body.purpose === 'id' ? 'id' : 'password';
  const code = String(req.body.code || '').trim();
  if (!validEmail(email) || !/^\d{6}$/.test(code)) return res.status(400).json({ error: 'Enter the six-digit code from your email.' });
  const user = db.prepare('SELECT id,user_id FROM users WHERE email=?').get(email);
  if (!user) return res.status(400).json({ error: 'Invalid or expired code.' });
  const entry = db.prepare(`SELECT * FROM recovery_codes WHERE user_id=? AND email=? AND purpose=?
    ORDER BY created_at DESC LIMIT 1`).get(user.id, email, purpose);
  if (!entry || entry.expires_at <= Date.now() || entry.attempts >= 5) {
    if (entry) db.prepare('DELETE FROM recovery_codes WHERE id=?').run(entry.id);
    return res.status(400).json({ error: 'Invalid or expired code. Request a new one.' });
  }
  db.prepare('UPDATE recovery_codes SET attempts=attempts+1 WHERE id=?').run(entry.id);
  const received = crypto.createHash('sha256').update(`${entry.salt}:${code}`).digest();
  const expected = Buffer.from(entry.code_hash, 'hex');
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) {
    return res.status(400).json({ error: 'Invalid code. Please check the six digits and try again.' });
  }
  db.prepare('DELETE FROM recovery_codes WHERE id=?').run(entry.id);
  if (purpose === 'id') return res.json({ ok: true, userId: user.user_id });
  req.session.recoveryEmail = email;
  req.session.recoveryExpiresAt = Date.now() + 10 * 60 * 1000;
  res.json({ ok: true, canReset: true });
}));

app.post('/api/auth/recovery/reset', recoveryLimiter, asyncRoute(async (req, res) => {
  const email = req.session.recoveryEmail;
  if (!email || !req.session.recoveryExpiresAt || req.session.recoveryExpiresAt < Date.now()) {
    delete req.session.recoveryEmail;
    delete req.session.recoveryExpiresAt;
    return res.status(403).json({ error: 'Your verification session expired. Request a new code.' });
  }
  const password = req.body.password;
  if (!validPassword(password)) return res.status(400).json({ error: 'Use a password that is at least 10 characters long.' });
  const hash = await bcrypt.hash(password, 12);
  db.prepare('UPDATE users SET password_hash=? WHERE email=?').run(hash, email);
  delete req.session.recoveryEmail;
  delete req.session.recoveryExpiresAt;
  res.json({ ok: true, message: 'Your password has been updated. You can now log in.' });
}));

app.get('/api/me', requireAuth, (req, res) => res.json({ user: getPublicUser(req.userId) }));
app.patch('/api/me/profile', requireAuth, (req, res) => {
  const nickname = String(req.body.nickname ?? getPublicUser(req.userId).nickname).trim();
  const statusText = String(req.body.statusText ?? getPublicUser(req.userId).statusText ?? '').trim();
  if (nickname.length < 1 || nickname.length > 32) return res.status(400).json({ error: 'Nickname must be 1–32 characters.' });
  if (statusText.length > 80) return res.status(400).json({ error: 'Status messages can be up to 80 characters.' });
  db.prepare('UPDATE users SET nickname=?,status_text=? WHERE id=?').run(nickname, statusText, req.userId);
  const connections=db.prepare(`SELECT CASE WHEN requester_id=? THEN addressee_id ELSE requester_id END AS friendId FROM friendships WHERE status='accepted' AND (requester_id=? OR addressee_id=?)`).all(req.userId,req.userId,req.userId);
  for (const row of connections) io.to(`user:${row.friendId}`).emit('profile:changed',{userId:req.userId,nickname,statusText});
  for (const row of db.prepare('SELECT server_id FROM memberships WHERE user_id=?').all(req.userId)) io.to(`server:${row.server_id}`).emit('profile:changed',{userId:req.userId,nickname,statusText});
  res.json({ user: getPublicUser(req.userId) });
});

app.get('/api/blocked', requireAuth, (req, res) => {
  const users = db.prepare(`SELECT u.id,u.user_id AS userId,u.nickname FROM blocked_users b
    JOIN users u ON u.id=b.blocked_id WHERE b.blocker_id=? ORDER BY lower(u.nickname)`).all(req.userId);
  res.json({ users });
});
app.post('/api/blocked', requireAuth, (req, res) => {
  const targetId = Number(req.body.userId);
  if (!Number.isSafeInteger(targetId) || targetId === req.userId || !getPublicUser(targetId)) return res.status(400).json({ error: 'That account could not be found.' });
  db.prepare('INSERT OR IGNORE INTO blocked_users(blocker_id,blocked_id,created_at) VALUES(?,?,?)').run(req.userId, targetId, Date.now());
  db.prepare('DELETE FROM friendships WHERE (requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?)').run(req.userId, targetId, targetId, req.userId);
  io.to(`user:${targetId}`).emit('friend:blocked', { userId: req.userId });
  res.json({ ok: true });
});
app.delete('/api/blocked/:userId', requireAuth, (req, res) => {
  const targetId = Number(req.params.userId);
  db.prepare('DELETE FROM blocked_users WHERE blocker_id=? AND blocked_id=?').run(req.userId, targetId);
  res.json({ ok: true });
});

app.post('/api/me/email/request', requireAuth, recoveryLimiter, asyncRoute(async (req, res) => {
  const email = cleanEmail(req.body.email);
  if (!validEmail(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (db.prepare('SELECT 1 FROM users WHERE email=? AND id<>?').get(email, req.userId)) return res.status(409).json({ error: 'That email address is already linked to another Chatty account.' });
  if (!process.env.EMAIL_USER || !process.env.EMAIL_APP_PASSWORD) return res.status(503).json({ error: 'Email sending is not configured on this server.' });
  const code = String(crypto.randomInt(100000, 1000000));
  const salt = crypto.randomBytes(16).toString('hex');
  const codeHash = crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex');
  db.prepare('DELETE FROM email_change_codes WHERE user_id=?').run(req.userId);
  const result = db.prepare(`INSERT INTO email_change_codes(user_id,new_email,salt,code_hash,expires_at,attempts,created_at)
    VALUES(?,?,?,?,?,0,?)`).run(req.userId, email, salt, codeHash, Date.now()+5*60*1000, Date.now());
  try { await sendEmailChangeCode(email, code); }
  catch (error) {
    db.prepare('DELETE FROM email_change_codes WHERE id=?').run(Number(result.lastInsertRowid));
    console.error('Email change mail failed:', error.message);
    return res.status(502).json({ error: 'Chatty could not send the confirmation email. Check the email server settings.' });
  }
  res.json({ ok: true, expiresAt: Date.now()+5*60*1000, message: 'A confirmation code has been sent to the new address.' });
}));
app.post('/api/me/email/verify', requireAuth, recoveryLimiter, (req, res) => {
  const code = String(req.body.code || '').trim();
  const row = db.prepare('SELECT * FROM email_change_codes WHERE user_id=? ORDER BY id DESC LIMIT 1').get(req.userId);
  if (!row || row.expires_at <= Date.now() || row.attempts >= 5 || !/^\d{6}$/.test(code)) {
    if (row) db.prepare('DELETE FROM email_change_codes WHERE id=?').run(row.id);
    return res.status(400).json({ error: 'Invalid or expired code. Request a new one.' });
  }
  db.prepare('UPDATE email_change_codes SET attempts=attempts+1 WHERE id=?').run(row.id);
  const received = crypto.createHash('sha256').update(`${row.salt}:${code}`).digest();
  const expected = Buffer.from(row.code_hash, 'hex');
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) return res.status(400).json({ error: 'Invalid code. Check the six digits and try again.' });
  if (db.prepare('SELECT 1 FROM users WHERE email=? AND id<>?').get(row.new_email, req.userId)) return res.status(409).json({ error: 'That email address is already in use.' });
  db.prepare('UPDATE users SET email=? WHERE id=?').run(row.new_email, req.userId);
  db.prepare('DELETE FROM email_change_codes WHERE user_id=?').run(req.userId);
  res.json({ user: getPublicUser(req.userId), ok: true });
});

const feedbackLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 4, standardHeaders: true, legacyHeaders: false,
  message: { error: 'You have sent several feedback messages. Please try again later.' } });
app.post('/api/feedback', requireAuth, feedbackLimiter, asyncRoute(async (req, res) => {
  const subject = String(req.body.subject || 'Chatty feedback').trim().slice(0, 100);
  const message = String(req.body.message || '').trim();
  if (message.length < 10 || message.length > 3000) return res.status(400).json({ error: 'Feedback must be 10–3,000 characters.' });
  if (!process.env.CHATTY_ADMIN_EMAIL) return res.status(503).json({ error: 'Feedback email is not configured on the Chatty server yet.' });
  const sender = getPublicUser(req.userId);
  try {
    await sendChattyEmail({
      to: process.env.CHATTY_ADMIN_EMAIL,
      replyTo: sender.email,
      subject: `[Chatty feedback] ${subject}`,
      text: `From: ${sender.nickname} (@${sender.userId})\nAccount email: ${sender.email}\nUser ID: ${sender.id}\n\n${message}`
    });
  } catch (error) {
    console.error('Feedback email failed:', error.message);
    return res.status(502).json({ error: 'Chatty could not send your feedback. Check the server email settings and try again.' });
  }
  res.json({ ok: true, message: 'Your feedback has been emailed to the Chatty admin.' });
}));

app.get('/api/friends', requireAuth, (req, res) => {
  const friends = db.prepare(`SELECT u.id,u.user_id AS userId,u.nickname,u.status_text AS statusText FROM friendships f
    JOIN users u ON u.id = CASE WHEN f.requester_id=? THEN f.addressee_id ELSE f.requester_id END
    WHERE f.status='accepted' AND (f.requester_id=? OR f.addressee_id=?) ORDER BY lower(u.nickname)`)
    .all(req.userId, req.userId, req.userId);
  const requests = db.prepare(`SELECT u.id,u.user_id AS userId,u.nickname,f.created_at AS createdAt
    FROM friendships f JOIN users u ON u.id=f.requester_id
    WHERE f.addressee_id=? AND f.status='pending' ORDER BY f.created_at DESC`).all(req.userId);
  res.json({ friends, requests });
});

app.get('/api/users/search', requireAuth, (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 40);
  if (!q) return res.json({ users: [] });
  const like = `%${q}%`;
  const users = db.prepare(`SELECT id,user_id AS userId,nickname FROM users
    WHERE id<>? AND (user_id LIKE ? COLLATE NOCASE OR nickname LIKE ? COLLATE NOCASE)
    ORDER BY CASE WHEN user_id=? COLLATE NOCASE THEN 0 ELSE 1 END, lower(nickname) LIMIT 30`)
    .all(req.userId, like, like, q);
  res.json({ users: users.map((u) => ({ ...u, isFriend: isFriend(req.userId, u.id) })) });
});

app.post('/api/friends/request', requireAuth, (req, res) => {
  const targetId = Number(req.body.userId);
  if (!Number.isSafeInteger(targetId) || targetId === req.userId || !getPublicUser(targetId)) return res.status(400).json({ error: 'That account could not be found.' });
  if (isBlocked(req.userId, targetId)) return res.status(403).json({ error: 'You cannot interact with this account because one of you has blocked the other.' });
  if (isFriend(req.userId, targetId)) return res.json({ ok: true, status: 'accepted' });
  const reverse = db.prepare(`SELECT id,status FROM friendships WHERE requester_id=? AND addressee_id=?`).get(targetId, req.userId);
  if (reverse && reverse.status === 'pending') {
    db.prepare(`UPDATE friendships SET status='accepted' WHERE id=?`).run(reverse.id);
    io.to(`user:${targetId}`).emit('friend:accepted');
    return res.json({ ok: true, status: 'accepted' });
  }
  const existing = db.prepare('SELECT status FROM friendships WHERE requester_id=? AND addressee_id=?').get(req.userId, targetId);
  if (existing) return res.json({ ok: true, status: existing.status });
  db.prepare(`INSERT INTO friendships(requester_id,addressee_id,status,created_at) VALUES(?,?,'pending',?)`)
    .run(req.userId, targetId, Date.now());
  io.to(`user:${targetId}`).emit('friend:request');
  res.json({ ok: true, status: 'pending' });
});

app.post('/api/friends/respond', requireAuth, (req, res) => {
  const requesterId = Number(req.body.requesterId);
  const accept = req.body.accept === true;
  const row = db.prepare(`SELECT id FROM friendships WHERE requester_id=? AND addressee_id=? AND status='pending'`).get(requesterId, req.userId);
  if (!row) return res.status(404).json({ error: 'That friend request is no longer available.' });
  if (accept) {
    db.prepare(`UPDATE friendships SET status='accepted' WHERE id=?`).run(row.id);
    io.to(`user:${requesterId}`).emit('friend:accepted');
  } else db.prepare('DELETE FROM friendships WHERE id=?').run(row.id);
  res.json({ ok: true });
});

app.get('/api/dms/:friendId/messages', requireAuth, (req, res) => {
  const friendId = Number(req.params.friendId);
  if (!Number.isSafeInteger(friendId) || !isFriend(req.userId, friendId) || isBlocked(req.userId, friendId)) return res.status(403).json({ error: 'You can only message accepted friends who are not blocked.' });
  const messages = db.prepare(`SELECT m.id,m.sender_id AS senderId,m.recipient_id AS recipientId,m.body,m.created_at AS createdAt,
      m.read_at AS readAt,u.nickname AS senderNickname,u.user_id AS senderUserId, m.attachment_id AS attachmentId, a.original_name AS attachmentName,a.mime_type AS attachmentMime,a.size AS attachmentSize
    FROM dm_messages m JOIN users u ON u.id=m.sender_id LEFT JOIN uploads a ON a.id=m.attachment_id
    WHERE (m.sender_id=? AND m.recipient_id=?) OR (m.sender_id=? AND m.recipient_id=?)
    ORDER BY m.id DESC LIMIT 100`).all(req.userId, friendId, friendId, req.userId).reverse();
  res.json({ messages, friend: getFriendUser(friendId) });
});
app.post('/api/dms/:friendId/read', requireAuth, (req, res) => {
  const friendId = Number(req.params.friendId);
  if (!isFriend(req.userId, friendId) || isBlocked(req.userId, friendId)) return res.status(403).json({ error: 'Not allowed.' });
  db.prepare('UPDATE dm_messages SET read_at=? WHERE recipient_id=? AND sender_id=? AND read_at IS NULL').run(Date.now(), req.userId, friendId);
  res.json({ ok: true });
});

app.get('/api/servers', requireAuth, (req, res) => {
  const servers = db.prepare(`SELECT s.id,s.name,s.invite_code AS inviteCode,s.owner_id AS ownerId,s.background,
      CASE WHEN s.owner_id=? THEN 'admin' ELSE m.role END AS role, m.muted_until AS mutedUntil,
      m.server_nickname AS serverNickname,m.last_read_message_id AS lastReadMessageId,
      (SELECT COUNT(*) FROM server_messages sm WHERE sm.server_id=s.id AND sm.id>m.last_read_message_id AND sm.sender_id<>?) AS unreadCount
    FROM memberships m JOIN servers s ON s.id=m.server_id WHERE m.user_id=? ORDER BY lower(s.name)`)
    .all(req.userId, req.userId, req.userId);
  res.json({ servers });
});

app.get('/api/servers/discover', requireAuth, (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 40);
  const like = `%${q}%`;
  const servers = db.prepare(`SELECT s.id,s.name,s.owner_id AS ownerId,
      (SELECT COUNT(*) FROM memberships m2 WHERE m2.server_id=s.id) AS memberCount
    FROM servers s WHERE s.is_public=1 AND s.name LIKE ? COLLATE NOCASE
      AND NOT EXISTS(SELECT 1 FROM memberships m WHERE m.server_id=s.id AND m.user_id=?)
    ORDER BY memberCount DESC,lower(s.name) LIMIT 30`).all(like, req.userId);
  res.json({ servers });
});

app.post('/api/servers', requireAuth, (req, res) => {
  const name = String(req.body.name || '').trim();
  if (name.length < 2 || name.length > 40) return res.status(400).json({ error: 'Server names must be 2–40 characters.' });
  const code = newInviteCode();
  const isPublic = req.body.isPublic === true ? 1 : 0;
  const result = db.prepare('INSERT INTO servers(name,owner_id,invite_code,is_public,created_at) VALUES(?,?,?,?,?)')
    .run(name, req.userId, code, isPublic, Date.now());
  const id = Number(result.lastInsertRowid);
  db.prepare('INSERT INTO memberships(server_id,user_id,last_read_message_id,joined_at) VALUES(?,?,0,?)').run(id, req.userId, Date.now());
  res.status(201).json({ server: { id, name, inviteCode: code, ownerId: req.userId } });
});

app.post('/api/servers/join', requireAuth, (req, res) => {
  let serverRow = null;
  if (req.body.inviteCode) {
    serverRow = db.prepare('SELECT id,name,invite_code AS inviteCode,owner_id AS ownerId FROM servers WHERE invite_code=?').get(String(req.body.inviteCode).trim().toUpperCase());
  } else if (req.body.serverId) {
    serverRow = db.prepare('SELECT id,name,invite_code AS inviteCode,owner_id AS ownerId FROM servers WHERE id=? AND is_public=1').get(Number(req.body.serverId));
  }
  if (!serverRow) return res.status(404).json({ error: 'Server not found. Check the invite code or search again.' });
  if (db.prepare('SELECT 1 FROM server_bans WHERE server_id=? AND user_id=?').get(serverRow.id, req.userId)) return res.status(403).json({ error: 'You are banned from this server.' });
  if (!membership(serverRow.id, req.userId)) {
    const latest = db.prepare('SELECT COALESCE(MAX(id),0) AS id FROM server_messages WHERE server_id=?').get(serverRow.id).id;
    db.prepare('INSERT INTO memberships(server_id,user_id,last_read_message_id,joined_at) VALUES(?,?,?,?)')
      .run(serverRow.id, req.userId, latest, Date.now());
    io.to(`server:${serverRow.id}`).emit('server:membersChanged');
  }
  res.json({ server: serverRow });
});

app.get('/api/servers/:serverId', requireAuth, (req, res) => {
  const serverId = Number(req.params.serverId);
  if (!membership(serverId, req.userId)) return res.status(403).json({ error: 'You are not a member of this server.' });
  const serverInfo = db.prepare(`SELECT id,name,owner_id AS ownerId,invite_code AS inviteCode,background, CASE WHEN owner_id=? THEN 'admin' ELSE ? END AS currentRole FROM servers WHERE id=?`).get(req.userId, membership(serverId,req.userId).role, serverId);
  const members = db.prepare(`SELECT u.id,u.user_id AS userId,u.nickname,u.status_text AS statusText,
      COALESCE(NULLIF(m.server_nickname,''),u.nickname) AS displayNickname,
      m.server_nickname AS serverNickname,m.muted_until AS mutedUntil,
      CASE WHEN u.id=(SELECT owner_id FROM servers WHERE id=?) THEN 'admin' ELSE m.role END AS role
    FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.server_id=?
    ORDER BY lower(displayNickname)`).all(serverId,serverId);
  res.json({ server: serverInfo, members });
});

app.get('/api/servers/:serverId/messages', requireAuth, (req, res) => {
  const serverId = Number(req.params.serverId);
  if (!membership(serverId, req.userId)) return res.status(403).json({ error: 'You are not a member of this server.' });
  const messages = db.prepare(`SELECT sm.id,sm.server_id AS serverId,sm.sender_id AS senderId,sm.body,sm.created_at AS createdAt,sm.attachment_id AS attachmentId,a.original_name AS attachmentName,a.mime_type AS attachmentMime,a.size AS attachmentSize,
      COALESCE(NULLIF(m.server_nickname,''),u.nickname) AS senderNickname,u.user_id AS senderUserId
    FROM server_messages sm JOIN users u ON u.id=sm.sender_id LEFT JOIN uploads a ON a.id=sm.attachment_id
    JOIN memberships m ON m.server_id=sm.server_id AND m.user_id=sm.sender_id
    WHERE sm.server_id=? ORDER BY sm.id DESC LIMIT 100`).all(serverId).reverse();
  res.json({ messages });
});

app.post('/api/servers/:serverId/read', requireAuth, (req, res) => {
  const serverId = Number(req.params.serverId);
  if (!membership(serverId, req.userId)) return res.status(403).json({ error: 'Not allowed.' });
  const latest = db.prepare('SELECT COALESCE(MAX(id),0) AS id FROM server_messages WHERE server_id=?').get(serverId).id;
  db.prepare('UPDATE memberships SET last_read_message_id=? WHERE server_id=? AND user_id=?').run(latest, serverId, req.userId);
  res.json({ ok: true });
});

app.patch('/api/servers/:serverId/nickname', requireAuth, (req, res) => {
  const serverId = Number(req.params.serverId);
  const nickname = String(req.body.nickname || '').trim();
  if (!membership(serverId, req.userId)) return res.status(403).json({ error: 'Not allowed.' });
  if (nickname.length < 1 || nickname.length > 32) return res.status(400).json({ error: 'Server nickname must be 1–32 characters.' });
  db.prepare('UPDATE memberships SET server_nickname=? WHERE server_id=? AND user_id=?').run(nickname, serverId, req.userId);
  io.to(`server:${serverId}`).emit('server:membersChanged');
  res.json({ ok: true, nickname });
});

app.get('/api/unread', requireAuth, (req, res) => {
  const dmItems = db.prepare(`SELECT 'dm' AS type,u.id AS targetId,u.nickname AS title,u.user_id AS userId,
      COUNT(*) AS count,MAX(m.created_at) AS latestAt,
      (SELECT body FROM dm_messages x WHERE x.recipient_id=? AND x.sender_id=u.id AND x.read_at IS NULL ORDER BY x.id DESC LIMIT 1) AS preview
    FROM dm_messages m JOIN users u ON u.id=m.sender_id
    WHERE m.recipient_id=? AND m.read_at IS NULL GROUP BY u.id`).all(req.userId, req.userId);
  const serverItems = db.prepare(`SELECT 'server' AS type,s.id AS targetId,s.name AS title,
      COUNT(*) AS count,MAX(sm.created_at) AS latestAt,
      (SELECT body FROM server_messages x JOIN memberships mx ON mx.server_id=x.server_id AND mx.user_id=?
       WHERE x.server_id=s.id AND x.id>mx.last_read_message_id ORDER BY x.id DESC LIMIT 1) AS preview
    FROM memberships m JOIN servers s ON s.id=m.server_id
    JOIN server_messages sm ON sm.server_id=s.id AND sm.id>m.last_read_message_id AND sm.sender_id<>?
    WHERE m.user_id=? GROUP BY s.id`).all(req.userId, req.userId, req.userId);
  const items = [...dmItems, ...serverItems].sort((a, b) => b.latestAt - a.latestAt);
  res.json({ items, count: items.reduce((sum, item) => sum + Number(item.count), 0) });
});

// Server administration, role management, moderation and themes.
app.patch('/api/servers/:serverId/settings', requireAuth, (req,res) => {
  const serverId=Number(req.params.serverId);
  if (!canManageServer(serverId,req.userId)) return res.status(403).json({error:'Only server admins and editors can change server settings.'});
  const background=String(req.body.background||'default');
  const allowed=new Set(['default','aurora','midnight','ocean','sunset','forest']);
  if (!allowed.has(background)) return res.status(400).json({error:'Choose a valid server background.'});
  db.prepare('UPDATE servers SET background=? WHERE id=?').run(background,serverId);
  io.to(`server:${serverId}`).emit('server:settingsChanged',{background});
  res.json({ok:true,background});
});
app.patch('/api/servers/:serverId/members/:targetId', requireAuth, (req,res) => {
  const serverId=Number(req.params.serverId), targetId=Number(req.params.targetId), action=String(req.body.action||'');
  if (!canManageServer(serverId,req.userId) || !membership(serverId,targetId) || !canModerateTarget(serverId,req.userId,targetId)) return res.status(403).json({error:'You do not have permission to manage this member.'});
  const actorRole=serverRole(serverId,req.userId), now=Date.now();
  let details='';
  if (action==='role') {
    const role=req.body.role==='editor'?'editor':'member';
    if (actorRole!=='admin' && serverRole(serverId,targetId)==='editor' && role==='member') return res.status(403).json({error:'Only the server admin can remove an editor role.'});
    db.prepare('UPDATE memberships SET role=? WHERE server_id=? AND user_id=?').run(role,serverId,targetId); details=`role=${role}`;
  } else if (action==='timeout') {
    const duration=Number(req.body.durationMs);
    if (![60000,300000,600000,3600000,86400000].includes(duration)) return res.status(400).json({error:'Choose a timeout from 1 minute to 24 hours.'});
    db.prepare('UPDATE memberships SET muted_until=? WHERE server_id=? AND user_id=?').run(now+duration,serverId,targetId); details=`until=${now+duration}`;
  } else if (action==='unmute') {
    db.prepare('UPDATE memberships SET muted_until=0 WHERE server_id=? AND user_id=?').run(serverId,targetId); details='mute cleared';
  } else if (action==='kick' || action==='ban') {
    if (action==='ban') db.prepare('INSERT OR REPLACE INTO server_bans(server_id,user_id,banned_by,reason,created_at) VALUES(?,?,?,?,?)').run(serverId,targetId,req.userId,String(req.body.reason||'').slice(0,200),now);
    db.prepare('DELETE FROM memberships WHERE server_id=? AND user_id=?').run(serverId,targetId); details=String(req.body.reason||'').slice(0,200);
    io.to(`user:${targetId}`).emit('server:removed',{serverId,action});
    for (const sock of io.sockets.sockets.values()) if (sock.data.userId===targetId) sock.leave(`server:${serverId}`);
  } else if (action==='unban') {
    if (actorRole!=='admin') return res.status(403).json({error:'Only the server admin can unban accounts.'});
    db.prepare('DELETE FROM server_bans WHERE server_id=? AND user_id=?').run(serverId,targetId); details='ban removed';
  } else return res.status(400).json({error:'Unknown moderation action.'});
  db.prepare('INSERT INTO moderation_logs(server_id,actor_id,target_id,action,details,created_at) VALUES(?,?,?,?,?,?)').run(serverId,req.userId,targetId,action,details,now);
  io.to(`server:${serverId}`).emit('server:membersChanged');
  res.json({ok:true,action});
});
app.get('/api/servers/:serverId/moderation-log',requireAuth,(req,res)=>{
  const serverId=Number(req.params.serverId);
  if (!canManageServer(serverId,req.userId)) return res.status(403).json({error:'Not allowed.'});
  const logs=db.prepare(`SELECT l.action,l.details,l.created_at AS createdAt,a.nickname AS actorNickname,t.nickname AS targetNickname FROM moderation_logs l JOIN users a ON a.id=l.actor_id JOIN users t ON t.id=l.target_id WHERE l.server_id=? ORDER BY l.id DESC LIMIT 50`).all(serverId);
  res.json({logs});
});

// Attachments and custom emoji are stored in private Supabase Storage when deployed.
app.post('/api/uploads', requireAuth, uploadLimiter, normalUpload.single('file'), asyncRoute(async (req, res) => {
  if (!req.file) return res.status(400).json({error:'Choose a file first.'});
  const scopeType=String(req.body.scopeType||''), targetId=Number(req.body.targetId);
  let scopeId;
  if (!allowedFiles.has(req.file.mimetype)) return res.status(415).json({error:'This file type is not supported.'});
  if (scopeType==='server' && membership(targetId,req.userId)) scopeId=targetId;
  else if (scopeType==='dm' && isFriend(req.userId,targetId) && !isBlocked(req.userId,targetId)) scopeId=dmScopeId(req.userId,targetId);
  else return res.status(403).json({error:'You cannot upload to this conversation.'});
  const storageName=`${crypto.randomUUID()}${extensionForMime[req.file.mimetype]||'.bin'}`;
  const originalName=path.basename(req.file.originalname||'file').replace(/[\r\n\0]/g,'').slice(0,160)||'file';
  await saveStoredFile(storageName,req.file.buffer,req.file.mimetype);
  try {
    const result=db.prepare('INSERT INTO uploads(storage_name,original_name,mime_type,size,uploader_id,scope_type,scope_id,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(storageName,originalName,req.file.mimetype,req.file.size,req.userId,scopeType,scopeId,Date.now());
    res.status(201).json({attachment:{id:Number(result.lastInsertRowid),name:originalName,mime:req.file.mimetype,size:req.file.size,url:`/api/files/${Number(result.lastInsertRowid)}`}});
  } catch (error) {
    await removeStoredFile(storageName);
    throw error;
  }
}));
app.get('/api/files/:fileId',requireAuth,asyncRoute(async (req,res)=>{
  const row=db.prepare('SELECT * FROM uploads WHERE id=?').get(Number(req.params.fileId));
  if (!row) return res.status(404).json({error:'File not found.'});
  const allowed=row.scope_type==='server' ? !!membership(row.scope_id,req.userId) :
    ((req.userId===Number(row.uploader_id) || req.userId===Number(row.scope_id)) && isFriend(Number(row.uploader_id),Number(row.scope_id)) && !isBlocked(Number(row.uploader_id),Number(row.scope_id)));
  if (!allowed) return res.status(403).json({error:'You cannot access this file.'});
  const fileBuffer=await loadStoredFile(row.storage_name);
  if (!fileBuffer) return res.status(404).json({error:'File is no longer available.'});
  res.setHeader('Content-Type',row.mime_type);
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Disposition',`${imageTypes.has(row.mime_type)?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(row.original_name)}`);
  res.end(fileBuffer);
}));

// Server-specific Chatty emoji (PNG/JPEG/GIF/WebP, 1 MB maximum).
app.get('/api/servers/:serverId/emojis',requireAuth,(req,res)=>{
  const serverId=Number(req.params.serverId);
  if (!membership(serverId,req.userId)) return res.status(403).json({error:'Not a member.'});
  const emojis=db.prepare('SELECT id,shortcode,mime_type AS mimeType,created_by AS createdBy FROM server_emojis WHERE server_id=? ORDER BY shortcode').all(serverId);
  res.json({emojis});
});
app.post('/api/servers/:serverId/emojis',requireAuth,emojiLimiter,emojiUpload.single('file'),asyncRoute(async (req,res)=>{
  const serverId=Number(req.params.serverId);
  if (!canManageServer(serverId,req.userId)) return res.status(403).json({error:'Only admins and editors can upload server emoji.'});
  if (!req.file || !imageTypes.has(req.file.mimetype)) return res.status(415).json({error:'Upload a PNG, JPG, GIF or WebP emoji.'});
  const shortcode=String(req.body.shortcode||'').trim().toLowerCase().replace(/^:|:$/g,'');
  if (!/^[a-z0-9_]{2,24}$/.test(shortcode)) return res.status(400).json({error:'Emoji names must be 2–24 letters, numbers or underscores.'});
  const storageName=`emoji-${crypto.randomUUID()}${extensionForMime[req.file.mimetype]}`;
  await saveStoredFile(storageName,req.file.buffer,req.file.mimetype);
  try {
    const result=db.prepare('INSERT INTO server_emojis(server_id,shortcode,storage_name,mime_type,created_by,created_at) VALUES(?,?,?,?,?,?)')
      .run(serverId,shortcode,storageName,req.file.mimetype,req.userId,Date.now());
    res.status(201).json({emoji:{id:Number(result.lastInsertRowid),shortcode,mimeType:req.file.mimetype}});
  } catch(error) {
    await removeStoredFile(storageName);
    if (String(error.message).includes('UNIQUE')) return res.status(409).json({error:'That emoji name is already used in this server.'});
    throw error;
  }
}));
app.delete('/api/servers/:serverId/emojis/:emojiId',requireAuth,asyncRoute(async (req,res)=>{
  const serverId=Number(req.params.serverId),emojiId=Number(req.params.emojiId);
  if(!canManageServer(serverId,req.userId))return res.status(403).json({error:'Only admins and editors can remove server emoji.'});
  const row=db.prepare('SELECT storage_name FROM server_emojis WHERE id=? AND server_id=?').get(emojiId,serverId);
  if(!row)return res.status(404).json({error:'Emoji not found.'});
  db.prepare('DELETE FROM server_emojis WHERE id=?').run(emojiId);
  await removeStoredFile(row.storage_name);
  io.to(`server:${serverId}`).emit('server:emojiChanged');
  res.json({ok:true});
}));
app.get('/api/emojis/:emojiId',requireAuth,asyncRoute(async (req,res)=>{
  const row=db.prepare('SELECT * FROM server_emojis WHERE id=?').get(Number(req.params.emojiId));
  if (!row || !membership(row.server_id,req.userId)) return res.status(404).json({error:'Emoji not found.'});
  const fileBuffer=await loadStoredFile(row.storage_name);
  if (!fileBuffer) return res.status(404).json({error:'Emoji file is missing.'});
  res.setHeader('Content-Type',row.mime_type); res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Disposition',req.query.download==='1'?`attachment; filename="${row.shortcode}${extensionForMime[row.mime_type]}"`:'inline');
  res.end(fileBuffer);
}));

app.get('/api/servers/:serverId/bans',requireAuth,(req,res)=>{
  const serverId=Number(req.params.serverId);
  if(serverRole(serverId,req.userId)!=='admin')return res.status(403).json({error:'Only the server admin can view bans.'});
  const bans=db.prepare(`SELECT u.id,u.user_id AS userId,u.nickname,b.reason,b.created_at AS createdAt FROM server_bans b JOIN users u ON u.id=b.user_id WHERE b.server_id=? ORDER BY b.created_at DESC`).all(serverId);
  res.json({bans});
});
app.delete('/api/servers/:serverId/bans/:targetId',requireAuth,(req,res)=>{
  const serverId=Number(req.params.serverId),targetId=Number(req.params.targetId);
  if(serverRole(serverId,req.userId)!=='admin')return res.status(403).json({error:'Only the server admin can remove bans.'});
  db.prepare('DELETE FROM server_bans WHERE server_id=? AND user_id=?').run(serverId,targetId);
  db.prepare('INSERT INTO moderation_logs(server_id,actor_id,target_id,action,details,created_at) VALUES(?,?,?,?,?,?)').run(serverId,req.userId,targetId,'unban','ban removed',Date.now());
  res.json({ok:true});
});
app.get('/health', (req, res) => res.status(200).json({ ok: true, service: 'chatty' }));
app.use('/api', (req, res) => res.status(404).json({ error: 'API route not found.' }));
app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));
app.get('/', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error && error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({error:'The selected file is too large.'});
  if (error && error.name === 'MulterError') return res.status(400).json({error:'The file could not be uploaded.'});
  console.error('Server error:', error && error.stack ? error.stack : error);
  res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
});

// Share the same server-side session with Socket.IO. Engine.IO runs this
// middleware during the HTTP handshake so socket.request.session is populated.
io.engine.use(sessionMiddleware);
io.use((socket, next) => {
  const userId = socket.request.session && socket.request.session.userId;
  if (!userId || !getPublicUser(userId)) return next(new Error('Please log in to connect to chat.'));
  socket.data.userId = userId;
  next();
});

io.on('connection', (socket) => {
  const userId = socket.data.userId;
  socket.join(`user:${userId}`);
  const memberships = db.prepare('SELECT server_id FROM memberships WHERE user_id=?').all(userId);
  for (const row of memberships) socket.join(`server:${row.server_id}`);

  socket.on('join:server', (data, ack) => {
    const serverId = Number(data && data.serverId);
    if (!membership(serverId, userId)) return typeof ack === 'function' && ack({ ok: false, error: 'Not a member.' });
    socket.join(`server:${serverId}`);
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('send:dm', (data, ack) => {
    try {
      const recipientId = Number(data && data.recipientId);
      const body = String(data && data.body || '').trim();
      const attachmentId = Number(data && data.attachmentId) || null;
      if (!Number.isSafeInteger(recipientId) || !isFriend(userId, recipientId) || isBlocked(userId, recipientId)) return typeof ack === 'function' && ack({ ok: false, error: 'You can only message accepted friends who are not blocked.' });
      if ((!body && !attachmentId) || body.length > 2000) return typeof ack === 'function' && ack({ ok: false, error: 'Messages must contain text or an attachment.' });
      if (attachmentId) { const a=db.prepare("SELECT * FROM uploads WHERE id=? AND uploader_id=? AND scope_type='dm' AND scope_id=?").get(attachmentId,userId,dmScopeId(userId,recipientId)); if(!a) return typeof ack==='function' && ack({ok:false,error:'Attachment is not valid for this chat.'}); }
      const result = db.prepare('INSERT INTO dm_messages(sender_id,recipient_id,body,created_at,attachment_id) VALUES(?,?,?,?,?)')
        .run(userId, recipientId, body, Date.now(), attachmentId);
      const message = db.prepare(`SELECT m.id,m.sender_id AS senderId,m.recipient_id AS recipientId,m.body,m.created_at AS createdAt,m.attachment_id AS attachmentId,a.original_name AS attachmentName,a.mime_type AS attachmentMime,a.size AS attachmentSize,
        u.nickname AS senderNickname,u.user_id AS senderUserId FROM dm_messages m JOIN users u ON u.id=m.sender_id LEFT JOIN uploads a ON a.id=m.attachment_id WHERE m.id=?`)
        .get(Number(result.lastInsertRowid));
      io.to(`user:${recipientId}`).emit('dm:new', message);
      io.to(`user:${userId}`).emit('dm:new', message);
      if (typeof ack === 'function') ack({ ok: true, message });
    } catch (error) {
      console.error('DM send failed:', error.message);
      if (typeof ack === 'function') ack({ ok: false, error: 'Message could not be sent.' });
    }
  });

  socket.on('send:server', (data, ack) => {
    try {
      const serverId = Number(data && data.serverId);
      const body = String(data && data.body || '').trim();
      const attachmentId = Number(data && data.attachmentId) || null;
      if (!membership(serverId, userId)) return typeof ack === 'function' && ack({ ok: false, error: 'You are not a member of this server.' });
      const memberState=membership(serverId,userId);
      if (memberState.muted_until && memberState.muted_until>Date.now()) return typeof ack==='function' && ack({ok:false,error:`You are muted until ${new Date(memberState.muted_until).toLocaleTimeString()}.`});
      if ((!body && !attachmentId) || body.length > 2000) return typeof ack === 'function' && ack({ ok: false, error: 'Messages must contain text or an attachment.' });
      if (attachmentId) { const a=db.prepare("SELECT * FROM uploads WHERE id=? AND uploader_id=? AND scope_type='server' AND scope_id=?").get(attachmentId,userId,serverId); if(!a) return typeof ack==='function' && ack({ok:false,error:'Attachment is not valid for this server.'}); }
      const result = db.prepare('INSERT INTO server_messages(server_id,sender_id,body,created_at,attachment_id) VALUES(?,?,?,?,?)')
        .run(serverId, userId, body, Date.now(), attachmentId);
      const message = db.prepare(`SELECT sm.id,sm.server_id AS serverId,sm.sender_id AS senderId,sm.body,sm.created_at AS createdAt,sm.attachment_id AS attachmentId,a.original_name AS attachmentName,a.mime_type AS attachmentMime,a.size AS attachmentSize,
        COALESCE(NULLIF(m.server_nickname,''),u.nickname) AS senderNickname,u.user_id AS senderUserId
        FROM server_messages sm JOIN users u ON u.id=sm.sender_id LEFT JOIN uploads a ON a.id=sm.attachment_id
        JOIN memberships m ON m.server_id=sm.server_id AND m.user_id=sm.sender_id WHERE sm.id=?`)
        .get(Number(result.lastInsertRowid));
      io.to(`server:${serverId}`).emit('server:new', message);
      if (typeof ack === 'function') ack({ ok: true, message });
    } catch (error) {
      console.error('Server message failed:', error.message);
      if (typeof ack === 'function') ack({ ok: false, error: 'Message could not be sent.' });
    }
  });
});

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expire < ?').run(now);
  db.prepare('DELETE FROM recovery_codes WHERE expires_at < ?').run(now - 60 * 60 * 1000);
  db.prepare('DELETE FROM email_change_codes WHERE expires_at < ?').run(now - 60 * 60 * 1000);
}, 60 *  60 * 1000);
cleanupTimer.unref();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Chatty is running at http://localhost:${PORT}`);
  if (!process.env.EMAIL_USER || !process.env.EMAIL_APP_PASSWORD) {
    console.log('Email is not configured yet. Add EMAIL_USER and EMAIL_APP_PASSWORD to .env to enable real recovery emails.');
  }
});
