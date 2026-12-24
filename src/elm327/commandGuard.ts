// حارس الأوامر: طبقة الأمان. التطبيق للقراءة فقط.
// يُسمح فقط بأوامر AT اللازمة للاتصال/التشخيص (لا تؤثر على السيارة)،
// وبأوضاع OBD القياسية للقراءة: 01، 03، 07، 09، 0A.
// يُمنع كل ما عداه (بما فيه 04 مسح الأكواد، وبرمجة/Coding، وأوامر UDS).

/** أوضاع OBD المسموح بها (كلها قراءة فقط). */
export const ALLOWED_OBD_MODES = new Set<number>([0x01, 0x03, 0x07, 0x09, 0x0a]);

/**
 * أوامر AT المسموح بها: تهيئة الاتصال وقراءة الجهد وبعض أوامر التشخيص.
 * كلها تضبط قطعة ELM327 نفسها ولا تكتب شيئًا إلى وحدات السيارة.
 */
const ALLOWED_AT_PATTERNS: RegExp[] = [
  /^ATZ$/, // إعادة ضبط
  /^ATE[01]$/, // الصدى
  /^ATL[01]$/, // سطر جديد
  /^ATS[01]$/, // مسافات
  /^ATH[01]$/, // الترويسات
  /^ATSP[0-9A]$/, // اختيار البروتوكول (0 = تلقائي)
  /^ATAT[012]$/, // التوقيت التكيّفي
  /^ATCAF[01]$/, // تنسيق CAN التلقائي (لازم لتجميع الإطارات)
  /^ATST[0-9A-F]{1,2}$/, // مهلة الرد
  /^ATRV$/, // قراءة جهد البطارية
  /^ATI$/, // معرّف القطعة
  /^AT@1$/, // وصف الجهاز
  /^ATDPN?$/, // وصف/رقم البروتوكول الحالي
];

export interface GuardResult {
  allowed: boolean;
  reason?: string;
}

/** يطبّع الأمر: حروف كبيرة وإزالة المسافات. */
export function normalizeCommand(cmd: string): string {
  return cmd.toUpperCase().replace(/\s+/g, '');
}

/**
 * يقرر ما إذا كان الأمر مسموحًا به. هذه الدالة تُستدعى داخل طبقة الإرسال نفسها،
 * فلا يمكن لأي طبقة أعلى تجاوزها.
 */
export function guardCommand(rawCmd: string): GuardResult {
  const cmd = normalizeCommand(rawCmd);
  if (cmd.length === 0) return { allowed: false, reason: 'أمر فارغ' };

  // أوامر AT
  if (cmd.startsWith('AT')) {
    if (ALLOWED_AT_PATTERNS.some((re) => re.test(cmd))) return { allowed: true };
    return { allowed: false, reason: `أمر AT غير مسموح به: ${cmd}` };
  }

  // أوامر OBD السداسية: يجب أن تكون سداسية صحيحة وزوجية الطول
  if (!/^[0-9A-F]+$/.test(cmd)) {
    return { allowed: false, reason: `أمر غير سداسي: ${cmd}` };
  }
  if (cmd.length % 2 !== 0) {
    return { allowed: false, reason: `طول الأمر السداسي فردي: ${cmd}` };
  }

  const mode = parseInt(cmd.slice(0, 2), 16);
  if (!ALLOWED_OBD_MODES.has(mode)) {
    return {
      allowed: false,
      reason: `وضع OBD غير مسموح به (${cmd.slice(0, 2)}). المسموح: 01، 03، 07، 09، 0A فقط.`,
    };
  }
  return { allowed: true };
}
