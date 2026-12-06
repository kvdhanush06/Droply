import { useCallback, useEffect, useState } from 'react';

/**
 * The install prompt event. Chrome and Edge fire `beforeinstallprompt` once
 * the app meets their installability bar; Safari and Firefox never do, so
 * the UI has to work when there is nothing to catch.
 */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const isStandalone = (): boolean =>
  window.matchMedia('(display-mode: standalone)').matches ||
  window.matchMedia('(display-mode: window-controls-overlay)').matches ||
  // iOS Safari never fires display-mode but does set this on the navigator.
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

export interface InstallState {
  /** True once installed, or already running as an installed app. */
  installed: boolean;
  /** A prompt is being held and can be shown on demand. */
  canInstall: boolean;
  install: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
}

/**
 * Install button state. The event is captured as soon as the browser offers
 * it - Chrome will not fire it again after a dismissal, so holding onto it
 * is the only way to keep a working button around.
 */
export function useInstallPrompt(): InstallState {
  const [installed, setInstalled] = useState(isStandalone);
  const [pending, setPending] = useState<InstallPromptEvent | null>(null);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      // Chrome logs a console error unless the default is prevented.
      event.preventDefault();
      setPending(event as InstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setPending(null);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    const query = window.matchMedia('(display-mode: standalone)');
    const onDisplayModeChange = (event: MediaQueryListEvent) => {
      if (event.matches) setInstalled(true);
    };
    query.addEventListener('change', onDisplayModeChange);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
      query.removeEventListener('change', onDisplayModeChange);
    };
  }, []);

  const install = useCallback(async () => {
    if (!pending) return 'unavailable' as const;
    await pending.prompt();
    const { outcome } = await pending.userChoice;
    // The event is single-use either way.
    setPending(null);
    return outcome;
  }, [pending]);

  return { installed, canInstall: pending !== null, install };
}
