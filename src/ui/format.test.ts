import { describe, it, expect } from 'vitest';
import { maskVin, relativeTime, isStale, fmtValue } from './format';

describe('maskVin', () => {
  it('يخفي وسط رقم الهيكل', () => {
    expect(maskVin('VF7SUHNPTM1234567')).toBe('VF7S**********567');
  });
  it('يتعامل مع قيم قصيرة', () => {
    expect(maskVin('ABC')).toBe('A**');
  });
});

describe('relativeTime', () => {
  const now = 1_000_000_000_000;
  it('الآن', () => {
    expect(relativeTime(now, now)).toBe('الآن');
  });
  it('ثوانٍ', () => {
    expect(relativeTime(now - 5000, now)).toBe('قبل 5 ث');
  });
  it('دقائق', () => {
    expect(relativeTime(now - 120_000, now)).toBe('قبل 2 د');
  });
});

describe('isStale', () => {
  const now = 1_000_000_000_000;
  it('قديم', () => {
    expect(isStale(now - 5000, 2000, now)).toBe(true);
  });
  it('حديث', () => {
    expect(isStale(now - 1000, 2000, now)).toBe(false);
  });
});

describe('fmtValue', () => {
  it('null ⇒ شرطة', () => {
    expect(fmtValue(null)).toBe('-');
    expect(fmtValue(undefined)).toBe('-');
  });
  it('منازل عشرية', () => {
    expect(fmtValue(12.345, 1)).toBe('12.3');
    expect(fmtValue(1726, 0)).toBe('1726');
  });
});
