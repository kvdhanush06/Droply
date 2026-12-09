import type { TransferItem, TransferStatus } from '../../types';
import type { PeerConnection } from '../webrtc/peerConnection';
import {
  CHUNK_SIZE,
  MAX_OFFER_BYTES,
  MAX_QUEUE_FILES,
  MAX_TRANSFERS_PER_SESSION,
  MIN_PBKDF2_ITERATIONS,
  computeTotalChunks,
  createFileHasher,
  bytesToHex,
  generateTransferId,
  parseControlMessage,
  sanitizeFileName,
  sanitizeRelativePath,
  serializeControl,
  offerByteSize,
  unwrapChunkFrame,
  wrapChunkFrame,
  zipEntryName,
  type ControlMessage,
  type FileMeta,
  type OfferDecision,
} from './protocol';
import {
  DEFAULT_CONCURRENT_TRANSFERS,
  MAX_CONCURRENT_TRANSFERS,
  MAX_IN_MEMORY_RECEIVE_BYTES,
  PROTOCOL_VERSION,
} from './constants';
import type { DeviceKind } from './protocol';
import { createChunkSource, type ChunkSource } from './chunkSource';
import { zipInWorker } from './heavyTasks';
import type { DiskWriter } from './diskStreaming';
import { sanitizeDeviceName } from '../../utils/deviceName';
import {
  createAuthChallenge,
  decryptChunk,
  deriveSenderMaterial,
  encryptChunk,
  verifyAuthProof,
  type AesKey,
} from './crypto';

const BUFFER_HIGH_WATER = 4 * 1024 * 1024;
const BUFFER_LOW_WATER = 1024 * 1024;
const PROGRESS_EMIT_INTERVAL_MS = 150;
const MAX_ITEMS_PER_PEER = 64;
const ACK_TIMEOUT_MS = 30_000;
/** Grace wait for the receiver's consent decision. */
export const OFFER_TIMEOUT_MS = 10 * 60 * 1000;
/** Grace wait for the password handshake. */
export const AUTH_TIMEOUT_MS = 5 * 60 * 1000;
/** Pause auto-expiry: paused transfers fail if the link never returns. */
export const RESUME_TIMEOUT_MS = 5 * 60 * 1000;
/**
 * How long the sender waits for the receiver's file-offset alignment reply
 * after re-announcing a resumed transfer. On timeout it continues from its
 * own offset (receiver has no state - it will validate completeness).
 */
export const RESUME_ALIGN_TIMEOUT_MS = 15_000;
/** Upper bound for the tombstone set so teardown bookkeeping can never grow unbounded. */
const MAX_BATCH_TOMBSTONES = 512;
/**
 * Upper bound for retryable-failure records. Records hold a reference to the
 * original File (disk-backed, cheap) plus the send options; zipped bundles
 * are in-memory blobs, so the cap keeps worst-case memory bounded.
 */
const MAX_RETRYABLE_RECORDS = 50;

export interface TransferEngineEvents {
  onTransferUpdate: (item: TransferItem) => void;
  onText: (entry: { id: string; text: string }) => void;
  onOfferReceived: (offer: IncomingOffer) => void;
  onPasswordRequired: (batchId: string) => void;
  /** The receiver (or a timeout) settled a pending offer. */
  onOfferSettled: (batchId: string) => void;
  /** The sender withdrew a pending offer before the receiver answered. */
  onOfferWithdrawn?: (batchId: string) => void;
  /** The peer announced (or changed) its device name via the hello frame. */
  onPeerName?: (name: string | null) => void;
  onPeerIdentity?: (deviceId: string) => void;
  /** The peer announced its device kind (phone/tablet/laptop/desktop). */
  onPeerKind?: (kind: DeviceKind | null) => void;
  onProtocolMismatch?: (received: number) => void;
  /** Receiver side: the password the user entered did not match; it may retry. */
  onAuthFailed?: (batchId: string) => void;
  /** Receiver side: the user declined the password prompt; sender should fail the batch. */
  onAuthDeclined?: (batchId: string) => void;
  /** Sender side: live zip-preparation progress for the batch being built. */
  onZipProgress?: (progress: { phase: 'zip' | 'done'; done: number; total: number }) => void;
}

/** One item the sender intends to transfer. */
export interface OutgoingEntry {
  file: File;
  /** Folder path relative to the dropped root, when the item came from a folder. */
  relativePath?: string;
}

export interface SendOptions {
  /** Zip every file in the batch into a single bundle.zip archive. */
  zip: boolean;
  /** 0 = store (fast), 6 = deflate (smaller). */
  zipLevel: 0 | 6;
  /** When set, the batch is password-protected end to end. */
  password: string | null;
}

export interface InterruptedOffer {
  entries: OutgoingEntry[];
  options: SendOptions;
  transferIds: string[];
}

export interface IncomingOffer {
  batchId: string;
  secure: boolean;
  items: FileMeta[];
}

/** The receiver's answer to one offer. */
export interface OfferResponse {
  decision: OfferDecision;
  /** Indices of accepted items when accepting a subset. */
  selected?: number[];
  /** True when the sender itself withdrew the offer (not a remote decline). */
  localCancel?: boolean;
}

interface OutgoingState {
  item: TransferItem;
  file: File;
  meta: FileMeta;
  transferId: string;
  batchId: string;
  offset: number;
  hasher: ReturnType<typeof createFileHasher>;
  cancelled: boolean;
  paused: boolean;
  /** True while a runSendLoop instance owns this transfer (pause-safe). */
  loopActive: boolean;
  acked: boolean;
  notifyAck: (() => void) | null;
  key: AesKey | null;
  resumeTimer: number | null;
  /** Wakes the send loop waiting for the receiver's resume alignment. */
  offsetWaiter: ((offset: number | null) => void) | null;
  /** Alignment response that arrived synchronously before its waiter was armed. */
  pendingOffset: number | null;
}

interface IncomingState {
  batchId: string;
  item: TransferItem;
  meta: FileMeta;
  memoryParts: BlobPart[];
  chunksReceived: number;
  hasher: ReturnType<typeof createFileHasher>;
  expectedSha256: string | null;
  key: AesKey | null;
  paused: boolean;
  resumeTimer: number | null;
  /** When set, decrypted chunks stream straight to disk instead of RAM. */
  writer: DiskWriter | null;
  memoryReservation: symbol | null;
  /** Prevent repeated file-end frames/callbacks from finalizing twice. */
  finalizing: boolean;
}

let reservedMemoryReceiveBytes = 0;
const memoryReservations = new Map<symbol, number>();
const downloadMemoryReservations = new Map<string, symbol>();

function reserveMemoryReceive(size: number): symbol | null {
  if (reservedMemoryReceiveBytes + size > MAX_IN_MEMORY_RECEIVE_BYTES) return null;
  const reservation = Symbol('in-memory receive');
  memoryReservations.set(reservation, size);
  reservedMemoryReceiveBytes += size;
  return reservation;
}

function releaseMemoryReceive(reservation: symbol | null): void {
  if (!reservation) return;
  const size = memoryReservations.get(reservation);
  if (size === undefined) return;
  reservedMemoryReceiveBytes -= size;
  memoryReservations.delete(reservation);
}

export function releaseDownloadMemory(downloadUrl: string): void {
  const reservation = downloadMemoryReservations.get(downloadUrl);
  if (!reservation) return;
  downloadMemoryReservations.delete(downloadUrl);
  releaseMemoryReceive(reservation);
}

interface AcceptedOffer {
  secure: boolean;
  manifests: Map<string, number>;
  timer: number;
}

/** An accepted item waiting for a free stream slot (concurrency semaphore). */
interface WaitlistEntry {
  batchId: string;
  entry: OutgoingEntry;
  meta: FileMeta;
  key: AesKey | null;
  transferId: string;
  item: TransferItem;
  options: SendOptions;
  paused: boolean;
  resumeTimer: number | null;
}

interface PendingOffer {
  offer: IncomingOffer;
  resolve: (response: OfferResponse & { password?: string }) => void;
  timer: number;
}

interface PendingAuth {
  timer: number;
  expectedProof: Uint8Array | null;
  key: AesKey | null;
  challengeSent: boolean;
  challengeWaiter: ((challenge: { salt: Uint8Array; iterations: number } | null) => void) | null;
  resultWaiter: ((ok: boolean) => void) | null;
  /** Set when the receiver abandoned the prompt; wakes the sender's wait. */
  cancelled: boolean;
}

class RollingMeter {
  /**
   * Samples closer together than this are ignored: renders can fire back to
   * back (e.g. StrictMode double render), and dividing a large byte delta by
   * a near-zero interval produces absurd speeds like "287 GB/s".
   */
  private static readonly MIN_SAMPLE_DT_S = 0.1;
  private lastTime = 0;
  private lastBytes = 0;
  private ema = 0;

  sample(now: number, totalBytes: number): number {
    if (this.lastTime === 0) {
      this.lastTime = now;
      this.lastBytes = totalBytes;
      return 0;
    }
    const dt = (now - this.lastTime) / 1000;
    if (dt < RollingMeter.MIN_SAMPLE_DT_S) return this.ema;
    const delta = totalBytes - this.lastBytes;
    this.lastTime = now;
    this.lastBytes = totalBytes;
    if (delta <= 0) {
      // Stalled (or resumed from a retained offset): decay towards zero
      // instead of reporting a phantom spike.
      this.ema = delta === 0 ? this.ema * 0.7 : this.ema;
      return this.ema;
    }
    const instant = delta / dt;
    this.ema = this.ema === 0 ? instant : this.ema * 0.7 + instant * 0.3;
    return this.ema;
  }
}

/**
 * Drives the application-level transfer protocol over one peer's data
 * channel: batch consent offers, password handshake, metadata, chunked
 * binary streaming with backpressure and workers, ACKs, cancellation,
 * pause/resume and text messages.
 */
export class TransferEngine {
  private readonly peer: PeerConnection;
  /** Event sinks, wired once at construction. */
  readonly events: TransferEngineEvents;
  private readonly outgoing = new Map<string, OutgoingState>();
  private readonly incoming = new Map<string, IncomingState>();
  private readonly offers = new Map<string, PendingOffer>();
  /** Only manifests the user accepted may create incoming transfer state. */
  private readonly acceptedOffers = new Map<string, AcceptedOffer>();
  private reservedIncomingFileCount = 0;
  /** batchId -> disk writer created during the consent gesture. */
  private readonly pendingWriters = new Map<string, DiskWriter>();
  private readonly auths = new Map<string, PendingAuth>();
  private readonly emitTimes = new Map<string, number>();
  private readonly queue: { entries: OutgoingEntry[]; options: SendOptions; replacesTransferIds?: string[] }[] = [];
  private transferCount = 0;
  /** One speed meter per transfer; sharing a single meter across transfers corrupts every reading. */
  private readonly meters = new Map<string, RollingMeter>();
  /** transferId -> batchId for items still awaiting the receiver's consent. */
  private readonly consentBatches = new Map<string, string>();
  /** Auth challenges that arrived before the sender armed its waiter (retries). */
  private readonly earlyChallenges = new Map<string, { salt: Uint8Array; iterations: number }>();
  /** Auth results that arrived before the sender armed its waiter. */
  private readonly earlyResults = new Map<string, boolean>();
  /**
   * Batch IDs that were torn down locally (user cancel, password abandon,
   * sender withdrawal). Tombstones make teardown final: a late password
   * submission must never resurrect a dead batch. Bounded by MAX_BATCH_TOMBSTONES.
   */
  private readonly batchTombstones = new Set<string>();
  /** transferId -> everything needed to re-offer a failed transfer. */
  private readonly retryable = new Map<string, { entry: OutgoingEntry; options: SendOptions }>();
  private readonly pendingOfferSources = new Map<string, InterruptedOffer>();
  /** transferId -> original enrollment context for parked-work migration. */
  private readonly streamContext = new Map<string, { entry: OutgoingEntry; options: SendOptions }>();
  private disposed = false;
  private readonly chunkSource: ChunkSource;
  private batchCounter = 0;
  private resuming = false;
  private frameChain: Promise<void> = Promise.resolve();

  constructor(peer: PeerConnection, events: TransferEngineEvents, chunkSource?: ChunkSource) {
    this.peer = peer;
    this.events = events;
    this.chunkSource = chunkSource ?? createChunkSource(2);
  }

  // ---- sender queue -------------------------------------------------------

  /**
   * Queues a batch for sending; the consent offer goes out immediately.
   *
   * Multiple batches may wait for the receiver's consent at the same time —
   * the receiver accepts them one by one. Only the actual byte streaming is
   * serialized per peer, so a second file goes to "waiting" right away and
   * starts streaming as soon as the first one finishes.
   */
  enqueue(entries: OutgoingEntry[], options: SendOptions, replacesTransferIds?: string | string[]): boolean {
    if (this.disposed || entries.length === 0) return false;
    if (this.queue.length >= MAX_QUEUE_FILES) return false;
    const replacements = typeof replacesTransferIds === 'string' ? [replacesTransferIds] : replacesTransferIds;
    this.queue.push({ entries, options, ...(replacements ? { replacesTransferIds: replacements } : {}) });
    void this.dispatchQueue();
    return true;
  }

  private makeBatchId(): string {
    this.batchCounter += 1;
    return `b${Date.now().toString(36)}${this.batchCounter}${generateTransferId()}`;
  }

  private dispatching = false;

  /**
   * Concurrency semaphore: up to `concurrency` files stream in parallel per
   * peer. Chunks carry their transfer id in a binary envelope, so streams
   * interleave on the one ordered channel without ambiguity. Accepted items
   * wait in `streamWaitlist` (in enrollment order) until a slot frees up.
   */
  private readonly streamWaitlist: WaitlistEntry[] = [];
  private activeStreams = 0;
  private concurrency: number = DEFAULT_CONCURRENT_TRANSFERS;

  setConcurrency(value: number): void {
    const next = Math.min(Math.max(1, Math.round(value)), MAX_CONCURRENT_TRANSFERS);
    if (next === this.concurrency) return;
    this.concurrency = next;
    this.pump();
  }

  getConcurrency(): number {
    return this.concurrency;
  }

  /** Starts every waiting stream that fits into the concurrency budget. */
  private pump(): void {
    if (this.disposed || !this.peer.isChannelOpen()) return;
    while (this.activeStreams < this.concurrency && this.streamWaitlist.length > 0) {
      const index = this.streamWaitlist.findIndex((entry) => !entry.paused);
      if (index === -1) break; // everything waiting is user-paused
      const [next] = this.streamWaitlist.splice(index, 1);
      this.activeStreams += 1;
      next!.item.queuedForStream = false;
      void this.streamItem(next!.batchId, next!.entry, next!.meta, next!.key, next!.transferId, next!.item).finally(
        () => {
          this.activeStreams -= 1;
          this.streamContext.delete(next!.transferId);
          if (next!.item.status === 'failed') {
            this.rememberRetryable(next!.entry, next!.options, next!.transferId);
          }
          this.pump();
        },
      );
    }
  }

  /** Moves a queued item one slot up (-1) or down (+1) in the waitlist. */
  moveQueued(transferId: string, delta: number): boolean {
    const index = this.streamWaitlist.findIndex((entry) => entry.transferId === transferId);
    if (index < 0) return false;
    const target = index + delta;
    if (target < 0 || target >= this.streamWaitlist.length) return false;
    const list = this.streamWaitlist;
    const tmp = list[index]!;
    list[index] = list[target]!;
    list[target] = tmp;
    return true;
  }

  private async dispatchQueue(): Promise<void> {
    // Batches leave the queue immediately so every chosen file shows its
    // consent offer right away. Inside sendBatch the offer/auth phases run
    // concurrently per batch; only the byte streaming itself is serialized
    // per peer via the stream gate above.
    if (this.dispatching) return;
    this.dispatching = true;
    try {
      while (this.queue.length > 0 && !this.disposed && !this.resuming) {
        if (!this.peer.isChannelOpen()) return;
        const batch = this.queue.shift()!;
        void this.sendBatch(batch.entries, batch.options, batch.replacesTransferIds);
      }
    } finally {
      this.dispatching = false;
    }
  }

  /**
   * Builds the final File list for a batch, zipping when requested. The zip
   * runs in a worker with per-file progress so the UI stays responsive and
   * shows live feedback while the archive is prepared.
   */
  private async materialize(entries: OutgoingEntry[], options: SendOptions): Promise<OutgoingEntry[]> {
    if (!options.zip) return entries;
    const treeNames = entries.map((entry) => zipEntryName(entry.relativePath, entry.file.name));
    this.events.onZipProgress?.({ phase: 'zip', done: 0, total: entries.length });
    const blob = await zipInWorker(
      entries.map((entry) => entry.file),
      treeNames,
      options.zipLevel,
      (done, total) => this.events.onZipProgress?.({ phase: 'zip', done, total }),
    );
    const bundled = [{ file: new File([blob], 'bundle.zip', { type: 'application/zip' }) }];
    this.events.onZipProgress?.({ phase: 'done', done: 1, total: 1 });
    return bundled;
  }

  /** Runs one queued batch through consent + (optional) password + streaming. */
  private async sendBatch(entries: OutgoingEntry[], options: SendOptions, replacesTransferIds?: string[]): Promise<void> {
    if (this.transferCount >= MAX_TRANSFERS_PER_SESSION) return;
    if (!this.peer.isChannelOpen()) return;

    let items: OutgoingEntry[];
    try {
      items = await this.materialize(entries, options);
    } catch (err) {
      const item = this.makeItem(generateTransferId(), 'bundle.zip', 0, 'outgoing');
      item.status = 'failed';
      item.error = err instanceof Error ? err.message : 'Could not create the zip archive.';
      this.emit(item, true);
      return;
    }

    const batchId = this.makeBatchId();
    const metas: FileMeta[] = items.map((entry) => ({
      name: sanitizeFileName(entry.file.name || 'droply-file'),
      relativePath: entry.relativePath ? sanitizeRelativePath(entry.relativePath) : undefined,
      size: entry.file.size,
      mimeType: entry.file.type || 'application/octet-stream',
      chunkSize: CHUNK_SIZE,
      totalChunks: computeTotalChunks(entry.file.size, CHUNK_SIZE),
    }));

    // 1. Consent: nothing flows until the receiver accepts.
    const offer = { type: 'offer' as const, batchId, secure: options.password !== null, items: metas };
    if (offerByteSize(offer) > MAX_OFFER_BYTES) {
      this.failBatchLocally(metas, 'The file list is too large for one batch. Send fewer files at once.', {
        items,
        options,
      });
      return;
    }
    // Sender-side feedback: every offered item shows as pending consent.
    const transferIds = metas.map(() => generateTransferId());
    const pendingItems = metas.map((meta, index) => {
      const item = this.makeItem(transferIds[index]!, meta.name, meta.size, 'outgoing');
      if (meta.relativePath) item.name = meta.relativePath;
      item.status = 'queued';
      item.paused = false;
      item.secure = options.password !== null;
      item.zipped = options.zip;
      item.error = 'Waiting for the receiving device to accept…';
      const replacesTransferId = replacesTransferIds?.[index];
      if (replacesTransferId) item.replacesTransferId = replacesTransferId;
      this.consentBatches.set(item.transferId, batchId);
      this.emit(item, true);
      return item;
    });

    this.pendingOfferSources.set(batchId, { entries: items, options: { ...options, zip: false }, transferIds });
    const response = await this.requestOfferDecision(batchId, offer);
    this.pendingOfferSources.delete(batchId);
    for (const id of transferIds) this.consentBatches.delete(id);
    if (response.decision !== 'accepted') {
      for (const [index, item] of pendingItems.entries()) {
        item.status = 'cancelled';
        item.error = response.localCancel ? 'Cancelled.' : 'Declined by the receiving device.';
        if (!response.localCancel) this.rememberRetryable(items[index]!, { ...options, zip: false }, item.transferId);
        this.emit(item, true);
      }
      return;
    }

    const selected = new Set(response.selected ?? metas.map((_, index) => index));
    const accepted = metas
      .map((meta, index) => ({ entry: items[index]!, meta, transferId: transferIds[index]!, item: pendingItems[index]! }))
      .filter((_, index) => selected.has(index));
    for (const [index, item] of pendingItems.entries()) {
      if (!selected.has(index)) {
        item.status = 'cancelled';
        item.error = 'Not selected by the receiving device.';
        this.emit(item, true);
      }
    }
    if (accepted.length === 0) return;

    // Failed accepted items keep everything needed to re-offer them, so the
    // UI can offer a one-click Retry.
    const rememberFailedRetries = () => {
      for (const entry of accepted) {
        if (entry.item.status === 'failed') {
          this.rememberRetryable(entry.entry, options, entry.item.transferId);
        }
      }
    };

    // Secure batches: the consent card must not keep saying "waiting for the
    // receiving device to accept" while the password handshake runs.
    if (options.password !== null) {
      for (const pending of accepted.map((entry) => entry.item)) {
        pending.error = 'Checking the password with the receiving device…';
        this.emit(pending, true);
      }
    }

    // 2. Password handshake for secure batches. The receiver may retry a
    // wrong password a few times; each retry is a fresh challenge round.
    let key: AesKey | null = null;
    if (options.password !== null) {
      const MAX_AUTH_ATTEMPTS = 3;
      for (let attempt = 1; ; attempt += 1) {
        const challenge = await this.waitForAuthChallenge(batchId);
        if (!challenge) {
          // The receiver never completed (or abandoned) the password entry,
          // or the sender cancelled while waiting: settle the items so the
          // sender UI does not sit at "waiting" forever.
          const locallyCancelled = this.batchTombstones.has(batchId);
          for (const pending of pendingItems) {
            pending.status = locallyCancelled ? 'cancelled' : 'failed';
            pending.error = locallyCancelled
              ? 'Cancelled.'
              : 'The password step was not completed on the receiving device.';
            this.emit(pending, true);
          }
          if (!locallyCancelled) rememberFailedRetries();
          return;
        }
        // Arm the result waiter BEFORE sending the verify frame: frame
        // delivery can be synchronous (fast local loops), and the result must
        // never arrive before its waiter exists.
        const resultPromise = this.waitForAuthResult(batchId);
        // The receiver chooses the salt and the iteration count. We take its
        // salt, but not its cost factor: a peer asking for 1000 rounds would
        // make its own password trivially guessable, and the receiver is not
        // the only party who has to live with that.
        const iterations = Math.max(MIN_PBKDF2_ITERATIONS, challenge.iterations);
        const { proof, key: derivedKey } = await deriveSenderMaterial(
          options.password,
          challenge.salt,
          iterations,
        );
        if (!this.waitForAuthNotCancelled(batchId)) {
          // The receiver abandoned the prompt (or the sender cancelled) while
          // we were deriving the proof.
          const locallyCancelled = this.batchTombstones.has(batchId);
          for (const pending of pendingItems) {
            pending.status = locallyCancelled ? 'cancelled' : 'failed';
            pending.error = locallyCancelled
              ? 'Cancelled.'
              : 'The password step was not completed on the receiving device.';
            this.emit(pending, true);
          }
          if (!locallyCancelled) rememberFailedRetries();
          return;
        }
        this.peer.sendText(serializeControl({ type: 'auth-verify', batchId, proof: [...proof] }));
        const ok = await resultPromise;
        if (ok) {
          key = derivedKey;
          break;
        }
        if (attempt >= MAX_AUTH_ATTEMPTS || this.disposed) {
          // Fail the items already shown to the user (pre-consent cards keep
          // their ids; do not orphan them and create fresh ones).
          for (const pending of pendingItems) {
            pending.status = 'failed';
            pending.error = 'The receiving device reported the password did not match.';
            this.emit(pending, true);
          }
          rememberFailedRetries();
          return;
        }
        // Otherwise the receiver is retrying: wait for its next challenge.
      }
    }

    // 3. Enroll every accepted item into the stream waitlist. The pump
    // starts up to `concurrency` of them in enrollment order; chunk frames
    // carry their transfer id so parallel streams interleave safely.
    for (const acceptedEntry of accepted) {
      if (this.disposed || !this.peer.isChannelOpen() || this.transferCount >= MAX_TRANSFERS_PER_SESSION) return;
      acceptedEntry.item.queuedForStream = true;
      this.emit(acceptedEntry.item, true);
      this.streamContext.set(acceptedEntry.transferId, { entry: acceptedEntry.entry, options });
      this.streamWaitlist.push({
        batchId,
        entry: acceptedEntry.entry,
        meta: acceptedEntry.meta,
        key,
        transferId: acceptedEntry.transferId,
        item: acceptedEntry.item,
        options,
        paused: false,
        resumeTimer: null,
      });
    }
    this.pump();
  }

  private failBatchLocally(
    metas: FileMeta[],
    message: string,
    retry?: { items: OutgoingEntry[]; options: SendOptions },
  ): void {
    for (const [index, meta] of metas.entries()) {
      const item = this.makeItem(generateTransferId(), meta.name, meta.size, 'outgoing');
      item.status = 'failed';
      item.error = message;
      this.emit(item, true);
      const entry = retry?.items[index];
      if (retry && entry) this.rememberRetryable(entry, retry.options, item.transferId);
    }
  }

  private requestOfferDecision(batchId: string, offer: Extract<ControlMessage, { type: 'offer' }>): Promise<OfferResponse> {
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.offers.delete(batchId);
        resolve({ decision: 'declined' });
      }, OFFER_TIMEOUT_MS);
      this.offers.set(batchId, {
        offer: { batchId, secure: offer.secure, items: offer.items },
        resolve: (result) => {
          window.clearTimeout(timer);
          resolve(result);
        },
        timer,
      });
      this.peer.sendText(serializeControl(offer));
    });
  }

  /**
   * Arms a waiter for the receiver's auth-cancel frame. Returns false
   * immediately when the batch was already cancelled, so a sender racing a
   * receiver that abandoned the prompt never waits out the full timeout.
   */
  private waitForAuthNotCancelled(batchId: string): boolean {
    const auth = this.auths.get(batchId);
    if (auth?.cancelled) return false;
    auth?.challengeWaiter?.(null);
    return true;
  }

  private waitForAuthChallenge(batchId: string): Promise<{ salt: Uint8Array; iterations: number } | null> {
    // A tombstoned (cancelled/withdrawn) batch never receives a challenge.
    if (this.batchTombstones.has(batchId)) return Promise.resolve(null);
    const early = this.earlyChallenges.get(batchId);
    if (early) {
      this.earlyChallenges.delete(batchId);
      return Promise.resolve(early);
    }
    return new Promise((resolve) => {
      let auth = this.auths.get(batchId);
      if (!auth) {
        auth = {
          timer: 0,
          expectedProof: null,
          key: null,
          challengeSent: false,
          challengeWaiter: null,
          resultWaiter: null,
          cancelled: false,
        };
        this.auths.set(batchId, auth);
      }
      const timer = window.setTimeout(() => {
        auth!.challengeWaiter = null;
        resolve(null);
      }, AUTH_TIMEOUT_MS);
      auth.challengeWaiter = (challenge) => {
        window.clearTimeout(timer);
        resolve(challenge);
      };
    });
  }

  private waitForAuthResult(batchId: string): Promise<boolean> {
    if (this.batchTombstones.has(batchId)) return Promise.resolve(false);
    const early = this.earlyResults.get(batchId);
    if (early !== undefined) {
      this.earlyResults.delete(batchId);
      this.auths.delete(batchId);
      return Promise.resolve(early);
    }
    return new Promise((resolve) => {
      const auth = this.auths.get(batchId);
      if (!auth) {
        resolve(false);
        return;
      }
      const timer = window.setTimeout(() => {
        auth.resultWaiter = null;
        resolve(false);
      }, AUTH_TIMEOUT_MS);
      auth.resultWaiter = (ok) => {
        window.clearTimeout(timer);
        this.auths.delete(batchId);
        resolve(ok);
      };
    });
  }

  private makeItem(transferId: string, name: string, size: number, direction: 'outgoing' | 'incoming'): TransferItem {
    return {
      transferId,
      peerId: '',
      peerName: null,
      direction,
      name,
      size,
      mimeType: 'application/octet-stream',
      status: 'active',
      bytesTransferred: 0,
      error: null,
      paused: false,
      secure: false,
      zipped: false,
      downloadUrl: null,
    };
  }

  // ---- receiver side -------------------------------------------------------

  /**
   * Entry point for every DataChannel frame. Frames are processed through a
   * serial promise chain: chunk decryption is async, and without ordering,
   * a file-end control frame could overtake the chunk still being
   * decrypted ahead of it.
   */
  handlePeerData(data: string | ArrayBuffer): void {
    if (this.disposed) return;
    this.frameChain = this.frameChain
      .then(() => this.processData(data))
      .catch(() => undefined); // one bad frame never kills the chain
  }

  private async processData(data: string | ArrayBuffer): Promise<void> {
    if (typeof data === 'string') {
      const message = parseControlMessage(data);
      if (message) {
        this.handleControl(message);
      } else {
        try {
          const raw = JSON.parse(data) as { type?: unknown; protocol?: unknown };
          if (raw.type === 'hello' && typeof raw.protocol === 'number' && raw.protocol !== PROTOCOL_VERSION) {
            this.events.onProtocolMismatch?.(raw.protocol);
          }
        } catch {
          // Invalid frames are ignored; this probe exists only to explain a
          // recognized but incompatible DataChannel protocol handshake.
        }
      }
      return;
    }
    await this.handleChunk(data);
  }

  private handleControl(message: ControlMessage): void {
    switch (message.type) {
      case 'hello':
        this.events.onPeerName?.(message.name ? sanitizeDeviceName(message.name) : null);
        if (message.deviceId) this.events.onPeerIdentity?.(message.deviceId);
        this.events.onPeerKind?.(message.kind ?? null);
        return;
      case 'offer':
        this.onOffer(message);
        return;
      case 'offer-response':
        this.onOfferResponse(message);
        return;
      case 'auth-challenge':
        this.onAuthChallenge(message);
        return;
      case 'auth-verify':
        this.onAuthVerify(message);
        return;
      case 'auth-result':
        this.onAuthResult(message);
        return;
      case 'auth-cancel':
        this.onAuthCancel(message);
        return;
      case 'text':
        this.events.onText({ id: message.id, text: message.text });
        return;
      case 'file-start':
        this.onFileStart(message);
        return;
      case 'file-end':
        this.onFileEnd(message.transferId, message.sha256);
        return;
      case 'file-offset':
        this.onFileOffset(message.transferId, message.offset);
        return;
      case 'transfer-ack':
        this.onAck(message.transferId);
        return;
      case 'transfer-cancel':
        this.onRemoteCancel(message.transferId);
        return;
      case 'transfer-error':
        this.onRemoteError(message.transferId, message.message);
        return;
    }
  }

  /** Takes consent-waiting file sources before a room peer is removed. */
  takePendingOffersForReconnect(): InterruptedOffer[] {
    const pending = [...this.pendingOfferSources.values()];
    this.pendingOfferSources.clear();
    return pending;
  }

  private onOffer(message: Extract<ControlMessage, { type: 'offer' }>): void {
    if (
      this.offers.size >= MAX_ITEMS_PER_PEER ||
      this.offers.has(message.batchId) ||
      this.acceptedOffers.has(message.batchId)
    ) {
      this.peer.sendText(serializeControl({ type: 'offer-response', batchId: message.batchId, decision: 'declined' }));
      return;
    }
    const offer: IncomingOffer = { batchId: message.batchId, secure: message.secure, items: message.items };
    const timer = window.setTimeout(() => {
      if (this.offers.delete(message.batchId)) {
        this.events.onOfferSettled(message.batchId);
        this.peer.sendText(
          serializeControl({ type: 'offer-response', batchId: message.batchId, decision: 'declined' }),
        );
      }
    }, OFFER_TIMEOUT_MS);
    this.offers.set(message.batchId, {
      offer,
      timer,
      resolve: (response) => {
        window.clearTimeout(timer);
        // Always answer the sender on the wire first: its decision promise
        // must resolve so it can move on to the (optional) auth phase.
        const wire: ControlMessage = {
          type: 'offer-response',
          batchId: message.batchId,
          decision: response.decision,
          ...(response.selected !== undefined ? { items: response.selected } : {}),
        };
        this.peer.sendText(serializeControl(wire));
        if (response.decision === 'accepted' && message.secure) {
          // Secure batches: wait for the password UI, then challenge the
          // sender. The challenge goes out from submitPassword().
          const auth = this.ensureAuth(message.batchId);
          window.clearTimeout(auth.timer);
          auth.timer = window.setTimeout(() => {
            this.auths.delete(message.batchId);
          }, AUTH_TIMEOUT_MS);
          this.events.onPasswordRequired(message.batchId);
        }
      },
    });
    this.events.onOfferReceived(offer);
  }  private onOfferResponse(message: Extract<ControlMessage, { type: 'offer-response' }>): void {
    const pending = this.offers.get(message.batchId);
    if (!pending) {
      // No pending offer here means we already answered (accepted) and the
      // batch is in its password phase. A sender withdrawal must still tear
      // that phase down — otherwise the password prompt would hang around
      // for a batch that can never arrive.
      if (message.decision === 'declined' && message.withdrawn === true) {
        this.withdrawAcceptedBatch(message.batchId);
        this.events.onOfferWithdrawn?.(message.batchId);
      }
      return;
    }
    this.offers.delete(message.batchId);
    // The sender withdrew (cancelled) or the decision arrived twice: either
    // way the card must leave the receiver's UI instead of lingering forever.
    if (message.decision !== 'declined' || message.withdrawn !== true) {
      this.events.onOfferSettled(message.batchId);
    } else {
      this.events.onOfferWithdrawn?.(message.batchId);
    }
    pending.resolve({ decision: message.decision, selected: message.items, localCancel: message.withdrawn === true });
  }

  /**
   * Receiver side: a sender's withdrawal that raced past our own answer
   * (we accepted, the sender cancelled before any data flowed). Tears down
   * the accepted-but-not-yet-streaming batch so no password entry, auth
   * state or stale card survives it.
   */
  withdrawAcceptedBatch(batchId: string): void {
    this.clearAcceptedOffer(batchId);
    this.cancelBatch(batchId, false);
    const auth = this.auths.get(batchId);
    if (auth) {
      window.clearTimeout(auth.timer);
      this.auths.delete(batchId);
    }
    this.rememberTombstone(batchId);
  }

  /**
   * Receiver UI answers a pending offer. Returns false when the offer is
   * gone. A disk writer (from showSaveFilePicker during the consent click)
   * streams the batch's first file straight to disk.
   */
  respondToOffer(batchId: string, response: OfferResponse, password?: string, writer?: DiskWriter | null): boolean {
    const pending = this.offers.get(batchId);
    if (!pending) {
      if (writer) void writer.abort?.().catch(() => undefined);
      return false;
    }
    this.offers.delete(batchId);
    // A writer only makes sense when something is actually going to stream.
    // Accepting everything leaves `selected` undefined rather than empty, so
    // an explicitly empty list is the only "accepted nothing" case.
    const accepting =
      response.decision === 'accepted' && (response.selected === undefined || response.selected.length > 0);
    const selected = response.selected ?? pending.offer.items.map((_, index) => index);
    const validSelection =
      new Set(selected).size === selected.length &&
      selected.every((index) => Number.isInteger(index) && index >= 0 && index < pending.offer.items.length);
    const canReserve = this.reservedIncomingFileCount + selected.length <= MAX_QUEUE_FILES;
    const accepted = accepting && validSelection && canReserve;
    const finalResponse: OfferResponse = accepted ? response : { decision: 'declined' };
    if (accepted) {
      this.rememberAcceptedOffer(batchId, pending.offer.secure, selected.map((index) => pending.offer.items[index]!));
    }
    if (writer && accepted) this.pendingWriters.set(batchId, writer);
    else if (writer) void writer.abort?.().catch(() => undefined);
    this.events.onOfferSettled(batchId);
    pending.resolve({ ...finalResponse, ...(accepted ? { password } : {}) });
    return true;
  }

  private rememberAcceptedOffer(batchId: string, secure: boolean, items: FileMeta[]): void {
    if (items.length === 0) return;
    const manifests = new Map<string, number>();
    for (const item of items) {
      const key = fileMetaKey(item);
      manifests.set(key, (manifests.get(key) ?? 0) + 1);
    }
    const accepted: AcceptedOffer = { secure, manifests, timer: 0 };
    this.acceptedOffers.set(batchId, accepted);
    this.reservedIncomingFileCount += items.length;
    this.scheduleAcceptedOfferExpiry(batchId, accepted);
  }

  private scheduleAcceptedOfferExpiry(batchId: string, accepted: AcceptedOffer): void {
    window.clearTimeout(accepted.timer);
    accepted.timer = window.setTimeout(() => {
      const activeBatch = [...this.incoming.values()].some((state) => state.batchId === batchId);
      if (activeBatch) this.scheduleAcceptedOfferExpiry(batchId, accepted);
      else this.clearAcceptedOffer(batchId);
    }, OFFER_TIMEOUT_MS);
  }

  private clearAcceptedOffer(batchId: string): void {
    const accepted = this.acceptedOffers.get(batchId);
    if (!accepted) return;
    window.clearTimeout(accepted.timer);
    for (const count of accepted.manifests.values()) this.reservedIncomingFileCount -= count;
    this.acceptedOffers.delete(batchId);
  }

  private consumeAcceptedManifest(batchId: string, file: FileMeta): boolean {
    const accepted = this.acceptedOffers.get(batchId);
    const key = fileMetaKey(file);
    const count = accepted?.manifests.get(key) ?? 0;
    if (count === 0) return false;
    if (count === 1) accepted!.manifests.delete(key);
    else accepted!.manifests.set(key, count - 1);
    this.reservedIncomingFileCount -= 1;
    if (accepted!.manifests.size === 0) this.clearAcceptedOffer(batchId);
    return true;
  }

  /**
   * Receiver UI submits the password for a secure batch; sends the challenge.
   * Never throws: derivation failures (unsupported browser, unset crypto)
   * surface as `false` so the UI can offer a retry instead of crashing.
   */
  async submitPassword(batchId: string, password: string): Promise<boolean> {
    // Teardown is final: a withdrawn/cancelled batch cannot be revived by a
    // late password entry, so no new auth state may be created for it.
    if (this.batchTombstones.has(batchId)) return false;
    let auth = this.auths.get(batchId);
    if (!auth) {
      // The offer's accept path should have created this entry. Re-create it
      // defensively so a desynchronized UI can never leave the password
      // prompt stuck with no challenge ever going out.
      auth = this.ensureAuth(batchId);
      window.clearTimeout(auth.timer);
      auth.timer = window.setTimeout(() => {
        this.auths.delete(batchId);
      }, AUTH_TIMEOUT_MS);
    }
    if (auth.challengeSent || auth.key !== null) return false;
    let derived: Awaited<ReturnType<typeof createAuthChallenge>>;
    try {
      derived = await createAuthChallenge(password);
    } catch {
      // No usable crypto on this origin (or a derivation failure): report
      // failure so the prompt re-opens with a clear error instead of hanging.
      return false;
    }
    auth.expectedProof = derived.expectedProof;
    auth.key = derived.key;
    auth.challengeSent = true;
    try {
      this.peer.sendText(
        serializeControl({
          type: 'auth-challenge',
          batchId,
          salt: [...derived.challenge.salt],
          iterations: derived.challenge.iterations,
        }),
      );
    } catch {
      // The channel died between UI and send: reset the entry so the user
      // can retry once the link returns instead of erroring forever.
      auth.expectedProof = null;
      auth.key = null;
      auth.challengeSent = false;
      return false;
    }
    return true;
  }

  private ensureAuth(batchId: string): PendingAuth {
    let auth = this.auths.get(batchId);
    if (!auth) {
      auth = {
        timer: 0,
        expectedProof: null,
        key: null,
        challengeSent: false,
        challengeWaiter: null,
        resultWaiter: null,
        cancelled: false,
      };
      this.auths.set(batchId, auth);
    }
    return auth;
  }

  private onAuthChallenge(message: Extract<ControlMessage, { type: 'auth-challenge' }>): void {
    const auth = this.auths.get(message.batchId);
    if (!auth || !auth.challengeWaiter) {
      // No waiter armed yet (receiver retried quickly): stash the challenge
      // so the next waitForAuthChallenge picks it up instead of dropping it.
      this.earlyChallenges.set(message.batchId, {
        salt: new Uint8Array(message.salt),
        iterations: message.iterations,
      });
      return;
    }
    const waiter = auth.challengeWaiter;
    auth.challengeWaiter = null;
    waiter({ salt: new Uint8Array(message.salt), iterations: message.iterations });
  }

  private onAuthVerify(message: Extract<ControlMessage, { type: 'auth-verify' }>): void {
    const auth = this.auths.get(message.batchId);
    if (!auth || !auth.expectedProof || !auth.key) return;
    const ok = verifyAuthProof(new Uint8Array(message.proof), auth.expectedProof);
    this.peer.sendText(serializeControl({ type: 'auth-result', batchId: message.batchId, ok }));
    if (ok) {
      window.clearTimeout(auth.timer);
    } else {
      // Wrong password: let the receiver retry instead of leaving the
      // password prompt stuck. The sender fails its pending items.
      auth.expectedProof = null;
      auth.key = null;
      auth.challengeSent = false;
      window.clearTimeout(auth.timer);
      auth.timer = window.setTimeout(() => {
        this.auths.delete(message.batchId);
      }, AUTH_TIMEOUT_MS);
      this.events.onAuthFailed?.(message.batchId);
    }
  }

  private onAuthCancel(message: Extract<ControlMessage, { type: 'auth-cancel' }>): void {
    this.clearAcceptedOffer(message.batchId);
    // Sender side: the receiver abandoned the password prompt. Wake the
    // waiting handshake so the pending items fail promptly instead of
    // sitting at "waiting" until the 5-minute auth timeout.
    const auth = this.auths.get(message.batchId);
    if (auth) {
      auth.cancelled = true;
      window.clearTimeout(auth.timer);
      const waiter = auth.challengeWaiter;
      auth.challengeWaiter = null;
      waiter?.(null);
      const resultWaiter = auth.resultWaiter;
      auth.resultWaiter = null;
      resultWaiter?.(false);
      this.auths.delete(message.batchId);
    }
    // Also settle any still-pending offer on the sending side.
    const pending = this.offers.get(message.batchId);
    if (pending) {
      this.offers.delete(message.batchId);
      window.clearTimeout(pending.timer);
      pending.resolve({ decision: 'declined', localCancel: false });
    }
    this.events.onOfferWithdrawn?.(message.batchId);
  }

  /**
   * Receiver side: abandon the password prompt for a batch. Notifies the
   * sender via an explicit auth-cancel frame (its pending items fail
   * promptly) and clears local auth state.
   */
  cancelPassword(batchId: string): boolean {
    const auth = this.auths.get(batchId);
    if (!auth) return false;
    this.clearAcceptedOffer(batchId);
    window.clearTimeout(auth.timer);
    this.auths.delete(batchId);
    this.rememberTombstone(batchId);
    if (this.peer.isChannelOpen()) {
      try {
        this.peer.sendText(serializeControl({ type: 'auth-cancel', batchId }));
      } catch {
        /* channel may already be gone */
      }
    }
    return true;
  }

  private onAuthResult(message: Extract<ControlMessage, { type: 'auth-result' }>): void {
    const auth = this.auths.get(message.batchId);
    if (!auth) {
      // A result racing ahead of its waiter (e.g. a localhost loop): hold it
      // briefly so the waiter's first check picks it up instead of hanging.
      this.earlyResults.set(message.batchId, message.ok);
      return;
    }
    const waiter = auth.resultWaiter;
    auth.resultWaiter = null;
    waiter?.(message.ok);
  }

  private onFileStart(message: Extract<ControlMessage, { type: 'file-start' }>): void {
    if (message.offset > message.file.size) {
      this.sendTransferError(message.transferId, 'The file offset is invalid.');
      return;
    }
    const auth = this.auths.get(message.batchId);
    // Keep the auth entry: a batch streams its files one by one, so files
    // 2..N of a secure batch still need the key. It is cleaned up when the
    // LAST item of the batch finishes (see finalizeFileEnd / failIncoming).
    if (auth && auth.key !== null) {
      window.clearTimeout(auth.timer);
      // Arm a fresh timeout so the entry cannot leak if the stream dies.
      auth.timer = window.setTimeout(() => {
        this.auths.delete(message.batchId);
      }, AUTH_TIMEOUT_MS);
    }
    const existing = this.incoming.get(message.transferId);
    if (existing) {
      if (existing.batchId !== message.batchId || fileMetaKey(existing.meta) !== fileMetaKey(message.file)) {
        this.sendTransferError(message.transferId, 'The transfer does not match its accepted offer.');
        return;
      }
      if (existing.memoryReservation === null && existing.writer === null) {
        const writer = this.pendingWriters.get(message.batchId) ?? null;
        if (writer) {
          this.pendingWriters.delete(message.batchId);
          existing.writer = writer;
          existing.item.savedToDisk = true;
        } else {
          existing.memoryReservation = reserveMemoryReceive(message.file.size);
          if (!existing.memoryReservation) {
            this.sendTransferError(message.transferId, 'This receive would exceed the in-memory safety limit. Choose direct-to-disk saving or fewer files.');
            this.failIncoming(message.transferId, 'failed', 'This transfer exceeds the safe in-memory receive limit.');
            return;
          }
        }
      }
      // Resume: the sender restarted a transfer we already know about. Keep
      // the received prefix and tell the sender exactly where to continue so
      // no gap can open across the dropped link.
      existing.paused = false;
      if (existing.resumeTimer !== null) {
        window.clearTimeout(existing.resumeTimer);
        existing.resumeTimer = null;
      }
      existing.item.error = null;
      this.emit(existing.item, true);
      this.replyFileOffset(message.transferId, existing.item.bytesTransferred);
      return;
    }
    if (this.incoming.size >= MAX_ITEMS_PER_PEER) {
      this.sendTransferError(message.transferId, 'Too many concurrent incoming transfers.');
      return;
    }
    const accepted = this.acceptedOffers.get(message.batchId);
    if (!accepted?.manifests.has(fileMetaKey(message.file))) {
      this.sendTransferError(message.transferId, 'The file was not included in an accepted offer.');
      return;
    }
    if (accepted.secure && !auth?.key) {
      this.sendTransferError(message.transferId, 'Password verification is required before receiving this file.');
      return;
    }
    if (message.offset > 0 && !this.consumeAcceptedManifest(message.batchId, message.file)) return;
    const item = this.makeItem(message.transferId, message.file.name, message.file.size, 'incoming');
    if (message.file.relativePath) item.name = message.file.relativePath;
    if (message.offset > 0) {
      // The sender is resuming but we hold no state for this transfer (e.g.
      // the page was reloaded). Answer with offset 0 so it restarts the file
      // from the beginning instead of leaving a hole.
      item.bytesTransferred = 0;
      this.incoming.set(message.transferId, {
        batchId: message.batchId,
        item,
        meta: message.file,
        memoryParts: [],
        chunksReceived: 0,
        hasher: createFileHasher(),
        expectedSha256: null,
        key: auth?.key ?? null,
        paused: false,
        resumeTimer: null,
        writer: null,
        memoryReservation: null,
        finalizing: false,
      });
      if (!this.meters.has(message.transferId)) this.meters.set(message.transferId, new RollingMeter());
      this.emit(item, true);
      this.replyFileOffset(message.transferId, 0);
      return;
    }
    item.secure = accepted.secure || auth?.key != null;
    item.zipped = message.file.mimeType === 'application/zip';
    item.mimeType = message.file.mimeType;
    const writer = this.pendingWriters.get(message.batchId) ?? null;
    const memoryReservation = writer ? null : reserveMemoryReceive(message.file.size);
    if (!writer && !memoryReservation) {
      this.sendTransferError(message.transferId, 'This receive would exceed the in-memory safety limit. Choose direct-to-disk saving or fewer files.');
      item.status = 'failed';
      item.error = 'This transfer exceeds the safe in-memory receive limit.';
      this.emit(item, true);
      return;
    }
    if (!this.consumeAcceptedManifest(message.batchId, message.file)) {
      releaseMemoryReceive(memoryReservation);
      return;
    }
    if (writer) this.pendingWriters.delete(message.batchId);
    if (writer) item.savedToDisk = true;
    const state: IncomingState = {
      batchId: message.batchId,
      item,
      meta: message.file,
      memoryParts: [],
      chunksReceived: 0,
      hasher: createFileHasher(),
      expectedSha256: null,
      key: auth?.key ?? null,
      paused: false,
      resumeTimer: null,
      writer,
      memoryReservation,
      finalizing: false,
    };
    this.incoming.set(message.transferId, state);
    if (!this.meters.has(message.transferId)) this.meters.set(message.transferId, new RollingMeter());
    this.emit(item, true);
  }

  /** Tells the sender which byte offset this receiver's prefix ends at. */
  private replyFileOffset(transferId: string, offset: number): void {
    if (!this.peer.isChannelOpen()) return;
    try {
      this.peer.sendText(serializeControl({ type: 'file-offset', transferId, offset }));
    } catch {
      /* best-effort: the sender falls back to its own offset after a timeout */
    }
  }

  private async handleChunk(buffer: ArrayBuffer): Promise<void> {
    // Chunk frames are enveloped: version ‖ transferId ‖ payload. The id in
    // the clear routes interleaved chunks of concurrent streams to the right
    // incoming transfer.
    const frame = unwrapChunkFrame(buffer);
    if (!frame) return; // stray binary frame without a valid envelope
    const state = this.incoming.get(frame.transferId);
    if (!state || state.item.status !== 'active') return;

    let payload = frame.payload;
    if (state.key) {
      const plain = await decryptChunk(state.key, frame.payload);
      if (plain === null) {
        this.sendTransferError(frame.transferId, 'Decryption failed — the password did not match.');
        this.failIncoming(frame.transferId, 'failed', 'Transfer data could not be decrypted.');
        return;
      }
      payload = plain;
    }

    const remaining = state.meta.size - state.item.bytesTransferred;
    if (payload.byteLength > state.meta.chunkSize || payload.byteLength > remaining) {
      this.sendTransferError(frame.transferId, 'Received an oversized chunk.');
      this.failIncoming(frame.transferId, 'failed', 'Transfer data was invalid.');
      return;
    }
    if (state.writer) {
      try {
        await state.writer.write(payload);
      } catch {
        this.sendTransferError(frame.transferId, 'Could not write the file to disk.');
        this.failIncoming(frame.transferId, 'failed', 'Writing to disk failed.');
        return;
      }
    } else {
      state.memoryParts.push(payload);
    }
    state.hasher.update(new Uint8Array(payload));
    state.chunksReceived += 1;
    state.item.bytesTransferred += payload.byteLength;
    if (state.item.bytesTransferred > state.meta.size) {
      this.sendTransferError(frame.transferId, 'Received more data than declared.');
      this.failIncoming(frame.transferId, 'failed', 'Transfer data was invalid.');
      return;
    }
    this.emit(state.item, false);
  }

  private onFileEnd(transferId: string, expectedSha256: string): void {
    const state = this.incoming.get(transferId);
    if (!state || state.item.status !== 'active') return;
    if (state.expectedSha256 !== null && state.expectedSha256 !== expectedSha256) {
      this.sendTransferError(transferId, 'Conflicting file integrity declarations.');
      this.failIncoming(transferId, 'failed', 'File integrity verification failed.');
      return;
    }
    state.expectedSha256 = expectedSha256;
    this.finalizeFileEnd(transferId, expectedSha256);
  }

  private finalizeFileEnd(transferId: string, expectedSha256: string): void {
    const state = this.incoming.get(transferId);
    if (!state || state.item.status !== 'active') return;

    if (state.item.bytesTransferred === state.meta.size && state.chunksReceived === state.meta.totalChunks) {
      this.assembleFile(transferId, expectedSha256);
      return;
    }
    // Momentary reordering between the binary stream and the file-end control
    // frame is tolerated with one bounded retry; genuinely missing data fails
    // after the grace period.
    window.setTimeout(() => {
      const retry = this.incoming.get(transferId);
      if (!retry || retry.item.status !== 'active') return;
      if (retry.item.bytesTransferred !== retry.meta.size || retry.chunksReceived !== retry.meta.totalChunks) {
        this.sendTransferError(transferId, 'Transfer ended before all data arrived.');
        this.failIncoming(transferId, 'failed', 'The file did not arrive completely.');
        return;
      }
      this.assembleFile(transferId, expectedSha256);
    }, 1000);
  }

  private assembleFile(transferId: string, expectedSha256: string): void {
    const state = this.incoming.get(transferId);
    if (!state || state.item.status !== 'active' || state.finalizing) return;
    if (state.item.bytesTransferred !== state.meta.size || state.chunksReceived !== state.meta.totalChunks) return;
    state.finalizing = true;
    if (bytesToHex(state.hasher.digest()) !== expectedSha256) {
      this.sendTransferError(transferId, 'File integrity verification failed.');
      this.failIncoming(transferId, 'failed', 'File integrity verification failed.');
      return;
    }

    if (state.writer) {
      // Streaming receive: close the file; the data is already on disk.
      const writer = state.writer;
      state.writer = null;
      void writer
        .close()
        .then(() => {
          state.item.integrityVerified = true;
          state.item.status = 'completed';
          this.incoming.delete(transferId);
          this.emit(state.item, true);
          try {
            this.peer.sendText(serializeControl({ type: 'transfer-ack', transferId }));
          } catch {
            /* ack is best-effort */
          }
        })
        .catch(() => {
          this.failIncoming(transferId, 'failed', 'Finishing the file on disk failed.');
        });
      return;
    }

    const blob = new Blob(state.memoryParts, { type: state.meta.mimeType });
    state.memoryParts = [];
    // Environments without object URLs (restricted sandboxes)
    // still complete the transfer; only the direct Save link is unavailable.
    try {
      state.item.downloadUrl = URL.createObjectURL(blob);
      if (state.memoryReservation && state.item.downloadUrl) {
        downloadMemoryReservations.set(state.item.downloadUrl, state.memoryReservation);
        state.memoryReservation = null;
      }
    } catch {
      state.item.downloadUrl = null;
    }
    releaseMemoryReceive(state.memoryReservation);
    state.memoryReservation = null;
    state.item.status = 'completed';
    state.item.integrityVerified = true;
    this.incoming.delete(transferId);
    this.emit(state.item, true);
    try {
      this.peer.sendText(serializeControl({ type: 'transfer-ack', transferId }));
    } catch {
      /* ack is best-effort */
    }
  }

  private failIncoming(
    transferId: string,
    status: Extract<TransferStatus, 'cancelled' | 'failed'>,
    message: string,
  ): void {
    const state = this.incoming.get(transferId);
    if (!state) return;
    if (state.resumeTimer !== null) {
      window.clearTimeout(state.resumeTimer);
      state.resumeTimer = null;
    }
    if (state.writer) {
      const writer = state.writer;
      state.writer = null;
      void writer.abort?.().catch(() => undefined);
    }
    state.memoryParts = [];
    releaseMemoryReceive(state.memoryReservation);
    state.memoryReservation = null;
    state.item.status = status;
    state.item.error = message;
    this.incoming.delete(transferId);
    this.emit(state.item, true);
  }

  private sendTransferError(transferId: string, message: string): void {
    if (!this.peer.isChannelOpen()) return;
    try {
      this.peer.sendText(serializeControl({ type: 'transfer-error', transferId, message }));
    } catch {
      /* best-effort */
    }
  }

  private onRemoteCancel(transferId: string): void {
    if (this.incoming.has(transferId)) {
      this.failIncoming(transferId, 'cancelled', 'The sender cancelled this transfer.');
    }
    for (const state of this.outgoing.values()) {
      if (state.transferId === transferId) {
        state.cancelled = true;
        state.paused = false;
        state.item.status = 'cancelled';
        this.emit(state.item, true);
        state.notifyAck?.();
      }
    }
  }

  private onRemoteError(transferId: string, message: string): void {
    for (const state of this.outgoing.values()) {
      if (state.transferId === transferId) {
        state.item.status = 'failed';
        state.item.error = message;
        state.paused = false;
        this.emit(state.item, true);
        state.notifyAck?.();
      }
    }
    if (this.incoming.has(transferId)) {
      this.failIncoming(transferId, 'failed', message);
    }
  }

  /**
   * Receiver side answers a resumed file-start with the byte offset it
   * actually holds. The sender aligns to it so no gap can open between what
   * was sent and what was received across a dropped link.
   */
  private onFileOffset(transferId: string, offset: number): void {
    for (const state of this.outgoing.values()) {
      if (state.transferId !== transferId) continue;
      if (offset < 0 || offset > state.meta.size) return;
      if (state.offsetWaiter) {
        const waiter = state.offsetWaiter;
        state.offsetWaiter = null;
        waiter(offset);
      } else {
        state.pendingOffset = offset;
      }
      return;
    }
  }

  private onAck(transferId: string): void {
    for (const state of this.outgoing.values()) {
      if (state.transferId === transferId) {
        state.acked = true;
        state.notifyAck?.();
      }
    }
  }

  // ---- sender streaming -----------------------------------------------------

  /**
   * Streams one file with backpressure, worker-based chunk reads and
   * optional AES-GCM encryption. The loop is event-driven — it resumes only
   * on buffer-drain events — so throttled background tabs never stall it.
   */
  private async streamItem(
    batchId: string,
    entry: OutgoingEntry,
    meta: FileMeta,
    key: AesKey | null,
    transferId?: string,
    existingItem?: TransferItem,
  ): Promise<void> {
    const id = transferId ?? generateTransferId();
    this.transferCount += 1;
    const item = existingItem ?? this.makeItem(id, meta.name, meta.size, 'outgoing');
    if (!existingItem && meta.relativePath) item.name = meta.relativePath;
    item.transferId = id;
    item.status = 'active';
    item.error = null;
    const state: OutgoingState = {
      item,
      file: entry.file,
      meta,
      transferId: id,
      batchId,
      offset: 0,
      hasher: createFileHasher(),
      pendingOffset: null,
      cancelled: false,
      paused: false,
      loopActive: false,
      acked: false,
      notifyAck: null,
      key,
      resumeTimer: null,
      offsetWaiter: null,
    };
    this.outgoing.set(id, state);
    if (!this.meters.has(id)) this.meters.set(id, new RollingMeter());
    this.emit(item, true);

    try {
      await this.runSendLoop(state);
    } catch (err) {
      if (state.cancelled || state.paused) {
        state.item.status = state.paused ? 'queued' : 'cancelled';
        this.emit(state.item, true);
      } else {
        state.item.status = 'failed';
        state.item.error = err instanceof Error ? err.message : 'Transfer failed.';
        this.emit(state.item, true);
      }
    } finally {
      this.outgoing.delete(id);
    }
  }

  private async runSendLoop(state: OutgoingState): Promise<void> {
    if (state.loopActive) return; // a paused loop is still alive and will continue
    state.loopActive = true;
    const { meta } = state;
    try {
      this.peer.sendText(
        serializeControl({
          type: 'file-start',
          batchId: state.batchId,
          transferId: state.transferId,
          file: meta,
          offset: state.offset,
        }),
      );
      if (state.offset > 0) {
        // Resumed transfer: let the receiver tell us how much it actually
        // holds so the stream continues without a gap (or rewinds to zero
        // when the receiver lost its state entirely).
        const aligned = await this.waitForOffsetAlignment(state);
        if (state.cancelled) return;
        if (state.paused) {
          await this.waitForResume(state);
          if (state.cancelled) return;
        }
        if (aligned !== null && aligned !== state.offset && aligned >= 0 && aligned <= meta.size) {
          // Receiver holds a different contiguous prefix than the sender
          // assumed: jump to it (it may be behind after lost frames, or
          // ahead when a parked read raced the disconnect).
          await this.rebuildOutgoingHash(state, aligned);
          state.offset = aligned;
          state.item.bytesTransferred = aligned;
          this.emit(state.item, true);
        }
      }
      while (state.offset < meta.size) {
        if (state.cancelled) return;
        if (state.paused) {
          await this.waitForResume(state);
          if (state.cancelled) return;
          if (state.offset > 0) {
            // Resuming mid-file: re-announce and re-align with the receiver.
            // After a link drop the receiver may hold fewer bytes than the
            // sender sent (frames lost in flight), so rewinding to the
            // receiver's offset is what keeps the file intact.
            this.peer.sendText(
              serializeControl({
                type: 'file-start',
                batchId: state.batchId,
                transferId: state.transferId,
                file: meta,
                offset: state.offset,
              }),
            );
            const aligned = await this.waitForOffsetAlignment(state);
            if (state.cancelled) return;
            if (aligned !== null && aligned !== state.offset && aligned >= 0 && aligned <= meta.size) {
              await this.rebuildOutgoingHash(state, aligned);
              state.offset = aligned;
              state.item.bytesTransferred = aligned;
              this.emit(state.item, true);
            }
          }
          continue;
        }
        if (this.disposed) throw new Error('Session disposed.');
        if (!this.peer.isChannelOpen()) {
          // Link lost mid-transfer: park the transfer as queued for resume
          // instead of failing it; the session re-runs queued items when the
          // connection returns.
          this.resuming = true;
          state.paused = true;
          state.item.paused = false; // auto-parked, not user-paused
          state.item.status = 'queued';
          state.item.error = 'Paused — waiting for the connection to return.';
          this.emit(state.item, true);
          return;
        }
        if (this.peer.getBufferedAmount() > BUFFER_HIGH_WATER) {
          await this.peer.waitForBufferDrain(BUFFER_LOW_WATER);
          continue; // re-check paused/cancelled after waiting
        }
        const length = Math.min(CHUNK_SIZE, meta.size - state.offset);
        let buffer = await this.chunkSource.read({ ...meta, file: state.file }, state.offset, length);
        if (buffer.byteLength === 0) {
          throw new Error('The file ended before the transfer completed.');
        }
        state.hasher.update(new Uint8Array(buffer));
        if (state.key) {
          buffer = await encryptChunk(state.key, buffer);
        }
        this.peer.sendBinary(wrapChunkFrame(state.transferId, buffer));
        // `buffer` is the sealed frame when the batch is password-protected,
        // so it is 28 bytes longer than the plaintext; min() pins the offset
        // to the plaintext length either way.
        state.offset += Math.min(length, buffer.byteLength);
        state.item.bytesTransferred = Math.min(state.offset, meta.size);
        this.emit(state.item, false);
      }
      await this.peer.flushWrites();
      this.peer.sendText(
        serializeControl({
          type: 'file-end',
          transferId: state.transferId,
          sha256: bytesToHex(state.hasher.digest()),
        }),
      );
      await this.waitForAck(state, ACK_TIMEOUT_MS);
      if (!state.cancelled && state.item.status === 'active') {
        state.item.status = 'completed';
        state.item.bytesTransferred = meta.size;
        this.emit(state.item, true);
      }
    } finally {
      state.loopActive = false;
    }
  }

  /** Rebuilds the sender digest when resume alignment rewinds or advances. */
  private async rebuildOutgoingHash(state: OutgoingState, offset: number): Promise<void> {
    const hasher = createFileHasher();
    for (let position = 0; position < offset; ) {
      const length = Math.min(CHUNK_SIZE, offset - position);
      const buffer = await this.chunkSource.read({ ...state.meta, file: state.file }, position, length);
      if (buffer.byteLength !== length) throw new Error('Could not verify the resumed file prefix.');
      hasher.update(new Uint8Array(buffer));
      position += buffer.byteLength;
    }
    state.hasher = hasher;
  }

  /** Waits (bounded) for the receiver's alignment reply on a resumed transfer. */
  private waitForOffsetAlignment(state: OutgoingState): Promise<number | null> {
    if (state.pendingOffset !== null) {
      const offset = state.pendingOffset;
      state.pendingOffset = null;
      return Promise.resolve(offset);
    }
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        state.offsetWaiter = null;
        resolve(null);
      }, RESUME_ALIGN_TIMEOUT_MS);
      state.offsetWaiter = (offset) => {
        window.clearTimeout(timer);
        resolve(offset);
      };
    });
  }

  private waitForResume(state: OutgoingState): Promise<void> {
    return new Promise((resolve) => {
      const check = window.setInterval(() => {
        if (state.cancelled || !state.paused) {
          window.clearInterval(check);
          resolve();
        }
      }, 250);
    });
  }

  /** Pauses an outgoing transfer; it stays resumable until it expires. */
  pauseTransfer(transferId: string): boolean {
    const waitlistEntry = this.streamWaitlist.find((entry) => entry.transferId === transferId);
    if (waitlistEntry && !waitlistEntry.paused) {
      waitlistEntry.paused = true;
      waitlistEntry.item.paused = true;
      waitlistEntry.item.error = 'Paused.';
      if (waitlistEntry.resumeTimer === null) {
        waitlistEntry.resumeTimer = window.setTimeout(() => {
          const index = this.streamWaitlist.indexOf(waitlistEntry);
          if (index >= 0) this.streamWaitlist.splice(index, 1);
          if (waitlistEntry.item.status === 'queued') {
            waitlistEntry.item.status = 'failed';
            waitlistEntry.item.error = 'Transfer was paused for too long.';
          }
          this.emit(waitlistEntry.item, true);
        }, RESUME_TIMEOUT_MS);
      }
      this.emit(waitlistEntry.item, true);
      return true;
    }
    const state = this.findOutgoing(transferId);
    if (!state || state.item.status !== 'active') return false;
    state.paused = true;
    state.item.paused = true;
    state.item.status = 'queued';
    state.item.error = 'Paused.';
    if (state.resumeTimer === null) {
      state.resumeTimer = window.setTimeout(() => {
        state.paused = false;
        // Block the parked send loop from waking up and resurrecting the
        // transfer after it is declared failed below.
        state.cancelled = true;
        if (state.item.status === 'queued') {
          state.item.status = 'failed';
          state.item.error = 'Transfer was paused for too long.';
        }
        this.emit(state.item, true);
      }, RESUME_TIMEOUT_MS);
    }
    this.emit(state.item, true);
    return true;
  }

  /** Resumes a paused outgoing transfer from its last byte offset. */
  resumeTransfer(transferId: string): boolean {
    const waitlistEntry = this.streamWaitlist.find((entry) => entry.transferId === transferId);
    if (waitlistEntry && waitlistEntry.paused) {
      waitlistEntry.paused = false;
      waitlistEntry.item.paused = false;
      if (waitlistEntry.resumeTimer !== null) {
        window.clearTimeout(waitlistEntry.resumeTimer);
        waitlistEntry.resumeTimer = null;
      }
      waitlistEntry.item.error = null;
      this.emit(waitlistEntry.item, true);
      this.pump();
      return true;
    }
    const state = this.findOutgoing(transferId);
    if (!state || state.item.status !== 'queued' || !state.paused) return false;
    state.paused = false;
    state.item.paused = false;
    if (state.resumeTimer !== null) {
      window.clearTimeout(state.resumeTimer);
      state.resumeTimer = null;
    }
    state.item.status = 'active';
    state.item.error = null;
    this.emit(state.item, true);
    void this.runSendLoop(state).catch(() => {
      /* failures are surfaced through the item status */
    });
    return true;
  }

  private findOutgoing(transferId: string): OutgoingState | undefined {
    for (const state of this.outgoing.values()) {
      if (state.transferId === transferId) return state;
    }
    return undefined;
  }

  private waitForAck(state: OutgoingState, timeoutMs: number): Promise<void> {
    if (state.acked) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        state.notifyAck = null;
        resolve();
      }, timeoutMs);
      state.notifyAck = () => {
        window.clearTimeout(timer);
        state.notifyAck = null;
        resolve();
      };
    });
  }

  // ---- public actions -------------------------------------------------------

  sendTextMessage(text: string): { id: string } {
    const id = generateTransferId();
    this.peer.sendText(serializeControl({ type: 'text', id, text }));
    return { id };
  }

  cancelTransfer(transferId: string, notifyRemote = true): void {
    // Items still awaiting the receiver's consent live outside the outgoing
    // map; cancelling one withdraws the whole pending offer.
    const consentBatch = this.consentBatches.get(transferId);
    if (consentBatch) {
      this.cancelBatch(consentBatch, true);
      return;
    }
    // Accepted-but-not-yet-streaming items wait in the stream waitlist.
    const waitlistIndex = this.streamWaitlist.findIndex((entry) => entry.transferId === transferId);
    if (waitlistIndex >= 0) {
      const [entry] = this.streamWaitlist.splice(waitlistIndex, 1);
      this.streamContext.delete(transferId);
      if (entry!.resumeTimer !== null) window.clearTimeout(entry!.resumeTimer);
      entry!.item.status = 'cancelled';
      entry!.item.error = 'Cancelled.';
      this.emit(entry!.item, true);
      return;
    }
    const state = this.findOutgoing(transferId);
    if (state) {
      state.cancelled = true;
      state.paused = false;
      state.item.status = 'cancelled';
      this.emit(state.item, true);
      if (state.notifyAck) state.notifyAck();
    }
    if (this.incoming.has(transferId)) {
      this.failIncoming(transferId, 'cancelled', 'Transfer was cancelled.');
    }
    if (notifyRemote && this.peer.isChannelOpen()) {
      try {
        this.peer.sendText(serializeControl({ type: 'transfer-cancel', transferId, reason: 'cancelled-by-user' }));
      } catch {
        /* channel may already be gone */
      }
    }
  }

  /**
   * Declines a pending offer. On the receiver side this is the user's
   * decline; on the sender side (localCancel) it withdraws the offer and
   * tells the receiver to drop its card immediately.
   */
  cancelBatch(batchId: string, localCancel = false): void {
    this.releasePendingWriter(batchId);
    const pending = this.offers.get(batchId);
    if (pending) {
      this.offers.delete(batchId);
      window.clearTimeout(pending.timer);
      pending.resolve({ decision: 'declined', localCancel });
    }
    if (this.peer.isChannelOpen()) {
      try {
        this.peer.sendText(
          serializeControl(
            localCancel
              ? { type: 'offer-response', batchId, decision: 'declined', withdrawn: true }
              : { type: 'offer-response', batchId, decision: 'declined' },
          ),
        );
      } catch {
        /* channel may already be gone */
      }
    }
    if (localCancel) {
      // Secure batches the receiver already accepted: also cancel any auth
      // handshake state so a later password entry cannot revive the batch,
      // and wake the sender's parked handshake so it fails/cancels at once
      // instead of sitting at "waiting" until the auth timeout.
      const auth = this.auths.get(batchId);
      if (auth) {
        auth.cancelled = true;
        window.clearTimeout(auth.timer);
        const challengeWaiter = auth.challengeWaiter;
        auth.challengeWaiter = null;
        challengeWaiter?.(null);
        const resultWaiter = auth.resultWaiter;
        auth.resultWaiter = null;
        resultWaiter?.(false);
        this.auths.delete(batchId);
      }
      this.rememberTombstone(batchId);
    }
  }

  /** Frees a disk writer whose batch never started streaming. */
  private releasePendingWriter(batchId: string): void {
    const writer = this.pendingWriters.get(batchId);
    if (!writer) return;
    this.pendingWriters.delete(batchId);
    void writer.abort?.().catch(() => undefined);
  }

  /** Marks a batch as dead so late password entry can never resurrect it. */
  private rememberTombstone(batchId: string): void {
    if (this.batchTombstones.size >= MAX_BATCH_TOMBSTONES) {
      const oldest = this.batchTombstones.values().next().value;
      if (oldest !== undefined) this.batchTombstones.delete(oldest);
    }
    this.batchTombstones.add(batchId);
  }

  /** Remembers how to re-offer a failed transfer (bounded FIFO). */
  private rememberRetryable(entry: OutgoingEntry, options: SendOptions, transferId: string): void {
    if (this.disposed) return;
    if (this.retryable.size >= MAX_RETRYABLE_RECORDS) {
      const oldest = this.retryable.keys().next().value;
      if (oldest !== undefined) this.retryable.delete(oldest);
    }
    this.retryable.set(transferId, { entry, options });
  }

  /**
   * Re-offers a previously failed outgoing transfer as a brand-new batch.
   * The failed row stays in the list for reference; the retry appears as a
   * new transfer with a fresh consent offer. Returns false when there is no
   * retryable record or the channel is closed.
   */
  retryTransfer(transferId: string): boolean {
    if (this.disposed || !this.peer.isChannelOpen()) return false;
    const record = this.retryable.get(transferId);
    if (!record) return false;
    this.retryable.delete(transferId);
    return this.enqueue([record.entry], record.options, [transferId]);
  }

  /** Drops per-transfer bookkeeping (retry record, meter, emit timestamps). */
  forgetTransfer(transferId: string): void {
    this.retryable.delete(transferId);
    this.meters.delete(transferId);
    this.emitTimes.delete(transferId);
  }

  // ---- shared ------------------------------------------------------------

  private emit(item: TransferItem, force: boolean): void {
    const now = performance.now();
    const last = this.emitTimes.get(item.transferId) ?? 0;
    if (!force && now - last < PROGRESS_EMIT_INTERVAL_MS) return;
    this.emitTimes.set(item.transferId, now);
    this.events.onTransferUpdate({ ...item });
  }

  statsFor(transferId: string, bytesTransferred: number, total: number): { bytesPerSecond: number; etaSeconds: number | null } {
    let meter = this.meters.get(transferId);
    if (!meter) {
      meter = new RollingMeter();
      this.meters.set(transferId, meter);
    }
    const speed = meter.sample(performance.now(), bytesTransferred);
    const remaining = Math.max(0, total - bytesTransferred);
    return { bytesPerSecond: speed, etaSeconds: speed > 0 ? remaining / speed : null };
  }

  /**
   * Parks every in-flight transfer when the connection drops. Streaming
   * transfers keep their byte offset; waitlisted items stay enrolled and
   * resume (like everything else) when the link returns.
   */
  abortInFlight(reason: string): void {
    this.resuming = false;
    for (const [, state] of this.outgoing) {
      if (state.item.status === 'active') {
        state.paused = true;
        state.item.paused = false; // auto-parked; resumeQueued() restarts it
        state.item.status = 'queued';
        state.item.error = reason;
        this.emit(state.item, true);
      }
      state.notifyAck?.();
    }
    for (const entry of this.streamWaitlist) {
      if (!entry.paused) {
        entry.item.error = reason;
        this.emit(entry.item, true);
      }
    }
    this.activeStreams = 0;
    // Incoming transfers park with their received prefix intact; the sender
    // re-announces them on reconnect and both sides align via file-offset.
    // If the link never returns they fail after the resume timeout.
    for (const [id, incoming] of this.incoming) {
      if (incoming.item.status !== 'active') continue;
      incoming.item.error = reason;
      this.emit(incoming.item, true);
      if (incoming.resumeTimer === null) {
        incoming.resumeTimer = window.setTimeout(() => {
          this.failIncoming(id, 'failed', 'Transfer was interrupted for too long.');
        }, RESUME_TIMEOUT_MS);
      }
    }
  }

  /** Re-runs parked transfers after a reconnect; returns true when work resumed. */
  resumeQueued(): boolean {
    if (this.disposed || !this.peer.isChannelOpen()) return false;
    this.resuming = false;
    let resumed = false;
    for (const state of this.outgoing.values()) {
      // Only auto-parked transfers resume by themselves; user-paused ones
      // (item.paused) wait for the explicit Resume action.
      if (state.item.status === 'queued' && !state.item.paused) {
        resumed = true;
        state.paused = false;
        state.item.status = 'active';
        state.item.error = null;
        this.emit(state.item, true);
        void this.runSendLoop(state).catch(() => {
          /* failures are surfaced through the item status */
        });
      }
    }
    // Waitlisted items keep their place and start again through the pump.
    if (this.streamWaitlist.some((entry) => !entry.paused)) {
      resumed = true;
      this.pump();
    }
    return resumed;
  }

  hasPendingQueue(): boolean {
    return this.queue.length > 0;
  }

  /** Removes and returns queued batches (used when a connection drops). */
  drainQueue(): { entries: OutgoingEntry[]; options: SendOptions }[] {
    return this.queue.splice(0, this.queue.length);
  }

  /**
   * Removes and returns auto-parked (link-drop) transfers so the session can
   * re-offer them after a full signaling reconnect. User-paused transfers
   * are left alone and the corresponding rows are marked re-offered.
   */
  drainParkedTransfers(): { entries: OutgoingEntry[]; options: SendOptions }[] {
    const drained: { entries: OutgoingEntry[]; options: SendOptions }[] = [];
    for (const state of [...this.outgoing.values()]) {
      if (state.item.status !== 'queued' || state.item.paused) continue;
      const context = this.streamContext.get(state.transferId);
      if (!context) continue;
      this.outgoing.delete(state.transferId);
      this.streamContext.delete(state.transferId);
      this.emitTimes.delete(state.transferId);
      state.item.status = 'cancelled';
      state.item.error = 'Re-offered after the session reconnected.';
      this.emit(state.item, true);
      drained.push({ entries: [context.entry], options: context.options });
    }
    return drained;
  }

  /** True while any transfer is actively streaming on this connection. */
  hasActiveWork(): boolean {
    for (const state of this.outgoing.values()) {
      if (state.item.status === 'active') return true;
    }
    return this.incoming.size > 0;
  }

  /** Cancels everything in flight and releases resources. */
  dispose(): void {
    this.disposed = true;
    for (const [, state] of this.outgoing) {
      state.cancelled = true;
      state.item.status = 'cancelled';
      this.emit(state.item, true);
    }
    for (const entry of this.streamWaitlist) {
      if (entry.resumeTimer !== null) window.clearTimeout(entry.resumeTimer);
      entry.item.status = 'cancelled';
      entry.item.error = 'Connection closed.';
      this.emit(entry.item, true);
    }
    this.streamWaitlist.length = 0;
    for (const batchId of [...this.pendingWriters.keys()]) this.releasePendingWriter(batchId);
    for (const [id] of this.incoming) this.failIncoming(id, 'failed', 'Connection closed.');
    for (const [, pending] of this.offers) {
      window.clearTimeout(pending.timer);
      pending.resolve({ decision: 'declined', localCancel: true });
    }
    for (const [, auth] of this.auths) window.clearTimeout(auth.timer);
    this.outgoing.clear();
    this.incoming.clear();
    this.offers.clear();
    this.auths.clear();
    this.meters.clear();
    this.consentBatches.clear();
    for (const batchId of this.acceptedOffers.keys()) this.clearAcceptedOffer(batchId);
    this.acceptedOffers.clear();
    this.reservedIncomingFileCount = 0;
    this.earlyChallenges.clear();
    this.earlyResults.clear();
    this.batchTombstones.clear();
    this.retryable.clear();
    this.pendingOfferSources.clear();
    this.streamContext.clear();
    this.queue.length = 0;
    this.chunkSource.dispose();
  }
}

function fileMetaKey(file: FileMeta): string {
  return JSON.stringify([file.name, file.relativePath ?? null, file.size, file.mimeType, file.chunkSize, file.totalChunks]);
}
