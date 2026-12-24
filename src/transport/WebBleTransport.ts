import type { ITransport, DataListener, DisconnectListener } from './ITransport';

/** إعدادات معرّفات BLE (قابلة للتعديل من شاشة الإعدادات). */
export interface BleConfig {
  service: string; // افتراضي 18f0
  notify: string; // افتراضي 2af0
  write: string; // افتراضي 2af1
}

export const DEFAULT_BLE_CONFIG: BleConfig = {
  service: '18f0',
  notify: '2af0',
  write: '2af1',
};

/**
 * خدمات شائعة لقطع ELM327 عبر BLE. تُضاف إلى optionalServices كي يتمكّن
 * المتصفح من رؤيتها في شاشة التشخيص (Web Bluetooth يُخفي أي خدمة غير مذكورة).
 */
export const COMMON_SERVICE_UUIDS = [
  '18f0', // Vgate iCar Pro وغيرها
  'fff0',
  'ffe0',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART
];

/** يحوّل معرّفًا قصيرًا (4 أو 8 خانات) إلى الصيغة الكاملة 128-بت. */
export function normalizeUuid(s: string): string {
  const v = s.trim().toLowerCase();
  if (/^[0-9a-f]{4}$/.test(v)) return `0000${v}-0000-1000-8000-00805f9b34fb`;
  if (/^[0-9a-f]{8}$/.test(v)) return `${v}-0000-1000-8000-00805f9b34fb`;
  return v;
}

export interface GattCharInfo {
  uuid: string;
  properties: string[];
}
export interface GattServiceInfo {
  uuid: string;
  characteristics: GattCharInfo[];
}

function charProps(c: BluetoothRemoteGATTCharacteristic): string[] {
  const p = c.properties;
  const out: string[] = [];
  if (p.read) out.push('read');
  if (p.write) out.push('write');
  if (p.writeWithoutResponse) out.push('writeNR');
  if (p.notify) out.push('notify');
  if (p.indicate) out.push('indicate');
  return out;
}

/** تنفيذ طبقة النقل عبر Web Bluetooth (للعمل في متصفح Bluefy على iPhone). */
export class WebBleTransport implements ITransport {
  readonly name = 'Web Bluetooth';
  private device: BluetoothDevice | null = null;
  private server: BluetoothRemoteGATTServer | null = null;
  private writeChar: BluetoothRemoteGATTCharacteristic | null = null;
  private notifyChar: BluetoothRemoteGATTCharacteristic | null = null;
  private dataCb: DataListener | null = null;
  private discCb: DisconnectListener | null = null;
  private decoder = new TextDecoder();
  private encoder = new TextEncoder();

  constructor(private config: BleConfig = DEFAULT_BLE_CONFIG) {}

  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && !!navigator.bluetooth;
  }

  private optionalServices(): Array<string> {
    const set = new Set<string>();
    set.add(normalizeUuid(this.config.service));
    for (const u of COMMON_SERVICE_UUIDS) set.add(normalizeUuid(u));
    return [...set];
  }

  async connect(): Promise<void> {
    if (!WebBleTransport.isSupported()) {
      throw new Error(
        'المتصفح لا يدعم Web Bluetooth. على iPhone استخدم متصفح Bluefy (Safari غير مدعوم).',
      );
    }
    this.device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: this.optionalServices(),
    });
    this.device.addEventListener('gattserverdisconnected', () => this.handleDisconnect());

    const gatt = this.device.gatt;
    if (!gatt) throw new Error('لا يوجد خادم GATT على الجهاز المختار');
    this.server = await gatt.connect();

    const service = await this.server.getPrimaryService(normalizeUuid(this.config.service));
    this.notifyChar = await service.getCharacteristic(normalizeUuid(this.config.notify));
    this.writeChar = await service.getCharacteristic(normalizeUuid(this.config.write));

    this.notifyChar.addEventListener('characteristicvaluechanged', (ev) => {
      const dv = (ev.target as BluetoothRemoteGATTCharacteristic).value;
      if (dv) this.dataCb?.(this.decoder.decode(dv));
    });
    await this.notifyChar.startNotifications();
  }

  async disconnect(): Promise<void> {
    try {
      await this.notifyChar?.stopNotifications();
    } catch {
      /* تجاهل */
    }
    this.server?.disconnect();
    this.server = null;
    this.writeChar = null;
    this.notifyChar = null;
  }

  isConnected(): boolean {
    return !!this.server?.connected;
  }

  async write(data: string): Promise<void> {
    if (!this.writeChar) throw new Error('غير متصل (لا توجد خاصية كتابة)');
    const bytes = this.encoder.encode(data);
    // بعض القطع تتطلب تقسيم الكتابة إلى حزم ≤ 20 بايت
    for (let i = 0; i < bytes.length; i += 20) {
      const chunk = bytes.slice(i, i + 20);
      if (this.writeChar.properties.writeWithoutResponse) {
        await this.writeChar.writeValueWithoutResponse(chunk);
      } else {
        await this.writeChar.writeValue(chunk);
      }
    }
  }

  onData(cb: DataListener): void {
    this.dataCb = cb;
  }
  onDisconnect(cb: DisconnectListener): void {
    this.discCb = cb;
  }

  private handleDisconnect(): void {
    this.server = null;
    this.writeChar = null;
    this.notifyChar = null;
    this.discCb?.();
  }

  /**
   * تشخيص: يطلب اختيار جهاز ويعدّد كل الخدمات والخصائص التي يصل إليها المتصفح.
   * يساعد على اكتشاف معرّفات الخدمة/الخصائص الصحيحة لقطعتك.
   */
  async diagnose(): Promise<{ deviceName: string; services: GattServiceInfo[] }> {
    if (!WebBleTransport.isSupported()) {
      throw new Error('المتصفح لا يدعم Web Bluetooth (استخدم Bluefy على iPhone).');
    }
    const device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: this.optionalServices(),
    });
    const gatt = device.gatt;
    if (!gatt) throw new Error('لا يوجد خادم GATT');
    const server = await gatt.connect();
    const services: GattServiceInfo[] = [];
    const primaries = await server.getPrimaryServices();
    for (const svc of primaries) {
      const chars = await svc.getCharacteristics();
      services.push({
        uuid: svc.uuid,
        characteristics: chars.map((c) => ({ uuid: c.uuid, properties: charProps(c) })),
      });
    }
    server.disconnect();
    return { deviceName: device.name ?? '(بلا اسم)', services };
  }
}
