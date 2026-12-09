import { useState } from 'react';
import { CheckCircle2, FolderUp, HardDrive, ShieldCheck, XCircle } from 'lucide-react';
import type { OfferEntry } from '../types';
import { formatBytes } from '../utils/format';
import { pickDiskWriter, type DiskWriter } from '../services/transfer/diskStreaming';
import { MAX_IN_MEMORY_RECEIVE_BYTES } from '../services/transfer/constants';

interface OfferPanelProps {
  offers: OfferEntry[];
  onAcceptAll: (batchId: string, writer?: DiskWriter | null) => void;
  onAcceptSelected: (batchId: string, selected: number[]) => void;
  onDecline: (batchId: string) => void;
  /** True when the browser can stream the received file straight to disk. */
  canStreamToDisk?: boolean;
}

/**
 * Receiver consent UI: every incoming batch waits here until the user
 * accepts everything, accepts selected items, or declines. Nothing is
 * written to memory before acceptance. When the browser supports it, the
 * user can opt into streaming the file straight to a chosen disk location
 * instead of buffering it in RAM — the save dialog opens inside the accept
 * click so the browser's user-activation requirement is satisfied.
 */
export function OfferPanel({ offers, onAcceptAll, onAcceptSelected, onDecline, canStreamToDisk }: OfferPanelProps) {
  const [selectedByBatch, setSelectedByBatch] = useState<Map<string, Set<number>>>(new Map());
  const [diskByBatch, setDiskByBatch] = useState<Map<string, boolean>>(new Map());

  if (offers.length === 0) return null;

  const toggle = (batchId: string, index: number, total: number) => {
    setSelectedByBatch((prev) => {
      const next = new Map(prev);
      const current = new Set(next.get(batchId) ?? Array.from({ length: total }, (_, i) => i));
      if (current.has(index)) {
        current.delete(index);
      } else {
        current.add(index);
      }
      next.set(batchId, current);
      return next;
    });
  };

  const toggleDisk = (batchId: string, enabled: boolean) => {
    setDiskByBatch((prev) => new Map(prev).set(batchId, enabled));
  };

  // The picker has to open inside the click that granted consent, so this
  // cannot be moved out of the handler.
  const acceptAll = async (offer: OfferEntry) => {
    const fileSize = offer.items.length === 1 ? offer.items[0]!.size : 0;
    const diskByDefault = offer.items.length === 1 && fileSize > MAX_IN_MEMORY_RECEIVE_BYTES;
    const toDisk = canStreamToDisk && (diskByBatch.get(offer.batchId) ?? diskByDefault);
    const writer = toDisk ? await pickDiskWriter(offer.items[0]!.name) : null;
    if (toDisk && !writer) return;
    onAcceptAll(offer.batchId, writer);
  };

  return (
    // An incoming offer is the one event in this app that happens without
    // the user doing anything, so it has to be announced. role="alert"
    // already implies an assertive live region.
    <section
      className="card offer-panel"
      aria-label="Incoming transfer requests"
      role="region"
      aria-live="assertive"
    >
      <h2>
        <ShieldCheck size={16} aria-hidden style={{ verticalAlign: '-3px', marginRight: 6 }} />
        Incoming transfer requests
        <span className="visually-hidden"> — {offers.length} waiting for your decision</span>
      </h2>
      <div className="offer-list">
      {offers.map((offer) => {
        const selected = selectedByBatch.get(offer.batchId) ?? new Set(offer.items.map((_, i) => i));
        const sender = offer.senderName ?? 'A device';
        const singleFile = offer.items.length === 1;
        const totalBytes = offer.items.reduce((total, item) => total + item.size, 0);
        const selectedBytes = offer.items.reduce((total, item, index) => total + (selected.has(index) ? item.size : 0), 0);
        const exceedsMemoryBudget = totalBytes > MAX_IN_MEMORY_RECEIVE_BYTES;
        const saveLargeSingleFileToDisk = canStreamToDisk && singleFile && offer.items[0]!.size > MAX_IN_MEMORY_RECEIVE_BYTES;
        const diskEnabled = canStreamToDisk && (diskByBatch.get(offer.batchId) ?? saveLargeSingleFileToDisk);
        return (
          <div key={offer.batchId} className="offer">
            <p className="offer-intro">
              {offer.secure
                ? `${sender} wants to send you password-protected files:`
                : `${sender} wants to send you:`}
            </p>
            <ul className="offer-items">
              {offer.items.map((item, index) => (
                <li key={`${item.name}-${index}`} className="offer-item">
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.has(index)}
                      onChange={() => toggle(offer.batchId, index, offer.items.length)}
                    />
                    <span className="offer-item-name" title={item.relativePath ?? item.name}>
                      {item.relativePath ?? item.name}
                    </span>
                    <span className="offer-item-size">{formatBytes(item.size)}</span>
                  </label>
                </li>
              ))}
            </ul>
            {canStreamToDisk && singleFile && (
              <label className="dropzone-toggle">
                <input
                  type="checkbox"
                  checked={diskEnabled}
                  onChange={(event) => toggleDisk(offer.batchId, event.target.checked)}
                />
                Save directly to disk (keeps large files out of memory)
              </label>
            )}
            <div className="share-row" style={{ justifyContent: 'flex-start' }}>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => void acceptAll(offer)}
                disabled={selected.size === 0 || (!diskEnabled && selectedBytes > MAX_IN_MEMORY_RECEIVE_BYTES)}
              >
                <CheckCircle2 size={14} aria-hidden /> Accept all
              </button>
              <button
                type="button"
                className="btn btn-sm btn-outline"
                onClick={() => onAcceptSelected(offer.batchId, [...selected])}
                disabled={selected.size === 0 || selectedBytes > MAX_IN_MEMORY_RECEIVE_BYTES}
              >
                Accept selected ({selected.size})
              </button>
              <button type="button" className="btn btn-sm btn-danger" onClick={() => onDecline(offer.batchId)}>
                <XCircle size={14} aria-hidden /> Decline
              </button>
            </div>
            {exceedsMemoryBudget && (
              <p className="hint" role="note">
                This offer exceeds the {formatBytes(MAX_IN_MEMORY_RECEIVE_BYTES)} in-memory receive budget. Save a
                single large file directly to disk, or select a smaller set of files. If this browser cannot save
                directly to disk, accept only a smaller set.
              </p>
            )}
            {offer.secure && (
              <p className="hint">
                <FolderUp size={12} aria-hidden style={{ verticalAlign: '-2px', marginRight: 4 }} />
                This transfer is password-protected. You will be asked for the password after accepting.
              </p>
            )}
          </div>
        );
      })}
      </div>
      {canStreamToDisk && (
        <p className="hint" style={{ marginBottom: 0 }}>
          <HardDrive size={12} aria-hidden style={{ verticalAlign: '-2px', marginRight: 4 }} />
          Tip: for very large files, tick “Save directly to disk” — the transfer writes as it
          downloads instead of holding the file in memory.
        </p>
      )}
    </section>
  );
}
