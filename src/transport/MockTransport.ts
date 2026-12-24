import type { ITransport, DataListener, DisconnectListener } from './ITransport';

function b2(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).toUpperCase().padStart(2, '0');
}

/** يبني رد VIN بصيغة الإطارات المتعددة (ISO-TP) كما يطبعه ELM327. */
function buildVinResponse(vin: string): string {
  const ascii = [...vin].map((c) => b2(c.charCodeAt(0)));
  const payload = ['49', '02', '01', ...ascii];
  const totalLen = payload.length.toString(16).toUpperCase().padStart(3, '0');
  let out = totalLen + '\r';
  for (let i = 0; i < payload.length; i += 7) {
    out += `${Math.floor(i / 7)}: ${payload.slice(i, i + 7).join(' ')}\r`;
  }
  return out.trimEnd();
}

/**
 * نقل محاكاة للوضع التجريبي: يولّد ردود ELM327 واقعية ومتغيّرة مع الوقت
 * كي تبدو اللوحة والرسوم حيّة، دون الحاجة إلى سيارة.
 * ملاحظة: كل القيم وهمية ولأغراض الاختبار فقط.
 */
export class MockTransport implements ITransport {
  readonly name = 'محاكاة (بيانات تجريبية)';
  private connected = false;
  private dataCb: DataListener | null = null;
  private discCb: DisconnectListener | null = null;
  /** رقم هيكل وهمي واضح الطابع التجريبي. */
  private vin = 'DEMO0VIN000000001';

  async connect(): Promise<void> {
    this.connected = true;
  }
  async disconnect(): Promise<void> {
    this.connected = false;
    this.discCb?.();
  }
  isConnected(): boolean {
    return this.connected;
  }
  onData(cb: DataListener): void {
    this.dataCb = cb;
  }
  onDisconnect(cb: DisconnectListener): void {
    this.discCb = cb;
  }

  async write(data: string): Promise<void> {
    const cmd = data.trim().toUpperCase();
    const resp = this.respond(cmd);
    // محاكاة زمن وصول الرد مع الرمز ">"
    setTimeout(() => this.dataCb?.(resp + '\r>'), 15 + Math.random() * 25);
  }

  private respond(cmd: string): string {
    // أوامر AT
    if (cmd === 'ATZ' || cmd === 'ATI') return 'ELM327 v1.5';
    if (cmd === 'ATRV') return (13.9 + Math.random() * 0.4).toFixed(1) + 'V';
    if (cmd === 'ATDP' || cmd === 'ATDPN') return 'AUTO, ISO 15765-4 (CAN 11/500)';
    if (cmd === 'AT@1') return 'OBDII to BLE (محاكاة)';
    if (cmd.startsWith('AT')) return 'OK';

    // أوضاع OBD
    switch (cmd) {
      case '0100':
        // مدعوم: 01, 04, 05, 0B, 0C, 0D, 0F + امتداد 20
        return '41 00 98 3A 00 01';
      case '0120':
        return '41 20 00 00 00 00'; // لا مزيد
      case '0900':
        return '49 00 40 00 00 00'; // PID 02 (VIN) مدعوم
      case '0902':
        return buildVinResponse(this.vin);
      case '03':
        // أكواد مخزنة تجريبية: P2002 (DPF) و P0401 (EGR)
        return '43 02 20 02 04 01';
      case '07':
        // عطل معلّق واحد: P0113 (حساس حرارة هواء السحب مرتفع)
        return '47 01 01 13';
      case '0A':
        return '4A 00 00 00 00'; // لا أكواد دائمة
    }

    // PIDs الحية المتغيّرة
    const t = Date.now() / 1000;
    const speed = Math.max(0, 40 + 35 * Math.sin(t / 8));
    const rpm = 800 + speed * 30 + 40 * Math.sin(t);
    switch (cmd) {
      case '010C': {
        const v = Math.round(rpm * 4);
        return `41 0C ${b2(v >> 8)} ${b2(v & 0xff)}`;
      }
      case '010D':
        return `41 0D ${b2(speed)}`;
      case '0105':
        return `41 05 ${b2(88 + 40 + 3 * Math.sin(t / 20))}`; // ~88°م
      case '0104':
        return `41 04 ${b2(((20 + 25 * Math.abs(Math.sin(t / 5))) * 255) / 100)}`;
      case '010F':
        return `41 0F ${b2(28 + 40 + 2 * Math.sin(t / 15))}`; // ~28°م
      case '010B':
        return `41 0B ${b2(100 + speed * 0.4)}`;
    }
    return 'NO DATA';
  }
}
