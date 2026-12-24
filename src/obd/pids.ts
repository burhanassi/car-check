// تعريفات الـPIDs المدعومة في اللوحة المباشرة: الصيغ والوحدات والأسماء العربية.
// كلها قياسية (SAE J1979) — لا شيء خاص بستروين.

export interface PidDef {
  /** رقم الـPID في الوضع 01 */
  pid: number;
  /** معرّف داخلي ثابت */
  key: string;
  /** الاسم العربي للعرض */
  name: string;
  /** الوحدة (قد تكون فارغة) */
  unit: string;
  /** عدد البايتات المتوقعة في البيانات */
  bytes: number;
  /** يحوّل بايتات البيانات إلى قيمة رقمية، أو null إن كانت غير صالحة */
  decode: (data: number[]) => number | null;
  /** عدد المنازل العشرية للعرض */
  decimals?: number;
}

function need(data: number[], n: number): boolean {
  return data.length >= n;
}

/** تعريفات الـPIDs المطلوبة في اللوحة. */
export const PID_DEFS: PidDef[] = [
  {
    pid: 0x0c,
    key: 'rpm',
    name: 'دورات المحرك',
    unit: 'دورة/دقيقة',
    bytes: 2,
    decode: (d) => (need(d, 2) ? (d[0] * 256 + d[1]) / 4 : null),
    decimals: 0,
  },
  {
    pid: 0x0d,
    key: 'speed',
    name: 'السرعة',
    unit: 'كم/س',
    bytes: 1,
    decode: (d) => (need(d, 1) ? d[0] : null),
    decimals: 0,
  },
  {
    pid: 0x05,
    key: 'coolant',
    name: 'حرارة المحرك',
    unit: '°م',
    bytes: 1,
    decode: (d) => (need(d, 1) ? d[0] - 40 : null),
    decimals: 0,
  },
  {
    pid: 0x04,
    key: 'load',
    name: 'حمل المحرك',
    unit: '%',
    bytes: 1,
    decode: (d) => (need(d, 1) ? (d[0] * 100) / 255 : null),
    decimals: 1,
  },
  {
    pid: 0x0f,
    key: 'iat',
    name: 'حرارة هواء السحب',
    unit: '°م',
    bytes: 1,
    decode: (d) => (need(d, 1) ? d[0] - 40 : null),
    decimals: 0,
  },
  {
    pid: 0x0b,
    key: 'map',
    name: 'ضغط المشعب',
    unit: 'كيلوباسكال',
    bytes: 1,
    decode: (d) => (need(d, 1) ? d[0] : null),
    decimals: 0,
  },
];

export const PID_BY_KEY: Record<string, PidDef> = Object.fromEntries(
  PID_DEFS.map((p) => [p.key, p]),
);

export const PID_BY_NUMBER: Record<number, PidDef> = Object.fromEntries(
  PID_DEFS.map((p) => [p.pid, p]),
);

/** فولت البطارية ليس PID بل يُقرأ بأمر ATRV. يُعرّف هنا للعرض فقط. */
export const BATTERY_DEF = {
  key: 'battery',
  name: 'فولت البطارية',
  unit: 'فولت',
  decimals: 1,
} as const;
