// ===== SENTIFY content.js — bản chống mất tin =====
// ===== BẢNG CHẨN ĐOÁN (góc dưới trái trang) — xóa khối này khi đã sửa xong =====
const FORCE_ALLOW_GROUP = false; // true = KHÔNG chặn nhóm (chỉ dùng để test)
const diag = {
  jarText: "-",
  advice: "-",
  reason: "-",
  stage: "đang khởi động...",
  name: "-",
  group: "-",
  elems: "-",
  count: "-",
  sent: 0,
  resp: "chưa gửi lần nào",
  err: "",
};
function renderDiag() {
  if (!document.body) return;
  let b = document.getElementById("sentify-diag");
  if (!b) {
    b = document.createElement("div");
    b.id = "sentify-diag";
    b.style.cssText =
      "position:fixed;left:8px;bottom:8px;z-index:2147483647;background:rgba(0,0,0,0.25);color:#0f0;text-shadow:0 0 3px #000;font:12px/1.5 monospace;padding:8px 12px;border-radius:8px;pointer-events:none;max-width:520px;white-space:pre-wrap";
    document.body.appendChild(b);
  }
  const t = `SENTIFY content.js: ĐÃ CHẠY
Bước: ${diag.stage}
Tên đối phương: ${diag.name}
Là nhóm?: ${diag.group}
Lý do: ${diag.reason}
Số khối text thấy: ${diag.elems}
Đếm tin mới: ${diag.count}/${BATCH_SIZE}
Đã gửi lên background: ${diag.sent} lần
Phản hồi: ${diag.resp}
AI nói: ${diag.advice}
Tin vừa gửi Gemini (A=bạn, B=đối phương):
${diag.jarText}${diag.err ? "\nLỖI: " + diag.err : ""}`;
  if (b.textContent !== t) b.textContent = t;
}

// Dùng đường dẫn URL làm Lọ
const chatMemory = {};
// Cấu trúc: chatMemory[chatId] = { partnerName, tail: [sig...], jar: [...], count }

let currentUrl = location.href;
let settleUntil = 0; // (chuyển lên đây để khối lưu mốc bên dưới dùng được)

const BATCH_SIZE = 5; // đủ 5 tin mới thì gửi
const JAR_MAX = 15; // lọ tối đa 15 tin
const JAR_REMOVE = 2; // đủ 15 thì xóa 2 tin cũ nhất

const TAIL_LEN = 3; // số tin cuối dùng làm "mốc" (3 để ít khớp nhầm khi có nhiều tin lặp)
const MAX_NEW = 60; // một lần quét tối đa coi là bao nhiêu tin mới (chống khớp nhầm)
const SETTLE_MS = 800; // đợi Messenger render xong sau khi đổi chat
const MAX_CATCHUP_STEPS = 40; // số lần cuộn lên tối đa để tìm lại mốc

// ===== LƯU MỐC + LỌ + ĐẾM XUỐNG Ổ ĐĨA (lọ/đếm hết hạn sau 3 tiếng, mốc giữ mãi) =====
const STORE_KEY = "sentify_tails_v1";
const MAX_AGE_MS = 3 * 60 * 60 * 1000; // 3 tiếng
const LAST_MSG_KEY = "sentify_last_msg_at";
let lastMsgAt = 0; // lần cuối nhận tin ở BẤT KỲ chai nào
let lastTs = 0; // để ts luôn tăng dần

function hasStorage() {
  return (
    typeof chrome !== "undefined" && chrome.storage && chrome.storage.local
  );
}

function loadStore() {
  return new Promise((resolve) => {
    if (!hasStorage()) return resolve();
    try {
      chrome.storage.local.get([STORE_KEY, LAST_MSG_KEY], (res) => {
        const saved = (res && res[STORE_KEY]) || {};
        lastMsgAt = Number(res && res[LAST_MSG_KEY]) || 0;
        const expired = lastMsgAt > 0 && Date.now() - lastMsgAt >= MAX_AGE_MS;
        for (const id in saved) {
          const s = saved[id];
          if (s && Array.isArray(s.tail) && s.tail.length) {
            chatMemory[id] = {
              partnerName: s.partnerName,
              tail: s.tail.slice(-TAIL_LEN),
              jar: Array.isArray(s.jar) ? s.jar.slice(-JAR_MAX) : [], // chai LUÔN giữ
              count: expired ? 0 : Number(s.count) || 0, // chỉ count bị reset
            };
          }
        }
        resolve();
      });
    } catch (e) {
      resolve();
    }
  });
}

function expireCountsIfIdle() {
  if (!lastMsgAt || Date.now() - lastMsgAt < MAX_AGE_MS) return;
  let changed = false;
  for (const id in chatMemory) {
    if (chatMemory[id].count) {
      chatMemory[id].count = 0;
      changed = true;
    }
  }
  if (changed) saveStore();
}
const storeReady = loadStore();

let saveTimer = null;
let lastSaved = "";
function saveStore() {
  if (!hasStorage()) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushStore, 500);
}
function flushStore() {
  if (!hasStorage()) return;
  try {
    const out = {};
    for (const id in chatMemory) {
      const m = chatMemory[id];
      if (!m || !Array.isArray(m.tail) || !m.tail.length) continue;
      out[id] = {
        partnerName: m.partnerName,
        tail: m.tail,
        jar: m.jar,
        count: m.count,
      };
    }
    const json = JSON.stringify(out); // chưa có savedAt
    if (json === lastSaved) return; // không đổi thì khỏi ghi lại
    lastSaved = json;

    const stamp = Date.now(); // chỉ đóng dấu giờ khi thật sự có thay đổi
    for (const id in out) out[id].savedAt = stamp;
    chrome.storage.local.set({ [STORE_KEY]: out });
  } catch (e) {}
}
window.addEventListener("pagehide", flushStore); // lưu mốc ngay khi đóng tab

// Mới tải trang: đợi Messenger render đủ rồi mới quét
settleUntil = Date.now() + 1500;

function getPartnerName() {
  const nameElement = document.querySelector(
    'span[dir="auto"] h1[dir="auto"], div[role="main"] span[dir="auto"]',
  );
  if (nameElement && nameElement.innerText.trim() !== "") {
    return nameElement.innerText.trim();
  }

  const h1 = document.querySelector('h1[dir="auto"]');
  if (h1 && h1.innerText.trim() !== "") {
    return h1.innerText.trim();
  }

  return null;
}

// ----- Hàm phụ: so tên -----
function normName(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
// "thang" và "thang nguyen hong" coi là CÙNG một người (Messenger e2ee hay hiện tên ngắn)
function sameName(a, b) {
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}
function countNameClusters(names) {
  const reps = [];
  for (const n of names) if (!reps.some((r) => sameName(r, n))) reps.push(n);
  return reps.length;
}

// 🛑 HÀM KIỂM TRA NHÓM (GIỮ NGUYÊN)
//  - Chat 1-1: thẻ <h4> (nhãn tên người gửi) chỉ là tên đối phương (có thể là tên ngắn / biệt danh
//    giống header) hoặc "Bạn đã gửi".
//  - Nhóm: có <h4> tên một người KHÔNG liên quan tên header, hoặc từ 2 người gửi khác nhau.
//  - Ảnh có alt là emoji/icon (vd nút ở ô soạn tin) phải bị loại, không được tính là "một người".
function isGroupChat() {
  const mainChat = document.querySelector('div[role="main"]');
  if (!mainChat) return false;

  const headerName = normName(getPartnerName());
  const senders = [];

  // 1. Thẻ <h4> = nhãn tên người gửi trên bong bóng
  for (const h of mainChat.querySelectorAll("h4")) {
    const t = normName(h.innerText);
    if (!t) continue;
    if (t === "bạn đã gửi" || t === "you sent" || t === "bạn" || t === "you")
      continue;
    if (/\sđã\s/.test(t)) continue; // thông báo hệ thống

    // Tên lạ, không liên quan tên trên header -> NHÓM
    if (!sameName(t, headerName)) {
      diag.reason =
        'thẻ <h4> = "' +
        t.slice(0, 40) +
        '" không khớp header "' +
        headerName +
        '"';
      return true;
    }
    senders.push(t);
  }
  // Có từ 2 người gửi khác nhau -> NHÓM
  if (new Set(senders).size > 1) {
    diag.reason =
      "nhiều người gửi (h4): " +
      Array.from(new Set(senders)).slice(0, 4).join(" | ");
    return true;
  }

  // 2. Chốt chặn phụ: avatar có từ 2 người khác nhau -> NHÓM
  const avatarNames = [];
  const ignoreAlts = [
    "đã xem",
    "đang hoạt động",
    "thu hồi",
    "gửi lúc",
    "biểu tượng",
    "mở ảnh",
    "open photo",
    "nhãn dán",
    "sticker",
    "ảnh gif",
    "phát video",
    "tải xuống",
  ];

  for (const img of mainChat.querySelectorAll("img[alt]")) {
    if (img.width > 45 || img.height > 45) continue;
    const altText = img.getAttribute("alt").trim();
    if (altText.length < 2) continue;
    if (!/\p{L}/u.test(altText)) continue; // bỏ emoji/icon không có chữ cái
    const lowerAlt = normName(altText);
    if (ignoreAlts.some((w) => lowerAlt.includes(w))) continue;
    avatarNames.push(lowerAlt);
  }
  if (countNameClusters(avatarNames) > 1) {
    diag.reason =
      "avatar alt: " + Array.from(new Set(avatarNames)).slice(0, 4).join(" | ");
    return true;
  }

  diag.reason =
    "chat 1-1 (h4: " +
    (Array.from(new Set(senders)).join(", ") || "không có") +
    ")";
  return false;
}

function detectIsSelf(element) {
  const mainChat = document.querySelector('div[role="main"]');
  if (!mainChat) return false;

  const chatRect = mainChat.getBoundingClientRect();
  const elRect = element.getBoundingClientRect();

  const elCenter = (elRect.left + elRect.right) / 2;
  const chatCenter = (chatRect.left + chatRect.right) / 2;

  return elCenter > chatCenter;
}

function sendJarToBackground(partnerName, jar) {
  const payload = {
    user_A: "Bạn",
    user_B: partnerName,
    messages: jar.map((m) => ({
      message: m.text,
      is_self: m.isSelf,
      timestamp: m.time,
      ts: m.ts,
    })),
  };

  diag.sent++;
  diag.jarText = jar
    .slice(-5)
    .map((m) => (m.isSelf ? "A: " : "B: ") + m.text.slice(0, 40))
    .join("\n");
  diag.resp = "đang chờ background/Gemini...";
  diag.err = "";
  renderDiag();
  try {
    chrome.runtime.sendMessage(
      { type: "SENTIFY_MESSAGE", payload },
      (response) => {
        if (chrome.runtime.lastError) {
          diag.err = "sendMessage: " + chrome.runtime.lastError.message;
          diag.resp = "KHÔNG nhận được phản hồi";
          renderDiag();
          return;
        }
        if (!response) {
          diag.resp = "background trả về rỗng";
        } else if (!response.ok) {
          diag.resp = "background báo lỗi";
          diag.err = String(response.error);
        } else if (!response.data || !response.data.ai_result) {
          diag.resp =
            "ai_result = null (Gemini lỗi hoặc không có tin của đối phương) -> xem console service worker";
        } else {
          const aiData = response.data.ai_result;
          diag.advice = String(aiData.advice_text || "(trống)").slice(0, 150);
          diag.resp =
            "Gemini OK, alert_type = " +
            aiData.alert_type +
            (aiData.alert_type > 0
              ? " -> hiện popup"
              : " -> bình thường, KHÔNG hiện popup");
          if (aiData.alert_type > 0) {
            showSentifyOverlay(
              aiData.alert_type,
              aiData.advice_text,
              aiData.suggestions,
            );
          }
        }
        renderDiag();
      },
    );
  } catch (e) {
    diag.err =
      "sendMessage ném lỗi: " +
      e.message +
      " (thường do reload extension mà chưa F5 trang)";
    renderDiag();
  }
}

function getScroller() {
  const main = document.querySelector('div[role="main"]');
  if (!main) return null;
  let best = null;
  for (const el of main.querySelectorAll("div")) {
    if (el.scrollHeight <= el.clientHeight + 50) continue;
    const oy = getComputedStyle(el).overflowY;
    if (oy !== "auto" && oy !== "scroll") continue;
    if (
      !best ||
      el.clientHeight * el.clientWidth > best.clientHeight * best.clientWidth
    )
      best = el;
  }
  return best;
}

function isAtBottom() {
  const s = getScroller();
  if (!s) return true;
  return s.scrollHeight - s.scrollTop - s.clientHeight < 150;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ===== Đọc các tin đang có trong DOM (theo đúng thứ tự trên màn hình) =====
function readVisible(mainChat) {
  const elements = Array.from(mainChat.querySelectorAll('div[dir="auto"]'));
  const validElements = [];

  elements.forEach((el) => {
    if (el.querySelector('div[dir="auto"]')) return;
    if (el.closest('[contenteditable="true"], [role="textbox"]')) return;

    let text = el.innerText.trim();
    if (!text) return;

    const lowerText = text.toLowerCase();
    const isUIGarbage =
      lowerText.startsWith("nhấp, tin nhắn") ||
      lowerText.startsWith("nhấp để") ||
      lowerText.includes("gửi lúc") ||
      /^\d{1,2}:\d{2}(\s*(am|pm|sa|ch))?$/i.test(lowerText) ||
      ["đã gửi", "đã xem", "đang hoạt động", "chỉnh sửa", "thu hồi"].includes(
        lowerText,
      );

    if (!isUIGarbage) {
      const isSelf = detectIsSelf(el);
      validElements.push({
        text: text,
        isSelf: isSelf,
        sig: `${isSelf ? "Self" : "Partner"}::${text}`,
      });
    }
  });
  return validElements;
}

// ===== Tìm vị trí tin MỚI dựa vào "mốc đuôi" =====
// Trả về chỉ số bắt đầu của tin mới trong curSigs; curSigs.length = không có tin mới; -1 = không thấy mốc.
function findBlockStarts(block, cur) {
  const res = [];
  for (let j = 0; j + block.length <= cur.length; j++) {
    let ok = true;
    for (let i = 0; i < block.length; i++) {
      if (cur[j + i] !== block[i]) {
        ok = false;
        break;
      }
    }
    if (ok) res.push(j);
  }
  return res;
}
function locateNew(tail, cur) {
  if (!tail || tail.length === 0) return -1;
  // Thử mốc đầy đủ trước, rồi mốc ngắn dần (phòng khi tin cuối bị thu hồi/xóa)
  for (let e = tail.length; e >= 1; e--) {
    const block = tail.slice(
      Math.max(0, e - 3 > 0 && e !== tail.length ? e - 3 : 0),
      e,
    );
    if (tail.length > 1 && block.length < 2) continue;
    const starts = findBlockStarts(block, cur);
    if (starts.length === 0) continue;
    // Mốc là tin cuối đã thấy => lấy vị trí khớp MUỘN NHẤT (gần đáy nhất).
    // Chọn sớm nhất sẽ làm cả đống tin cũ lặp ("Hú", "Bạn ơi"...) bị đếm thành tin mới.
    return starts[starts.length - 1] + block.length;
  }
  return -1;
}

// Ghép đoạn cũ (older, ở trên) với đoạn mới (newer, ở dưới) dựa vào phần giao nhau
function mergeUp(older, newer) {
  const max = Math.min(older.length, newer.length);
  for (let k = max; k >= 1; k--) {
    let ok = true;
    for (let i = 0; i < k; i++) {
      if (older[older.length - k + i].sig !== newer[i].sig) {
        ok = false;
        break;
      }
    }
    if (ok) return older.concat(newer.slice(k));
  }
  return older.concat(newer);
}

// Mốc không còn trong DOM (tin về quá nhiều) -> cuộn ngược lên tìm lại, ghép các đoạn, rồi cuộn về đáy
async function catchUp(chatId, tail, bottomList) {
  let merged = bottomList.slice();
  let lastHeight = -1;
  let stuck = 0;
  try {
    for (let step = 0; step < MAX_CATCHUP_STEPS; step++) {
      if (location.pathname !== chatId) return null; // đã đổi chat -> bỏ
      const s = getScroller();
      const main = document.querySelector('div[role="main"]');
      if (!s || !main) break;

      s.scrollTop = Math.max(0, s.scrollTop - s.clientHeight * 0.6);
      diag.stage = "🔎 Đang tìm lại tin bị lỡ (bước " + (step + 1) + ")";
      renderDiag();
      await sleep(400);

      merged = mergeUp(readVisible(main), merged);
      if (
        locateNew(
          tail,
          merged.map((m) => m.sig),
        ) !== -1
      )
        break;

      if (s.scrollTop <= 0) {
        // đã chạm đỉnh: chờ Messenger nạp thêm lịch sử, nếu không đổi thì dừng
        if (s.scrollHeight === lastHeight) stuck++;
        else stuck = 0;
        lastHeight = s.scrollHeight;
        if (stuck >= 2) break;
      }
    }
  } finally {
    const s2 = getScroller();
    if (s2) s2.scrollTop = s2.scrollHeight;
    await sleep(250);
  }
  return location.pathname === chatId ? merged : null;
}

// ===== Xử lý một tin mới (logic lọ giữ nguyên) =====
function pushToJar(mem, msg) {
  const ts = Math.max(Date.now(), lastTs + 1); // không bao giờ trùng ts
  lastTs = ts;
  mem.jar.push({
    text: msg.text,
    isSelf: msg.isSelf,
    ts,
    time: new Date(ts).toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }),
  });

  lastMsgAt = ts; // mốc 3 tiếng chỉ cập nhật khi có tin thật
  try {
    chrome.storage.local.set({ [LAST_MSG_KEY]: ts });
  } catch (e) {}

  if (isSentifySnoozed()) {
    // Tạm dừng: vẫn nạp tin vào chai, GIỮ NGUYÊN count, không gửi
    diag.count = mem.count;
    diag.stage = "⏸ Đang tạm dừng gửi AI (vẫn lưu tin, count giữ nguyên)";
  } else {
    mem.count++;
    diag.count = mem.count;
    diag.stage = "✓ Phát hiện tin mới: " + msg.text.slice(0, 25);

    // đủ BATCH_SIZE tin -> gửi NGUYÊN LỌ, reset đếm về 0
    if (mem.count >= BATCH_SIZE) {
      sendJarToBackground(mem.partnerName, mem.jar); // gửi CẢ chai
      mem.count = 0;
      diag.count = 0;
    }
  }

  // lọ chạm 15 -> xóa 2 tin trên cùng
  if (mem.jar.length >= JAR_MAX) {
    mem.jar.splice(0, JAR_REMOVE);
  }
}

// ===== Quét chính =====
let scanning = false;
let rescan = false;
let scanTimer = null;

function checkUrlChange() {
  if (location.href !== currentUrl) {
    currentUrl = location.href;
    settleUntil = Date.now() + SETTLE_MS; // chờ chat mới render xong mới quét
  }
}

function scheduleScan(delay = 250) {
  checkUrlChange();
  if (scanTimer) return;
  scanTimer = setTimeout(() => {
    scanTimer = null;
    scanMessages();
  }, delay);
}

async function scanMessages() {
  if (scanning) {
    rescan = true;
    return;
  }
  scanning = true;
  try {
    await scanOnce();
  } catch (e) {
    diag.err = "scan: " + e.message;
  } finally {
    scanning = false;
    saveStore();
    renderDiag();
    if (rescan) {
      rescan = false;
      scheduleScan(300);
    }
  }
}

async function scanOnce() {
  await storeReady; // đợi nạp mốc cũ xong mới quét
  expireCountsIfIdle(); // phải chạy TRƯỚC khi nhận tin mới
  const mainChat = document.querySelector('div[role="main"]');
  if (!mainChat) {
    diag.stage = "✗ Không thấy div[role=main] (giao diện Messenger khác)";
    return;
  }

  checkUrlChange();
  const wait = settleUntil - Date.now();
  if (wait > 0) {
    diag.stage = "⏳ Đang đợi chat tải xong";
    scheduleScan(wait + 50);
    return;
  }

  const chatId = location.pathname;
  const currentUIName = getPartnerName();
  diag.name = currentUIName;
  diag.count = chatMemory[chatId] ? chatMemory[chatId].count : "chưa có mốc";

  if (!currentUIName) {
    diag.stage = "✗ Không đọc được tên đối phương (selector tên sai)";
    return;
  }

  // 🛑 CHẶN GROUP CHAT (GIỮ NGUYÊN)
  const _g = isGroupChat();
  diag.group = _g;
  if (_g && !FORCE_ALLOW_GROUP) {
    diag.stage = "✗ Bị nhận là CHAT NHÓM nên bỏ qua";
    return;
  }

  const visible = readVisible(mainChat);
  diag.elems = visible.length;
  if (visible.length === 0) {
    diag.stage =
      "✗ Không thấy tin nhắn nào (selector div[dir=auto] không khớp)";
    return;
  }

  const mem = chatMemory[chatId];

  // Cuộn lên xem lịch sử: KHÔNG đếm, KHÔNG đổi mốc (testcase 1)
  if (!isAtBottom()) {
    diag.stage = "⏸ Đang xem tin cũ (không ở đáy), không đếm";
    return;
  }

  const tailOf = (list) => list.slice(-TAIL_LEN).map((m) => m.sig);

  // Lần đầu thấy chat này: ghi mốc (đang ở đáy nên đuôi là tin mới nhất thật sự)
  if (!mem) {
    chatMemory[chatId] = {
      partnerName: currentUIName,
      tail: tailOf(visible),
      jar: [],
      count: 0,
    };
    diag.count = 0;
    diag.stage =
      "✓ Đã ghi mốc " + visible.length + " tin. Hãy nhắn thêm tin MỚI để test";
    return;
  }

  if (currentUIName !== "Đối Phương") mem.partnerName = currentUIName;

  let list = visible;
  let idx = locateNew(
    mem.tail,
    list.map((m) => m.sig),
  );

  // Mốc không còn trong DOM (đổi chat / tab ẩn / tắt màn hình, tin về nhiều) -> cuộn lên tìm lại
  if (idx === -1) {
    const full = await catchUp(chatId, mem.tail, list);
    if (!full) return; // đã đổi chat giữa chừng, lần sau quét lại
    list = full;
    idx = locateNew(
      mem.tail,
      list.map((m) => m.sig),
    );
  }

  if (idx === -1) {
    // Hết cách tìm mốc: đặt lại mốc từ đáy hiện tại
    const fresh = readVisible(
      document.querySelector('div[role="main"]') || mainChat,
    );
    mem.tail = tailOf(fresh.length ? fresh : list);
    diag.stage = "⚠ Không tìm lại được mốc, đặt lại mốc";
    return;
  }

  const newMessages = list.slice(idx);
  mem.tail = tailOf(list); // cập nhật mốc = tin cuối cùng đã xử lý

  if (newMessages.length === 0) {
    diag.stage = "✓ Đang theo dõi, chưa có tin mới";
    return;
  }

  // Đưa vào lọ ĐÚNG THỨ TỰ
  newMessages.forEach((msg) => pushToJar(mem, msg));
}

// ===== Kích hoạt quét =====
const observer = new MutationObserver((muts) => {
  const d = document.getElementById("sentify-diag");
  if (d && muts.every((m) => d.contains(m.target))) return; // bỏ qua thay đổi do bảng chẩn đoán
  scheduleScan(250);
});

renderDiag();

observer.observe(document.body, {
  childList: true,
  subtree: true,
  characterData: true,
});

// Tab ẩn / tắt màn hình / quay lại tab: quét bù ngay
document.addEventListener("visibilitychange", () => scheduleScan(300));
window.addEventListener("focus", () => scheduleScan(300));
// Chốt an toàn: quét định kỳ (đổi URL không phải lúc nào cũng gây mutation)
setInterval(() => scheduleScan(0), 2000);

// // ===== TEST TẠM - xem xong thì XÓA =====
// setTimeout(() => {
//   showSentifyOverlay(
//     1,
//     "Bạn ơi việc một người thân quen nhờ chuyển tiền hộ tồn tại nguy cơ người đó đã bị hack acc nhé, hãy gọi điện số trực tiếp xác minh với người đó cho dù có thân thiết đến nhường nào đi nữa, nếu vẫn chưa thấy mặt, nghe giọng đừng bao giờ chuyển tiền, hãy dừng lại vài giây suy nghĩ.\nHãy nhớ: Chuyển tiền đi thì dễ, lấy lại được mới khó.",
//     [
//       "Mình muốn gọi điện để xác minh nhé",
//       "Bạn ơi mình hết tiền rồi không chuyển được",
//       "Đợi mình 20 phút nữa được không ?",
//     ],
//   );
// }, 2000);
// // ===== HẾT TEST =====
