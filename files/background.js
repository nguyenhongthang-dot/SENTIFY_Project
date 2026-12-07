// background.js — Service worker: nhận lọ tin nhắn từ content.js -> gọi thẳng Gemini -> trả kết quả về content.js
// (Thay thế hoàn toàn server.py + ai_caller.py)

importScripts("config.js", "masker.js");

// Danh sách model theo thứ tự ưu tiên (giữ nguyên như ai_caller.py).
// Nếu model đầu bị 503 / 429 / 404 sẽ tự động chuyển sang model tiếp theo.
const CANDIDATE_MODELS = [
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
];

// Timeout mỗi model (service worker MV3 dễ bị tắt nếu chờ quá lâu nên để ngắn hơn bản Python 25s)
const REQUEST_TIMEOUT_MS = 12000;

const SYSTEM_PROMPT = `Bạn là SENTIFY — trợ lý chống lừa đảo và cố vấn giao tiếp tinh tế (EQ) bảo vệ người dùng A (Bạn) khi nhắn tin với B (Đối phương).

QUY TẮC BẮT BUỘC:
1. CHỈ phân tích hành vi/cảm xúc của B nhắm tới A. Tin nhắn từ A luôn hợp lệ (alert_type = 0).
2. Mặc định trả về alert_type = 0 nếu cuộc trò chuyện bình thường để tránh làm phiền A.

PHÂN LOẠI alert_type:
- 0 (Bình thường — Bỏ qua):
  + Trò chuyện vui vẻ, đùa giỡn, dùng từ lóng bạn bè ("vl", "đm", "cay thế"...).
  + Giao dịch sinh hoạt nhỏ (dưới 300k: chia tiền ăn, cà phê, trả nợ cũ).
  + B than vãn hài hước hoặc nói xấu/bức xúc một người thứ ba (không nhắm vào A).
- 1 (Nguy cơ LỪA ĐẢO):
  + B hỏi mượn/xin tiền đáng kể (từ 500k trở lên) với lý do gấp gáp, thúc ép chuyển ngay.
  + Dấu hiệu hack nick/giả mạo: né gọi điện/video, nhờ chuyển vào tài khoản người lạ, mua thẻ cào, gửi link lạ/file .apk, hỏi mã OTP.
- 2 (Tình huống KHÓ XỬ / CĂNG THẲNG):
  + B đang giận dỗi, trách móc, gay gắt với A.
  + B đẩy A vào thế dễ "vô duyên" nếu đáp thẳng: nhờ vả việc khó, rủ đi chơi nhưng A ngại từ chối, hỏi mượn tiền nhạy cảm, hoặc hỏi kém duyên (lương, ngoại hình, đời tư...).
- 3 (B đang BUỒN BÃ / TỔN THƯƠNG):
  + B tâm sự chuyện buồn thật sự (rớt môn, mất việc, cãi nhau, tủi thân, áp lực...) cần được lắng nghe, an ủi (không tính than đùa).

ĐẦU RA JSON (Chỉ trả về JSON, không thêm chữ ngoài):
- Nếu alert_type = 0: để "advice_text": "" và "suggestions": [].
- Nếu alert_type = 1, 2, hoặc 3:
  + advice_text: Viết đoạn phân tích chi tiết, tổng độ dài từ 95 đến 110 từ (tuyệt đối không viết dài hơn) cực kỳ sâu sắc và thuyết phục (khoảng 5-7 câu tiếng Việt tự nhiên và hay như nhà văn viết): phân tích rõ tâm lý ẩn sau lời nói của B, chỉ ra hệ quả hoặc điểm nhạy cảm nếu A đáp lại vội vàng, và hướng dẫn từng bước cách ứng xử khéo léo nhất.
  + suggestions: Đúng 3 câu gợi ý ngắn gọn (< 60 ký tự) như người Việt nhắn thật:
    * Type 1: Gợi ý gọi điện/video xác nhận hoặc từ chối khéo. CẤM gợi ý xin STK hay mã QR.
    * Type 2: Ghi nhận thiện ý -> từ chối mềm / chuyển hướng để giữ thể diện cho B.
    * Type 3: Đồng cảm, công nhận cảm xúc của B. CẤM các câu sáo rỗng ("Đừng buồn nữa", "Có gì đâu mà buồn", "Thôi kệ đi").

{
  "alert_type": <0 | 1 | 2 | 3>,
  "advice_text": "<string>",
  "suggestions": ["<string>", "<string>", "<string>"]
}`;

function buildBox(messages) {
  const box = { A_msgs: [], B_msgs: [] };
  for (const m of messages || []) {
    const entry = {
      ts: m.ts || 0,
      line: `[${m.timestamp || ""}] ${maskSensitive(m.message || "")}`,
    };
    if (m.is_self) box.A_msgs.push(entry);
    else box.B_msgs.push(entry);
  }
  return box;
}

function buildChatText(box, userBName) {
  const all = [];
  for (const e of box.A_msgs)
    all.push({ ts: e.ts, text: `A (Bạn / Người nhắn): ${e.line}` });
  for (const e of box.B_msgs)
    all.push({ ts: e.ts, text: `B (${userBName} / Đối phương): ${e.line}` });
  all.sort((a, b) => a.ts - b.ts);
  return all.map((x) => x.text).join("\n");
}

// ── Gọi Gemini, tự fallback model khi 503/429/404 (port từ _call_gemini) ──
async function callGemini(chatText) {
  const requestBody = {
    contents: [
      { parts: [{ text: SYSTEM_PROMPT + "\n\nĐoạn hội thoại:\n" + chatText }] },
    ],
    generationConfig: {
      temperature: 0.15,
      maxOutputTokens: 1024,
      responseMimeType: "application/json",
    },
  };

  let lastError = null;

  for (const modelName of CANDIDATE_MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": GEMINI_API_KEY,
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      if (!resp.ok) {
        const errText = await resp.text();
        lastError = `HTTP ${resp.status}: ${errText.slice(0, 180)}`;
        if ([503, 429, 404].includes(resp.status)) {
          console.warn(
            `⚠️ Model '${modelName}' gặp ${resp.status}. Đang chuyển sang model tiếp theo...`,
          );
          continue;
        }
        console.error(
          `❌ Gemini API HTTP ${resp.status} trên '${modelName}': ${errText}`,
        );
        return null;
      }

      const body = await resp.json();
      const rawText = body.candidates[0].content.parts[0].text;
      let cleaned = rawText.trim();
      if (cleaned.startsWith("```")) {
        cleaned = cleaned
          .replace(/^```(?:json)?\s*/, "")
          .replace(/\s*```$/, "");
      }
      return JSON.parse(cleaned);
    } catch (e) {
      if (e instanceof SyntaxError) {
        console.error(`❌ Không parse được JSON từ Gemini (${modelName})`);
        return null;
      }
      lastError = String(e);
      console.warn(
        `⚠️ Lỗi kết nối tới ${modelName}: ${e}. Đang thử model khác...`,
      );
      continue;
    } finally {
      clearTimeout(timer);
    }
  }

  console.error(`❌ Tất cả model Gemini đều không phản hồi: ${lastError}`);
  return null;
}

// ── Phân tích 1 box chat (port từ analyze) ──
async function analyze(box, userBName) {
  if (!box.B_msgs.length) {
    console.log("⏳ Đối phương chưa gửi tin nhắn nào. Bỏ qua phân tích...");
    return null;
  }

  const chatText = buildChatText(box, userBName);
  console.log(
    `🤖 Đang gửi ${chatText.length} ký tự đến Gemini để phân tích...`,
  );

  const result = await callGemini(chatText);
  if (!result || typeof result !== "object") return null;

  let alertType = result.alert_type;
  const adviceText = result.advice_text || "";
  let suggestions = Array.isArray(result.suggestions) ? result.suggestions : [];

  if (![0, 1, 2, 3].includes(alertType)) {
    console.warn(`⚠️ alert_type không hợp lệ: ${alertType}. Mặc định = 0.`);
    alertType = 0;
  }

  if (alertType !== 0) {
    while (suggestions.length < 3)
      suggestions.push("Mình cần suy nghĩ thêm nhé");
    suggestions = suggestions.slice(0, 3);
  } else {
    suggestions = [];
  }

  console.log(`✅ Kết quả AI: alert_type=${alertType}`);
  return { alert_type: alertType, advice_text: adviceText, suggestions };
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.remove("sentifySnoozeUntil");
  console.log("🚀 SENTIFY Extension đã được cài đặt thành công!");
});

// Nhận lọ tin nhắn từ content.js -> phân tích bằng Gemini -> trả về cho content.js
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== "SENTIFY_MESSAGE") return;

  const payload = msg.payload || {};
  const userB = payload.user_B || "Đối Phương";
  const box = buildBox(payload.messages);

  analyze(box, userB)
    // Giữ đúng cấu trúc { ok, data: { ai_result } } như server cũ => content.js KHÔNG cần sửa
    .then((aiResult) =>
      sendResponse({ ok: true, data: { ai_result: aiResult } }),
    )
    .catch((err) => {
      console.error("SENTIFY - Lỗi phân tích:", err);
      sendResponse({ ok: false, error: String(err) });
    });

  return true; // giữ kênh mở để trả lời bất đồng bộ
});
