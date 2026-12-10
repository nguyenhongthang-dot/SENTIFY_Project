// Popup cảnh báo Sentify: chỉ dựng HTML + xử lý thao tác nút.
// Giao diện (CSS) nằm ở overlay.css, logic quét tin nhắn nằm ở content.js.

// ===== Tạm dừng gửi AI sau khi tick "Không hiện cảnh báo trong vòng 1 tiếng" =====
const SNOOZE_MS = 60 * 1000; // 1 tiếng (nhớ đổi lại nếu đang để 60 * 1000 để test)
const SNOOZE_KEY = "sentifySnoozeUntil";
let sentifySnoozeUntil = 0; // mốc thời gian (ms) hết tạm dừng

// Nạp mốc đã lưu khi trang vừa mở / F5 / mở lại tab
try {
  chrome.storage.local.get(SNOOZE_KEY, (res) => {
    if (chrome.runtime.lastError) return;
    sentifySnoozeUntil = Number(res && res[SNOOZE_KEY]) || 0;
  });
  // Đồng bộ giữa các tab Messenger đang mở + khi background xóa mốc lúc reload
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[SNOOZE_KEY]) {
      sentifySnoozeUntil = Number(changes[SNOOZE_KEY].newValue) || 0;
    }
  });
} catch (e) {
  // Extension vừa reload -> tab này cần F5
}

function setSentifySnooze() {
  sentifySnoozeUntil = Date.now() + SNOOZE_MS;
  try {
    chrome.storage.local.set({ [SNOOZE_KEY]: sentifySnoozeUntil });
  } catch (e) {}
}

function isSentifySnoozed() {
  return Date.now() < sentifySnoozeUntil;
}

// Phát âm thanh trước khi hiện popup
function playPopupSound() {
  try {
    const audio = new Audio(chrome.runtime.getURL("popupsound.wav"));
    audio.volume = 1.0; // 0.0 -> 1.0
    audio
      .play()
      .catch((e) => console.warn("SENTIFY: không phát được âm thanh:", e));
  } catch (e) {
    console.warn("SENTIFY: lỗi âm thanh:", e);
  }
}

let sentifyOverlayPending = false;

// ===== Cờ "đang chờ AI" + trạng thái popup bận (dùng chung với content.js) =====
let sentifyAiPending = false;
let sentifyAiTimer = null;
let sentifyLastLock = false;

function isSentifyPopupBusy() {
  return (
    sentifyOverlayPending ||
    !!document.getElementById("sentify-overlay-wrapper")
  );
}
// count bị đóng băng khi: đang chờ AI HOẶC popup đang chờ hiện/đang hiện
function isSentifyCountFrozen() {
  return sentifyAiPending || isSentifyPopupBusy();
}

// Báo background khóa/mở khóa nút logo của TAB này
function updateSentifyLock() {
  const busy = isSentifyCountFrozen();
  if (busy === sentifyLastLock) return;
  sentifyLastLock = busy;
  try {
    chrome.runtime.sendMessage(
      { type: "SENTIFY_POPUP_LOCK", locked: busy },
      () => void chrome.runtime.lastError,
    );
  } catch (e) {}
}

function setSentifyAiPending(v) {
  sentifyAiPending = v;
  clearTimeout(sentifyAiTimer);
  if (v) {
    // chốt an toàn: 60 giây không có phản hồi thì tự mở khóa
    sentifyAiTimer = setTimeout(() => {
      sentifyAiPending = false;
      updateSentifyLock();
    }, 60000);
  }
  updateSentifyLock();
}

// Mới tải/F5 trang: chắc chắn nút logo đang mở khóa
try {
  chrome.runtime.sendMessage(
    { type: "SENTIFY_POPUP_LOCK", locked: false },
    () => void chrome.runtime.lastError,
  );
} catch (e) {}

// Phát âm thanh -> chờ 1 giây -> mới hiện popup
async function showSentifyOverlay(
  alert_type,
  advice_text,
  suggestions,
  force = false,
) {
  if (alert_type === 0) return;
  if (!force && (sentifyOverlayPending || isSentifySnoozed())) return;
  const oldPopup = document.getElementById("sentify-overlay-wrapper");
  if (oldPopup) {
    if (!force) return;
    oldPopup.remove();
  }

  sentifyOverlayPending = true;
  updateSentifyLock(); // ← THÊM
  playPopupSound();
  await new Promise((r) => setTimeout(r, 1000)); // chờ 1 giây
  sentifyOverlayPending = false;

  renderSentifyOverlay(alert_type, advice_text, suggestions);
  updateSentifyLock(); // ← THÊM
}

function renderSentifyOverlay(alert_type, advice_text, suggestions) {
  // Loại 0 => không hiển thị. Đã có popup => bỏ qua
  if (alert_type === 0) return;
  if (document.getElementById("sentify-overlay-wrapper")) return;

  // ---- Thông số màu / tiêu đề (y hệt Popup.py) ----
  let alertTitle, alertColor, iconColor;
  if (alert_type === 1) {
    alertTitle = "CẢNH BÁO: ĐỐI PHƯƠNG CÓ NGUY CƠ LỪA ĐẢO !!!";
    alertColor = "#EA6137";
    iconColor = "#EF4444";
  } else if (alert_type === 2) {
    alertTitle = "PHÂN TÍCH: ĐỐI PHƯƠNG ĐANG NỔI GIẬN";
    alertColor = "#FF8800";
    iconColor = alertColor;
  } else if (alert_type === 3) {
    alertTitle = "PHÂN TÍCH: ĐỐI PHƯƠNG ĐANG BUỒN BÃ";
    alertColor = "#f2ce1b";
    iconColor = alertColor;
  } else if (alert_type === 4) {
    alertTitle = "GỢI Ý: CÁCH TRẢ LỜI PHÙ HỢP";
    alertColor = "#06b0c3";
    iconColor = "#06b0c3";
  } else {
    alertTitle = "THÔNG BÁO HỆ THỐNG";
    alertColor = "#2ECC71";
    iconColor = alertColor;
  }

  // Escape HTML (giống html.escape trong Python)
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const safeAdvice = esc(advice_text).replace(/\n/g, "<br>");
  const suggList = (suggestions || []).filter(Boolean).slice(0, 3);
  const suggestionsHTML = suggList
    .map((t, i) => `<button class="sugg" data-index="${i}">${esc(t)}</button>`)
    .join("");

  // ---- Host + Shadow DOM (tránh CSS của Facebook/Messenger/Zalo ghi đè) ----
  const wrapper = document.createElement("div");
  wrapper.id = "sentify-overlay-wrapper";
  wrapper.style.cssText =
    "position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:2147483647;visibility:hidden;";
  const root = wrapper.attachShadow({ mode: "open" });

  // CSS nạp từ file overlay.css (phải khai báo web_accessible_resources trong manifest.json)
  root.innerHTML = `
    <link rel="stylesheet" href="${chrome.runtime.getURL("overlay.css")}">

    <div class="stage">
      <div class="card" id="card">
        <div class="inner">

          <div class="header">
            <!-- Gradient dùng objectBoundingBox y hệt qlineargradient(x1:0,y1:0,x2:1,y2:0.4) -->
            <svg class="header-bg" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <linearGradient id="hg" x1="0" y1="0" x2="1" y2="0.4">
                  <stop offset="0" stop-color="#C52820"/>
                  <stop offset="1" stop-color="#EA6137"/>
                </linearGradient>
              </defs>
              <rect width="100%" height="100%" fill="url(#hg)"/>
            </svg>

            <!-- Chữ SENTIFY: bóng đổ lệch 4px + viền trắng 5px bo tròn + chữ xanh (giống paintEvent) -->
            <svg class="title-svg" xmlns="http://www.w3.org/2000/svg">
              <text x="50%" y="56" text-anchor="middle"
                    font-family="'Arial Black','Arial',sans-serif" font-weight="900" font-size="48"
                    fill="rgba(70,10,10,0.59)">SENTIFY</text>
              <text x="50%" y="52" text-anchor="middle"
                    font-family="'Arial Black','Arial',sans-serif" font-weight="900" font-size="48"
                    fill="#03A0B2" stroke="#FFFFFF" stroke-width="5"
                    stroke-linejoin="round" stroke-linecap="round"
                    paint-order="stroke fill">SENTIFY</text>
            </svg>

            <p class="sub">Hệ thống giám sát an toàn và phân tích cảm xúc</p>
            <button class="close" id="close-btn">✕</button>
          </div>

          <div class="body">
            <div class="alert-row">
              <div class="icon" style="background:${iconColor}">!</div>
              <div class="alert-title" style="color:${alertColor}">${alertTitle}</div>
            </div>

            <p class="advice">${safeAdvice}</p>

            <div class="suggest-label">Bạn có thể tham khảo 3 gợi ý dưới đây để phản hồi đối phương :</div>
            ${suggestionsHTML}

            <div class="action">
              <div class="snooze" id="snooze" role="checkbox" aria-checked="false" tabindex="0">
                <span>Không hiện cảnh báo trong vòng 1 giờ ?</span>
                <span class="snooze-box">
                  <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path d="M5 12.6l4.6 4.6L19 7.6" stroke="#FFFFFF" stroke-width="3"
                          stroke-linecap="round" stroke-linejoin="round"/>
                  </svg>
                </span>
              </div>
              <button class="use" id="use-btn" disabled>Dùng gợi ý này</button>
            </div>
          </div>

        </div>
      </div>
    </div>
  `;

  // Ẩn popup tới khi CSS nạp xong để không bị nháy giao diện thô
  const cssLink = root.querySelector('link[rel="stylesheet"]');
  const reveal = () => {
    wrapper.style.visibility = "visible";
    root.querySelector(".stage").classList.add("show"); // ← THÊM: bắt đầu hiệu ứng hiện
  };
  cssLink.addEventListener("load", reveal);
  cssLink.addEventListener("error", reveal);

  document.body.appendChild(wrapper);

  // ---- Tự thu nhỏ theo tỉ lệ nếu màn hình nhỏ (giữ nguyên bố cục cân đối) ----
  const card = root.getElementById("card");
  const fit = () => {
    const s = Math.min(
      0.8,
      (window.innerHeight * 0.96) / 760,
      (window.innerWidth * 0.96) / 540,
    );
    card.style.transform = `scale(${s})`;
  };
  fit();
  window.addEventListener("resize", fit);
  let snoozeChecked = false;
  const cleanup = () => {
    if (snoozeChecked) setSentifySnooze(); // ← THÊM
    window.removeEventListener("resize", fit);
    wrapper.remove();
    updateSentifyLock(); // ← THÊM
  };

  // ---- Logic: chọn 1 gợi ý (exclusive) + copy ----
  let selectedText = "";
  const closeBtn = root.getElementById("close-btn");
  const useBtn = root.getElementById("use-btn");
  const suggBtns = root.querySelectorAll(".sugg");

  closeBtn.addEventListener("click", cleanup);

  const snoozeEl = root.getElementById("snooze");
  const toggleSnooze = () => {
    snoozeChecked = !snoozeChecked;
    snoozeEl.classList.toggle("checked", snoozeChecked);
    snoozeEl.setAttribute("aria-checked", String(snoozeChecked));
  };
  snoozeEl.addEventListener("click", toggleSnooze);
  snoozeEl.addEventListener("keydown", (e) => {
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      toggleSnooze();
    }
  });

  suggBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      suggBtns.forEach((b) => b.classList.remove("active", "bump"));
      btn.classList.add("active");
      void btn.offsetWidth; // reset để animation chạy lại
      btn.classList.add("bump"); // nhún 1 cái
      selectedText = suggList[Number(btn.dataset.index)];
      useBtn.disabled = false;
      useBtn.classList.add("active");
    });
    btn.addEventListener("animationend", () => btn.classList.remove("bump"));
  });

  const fallbackCopy = (text) => {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0;";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
    } catch (e) {}
    ta.remove();
  };

  let busy = false;
  useBtn.addEventListener("click", () => {
    if (!selectedText || busy) return;
    busy = true;
    useBtn.classList.remove("press");
    void useBtn.offsetWidth;
    useBtn.classList.add("press"); // nút nhún 1 cái

    const done = () => {
      console.log("Đã copy: " + selectedText);
      setTimeout(() => {
        cleanup(); // đóng popup
        showCopiedToast(); // rồi hiện thông báo "Đã sao chép gợi ý"
      }, 350); // chờ nhún xong rồi mới đóng popup
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(selectedText)
        .then(done)
        .catch(() => {
          fallbackCopy(selectedText);
          done();
        });
    } else {
      fallbackCopy(selectedText);
      done();
    }
  });
}

// Thông báo "Đã sao chép gợi ý" hiện ~1.5 giây rồi tự mất
function showCopiedToast() {
  if (document.getElementById("sentify-toast-wrapper")) return;

  const wrapper = document.createElement("div");
  wrapper.id = "sentify-toast-wrapper";
  // pointer-events:none để thông báo không chặn click vào Messenger phía sau
  wrapper.style.cssText =
    "position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:2147483647;pointer-events:none;visibility:hidden;";
  const root = wrapper.attachShadow({ mode: "open" });

  root.innerHTML = `
    <link rel="stylesheet" href="${chrome.runtime.getURL("overlay.css")}">
    <div class="toast-stage">
      <div class="toast">
        <div class="toast-inner">
          <svg class="toast-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <circle cx="12" cy="12" r="11" fill="#03A0B2"/>
            <path d="M7 12.6l3.6 3.6 6.6-7.6" stroke="#FFFFFF" stroke-width="2"
                  stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <div class="toast-text">Đã sao chép gợi ý</div>
        </div>
      </div>
    </div>
  `;

  const cssLink = root.querySelector('link[rel="stylesheet"]');
  const reveal = () => {
    wrapper.style.visibility = "visible";
  };
  cssLink.addEventListener("load", reveal);
  cssLink.addEventListener("error", reveal);

  document.body.appendChild(wrapper);
  setTimeout(() => wrapper.remove(), 2000); // 1.5 giây thì xóa
}
