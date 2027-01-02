// /api/chat (cần đăng nhập)
//   POST { message: "..." }      → gửi tin nhắn mới
//   POST { regenerate: true }    → bỏ câu trả lời cuối, cho AI trả lời lại
// Lịch sử chat được lưu trên server (Upstash Redis), mỗi người 1 danh sách riêng.

import { SYSTEM_PROMPT } from "./_persona.js";
import {
  handle, HttpError, redis, pipeline, requireUser, chatKey, parseMessages, MAX_STORED, todayVN,
} from "./_lib.js";

// Thử lần lượt các model; nếu model này lỗi (không tồn tại / quá tải / hết lượt) sẽ thử model tiếp theo.
const MODELS = (process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : []).concat([
  "gemini-flash-latest",
  "gemini-2.5-flash",
  "gemini-flash-lite-latest",
  "gemini-2.0-flash",
]);

const CONTEXT_MESSAGES = 20; // số tin nhắn gần nhất gửi kèm cho AI
const MAX_CHARS = 2000;
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT) || 100; // số tin mỗi người / ngày

function friendlyError(status, data) {
  const msg = data?.error?.message || "";
  const reason = JSON.stringify(data?.error?.details || "");
  if (reason.includes("API_KEY_INVALID") || /api key not valid/i.test(msg))
    return "API key không hợp lệ. Kiểm tra lại GEMINI_API_KEY trên Vercel nha!";
  if (status === 403) return "API key không có quyền dùng Gemini (403): " + msg;
  if (status === 429) return "Hết lượt dùng miễn phí tạm thời, đợi 1 phút rồi thử lại nha! ⏳";
  if (status === 503) return "Máy chủ Google AI đang quá tải, bấm Thử lại sau vài giây nha! 🙏";
  if (/location is not supported/i.test(msg)) return "Khu vực server không được Gemini hỗ trợ.";
  return `Lỗi từ Gemini (${status}): ${msg || "không rõ"}`;
}

async function askGemini(apiKey, systemPrompt, contents) {
  let lastError = "AI đang bận, thử lại sau nha!";
  for (const model of MODELS) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: systemPrompt }] },
            contents,
            generationConfig: { temperature: 1.0, maxOutputTokens: 1500 },
          }),
        }
      );
      const data = await r.json().catch(() => ({}));
      if (r.ok) {
        const reply = data?.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || "")
          .join("")
          .trim();
        return reply || "Ơ tao lag, nói lại coi =)))";
      }
      console.error(`Gemini error [${model}] ${r.status}:`, JSON.stringify(data));
      lastError = friendlyError(r.status, data);
      if (r.status === 400 || r.status === 401 || r.status === 403) break; // lỗi key → dừng
    } catch (err) {
      console.error(`Fetch error [${model}]:`, err);
      lastError = "Không kết nối được tới Gemini, thử lại nha!";
    }
  }
  throw new HttpError(502, lastError);
}

export default handle(async (req, res) => {
  if (req.method !== "POST") throw new HttpError(405, "Chỉ hỗ trợ POST");

  const user = await requireUser(req, res);
  const key = chatKey(user.username);

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) throw new HttpError(500, "Server chưa có GEMINI_API_KEY.");

  // Giới hạn số tin mỗi ngày cho từng người (đỡ tốn lượt API)
  const usageKey = `usage:${user.username}:${todayVN()}`;
  const used = Number(await redis("GET", usageKey)) || 0;
  if (used >= DAILY_LIMIT) {
    throw new HttpError(429, `Hôm nay mày nhắn ${DAILY_LIMIT} tin rùi, mai quay lại nha =)))`);
  }

  const regenerate = req.body?.regenerate === true;
  let pushedUserMsg = false;

  if (regenerate) {
    // Bỏ câu trả lời cuối của AI (nếu có)
    const last = parseMessages([await redis("LINDEX", key, -1)])[0];
    if (last?.role === "model") await redis("RPOP", key);
  } else {
    const text = String(req.body?.message || "").trim().slice(0, MAX_CHARS);
    if (!text) throw new HttpError(400, "Thiếu tin nhắn");
    await redis("RPUSH", key, JSON.stringify({ role: "user", text, ts: Date.now() }));
    pushedUserMsg = true;
  }

  const recent = parseMessages(await redis("LRANGE", key, -CONTEXT_MESSAGES, -1));
  const contents = recent
    .filter((m) => m.text)
    .map((m) => ({ role: m.role === "model" ? "model" : "user", parts: [{ text: m.text }] }));
  // Gemini yêu cầu tin đầu tiên phải của user
  while (contents.length && contents[0].role !== "user") contents.shift();

  if (!contents.length || contents[contents.length - 1].role !== "user") {
    throw new HttpError(400, "Không có tin nhắn nào để trả lời");
  }

  const systemPrompt =
    SYSTEM_PROMPT +
    `\n\n## NGƯỜI ĐANG CHAT\nNgười đang nhắn với bạn là "${user.name}" — bạn của Phúc. Có thể gọi tên họ cho thân.`;

  let reply;
  try {
    reply = await askGemini(apiKey, systemPrompt, contents);
  } catch (e) {
    // AI lỗi → bỏ tin nhắn vừa lưu để người dùng bấm "Thử lại" không bị trùng
    if (pushedUserMsg) await redis("RPOP", key);
    throw e;
  }

  await pipeline([
    ["RPUSH", key, JSON.stringify({ role: "model", text: reply, ts: Date.now() })],
    ["LTRIM", key, -MAX_STORED, -1],
    ["INCR", usageKey],
    ["EXPIRE", usageKey, 172800],
  ]);

  return res.status(200).json({ reply });
});
