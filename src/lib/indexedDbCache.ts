const DB_NAME = 'fbc_persistent_store';
const DB_VERSION = 1;
const STORE_NAME = 'collections';

export interface IndexedDbCollectionRecord<T> {
  name: string;
  items: T[];
  updatedAt?: string;
  lastFullSyncAt?: string;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'name' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

export async function idbGetCollectionRecord<T>(
  collectionName: string
): Promise<IndexedDbCollectionRecord<T> | null> {
  const db = await openCacheDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(collectionName);
      req.onsuccess = () => {
        const record = req.result as
          | {
              name: string;
              items?: unknown;
              updatedAt?: string;
              lastFullSyncAt?: string;
            }
          | undefined;
        if (record && Array.isArray(record.items)) {
          resolve({
            name: record.name,
            items: record.items as T[],
            updatedAt: record.updatedAt,
            lastFullSyncAt: record.lastFullSyncAt,
          });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function idbGetCollection<T>(collectionName: string): Promise<T[] | null> {
  const record = await idbGetCollectionRecord<T>(collectionName);
  return record ? record.items : null;
}

export async function idbSetCollection<T>(
  collectionName: string,
  items: T[],
  meta?: { lastFullSyncAt?: string; preserveTimestamps?: boolean }
): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;

  const existing = await idbGetCollectionRecord<T>(collectionName);
  const nowIso = new Date().toISOString();

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put({
        name: collectionName,
        items: Array.isArray(items) ? items : [],
        updatedAt: meta?.preserveTimestamps
          ? existing?.updatedAt || nowIso
          : nowIso,
        lastFullSyncAt:
          meta?.lastFullSyncAt || existing?.lastFullSyncAt || nowIso,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function idbUpsertItems<T extends { id: string }>(
  collectionName: string,
  incomingItems: T[]
): Promise<void> {
  if (!incomingItems || incomingItems.length === 0) return;
  const existing = await idbGetCollectionRecord<T>(collectionName);
  if (!existing) return;

  const map = new Map<string, T>();
  for (const item of existing.items) {
    if (item?.id) map.set(item.id, item);
  }
  for (const item of incomingItems) {
    if (item?.id) map.set(item.id, item);
  }
  await idbSetCollection(collectionName, Array.from(map.values()), {
    preserveTimestamps: true,
    lastFullSyncAt: existing.lastFullSyncAt,
  });
}

export async function idbRemoveItem<T extends { id: string }>(
  collectionName: string,
  id: string
): Promise<void> {
  if (!id) return;
  const existing = await idbGetCollectionRecord<T>(collectionName);
  if (!existing) return;

  const filtered = existing.items.filter((item) => item?.id !== id);
  await idbSetCollection(collectionName, filtered, {
    preserveTimestamps: true,
    lastFullSyncAt: existing.lastFullSyncAt,
  });
}
