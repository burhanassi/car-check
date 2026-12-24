// الواجهة المجردة لطبقة النقل. أي تنفيذ (Web Bluetooth، محاكاة، أو لاحقًا
// إضافة Capacitor أصلية على iOS) يحقق هذه الواجهة فقط، فتبقى بقية الطبقات كما هي.

export type DataListener = (chunk: string) => void;
export type DisconnectListener = () => void;

export interface ITransport {
  /** اسم للعرض (مثل "Web Bluetooth" أو "محاكاة") */
  readonly name: string;

  /** يفتح الاتصال (قد يطلب من المستخدم اختيار جهاز). */
  connect(): Promise<void>;

  /** يغلق الاتصال. */
  disconnect(): Promise<void>;

  isConnected(): boolean;

  /** يرسل نصًا خامًا إلى القطعة (تتولى طبقة ELM إضافة \r). */
  write(data: string): Promise<void>;

  /** يسجّل مستمعًا للبيانات الواردة (أجزاء نصية). */
  onData(cb: DataListener): void;

  /** يسجّل مستمعًا لانقطاع الاتصال. */
  onDisconnect(cb: DisconnectListener): void;
}
