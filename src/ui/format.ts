// دوال تنسيق نقية (قابلة للاختبار).

/** يخفي وسط رقم الهيكل جزئيًا: يُظهر أول 4 وآخر 3 أحرف. */
export function maskVin(vin: string): string {
  if (vin.length <= 7) return vin[0] + '*'.repeat(Math.max(0, vin.length - 1));
  const head = vin.slice(0, 4);
  const tail = vin.slice(-3);
  return `${head}${'*'.repeat(vin.length - 7)}${tail}`;
}

/** وقت نسبي بالعربية: "الآن"، "قبل Xث"، "قبل Xد". */
export function relativeTime(ts: number, now = Date.now()): string {
  const sec = Math.max(0, Math.round((now - ts) / 1000));
  if (sec < 2) return 'الآن';
  if (sec < 60) return `قبل ${sec} ث`;
  const min = Math.round(sec / 60);
  if (min < 60) return `قبل ${min} د`;
  const hr = Math.round(min / 60);
  return `قبل ${hr} س`;
}

/** هل القراءة قديمة (أقدم من maxAgeMs)؟ */
export function isStale(ts: number, maxAgeMs: number, now = Date.now()): boolean {
  return now - ts > maxAgeMs;
}

/** يصيغ قيمة رقمية بعدد منازل عشرية، أو "-" إن كانت null. */
export function fmtValue(v: number | null | undefined, decimals = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '-';
  return v.toFixed(decimals);
}

/** يصيغ تاريخًا/وقتًا بالعربية للعرض. */
export function fmtDateTime(ts: number): string {
  try {
    return new Intl.DateTimeFormat('ar', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString();
  }
}
