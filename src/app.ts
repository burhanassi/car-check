import type { ITransport } from './transport/ITransport';
import { WebBleTransport } from './transport/WebBleTransport';
import { MockTransport } from './transport/MockTransport';
import { Elm327, type RawLogEntry } from './elm327/Elm327';
import { ObdClient, type Reading, type DtcMode } from './obd/client';
import { PID_DEFS, PID_BY_KEY, BATTERY_DEF } from './obd/pids';
import { describeDtc } from './obd/dtcCodes';
import { loadSettings, saveSettings, type AppSettings } from './storage/settings';
import * as db from './storage/db';
import { el, clear } from './ui/dom';
import { maskVin, fmtValue, fmtDateTime, relativeTime, isStale } from './ui/format';
import { drawLineChart, type Series } from './ui/chart';

type Tab = 'dash' | 'dtc' | 'trips' | 'settings' | 'diag';
type Mode = 'none' | 'demo' | 'real';
type ConnState = 'disconnected' | 'connecting' | 'connected' | 'error';

const FRESH_MS = 3500; // أقصى عمر للقراءة قبل اعتبارها قديمة
const CHART_COLORS: Record<string, string> = {
  rpm: '#4aa3ff',
  speed: '#37c871',
  coolant: '#ff6b6b',
  load: '#f5a623',
  iat: '#b36bff',
  map: '#2dd4bf',
  battery: '#ffd166',
};

export class App {
  private settings: AppSettings = loadSettings();
  private transport: ITransport | null = null;
  private elm: Elm327 | null = null;
  private client: ObdClient | null = null;
  private mode: Mode = 'none';
  private conn: ConnState = 'disconnected';
  private tab: Tab = 'dash';

  private supported = new Set<number>();
  private vin: string | null = null;
  private readings: Record<string, Reading> = {};
  private status: { kind: 'ok' | 'error'; text: string } | null = null;

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private tripId: number | null = null;
  private rawLog: RawLogEntry[] = [];

  // عناصر التبويبات (للتشخيص/الأعطال التي تُملأ بشكل غير متزامن)
  private dtcResults: Record<DtcMode, { codes: string[]; error?: string } | null> = {
    0x03: null,
    0x07: null,
    0x0a: null,
  };
  private gatt: Awaited<ReturnType<WebBleTransport['diagnose']>> | null = null;

  private mainEl!: HTMLElement;
  private headEl!: HTMLElement;
  private bannerEl!: HTMLElement;

  constructor(private root: HTMLElement) {}

  start(): void {
    this.renderShell();
    this.renderActive();
  }

  // ---------- الاتصال ----------

  private async connect(mode: Mode): Promise<void> {
    if (this.conn === 'connecting' || this.conn === 'connected') return;
    this.mode = mode;
    this.conn = 'connecting';
    this.status = null;
    this.renderHead();
    this.renderActive();
    try {
      this.transport =
        mode === 'demo' ? new MockTransport() : new WebBleTransport(this.settings.ble);
      this.elm = new Elm327(this.transport, { timeoutMs: this.settings.timeoutMs });
      this.rawLog = this.elm.getLog();
      this.elm.onLog((e) => this.onRawLog(e));
      this.elm.onConnectionLost(() => this.onLost());
      this.client = new ObdClient(this.elm);

      await this.transport.connect();
      await this.elm.initialize();
      this.supported = await this.client.discoverSupportedPids();
      this.vin = await this.client.readVin();

      this.conn = 'connected';
      this.startPolling();
    } catch (err) {
      this.conn = 'error';
      this.status = { kind: 'error', text: msg(err) };
      await this.teardown();
    }
    this.renderHead();
    this.renderActive();
  }

  private async disconnect(): Promise<void> {
    await this.stopTrip();
    await this.teardown();
    this.conn = 'disconnected';
    this.mode = 'none';
    this.readings = {};
    this.supported = new Set();
    this.vin = null;
    this.renderHead();
    this.renderActive();
  }

  private async teardown(): Promise<void> {
    this.stopPolling();
    try {
      await this.transport?.disconnect();
    } catch {
      /* تجاهل */
    }
    this.transport = null;
    this.elm = null;
    this.client = null;
  }

  private onLost(): void {
    this.conn = 'error';
    this.status = { kind: 'error', text: 'انقطع الاتصال بالقطعة.' };
    this.stopPolling();
    void this.stopTrip();
    this.renderHead();
    this.renderActive();
  }

  private onRawLog(e: RawLogEntry): void {
    this.rawLog.push(e);
    if (this.rawLog.length > 600) this.rawLog.shift();
    if (this.tab === 'diag') this.updateRawLogView();
  }

  // ---------- الاستطلاع الدوري ----------

  private startPolling(): void {
    this.stopPolling();
    this.pollTimer = setInterval(() => void this.tick(), 1000);
    void this.tick();
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private async tick(): Promise<void> {
    if (!this.client || this.polling || this.conn !== 'connected') return;
    this.polling = true;
    try {
      this.readings = await this.client.readLive(this.supported);
      if (this.tripId !== null) await this.recordSample();
      if (this.tab === 'dash') this.renderActive();
    } catch {
      /* تُعالَج الأخطاء فرديًا داخل العميل */
    } finally {
      this.polling = false;
    }
  }

  private async recordSample(): Promise<void> {
    if (this.tripId === null) return;
    const values: Partial<Record<db.SampleKey, number | null>> = {};
    for (const k of db.SAMPLE_KEYS) {
      const r = this.readings[k];
      values[k] = r && !isStale(r.ts, FRESH_MS) ? r.value : null;
    }
    await db.addSample(this.tripId, { ts: Date.now(), values });
  }

  private async startTrip(): Promise<void> {
    if (this.tripId !== null || this.conn !== 'connected') return;
    this.tripId = await db.startTrip(this.mode === 'demo');
    this.renderActive();
  }

  private async stopTrip(): Promise<void> {
    if (this.tripId === null) return;
    const id = this.tripId;
    this.tripId = null;
    await db.endTrip(id);
    this.renderActive();
  }

  // ---------- أكواد الأعطال ----------

  private async readAllDtcs(): Promise<void> {
    if (!this.client) return;
    this.status = null;
    for (const mode of [0x03, 0x07, 0x0a] as DtcMode[]) {
      try {
        this.dtcResults[mode] = await this.client.readDtcs(mode);
      } catch (e) {
        this.dtcResults[mode] = { codes: [], error: msg(e) };
      }
      this.renderActive();
    }
  }

  // ---------- التشخيص ----------

  private async runGattDiagnose(): Promise<void> {
    this.status = null;
    try {
      const t = new WebBleTransport(this.settings.ble);
      this.gatt = await t.diagnose();
      this.status = { kind: 'ok', text: 'تم الفحص. راجع القائمة أدناه.' };
    } catch (e) {
      this.status = { kind: 'error', text: msg(e) };
    }
    this.renderActive();
  }

  // ---------- العرض: الهيكل العام ----------

  private renderShell(): void {
    clear(this.root);
    this.bannerEl = el('div', { class: 'banners' });
    this.headEl = el('header', { class: 'app-head' });
    const top = el('div', { class: 'topbars' }, [this.bannerEl, this.headEl]);
    this.mainEl = el('main', {});
    const tabs = el('nav', { class: 'tabs' }, [
      this.tabBtn('dash', 'اللوحة', '📊'),
      this.tabBtn('dtc', 'الأعطال', '⚠️'),
      this.tabBtn('trips', 'الرحلات', '🛣️'),
      this.tabBtn('settings', 'الإعدادات', '⚙️'),
      this.tabBtn('diag', 'التشخيص', '🩺'),
    ]);
    this.root.append(top, this.mainEl, tabs);
    this.renderBanner();
    this.renderHead();
  }

  private tabBtn(tab: Tab, label: string, icon: string): HTMLButtonElement {
    return el(
      'button',
      {
        class: this.tab === tab ? 'active' : '',
        onclick: () => {
          this.tab = tab;
          this.refreshTabs();
          this.renderActive();
        },
      },
      [el('span', { class: 'ico' }, [icon]), el('span', { class: 'lbl' }, [label])],
    );
  }

  private refreshTabs(): void {
    const btns = this.root.querySelectorAll('nav.tabs button');
    const order: Tab[] = ['dash', 'dtc', 'trips', 'settings', 'diag'];
    btns.forEach((b, i) => b.classList.toggle('active', order[i] === this.tab));
  }

  private renderBanner(): void {
    clear(this.bannerEl);
    this.bannerEl.append(
      el('div', { class: 'safety-banner' }, [
        '⚠ لا تستخدم التطبيق أثناء القيادة. اركن السيارة في مكان آمن أولًا.',
      ]),
    );
    if (this.mode === 'demo') {
      this.bannerEl.append(
        el('div', { class: 'demo-badge' }, ['● بيانات تجريبية — ليست من سيارتك']),
      );
    }
  }

  private renderHead(): void {
    this.renderBanner();
    clear(this.headEl);
    const states: Record<ConnState, string> = {
      disconnected: 'غير متصل',
      connecting: 'جارٍ الاتصال…',
      connected: this.mode === 'demo' ? 'متصل (تجريبي)' : 'متصل',
      error: 'خطأ',
    };
    this.headEl.append(
      el('h1', {}, ['فحص السيارة']),
      el('div', { class: 'conn-state' }, [
        el('span', { class: `dot ${this.conn}` }, []),
        states[this.conn],
      ]),
    );
  }

  private renderActive(): void {
    clear(this.mainEl);
    if (this.status) {
      this.mainEl.append(
        el('div', { class: `status-msg ${this.status.kind}` }, [this.status.text]),
      );
    }
    switch (this.tab) {
      case 'dash':
        this.renderDashboard();
        break;
      case 'dtc':
        this.renderDtc();
        break;
      case 'trips':
        void this.renderTrips();
        break;
      case 'settings':
        this.renderSettings();
        break;
      case 'diag':
        this.renderDiag();
        break;
    }
  }

  // ---------- العرض: اللوحة المباشرة ----------

  private renderDashboard(): void {
    const m = this.mainEl;

    if (this.conn !== 'connected') {
      m.append(
        el('div', { class: 'box' }, [
          el('h2', {}, ['الاتصال']),
          el('p', { class: 'muted' }, [
            'اتصل بقطعة OBD2 لقراءة بيانات سيارتك مباشرة، أو جرّب الوضع التجريبي دون سيارة.',
          ]),
          el('div', { class: 'btn-row' }, [
            el(
              'button',
              {
                class: 'btn',
                disabled: this.conn === 'connecting',
                onclick: () => void this.connect('real'),
              },
              ['اتصال بالسيارة (BLE)'],
            ),
          ]),
          el('div', { class: 'btn-row' }, [
            el(
              'button',
              {
                class: 'btn secondary',
                disabled: this.conn === 'connecting',
                onclick: () => void this.connect('demo'),
              },
              ['الوضع التجريبي'],
            ),
          ]),
          el('p', { class: 'muted' }, [
            'على iPhone: استخدم متصفح Bluefy (Safari لا يدعم Web Bluetooth).',
          ]),
        ]),
      );
      return;
    }

    // أزرار التحكم
    m.append(
      el('div', { class: 'btn-row' }, [
        el('button', { class: 'btn danger', onclick: () => void this.disconnect() }, [
          'قطع الاتصال',
        ]),
        this.tripId === null
          ? el('button', { class: 'btn', onclick: () => void this.startTrip() }, ['ابدأ تسجيل رحلة'])
          : el('button', { class: 'btn secondary', onclick: () => void this.stopTrip() }, [
              'أوقف التسجيل',
            ]),
      ]),
    );
    if (this.tripId !== null) {
      m.append(el('div', { class: 'note pulse' }, ['● يجري تسجيل الرحلة الآن…']));
    }

    // رقم الهيكل (مخفي جزئيًا)
    m.append(
      el('div', { class: 'box' }, [
        el('h2', {}, ['رقم الهيكل (VIN)']),
        el('div', { class: 'vin-value' }, [this.vin ? maskVin(this.vin) : '-']),
        el('p', { class: 'muted' }, ['مخفي جزئيًا لحمايتك.']),
      ]),
    );

    // البطاقات
    const cards = el('div', { class: 'cards' }, []);
    for (const def of PID_DEFS) {
      if (!this.supported.has(def.pid)) continue;
      cards.append(this.card(def.key, def.name, def.unit, def.decimals ?? 0));
    }
    cards.append(this.card('battery', BATTERY_DEF.name, BATTERY_DEF.unit, BATTERY_DEF.decimals));
    m.append(cards);

    // DPF / AdBlue: غير متاحة (لا PID قياسي)
    m.append(
      el('div', { class: 'box' }, [
        el('h2', {}, ['مرشح الجسيمات (DPF) و AdBlue']),
        el('p', { class: 'muted' }, [
          'غير متاحة: لا يوجد PID قياسي مدعوم لقراءتها. هذه القيم تتطلب أوامر خاصة بستروين لا يدعمها هذا التطبيق (للقراءة القياسية فقط).',
        ]),
      ]),
    );
  }

  private card(key: string, label: string, unit: string, decimals: number): HTMLElement {
    const r = this.readings[key];
    const stale = !r || r.value === null || isStale(r.ts, FRESH_MS);
    const sev = stale ? '' : this.severity(key, r!.value);
    const updated = r
      ? stale
        ? `آخر تحديث: ${relativeTime(r.ts)}`
        : relativeTime(r.ts)
      : 'لا يوجد تحديث بعد';
    return el('div', { class: `card ${sev} ${stale ? 'stale' : ''}`.trim() }, [
      el('div', { class: 'label' }, [label]),
      el('div', { class: 'value' }, [stale ? '-' : fmtValue(r!.value, decimals)]),
      el('div', { class: 'unit' }, [unit]),
      el('div', { class: 'updated' }, [updated]),
    ]);
  }

  private severity(key: string, value: number | null): '' | 'warn' | 'danger' {
    if (value === null) return '';
    const th = this.settings.thresholds;
    if (key === 'coolant') {
      if (value >= th.coolantDanger) return 'danger';
      if (value >= th.coolantWarn) return 'warn';
    }
    if (key === 'battery') {
      if (value <= th.voltLow || value >= th.voltHigh) return 'warn';
    }
    return '';
  }

  // ---------- العرض: الأعطال ----------

  private renderDtc(): void {
    const m = this.mainEl;
    if (this.conn !== 'connected') {
      m.append(el('div', { class: 'note' }, ['اتصل بالسيارة أولًا لقراءة الأعطال.']));
      return;
    }
    m.append(
      el('div', { class: 'btn-row' }, [
        el('button', { class: 'btn', onclick: () => void this.readAllDtcs() }, [
          'قراءة الأعطال الآن',
        ]),
      ]),
    );
    const sections: Array<[DtcMode, string]> = [
      [0x03, 'أكواد مخزنة (03)'],
      [0x07, 'أكواد معلّقة (07)'],
      [0x0a, 'أكواد دائمة (0A)'],
    ];
    for (const [mode, title] of sections) {
      const res = this.dtcResults[mode];
      const box = el('div', { class: 'box' }, [el('h2', {}, [title])]);
      if (!res) {
        box.append(el('p', { class: 'muted' }, ['لم تُقرأ بعد.']));
      } else if (res.error) {
        box.append(el('p', { class: 'muted' }, [`خطأ: ${res.error}`]));
      } else if (res.codes.length === 0) {
        box.append(el('p', { class: 'muted' }, ['لا توجد أكواد. ✓']));
      } else {
        for (const code of res.codes) {
          const desc = describeDtc(code);
          box.append(
            el('div', { class: 'dtc' }, [
              el('div', { class: 'code' }, [code]),
              desc
                ? el('div', { class: 'desc' }, [desc])
                : el('div', { class: 'unknown' }, ['كود غير معروف — يُعرض كما هو دون تفسير.']),
            ]),
          );
        }
      }
      m.append(box);
    }
  }

  // ---------- العرض: الرحلات ----------

  private selectedTrip: number | null = null;
  private chartMetric: db.SampleKey = 'rpm';

  private async renderTrips(): Promise<void> {
    const m = this.mainEl;
    const trips = await db.getTrips();
    if (this.tab !== 'trips') return; // تغيّر التبويب أثناء الجلب

    const list = el('div', { class: 'box' }, [el('h2', {}, ['الرحلات المسجّلة'])]);
    if (trips.length === 0) {
      list.append(el('p', { class: 'muted' }, ['لا توجد رحلات بعد. ابدأ التسجيل من اللوحة.']));
    } else {
      for (const t of trips) {
        list.append(
          el(
            'div',
            {
              class: `trip-item ${this.selectedTrip === t.id ? 'active' : ''}`,
              onclick: () => {
                this.selectedTrip = t.id;
                void this.renderTrips();
              },
            },
            [
              el('span', {}, [
                `${fmtDateTime(t.startTs)}${t.isDemo ? ' (تجريبي)' : ''}`,
              ]),
              el('span', { class: 'muted' }, [`${t.sampleCount} عيّنة`]),
            ],
          ),
        );
      }
      list.append(
        el('div', { class: 'btn-row' }, [
          el(
            'button',
            {
              class: 'btn danger',
              onclick: async () => {
                if (confirm('حذف كل الرحلات نهائيًا؟')) {
                  await db.clearAll();
                  this.selectedTrip = null;
                  void this.renderTrips();
                }
              },
            },
            ['حذف كل السجل'],
          ),
        ]),
      );
    }
    m.append(list);

    if (this.selectedTrip !== null) {
      await this.renderTripDetail(this.selectedTrip);
    }
  }

  private async renderTripDetail(id: number): Promise<void> {
    const samples = await db.getSamples(id);
    if (this.tab !== 'trips' || this.selectedTrip !== id) return;

    const box = el('div', { class: 'box' }, [el('h2', {}, ['تفاصيل الرحلة'])]);
    const metricKeys = db.SAMPLE_KEYS;
    const selector = el(
      'select',
      {
        onchange: (e) => {
          this.chartMetric = (e.target as HTMLSelectElement).value as db.SampleKey;
          void this.renderTrips();
        },
      },
      metricKeys.map((k) =>
        el('option', { value: k, selected: k === this.chartMetric }, [metricLabel(k)]),
      ),
    );
    box.append(el('label', { class: 'field' }, [el('span', {}, ['المقياس']), selector]));

    const canvas = el('canvas', { class: 'chart' }, []);
    box.append(canvas);

    const series: Series[] = [
      {
        label: metricLabel(this.chartMetric),
        color: CHART_COLORS[this.chartMetric] ?? '#4aa3ff',
        points: samples
          .map((s) => ({ x: s.ts, y: s.values[this.chartMetric] }))
          .filter((p): p is { x: number; y: number } => p.y !== null && p.y !== undefined),
      },
    ];

    box.append(
      el('div', { class: 'btn-row' }, [
        el('button', { class: 'btn secondary', onclick: () => void this.exportCsv(id) }, [
          'تصدير CSV',
        ]),
        el(
          'button',
          {
            class: 'btn danger',
            onclick: async () => {
              if (confirm('حذف هذه الرحلة؟')) {
                await db.deleteTrip(id);
                this.selectedTrip = null;
                void this.renderTrips();
              }
            },
          },
          ['حذف الرحلة'],
        ),
      ]),
    );
    this.mainEl.append(box);
    // الرسم بعد إضافة الـcanvas إلى DOM (كي يحصل على أبعاد)
    requestAnimationFrame(() => drawLineChart(canvas, series));
  }

  private async exportCsv(id: number): Promise<void> {
    const csv = await db.exportTripCsv(id);
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: `trip-${id}.csv` }, []);
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // ---------- العرض: الإعدادات ----------

  private renderSettings(): void {
    const m = this.mainEl;
    const s = this.settings;

    const field = (label: string, input: HTMLElement) =>
      el('label', { class: 'field' }, [el('span', {}, [label]), input]);
    const text = (value: string, id: string) =>
      el('input', { type: 'text', value, id, autocapitalize: 'off', spellcheck: false });
    const num = (value: number, id: string, step = '1') =>
      el('input', { type: 'number', value: String(value), id, step });

    const box = el('div', { class: 'box' }, [
      el('h2', {}, ['معرّفات BLE']),
      el('p', { class: 'muted' }, [
        'القيم الافتراضية للخدمة 18f0 والإشعارات 2af0 والكتابة 2af1 غير مؤكدة على قطعتك. استخدم شاشة التشخيص لاكتشاف القيم الصحيحة ثم عدّلها هنا.',
      ]),
      field('خدمة (service)', text(s.ble.service, 'ble-service')),
      field('إشعارات (notify)', text(s.ble.notify, 'ble-notify')),
      field('كتابة (write)', text(s.ble.write, 'ble-write')),
      field('مهلة الرد (مللي ثانية)', num(s.timeoutMs, 'timeout', '100')),
    ]);

    const thBox = el('div', { class: 'box' }, [
      el('h2', {}, ['حدود التنبيهات']),
      el('div', { class: 'note' }, [
        'تنبيه: هذه الحدود الافتراضية عامة وتقريبية، وليست من مواصفات ستروين الرسمية. عدّلها حسب معرفتك بسيارتك.',
      ]),
      field('تحذير حرارة المحرك (°م)', num(s.thresholds.coolantWarn, 'coolant-warn')),
      field('خطر حرارة المحرك (°م)', num(s.thresholds.coolantDanger, 'coolant-danger')),
      field('أدنى جهد بطارية (فولت)', num(s.thresholds.voltLow, 'volt-low', '0.1')),
      field('أعلى جهد بطارية (فولت)', num(s.thresholds.voltHigh, 'volt-high', '0.1')),
    ]);

    const save = el(
      'button',
      {
        class: 'btn',
        onclick: () => {
          const v = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
          this.settings = {
            ble: { service: v('ble-service'), notify: v('ble-notify'), write: v('ble-write') },
            timeoutMs: Math.max(500, Number(v('timeout')) || 5000),
            thresholds: {
              coolantWarn: Number(v('coolant-warn')),
              coolantDanger: Number(v('coolant-danger')),
              voltLow: Number(v('volt-low')),
              voltHigh: Number(v('volt-high')),
            },
          };
          saveSettings(this.settings);
          this.status = { kind: 'ok', text: 'حُفظت الإعدادات. تُطبَّق معرّفات BLE عند الاتصال التالي.' };
          this.renderActive();
        },
      },
      ['حفظ الإعدادات'],
    );

    m.append(box, thBox, save);
  }

  // ---------- العرض: التشخيص والسجل الخام ----------

  private renderDiag(): void {
    const m = this.mainEl;
    m.append(
      el('div', { class: 'box' }, [
        el('h2', {}, ['فحص خدمات BLE']),
        el('p', { class: 'muted' }, [
          'يعرض كل الخدمات والخصائص التي يستطيع المتصفح الوصول إليها على القطعة، لمساعدتك على ضبط المعرّفات في الإعدادات.',
        ]),
        el('div', { class: 'btn-row' }, [
          el('button', { class: 'btn', onclick: () => void this.runGattDiagnose() }, [
            'فحص الخدمات والخصائص',
          ]),
        ]),
        ...(this.gatt ? [this.renderGatt(this.gatt)] : []),
      ]),
    );

    const logBox = el('div', { class: 'box' }, [
      el('h2', {}, ['السجل الخام (الأوامر والردود)']),
      el('div', { class: 'btn-row' }, [
        el('button', { class: 'btn secondary', onclick: () => void this.copyRawLog() }, [
          'نسخ السجل',
        ]),
        el(
          'button',
          {
            class: 'btn secondary',
            onclick: () => {
              this.rawLog = [];
              this.elm?.clearLog();
              this.updateRawLogView();
            },
          },
          ['مسح'],
        ),
      ]),
      el('pre', { class: 'rawlog', id: 'rawlog' }, [this.rawLogText()]),
    ]);
    m.append(logBox);
  }

  private renderGatt(g: Awaited<ReturnType<WebBleTransport['diagnose']>>): HTMLElement {
    const wrap = el('div', {}, [el('p', { class: 'muted' }, [`الجهاز: ${g.deviceName}`])]);
    for (const svc of g.services) {
      const svcEl = el('div', { class: 'gatt-svc' }, [el('div', {}, [`service: ${svc.uuid}`])]);
      for (const c of svc.characteristics) {
        svcEl.append(
          el('div', { class: 'gatt-char' }, [`• ${c.uuid} [${c.properties.join(', ')}]`]),
        );
      }
      wrap.append(svcEl);
    }
    return wrap;
  }

  private rawLogText(): string {
    if (this.rawLog.length === 0) return '(السجل فارغ)';
    return this.rawLog
      .map((e) => `[${new Date(e.ts).toLocaleTimeString()}] ${e.dir.toUpperCase()}: ${e.text}`)
      .join('\n');
  }

  private updateRawLogView(): void {
    const pre = document.getElementById('rawlog');
    if (pre) {
      pre.textContent = this.rawLogText();
      pre.scrollTop = pre.scrollHeight;
    }
  }

  private async copyRawLog(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.rawLogText());
      this.status = { kind: 'ok', text: 'نُسخ السجل.' };
    } catch {
      this.status = { kind: 'error', text: 'تعذّر النسخ. انسخه يدويًا من الصندوق.' };
    }
    this.renderActive();
  }
}

function metricLabel(k: db.SampleKey): string {
  if (k === 'battery') return BATTERY_DEF.name;
  return PID_BY_KEY[k]?.name ?? k;
}

function msg(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
