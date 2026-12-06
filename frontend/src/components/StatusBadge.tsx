import type { RoomStatus } from '../types';

const STATUS_META: Record<RoomStatus, { label: string; className: string; showLiveIndicator: boolean }> = {
  idle: { label: 'Idle', className: 'badge badge-neutral', showLiveIndicator: false },
  connecting: { label: 'Connecting…', className: 'badge badge-info badge-live', showLiveIndicator: true },
  waiting: { label: 'Waiting for a device…', className: 'badge badge-warning badge-live', showLiveIndicator: true },
  'connecting-peers': { label: 'Establishing secure link…', className: 'badge badge-info badge-live', showLiveIndicator: true },
  reconnecting: { label: 'Reconnecting…', className: 'badge badge-warning badge-live', showLiveIndicator: true },
  ready: { label: 'Connected', className: 'badge badge-success', showLiveIndicator: true },
  expired: { label: 'Room expired', className: 'badge badge-warning', showLiveIndicator: false },
  error: { label: 'Connection problem', className: 'badge badge-danger', showLiveIndicator: false },
};

export function StatusBadge({ status }: { status: RoomStatus }) {
  const statusMeta = STATUS_META[status];
  return (
    <span className={statusMeta.className} role="status" aria-live="polite" data-status={status}>
      {statusMeta.showLiveIndicator && <span className="dot" aria-hidden />}
      {statusMeta.label}
    </span>
  );
}
