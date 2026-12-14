// ===== SENTIFY facebook.js — CHỈ dành cho ô chat nhỏ (bong bóng) trên facebook.com =====
// Chạy độc lập với content.js (content.js chỉ chạy trên messenger.com, không bị đụng tới).
// Dùng chung overlay.js để hiện popup / snooze / khóa logo.
// Bọc trong (() => { ... })() để tên biến không đụng với biến của overlay.js.
(() => {
  "use strict";

  // ===== Cấu hình =====
  const FORCE_ALLOW_GROUP = false; // true = KHÔNG chặn nhóm (chỉ để test)
  const BATCH_SIZE = 5; // đủ 5 tin mới thì gửi
  const JAR_MAX = 15; // lọ tối đa 15 tin
  const JAR_REMOVE = 2; // đủ 15 thì xóa 2 tin cũ nhất
  const TAIL_LEN = 3; // số tin cuối dùng làm "mốc"
  const MAX_AGE_MS = 3 * 60 * 60 * 1000; // count hết hạn sau 3 tiếng

  // Khóa lưu RIÊNG cho Facebook để không ghi đè dữ liệu của Messenger
  const STORE_KEY = "sentify_fb_tails_v1";
  const LAST_MSG_KEY = "sentify_fb_last_msg_at";
  const DIAG_KEY = "sentify_show_diag"; // dùng chung công tắc bảng chẩn đoán

  // Selector vùng tin nhắn của ô chat nhỏ (nếu Facebook đổi thì chỉ cần sửa dòng này)
  const POPUP_SELECTOR = '[data-mw-file-dropzone="true"]';

  // ===== Bảng chẩn đoán (Alt + Shift + D) =====
  let showDiag = false;
  const diag = {
    jarText: "-",
    advice: "-",
    reason: "-",
    stage: "đang khởi động...",
    name: "-",
    group: "-",
    elems: "-",
    count: "-",
    popups: 0,
    sent: 0,
    resp: "chưa gửi lần nào",
    err: "",
  };

  function renderDiag() {
    if (!document.body) return;
    let b = document.getElementById("sentify-diag");
    if (!showDiag) {
      if (b) b.remove();
      return;
    }
    if (!b) {
      b = document.createElement("div");
      b.id = "sentify-diag";
      b.style.cssText =
        "position:fixed;left:8px;bottom:8px;z-index:2147483647;background:rgba(0,0,0,1);color:#0f0;text-shadow:0 0 3px #000;font:12px/1.5 monospace;padding:8px 12px;border-radius:8px;pointer-events:none;max-width:520px;white-space:pre-wrap";
      document.body.appendChild(b);
    }
    const t = `SENTIFY facebook.js: ĐÃ CHẠY
  Bước: ${diag.stage}
  Số ô chat đang mở: ${diag.popups}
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

  try {
    chrome.storage.local.get(DIAG_KEY, (r) => {
      if (chrome.runtime.lastError) return;
      showDiag = !!(r && r[DIAG_KEY]);
      renderDiag();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[DIAG_KEY]) {
        showDiag = !!changes[DIAG_KEY].newValue;
        renderDiag();
      }
    });
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.altKey && e.shiftKey && e.code === "KeyD") {
          e.preventDefault();
          chrome.storage.local.set({ [DIAG_KEY]: !showDiag });
        }
      },
      true,
    );
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === "SENTIFY_MANUAL_REQUEST") handleManualRequest();
    });
  } catch (e) {}

  // ===== Bộ nhớ: mỗi ô chat một lọ riêng =====
  // chatMemory[id] = { partnerName, tail: [sig...], jar: [...], count }
  const chatMemory = {};
  let settleUntil = Date.now() + 1500; // mới tải trang: đợi Facebook render
  let lastMsgAt = 0;
  let lastTs = 0;
  let lastChatId = null; // ô vừa nhận tin gần nhất (cho nút logo thủ công)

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
                jar: Array.isArray(s.jar) ? s.jar.slice(-JAR_MAX) : [],
                count: expired ? 0 : Number(s.count) || 0,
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
  const storeReady = loadStore();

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
      const json = JSON.stringify(out);
      if (json === lastSaved) return;
      lastSaved = json;
      const stamp = Date.now();
      for (const id in out) out[id].savedAt = stamp;
      chrome.storage.local.set({ [STORE_KEY]: out });
    } catch (e) {}
  }
  window.addEventListener("pagehide", flushStore);

  // ===== Tìm các ô chat nhỏ đang mở =====
  function normName(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }
  function sameName(a, b) {
    if (!a || !b) return false;
    return a === b || a.includes(b) || b.includes(a);
  }
  function countNameClusters(names) {
    const reps = [];
    for (const n of names) if (!reps.some((r) => sameName(r, n))) reps.push(n);
    return reps.length;
  }

  // Tên người nằm ở thanh tiêu đề, tức thẻ cha của vùng tin nhắn
  function getPopupName(dz) {
    const box = dz.parentElement;
    if (!box) return null;
    for (const el of box.querySelectorAll("[dir='auto']")) {
      if (dz.contains(el)) continue; // bỏ chữ nằm trong vùng tin nhắn
      const t = el.innerText.trim();
      if (t && normName(t) !== "tin nhắn") return t;
    }
    return null;
  }

  // Trả về [{ root, id, name }] cho mỗi ô chat nhỏ
  function getChatRoots() {
    const res = [];
    document.querySelectorAll(POPUP_SELECTOR).forEach((dz) => {
      if (dz.closest('div[role="main"]')) return; // bỏ khung chat toàn trang
      const name = getPopupName(dz);
      if (name) res.push({ root: dz, id: "fb:" + normName(name), name });
    });
    return res;
  }

  // ===== Chặn chat nhóm (logic y như content.js, nhận root + tên) =====
  function isGroupChat(root, name) {
    const headerName = normName(name);
    const senders = [];

    for (const h of root.querySelectorAll("h4")) {
      const t = normName(h.innerText);
      if (!t) continue;
      if (t === "bạn đã gửi" || t === "you sent" || t === "bạn" || t === "you")
        continue;
      if (/\sđã\s/.test(t)) continue;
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
    if (new Set(senders).size > 1) {
      diag.reason =
        "nhiều người gửi (h4): " +
        Array.from(new Set(senders)).slice(0, 4).join(" | ");
      return true;
    }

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
    for (const img of root.querySelectorAll("img[alt]")) {
      if (img.width > 45 || img.height > 45) continue;
      const altText = img.getAttribute("alt").trim();
      if (altText.length < 2) continue;
      if (!/\p{L}/u.test(altText)) continue;
      const lowerAlt = normName(altText);
      if (ignoreAlts.some((w) => lowerAlt.includes(w))) continue;
      avatarNames.push(lowerAlt);
    }
    if (countNameClusters(avatarNames) > 1) {
      diag.reason =
        "avatar alt: " +
        Array.from(new Set(avatarNames)).slice(0, 4).join(" | ");
      return true;
    }

    diag.reason =
      "chat 1-1 (h4: " +
      (Array.from(new Set(senders)).join(", ") || "không có") +
      ")";
    return false;
  }

  // ===== Đọc tin trong 1 ô chat =====
  // y như content.js bản mới: so khoảng cách bong bóng tới mép trái/phải của khung tin nhắn
  function detectIsSelf(element, refRect) {
    const e = element.getBoundingClientRect();
    const gapRight = refRect.right - e.right; // tới mép phải
    const gapLeft = e.left - refRect.left; // tới mép trái
    return gapRight < gapLeft; // dính phải hơn => tin của mình (A)
  }

  function getScroller(root) {
    let best = null;
    for (const el of root.querySelectorAll("div")) {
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

  function isAtBottom(root) {
    const s = getScroller(root);
    if (!s) return true;
    return s.scrollHeight - s.scrollTop - s.clientHeight < 150;
  }

  function readVisible(root) {
    const elements = Array.from(root.querySelectorAll('div[dir="auto"]'));
    const validElements = [];

    // lấy khung chứa tin nhắn THẬT (vùng cuộn), không phải cả ô chat
    const ref = getScroller(root) || root;
    const refRect = ref.getBoundingClientRect();

    elements.forEach((el) => {
      if (el.querySelector('div[dir="auto"]')) return;
      if (el.closest('[contenteditable="true"], [role="textbox"]')) return;

      const text = el.innerText.trim();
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
        const isSelf = detectIsSelf(el, refRect);
        validElements.push({
          text: text,
          isSelf: isSelf,
          sig: `${isSelf ? "Self" : "Partner"}::${text}`,
        });
      }
    });
    return validElements;
  }

  // ===== Tìm vị trí tin MỚI dựa vào "mốc đuôi" (y như content.js) =====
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
    for (let e = tail.length; e >= 1; e--) {
      const block = tail.slice(
        Math.max(0, e - 3 > 0 && e !== tail.length ? e - 3 : 0),
        e,
      );
      if (tail.length > 1 && block.length < 2) continue;
      const starts = findBlockStarts(block, cur);
      if (starts.length === 0) continue;
      return starts[starts.length - 1] + block.length;
    }
    return -1;
  }

  // ===== Gửi lọ lên background =====
  let manualBusy = false;

  function sendJarToBackground(partnerName, jar, manual = false) {
    const payload = {
      mode: manual ? "manual" : "auto",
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
    setSentifyAiPending(true);
    try {
      chrome.runtime.sendMessage(
        { type: "SENTIFY_MESSAGE", payload },
        (response) => {
          if (manual) manualBusy = false;
          if (chrome.runtime.lastError) {
            diag.err = "sendMessage: " + chrome.runtime.lastError.message;
            diag.resp = "KHÔNG nhận được phản hồi";
            setSentifyAiPending(false);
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
              "Gemini OK" +
              (manual ? " (THỦ CÔNG)" : "") +
              ", alert_type = " +
              aiData.alert_type +
              (aiData.alert_type > 0
                ? " -> hiện popup"
                : " -> bình thường, KHÔNG hiện popup");
            if (aiData.alert_type > 0) {
              showSentifyOverlay(
                aiData.alert_type,
                aiData.advice_text,
                aiData.suggestions,
                manual,
              );
            }
          }
          setSentifyAiPending(false);
          renderDiag();
        },
      );
    } catch (e) {
      if (manual) manualBusy = false;
      setSentifyAiPending(false);
      diag.err =
        "sendMessage ném lỗi: " +
        e.message +
        " (thường do reload extension mà chưa F5 trang)";
      renderDiag();
    }
  }

  // Bấm logo extension: chọn ô chat đang gõ, hoặc ô vừa có tin mới nhất
  async function handleManualRequest() {
    await storeReady;
    if (manualBusy || isSentifyCountFrozen()) return;

    const roots = getChatRoots();
    const target =
      roots.find((c) =>
        c.root.parentElement.contains(document.activeElement),
      ) ||
      roots.find((c) => c.id === lastChatId) ||
      roots[0];
    const mem = target && chatMemory[target.id];

    if (!mem || !Array.isArray(mem.jar) || mem.jar.length === 0) {
      diag.stage =
        "⚠ Bấm logo nhưng lọ đang rỗng (chưa có tin) -> không gửi AI";
      renderDiag();
      return;
    }

    manualBusy = true;
    diag.stage =
      "🖱 Người dùng bấm logo -> gửi " + mem.jar.length + " tin cho AI";
    sendJarToBackground(mem.partnerName, mem.jar, true);
    mem.count = 0;
    diag.count = 0;
    saveStore();
  }

  // ===== Xử lý một tin mới =====
  function pushToJar(mem, msg) {
    const ts = Math.max(Date.now(), lastTs + 1);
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

    lastMsgAt = ts;
    try {
      chrome.storage.local.set({ [LAST_MSG_KEY]: ts });
    } catch (e) {}

    if (isSentifyCountFrozen()) {
      diag.count = mem.count;
      diag.stage =
        "🔒 Đang chờ AI / popup đang hiện (tin vẫn vào lọ, count đứng yên)";
    } else if (isSentifySnoozed()) {
      diag.count = mem.count;
      diag.stage = "⏸ Đang tạm dừng gửi AI (vẫn lưu tin, count giữ nguyên)";
    } else {
      mem.count++;
      diag.count = mem.count;
      diag.stage = "✓ Phát hiện tin mới: " + msg.text.slice(0, 25);

      if (mem.count >= BATCH_SIZE) {
        sendJarToBackground(mem.partnerName, mem.jar);
        mem.count = 0;
        diag.count = 0;
      }
    }

    if (mem.jar.length >= JAR_MAX) {
      mem.jar.splice(0, JAR_REMOVE);
    }
  }

  // ===== Quét chính =====
  let scanning = false;
  let rescan = false;
  let scanTimer = null;

  function scheduleScan(delay = 250) {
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
    await storeReady;
    expireCountsIfIdle();

    const wait = settleUntil - Date.now();
    if (wait > 0) {
      diag.stage = "⏳ Đang đợi trang tải xong";
      scheduleScan(wait + 50);
      return;
    }

    const chats = getChatRoots();
    diag.popups = chats.length;
    if (chats.length === 0) {
      diag.stage = "✗ Không có ô chat nào đang mở";
      return;
    }
    for (const c of chats) scanChat(c);
  }

  function scanChat({ root, id: chatId, name }) {
    diag.name = name;
    diag.count = chatMemory[chatId] ? chatMemory[chatId].count : "chưa có mốc";

    const _g = isGroupChat(root, name);
    diag.group = _g;
    if (_g && !FORCE_ALLOW_GROUP) {
      diag.stage = "✗ Bị nhận là CHAT NHÓM nên bỏ qua";
      return;
    }

    const visible = readVisible(root);
    diag.elems = visible.length;
    if (visible.length === 0) {
      diag.stage =
        "✗ Không thấy tin nhắn nào (selector div[dir=auto] không khớp)";
      return;
    }

    // Cuộn lên xem lịch sử: KHÔNG đếm, KHÔNG đổi mốc
    if (!isAtBottom(root)) {
      diag.stage = "⏸ Đang xem tin cũ (không ở đáy), không đếm";
      return;
    }

    const tailOf = (list) => list.slice(-TAIL_LEN).map((m) => m.sig);
    const mem = chatMemory[chatId];

    // Lần đầu thấy ô chat này: ghi mốc
    if (!mem) {
      chatMemory[chatId] = {
        partnerName: name,
        tail: tailOf(visible),
        jar: [],
        count: 0,
      };
      diag.count = 0;
      diag.stage =
        "✓ Đã ghi mốc " +
        visible.length +
        " tin. Hãy nhắn thêm tin MỚI để test";
      return;
    }

    mem.partnerName = name;

    const idx = locateNew(
      mem.tail,
      visible.map((m) => m.sig),
    );

    // Mất mốc (hiếm): tạo mốc mới từ đáy + lấy các tin cuối
    if (idx === -1) {
      mem.tail = tailOf(visible);
      const recent = visible.slice(-BATCH_SIZE);
      lastChatId = chatId;
      recent.forEach((msg) => pushToJar(mem, msg));
      diag.stage =
        "⚠ Mất mốc, tạo mốc mới + lấy " + recent.length + " tin cuối";
      return;
    }

    const newMessages = visible.slice(idx);
    mem.tail = tailOf(visible);

    if (newMessages.length === 0) {
      diag.stage = "✓ Đang theo dõi, chưa có tin mới";
      return;
    }

    lastChatId = chatId;
    newMessages.forEach((msg) => pushToJar(mem, msg));
  }

  // ===== Kích hoạt quét =====
  const observer = new MutationObserver((muts) => {
    const d = document.getElementById("sentify-diag");
    if (d && muts.every((m) => d.contains(m.target))) return;
    scheduleScan(250);
  });

  renderDiag();
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  document.addEventListener("visibilitychange", () => scheduleScan(300));
  window.addEventListener("focus", () => scheduleScan(300));
  setInterval(() => scheduleScan(0), 2000);
})();
