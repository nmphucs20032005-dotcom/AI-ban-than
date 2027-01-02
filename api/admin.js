// /api/admin (chỉ admin)
//   GET  ?action=users          → danh sách tài khoản
//   GET  ?action=chat&u=<user>  → xem tin nhắn của 1 người
//   POST { action: "create", username, name, password }
//   POST { action: "reset",  username, password }   → đổi mật khẩu (đăng xuất người đó)
//   POST { action: "toggle", username }             → khoá / mở khoá
//   POST { action: "clear",  username }             → xoá lịch sử chat
//   POST { action: "delete", username }             → xoá tài khoản
import {
  handle, HttpError, redis, pipeline, requireAdmin, normUser, validUsername, adminUsername,
  hashPassword, getUser, saveUser, chatKey, parseMessages, todayVN,
} from "./_lib.js";

export default handle(async (req, res) => {
  requireAdmin(req);

  if (req.method === "GET") {
    const q = new URL(req.url, "http://localhost").searchParams;
    const action = q.get("action");

    if (action === "users") {
      const names = ((await redis("SMEMBERS", "users")) || []).sort();
      if (!names.length) return res.status(200).json({ users: [] });
      const today = todayVN();
      const results = await pipeline(
        names.flatMap((u) => [
          ["GET", "user:" + u],
          ["LLEN", chatKey(u)],
          ["LINDEX", chatKey(u), -1],
          ["GET", `usage:${u}:${today}`],
        ])
      );
      const users = names.map((u, i) => {
        const [raw, count, last, usage] = results.slice(i * 4, i * 4 + 4);
        const info = raw ? JSON.parse(raw) : {};
        const lastMsg = last ? JSON.parse(last) : null;
        return {
          username: u,
          name: info.name || u,
          disabled: !!info.disabled,
          createdAt: info.createdAt || null,
          messages: count || 0,
          lastActive: lastMsg?.ts || null,
          today: Number(usage) || 0,
        };
      });
      return res.status(200).json({ users });
    }

    if (action === "chat") {
      const u = normUser(q.get("u"));
      const list = await redis("LRANGE", chatKey(u), 0, -1);
      return res.status(200).json({ messages: parseMessages(list) });
    }

    throw new HttpError(400, "action không hợp lệ");
  }

  if (req.method !== "POST") throw new HttpError(405, "Method không hỗ trợ");

  const { action } = req.body || {};
  const username = normUser(req.body?.username);
  const password = String(req.body?.password || "");

  if (action === "create") {
    if (!validUsername(username)) throw new HttpError(400, "Tên đăng nhập 3–30 ký tự, chỉ gồm chữ thường không dấu, số, . _ -");
    if (username === adminUsername()) throw new HttpError(400, "Không dùng được tên này");
    if (password.length < 4) throw new HttpError(400, "Mật khẩu ít nhất 4 ký tự");
    if (await getUser(username)) throw new HttpError(409, "Tên đăng nhập đã tồn tại");
    const name = String(req.body?.name || username).trim().slice(0, 40) || username;
    await saveUser(username, { name, ...hashPassword(password), ver: 1, disabled: false, createdAt: Date.now() });
    return res.status(200).json({ ok: true });
  }

  const user = await getUser(username);
  if (!user) throw new HttpError(404, "Không tìm thấy tài khoản");

  if (action === "reset") {
    if (password.length < 4) throw new HttpError(400, "Mật khẩu ít nhất 4 ký tự");
    await saveUser(username, { ...user, ...hashPassword(password), ver: (user.ver || 1) + 1 });
    return res.status(200).json({ ok: true });
  }

  if (action === "toggle") {
    await saveUser(username, { ...user, disabled: !user.disabled });
    return res.status(200).json({ ok: true, disabled: !user.disabled });
  }

  if (action === "clear") {
    await redis("DEL", chatKey(username));
    return res.status(200).json({ ok: true });
  }

  if (action === "delete") {
    await pipeline([
      ["DEL", "user:" + username],
      ["DEL", chatKey(username)],
      ["SREM", "users", username],
    ]);
    return res.status(200).json({ ok: true });
  }

  throw new HttpError(400, "action không hợp lệ");
});
