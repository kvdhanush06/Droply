import { useEffect, useState } from 'react';
import { Timer } from 'lucide-react';

/**
 * Live room-expiration countdown. The server pushes the current expiry
 * periodically and refreshes it on every room activity, so a stale reading
 * always under-counts the time that is actually left. When the countdown
 * reaches zero the room is torn down server-side and the expired card shows.
 */
export function RoomCountdown({ expiresAt }: { expiresAt: number | null }) {
  const remaining = useRemainingMs(expiresAt);
  if (expiresAt === null || remaining === null) return null;

  const totalSeconds = Math.floor(remaining / 1000);
  const countdownLabel =
    totalSeconds > 90
      ? `${Math.floor(totalSeconds / 60)} min`
      : totalSeconds > 0
        ? `${totalSeconds} s`
        : 'any moment';

  // One sentence for screen readers. Splitting it around a decorative dot
  // made the hidden clause land mid-sentence: "Room expires in 5 min, the
  // timer resets whenever the room is used, extends with activity".
  return (
    <span
      className="hint"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
      title="The timer resets whenever the room is used."
    >
      <Timer size={13} aria-hidden />
      Room expires in {countdownLabel}
      <span aria-hidden>·</span>
      <span className="visually-hidden">the timer resets whenever the room is used.</span>
      <span aria-hidden>extends with activity</span>
    </span>
  );
}

function useRemainingMs(expiresAt: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (expiresAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);
  if (expiresAt === null) return null;
  return Math.max(0, expiresAt - now);
}
