// masker.js — Che thông tin nhạy cảm trước khi gửi tin nhắn cho AI.
// Dùng: maskSensitive("mk wifi là abc123") -> "mk wifi là [MẬT_KHẨU]"
// Nạp trong background.js bằng: importScripts("config.js", "masker.js");

// ── Ký tự "chữ" hỗ trợ tiếng Việt (thay cho \w vốn chỉ hiểu ASCII) ──
const _L = String.raw`[\p{L}\p{N}_]`;
// Khớp nguyên từ khóa: không dính chữ/số ở hai bên
const _kw = (words) => String.raw`(?<!${_L})(?:${words})(?!${_L})`;
// Phần phân cách giữa từ khóa và giá trị: "là", ":" hoặc "="
const _SEP = String.raw`(?:\s+là\s+|\s*[:=]\s*)`;

// Tạo rule. withPrefix = true: giữ lại từ khóa (nhóm 1), chỉ che phần giá trị.
const _rule = (tag, pattern, withPrefix = false) => ({
  re: new RegExp(pattern, "giu"),
  out: withPrefix ? `$1[${tag}]` : `[${tag}]`,
});

// ⚠️ THỨ TỰ QUAN TRỌNG: rule cụ thể đặt trước, rule chung đặt sau.
const MASK_RULES = [
  // ───────── [KHÓA_BẢO_MẬT] ─────────
  _rule(
    "KHÓA_BẢO_MẬT",
    String.raw`-----BEGIN[^-]*PRIVATE KEY-----[\s\S]*?-----END[^-]*PRIVATE KEY-----`,
  ),
  _rule(
    "KHÓA_BẢO_MẬT",
    String.raw`(${_kw("seed phrase|recovery phrase|cụm từ khôi phục")}[^\n:=]{0,15}?${_SEP})[^\n]+`,
    true,
  ),
  _rule(
    "KHÓA_BẢO_MẬT",
    String.raw`(${_kw("api[ _-]?key|secret[ _-]?key|private[ _-]?key|ssh[ _-]?key|access[ _-]?token|token")}[^\n:=]{0,15}?${_SEP})\S+`,
    true,
  ),
  // Token/key có dạng đặc trưng (OpenAI, Google, GitHub, AWS, JWT, ví crypto private key)
  _rule(
    "KHÓA_BẢO_MẬT",
    String.raw`(?<![A-Za-z0-9_-])(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{30,}|gh[pousr]_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|0x[a-f0-9]{64})(?![A-Za-z0-9_-])`,
  ),

  // ───────── [MẬT_KHẨU] ─────────
  _rule(
    "MẬT_KHẨU",
    String.raw`(${_kw("mật khẩu|password|passwd|pass|mk|mã pin|pin|câu hỏi bảo mật")}[^\n:=]{0,15}?${_SEP})\S+`,
    true,
  ),

  // ───────── [MÃ_XÁC_THỰC] ─────────
  _rule(
    "MÃ_XÁC_THỰC",
    String.raw`(${_kw("otp|2fa|cvv|cvc|mã xác nhận|mã xác thực|mã khôi phục|recovery code|backup code")}[^\n\d]{0,15})\d{3,8}(?!\d)`,
    true,
  ),

  // ───────── [EMAIL] ─────────
  _rule("EMAIL", String.raw`[a-z0-9_.+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+`),

  // ───────── [THÔNG_TIN_MẠNG] ─────────
  _rule("THÔNG_TIN_MẠNG", String.raw`\b[a-z][a-z0-9+.-]*:\/\/\S+`), // http://, mongodb://, postgres://...
  _rule("THÔNG_TIN_MẠNG", String.raw`\bwww\.\S+`),
  _rule("THÔNG_TIN_MẠNG", String.raw`(?<!\d)(?:\d{1,3}\.){3}\d{1,3}(?!\d)`), // IPv4
  _rule("THÔNG_TIN_MẠNG", String.raw`(?<![0-9a-f:])(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![0-9a-f:])`), // IPv6 đầy đủ
  _rule("THÔNG_TIN_MẠNG", String.raw`\b[\w-]+(?:\.[\w-]+)*\.(?:local|internal|lan|corp|intranet)\b`), // tên miền nội bộ

  // ───────── [SỐ_TÀI_KHOẢN] ─────────
  _rule(
    "SỐ_TÀI_KHOẢN",
    String.raw`(${_kw("stk|số tài khoản|số tk|tk|số thẻ|thẻ|atm|ví")}[^\n\d]{0,20})\d[\d .-]{5,22}\d`,
    true,
  ),
  _rule("SỐ_TÀI_KHOẢN", String.raw`(?<!\d)(?:\d[ -]?){15}\d(?!\d)`), // số thẻ 16 số
  _rule("SỐ_TÀI_KHOẢN", String.raw`(?<![A-Za-z0-9])(?:0x[a-f0-9]{40}|bc1[a-z0-9]{25,60})(?![A-Za-z0-9])`), // ví crypto

  // ───────── [MÃ_ĐỊNH_DANH] ─────────
  _rule(
    "MÃ_ĐỊNH_DANH",
    String.raw`(${_kw("cccd|cmnd|cmt|căn cước(?: công dân)?|chứng minh(?: nhân dân| thư)?|hộ chiếu|passport|gplx|bằng lái|mst|mã số thuế|bhxh|bhyt|mssv|msnv|mã số sinh viên|mã sinh viên|mã nhân viên|mã số nhân viên")}[^\n\d]{0,20})[a-z]{0,2}\d{5,14}`,
    true,
  ),
  // CCCD 12 số / CMND 9 số đứng một mình (có thể nhầm mã đơn hàng -> xóa dòng này nếu thấy che thừa)
  _rule("MÃ_ĐỊNH_DANH", String.raw`(?<!\d)(?:\d{12}|\d{9})(?!\d)`),

  // ───────── [NGÀY_THÁNG] ─────────
  _rule(
    "NGÀY_THÁNG",
    String.raw`(${_kw("ngày sinh|sinh ngày|sinh nhật|ns|hết hạn|ngày hết hạn|hsd|exp|expiry|ngày cấp")}[^\n\d]{0,15})\d{1,2}\s*(?:[/.-]|tháng)\s*\d{1,2}(?:\s*(?:[/.-]|năm)\s*\d{2,4})?`,
    true,
  ),

  // ───────── [SỐ_TIỀN] (chỉ số dư / lương / thu nhập, KHÔNG che số tiền vay mượn để AI còn phát hiện lừa đảo) ─────────
  _rule(
    "SỐ_TIỀN",
    String.raw`(${_kw("số dư|mức lương|lương|thu nhập")}[^\n\d]{0,20})\d[\d.,]*\s*(?:triệu|tr|nghìn|ngàn|tỷ|vnđ|vnd|usd|đồng|k|đ|\$)?(?!\p{L})`,
    true,
  ),

  // ───────── [ĐỊA_CHỈ] ─────────
  _rule(
    "ĐỊA_CHỈ",
    String.raw`(${_kw("địa chỉ(?: nhà| thường trú| tạm trú)?|đ\/c|thường trú|tạm trú|nhà mình ở|nhà ở")}[^\n:=]{0,10}?(?:\s+là\s+|\s*[:=]\s*|\s+))[^\n.;!?]{4,80}`,
    true,
  ),
  _rule(
    "ĐỊA_CHỈ",
    String.raw`(?<!${_L})(?:số\s+)?\d+[a-z]?(?:\/\d+)*\s+(?:đường|phố|ngõ|hẻm|ngách|kiệt)\s+[\p{L}\p{N} ]{2,30}`,
  ),
];

/**
 * Che thông tin nhạy cảm trong một đoạn văn bản.
 * @param {string} text  tin nhắn gốc
 * @returns {string}     tin nhắn đã thay bằng các tag [MẬT_KHẨU], [EMAIL]...
 */
function maskSensitive(text) {
  if (!text) return "";
  let out = String(text);
  for (const { re, out: replacement } of MASK_RULES) {
    re.lastIndex = 0;
    out = out.replace(re, replacement);
  }
  return out;
}
