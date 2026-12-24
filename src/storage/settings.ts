import { DEFAULT_BLE_CONFIG, type BleConfig } from '../transport/WebBleTransport';

// إعدادات التطبيق (معرّفات BLE والحدود) محفوظة محليًا في localStorage.
// لا شيء يغادر الهاتف.

export interface Thresholds {
  /** حد تحذير حرارة المحرك (°م). افتراضي عام وليس من ستروين. */
  coolantWarn: number;
  /** حد الخطر لحرارة المحرك (°م). */
  coolantDanger: number;
  /** حد الجهد المنخفض (فولت). */
  voltLow: number;
  /** حد الجهد المرتفع (فولت). */
  voltHigh: number;
}

// حدود افتراضية عامة تقريبية — ليست مواصفات ستروين الرسمية.
export const DEFAULT_THRESHOLDS: Thresholds = {
  coolantWarn: 105,
  coolantDanger: 115,
  voltLow: 11.8,
  voltHigh: 15.0,
};

export interface AppSettings {
  ble: BleConfig;
  thresholds: Thresholds;
  /** مهلة انتظار رد ELM بالملّي ثانية */
  timeoutMs: number;
}

const KEY = 'carcheck.settings.v1';

export function loadSettings(): AppSettings {
  const base: AppSettings = {
    ble: { ...DEFAULT_BLE_CONFIG },
    thresholds: { ...DEFAULT_THRESHOLDS },
    timeoutMs: 5000,
  };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ble: { ...base.ble, ...parsed.ble },
      thresholds: { ...base.thresholds, ...parsed.thresholds },
      timeoutMs: parsed.timeoutMs ?? base.timeoutMs,
    };
  } catch {
    return base;
  }
}

export function saveSettings(s: AppSettings): void {
  localStorage.setItem(KEY, JSON.stringify(s));
}
