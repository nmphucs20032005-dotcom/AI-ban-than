// Thư viện dùng chung: database (Upstash Redis), mật khẩu, phiên đăng nhập.
// File bắt đầu bằng "_" nên Vercel không biến nó thành API.
import crypto from "node:crypto";

// ---------------- Lỗi hiển thị cho người dùng ----------------
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function handle(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) {
        res.status(e.status || 500).json({ error: e.status ? e.message : "Lỗi server: " + e.message });
      }
    }
  };
}

export function query(req) {
  return new URL(req.url, "http://localhost").searchParams;
}

// ---------------- Database: Upstash Redis (REST) ----------------
function redisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    throw new HttpError(500, "Chưa kết nối database. Vào Vercel → Storage → thêm Upstash Redis rồi Redeploy.");
  }
  return { url, token };
}

export async function redis(...cmd) {
  const { url, token } = redisConfig();
  const r = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
  });
  const data = await r.json();
  if (data.error) throw new Error("Redis: " + data.error);
  return data.result;
}

export async function pipeline(cmds) {
  if (!cmds.length) return [];
  const { url, token } = redisConfig();
  const r = await fetch(url.replace(/\/$/, "") + "/pipeline", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmds),
  });
  const data = await r.json();
  if (!Array.isArray(data)) throw new Error("Redis pipeline: " + JSON.stringify(data));
  return data.map((d) => {
    if (d.error) throw new Error("Redis: " + d.error);
    return d.result;
  });
}

// ---------------- Tài khoản ----------------
export const normUser = (u) => String(u || "").trim().toLowerCase();
export const validUsername = (u) => /^[a-z0-9_.-]{3,30}$/.test(u);
export const adminUsername = () => normUser(process.env.ADMIN_USERNAME || "admin");

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return { salt, hash };
}

export function checkPassword(password, salt, hash) {
  const a = crypto.scryptSync(String(password), salt, 64);
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function safeEqualStr(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function checkAdminPassword(password) {
  const real = process.env.ADMIN_PASSWORD;
  return !!real && safeEqualStr(password, real);
}

export async function getUser(username) {
  const raw = await redis("GET", "user:" + username);
  return raw ? JSON.parse(raw) : null;
}

export async function saveUser(username, data) {
  await pipeline([
    ["SET", "user:" + username, JSON.stringify(data)],
    ["SADD", "users", username],
  ]);
}

// ---------------- Phiên đăng nhập (cookie ký bằng HMAC) ----------------
const COOKIE = "phucs_session";
const SESSION_DAYS = 30;

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 16) throw new HttpError(500, "Thiếu SESSION_SECRET (ít nhất 16 ký tự) trong Environment Variables.");
  return s;
}

function sign(body) {
  return crypto.createHmac("sha256", secret()).update(body).digest("base64url");
}

function verifyToken(token) {
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const expected = sign(body);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return p.exp > Date.now() ? p : null;
  } catch {
    return null;
  }
}

function getCookie(req, name) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

export function setSession(res, payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + SESSION_DAYS * 864e5 })).toString("base64url");
  const token = body + "." + sign(body);
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`
  );
}

export function clearSession(res) {
  res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
}

// Phiên bản mật khẩu admin: đổi ADMIN_PASSWORD → mọi phiên admin cũ hết hiệu lực
export function adminVersion() {
  return crypto.createHash("sha256").update(process.env.ADMIN_PASSWORD || "").digest("hex").slice(0, 12);
}

export function readSession(req) {
  return verifyToken(getCookie(req, COOKIE));
}

// Trả về thông tin user đang đăng nhập, hoặc ném lỗi 401
export async function requireUser(req, res) {
  const s = readSession(req);
  if (!s || s.role !== "user") throw new HttpError(401, "Bạn cần đăng nhập");
  const user = await getUser(s.u);
  if (!user || user.disabled || user.ver !== s.v) {
    clearSession(res);
    throw new HttpError(401, "Phiên đăng nhập hết hạn, đăng nhập lại nha");
  }
  return { username: s.u, ...user };
}

export function requireAdmin(req) {
  const s = readSession(req);
  if (!s || s.role !== "admin" || s.v !== adminVersion()) throw new HttpError(401, "Cần đăng nhập admin");
  return s;
}

// ---------------- Lịch sử chat ----------------
export const MAX_STORED = 300; // số tin nhắn tối đa lưu cho mỗi người
export const chatKey = (u) => "chat:" + u;

export function parseMessages(list) {
  return (list || []).map((s) => {
    try { return JSON.parse(s); } catch { return null; }
  }).filter(Boolean);
}

// Ngày theo giờ Việt Nam (dùng để giới hạn số tin/ngày)
export function todayVN() {
  return new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
}
