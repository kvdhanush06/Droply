const STORAGE_KEY = 'droply-device-identity';

/** Stable only for this browser tab, so refreshes can reconnect the same tab identity. */
export function loadDeviceIdentity(): string {
  try {
    const existing = sessionStorage.getItem(STORAGE_KEY);
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    // Browsers may clone sessionStorage when a tab is duplicated. Reuse an
    // identity on reload/history restoration, but issue a fresh one for a new
    // tab navigation so two tabs never claim the same peer continuity key.
    if (existing && /^[a-f0-9]{32}$/.test(existing) && (navigation?.type === 'reload' || navigation?.type === 'back_forward')) {
      return existing;
    }
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const identity = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    sessionStorage.setItem(STORAGE_KEY, identity);
    return identity;
  } catch {
    // If storage is unavailable, keep a per-page identity; pending-offer
    // recovery then safely degrades to the existing manual resend flow.
    return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  }
}
