// /api/auth
//   GET    → ai đang đăng nhập
//   POST   → đăng nhập { username, password }
//   DELETE → đăng xuất
import {
  handle, HttpError, redis, normUser, getUser, checkPassword, checkAdminPassword,
  adminUsername, adminVersion, setSession, clearSession, readSession,
} from "./_lib.js";

const MAX_FAILS = 10; // sai quá 10 lần → khoá 15 phút

export default handle(async (req, res) => {
  if (req.method === "GET") {
    const s = readSession(req);
    if (s?.role === "admin" && s.v === adminVersion()) {
      return res.status(200).json({ user: { username: s.u, name: "Admin", role: "admin" } });
    }
    if (s?.role === "user") {
      const user = await getUser(s.u);
      if (user && !user.disabled && user.ver === s.v) {
        return res.status(200).json({ user: { username: s.u, name: user.name, role: "user" } });
      }
    }
    return res.status(200).json({ user: null });
  }

  if (req.method === "DELETE") {
    clearSession(res);
    return res.status(200).json({ ok: true });
  }

  if (req.method !== "POST") throw new HttpError(405, "Method không hỗ trợ");

  const username = normUser(req.body?.username);
  const password = String(req.body?.password || "");
  if (!username || !password) throw new HttpError(400, "Nhập tài khoản và mật khẩu nha");

  const failKey = "fail:" + username;
  const fails = Number(await redis("GET", failKey)) || 0;
  if (fails >= MAX_FAILS) throw new HttpError(429, "Sai nhiều lần quá, đợi 15 phút rồi thử lại nha");

  const wrong = async () => {
    await redis("INCR", failKey);
    await redis("EXPIRE", failKey, 900);
    throw new HttpError(401, "Sai tài khoản hoặc mật khẩu");
  };

  // Admin (tài khoản lấy từ biến môi trường)
  if (username === adminUsername()) {
    if (!checkAdminPassword(password)) return wrong();
    await redis("DEL", failKey);
    setSession(res, { u: username, role: "admin", v: adminVersion() });
    return res.status(200).json({ user: { username, name: "Admin", role: "admin" } });
  }

  const user = await getUser(username);
  if (!user || !checkPassword(password, user.salt, user.hash)) return wrong();
  if (user.disabled) throw new HttpError(403, "Tài khoản này đang bị khoá");

  await redis("DEL", failKey);
  setSession(res, { u: username, role: "user", v: user.ver });
  return res.status(200).json({ user: { username, name: user.name, role: "user" } });
});
