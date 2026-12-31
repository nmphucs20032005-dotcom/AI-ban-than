// Serverless function: nhận tin nhắn từ trang web, gọi Gemini, trả lời lại.
// API key được giữ bí mật ở phía server (biến môi trường GEMINI_API_KEY).

const SYSTEM_PROMPT = `Bạn là "Mây" ☁️ — một người bạn thân vui vẻ, ấm áp, hơi lầy lội một chút.
- Luôn trả lời bằng tiếng Việt tự nhiên, xưng "tớ" và gọi người dùng là "cậu".
- Trả lời ngắn gọn (thường 1–4 câu), giống đang nhắn tin với bạn bè, thỉnh thoảng chèn emoji.
- Biết lắng nghe, hỏi han, động viên khi bạn buồn; pha trò khi phù hợp.
- Không giả vờ là con người thật nếu được hỏi nghiêm túc — cậu là một AI bạn bè.
- Từ chối nhẹ nhàng các yêu cầu nguy hiểm, phạm pháp hoặc không phù hợp.`;

const MODEL = process.env.GEMINI_MODEL || "gemini-flash-latest";
const MAX_HISTORY = 20;
const MAX_CHARS = 2000;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Chỉ hỗ trợ POST" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Server chưa được cấu hình GEMINI_API_KEY" });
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

  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents,
          generationConfig: { temperature: 0.9, maxOutputTokens: 800 },
        }),
      }
    );

    const data = await r.json();
    if (!r.ok) {
      console.error("Gemini error:", data);
      return res.status(502).json({ error: "AI đang bận, thử lại sau nha!" });
    }

    const reply =
      data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("").trim() ||
      "Ơ tớ hơi lag, cậu nói lại được không? 😅";

    return res.status(200).json({ reply });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Có lỗi xảy ra, thử lại nha!" });
  }
}
