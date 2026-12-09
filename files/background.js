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

const SYSTEM_PROMPT = `Bạn là SENTIFY — trợ lý chống lừa đảo và cố vấn giao tiếp (EQ) cho người dùng A (Bạn) khi nhắn tin với B (Đối phương).

NGUYÊN TẮC:
1. Hội thoại xếp theo thời gian, dòng cuối là mới nhất. Đọc từ đầu để hiểu mạch chuyện, nhưng mọi phản hồi phải bám vào tin mới nhất của B.
2. Chỉ phân tích hành vi/cảm xúc của B nhắm tới A. Tin của A luôn hợp lệ. Cuộc trò chuyện bình thường thì trả alert_type = 0 để khỏi làm phiền.

PHÂN LOẠI alert_type:
- 0: trò chuyện vui, đùa giỡn, từ lóng bạn bè; giao dịch nhỏ dưới 300k; B than vãn hoặc nói xấu người thứ ba.
- 1 (lừa đảo): B xin/mượn tiền từ 500k trở lên kèm thúc giục chuyển gấp (dù B đang tỏ ra bực bội vẫn là loại 1); hoặc dấu hiệu hack nick/giả mạo: né gọi điện/video, nhờ chuyển vào tài khoản người lạ, mua thẻ cào, link lạ/file .apk, hỏi mã OTP.
- 2 (khó xử/căng thẳng): B giận dỗi, trách móc, gay gắt với A; hoặc đẩy A vào thế khó từ chối: nhờ vả việc khó, rủ đi chơi, mượn tiền nhạy cảm, hỏi kém duyên (lương, ngoại hình, đời tư).
- 3 (buồn bã): B tâm sự chuyện buồn thật sự (rớt môn, mất việc, cãi nhau, áp lực...), không tính than đùa.

ĐẦU RA (chỉ JSON, không thêm chữ ngoài):
- Luôn điền context_note.
- alert_type = 0: để "advice_text": "" và "suggestions": [].
- alert_type = 1, 2, 3:
  + advice_text: đúng 4 câu, mỗi câu khoảng 23 chữ (tổng khoảng 90 chữ), viết liền một đoạn. Câu 1: tâm lý ẩn sau lời B. Câu 2: hệ quả nếu A đáp vội. Câu 3-4: cách ứng xử từng bước. Giọng người từng trải, bám sát nội dung cuộc chat.
  + suggestions: đúng 3 tin nhắn A có thể gửi NGAY SAU tin cuối của B, mỗi tin dưới 60 ký tự, nối đúng mạch chuyện như người thật đang nhắn: đáp đúng điều B vừa nói hoặc hỏi, không lôi chuyện cũ, không lặp điều A đã nói. Giữ cách xưng hô và giọng điệu của A (chưa rõ thì dùng "mình/bạn"). 3 câu đi 3 hướng khác nhau.
    * Loại 1: gọi điện/video xác nhận hoặc từ chối khéo. CẤM xin STK hay mã QR.
    * Loại 2: ghi nhận thiện ý, từ chối mềm hoặc chuyển hướng để giữ thể diện cho B.
    * Loại 3: đồng cảm, công nhận cảm xúc của B. CẤM câu sáo rỗng ("Đừng buồn nữa", "Có gì đâu mà buồn", "Thôi kệ đi").

{
  "context_note": "<1 câu: B vừa nói/hỏi gì ở tin cuối, A đã đáp gì>",
  "alert_type": <0 | 1 | 2 | 3>,
  "advice_text": "<string>",
  "suggestions": ["<string>", "<string>", "<string>"]
}`;

const MANUAL_PROMPT = `Bạn là SENTIFY — cố vấn giao tiếp (EQ) cho người dùng A (Bạn) khi nhắn tin với B (Đối phương). Người dùng A vừa CHỦ ĐỘNG nhờ bạn gợi ý cách trả lời, nên LUÔN phải đưa ra gợi ý, không được bỏ trống.

NGUYÊN TẮC:
1. Hội thoại xếp theo thời gian, dòng cuối là mới nhất. Đọc từ đầu để hiểu mạch chuyện, nhưng bám vào những tin gần nhất.
2. Phân tích tâm lý, cảm xúc, ý định thật sự của B (vui, buồn, giận, đùa, thăm dò, nhờ vả, khó xử, tán tỉnh, hỏi han...) rồi giúp A trả lời phù hợp, khéo léo, đúng hoàn cảnh. Nếu thấy dấu hiệu lừa đảo (xin tiền gấp, hỏi OTP, link lạ, file .apk, né gọi video) thì nhắc A cẩn trọng ngay trong advice_text.
3. Nếu tin cuối là của A, hãy gợi ý tin A có thể nhắn tiếp để duy trì hoặc khép lại mạch chuyện cho tự nhiên.

ĐẦU RA (chỉ JSON, không thêm chữ ngoài):
- advice_text: đúng 4 câu, mỗi câu khoảng 23 chữ (tổng khoảng 90 chữ), viết liền một đoạn. Câu 1: tâm lý ẩn sau lời B. Câu 2: hệ quả nếu A đáp vội hoặc đáp sai. Câu 3-4: cách ứng xử từng bước. Giọng người từng trải, bám sát nội dung cuộc chat.
- suggestions: đúng 3 tin nhắn A có thể gửi NGAY SAU tin cuối, mỗi tin dưới 60 ký tự, nối đúng mạch chuyện như người thật đang nhắn, không lôi chuyện cũ, không lặp điều A đã nói. Giữ cách xưng hô và giọng điệu của A (chưa rõ thì dùng "mình/bạn"). 3 câu đi 3 hướng khác nhau (ví dụ: thân mật / lịch sự / khéo từ chối hoặc chuyển hướng). Nếu có dấu hiệu lừa đảo thì CẤM xin STK hay mã QR, hãy gợi ý gọi điện/video xác nhận.

{
  "context_note": "<1 câu: B vừa nói/hỏi gì, A đã đáp gì>",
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
    all.push({ ts: e.ts, text: `B (Đối phương): ${e.line}` });
  all.sort((a, b) => a.ts - b.ts);
  return all.map((x) => x.text).join("\n");
}

// ── Gọi Gemini, tự fallback model khi 503/429/404 (port từ _call_gemini) ──
async function callGemini(chatText, systemPrompt = SYSTEM_PROMPT) {
  const requestBody = {
    contents: [
      { parts: [{ text: systemPrompt + "\n\nĐoạn hội thoại:\n" + chatText }] },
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
async function analyze(box, userBName, manual = false) {
  if (!box.B_msgs.length) {
    console.log("⏳ Đối phương chưa gửi tin nhắn nào. Bỏ qua phân tích...");
    return null;
  }

  const chatText = buildChatText(box, userBName);
  console.log(
    `🤖 Đang gửi ${chatText.length} ký tự đến Gemini để phân tích...`,
  );

  const result = await callGemini(
    chatText,
    manual ? MANUAL_PROMPT : SYSTEM_PROMPT,
  );
  if (!result || typeof result !== "object") return null;

  if (manual) {
    const adv = result.advice_text || "";
    let sugg = Array.isArray(result.suggestions)
      ? result.suggestions.filter(Boolean)
      : [];
    if (!adv || !sugg.length) return null;
    while (sugg.length < 3) sugg.push("Mình cần suy nghĩ thêm nhé");
    return { alert_type: 4, advice_text: adv, suggestions: sugg.slice(0, 3) };
  }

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

  const manual = payload.mode === "manual";

  analyze(box, userB, manual)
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

chrome.action.onClicked.addListener((tab) => {
  if (!tab || !tab.id) return;
  chrome.tabs.sendMessage(tab.id, { type: "SENTIFY_MANUAL_REQUEST" }, () => {
    void chrome.runtime.lastError;
  });
});
