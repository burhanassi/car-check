import { describe, it, expect } from 'vitest';
import {
  parseFrames,
  extractPidData,
  decodeSupportedPids,
  decodeDtcs,
  decodeDtcCode,
  decodeVin,
  parseBatteryVoltage,
  cleanResponseLines,
  detectFatalError,
} from './parser';
import { PID_BY_KEY } from './pids';
import { describeDtc } from './dtcCodes';

describe('cleanResponseLines', () => {
  it('يزيل المحث والصدى والفراغات', () => {
    expect(cleanResponseLines('41 0C 1A F8\r\r>')).toEqual(['41 0C 1A F8']);
  });

  it('يتجاهل SEARCHING ويكمل البيانات', () => {
    expect(cleanResponseLines('SEARCHING...\r41 0D 20\r>')).toEqual(['41 0D 20']);
  });

  it('يرجع فارغًا لرد فارغ', () => {
    expect(cleanResponseLines('\r\r>')).toEqual([]);
  });
});

describe('الأخطاء القاتلة', () => {
  it('NO DATA', () => {
    expect(parseFrames('NO DATA\r>').error).toBe('NO_DATA');
  });
  it('UNABLE TO CONNECT', () => {
    expect(parseFrames('UNABLE TO CONNECT\r>').error).toBe('UNABLE_TO_CONNECT');
  });
  it('STOPPED', () => {
    expect(parseFrames('STOPPED\r>').error).toBe('STOPPED');
  });
  it('CAN ERROR', () => {
    expect(parseFrames('CAN ERROR\r>').error).toBe('CAN_ERROR');
  });
  it('BUFFER FULL', () => {
    expect(parseFrames('BUFFER FULL\r>').error).toBe('BUFFER_FULL');
  });
  it('علامة الاستفهام = أمر غير مفهوم', () => {
    expect(parseFrames('?\r>').error).toBe('QUESTION');
  });
  it('رد فارغ', () => {
    expect(parseFrames('\r>').error).toBe('EMPTY');
    expect(detectFatalError([])).toBeNull();
  });
});

describe('الرد السليم (إطار واحد)', () => {
  it('يحلّل RPM (010C)', () => {
    const r = parseFrames('41 0C 1A F8\r>');
    expect(r.error).toBeUndefined();
    const data = extractPidData(r, 0x01, 0x0c)!;
    expect(data).toEqual([0x1a, 0xf8]);
    expect(PID_BY_KEY.rpm.decode(data)).toBe((0x1a * 256 + 0xf8) / 4); // 1726
  });

  it('يحلّل السرعة (010D)', () => {
    const r = parseFrames('41 0D 50\r>');
    expect(PID_BY_KEY.speed.decode(extractPidData(r, 0x01, 0x0d)!)).toBe(0x50);
  });

  it('يحلّل حرارة المحرك (0105) مع إزاحة -40', () => {
    const r = parseFrames('41 05 7B\r>');
    expect(PID_BY_KEY.coolant.decode(extractPidData(r, 0x01, 0x05)!)).toBe(0x7b - 40); // 83
  });

  it('يحلّل حمل المحرك (0104) كنسبة مئوية', () => {
    const r = parseFrames('41 04 FF\r>');
    expect(PID_BY_KEY.load.decode(extractPidData(r, 0x01, 0x04)!)).toBeCloseTo(100, 5);
  });
});

describe('الرد المجزأ / فوضى الفراغات', () => {
  it('يتعامل مع مسافات داخلية زائدة ومحث ملتصق', () => {
    // التجزئة الحقيقية (وصول البايتات على دفعات) تُجمَّع في طبقة ELM حتى يصل ">"
    // قبل التحليل؛ هنا نضمن تحمّل الفوضى داخل سطر الرد الواحد.
    const r = parseFrames('  41   0C   1A   F8  \r\r>');
    expect(extractPidData(r, 0x01, 0x0c)).toEqual([0x1a, 0xf8]);
  });

  it('يتعامل مع أحرف صغيرة', () => {
    const r = parseFrames('41 0c 1a f8\r>');
    expect(extractPidData(r, 0x01, 0x0c)).toEqual([0x1a, 0xf8]);
  });
});

describe('الـPIDs المدعومة (قناع البتات)', () => {
  it('يفك 0100 ويحدد PIDs المدعومة', () => {
    // BE 1F A8 12 → بتات محددة (البت الأخير 0 ⇒ PID 0x20 غير مدعوم)
    const r = parseFrames('41 00 BE 1F A8 12\r>');
    const pids = decodeSupportedPids(r, 0x01, 0x00);
    // أعلى بت في BE (1011 1110) = PID 0x01
    expect(pids).toContain(0x01);
    expect(pids).toContain(0x0c); // PID 12، مضبوط في البايت الثاني 0x1F
    expect(pids).not.toContain(0x20); // بت PID 0x20 غير مضبوط في 0x12
  });

  it('يدمج أقنعة وحدات متعددة (OR)', () => {
    const r = parseFrames('41 00 80 00 00 00\r41 00 00 00 00 01\r>');
    const pids = decodeSupportedPids(r, 0x01, 0x00);
    expect(pids).toContain(0x01); // من الوحدة الأولى
    expect(pids).toContain(0x20); // من الوحدة الثانية
  });
});

describe('ردود متعددة الوحدات (ECUs)', () => {
  it('يرجع إطارين عند رد وحدتين لنفس PID', () => {
    const r = parseFrames('41 00 BE 1F A8 13\r41 00 80 00 00 01\r>');
    expect(r.frames.length).toBe(2);
    // extractPidData يأخذ أول إطار
    expect(extractPidData(r, 0x01, 0x00)).toEqual([0xbe, 0x1f, 0xa8, 0x13]);
  });

  it('يتعامل مع الترويسات المفعّلة (عنوان الوحدة + PCI)', () => {
    const r = parseFrames('7E8 04 41 0C 1A F8\r>');
    expect(r.frames[0].ecu).toBe('7E8');
    expect(extractPidData(r, 0x01, 0x0c)).toEqual([0x1a, 0xf8]);
  });
});

describe('أكواد الأعطال (DTC)', () => {
  it('يفك كود واحد من بايتين', () => {
    expect(decodeDtcCode(0x01, 0x43)).toBe('P0143');
    expect(decodeDtcCode(0x03, 0x00)).toBe('P0300');
    expect(decodeDtcCode(0xc1, 0x23)).toBe('U0123'); // 11 000001 → U, 0123
    expect(decodeDtcCode(0x81, 0x34)).toBe('B0134'); // 10 000001 → B
  });

  it('الوضع 03: عدة أكواد مع بايت العدد (CAN)', () => {
    // 43 02 01 43 01 96 → عددان: P0143, P0196
    const r = parseFrames('43 02 01 43 01 96\r>');
    expect(decodeDtcs(r, 0x03)).toEqual(['P0143', 'P0196']);
  });

  it('الوضع 03: لا توجد أكواد (حشو 00 00)', () => {
    const r = parseFrames('43 00 00 00\r>');
    expect(decodeDtcs(r, 0x03)).toEqual([]);
  });

  it('الوضع 07 (معلّقة)', () => {
    const r = parseFrames('47 01 01 00\r>');
    expect(decodeDtcs(r, 0x07)).toEqual(['P0100']);
  });

  it('الوضع 0A (دائمة)', () => {
    const r = parseFrames('4A 01 04 20\r>');
    expect(decodeDtcs(r, 0x0a)).toEqual(['P0420']);
  });

  it('أكواد كثيرة عبر إطارات متعددة (ISO-TP)', () => {
    // 43 ثم 4 أكواد موزعة على إطارات
    const raw = '00A\r0: 43 04 01 00 02\r1: 00 03 00 04 00\r>';
    const r = parseFrames(raw);
    expect(r.frames.length).toBe(1); // مجمّعة في إطار واحد
    expect(decodeDtcs(r, 0x03)).toEqual(['P0100', 'P0200', 'P0300', 'P0400']);
  });

  it('شرح عربي للمعروف، و null للمجهول', () => {
    expect(describeDtc('P0300')).toContain('احتراق');
    expect(describeDtc('P2002')).toContain('DPF');
    expect(describeDtc('P9ZZZ')).toBeNull();
  });
});

describe('رقم الهيكل (VIN)', () => {
  it('يفك VIN من إطارات متعددة', () => {
    // 49 02 01 + "1D4GP00R55B123456" (17 حرفًا)
    const vin = '1D4GP00R55B123456';
    const ascii = [...vin].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase());
    const payload = ['49', '02', '01', ...ascii];
    // نقسمها على أسطر إطارات
    let raw = '014\r';
    for (let i = 0; i < payload.length; i += 7) {
      raw += `${Math.floor(i / 7)}: ${payload.slice(i, i + 7).join(' ')}\r`;
    }
    raw += '>';
    const r = parseFrames(raw);
    expect(decodeVin(r)).toBe(vin);
  });

  it('يرجع null إذا لم يوجد رد VIN', () => {
    expect(decodeVin(parseFrames('NO DATA\r>'))).toBeNull();
  });
});

describe('فولت البطارية (ATRV)', () => {
  it('يحلّل الصيغة 12.3V', () => {
    expect(parseBatteryVoltage('12.3V\r>')).toBeCloseTo(12.3);
  });
  it('يحلّل بدون نقطة', () => {
    expect(parseBatteryVoltage('14V\r>')).toBe(14);
  });
  it('يرجع null لرد بلا جهد', () => {
    expect(parseBatteryVoltage('NO DATA\r>')).toBeNull();
  });
});
