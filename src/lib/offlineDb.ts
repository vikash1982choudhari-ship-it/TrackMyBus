import type { OfflineAttendanceQueueItem, Route, Stop, Student } from '../types/models.ts';

/**
 * IndexedDB Offline Storage for TrackMyBus
 * Stores:
 *  - qr_queue: Offline QR attendance events with idempotency keys
 *  - route_cache: Cached routes, stops, and student roster for offline operation
 *  - sync_ledger: Already-synced idempotency keys to guarantee zero duplicate replays
 */

const DB_NAME = 'trackmybus_offline_v1';
const DB_VERSION = 1;
const STORE_QR_QUEUE = 'qr_queue';
const STORE_ROUTE_CACHE = 'route_cache';
const STORE_SYNC_LEDGER = 'sync_ledger';

export interface CachedRouteSnapshot {
  key: string;
  tripId: string;
  updatedAt: string;
  routes: Route[];
  stops: Stop[];
  students: Pick<Student, 'id' | 'fullName' | 'grade' | 'section' | 'busId' | 'pickupStopId' | 'dropStopId'>[];
}

export function makeQrIdempotencyKey(params: {
  tripId: string;
  tokenCode: string;
  stage: string;
  stopId: string;
  queuedAt?: string;
}): string {
  const day = (params.queuedAt || new Date().toISOString()).slice(0, 10);
  const clean = (v: string) => v.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  return `qr_${day}_${clean(params.tripId)}_${clean(params.stage)}_${clean(params.stopId)}_${clean(params.tokenCode)}`;
}

function isIdbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isIdbAvailable()) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_QR_QUEUE)) {
        db.createObjectStore(STORE_QR_QUEUE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_ROUTE_CACHE)) {
        db.createObjectStore(STORE_ROUTE_CACHE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_SYNC_LEDGER)) {
        db.createObjectStore(STORE_SYNC_LEDGER, { keyPath: 'idempotencyKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

export async function enqueueOfflineQr(item: OfflineAttendanceQueueItem): Promise<void> {
  if (!isIdbAvailable()) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_QR_QUEUE, 'readwrite');
    tx.objectStore(STORE_QR_QUEUE).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function getOfflineQrQueue(): Promise<OfflineAttendanceQueueItem[]> {
  if (!isIdbAvailable()) return [];
  const db = await openOfflineDb();
  const rows = await new Promise<OfflineAttendanceQueueItem[]>((resolve, reject) => {
    const tx = db.transaction(STORE_QR_QUEUE, 'readonly');
    const req = tx.objectStore(STORE_QR_QUEUE).getAll();
    req.onsuccess = () => resolve((req.result as OfflineAttendanceQueueItem[]) || []);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return rows.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
}

export async function removeOfflineQr(id: string): Promise<void> {
  if (!isIdbAvailable()) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_QR_QUEUE, 'readwrite');
    tx.objectStore(STORE_QR_QUEUE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function isIdempotencyKeySyncedLocally(idempotencyKey: string): Promise<boolean> {
  if (!isIdbAvailable()) return false;
  const db = await openOfflineDb();
  const found = await new Promise<boolean>((resolve) => {
    const tx = db.transaction(STORE_SYNC_LEDGER, 'readonly');
    const req = tx.objectStore(STORE_SYNC_LEDGER).get(idempotencyKey);
    req.onsuccess = () => resolve(Boolean(req.result));
    req.onerror = () => resolve(false);
  });
  db.close();
  return found;
}

export async function markIdempotencyKeySyncedLocally(idempotencyKey: string): Promise<void> {
  if (!isIdbAvailable()) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_SYNC_LEDGER, 'readwrite');
    tx.objectStore(STORE_SYNC_LEDGER).put({
      idempotencyKey,
      syncedAt: new Date().toISOString(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function saveRouteSnapshot(snapshot: CachedRouteSnapshot): Promise<void> {
  if (!isIdbAvailable()) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_ROUTE_CACHE, 'readwrite');
    tx.objectStore(STORE_ROUTE_CACHE).put(snapshot);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function loadRouteSnapshot(key: string): Promise<CachedRouteSnapshot | null> {
  if (!isIdbAvailable()) return null;
  const db = await openOfflineDb();
  const row = await new Promise<CachedRouteSnapshot | null>((resolve) => {
    const tx = db.transaction(STORE_ROUTE_CACHE, 'readonly');
    const req = tx.objectStore(STORE_ROUTE_CACHE).get(key);
    req.onsuccess = () => resolve((req.result as CachedRouteSnapshot) || null);
    req.onerror = () => resolve(null);
  });
  db.close();
  return row;
}
