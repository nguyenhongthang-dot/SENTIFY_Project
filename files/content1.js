// KKKK

// Dùng URL làm Lọ, lưu tên thật và chữ ký mốc tin nhắn
const chatMemory = {};
// Cấu trúc: chatMemory[chatId] = { partnerName, lastSig, jar: [...], pending }

let currentUrl = location.href;

const BATCH_SIZE = 5; // đủ 5 tin mới thì gửi
const JAR_MAX = 15; // lọ tối đa 15 tin
const JAR_REMOVE = 2; // đủ 15 thì xóa 2 tin cũ nhất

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

// ----- Hàm phụ: so tên & tìm tin mới -----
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
// So danh sách tin lần quét trước (prev) với lần này (cur), trả về vị trí bắt đầu của tin MỚI trong cur.
// Trả về -1 nếu danh sách đổi quá nhiều (đổi chat, tải lại...) -> đặt lại mốc.
function findNewStart(prev, cur) {
  // 1. prev nằm nguyên khối trong cur (tin mới nối ở cuối, hoặc lịch sử cũ được nạp thêm ở đầu)
  for (let j = 0; j + prev.length <= cur.length; j++) {
    let ok = true;
    for (let i = 0; i < prev.length; i++) {
      if (cur[j + i] !== prev[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return j + prev.length;
  }
  // 2. Messenger gỡ bớt tin cũ ở đầu danh sách khi cuộn: phần đuôi của prev khớp phần đầu của cur
  for (let k = 1; prev.length - k >= 2; k++) {
    const tail = prev.length - k;
    if (tail > cur.length) continue;
    let ok = true;
    for (let i = 0; i < tail; i++) {
      if (prev[k + i] !== cur[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return tail;
  }
  return -1;
}

// 🛑 HÀM KIỂM TRA NHÓM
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
    if (!sameName(t, headerName)) return true;
    senders.push(t);
  }
  // Có từ 2 người gửi khác nhau -> NHÓM
  if (new Set(senders).size > 1) return true;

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
  return countNameClusters(avatarNames) > 1;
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
    })),
  };

  try {
    chrome.runtime.sendMessage(
      { type: "SENTIFY_MESSAGE", payload },
      (response) => {
        // Đọc lastError để Chrome không báo "Unchecked runtime.lastError"
        if (chrome.runtime.lastError) return;
        // Nếu có kết quả AI và là cảnh báo (alert_type > 0), tiến hành vẽ Overlay
        if (
          response &&
          response.ok &&
          response.data &&
          response.data.ai_result
        ) {
          const aiData = response.data.ai_result;
          if (aiData.alert_type > 0) {
            showSentifyOverlay(
              aiData.alert_type,
              aiData.advice_text,
              aiData.suggestions,
            );
          }
        }
      },
    );
  } catch (e) {
    // Extension vừa được reload -> tab này cần F5. Bỏ qua im lặng.
  }
}

function scanMessages() {
  const mainChat = document.querySelector('div[role="main"]');
  if (!mainChat) return;

  const chatId = location.pathname;
  const currentUIName = getPartnerName();
  if (!currentUIName) return;

  // 🛑 CHẶN GROUP CHAT
  if (isGroupChat()) return;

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

  if (validElements.length === 0) return;

  // Lần đầu thấy chat này: chỉ ghi mốc, chưa tính tin nào là mới
  if (!chatMemory[chatId]) {
    chatMemory[chatId] = {
      partnerName: currentUIName,
      messages: validElements.map((v) => v.sig),
      jar: [], // lọ chứa tin
      count: 0, // đếm số tin mới từ lần gửi trước
    };
    return;
  }

  const mem = chatMemory[chatId];
  const curSigs = validElements.map((v) => v.sig);
  const startIdx = findNewStart(mem.messages, curSigs);
  mem.messages = curSigs; // luôn lưu ảnh chụp mới nhất làm mốc
  if (currentUIName !== "Đối Phương") mem.partnerName = currentUIName;

  // Danh sách đổi quá nhiều (đổi chat / nạp lại) -> chỉ đặt lại mốc
  if (startIdx === -1) return;

  const newMessages = validElements.slice(startIdx);

  newMessages.forEach((msg) => {
    // bỏ tin vào lọ, mỗi tin +1
    mem.jar.push({
      text: msg.text,
      isSelf: msg.isSelf,
      time: new Date().toLocaleTimeString("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    });
    mem.count++;

    // đủ BATCH_SIZE tin -> gửi NGUYÊN LỌ, reset đếm về 0
    if (mem.count >= BATCH_SIZE) {
      sendJarToBackground(mem.partnerName, mem.jar);
      mem.count = 0;
    }

    // lọ chạm 15 -> xóa 2 tin trên cùng
    if (mem.jar.length >= JAR_MAX) {
      mem.jar.splice(0, JAR_REMOVE);
    }
  });
}

const observer = new MutationObserver(() => {
  if (location.href !== currentUrl) {
    currentUrl = location.href;
  }
  scanMessages();
});

observer.observe(document.body, {
  childList: true,
  subtree: true,
  characterData: true,
});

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
