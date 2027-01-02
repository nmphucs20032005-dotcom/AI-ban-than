// /api/history (cần đăng nhập)
//   GET    → lịch sử chat của chính mình
//   DELETE → xoá lịch sử chat của mình (nút "Làm mới")
import { handle, HttpError, redis, requireUser, chatKey, parseMessages } from "./_lib.js";

export default handle(async (req, res) => {
  const user = await requireUser(req, res);

  if (req.method === "GET") {
    const list = await redis("LRANGE", chatKey(user.username), -100, -1);
    return res.status(200).json({ messages: parseMessages(list) });
  }

  if (req.method === "DELETE") {
    await redis("DEL", chatKey(user.username));
    return res.status(200).json({ ok: true });
  }

  throw new HttpError(405, "Method không hỗ trợ");
});
