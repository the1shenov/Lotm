// Android-only adapter. The existing ledger model, schema and JSON format stay unchanged.
import { loadState, STORAGE_KEY, LEGACY_STORAGE_KEY_V1, DEMO_STORAGE_KEY, DEMO_FLAG_KEY } from './storage.js';

const LIMIT = 32 * 1024 * 1024;
const storageKeys = new Set([STORAGE_KEY, LEGACY_STORAGE_KEY_V1, DEMO_STORAGE_KEY, DEMO_FLAG_KEY]);
const permitted = (key) => storageKeys.has(key) || /^pf_corrupted_backup_\d{1,22}$/.test(key);

export function getAndroidBridge(scope = globalThis) {
  const cap = scope.Capacitor;
  if (cap?.getPlatform?.() !== 'android' || !cap.isNativePlatform?.()) return null;
  const bridge = cap.Plugins?.LedgerNative;
  if (!bridge) throw new Error('Не удалось запустить внутреннее хранилище Ledger.');
  return bridge;
}

function memoryStore(input = {}) {
  const map = new Map(Object.entries(input));
  return {
    get length() { return map.size; },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem(key, value) {
      if (!permitted(key)) throw new Error('Недопустимый ключ внутреннего хранилища.');
      map.set(key, String(value));
    },
    removeItem: (key) => map.delete(key),
    values: () => Object.fromEntries(map),
  };
}

function decode(payload) {
  const values = JSON.parse(payload);
  if (!values || typeof values !== 'object' || Array.isArray(values) ||
      Object.entries(values).some(([k,v]) => !permitted(k) || typeof v !== 'string')) {
    throw new Error('Не удалось проверить внутреннее хранилище. Данные не изменены.');
  }
  return values;
}

export function createAndroidStorage(bridge, load = loadState) {
  let values = null, revision = null, busy = false;
  async function apply(op, initial = false) {
    if (busy) throw new Error('Дождитесь завершения предыдущего сохранения.');
    busy = true;
    try {
      if (initial) {
        const result = await bridge.readProfiles();
        const nextRevision = result?.revision;
        if (!Number.isSafeInteger(nextRevision) || nextRevision < 0) throw new Error('Недопустимая версия хранилища.');
        values = decode(result.payload);
        revision = nextRevision;
      }
      if (values === null) throw new Error('Внутреннее хранилище не открыто.');
      const store = memoryStore(values);
      const result = op(store);
      if (result?.ok === false) return result;
      const next = store.values();
      const payload = JSON.stringify(next);
      if (payload !== JSON.stringify(values)) {
        if (new TextEncoder().encode(payload).length > LIMIT) {
          throw new Error('Внутреннее хранилище превысило 32 МБ. Данные не изменены.');
        }
        const saved = await bridge.writeProfiles({ payload, revision });
        if (saved?.revision !== revision + 1) throw new Error('Не удалось подтвердить сохранение. Перезапустите Ledger.');
        values = next;
        revision = saved.revision;
      }
      return result;
    } finally {
      busy = false;
    }
  }
  return {
    load: () => apply(load, true),
    write: (op) => apply(op),
    getStore: () => memoryStore(values ?? {}),
  };
}

export const androidStoreLimitBytes = LIMIT;
