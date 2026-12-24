import { describe, it, expect, vi } from 'vitest';
import { Elm327 } from './Elm327';
import type { ITransport, DataListener, DisconnectListener } from '../transport/ITransport';

/** نقل وهمي يسمح بحقن الردود يدويًا لاختبار طبقة ELM. */
class FakeTransport implements ITransport {
  readonly name = 'fake';
  private connected = true;
  private dataCb: DataListener | null = null;
  private discCb: DisconnectListener | null = null;
  public written: string[] = [];
  /** الرد التلقائي لكل أمر مكتوب (بدون ">"، يُضاف تلقائيًا). */
  public autoRespond: ((cmd: string) => string | null) | null = null;

  async connect() {
    this.connected = true;
  }
  async disconnect() {
    this.connected = false;
  }
  isConnected() {
    return this.connected;
  }
  async write(data: string) {
    this.written.push(data);
    if (this.autoRespond) {
      const r = this.autoRespond(data.trim());
      if (r !== null) this.emit(r + '\r>');
    }
  }
  onData(cb: DataListener) {
    this.dataCb = cb;
  }
  onDisconnect(cb: DisconnectListener) {
    this.discCb = cb;
  }
  emit(chunk: string) {
    this.dataCb?.(chunk);
  }
  kill() {
    this.connected = false;
    this.discCb?.();
  }
}

describe('Elm327', () => {
  it('يرسل الأمر ويعيد الرد عند وصول ">"', async () => {
    const t = new FakeTransport();
    t.autoRespond = () => '41 0C 1A F8';
    const elm = new Elm327(t);
    const resp = await elm.send('010C');
    expect(t.written).toEqual(['010C\r']);
    expect(resp).toContain('41 0C 1A F8');
  });

  it('يرفض الأوامر المحظورة قبل الإرسال', async () => {
    const t = new FakeTransport();
    const elm = new Elm327(t);
    await expect(elm.send('04')).rejects.toThrow(/محظور/);
    expect(t.written).toEqual([]); // لم يُرسل شيء
  });

  it('ينفّذ الأوامر واحدًا تلو الآخر عبر الطابور', async () => {
    const t = new FakeTransport();
    t.autoRespond = (cmd) => `OK ${cmd}`;
    const elm = new Elm327(t);
    const [a, b, c] = await Promise.all([elm.send('0100'), elm.send('010C'), elm.send('010D')]);
    expect(a).toContain('0100');
    expect(b).toContain('010C');
    expect(c).toContain('010D');
    expect(t.written).toEqual(['0100\r', '010C\r', '010D\r']); // بالترتيب
  });

  it('ينتهي بمهلة إن لم يصل ">"', async () => {
    vi.useFakeTimers();
    const t = new FakeTransport();
    t.autoRespond = () => null; // لا رد
    const elm = new Elm327(t, { timeoutMs: 100 });
    const p = elm.send('010C');
    // نربط متوقّع الرفض قبل تقديم المؤقّت لتفادي رفض غير مُعالَج
    const assertion = expect(p).rejects.toThrow(/المهلة/);
    await vi.advanceTimersByTimeAsync(150);
    await assertion;
    vi.useRealTimers();
  });

  it('يرفض الأوامر المعلّقة عند انقطاع الاتصال', async () => {
    const t = new FakeTransport();
    t.autoRespond = () => null;
    const elm = new Elm327(t);
    const p = elm.send('010C');
    t.kill();
    await expect(p).rejects.toThrow(/انقطع/);
  });

  it('يسجّل الأوامر والردود في السجل الخام', async () => {
    const t = new FakeTransport();
    t.autoRespond = () => '41 0C 1A F8';
    const elm = new Elm327(t);
    await elm.send('010C');
    const log = elm.getLog();
    expect(log.some((e) => e.dir === 'tx' && e.text === '010C')).toBe(true);
    expect(log.some((e) => e.dir === 'rx' && e.text.includes('41 0C'))).toBe(true);
    expect(elm.logAsText()).toContain('010C');
  });

  it('التهيئة ترسل التسلسل القياسي بالترتيب', async () => {
    const t = new FakeTransport();
    t.autoRespond = () => 'OK';
    const elm = new Elm327(t);
    await elm.initialize();
    expect(t.written).toEqual(['ATZ\r', 'ATE0\r', 'ATL0\r', 'ATS0\r', 'ATH0\r', 'ATSP0\r']);
  });
});
