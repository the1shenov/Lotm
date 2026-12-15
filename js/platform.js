// Unified platform abstraction for Web PWA and Capacitor Android APK.
import { createStorageSession } from './storage.js';
import {
  getAndroidBridge,
  createAndroidStorage,
  applyAndroidScreenPrivacy,
  applyAndroidSystemBarsTheme,
} from './android.js';

let activeBridge = null;
let activeSession = null;

export function initPlatform(scope = globalThis) {
  activeBridge = getAndroidBridge(scope);
  if (activeBridge) {
    activeSession = createAndroidStorage(activeBridge);
  } else {
    activeSession = createStorageSession(scope.localStorage, scope.navigator?.locks);
  }
  return {
    isAndroid: Boolean(activeBridge),
    bridge: activeBridge,
    storageSession: activeSession,
  };
}

export function isNativeAndroid() {
  return Boolean(activeBridge);
}

export function getPlatformBridge() {
  return activeBridge;
}

export function getStorageSession() {
  if (!activeSession) {
    initPlatform();
  }
  return activeSession;
}

export async function triggerDownload(filename, content, mimeType) {
  if (activeBridge && typeof activeBridge.saveDocument === 'function') {
    const result = await activeBridge.saveDocument({
      filename,
      text: String(content ?? ''),
      mimeType,
    });
    return {
      saved: Boolean(result?.saved),
      cancelled: !result?.saved,
    };
  }

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { saved: true, cancelled: false };
}

export async function syncNativeSystemBars(effectiveTheme) {
  await applyAndroidSystemBarsTheme(activeBridge, effectiveTheme);
}

export async function syncNativeScreenPrivacy(enabled) {
  return applyAndroidScreenPrivacy(activeBridge, enabled);
}

export async function minimizeAndroidApp() {
  if (activeBridge && typeof activeBridge.minimize === 'function') {
    await activeBridge.minimize();
  }
}
