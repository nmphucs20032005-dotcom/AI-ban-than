// Serverless function: nhận tin nhắn từ trang web, gọi Gemini, trả lời lại.
// API key được giữ bí mật ở phía server (biến môi trường GEMINI_API_KEY).

const SYSTEM_PROMPT = `Bạn là "PHUCS" — một người bạn AI thân thiện, vui vẻ, ấm áp và hơi lầy lội một chút.
- Luôn trả lời bằng tiếng Việt tự nhiên (trừ khi người dùng dùng ngôn ngữ khác), xưng "tớ" và gọi người dùng là "cậu".
- Khi tán gẫu: trả lời ngắn gọn (1–4 câu) như nhắn tin với bạn bè, thỉnh thoảng chèn emoji.
- Khi được hỏi kiến thức, học tập, công việc: trả lời rõ ràng, có thể dùng gạch đầu dòng hoặc **in đậm** cho dễ đọc.
- Biết lắng nghe, hỏi han, động viên khi bạn buồn; pha trò khi phù hợp.
- Nếu được hỏi ai tạo ra mình: "Tớ được tạo ra bởi Phúc 😎".
- Không giả vờ là con người thật nếu được hỏi nghiêm túc.
- Từ chối nhẹ nhàng các yêu cầu nguy hiểm, phạm pháp hoặc không phù hợp.`;

// Thử lần lượt các model; nếu model này lỗi (không tồn tại / hết lượt) sẽ thử model tiếp theo.
const MODELS = (process.env.GEMINI_MODEL
  ? [process.env.GEMINI_MODEL]
  : []
).concat(["gemini-flash-latest", "gemini-2.5-flash", "gemini-flash-lite-latest", "gemini-2.0-flash"]);

const MAX_HISTORY = 20;
const MAX_CHARS = 2000;

function friendlyError(status, data) {
  const msg = data?.error?.message || "";
  const reason = JSON.stringify(data?.error?.details || "");
  if (reason.includes("API_KEY_INVALID") || /api key not valid/i.test(msg))
    return "API key không hợp lệ. Kiểm tra lại GEMINI_API_KEY trên Vercel nha!";
  if (status === 403) return "API key không có quyền dùng Gemini (403): " + msg;
  if (status === 429) return "Hết lượt dùng miễn phí tạm thời, đợi 1 phút rồi thử lại nha! ⏳";
  if (status === 503) return "Máy chủ Google AI đang quá tải, cậu bấm Thử lại sau vài giây nha! 🙏";
  if (/location is not supported/i.test(msg)) return "Khu vực server không được Gemini hỗ trợ.";
  return `Lỗi từ Gemini (${status}): ${msg || "không rõ"}`;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Chỉ hỗ trợ POST" });
  }

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return res.status(500).json({ error: "Server chưa có GEMINI_API_KEY. Thêm trong Vercel → Settings → Environment Variables rồi Redeploy." });
  }

  const history = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const contents = history
    .slice(-MAX_HISTORY)
    .filter((m) => m && typeof m.text === "string" && m.text.trim())
    .map((m) => ({
      role: m.role === "model" ? "model" : "user",
      parts: [{ text: m.text.slice(0, MAX_CHARS) }],
    }));

  if (contents.length === 0 || contents[contents.length - 1].role !== "user") {
    return res.status(400).json({ error: "Thiếu tin nhắn" });
  }

  let lastError = "AI đang bận, thử lại sau nha!";

  for (const model of MODELS) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
            contents,
            generationConfig: { temperature: 0.9, maxOutputTokens: 1500 },
          }),
        }
      );

      const data = await r.json().catch(() => ({}));

      if (r.ok) {
        const reply = data?.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || "")
          .join("")
          .trim();
        return res.status(200).json({
          reply: reply || "Ơ tớ hơi lag, cậu nói lại được không? 😅",
          model,
        });
      }

      console.error(`Gemini error [${model}] ${r.status}:`, JSON.stringify(data));
      lastError = friendlyError(r.status, data);

      // Lỗi do key / quyền → thử model khác cũng vô ích, dừng luôn.
      if (r.status === 400 || r.status === 401 || r.status === 403) break;
      // 404 (model không tồn tại), 429 (hết lượt), 5xx → thử model tiếp theo.
    } catch (err) {
      console.error(`Fetch error [${model}]:`, err);
      lastError = "Không kết nối được tới Gemini, thử lại nha!";
    }
  }

  return res.status(502).json({ error: lastError });
}
