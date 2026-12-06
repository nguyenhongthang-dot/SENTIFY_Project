// masker.js (LITE) — chỉ che 4 loại hay gặp nhất: SĐT, CCCD/CMND, STK, MẬT KHẨU.
// Dùng: maskSensitive("sdt 0912345678, mk là abc") -> "sdt [SỐ_ĐIỆN_THOẠI], mk là [MẬT_KHẨU]"
// Nạp trong background.js bằng: importScripts("config.js", "masker.js");

// ════════════════════════════════════════════════════════════
// PHẦN 1: DÃY SỐ — nhãn do SỐ CHỮ SỐ quyết định, không cần từ khóa
// ════════════════════════════════════════════════════════════
//   12 số, bắt đầu 0                 -> [MÃ_ĐỊNH_DANH]   (CCCD)
//   10 số, bắt đầu 03/05/07/08/09    -> [SỐ_ĐIỆN_THOẠI]
//   11 số, bắt đầu 84 (+84)          -> [SỐ_ĐIỆN_THOẠI]
//    9 số                            -> [MÃ_ĐỊNH_DANH]   (CMND)
//   8 số trở lên còn lại             -> [SỐ_TÀI_KHOẢN]   (STK, thẻ)
//   dưới 8 số                        -> không che
// Số có thể viết liền hoặc tách bằng 1 dấu cách / chấm / gạch: 0912 345 678, 079.203.012.345

const DIGIT_RUN = /(?<![\p{L}\p{N}_])\+?\d+(?:[ .-]\d+)*/gu; // không bắt đầu ngay sau chữ (tránh mã đơn DH123456789)

function labelOfNumber(raw, textAfter) {
  const d = raw.replace(/\D/g, ""); // chỉ giữ chữ số
  const n = d.length;

  if (n === 12 && d[0] === "0") return "MÃ_ĐỊNH_DANH"; // CCCD

  // Các dạng KHÔNG phải thông tin nhạy cảm -> bỏ qua
  if (/^\d{1,2}[ .-]\d{1,2}[ .-]\d{2,4}$/.test(raw)) return null; // ngày: 12.05.2024
  if (/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(raw)) return null; // tiền: 100.000.000
  if (/^\s*(?:đ|đồng|vnd|vnđ|k|tr|triệu|nghìn|ngàn|tỷ|usd|\$)(?!\p{L})/iu.test(textAfter)) return null; // 500k, 2 triệu

  if (n === 10 && /^0[35789]/.test(d)) return "SỐ_ĐIỆN_THOẠI";
  if (n === 11 && /^84[35789]/.test(d)) return "SỐ_ĐIỆN_THOẠI";
  if (n === 9) return "MÃ_ĐỊNH_DANH"; // CMND
  if (n >= 8) return "SỐ_TÀI_KHOẢN";
  return null;
}

function maskNumbers(text) {
  return text.replace(DIGIT_RUN, (raw, offset) => {
    const tag = labelOfNumber(raw, text.slice(offset + raw.length));
    return tag ? `[${tag}]` : raw;
  });
}

// ════════════════════════════════════════════════════════════
// PHẦN 2: MẬT KHẨU — nhận biết bằng TỪ KHÓA (mk, pass, password, mật khẩu)
// ════════════════════════════════════════════════════════════
const PW_WORD = "(?<![\\p{L}\\p{N}_])(?:mật khẩu|password|passwd|pass|mk)(?![\\p{L}\\p{N}_])";

// (a) Có "là" / ":" / "=" -> che mọi giá trị phía sau.   "mk là abc"  "pass wifi: abc"
const PW_WITH_SEP = new RegExp(`(${PW_WORD}[^\\n:=]{0,15}?(?:\\s+là\\s+|\\s*[:=]\\s*))\\S+`, "giu");

// (b) Không có "là": bỏ qua tối đa 3 từ đệm (wifi, fb...), che từ kế tiếp NẾU nó có chữ số.
//     "pass 123456"  "mk fb abc123"   (còn "pass môn này khó" thì không che)
const PW_NO_SEP = new RegExp(`(${PW_WORD}(?:[\\s,]+[^\\s\\d:=,]{1,12}){0,3}[\\s,]+)(?=\\S*\\d)\\S{4,32}`, "giu");

function maskPasswords(text) {
  return text.replace(PW_WITH_SEP, "$1[MẬT_KHẨU]").replace(PW_NO_SEP, "$1[MẬT_KHẨU]");
}

// ════════════════════════════════════════════════════════════
// HÀM CHÍNH
// ════════════════════════════════════════════════════════════
function maskSensitive(text) {
  if (!text) return "";
  let out = String(text);
  out = maskPasswords(out); // mật khẩu trước, để "pass 123456789" không bị coi là số tài khoản
  out = maskNumbers(out); // rồi mới tới các dãy số
  return out;
}
