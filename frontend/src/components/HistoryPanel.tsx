import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileDown, FileUp, History, Lock, RotateCcw, Trash2, Archive, X, EyeOff } from 'lucide-react';
import {
  clearHistory,
  deleteHistoryEntry,
  isHistoryEnabled,
  loadHistory,
  setHistoryEnabled,
  HISTORY_CHANGED_EVENT,
  type HistoryEntry,
} from '../services/history/transferHistory';
import { formatBytes } from '../utils/format';
import { clearHandles, deleteHandle, canRepeatFromHandle } from '../services/history/handleStore';
import { useToast } from './Toast';

const STATUS_LABEL: Record<HistoryEntry['status'], string> = {
  completed: 'Complete',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const CAN_REPEAT_FROM_HANDLE = canRepeatFromHandle();

function statusClass(status: HistoryEntry['status']): string {
  switch (status) {
    case 'completed':
      return 'badge badge-success';
    case 'failed':
      return 'badge badge-danger';
    case 'cancelled':
      return 'badge badge-warning';
  }
}

function formatAbsoluteTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return '';
  }
}

/** Compact relative time for list rows; the absolute time stays in the tooltip. */
function formatRelativeTime(timestamp: number): string {
  const delta = Date.now() - timestamp;
  if (delta < 60_000) return 'just now';
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} min ago`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} h ago`;
  return `${Math.floor(delta / 86_400_000)} d ago`;
}

type DirectionFilter = 'all' | 'sent' | 'received';

/**
 * Local transfer history. Stored only in this browser (localStorage) so it
 * survives refreshes; it never touches the server and holds metadata only.
 */
interface HistoryPanelProps {
  /** Present only inside a live room: enables per-row "Send again". */
  onSendAgain?: (entry: HistoryEntry) => void;
}

export function HistoryPanel({ onSendAgain }: HistoryPanelProps) {
  const { notify } = useToast();
  const [entries, setEntries] = useState<HistoryEntry[]>(() => loadHistory());
  const [filter, setFilter] = useState<DirectionFilter>('all');
  const [recording, setRecording] = useState(() => isHistoryEnabled());

  const refresh = useCallback(() => {
    setEntries(loadHistory());
    setRecording(isHistoryEnabled());
  }, []);

  useEffect(() => {
    window.addEventListener(HISTORY_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(HISTORY_CHANGED_EVENT, refresh);
  }, [refresh]);

  const visibleEntries = useMemo(
    () => (filter === 'all' ? entries : entries.filter((entry) => entry.direction === filter)),
    [entries, filter],
  );

  // With recording off there is nothing to show, but the control that turns it
  // back on still has to be reachable, so the panel stays.
  if (entries.length === 0 && recording) return null;

  // Handles live in IndexedDB alongside the rows. Clearing or deleting a row
  // has to drop its handle too, or the store keeps granting the browser
  // permission to reopen files the user has deleted from their history.
  const clearAll = () => {
    void clearHandles().then((ok) => {
      if (!ok) notify('error', 'Transfer history was cleared, but saved file references could not be removed from this browser.');
    });
    clearHistory();
  };

  const toggleRecording = () => {
    if (recording) {
      void clearHandles().then((ok) => {
        if (!ok) notify('error', 'History recording was stopped, but saved file references could not be removed from this browser.');
      });
    }
    setHistoryEnabled(!recording);
  };

  return (
    <section className="card history-panel" aria-labelledby="history-heading">
      <div className="history-head">
        <h2 id="history-heading" style={{ fontSize: '1.05rem', margin: 0 }}>
          <History size={16} aria-hidden style={{ verticalAlign: '-3px', marginRight: 6 }} />
          Transfer history
        </h2>
        <div className="share-row" style={{ gap: 'var(--space-2)' }}>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={toggleRecording}
            aria-pressed={recording}
          >
            {recording ? <EyeOff size={14} aria-hidden /> : <History size={14} aria-hidden />}
            {recording ? 'Stop recording' : 'Record history'}
          </button>
          {entries.length > 0 && (
            <button type="button" className="btn btn-sm btn-outline" onClick={clearAll}>
              <Trash2 size={14} aria-hidden /> Clear history
            </button>
          )}
        </div>
      </div>
      <p className="hint" style={{ marginTop: 'var(--space-1)' }}>
        {recording ? (
          <>
            {entries.length} {entries.length === 1 ? 'transfer' : 'transfers'} · kept only in this
            browser — the server never sees it. Scroll the list to see everything.
          </>
        ) : (
          <>Recording is off. Nothing is stored on this device, and anything already recorded has been
            deleted.</>
        )}
      </p>
      <div className="history-filters" role="group" aria-label="Filter history by direction">
        {(['all', 'sent', 'received'] as const).map((value) => (
          <button
            key={value}
            type="button"
            className={`btn btn-sm ${filter === value ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setFilter(value)}
            aria-pressed={filter === value}
          >
            {value === 'all' ? 'All' : value === 'sent' ? 'Sent' : 'Received'}
          </button>
        ))}
      </div>
      <ul className="history-list">
        {visibleEntries.map((entry) => {
          const Icon = entry.direction === 'sent' ? FileUp : FileDown;
          const senderName = entry.senderName ?? 'Unknown device';
          const receiverName = entry.receiverName ?? 'Unknown device';
          const absoluteTime = formatAbsoluteTime(entry.finishedAt);
          return (
            <li key={entry.id} className="history-item">
              <div className="transfer-icon" aria-hidden>
                <Icon size={18} />
              </div>
              <div className="history-body">
                <div className="transfer-name" title={entry.name}>
                  {entry.name}
                </div>
                <div className="transfer-meta">
                  <span>{entry.direction === 'sent' ? 'Sent' : 'Received'}</span>
                  <span>
                    {formatBytes(entry.bytesTransferred)} of {formatBytes(entry.size)}
                  </span>
                  <span>
                    {senderName} → {receiverName}
                  </span>
                  <span title={absoluteTime}>
                    <time dateTime={new Date(entry.finishedAt).toISOString()}>
                      {formatRelativeTime(entry.finishedAt)}
                    </time>
                    {/* The relative label above is fine for a quick scan, but
                        "5 min ago" stops meaning anything the next day. */}
                    <span className="visually-hidden">, {absoluteTime}</span>
                  </span>
                  <span className={statusClass(entry.status)}>{STATUS_LABEL[entry.status]}</span>
                  {entry.secure && (
                    <span className="badge badge-info">
                      <Lock size={11} aria-hidden /> Protected
                    </span>
                  )}
                  {entry.zipped && (
                    <span className="badge badge-neutral">
                      <Archive size={11} aria-hidden /> Zipped
                    </span>
                  )}
                </div>
              </div>
              <div className="history-actions">
                {onSendAgain && entry.direction === 'sent' && entry.status === 'completed' && (
                  <button
                    type="button"
                    className="btn btn-sm btn-outline"
                    onClick={() => onSendAgain(entry)}
                    aria-label={`Send ${entry.name} again`}
                    title={
                      CAN_REPEAT_FROM_HANDLE
                        ? 'Reopens the same file after a read-permission prompt'
                        : 'Opens the file picker for you to choose the file again'
                    }
                  >
                    <RotateCcw size={13} aria-hidden /> Send again
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => {
                    void deleteHandle(entry.id);
                    deleteHistoryEntry(entry.id);
                  }}
                  aria-label={`Delete ${entry.name} from history`}
                >
                  <X size={14} aria-hidden />
                </button>
              </div>
            </li>
          );
        })}
        {visibleEntries.length === 0 && <li className="hint">No transfers match this filter.</li>}
      </ul>
    </section>
  );
}
