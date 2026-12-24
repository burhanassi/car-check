import type { ITransport } from '../transport/ITransport';
import { guardCommand } from './commandGuard';

/** سجل خام لسطر واحد (أمر أو رد) لعرضه ونسخه عند حدوث مشكلة. */
export interface RawLogEntry {
  ts: number;
  dir: 'tx' | 'rx' | 'info' | 'error';
  text: string;
}

export interface Elm327Options {
  /** مهلة انتظار الرمز ">" بالملّي ثانية */
  timeoutMs?: number;
  /** سعة السجل الخام القصوى */
  maxLog?: number;
}

/** تسلسل التهيئة القياسي المطلوب. */
export const INIT_SEQUENCE = ['ATZ', 'ATE0', 'ATL0', 'ATS0', 'ATH0', 'ATSP0'] as const;

const PROMPT = '>';

interface QueueItem {
  cmd: string;
  resolve: (resp: string) => void;
  reject: (err: Error) => void;
}

/**
 * طبقة بروتوكول ELM327: طابور أوامر (أمر واحد في كل مرة)، انتظار ">"
 * مع مهلة زمنية، وفرض حارس الأوامر، وسجل خام.
 * لا تعرف شيئًا عن BLE — تعمل فوق أي ITransport.
 */
export class Elm327 {
  private queue: QueueItem[] = [];
  private active: QueueItem | null = null;
  private buffer = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly timeoutMs: number;
  private readonly maxLog: number;
  private log: RawLogEntry[] = [];
  private logListeners: Array<(e: RawLogEntry) => void> = [];
  private lostListeners: Array<() => void> = [];

  constructor(
    private transport: ITransport,
    opts: Elm327Options = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? 5000;
    this.maxLog = opts.maxLog ?? 500;
    this.transport.onData((chunk) => this.onChunk(chunk));
    this.transport.onDisconnect(() => this.onDisconnect());
  }

  /** يسجّل مستمعًا لتحديثات السجل الخام (للعرض المباشر). */
  onLog(cb: (e: RawLogEntry) => void): void {
    this.logListeners.push(cb);
  }

  /** يسجّل مستمعًا لانقطاع الاتصال (كي تحدّث الواجهة حالتها). */
  onConnectionLost(cb: () => void): void {
    this.lostListeners.push(cb);
  }

  getLog(): RawLogEntry[] {
    return [...this.log];
  }

  clearLog(): void {
    this.log = [];
  }

  /** السجل الخام كنص قابل للنسخ. */
  logAsText(): string {
    return this.log
      .map((e) => `[${new Date(e.ts).toISOString()}] ${e.dir.toUpperCase()}: ${e.text}`)
      .join('\n');
  }

  private pushLog(dir: RawLogEntry['dir'], text: string): void {
    const entry: RawLogEntry = { ts: Date.now(), dir, text };
    this.log.push(entry);
    if (this.log.length > this.maxLog) this.log.shift();
    for (const cb of this.logListeners) cb(entry);
  }

  /** ينفّذ تسلسل التهيئة القياسي. يرمي إن فشل الاتصال. */
  async initialize(): Promise<void> {
    this.pushLog('info', 'بدء التهيئة…');
    for (const cmd of INIT_SEQUENCE) {
      await this.send(cmd);
    }
    this.pushLog('info', 'اكتملت التهيئة.');
  }

  /**
   * يرسل أمرًا عبر الطابور ويعيد الرد الخام كاملًا (بدون ">").
   * يفرض حارس الأوامر: الأوامر الممنوعة تُرفض قبل الإرسال.
   */
  send(rawCmd: string): Promise<string> {
    const cmd = rawCmd.trim();
    const guard = guardCommand(cmd);
    if (!guard.allowed) {
      this.pushLog('error', `أمر محظور: ${cmd} — ${guard.reason}`);
      return Promise.reject(new Error(`أمر محظور: ${guard.reason}`));
    }
    return new Promise<string>((resolve, reject) => {
      this.queue.push({ cmd, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    if (this.active || this.queue.length === 0) return;
    if (!this.transport.isConnected()) {
      const item = this.queue.shift()!;
      item.reject(new Error('غير متصل'));
      return;
    }
    this.active = this.queue.shift()!;
    this.buffer = '';
    this.pushLog('tx', this.active.cmd);
    this.timer = setTimeout(() => this.onTimeout(), this.timeoutMs);
    this.transport.write(this.active.cmd + '\r').catch((err) => {
      this.finishError(err instanceof Error ? err : new Error(String(err)));
    });
  }

  private onChunk(chunk: string): void {
    if (!this.active) return; // رد غير مطلوب (نتجاهله)
    this.buffer += chunk;
    if (this.buffer.includes(PROMPT)) {
      const resp = this.buffer.slice(0, this.buffer.indexOf(PROMPT));
      this.finishOk(resp);
    }
  }

  private finishOk(resp: string): void {
    if (!this.active) return;
    this.clearTimer();
    const clean = resp.replace(/\r/g, ' ').trim();
    this.pushLog('rx', clean.length ? clean : '(فارغ)');
    const item = this.active;
    this.active = null;
    item.resolve(resp);
    this.pump();
  }

  private finishError(err: Error): void {
    if (!this.active) return;
    this.clearTimer();
    this.pushLog('error', err.message);
    const item = this.active;
    this.active = null;
    item.reject(err);
    this.pump();
  }

  private onTimeout(): void {
    this.finishError(new Error(`انتهت المهلة بانتظار الرد (${this.timeoutMs}ms)`));
  }

  private onDisconnect(): void {
    this.clearTimer();
    this.pushLog('error', 'انقطع الاتصال');
    const pending = [this.active, ...this.queue].filter(Boolean) as QueueItem[];
    this.active = null;
    this.queue = [];
    for (const item of pending) item.reject(new Error('انقطع الاتصال'));
    for (const cb of this.lostListeners) cb();
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
