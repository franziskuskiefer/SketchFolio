import { useCallback, useEffect, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

interface PWAUpdateSnapshot {
  needRefresh: boolean;
  isUpdating: boolean;
}

let snapshot: PWAUpdateSnapshot = {
  needRefresh: false,
  isUpdating: false,
};

let updateSWCallback: ((reloadPage?: boolean) => Promise<void>) | null = null;
let swRegistration: ServiceWorkerRegistration | null = null;
let initialized = false;
let lastCheckAt = 0;

const listeners = new Set<(next: PWAUpdateSnapshot) => void>();

function notifyListeners() {
  const current = { ...snapshot };
  for (const listener of listeners) {
    listener(current);
  }
}

function setSnapshot(partial: Partial<PWAUpdateSnapshot>) {
  snapshot = { ...snapshot, ...partial };
  notifyListeners();
}

export function checkForPWAUpdate(minGapMs = 60_000): void {
  if (typeof window === 'undefined' || !swRegistration) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (Date.now() - lastCheckAt < minGapMs) return;

  lastCheckAt = Date.now();
  void swRegistration.update().catch(() => {
    // Ignore transient offline/network SW update check errors
  });
}

export function initPWAUpdateRegistration(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  updateSWCallback = registerSW({
    immediate: true,
    onNeedRefresh() {
      setSnapshot({ needRefresh: true });
    },
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      swRegistration = registration;

      if (registration.waiting) {
        setSnapshot({ needRefresh: true });
      }

      window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          checkForPWAUpdate(5 * 60_000);
        }
      }, 10 * 60_000);

      const handleCheck = () => {
        if (document.visibilityState === 'visible') {
          checkForPWAUpdate(60_000);
        }
      };

      document.addEventListener('visibilitychange', handleCheck);
      window.addEventListener('focus', handleCheck);
      window.addEventListener('online', () => checkForPWAUpdate(5_000));
    },
  });
}

export function usePWAUpdate() {
  const [state, setState] = useState<PWAUpdateSnapshot>(() => snapshot);

  useEffect(() => {
    initPWAUpdateRegistration();
    setState(snapshot);

    const listener = (next: PWAUpdateSnapshot) => setState(next);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const applyUpdate = useCallback(async (onBeforeRefresh?: () => Promise<void> | void) => {
    if (snapshot.isUpdating) return;
    setSnapshot({ isUpdating: true });
    try {
      if (onBeforeRefresh) {
        await onBeforeRefresh();
      }
      if (updateSWCallback) {
        await updateSWCallback(true);
      }
      // Fallback reload in case updateSW resolves without triggering controllerchange reload
      window.setTimeout(() => {
        window.location.reload();
      }, 1500);
    } catch {
      window.location.reload();
    }
  }, []);

  return {
    needRefresh: state.needRefresh,
    isUpdating: state.isUpdating,
    applyUpdate,
  };
}
