// تخزين الرحلات في IndexedDB. مخزنان: بيانات الرحلة (trips) والعيّنات (samples).
// كل البيانات محلية على الهاتف ولا تغادره.

export interface TripMeta {
  id: number;
  startTs: number;
  endTs: number | null;
  isDemo: boolean;
  sampleCount: number;
}

/** مفاتيح القيم المسجّلة في كل عيّنة (نفس مفاتيح الـPIDs + البطارية). */
export const SAMPLE_KEYS = ['rpm', 'speed', 'coolant', 'load', 'iat', 'map', 'battery'] as const;
export type SampleKey = (typeof SAMPLE_KEYS)[number];

export interface Sample {
  ts: number;
  values: Partial<Record<SampleKey, number | null>>;
}

const DB_NAME = 'carcheck';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('trips')) {
        db.createObjectStore('trips', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('samples')) {
        const s = db.createObjectStore('samples', { keyPath: 'id', autoIncrement: true });
        s.createIndex('tripId', 'tripId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(
  store: string | string[],
  mode: IDBTransactionMode,
  fn: (t: IDBTransaction) => Promise<T> | T,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        let result: T;
        Promise.resolve(fn(t))
          .then((r) => {
            result = r;
          })
          .catch(reject);
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

function reqAsPromise<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export async function startTrip(isDemo: boolean): Promise<number> {
  return tx('trips', 'readwrite', (t) => {
    const store = t.objectStore('trips');
    const req = store.add({ startTs: Date.now(), endTs: null, isDemo, sampleCount: 0 });
    return reqAsPromise(req) as Promise<IDBValidKey>;
  }).then((k) => Number(k));
}

export async function endTrip(tripId: number): Promise<void> {
  await tx('trips', 'readwrite', async (t) => {
    const store = t.objectStore('trips');
    const trip = await reqAsPromise<TripMeta | undefined>(store.get(tripId));
    if (trip) {
      trip.endTs = Date.now();
      store.put(trip);
    }
  });
}

export async function addSample(tripId: number, sample: Sample): Promise<void> {
  await tx(['samples', 'trips'], 'readwrite', async (t) => {
    t.objectStore('samples').add({ tripId, ...sample });
    const trips = t.objectStore('trips');
    const trip = await reqAsPromise<TripMeta | undefined>(trips.get(tripId));
    if (trip) {
      trip.sampleCount += 1;
      trips.put(trip);
    }
  });
}

export async function getTrips(): Promise<TripMeta[]> {
  return tx('trips', 'readonly', (t) =>
    reqAsPromise<TripMeta[]>(t.objectStore('trips').getAll()),
  ).then((list) => list.sort((a, b) => b.startTs - a.startTs));
}

export async function getSamples(tripId: number): Promise<Sample[]> {
  return tx('samples', 'readonly', (t) => {
    const idx = t.objectStore('samples').index('tripId');
    return reqAsPromise<Array<Sample & { id: number }>>(idx.getAll(IDBKeyRange.only(tripId)));
  }).then((rows) => rows.sort((a, b) => a.ts - b.ts).map((r) => ({ ts: r.ts, values: r.values })));
}

export async function deleteTrip(tripId: number): Promise<void> {
  await tx(['samples', 'trips'], 'readwrite', async (t) => {
    t.objectStore('trips').delete(tripId);
    const idx = t.objectStore('samples').index('tripId');
    const keys = await reqAsPromise<IDBValidKey[]>(idx.getAllKeys(IDBKeyRange.only(tripId)));
    const store = t.objectStore('samples');
    for (const k of keys) store.delete(k);
  });
}

export async function clearAll(): Promise<void> {
  await tx(['samples', 'trips'], 'readwrite', (t) => {
    t.objectStore('trips').clear();
    t.objectStore('samples').clear();
  });
}

/** يصدّر رحلة بصيغة CSV (الوقت + كل القيم). */
export async function exportTripCsv(tripId: number): Promise<string> {
  const samples = await getSamples(tripId);
  const header = ['timestamp_iso', 'epoch_ms', ...SAMPLE_KEYS];
  const lines = [header.join(',')];
  for (const s of samples) {
    const row = [new Date(s.ts).toISOString(), String(s.ts)];
    for (const k of SAMPLE_KEYS) {
      const v = s.values[k];
      row.push(v === null || v === undefined ? '' : String(v));
    }
    lines.push(row.join(','));
  }
  return lines.join('\n');
}
