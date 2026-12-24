// محلل ردود OBD2 / ELM327 — دوال نقية (pure) قابلة للاختبار بالكامل.
// لا يلمس هذا الملف أي واجهة أو شبكة؛ مدخلاته نصوص خام ومخرجاته قيم.

/** أكواد الأخطاء القاتلة التي قد يرجعها ELM327. */
export type FatalErrorCode =
  | 'NO_DATA'
  | 'UNABLE_TO_CONNECT'
  | 'STOPPED'
  | 'BUS_ERROR'
  | 'CAN_ERROR'
  | 'BUS_INIT_ERROR'
  | 'BUFFER_FULL'
  | 'ERROR'
  | 'QUESTION' // "?" أي أمر غير مفهوم
  | 'EMPTY';

/** شرح عربي مختصر لكل خطأ قاتل، لعرضه في الواجهة. */
export const FATAL_ERROR_AR: Record<FatalErrorCode, string> = {
  NO_DATA: 'لا توجد بيانات (قد تكون الوحدة لا تدعم هذا الطلب أو المحرك متوقف)',
  UNABLE_TO_CONNECT: 'تعذّر الاتصال بناقل السيارة',
  STOPPED: 'أُوقفت العملية',
  BUS_ERROR: 'خطأ في الناقل (BUS ERROR)',
  CAN_ERROR: 'خطأ في ناقل CAN',
  BUS_INIT_ERROR: 'فشل تهيئة الناقل (BUS INIT)',
  BUFFER_FULL: 'امتلأ المخزن المؤقت (BUFFER FULL)',
  ERROR: 'خطأ عام من القطعة',
  QUESTION: 'أمر غير مفهوم من القطعة (?)',
  EMPTY: 'رد فارغ',
};

/** إطار (PDU) واحد: المصفوفة تبدأ ببايت الوضع في الرد (مثل 0x41). */
export interface ObdFrame {
  ecu?: string; // عنوان الوحدة إن كانت الترويسات مفعّلة
  bytes: number[];
}

export interface ParseResult {
  error?: FatalErrorCode;
  frames: ObdFrame[];
  raw: string;
}

const FATAL_PATTERNS: Array<[RegExp, FatalErrorCode]> = [
  [/NO\s*DATA/i, 'NO_DATA'],
  [/UNABLE\s*TO\s*CONNECT/i, 'UNABLE_TO_CONNECT'],
  [/STOPPED/i, 'STOPPED'],
  [/BUS\s*INIT.*ERROR|BUS\s*INIT\s*:?\s*ERROR|BUSINIT.*ERROR/i, 'BUS_INIT_ERROR'],
  [/CAN\s*ERROR/i, 'CAN_ERROR'],
  [/BUS\s*ERROR/i, 'BUS_ERROR'],
  [/BUFFER\s*FULL/i, 'BUFFER_FULL'],
  [/\bERROR\b/i, 'ERROR'],
];

/**
 * تنظيف الرد الخام إلى أسطر: إزالة الصدى، والمحث ">"، و"SEARCHING..."،
 * والفراغات والأسطر الفارغة.
 */
export function cleanResponseLines(raw: string): string[] {
  return raw
    .replace(/>/g, '\n')
    .replace(/SEARCHING\.*/gi, '\n') // SEARCHING ليست خطأ: نتجاهلها ونكمل
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

/** يفحص الرد بحثًا عن خطأ قاتل. يرجع الكود أو null. */
export function detectFatalError(lines: string[]): FatalErrorCode | null {
  const joined = lines.join(' ');
  for (const [re, code] of FATAL_PATTERNS) {
    if (re.test(joined)) return code;
  }
  // "?" وحده يعني أمر غير مفهوم
  if (lines.some((l) => l === '?')) return 'QUESTION';
  return null;
}

const HEX_BYTE = /^[0-9A-Fa-f]{2}$/;
const FRAME_INDEX = /^([0-9A-Fa-f]):\s*(.*)$/; // "0: 49 02 ..."
const LENGTH_HEADER = /^[0-9A-Fa-f]{1,3}$/; // "014" سطر طول الحمولة في الإطارات المتعددة

/** هل الرد بصيغة الإطارات المتعددة (ISO-TP) التي يطبعها ELM327؟ */
function isMultiFrame(lines: string[]): boolean {
  return lines.some((l) => FRAME_INDEX.test(l));
}

function parseSingleFrameLine(line: string): ObdFrame {
  const toks = line.split(/\s+/).filter(Boolean);
  let ecu: string | undefined;
  let start = 0;
  // ترويسات CAN ذات 11 بت مفعّلة: أول رمز = عنوان الوحدة (3 خانات)، والثاني = بايت الطول (PCI)
  if (toks[0] && /^[0-9A-Fa-f]{3}$/.test(toks[0])) {
    ecu = toks[0].toUpperCase();
    start = 2; // نتجاوز العنوان وبايت PCI
  }
  const bytes: number[] = [];
  for (let i = start; i < toks.length; i++) {
    if (HEX_BYTE.test(toks[i])) bytes.push(parseInt(toks[i], 16));
  }
  return { ecu, bytes };
}

/**
 * يحلّل الرد الخام إلى إطارات. يتعامل مع:
 * - الرد السليم ذي الإطار الواحد.
 * - الإطارات المتعددة (ISO-TP) بصيغة "NNN" + "0:" + "1:" ...
 * - الردود من وحدات متعددة (سطر لكل وحدة).
 * - الترويسات المفعّلة (عنوان الوحدة + PCI).
 */
export function parseFrames(raw: string): ParseResult {
  const lines = cleanResponseLines(raw);
  if (lines.length === 0) return { error: 'EMPTY', frames: [], raw };

  const fatal = detectFatalError(lines);
  if (fatal) return { error: fatal, frames: [], raw };

  if (isMultiFrame(lines)) {
    // إطارات متعددة لوحدة واحدة: نتجاهل سطر الطول ونجمع بايتات أسطر "N:".
    const bytes: number[] = [];
    for (const line of lines) {
      const m = line.match(FRAME_INDEX);
      if (!m) continue; // سطر طول الحمولة أو غيره
      for (const tok of m[2].split(/\s+/).filter(Boolean)) {
        if (HEX_BYTE.test(tok)) bytes.push(parseInt(tok, 16));
      }
    }
    return bytes.length > 0
      ? { frames: [{ bytes }], raw }
      : { error: 'EMPTY', frames: [], raw };
  }

  // إطار واحد لكل سطر (قد تكون عدة وحدات).
  const frames: ObdFrame[] = [];
  for (const line of lines) {
    // تجاهل سطر طول منفرد (نادرًا ما يظهر بلا أسطر إطارات)
    if (LENGTH_HEADER.test(line.replace(/\s/g, '')) && !line.includes(' ')) continue;
    const f = parseSingleFrameLine(line);
    if (f.bytes.length > 0) frames.push(f);
  }
  return frames.length > 0 ? { frames, raw } : { error: 'EMPTY', frames: [], raw };
}

/**
 * يستخرج بايتات بيانات الـPID المطلوب (ما بعد [responseMode, pid]).
 * يُرجع بيانات أول إطار مطابق (عادةً وحدة المحرك)، أو null.
 */
export function extractPidData(
  result: ParseResult,
  requestMode: number,
  pid: number,
): number[] | null {
  const responseMode = requestMode + 0x40;
  for (const frame of result.frames) {
    if (frame.bytes[0] === responseMode && frame.bytes[1] === pid) {
      return frame.bytes.slice(2);
    }
  }
  return null;
}

/**
 * يفك قناع الـPIDs المدعومة لطلب مثل 0100 / 0120 / 0140 ...
 * يدمج (OR) أقنعة الوحدات المتعددة. يُرجع قائمة أرقام PID مدعومة.
 * basePid مثل 0x00، والـPIDs الناتجة من base+1 حتى base+0x20.
 */
export function decodeSupportedPids(
  result: ParseResult,
  requestMode: number,
  basePid: number,
): number[] {
  const responseMode = requestMode + 0x40;
  let mask = 0;
  let found = false;
  for (const frame of result.frames) {
    if (frame.bytes[0] === responseMode && frame.bytes[1] === basePid) {
      const d = frame.bytes.slice(2, 6);
      if (d.length === 4) {
        mask |= ((d[0] << 24) | (d[1] << 16) | (d[2] << 8) | d[3]) >>> 0;
        found = true;
      }
    }
  }
  if (!found) return [];
  const pids: number[] = [];
  for (let i = 0; i < 32; i++) {
    // البت الأعلى (0x80000000) يمثل PID = basePid+1
    if ((mask & (0x80000000 >>> i)) !== 0) pids.push(basePid + i + 1);
  }
  return pids;
}

/** يفك كود عطل من بايتين إلى نص مثل "P0300". */
export function decodeDtcCode(b1: number, b2: number): string {
  const letters = ['P', 'C', 'B', 'U'];
  const letter = letters[(b1 >> 6) & 0x3];
  const d1 = (b1 >> 4) & 0x3;
  const d2 = b1 & 0xf;
  const d3 = (b2 >> 4) & 0xf;
  const d4 = b2 & 0xf;
  const hex = (n: number) => n.toString(16).toUpperCase();
  return `${letter}${d1}${hex(d2)}${hex(d3)}${hex(d4)}`;
}

/**
 * يفك أكواد الأعطال للأوضاع 03/07/0A. يتعامل مع بايت العدد (CAN) والحشو 00 00.
 */
export function decodeDtcs(result: ParseResult, requestMode: number): string[] {
  const responseMode = requestMode + 0x40;
  const codes: string[] = [];
  for (const frame of result.frames) {
    if (frame.bytes[0] !== responseMode) continue;
    let payload = frame.bytes.slice(1);
    // في CAN يوجد بايت عدد الأكواد بعد بايت الوضع؛ يجعل طول الحمولة فرديًا.
    if (payload.length % 2 === 1) payload = payload.slice(1);
    for (let i = 0; i + 1 < payload.length; i += 2) {
      const b1 = payload[i];
      const b2 = payload[i + 1];
      if (b1 === 0 && b2 === 0) continue; // حشو / لا يوجد عطل
      codes.push(decodeDtcCode(b1, b2));
    }
  }
  // إزالة التكرار مع الحفاظ على الترتيب
  return [...new Set(codes)];
}

/** يفك رقم الهيكل (VIN) من رد الوضع 09 PID 02. */
export function decodeVin(result: ParseResult): string | null {
  for (const frame of result.frames) {
    if (frame.bytes[0] === 0x49 && frame.bytes[1] === 0x02) {
      // بعد [49, 02, NODI] تأتي بايتات ASCII
      const ascii = frame.bytes.slice(3).filter((b) => b >= 0x20 && b <= 0x7e);
      const vin = String.fromCharCode(...ascii).trim();
      return vin.length > 0 ? vin : null;
    }
  }
  return null;
}

/** يفك فولت البطارية من رد الأمر ATRV مثل "12.3V". */
export function parseBatteryVoltage(raw: string): number | null {
  const m = raw.match(/(\d{1,2}(?:\.\d+)?)\s*V/i);
  return m ? parseFloat(m[1]) : null;
}
