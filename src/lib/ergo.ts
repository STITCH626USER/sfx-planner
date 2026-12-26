import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';

/* ==========================================================================
   TOAST NOTIFICATION STORE
   ========================================================================== */

export type ToastTone = 'info' | 'success' | 'warn' | 'error';

export interface ToastMessage {
  id: number;
  message: string;
  tone: ToastTone;
  actionLabel?: string;
  onAction?: () => void;
}

let toastSeq = 1;
let activeToasts: ToastMessage[] = [];
const toastTimers = new Map<number, number>();
const toastListeners = new Set<(list: ToastMessage[]) => void>();

function emitToasts() {
  const snap = activeToasts.slice();
  toastListeners.forEach(fn => fn(snap));
}

export function dismissToast(id: number) {
  const t = toastTimers.get(id);
  if (t !== undefined) {
    window.clearTimeout(t);
    toastTimers.delete(id);
  }
  const prevLen = activeToasts.length;
  activeToasts = activeToasts.filter(item => item.id !== id);
  if (activeToasts.length !== prevLen) {
    emitToasts();
  }
}

export function showToast(opts: {
  message: string;
  tone?: ToastTone;
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}): number {
  const id = toastSeq++;
  const duration = opts.durationMs ?? (opts.actionLabel ? 6000 : 3600);
  const item: ToastMessage = {
    id,
    message: opts.message,
    tone: opts.tone ?? 'info',
    actionLabel: opts.actionLabel,
    onAction: opts.onAction,
  };

  // Clear previous toasts to keep UI clean on mobile
  for (const prev of activeToasts) {
    const oldTimer = toastTimers.get(prev.id);
    if (oldTimer !== undefined) {
      window.clearTimeout(oldTimer);
      toastTimers.delete(prev.id);
    }
  }
  activeToasts = [item];
  emitToasts();

  if (duration > 0) {
    const timer = window.setTimeout(() => {
      dismissToast(id);
    }, duration);
    toastTimers.set(id, timer);
  }
  return id;
}

export function useToasts(): ToastMessage[] {
  const [list, setList] = useState<ToastMessage[]>(activeToasts);
  useEffect(() => {
    toastListeners.add(setList);
    setList(activeToasts);
    return () => {
      toastListeners.delete(setList);
    };
  }, []);
  return list;
}

/* ==========================================================================
   MY PROFILE (★) FAVORITE STORE
   ========================================================================== */

const MY_PROFILE_STORAGE_KEY = 'sfx_my_profile_v1';

export function normalizeEmpKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function isSameEmployee(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return normalizeEmpKey(a) === normalizeEmpKey(b);
}

let cachedProfile: string | null | undefined = undefined;
const profileListeners = new Set<(val: string | null) => void>();

function readProfile(): string | null {
  if (cachedProfile !== undefined) return cachedProfile;
  try {
    const val = localStorage.getItem(MY_PROFILE_STORAGE_KEY);
    cachedProfile = val && val.trim() ? val : null;
  } catch {
    cachedProfile = null;
  }
  return cachedProfile;
}

export function setMyProfileGlobal(name: string | null) {
  const clean = name && name.trim() ? name.trim() : null;
  cachedProfile = clean;
  try {
    if (clean) localStorage.setItem(MY_PROFILE_STORAGE_KEY, clean);
    else localStorage.removeItem(MY_PROFILE_STORAGE_KEY);
  } catch {}
  profileListeners.forEach(fn => fn(clean));
}

export function useMyProfile(): [string | null, (name: string | null) => void] {
  const [profile, setProfile] = useState<string | null>(() => readProfile());
  useEffect(() => {
    profileListeners.add(setProfile);
    setProfile(readProfile());
    return () => {
      profileListeners.delete(setProfile);
    };
  }, []);
  return [profile, setMyProfileGlobal];
}

/* ==========================================================================
   BROWSER / MOBILE BACK BUTTON SYNC (history.pushState)
   ========================================================================== */

interface HistoryLayer {
  id: string;
  close: () => void;
}

const layerStack: HistoryLayer[] = [];
let ignorePopCount = 0;
let historySeq = 1;
let popListenerAttached = false;

function handleGlobalPopState() {
  if (ignorePopCount > 0) {
    ignorePopCount--;
    return;
  }
  const top = layerStack.pop();
  if (top) {
    top.close();
  }
}

function ensurePopListener() {
  if (popListenerAttached || typeof window === 'undefined') return;
  window.addEventListener('popstate', handleGlobalPopState);
  popListenerAttached = true;
}

export function useHistoryBack(isOpen: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    ensurePopListener();

    const id = `sfx-layer-${historySeq++}`;
    let closedByPop = false;

    const layer: HistoryLayer = {
      id,
      close: () => {
        closedByPop = true;
        onCloseRef.current();
      },
    };

    layerStack.push(layer);
    try {
      window.history.pushState({ ...(window.history.state || {}), sfxLayerId: id }, '');
    } catch {}

    return () => {
      const idx = layerStack.findIndex(l => l.id === id);
      if (idx !== -1) {
        layerStack.splice(idx, 1);
      }
      if (!closedByPop && window.history.state?.sfxLayerId === id) {
        ignorePopCount++;
        try {
          window.history.back();
        } catch {
          ignorePopCount = Math.max(0, ignorePopCount - 1);
        }
      }
    };
  }, [isOpen]);
}

/* ==========================================================================
   ESCAPE KEY HOOK
   ========================================================================== */

export function useEscapeKey(isOpen: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);
}

/* ==========================================================================
   HORIZONTAL SWIPE GESTURE HOOK
   ========================================================================== */

const SWIPE_IGNORE_SELECTOR =
  '.date-row, .timecode-tracks-box, .squad-table-wrap, .cal-scroll, .sources-strip, input, textarea, select, [data-no-swipe="true"]';

export function useHorizontalSwipe({
  onSwipeLeft,
  onSwipeRight,
  enabled = true,
}: {
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  enabled?: boolean;
}) {
  const startRef = useRef<{ x: number; y: number; t: number } | null>(null);

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (!enabled || e.touches.length !== 1) {
        startRef.current = null;
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && target.closest(SWIPE_IGNORE_SELECTOR)) {
        startRef.current = null;
        return;
      }
      const touch = e.touches[0];
      startRef.current = { x: touch.clientX, y: touch.clientY, t: Date.now() };
    },
    [enabled]
  );

  const onTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      const start = startRef.current;
      startRef.current = null;
      if (!enabled || !start || e.changedTouches.length !== 1) return;

      const touch = e.changedTouches[0];
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      const elapsed = Date.now() - start.t;

      if (elapsed > 650) return;
      if (Math.abs(dx) < 65) return;
      if (Math.abs(dx) <= Math.abs(dy) * 1.6) return;

      if (dx < 0) {
        onSwipeLeft?.();
      } else {
        onSwipeRight?.();
      }
    },
    [enabled, onSwipeLeft, onSwipeRight]
  );

  return { onTouchStart, onTouchEnd };
}

/* ==========================================================================
   READABILITY & DISPLAY COMFORT STORE (EYE PANEL)
   ========================================================================== */

export type UiDensity = 'compact' | 'normal' | 'relaxed';

export interface ReadabilityPrefs {
  scale: number; // 0.85 .. 1.30 (step 0.05)
  density: UiDensity;
  highContrast: boolean;
  largeTimes: boolean;
}

const READABILITY_STORAGE_KEY = 'sfx_readability_v4';
const LEGACY_V3_KEY = 'sfx_readability_v3';
const LEGACY_V2_KEY = 'sfx_readability_v2';
const LEGACY_READABILITY_KEY = 'sfx_readability_v1';
const BASE_UI_SCALE = 0.99; // Previous 90% (0.9 * 1.1) is now the 100% baseline

export const DEFAULT_READABILITY: ReadabilityPrefs = {
  scale: 1,
  density: 'compact',
  highContrast: false,
  largeTimes: false,
};

export function isDefaultReadability(p: ReadabilityPrefs): boolean {
  return (
    Math.abs(p.scale - 1) < 0.001 &&
    p.density === 'compact' &&
    !p.highContrast &&
    !p.largeTimes
  );
}

function clampScale(val: number): number {
  const clamped = Math.max(0.85, Math.min(1.3, val));
  return Math.round(clamped * 20) / 20;
}

export function applyReadabilityPrefs(prefs: ReadabilityPrefs) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const effectiveScale = Number((clampScale(prefs.scale) * BASE_UI_SCALE).toFixed(3));
  root.style.setProperty('--ui-scale', String(effectiveScale));
  root.setAttribute('data-density', prefs.density);
  root.setAttribute('data-contrast', prefs.highContrast ? 'high' : 'normal');
  root.setAttribute('data-large-times', prefs.largeTimes ? 'true' : 'false');
}

let cachedReadability: ReadabilityPrefs | null = null;
const readabilityListeners = new Set<(prefs: ReadabilityPrefs) => void>();

function readReadability(): ReadabilityPrefs {
  if (cachedReadability) return cachedReadability;
  try {
    const saved = localStorage.getItem(READABILITY_STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      const density: UiDensity =
        parsed.density === 'normal' || parsed.density === 'relaxed' ? parsed.density : 'compact';
      cachedReadability = {
        scale: typeof parsed.scale === 'number' ? clampScale(parsed.scale) : 1,
        density,
        highContrast: Boolean(parsed.highContrast),
        largeTimes: Boolean(parsed.largeTimes),
      };
      return cachedReadability;
    }
    // Migrate from v3 resetting scale to 1 (= new 100% baseline equal to previous 90%)
    const legacyV3 = localStorage.getItem(LEGACY_V3_KEY);
    if (legacyV3) {
      const parsed = JSON.parse(legacyV3);
      const density: UiDensity =
        parsed.density === 'normal' || parsed.density === 'relaxed' ? parsed.density : 'compact';
      cachedReadability = {
        scale: 1,
        density,
        highContrast: Boolean(parsed.highContrast),
        largeTimes: Boolean(parsed.largeTimes),
      };
      localStorage.setItem(READABILITY_STORAGE_KEY, JSON.stringify(cachedReadability));
      localStorage.removeItem(LEGACY_V3_KEY);
      localStorage.removeItem(LEGACY_V2_KEY);
      localStorage.removeItem(LEGACY_READABILITY_KEY);
      return cachedReadability;
    }
    // Migrate from v2 resetting scale to 1 (= new 0.99 baseline)
    const legacyV2 = localStorage.getItem(LEGACY_V2_KEY);
    if (legacyV2) {
      const parsed = JSON.parse(legacyV2);
      const density: UiDensity = parsed.density === 'relaxed' ? 'relaxed' : 'compact';
      cachedReadability = {
        scale: 1,
        density,
        highContrast: Boolean(parsed.highContrast),
        largeTimes: Boolean(parsed.largeTimes),
      };
      localStorage.setItem(READABILITY_STORAGE_KEY, JSON.stringify(cachedReadability));
      localStorage.removeItem(LEGACY_V2_KEY);
      localStorage.removeItem(LEGACY_READABILITY_KEY);
      return cachedReadability;
    }
    // Migrate non-scale preferences from v1 while resetting scale to 1 (= new 0.99 baseline)
    const legacy = localStorage.getItem(LEGACY_READABILITY_KEY);
    if (legacy) {
      const parsed = JSON.parse(legacy);
      const density: UiDensity = parsed.density === 'relaxed' ? 'relaxed' : 'compact';
      cachedReadability = {
        scale: 1,
        density,
        highContrast: Boolean(parsed.highContrast),
        largeTimes: Boolean(parsed.largeTimes),
      };
      localStorage.setItem(READABILITY_STORAGE_KEY, JSON.stringify(cachedReadability));
      localStorage.removeItem(LEGACY_READABILITY_KEY);
      return cachedReadability;
    }
  } catch {}
  cachedReadability = { ...DEFAULT_READABILITY };
  return cachedReadability;
}

function writeReadability(next: ReadabilityPrefs) {
  cachedReadability = next;
  applyReadabilityPrefs(next);
  try {
    localStorage.removeItem(LEGACY_V3_KEY);
    localStorage.removeItem(LEGACY_V2_KEY);
    localStorage.removeItem(LEGACY_READABILITY_KEY);
    if (isDefaultReadability(next)) {
      localStorage.removeItem(READABILITY_STORAGE_KEY);
    } else {
      localStorage.setItem(READABILITY_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {}
  readabilityListeners.forEach(fn => fn(next));
}

export function useReadability(): [ReadabilityPrefs, (patch: Partial<ReadabilityPrefs>) => void, () => void] {
  const [prefs, setPrefs] = useState<ReadabilityPrefs>(() => readReadability());

  useEffect(() => {
    applyReadabilityPrefs(readReadability());
    readabilityListeners.add(setPrefs);
    setPrefs(readReadability());
    return () => {
      readabilityListeners.delete(setPrefs);
    };
  }, []);

  const update = useCallback((patch: Partial<ReadabilityPrefs>) => {
    const cur = readReadability();
    const next: ReadabilityPrefs = {
      ...cur,
      ...patch,
      scale: patch.scale !== undefined ? clampScale(patch.scale) : cur.scale,
    };
    writeReadability(next);
  }, []);

  const reset = useCallback(() => {
    writeReadability({ ...DEFAULT_READABILITY });
  }, []);

  return [prefs, update, reset];
}

/* ==========================================================================
   ADAPTIVE PWA INSTALL HELPERS (iPhone, iPad, Android, Mac, Windows)
   ========================================================================== */

export type InstallPlatform = 'ios-safari' | 'ios-other' | 'android' | 'mac-safari' | 'mac-other' | 'windows';

const PWA_INSTALLED_KEY = 'sfx_pwa_installed';
const PWA_DISMISSED_KEY = 'sfx_pwa_dismissed';
const PWA_SNOOZE_KEY = 'sfx_pwa_snooze_until_v2';

export function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia('(display-mode: standalone)').matches) return true;
    if (window.matchMedia('(display-mode: fullscreen)').matches) return true;
    if (window.matchMedia('(display-mode: window-controls-overlay)').matches) return true;
  } catch {}
  if ((window.navigator as { standalone?: boolean }).standalone === true) return true;
  if (typeof document !== 'undefined' && document.referrer.startsWith('android-app://')) return true;
  return false;
}

export function isInstalledPwa(): boolean {
  if (isRunningStandalone()) return true;
  if (typeof window === 'undefined') return false;
  try {
    if (localStorage.getItem(PWA_INSTALLED_KEY) === 'true') return true;
  } catch {}
  return false;
}

export function markPwaInstalled(): void {
  try {
    localStorage.setItem(PWA_INSTALLED_KEY, 'true');
  } catch {}
}

export function clearPwaInstalled(): void {
  try {
    localStorage.removeItem(PWA_INSTALLED_KEY);
  } catch {}
}

export function isPwaPromptSnoozed(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    if (localStorage.getItem(PWA_DISMISSED_KEY) === 'permanent') return true;
    const until = Number(localStorage.getItem(PWA_SNOOZE_KEY) || 0);
    if (until > Date.now()) return true;
  } catch {}
  return false;
}

export function snoozePwaPrompt(days = 2): void {
  try {
    localStorage.setItem(PWA_SNOOZE_KEY, String(Date.now() + days * 24 * 60 * 60 * 1000));
  } catch {}
}

export function dismissPwaPromptForever(): void {
  try {
    localStorage.setItem(PWA_DISMISSED_KEY, 'permanent');
  } catch {}
}

export function detectInstallPlatform(): { platform: InstallPlatform; deviceLabel: string } {
  if (typeof navigator === 'undefined') {
    return { platform: 'windows', deviceLabel: 'Ordinateur' };
  }
  const ua = navigator.userAgent || '';
  const platformStr = (navigator as { platform?: string }).platform || '';
  const maxTouch = navigator.maxTouchPoints || 0;

  const isIPhone = /iPhone|iPod/i.test(ua);
  const isIPad = /iPad/i.test(ua) || (platformStr === 'MacIntel' && maxTouch > 1);
  if (isIPhone || isIPad) {
    const isOtherBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|WhatsApp|FBAN|FBAV|Instagram|Line\/|GSA\//i.test(ua);
    const isSafari = /Safari\//i.test(ua) && !isOtherBrowser;
    return {
      platform: isSafari ? 'ios-safari' : 'ios-other',
      deviceLabel: isIPad ? 'iPad' : 'iPhone',
    };
  }

  if (/Android/i.test(ua)) {
    return { platform: 'android', deviceLabel: 'Android' };
  }

  if (/Macintosh|Mac OS X/i.test(ua)) {
    const isOther = /Chrome|Chromium|Edg\/|Firefox|OPR\//i.test(ua);
    const isSafari = /Safari\//i.test(ua) && !isOther;
    return {
      platform: isSafari ? 'mac-safari' : 'mac-other',
      deviceLabel: 'Mac',
    };
  }

  return {
    platform: 'windows',
    deviceLabel: /Windows/i.test(ua) ? 'Windows' : 'Ordinateur',
  };
}
