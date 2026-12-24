import { Elm327 } from '../elm327/Elm327';
import {
  parseFrames,
  extractPidData,
  decodeSupportedPids,
  decodeDtcs,
  decodeVin,
  parseBatteryVoltage,
  type FatalErrorCode,
} from './parser';
import { PID_DEFS, type PidDef } from './pids';

function hex2(n: number): string {
  return n.toString(16).toUpperCase().padStart(2, '0');
}

export interface Reading {
  value: number | null;
  error?: FatalErrorCode;
  ts: number;
}

export type DtcMode = 0x03 | 0x07 | 0x0a;

/**
 * عميل OBD: يبني الطلبات القياسية ويستخدم المحلل لفك الردود.
 * يجلس فوق Elm327 (الذي يفرض حارس الأوامر والطابور).
 */
export class ObdClient {
  constructor(private elm: Elm327) {}

  /** يكتشف الـPIDs المدعومة للوضع المعطى (افتراضيًا 01) عبر 00/20/40… */
  async discoverSupportedPids(mode = 0x01): Promise<Set<number>> {
    const supported = new Set<number>();
    let base = 0x00;
    for (let i = 0; i < 7; i++) {
      const cmd = hex2(mode) + hex2(base);
      let raw: string;
      try {
        raw = await this.elm.send(cmd);
      } catch {
        break;
      }
      const result = parseFrames(raw);
      if (result.error) break;
      for (const p of decodeSupportedPids(result, mode, base)) supported.add(p);
      const next = base + 0x20;
      if (!supported.has(next)) break; // لا يوجد امتداد مدعوم
      base = next;
    }
    return supported;
  }

  /** يقرأ PID واحدًا ويعيد القيمة المفككة مع الطابع الزمني. */
  async readPid(def: PidDef): Promise<Reading> {
    const ts = Date.now();
    let raw: string;
    try {
      raw = await this.elm.send('01' + hex2(def.pid));
    } catch {
      return { value: null, error: 'NO_DATA', ts };
    }
    const result = parseFrames(raw);
    if (result.error) return { value: null, error: result.error, ts };
    const data = extractPidData(result, 0x01, def.pid);
    if (!data) return { value: null, error: 'NO_DATA', ts };
    return { value: def.decode(data), ts };
  }

  /** يقرأ فولت البطارية عبر ATRV. */
  async readBattery(): Promise<Reading> {
    const ts = Date.now();
    try {
      const raw = await this.elm.send('ATRV');
      const v = parseBatteryVoltage(raw);
      return v === null ? { value: null, error: 'NO_DATA', ts } : { value: v, ts };
    } catch {
      return { value: null, error: 'NO_DATA', ts };
    }
  }

  /** يقرأ أكواد الأعطال للوضع المحدد (03 مخزنة، 07 معلّقة، 0A دائمة). */
  async readDtcs(mode: DtcMode): Promise<{ codes: string[]; error?: FatalErrorCode }> {
    let raw: string;
    try {
      raw = await this.elm.send(hex2(mode));
    } catch {
      return { codes: [], error: 'NO_DATA' };
    }
    const result = parseFrames(raw);
    // NO DATA في أوضاع الأعطال يعني "لا توجد أكواد" وليس خطأً حقيقيًا
    if (result.error === 'NO_DATA') return { codes: [] };
    if (result.error) return { codes: [], error: result.error };
    return { codes: decodeDtcs(result, mode) };
  }

  /** يقرأ رقم الهيكل (الوضع 09 PID 02). */
  async readVin(): Promise<string | null> {
    try {
      const raw = await this.elm.send('0902');
      return decodeVin(parseFrames(raw));
    } catch {
      return null;
    }
  }

  /** يقرأ كل الـPIDs المطلوبة المدعومة دفعة واحدة. */
  async readLive(supported: Set<number>): Promise<Record<string, Reading>> {
    const out: Record<string, Reading> = {};
    for (const def of PID_DEFS) {
      if (!supported.has(def.pid)) continue;
      out[def.key] = await this.readPid(def);
    }
    out.battery = await this.readBattery();
    return out;
  }
}
