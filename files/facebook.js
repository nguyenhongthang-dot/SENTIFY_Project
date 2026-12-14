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
  // ===== Chọn đoạn chat khi bấm logo =====
  // false = CÁCH 1: lấy đoạn chat người dùng vừa bấm vào / đang gõ (không hỏi)
  // true  = CÁCH 2: có từ 2 đoạn chat có tin thì hiện bảng hỏi "phân tích đoạn nào?"
  const MANUAL_USE_PICKER = false;
  const CLICK_VALID_MS = 2 * 60 * 1000; // cách 1: bấm vào ô quá 2 phút thì không còn tính là "ô vừa bấm"
  const GROUP_RELEASE_MS = 20000; // nhận nhầm nhóm: sau 20 giây liên tục KHÔNG thấy dấu hiệu nhóm thì tự thả ra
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
    manual: "chưa bấm logo",
    name: "-",
    group: "-",
    elems: "-",
    count: "-",
    popups: 0,
    sent: 0,
    resp: "chưa gửi lần nào",
    err: "",
  };

  // Kết quả quét của TỪNG ô chat (để bảng hiện đủ mọi ô, không chỉ ô quét sau cùng)
  let perChat = {};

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
    const chatLines = Object.values(perChat)
      .map(
        (p, i) =>
          `  #${i + 1} ${p.name} | ${p.group ? "NHÓM" : "1-1"} | ${p.elems} khối | đếm ${p.count}/${BATCH_SIZE}\n      ${p.stage}`,
      )
      .join("\n");
    const t = `SENTIFY facebook.js: ĐÃ CHẠY
  Số ô chat đang mở: ${diag.popups}
${chatLines || "  (chưa quét ô nào)"}
  Nút logo: ${diag.manual}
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
  const groupChats = new Map(); // id ô nghi là nhóm -> mốc thời gian lần cuối thấy dấu hiệu nhóm (chỉ nhớ trong phiên, KHÔNG lưu)
  let settleUntil = Date.now() + 1500; // mới tải trang: đợi Facebook render
  let lastMsgAt = 0;
  let lastTs = 0;
  let lastChatId = null; // ô vừa nhận tin gần nhất (cho nút logo thủ công)
  let lastClickedChatId = null; // ô người dùng vừa bấm vào gần nhất (ưu tiên số 1 cho nút logo)
  let lastClickedAt = 0; // thời điểm bấm đó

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

  // Đánh dấu 1 ô là NHÓM (ghi lại lần cuối thấy dấu hiệu) + xóa lọ/mốc của ô đó.
  // Không lưu vào storage, và tự thả ra nếu sau đó 20 giây không còn dấu hiệu nhóm.
  function markAsGroup(chatId) {
    groupChats.set(chatId, Date.now());
    if (chatMemory[chatId]) {
      delete chatMemory[chatId];
      saveStore();
    }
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
                manual
                  ? "Đoạn chat với " + partnerName + ": " + aiData.advice_text
                  : aiData.advice_text,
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

  // ===== Bảng chọn: "Bạn muốn phân tích đoạn chat nào?" =====
  // Tự dựng trong Shadow DOM riêng của facebook.js (không đụng overlay.js / Messenger).
  let pickerOpen = false;

  function showChatPicker(cands, onPick, onCancel) {
    if (document.getElementById("sentify-picker-wrapper")) return;
    pickerOpen = true;

    const wrapper = document.createElement("div");
    wrapper.id = "sentify-picker-wrapper";
    wrapper.style.cssText =
      "position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:2147483647;";
    const root = wrapper.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "Inter","Segoe UI",Arial,sans-serif; }
      .stage { position: fixed; inset: 0; background: rgba(0,0,0,.4); display: flex; justify-content: center; align-items: center; }
      .card { width: 420px; max-width: 94vw; max-height: 90vh; background: #fff08c; border-radius: 22px; padding: 8px; box-shadow: 0 10px 40px rgba(0,0,0,.35); }
      .inner { background: linear-gradient(180deg,#fff 0%,#fff 25%,#b6c3cd 100%); border-radius: 16px; padding: 18px 18px 16px; display: flex; flex-direction: column; gap: 10px; max-height: calc(90vh - 16px); overflow-y: auto; position: relative; }
      .title { margin: 0 34px 0 0; color: #026671; font-size: 17px; font-weight: 700; }
      .hint { margin: 0 0 4px; color: #64748b; font-size: 12.5px; }
      .close { position: absolute; top: 10px; right: 10px; width: 30px; height: 30px; border: none; border-radius: 15px; background: #fff; color: #e8553a; font-weight: 700; font-size: 15px; cursor: pointer; padding: 0; }
      .close:hover { background: #fadbd8; }
      .item { width: 100%; text-align: left; border: none; border-radius: 12px; padding: 10px 14px; background: #7fc1cc; color: #fff; cursor: pointer; display: flex; flex-direction: column; gap: 3px; transition: transform .18s ease, background .18s ease, box-shadow .18s ease; }
      .item:hover { background: #038998; transform: scale(1.02); box-shadow: 0 4px 12px rgba(3,137,152,.35); }
      .name { font-size: 14px; font-weight: 700; }
      .prev { font-size: 12px; opacity: .95; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    `;
    root.appendChild(style);

    const stage = document.createElement("div");
    stage.className = "stage";
    const card = document.createElement("div");
    card.className = "card";
    const inner = document.createElement("div");
    inner.className = "inner";

    const title = document.createElement("p");
    title.className = "title";
    title.textContent = "Bạn muốn phân tích đoạn chat nào?";
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "Đang có nhiều đoạn chat mở. Chọn một đoạn để SENTIFY gợi ý.";
    const closeBtn = document.createElement("button");
    closeBtn.className = "close";
    closeBtn.textContent = "✕";

    inner.append(title, hint, closeBtn);

    const close = () => {
      document.removeEventListener("keydown", onKey, true);
      wrapper.remove();
      pickerOpen = false;
    };
    const cancel = () => {
      close();
      onCancel();
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        cancel();
      }
    };
    document.addEventListener("keydown", onKey, true);

    cands.forEach((cand) => {
      const last = cand.mem.jar[cand.mem.jar.length - 1];
      const btn = document.createElement("button");
      btn.className = "item";
      const nm = document.createElement("span");
      nm.className = "name";
      nm.textContent = cand.c.name;
      const pv = document.createElement("span");
      pv.className = "prev";
      pv.textContent =
        (last.isSelf ? "Bạn: " : "Họ: ") + last.text.slice(0, 60);
      btn.append(nm, pv);
      btn.addEventListener("click", () => {
        close();
        onPick(cand);
      });
      inner.appendChild(btn);
    });

    closeBtn.addEventListener("click", cancel);
    stage.addEventListener("mousedown", (e) => {
      if (e.target === stage) cancel(); // bấm ra ngoài thẻ = hủy
    });

    card.appendChild(inner);
    stage.appendChild(card);
    root.appendChild(stage);
    document.body.appendChild(wrapper);
  }

  function sendManual({ c, mem }) {
    manualBusy = true;
    diag.manual =
      "🖱 Gửi " + mem.jar.length + " tin của '" + c.name + "' cho AI";
    sendJarToBackground(mem.partnerName, mem.jar, true);
    mem.count = 0;
    saveStore();
    renderDiag();
  }

  // Bấm logo extension:
  //  - lọc ra các ô có tin trong lọ và KHÔNG phải nhóm (ô nhóm bị xóa lọ)
  //  - 0 ô: báo trong bảng đen | 1 ô: gửi luôn | từ 2 ô: hiện bảng cho người dùng chọn
  async function handleManualRequest() {
    await storeReady;
    if (manualBusy || pickerOpen || isSentifyCountFrozen()) return;
    if (!MANUAL_USE_PICKER) return handleManualByClick();

    const cands = [];
    let removedGroups = 0;
    for (const c of getChatRoots()) {
      const mem = chatMemory[c.id];
      if (!mem || !Array.isArray(mem.jar) || mem.jar.length === 0) continue;

      if (!FORCE_ALLOW_GROUP) {
        const nowGroup = isGroupChat(c.root, c.name);
        const suspected =
          groupChats.has(c.id) &&
          Date.now() - groupChats.get(c.id) < GROUP_RELEASE_MS;
        if (nowGroup || suspected) {
          if (nowGroup) {
            markAsGroup(c.id); // ghi nhận nhóm + xóa lọ/mốc
          } else {
            delete chatMemory[c.id]; // chỉ nghi ngờ: vẫn xóa lọ cho chắc
            saveStore();
          }
          removedGroups++;
          continue;
        }
      }
      cands.push({ c, mem });
    }

    if (cands.length === 0) {
      diag.manual = removedGroups
        ? "✗ Bấm logo: ô có tin là CHAT NHÓM -> đã xóa lọ, không gửi AI"
        : "⚠ Bấm logo nhưng không có lọ nào có tin -> không gửi AI";
      renderDiag();
      return;
    }

    // Ô bạn vừa bấm vào xếp đầu, sau đó ô có tin mới nhất
    const lastJarTs = (x) => x.mem.jar[x.mem.jar.length - 1].ts || 0;
    cands.sort(
      (a, b) =>
        (b.c.id === lastClickedChatId) - (a.c.id === lastClickedChatId) ||
        lastJarTs(b) - lastJarTs(a),
    );

    if (cands.length === 1) {
      sendManual(cands[0]);
      return;
    }

    manualBusy = true; // khóa lúc bảng chọn đang mở
    diag.manual = "❓ Có " + cands.length + " đoạn chat -> đang chờ người dùng chọn";
    renderDiag();
    showChatPicker(
      cands,
      (picked) => sendManual(picked),
      () => {
        manualBusy = false;
        diag.manual = "↩ Người dùng đóng bảng chọn, không gửi AI";
        renderDiag();
      },
    );
  }

  // CÁCH 1: chọn đúng 1 ô theo thứ tự ưu tiên, không hỏi người dùng
  //   ô vừa bấm vào (trong CLICK_VALID_MS) > ô đang gõ > ô vừa có tin mới > ô đầu tiên
  // rồi: lọ có tin? -> có phải nhóm? (nhóm: xóa lọ, không gửi) -> gửi AI
  function handleManualByClick() {
    const roots = getChatRoots();
    let reason = "";
    let target = null;
    const pick = (why, fn) => {
      if (target) return;
      const t = roots.find(fn);
      if (t) {
        target = t;
        reason = why;
      }
    };
    pick(
      "ô bạn vừa bấm vào",
      (c) => c.id === lastClickedChatId && Date.now() - lastClickedAt < CLICK_VALID_MS,
    );
    pick("ô đang gõ", (c) => c.root.parentElement.contains(document.activeElement));
    pick("ô vừa có tin mới", (c) => c.id === lastChatId);
    pick("ô đầu tiên", () => true);

    if (!target) {
      diag.manual = "⚠ Bấm logo nhưng không có ô chat nào đang mở";
      renderDiag();
      return;
    }

    const mem = chatMemory[target.id];

    // Bước 1: lọ có tin không?
    if (!mem || !Array.isArray(mem.jar) || mem.jar.length === 0) {
      diag.manual =
        "⚠ Bấm logo -> chọn '" + target.name + "' (" + reason + ") nhưng lọ rỗng -> không gửi AI";
      renderDiag();
      return;
    }

    // Bước 2: lọ có tin -> có phải nhóm không? Là nhóm thì xóa lọ, không gửi
    if (!FORCE_ALLOW_GROUP) {
      const nowGroup = isGroupChat(target.root, target.name);
      const suspected =
        groupChats.has(target.id) &&
        Date.now() - groupChats.get(target.id) < GROUP_RELEASE_MS;
      if (nowGroup || suspected) {
        if (nowGroup) {
          markAsGroup(target.id);
        } else {
          delete chatMemory[target.id];
          saveStore();
        }
        diag.manual =
          "✗ Bấm logo -> '" + target.name + "' là CHAT NHÓM -> đã xóa lọ, không gửi AI";
        renderDiag();
        return;
      }
    }

    // Bước 3: gửi AI
    sendManual({ c: target, mem });
    diag.manual += " (chọn vì: " + reason + ")";
    renderDiag();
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

    if (isSentifyCountFrozen() || pickerOpen) {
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
    perChat = {};
    for (const c of chats) {
      scanChat(c);
      perChat[c.id] = {
        name: c.name,
        group: diag.group,
        elems: diag.elems,
        count: diag.count,
        stage: diag.stage,
      };
    }
  }

  function scanChat({ root, id: chatId, name }) {
    diag.name = name;
    diag.count = chatMemory[chatId] ? chatMemory[chatId].count : "chưa có mốc";

    // Luôn kiểm tra lại mỗi lần quét. Thấy dấu hiệu nhóm -> chặn + xóa lọ.
    // Đang bị nghi là nhóm mà tạm không thấy dấu hiệu (màn hình chỉ có tin 1 người):
    // vẫn chặn, nhưng sau GROUP_RELEASE_MS không thấy lại thì tự thả (phòng nhận nhầm 1-1).
    const _g = isGroupChat(root, name);
    diag.group = _g;
    if (!FORCE_ALLOW_GROUP) {
      if (_g) {
        markAsGroup(chatId);
        diag.stage = "✗ Bị nhận là CHAT NHÓM nên bỏ qua";
        return;
      }
      if (groupChats.has(chatId)) {
        const quiet = Date.now() - groupChats.get(chatId);
        if (quiet < GROUP_RELEASE_MS) {
          diag.group = true;
          diag.reason +=
            " | từng bị nghi là nhóm, đang xác nhận lại (" +
            Math.ceil((GROUP_RELEASE_MS - quiet) / 1000) +
            "s)";
          diag.stage = "✗ Nghi là CHAT NHÓM, tạm bỏ qua";
          return;
        }
        groupChats.delete(chatId); // 20s không thấy dấu hiệu nhóm -> coi là 1-1
      }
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

  // Ghi nhớ ô chat mà người dùng vừa bấm vào (để nút logo biết đang nói về ô nào)
  document.addEventListener(
    "mousedown",
    (e) => {
      for (const c of getChatRoots()) {
        if (c.root.parentElement.contains(e.target)) {
          lastClickedChatId = c.id;
          lastClickedAt = Date.now();
          return;
        }
      }
    },
    true,
  );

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
