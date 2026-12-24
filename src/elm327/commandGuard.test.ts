import { describe, it, expect } from 'vitest';
import { guardCommand, normalizeCommand } from './commandGuard';

describe('normalizeCommand', () => {
  it('يحوّل لحروف كبيرة ويزيل المسافات', () => {
    expect(normalizeCommand('01 0c')).toBe('010C');
    expect(normalizeCommand(' atz ')).toBe('ATZ');
  });
});

describe('guardCommand — المسموح', () => {
  it('أوامر التهيئة', () => {
    for (const c of ['ATZ', 'ATE0', 'ATL0', 'ATS0', 'ATH0', 'ATSP0']) {
      expect(guardCommand(c).allowed).toBe(true);
    }
  });
  it('قراءة الجهد ATRV', () => {
    expect(guardCommand('ATRV').allowed).toBe(true);
  });
  it('أوضاع OBD المسموحة للقراءة', () => {
    for (const c of ['0100', '010C', '03', '07', '0902', '0A']) {
      expect(guardCommand(c).allowed).toBe(true);
    }
  });
});

describe('guardCommand — الممنوع (الأمان)', () => {
  it('يمنع مسح الأكواد (الوضع 04)', () => {
    expect(guardCommand('04').allowed).toBe(false);
  });
  it('يمنع الإطار المجمّد (الوضع 02) لأنه غير مطلوب', () => {
    expect(guardCommand('0200').allowed).toBe(false);
  });
  it('يمنع أوامر UDS (مثل 2E الكتابة و31 الروتين و10 الجلسة)', () => {
    expect(guardCommand('2E1234').allowed).toBe(false);
    expect(guardCommand('3101').allowed).toBe(false);
    expect(guardCommand('1003').allowed).toBe(false);
  });
  it('يمنع أوامر AT غير المدرجة', () => {
    expect(guardCommand('ATMA').allowed).toBe(false); // مراقبة الكل
    expect(guardCommand('ATPC').allowed).toBe(false);
    expect(guardCommand('ATD').allowed).toBe(false);
  });
  it('يمنع غير السداسي والطول الفردي', () => {
    expect(guardCommand('XYZ').allowed).toBe(false);
    expect(guardCommand('010').allowed).toBe(false);
  });
  it('يمنع الأمر الفارغ', () => {
    expect(guardCommand('   ').allowed).toBe(false);
  });
});
