import {
  db,
  collection,
  onSnapshot,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  setDoc,
  deleteDoc,
  writeBatch,
  query,
  where,
  type QueryConstraint,
} from './firebase';
import {
  idbGetCollection,
  idbGetCollectionRecord,
  idbRemoveItem,
  idbSetCollection,
  idbUpsertItems,
} from './indexedDbCache';
import {
  OperationType,
  handleFirestoreError,
  isPermissionDeniedError,
  isQuotaExceededError,
  logFirestoreError,
} from '../utils/firestoreErrorHandler';

export interface SubscribeCollectionOptions {
  constraints?: QueryConstraint[];
  skipSeedOnEmpty?: boolean;
  idbKey?: string;
  mode?: 'realtime' | 'ttl' | 'delta';
  ttlMs?: number;
  deltaField?: string;
  deltaFieldMinValue?: string;
  minSyncIntervalMs?: number;
  fullSyncIntervalMs?: number;
  forceRefresh?: boolean;
  cacheOnly?: boolean;
}

const registeredCacheKeysByCollection = new Map<string, Set<string>>();

function registerCollectionCacheKey(collectionName: string, cacheKey: string) {
  let set = registeredCacheKeysByCollection.get(collectionName);
  if (!set) {
    set = new Set<string>();
    registeredCacheKeysByCollection.set(collectionName, set);
  }
  set.add(cacheKey);
}

function getRegisteredCacheKeys(collectionName: string): string[] {
  const keys = new Set<string>([collectionName]);
  const registered = registeredCacheKeysByCollection.get(collectionName);
  if (registered) {
    registered.forEach((k) => keys.add(k));
  }
  return Array.from(keys);
}

export function getDateCutoffYYYYMMDD(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export function getDateCutoffISO(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * 86_400_000).toISOString();
}

const getStorageKey = (colName: string) => {
  if (colName === 'ctoRequests') return 'fbc_cto_requests';
  if (colName === 'ctoAdjustments') return 'fbc_cto_adjustments';
  return `fbc_${colName}`;
};

const getDeletedKey = (colName: string) => `fbc_deleted_${colName}`;

// Keep browser localStorage well below the ~5MB origin quota so critical session keys never fail.
const MAX_COLLECTION_CACHE_CHARS = 350_000;
const EVICTABLE_CACHE_KEYS = [
  'fbc_summaries',
  'fbc_punches',
  'fbc_stockMovements',
  'fbc_activityLogs',
  'fbc_activity_logs',
  'fbc_warehouseItems',
  'fbc_storeTickets',
  'fbc_stockTransfers',
  'fbc_emailedAlerts',
];

function evictBulkyCaches(preserveKey?: string) {
  for (const key of EVICTABLE_CACHE_KEYS) {
    if (key === preserveKey) continue;
    try {
      localStorage.removeItem(key);
    } catch {
      // Ignore storage access errors
    }
  }
}

export function safeLocalStorageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeLocalStorageSet(
  key: string,
  value: string,
  options?: { essential?: boolean }
): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    // Quota exceeded or storage unavailable: free bulky caches and retry if essential or small enough
    evictBulkyCaches(key);
    if (options?.essential || value.length <= MAX_COLLECTION_CACHE_CHARS) {
      try {
        localStorage.setItem(key, value);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

function sanitizeItemsForCache<T>(collectionName: string, items: T[]): unknown[] {
  if (collectionName !== 'storeTickets') return items;
  // Strip base64 photo blobs from localStorage cache; live images come directly from Firestore.
  return (items as Array<Record<string, any>>).map((ticket) => {
    if (!Array.isArray(ticket?.attachments) || ticket.attachments.length === 0) {
      return ticket;
    }
    return {
      ...ticket,
      attachments: ticket.attachments.map((att: Record<string, any>) => ({
        ...att,
        dataUrl: '',
      })),
    };
  });
}

export function safeCacheCollectionItems<T>(collectionName: string, items: T[]): void {
  const storageKey = getStorageKey(collectionName);
  // Always persist the full unstripped dataset to IndexedDB (preserving existing sync metadata).
  void idbSetCollection(collectionName, items, { preserveTimestamps: true });

  try {
    const payload = sanitizeItemsForCache(collectionName, items);
    const serialized = JSON.stringify(payload);
    if (serialized.length > MAX_COLLECTION_CACHE_CHARS) {
      try {
        localStorage.removeItem(storageKey);
      } catch {
        // Ignore
      }
      return;
    }
    safeLocalStorageSet(storageKey, serialized);
  } catch {
    // Never treat optional localStorage caching failure as a fatal error
  }
}

// Prune any legacy oversized collection caches on startup to free browser quota
try {
  if (typeof window !== 'undefined' && window.localStorage) {
    for (const key of EVICTABLE_CACHE_KEYS) {
      const existingVal = window.localStorage.getItem(key);
      if (existingVal && existingVal.length > MAX_COLLECTION_CACHE_CHARS) {
        window.localStorage.removeItem(key);
      }
    }
  }
} catch {
  // Ignore storage access errors
}

// Track whether Firestore daily quota limit was encountered in this session
let firestoreQuotaExceededState = false;
const quotaListeners = new Set<(exceeded: boolean) => void>();

function notifyFirestoreQuotaStatus(exceeded: boolean) {
  if (firestoreQuotaExceededState === exceeded) return;
  firestoreQuotaExceededState = exceeded;
  for (const listener of quotaListeners) {
    try {
      listener(exceeded);
    } catch {
      // Ignore listener error
    }
  }
}

export function subscribeFirestoreQuotaStatus(
  listener: (exceeded: boolean) => void
): () => void {
  quotaListeners.add(listener);
  listener(firestoreQuotaExceededState);
  return () => {
    quotaListeners.delete(listener);
  };
}

let cloudInitializedCache: boolean | null = null;
let cloudInitCheckPromise: Promise<boolean> | null = null;
let cloudMarkWritten = false;

async function isCloudInitialized(): Promise<boolean> {
  if (cloudInitializedCache === true) return true;
  try {
    if (localStorage.getItem('fbc_cloud_initialized') === 'true') {
      cloudInitializedCache = true;
      cloudMarkWritten = true;
      return true;
    }
  } catch {
    // Ignore
  }
  if (cloudInitCheckPromise) return cloudInitCheckPromise;
  cloudInitCheckPromise = (async () => {
    try {
      const metaSnap = await getDoc(doc(db, '_metadata', 'initialized'));
      if (metaSnap.exists()) {
        cloudInitializedCache = true;
        cloudMarkWritten = true;
        safeLocalStorageSet('fbc_cloud_initialized', 'true', { essential: true });
        return true;
      }
    } catch (e) {
      console.error('Error checking cloud initialized status:', e);
    }
    return false;
  })();
  const res = await cloudInitCheckPromise;
  cloudInitCheckPromise = null;
  return res;
}

async function markCloudInitialized() {
  cloudInitializedCache = true;
  safeLocalStorageSet('fbc_cloud_initialized', 'true', { essential: true });
  if (cloudMarkWritten) return;
  cloudMarkWritten = true;
  try {
    await setDoc(
      doc(db, '_metadata', 'initialized'),
      { initialized: true, timestamp: new Date().toISOString() },
      { merge: true }
    );
  } catch (e) {
    cloudMarkWritten = false;
    console.error('Error marking cloud initialized:', e);
  }
}

export function sortItemsByCollection<T extends { id: string }>(
  colName: string,
  items: T[]
): T[] {
  return [...items].sort((a: any, b: any) => {
    if (colName === 'activityLogs' || colName === 'ctoAdjustments') {
      const timeA = new Date(a.timestamp || 0).getTime();
      const timeB = new Date(b.timestamp || 0).getTime();
      return timeB - timeA;
    }
    if (colName === 'disputes' || colName === 'ctoRequests') {
      const timeA = new Date(a.submittedAt || a.date || 0).getTime();
      const timeB = new Date(b.submittedAt || b.date || 0).getTime();
      return timeB - timeA;
    }
    if (colName === 'summaries') {
      return (b.date || '').localeCompare(a.date || '');
    }
    if (colName === 'users') {
      return (a.name || '').localeCompare(b.name || '');
    }
    if (colName === 'stockMovements') {
      const timeA = new Date(a.timestamp || a.date || 0).getTime();
      const timeB = new Date(b.timestamp || b.date || 0).getTime();
      return timeB - timeA;
    }
    if (colName === 'stockTransfers' || colName === 'storeTickets') {
      const timeA = new Date(a.createdAt || a.date || 0).getTime();
      const timeB = new Date(b.createdAt || b.date || 0).getTime();
      return timeB - timeA;
    }
    if (colName === 'warehouseCategories') {
      const orderA = typeof a.sortOrder === 'number' ? a.sortOrder : 9999;
      const orderB = typeof b.sortOrder === 'number' ? b.sortOrder : 9999;
      if (orderA !== orderB) return orderA - orderB;
      return (a.name || '').localeCompare(b.name || '');
    }
    if (colName === 'warehouseItems') {
      const branchCmp = (a.branchName || '').localeCompare(b.branchName || '');
      if (branchCmp !== 0) return branchCmp;
      const catCmp = (a.category || '').localeCompare(b.category || '');
      if (catCmp !== 0) return catCmp;
      return (a.description || '').localeCompare(b.description || '');
    }
    return 0;
  });
}

export async function isWarehouseCatalogSeeded(): Promise<boolean> {
  try {
    if (localStorage.getItem('fbc_warehouse_catalog_seeded_v1') === 'true') {
      return true;
    }
    const metaSnap = await getDoc(doc(db, '_metadata', 'warehouseCatalogSeededV1'));
    if (metaSnap.exists()) {
      safeLocalStorageSet('fbc_warehouse_catalog_seeded_v1', 'true', { essential: true });
      return true;
    }
  } catch (e) {
    console.error('Error checking warehouse catalog seeded status:', e);
  }
  return false;
}

export async function markWarehouseCatalogSeeded(): Promise<void> {
  try {
    safeLocalStorageSet('fbc_warehouse_catalog_seeded_v1', 'true', { essential: true });
    await setDoc(
      doc(db, '_metadata', 'warehouseCatalogSeededV1'),
      { seeded: true, timestamp: new Date().toISOString() },
      { merge: true }
    );
  } catch (e) {
    console.error('Error marking warehouse catalog seeded:', e);
  }
}

export function getDeletedIds(colName: string): Set<string> {
  try {
    const raw = localStorage.getItem(getDeletedKey(colName));
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return new Set(arr);
    }
  } catch {
    // Ignore storage read error
  }
  return new Set();
}

export function recordDeletedId(colName: string, id: string) {
  const deletedSet = getDeletedIds(colName);
  deletedSet.add(id);
  safeLocalStorageSet(getDeletedKey(colName), JSON.stringify(Array.from(deletedSet)), {
    essential: true,
  });
}

export function unmarkDeletedId(colName: string, id: string) {
  const deletedSet = getDeletedIds(colName);
  if (deletedSet.has(id)) {
    deletedSet.delete(id);
    safeLocalStorageSet(getDeletedKey(colName), JSON.stringify(Array.from(deletedSet)), {
      essential: true,
    });
  }
}

export function unmarkDeletedIds(colName: string, ids: string[]) {
  const deletedSet = getDeletedIds(colName);
  let changed = false;
  for (const id of ids) {
    if (deletedSet.has(id)) {
      deletedSet.delete(id);
      changed = true;
    }
  }
  if (changed) {
    safeLocalStorageSet(getDeletedKey(colName), JSON.stringify(Array.from(deletedSet)), {
      essential: true,
    });
  }
}

function loadLocalStorageFallback<T extends { id: string }>(
  collectionName: string,
  storageKey: string,
  deletedSet: Set<string>
): T[] | null {
  try {
    const cached = localStorage.getItem(storageKey);
    if (!cached) return null;
    const parsed = JSON.parse(cached);
    if (Array.isArray(parsed) && parsed.length > 0) {
      const filtered = parsed.filter((item) => !deletedSet.has(item.id));
      return sortItemsByCollection(collectionName, filtered);
    }
  } catch (e) {
    console.error(`Failed loading fallback cache for ${storageKey}`, e);
  }
  return null;
}

export async function refreshCollectionOnce<T extends { id: string }>(
  collectionName: string,
  options?: Pick<SubscribeCollectionOptions, 'constraints' | 'idbKey'>
): Promise<T[]> {
  const colRef = collection(db, collectionName);
  const hasQueryConstraints = Boolean(options?.constraints && options.constraints.length > 0);
  const idbCacheKey = options?.idbKey || collectionName;
  registerCollectionCacheKey(collectionName, idbCacheKey);
  const targetRef = hasQueryConstraints ? query(colRef, ...options!.constraints!) : colRef;
  const deletedSet = getDeletedIds(collectionName);

  try {
    let snap;
    try {
      snap = await getDocsFromServer(targetRef);
    } catch {
      snap = await getDocs(targetRef);
    }
    notifyFirestoreQuotaStatus(false);

    const items: T[] = snap.docs
      .map((docSnap) => ({ ...(docSnap.data() as Record<string, any>), id: docSnap.id } as T))
      .filter((item) => !deletedSet.has(item.id));
    const sorted = sortItemsByCollection(collectionName, items);

    if (hasQueryConstraints) {
      await idbSetCollection(idbCacheKey, sorted, {
        lastFullSyncAt: new Date().toISOString(),
      });
    } else {
      await idbSetCollection(idbCacheKey, sorted, {
        lastFullSyncAt: new Date().toISOString(),
      });
      safeCacheCollectionItems(collectionName, sorted);
    }
    return sorted;
  } catch (error) {
    logFirestoreError(error, OperationType.GET, collectionName);
    if (isQuotaExceededError(error)) {
      notifyFirestoreQuotaStatus(true);
    }
    if (isPermissionDeniedError(error)) {
      handleFirestoreError(error, OperationType.GET, collectionName);
    }
    const idbCached =
      (await idbGetCollection<T>(idbCacheKey)) ||
      (idbCacheKey !== collectionName ? await idbGetCollection<T>(collectionName) : null);
    if (idbCached) {
      return sortItemsByCollection(
        collectionName,
        idbCached.filter((item) => !deletedSet.has(item.id))
      );
    }
    return [];
  }
}

export function subscribeCollection<T extends { id: string }>(
  collectionName: string,
  initialData: T[],
  onUpdate: (data: T[]) => void,
  options?: SubscribeCollectionOptions
) {
  const colRef = collection(db, collectionName);
  const baseConstraints = options?.constraints || [];
  const hasQueryConstraints = baseConstraints.length > 0 || Boolean(options?.deltaFieldMinValue);
  const skipSeedOnEmpty = options?.skipSeedOnEmpty ?? hasQueryConstraints;
  const idbCacheKey = options?.idbKey || collectionName;
  registerCollectionCacheKey(collectionName, idbCacheKey);

  const storageKey = getStorageKey(collectionName);
  const seededKey = `fbc_seeded_${collectionName}`;
  const mode = options?.mode || 'realtime';

  let cancelled = false;
  let receivedLiveCloudSnapshot = false;
  let hydratedFromIdb = false;

  // Non-realtime quota-saving modes ('ttl', 'delta', or cacheOnly)
  if (options?.cacheOnly || mode === 'ttl' || mode === 'delta') {
    (async () => {
      const deletedSet = getDeletedIds(collectionName);
      const record = await idbGetCollectionRecord<T>(idbCacheKey);
      if (cancelled) return;

      let cachedItems: T[] = [];
      if (record && record.items.length > 0) {
        cachedItems = sortItemsByCollection(
          collectionName,
          record.items.filter((item) => !deletedSet.has(item.id))
        );
        if (cachedItems.length > 0) {
          hydratedFromIdb = true;
          onUpdate(cachedItems);
        }
      } else if (!hasQueryConstraints) {
        const lsItems = loadLocalStorageFallback<T>(collectionName, storageKey, deletedSet);
        if (lsItems && lsItems.length > 0) {
          cachedItems = lsItems;
          hydratedFromIdb = true;
          onUpdate(lsItems);
        }
      }

      if (options?.cacheOnly) {
        return;
      }

      const nowMs = Date.now();
      const lastSyncMs = record?.updatedAt ? new Date(record.updatedAt).getTime() : 0;
      const hasValidCache = Boolean(record && lastSyncMs > 0);

      if (mode === 'ttl' && !options?.forceRefresh && hasValidCache) {
        const ttlMs = options?.ttlMs ?? 5 * 60_000;
        if (nowMs - lastSyncMs < ttlMs) {
          return;
        }
      }

      if (mode === 'delta' && !options?.forceRefresh && hasValidCache) {
        const minIntervalMs = options?.minSyncIntervalMs ?? 3 * 60_000;
        if (nowMs - lastSyncMs < minIntervalMs) {
          return;
        }
      }

      try {
        const deltaField = options?.deltaField;
        const minBound = options?.deltaFieldMinValue;
        const lastFullMs = record?.lastFullSyncAt
          ? new Date(record.lastFullSyncAt).getTime()
          : 0;
        const fullSyncIntervalMs = options?.fullSyncIntervalMs ?? 24 * 3600_000;

        let maxCursor = '';
        if (mode === 'delta' && deltaField && record && record.items.length > 0) {
          for (const item of record.items as Array<Record<string, any>>) {
            const val = item?.[deltaField];
            if (typeof val === 'string' && val > maxCursor) {
              maxCursor = val;
            }
          }
          if (minBound && minBound > maxCursor) {
            maxCursor = minBound;
          }
        }

        const canUseDelta =
          mode === 'delta' &&
          Boolean(deltaField) &&
          Boolean(maxCursor) &&
          !options?.forceRefresh &&
          hasValidCache &&
          lastFullMs > 0 &&
          nowMs - lastFullMs < fullSyncIntervalMs;

        if (canUseDelta && deltaField) {
          const deltaQuery = query(
            colRef,
            ...baseConstraints,
            where(deltaField, '>', maxCursor)
          );
          const deltaSnap = await getDocs(deltaQuery);
          if (cancelled) return;
          if (!deltaSnap.metadata.fromCache) {
            notifyFirestoreQuotaStatus(false);
          }

          const mergedMap = new Map<string, T>();
          for (const existingItem of cachedItems) {
            if (minBound) {
              const itemVal = String((existingItem as any)?.[deltaField] || '');
              if (itemVal && itemVal < minBound) continue;
            }
            mergedMap.set(existingItem.id, existingItem);
          }
          deltaSnap.docs.forEach((docSnap) => {
            if (!deletedSet.has(docSnap.id)) {
              mergedMap.set(docSnap.id, {
                ...(docSnap.data() as Record<string, any>),
                id: docSnap.id,
              } as T);
            }
          });

          const mergedSorted = sortItemsByCollection(
            collectionName,
            Array.from(mergedMap.values())
          );
          await idbSetCollection(idbCacheKey, mergedSorted, {
            lastFullSyncAt: record?.lastFullSyncAt,
          });
          if (!hasQueryConstraints) {
            safeCacheCollectionItems(collectionName, mergedSorted);
          }
          if (!deltaSnap.empty || mergedSorted.length !== cachedItems.length) {
            onUpdate(mergedSorted);
          }
          return;
        }

        // Full window fetch (initial load, TTL expiry, 24h reconcile, or manual forceRefresh)
        const fullConstraints = [...baseConstraints];
        if (deltaField && minBound) {
          fullConstraints.push(where(deltaField, '>=', minBound));
        }
        const fullTarget =
          fullConstraints.length > 0 ? query(colRef, ...fullConstraints) : colRef;

        let snapshot;
        if (options?.forceRefresh) {
          try {
            snapshot = await getDocsFromServer(fullTarget);
          } catch {
            snapshot = await getDocs(fullTarget);
          }
        } else {
          snapshot = await getDocs(fullTarget);
        }
        if (cancelled) return;

        if (!snapshot.metadata.fromCache) {
          notifyFirestoreQuotaStatus(false);
        }

        if (snapshot.empty) {
          if (skipSeedOnEmpty) {
            if (snapshot.metadata.fromCache && hydratedFromIdb) {
              return;
            }
            await idbSetCollection(idbCacheKey, [], {
              lastFullSyncAt: new Date().toISOString(),
            });
            onUpdate([]);
            return;
          }

          let isSeededLocally: string | null = null;
          try {
            isSeededLocally = localStorage.getItem(seededKey);
          } catch {
            // Ignore
          }
          const isSeededInCloud = await isCloudInitialized();
          if (cancelled) return;

          if (isSeededLocally || isSeededInCloud) {
            if (snapshot.metadata.fromCache && hydratedFromIdb) {
              return;
            }
            await idbSetCollection(idbCacheKey, [], {
              lastFullSyncAt: new Date().toISOString(),
            });
            if (!hasQueryConstraints) safeCacheCollectionItems(collectionName, []);
            onUpdate([]);
            return;
          }

          if (cachedItems.length > 0) {
            safeLocalStorageSet(seededKey, 'true', { essential: true });
            await markCloudInitialized();
            await saveDocuments(collectionName, cachedItems);
            return;
          }

          const validInitial = initialData.filter((item) => !deletedSet.has(item.id));
          const sortedInitial = sortItemsByCollection(collectionName, validInitial);
          safeLocalStorageSet(seededKey, 'true', { essential: true });
          await markCloudInitialized();
          if (sortedInitial.length > 0) {
            await saveDocuments(collectionName, sortedInitial);
          }
          await idbSetCollection(idbCacheKey, sortedInitial, {
            lastFullSyncAt: new Date().toISOString(),
          });
          if (!hasQueryConstraints) safeCacheCollectionItems(collectionName, sortedInitial);
          onUpdate(sortedInitial);
          return;
        }

        const items: T[] = snapshot.docs
          .map((docSnap) => ({ ...(docSnap.data() as Record<string, any>), id: docSnap.id } as T))
          .filter((item) => !deletedSet.has(item.id));
        const sortedItems = sortItemsByCollection(collectionName, items);

        if (!hasQueryConstraints) {
          safeLocalStorageSet(seededKey, 'true', { essential: true });
          safeCacheCollectionItems(collectionName, sortedItems);
        }
        await idbSetCollection(idbCacheKey, sortedItems, {
          lastFullSyncAt: new Date().toISOString(),
        });
        onUpdate(sortedItems);
      } catch (error: unknown) {
        if (cancelled) return;
        logFirestoreError(error, OperationType.GET, collectionName);
        if (isQuotaExceededError(error)) {
          notifyFirestoreQuotaStatus(true);
        }

        if (!hydratedFromIdb) {
          const validInitial = initialData.filter((item) => !deletedSet.has(item.id));
          if (validInitial.length > 0) {
            onUpdate(sortItemsByCollection(collectionName, validInitial));
          }
        }

        if (isPermissionDeniedError(error)) {
          handleFirestoreError(error, OperationType.GET, collectionName);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }

  // Real-time onSnapshot mode (reserved for small interactive queues)
  const targetRef =
    baseConstraints.length > 0 ? query(colRef, ...baseConstraints) : colRef;

  // Immediately hydrate from persistent IndexedDB cache while waiting for Firestore
  void idbGetCollection<T>(idbCacheKey).then((cachedItems) => {
    if (cancelled || receivedLiveCloudSnapshot || !cachedItems || cachedItems.length === 0) {
      return;
    }
    const deletedSet = getDeletedIds(collectionName);
    const filtered = cachedItems.filter((item) => !deletedSet.has(item.id));
    if (filtered.length > 0) {
      hydratedFromIdb = true;
      onUpdate(sortItemsByCollection(collectionName, filtered));
    }
  });

  const unsubSnapshot = onSnapshot(
    targetRef,
    async (snapshot) => {
      const deletedSet = getDeletedIds(collectionName);

      if (snapshot.empty) {
        if (skipSeedOnEmpty) {
          if (snapshot.metadata.fromCache && hydratedFromIdb) {
            return;
          }
          receivedLiveCloudSnapshot = true;
          void idbSetCollection(idbCacheKey, [], {
            lastFullSyncAt: new Date().toISOString(),
          });
          onUpdate([]);
          return;
        }

        let isSeededLocally: string | null = null;
        try {
          isSeededLocally = localStorage.getItem(seededKey);
        } catch (e) {
          console.error(`Failed reading ${seededKey}`, e);
        }
        const isSeededInCloud = await isCloudInitialized();

        if (isSeededLocally || isSeededInCloud) {
          if (snapshot.metadata.fromCache && hydratedFromIdb) {
            return;
          }
          receivedLiveCloudSnapshot = true;
          safeCacheCollectionItems(collectionName, []);
          onUpdate([]);
          return;
        }

        const idbCached = await idbGetCollection<T>(collectionName);
        if (idbCached && idbCached.length > 0) {
          const filtered = idbCached.filter((item) => !deletedSet.has(item.id));
          const sorted = sortItemsByCollection(collectionName, filtered);
          receivedLiveCloudSnapshot = true;
          safeLocalStorageSet(seededKey, 'true', { essential: true });
          await markCloudInitialized();
          onUpdate(sorted);
          await saveDocuments(collectionName, sorted);
          return;
        }

        const lsFallback = loadLocalStorageFallback<T>(collectionName, storageKey, deletedSet);
        if (lsFallback && lsFallback.length > 0) {
          receivedLiveCloudSnapshot = true;
          safeLocalStorageSet(seededKey, 'true', { essential: true });
          await markCloudInitialized();
          onUpdate(lsFallback);
          await saveDocuments(collectionName, lsFallback);
          return;
        }

        const validInitial = initialData.filter((item) => !deletedSet.has(item.id));
        const sortedInitial = sortItemsByCollection(collectionName, validInitial);
        receivedLiveCloudSnapshot = true;

        if (sortedInitial.length > 0) {
          safeLocalStorageSet(seededKey, 'true', { essential: true });
          await markCloudInitialized();
          await saveDocuments(collectionName, sortedInitial);
          safeCacheCollectionItems(collectionName, sortedInitial);
          onUpdate(sortedInitial);
        } else {
          safeLocalStorageSet(seededKey, 'true', { essential: true });
          safeCacheCollectionItems(collectionName, []);
          await markCloudInitialized();
          onUpdate([]);
        }
      } else {
        receivedLiveCloudSnapshot = true;
        if (!snapshot.metadata.fromCache) {
          notifyFirestoreQuotaStatus(false);
        }
        safeLocalStorageSet(seededKey, 'true', { essential: true });
        await markCloudInitialized();

        const items: T[] = snapshot.docs
          .map((docSnap) => ({ ...(docSnap.data() as Record<string, any>), id: docSnap.id } as T))
          .filter((item) => !deletedSet.has(item.id));

        const sortedItems = sortItemsByCollection(collectionName, items);

        if (hasQueryConstraints) {
          void idbSetCollection(idbCacheKey, sortedItems, {
            lastFullSyncAt: new Date().toISOString(),
          });
        } else {
          safeCacheCollectionItems(collectionName, sortedItems);
        }
        onUpdate(sortedItems);
      }
    },
    async (error: unknown) => {
      logFirestoreError(error, OperationType.GET, collectionName);
      if (isQuotaExceededError(error)) {
        notifyFirestoreQuotaStatus(true);
      }

      const deletedSet = getDeletedIds(collectionName);
      const idbCached =
        (await idbGetCollection<T>(idbCacheKey)) ||
        (idbCacheKey !== collectionName ? await idbGetCollection<T>(collectionName) : null);
      if (idbCached && idbCached.length > 0) {
        const filtered = idbCached.filter((item) => !deletedSet.has(item.id));
        onUpdate(sortItemsByCollection(collectionName, filtered));
        if (isPermissionDeniedError(error)) {
          handleFirestoreError(error, OperationType.GET, collectionName);
        }
        return;
      }

      const lsFallback = loadLocalStorageFallback<T>(collectionName, storageKey, deletedSet);
      if (lsFallback && lsFallback.length > 0) {
        onUpdate(lsFallback);
        if (isPermissionDeniedError(error)) {
          handleFirestoreError(error, OperationType.GET, collectionName);
        }
        return;
      }

      if (!hydratedFromIdb) {
        const validInitial = initialData.filter((item) => !deletedSet.has(item.id));
        const sortedInitial = sortItemsByCollection(collectionName, validInitial);
        onUpdate(sortedInitial);
      }

      if (isPermissionDeniedError(error)) {
        handleFirestoreError(error, OperationType.GET, collectionName);
      }
    }
  );

  return () => {
    cancelled = true;
    unsubSnapshot();
  };
}

export function cleanUndefined<T>(obj: T): T {
  if (typeof obj === 'number') {
    return (Number.isFinite(obj) ? obj : 0) as unknown as T;
  }
  if (obj === null || obj === undefined || typeof obj !== 'object') {
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj.map(cleanUndefined) as unknown as T;
  }
  const cleaned: Record<string, any> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      cleaned[key] = cleanUndefined(value);
    }
  }
  return cleaned as T;
}

export async function saveDocument<T extends { id: string }>(
  collectionName: string,
  item: T,
  options?: { replace?: boolean }
): Promise<boolean> {
  if (!item?.id) {
    console.error(`Cannot save to ${collectionName}: missing document id`, item);
    return false;
  }
  unmarkDeletedId(collectionName, item.id);
  const cleanedItem = cleanUndefined(item);
  // Keep local IndexedDB cache immediately synchronized on writes
  for (const key of getRegisteredCacheKeys(collectionName)) {
    void idbUpsertItems(key, [cleanedItem]);
  }
  try {
    const docRef = doc(db, collectionName, item.id);
    if (options?.replace) {
      await setDoc(docRef, cleanedItem);
    } else {
      await setDoc(docRef, cleanedItem, { merge: true });
    }
    return true;
  } catch (error) {
    logFirestoreError(error, OperationType.WRITE, `${collectionName}/${item.id}`);
    if (isQuotaExceededError(error)) {
      notifyFirestoreQuotaStatus(true);
    }
    if (isPermissionDeniedError(error)) {
      handleFirestoreError(error, OperationType.WRITE, `${collectionName}/${item.id}`);
    }
    return false;
  }
}

export async function saveDocuments<T extends { id: string }>(
  collectionName: string,
  items: T[]
) {
  const validItems = (items || []).filter((item) => Boolean(item?.id));
  if (validItems.length === 0) return;

  const ids = validItems.map((i) => i.id);
  unmarkDeletedIds(collectionName, ids);
  const cleanedItems = validItems.map((item) => cleanUndefined(item));
  // Keep local IndexedDB cache immediately synchronized on batch writes
  for (const key of getRegisteredCacheKeys(collectionName)) {
    void idbUpsertItems(key, cleanedItems);
  }

  const BATCH_SIZE = 400; // Firestore limit is 500
  for (let i = 0; i < cleanedItems.length; i += BATCH_SIZE) {
    const chunk = cleanedItems.slice(i, i + BATCH_SIZE);
    try {
      const batch = writeBatch(db);
      for (const cleanedItem of chunk) {
        const ref = doc(db, collectionName, cleanedItem.id);
        batch.set(ref, cleanedItem, { merge: true });
      }
      await batch.commit();
    } catch (e) {
      logFirestoreError(e, OperationType.WRITE, collectionName);
      if (isQuotaExceededError(e)) {
        notifyFirestoreQuotaStatus(true);
      }
      if (isPermissionDeniedError(e)) {
        handleFirestoreError(e, OperationType.WRITE, collectionName);
      }
      // Fallback to individual setDoc calls if batch fails
      for (const item of chunk) {
        await saveDocument(collectionName, item);
      }
    }
  }
}

export async function removeDocument(collectionName: string, id: string) {
  if (!id) return;
  recordDeletedId(collectionName, id);
  for (const key of getRegisteredCacheKeys(collectionName)) {
    void idbRemoveItem(key, id);
  }
  const storageKey = getStorageKey(collectionName);
  try {
    const cached = localStorage.getItem(storageKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed)) {
        const filtered = parsed.filter((item: any) => item.id !== id);
        safeCacheCollectionItems(collectionName, filtered);
      }
    }
  } catch {
    // Ignore cache cleanup error
  }

  try {
    await deleteDoc(doc(db, collectionName, id));
  } catch (error) {
    logFirestoreError(error, OperationType.DELETE, `${collectionName}/${id}`);
    if (isQuotaExceededError(error)) {
      notifyFirestoreQuotaStatus(true);
    }
    if (isPermissionDeniedError(error)) {
      handleFirestoreError(error, OperationType.DELETE, `${collectionName}/${id}`);
    }
  }
}
