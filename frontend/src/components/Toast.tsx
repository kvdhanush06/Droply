import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { CheckCircle2, Info, XCircle, X } from 'lucide-react';

export type ToastKind = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  kind: ToastKind;
  text: string;
  /** Timer handle, so the countdown can be paused and restarted. */
  timer: number;
  remaining: number;
  startedAt: number;
}

interface ToastApi {
  notify: (kind: ToastKind, text: string) => void;
}

const ToastContext = createContext<ToastApi>({ notify: () => undefined });

/**
 * Errors linger longer than confirmations: the user has to actually read
 * what went wrong before it disappears.
 */
const DURATION_MS: Record<ToastKind, number> = { success: 4200, error: 9000, info: 5000 };
const MAX_TOASTS = 4;

const ICONS: Record<ToastKind, ReactNode> = {
  success: <CheckCircle2 size={18} aria-hidden />,
  error: <XCircle size={18} aria-hidden />,
  info: <Info size={18} aria-hidden />,
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextToastId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((previousToasts) => {
      const matchingToast = previousToasts.find((toast) => toast.id === id);
      if (matchingToast) window.clearTimeout(matchingToast.timer);
      return previousToasts.filter((toast) => toast.id !== id);
    });
  }, []);

  /**
   * Pauses every countdown while the pointer or keyboard focus is on a
   * toast. WCAG 2.2.1: a timed message has to be extendable, and someone
   * reading an error cannot be raced by a four-second timer.
   */
  const pauseAll = useCallback(() => {
    const now = Date.now();
    setToasts((previousToasts) =>
      previousToasts.map((toast) => {
        window.clearTimeout(toast.timer);
        return { ...toast, remaining: toast.remaining - (now - toast.startedAt) };
      }),
    );
  }, []);

  const resumeAll = useCallback(() => {
    setToasts((previousToasts) =>
      previousToasts.map((toast) => ({
        ...toast,
        startedAt: Date.now(),
        timer: window.setTimeout(() => dismiss(toast.id), Math.max(600, toast.remaining)),
      })),
    );
  }, [dismiss]);

  const notify = useCallback(
    (kind: ToastKind, text: string) => {
      const id = nextToastId.current++;
      const remaining = DURATION_MS[kind];
      const timer = window.setTimeout(() => dismiss(id), remaining);
      setToasts((previousToasts) => [
        ...previousToasts.slice(-(MAX_TOASTS - 1)),
        { id, kind, text, timer, remaining, startedAt: Date.now() },
      ]);
    },
    [dismiss],
  );

  // Clear pending timers on unmount so no setState lands on a dead tree.
  const toastsRef = useRef(toasts);
  toastsRef.current = toasts;
  useEffect(() => () => toastsRef.current.forEach((toast) => window.clearTimeout(toast.timer)), []);

  const contextValue = useMemo(() => ({ notify }), [notify]);

  return (
    <ToastContext.Provider value={contextValue}>
      {children}
      <div
        className="toast-region"
        onMouseEnter={pauseAll}
        onMouseLeave={resumeAll}
        onFocusCapture={pauseAll}
        onBlurCapture={resumeAll}
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`toast toast-${toast.kind}`}
            // Errors interrupt; everything else waits its turn. role="alert"
            // already implies assertive, role="status" already implies polite.
            role={toast.kind === 'error' ? 'alert' : 'status'}
          >
            {ICONS[toast.kind]}
            <span>{toast.text}</span>
            <button
              type="button"
              className="toast-dismiss"
              onClick={() => dismiss(toast.id)}
              aria-label="Dismiss this message"
            >
              <X size={14} aria-hidden />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  return useContext(ToastContext);
}
