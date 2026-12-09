import type {
  ConnectionDiagnostics,
  IceServerConfig,
  PeerConnectionState,
  PeerInfo,
  RoomStatus,
  SignalingIncoming,
  TransferItem,
  ConversationEntry,
  OfferEntry,
  PasswordPromptEntry,
} from '../../types';
import { SignalingClient } from '../signaling/signalingClient';
import { PeerConnection } from '../webrtc/peerConnection';
import {
  releaseDownloadMemory,
  TransferEngine,
  type IncomingOffer,
  type InterruptedOffer,
  type OutgoingEntry,
  type SendOptions,
} from '../transfer/fileTransfer';
import type { DiskWriter } from '../transfer/diskStreaming';
import { serializeControl, PROTOCOL_VERSION } from '../transfer/protocol';
import { DEFAULT_CONCURRENT_TRANSFERS, MAX_CONCURRENT_TRANSFERS } from '../transfer/constants';
import { loadDeviceName, sanitizeDeviceName, saveDeviceName } from '../../utils/deviceName';
import { detectDeviceKind } from '../../utils/deviceKind';
import { loadDeviceIdentity } from '../../utils/deviceIdentity';
import type { DeviceKind } from '../transfer/protocol';
import { appendHistory, isHistoryEnabled, type HistoryEntry } from '../history/transferHistory';
import { getHandle, putHandle } from '../history/handleStore';
import { MAX_CONVERSATION_ENTRIES, clearStoredConversation, loadConversation, saveConversation } from '../text/conversationStore';

export interface RoomSnapshot {
  status: RoomStatus;
  roomId: string | null;
  invitationToken: string | null;
  selfPeerId: string | null;
  ownerPeerId: string | null;
  /** This device's display name; required before creating or joining a room. */
  deviceName: string | null;
  peers: PeerInfo[];
  transfers: TransferItem[];
  conversation: ConversationEntry[];
  offers: OfferEntry[];
  passwordPrompts: PasswordPromptEntry[];
  errorMessage: string | null;
  expiresAt: number | null;
  /** Current signaling reconnect attempt (0 = connected fine). */
  reconnectAttempts: number;
  /** All device names in the room (for uniqueness checking) */
  deviceNamesInRoom: Record<string, string>;
  /** Error message for a name clash with another device in the room. */
  nameConflictError: string | null;
  /**
   * Live zip-preparation progress, keyed by peer id. Two devices zipping at
   * once each get their own entry instead of overwriting one shared slot.
   */
  zipProgress: Record<string, ZipProgress>;
}

export interface ZipProgress {
  phase: 'zip' | 'done';
  done: number;
  total: number;
}

type Listener = (snapshot: RoomSnapshot) => void;

interface PeerBundle {
  connection: PeerConnection;
  engine: TransferEngine;
  state: PeerConnectionState;
  /** False when this side initiated (sends offers, receives answers). */
  polite: boolean;
  /** Device name announced by the peer over the data channel. */
  peerName: string | null;
  peerIdentity: string | null;
  /** Device kind announced by the peer (UI iconography only). */
  peerKind: DeviceKind | null;
  /** Parked batches waiting to be re-offered on a fresh link. */
  pendingBatches: { entries: OutgoingEntry[]; options: SendOptions }[];
}

const MAX_TRANSFERS_IN_STATE = 200;
const MAX_RECENT_HANDLES = 20;
const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15_000, 30_000];
const MAX_RECONNECT_ATTEMPTS = 6;

function isTerminalStatus(status: TransferItem['status']): status is HistoryEntry['status'] {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

const INITIAL_SNAPSHOT: RoomSnapshot = {
  status: 'idle',
  roomId: null,
  invitationToken: null,
  selfPeerId: null,
  ownerPeerId: null,
  deviceName: loadDeviceName(),
  peers: [],
  transfers: [],
  conversation: loadConversation(),
  offers: [],
  passwordPrompts: [],
  errorMessage: null,
  expiresAt: null,
  reconnectAttempts: 0,
  deviceNamesInRoom: {},
  nameConflictError: null,
  zipProgress: {},
};

/**
 * Coordinates the signaling socket, one PeerConnection + TransferEngine per
 * room member, and exposes a single immutable snapshot to the UI.
 *
 * Offer/answer ordering is deterministic: the room creator (host) creates
 * the DataChannel and sends the offer when someone joins; joiners are polite
 * and answer. Signaling reconnects with capped exponential backoff; WebRTC
 * connections survive signaling blips, and in-flight file transfers park and
 * resume when the link returns.
 */
export class RoomSession {
  private signaling: SignalingClient | null = null;
  private readonly signalingUrl: string;
  private readonly iceServers: IceServerConfig[];
  private readonly peers = new Map<string, PeerBundle>();
  private readonly deviceIdentity = loadDeviceIdentity();
  private readonly interruptedOffers = new Map<string, InterruptedOffer[]>();
  private readonly listeners = new Set<Listener>();
  private disposed = false;
  private snapshot: RoomSnapshot = INITIAL_SNAPSHOT;
  private pendingInitial: { type: 'create-room' } | { type: 'join-room'; roomId: string; invitationToken: string } | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private intentionalClose = false;
  private wakeLock: { release: () => Promise<void> } | null = null;
  /** How many files stream in parallel per peer (1–3). */
  private concurrentTransfers: number = DEFAULT_CONCURRENT_TRANSFERS;
  /** True while a reconnect in progress is re-joining an existing room. */
  private rejoining = false;
  /** Batches captured from a dead session, re-offered on the next link. */
  private migratingBatches: { entries: OutgoingEntry[]; options: SendOptions }[] = [];
  /** File-name -> FS handle for one-click repeat transfers (bounded). */
  private readonly recentHandles = new Map<string, FileSystemFileHandle>();

  constructor(signalingUrl: string, iceServers: IceServerConfig[]) {
    this.signalingUrl = signalingUrl;
    this.iceServers = iceServers;
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleNetworkOnline);
      window.addEventListener('offline', this.handleNetworkOffline);
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  private handleNetworkOnline = (): void => {
    if (this.disposed || this.intentionalClose) return;
    if (this.snapshot.roomId === null) return;
    // Network is back: reconnect immediately instead of waiting out the
    // backoff, hint ICE restarts on broken links, and resume parked work.
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (!this.signaling || !this.signaling.isOpen()) {
      this.reconnectAttempts = 0;
      this.connectSignaling();
    }
    for (const bundle of this.peers.values()) {
      if (bundle.state === 'failed' || bundle.state === 'disconnected') {
        bundle.connection.hintIceRestart();
      }
    }
  };

  private handleNetworkOffline = (): void => {
    if (this.disposed || this.intentionalClose) return;
    if (this.snapshot.roomId === null) return;
    this.setSnapshot({ errorMessage: 'Your network connection was lost. Waiting for it to return…' });
  };

  private handleVisibilityChange = (): void => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    if (this.wakeLock !== null) return;
    const anyActive = [...this.peers.values()].some((bundle) => bundle.engine.hasActiveWork());
    if (anyActive) void this.acquireWakeLock();
  };

  /** Replaces the ICE server list (takes effect for newly created peers). */
  updateIceServers(iceServers: IceServerConfig[]): void {
    this.iceServers.splice(0, this.iceServers.length, ...iceServers);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): RoomSnapshot {
    return this.snapshot;
  }

  createRoom(): void {
    if (!this.snapshot.deviceName) {
      this.setSnapshot({ errorMessage: 'Name this device before creating a room.' });
      return;
    }
    this.reset();
    this.pendingInitial = { type: 'create-room' };
    this.connectSignaling();
  }

  /** Replaces the shared join capability; existing peer connections stay active. */
  rotateInvitation(): boolean {
    if (!this.snapshot.roomId || !this.signaling?.isOpen()) return false;
    return this.signaling.send({ type: 'rotate-invitation' });
  }

  joinRoom(roomId: string, invitationToken: string | null): void {
    if (!this.snapshot.deviceName) {
      this.setSnapshot({ errorMessage: 'Name this device before joining a room.' });
      return;
    }
    if (!invitationToken || !/^[A-Za-z0-9_-]{43}$/.test(invitationToken)) {
      this.setSnapshot({ errorMessage: 'A valid invitation link is required to join. Ask the room owner to share the latest link or QR code.' });
      return;
    }
    this.reset();
    this.setSnapshot({ invitationToken });
    this.pendingInitial = { type: 'join-room', roomId, invitationToken };
    this.connectSignaling();
  }

  /** Clears a surfaced name conflict (e.g. when leaving the conflict screen). */
  clearNameConflict(): void {
    if (this.snapshot.nameConflictError !== null) {
      this.setSnapshot({ nameConflictError: null });
    }
  }

  /**
   * Sets (and persists) this device's display name. Room create/join includes
   * the name in signaling; connected peers are also notified over DataChannels.
   */
  setDeviceName(rawName: string): boolean {
    const name = sanitizeDeviceName(rawName);
    if (!name) return false;
    saveDeviceName(name);
    this.setSnapshot({ deviceName: name });
    for (const bundle of this.connectedPeers()) {
      try {
        bundle.connection.sendText(
          serializeControl({ type: 'hello', protocol: PROTOCOL_VERSION, name, kind: detectDeviceKind(), deviceId: this.deviceIdentity }),
        );
      } catch {
        /* channel racing to close */
      }
    }
    return true;
  }

  private connectSignaling(): void {
    this.setSnapshot({ status: 'connecting', errorMessage: null });
    const initial = this.pendingInitial;
    // Reconnection of a live session: the server frees our seat when the
    // socket drops, so re-JOIN the same room (re-creating it would fork a
    // fresh room id and strand the other members).
    let effective = initial;
    if (initial && this.snapshot.roomId !== null) {
      const invitationToken = this.snapshot.invitationToken;
      if (!invitationToken) {
        this.failSession('The room invitation expired. Ask the room owner to share a new link.');
        return;
      }
      effective = { type: 'join-room', roomId: this.snapshot.roomId, invitationToken };
      this.rejoining = true;
    }
    // The device name travels with create/join so the server can enforce
    // per-room uniqueness before this device is ever added to the room.
    const name = this.snapshot.deviceName ?? undefined;
    const withName = effective ? { ...effective, ...(name ? { deviceName: name } : {}) } : null;
    this.signaling = new SignalingClient(this.signalingUrl, {
      onMessage: (message) => this.handleSignalingMessage(message),
      onStateChange: (state) => {
        if (state === 'open') {
          this.reconnectAttempts = 0;
          if (this.snapshot.reconnectAttempts !== 0) this.setSnapshot({ reconnectAttempts: 0 });
          if (withName) this.signaling?.send(withName);
          return;
        }
        if (state === 'closed') {
          this.scheduleReconnect();
        }
      },
    });
    this.signaling.connect();
  }

  /**
   * Reconnects the signaling socket with capped exponential backoff. Room
   * state survives on the server for the TTL window, so a short blip does
   * not have to destroy the session; WebRTC links are unaffected.
   */
  private scheduleReconnect(): void {
    if (this.disposed || this.intentionalClose) return;
    if (this.reconnectTimer !== null) return;
    if (this.snapshot.roomId === null) {
      // Never got into a room: surface the failure.
      if (this.snapshot.status === 'connecting') {
        this.failSession('Could not reach the Droply server. Check your network connection and try again.');
      }
      return;
    }
    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      this.failSession('Lost the connection to the Droply server. Start a new room to continue.');
      return;
    }
    const delay = RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempts, RECONNECT_DELAYS_MS.length - 1)]!;
    this.reconnectAttempts += 1;
    this.setSnapshot({ status: 'reconnecting', errorMessage: null, reconnectAttempts: this.reconnectAttempts });
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed || this.intentionalClose) return;
      this.connectSignaling();
    }, delay);
  }

  private handleSignalingMessage(message: SignalingIncoming): void {
    if (this.disposed) return;
    switch (message.type) {
      case 'room-created':
        this.setSnapshot({
          status: 'waiting',
          roomId: message.roomId,
          invitationToken: message.invitationToken,
          selfPeerId: message.peerId,
          ownerPeerId: message.peerId,
          expiresAt: message.expiresAt || null,
          deviceNamesInRoom: message.deviceNames ? { [message.peerId]: message.deviceNames[0] || 'Unknown Device' } : {},
          nameConflictError: null,
          zipProgress: {},
        });
        return;

      case 'invitation-rotated':
        if (message.roomId === this.snapshot.roomId) {
          this.setSnapshot({ invitationToken: message.invitationToken, errorMessage: null });
        }
        return;

      case 'room-joined': {
        const rejoining = this.rejoining;
        this.rejoining = false;
        if (rejoining) {
          // The old peer links are dead and their seats were freed
          // server-side when the sockets dropped: capture parked work and
          // tear the stale bundles down so fresh ones can be built.
          for (const bundle of this.peers.values()) {
            const parked = bundle.pendingBatches.splice(0, bundle.pendingBatches.length);
            this.migratingBatches.push(...parked, ...bundle.engine.drainParkedTransfers());
          }
          this.teardownPeers();
        }
        this.setSnapshot({
          status: 'connecting-peers',
          roomId: message.roomId,
          selfPeerId: message.peerId,
          ownerPeerId: message.ownerPeerId,
          expiresAt: message.expiresAt || null,
          deviceNamesInRoom: message.deviceNames || {},
          nameConflictError: null,
          zipProgress: {},
        });
        for (const peerId of message.peers) {
          // Symmetric tie-break: the lexicographically smaller peer id
          // initiates, so exactly one side offers per pair (no glare).
          this.ensurePeer(peerId, !this.selfInitiates(message.peerId, peerId));
        }
        this.updateAggregateStatus();
        return;
      }

      case 'peer-joined': {
        // Remember the newcomer's server-verified device name so the device
        // list shows real names even before the data-channel hello arrives.
        if (message.deviceName) {
          this.setSnapshot({
            deviceNamesInRoom: { ...this.snapshot.deviceNamesInRoom, [message.peerId]: message.deviceName },
          });
        }
        // We initiate toward the newcomer only when our peer id sorts
        // first; otherwise they initiate and we wait politely. If that peer
        // somehow already created its connection toward us (late
        // peer-joined), the existing bundle wins and no second connection
        // is created.
        const myId = this.snapshot.selfPeerId;
        this.ensurePeer(message.peerId, myId === null || !this.selfInitiates(myId, message.peerId));
        return;
      }

      case 'peer-left':
        this.retainInterruptedOffers(message.peerId);
        this.removePeer(message.peerId);
        return;

      case 'room-ttl':
        // The server refreshes the TTL on activity; keep the countdown honest.
        if (message.roomId === this.snapshot.roomId && message.expiresAt !== this.snapshot.expiresAt) {
          this.setSnapshot({ expiresAt: message.expiresAt });
        }
        return;

      case 'signal':
        void this.handleSignal(message.from, message.sdp, message.candidate ?? null);
        return;

      case 'room-expired':
        this.teardownPeers();
        this.setSnapshot({ status: 'expired', peers: [], errorMessage: null });
        return;

      case 'error':
        // Handle NAME_EXISTS error
        if (message.code === 'NAME_EXISTS') {
          this.signaling?.close();
          this.signaling = null;
          this.pendingInitial = null;
          this.setSnapshot({
            status: 'idle',
            errorMessage: null,
            nameConflictError: message.message,
          });
          return;
        }
        // Fatal errors (ROOM_NOT_FOUND, ROOM_FULL, ALREADY_IN_ROOM, …) end
        // the room flow. RATE_LIMITED is explicitly transient and recoverable:
        // it means one frame hit the server's flood guard, so the session
        // shows a toast and carries on instead of tearing down a healthy room.
        if (message.code === 'RATE_LIMITED') {
          this.setSnapshot({ errorMessage: message.message });
          return;
        }
        // Transient per-message errors must not kill it — but the server only
        // sends protocol-level errors that indicate a broken flow, so surface
        // them while staying in the room when connected.
        if (this.snapshot.status === 'ready' || this.snapshot.status === 'waiting' || this.snapshot.status === 'reconnecting') {
          this.setSnapshot({ errorMessage: message.message });
        } else {
          this.setSnapshot({ status: 'error', errorMessage: message.message });
        }
        return;
    }
  }

  private ensurePeer(peerId: string, polite: boolean): PeerBundle {
    const existing = this.peers.get(peerId);
    if (existing) return existing;

    const bundle = {} as PeerBundle;
    bundle.state = 'new';
    bundle.polite = polite;
    bundle.peerName = null;
    bundle.peerIdentity = null;
    bundle.peerKind = null;
    bundle.pendingBatches = [];

    const connection = new PeerConnection(this.iceServers, {
      onStateChange: (state) => {
        bundle.state = state;
        if (state === 'failed' || state === 'disconnected' || state === 'closed') {
          const parked = bundle.engine.drainQueue();
          if (parked.length > 0) bundle.pendingBatches.push(...parked);
          bundle.engine.abortInFlight('The connection dropped. Transfers resume automatically when the link returns.');
          this.releaseWakeLockIfIdle();
        }
        this.refreshPeers();
        this.updateAggregateStatus();
      },
      onData: (data) => bundle.engine.handlePeerData(data),
      onSignalOffer: (sdp) => this.sendSignal(peerId, { sdp }),
      onSignalAnswer: (sdp) => this.sendSignal(peerId, { sdp }),
      onSignalCandidate: (candidate) => this.sendSignal(peerId, { candidate }),
      onDataChannelOpen: () => {
        try {
          bundle.connection.sendText(
            serializeControl({
              type: 'hello',
              protocol: PROTOCOL_VERSION,
              ...(this.snapshot.deviceName ? { name: this.snapshot.deviceName } : {}),
              kind: detectDeviceKind(),
              deviceId: this.deviceIdentity,
            }),
          );
        } catch {
          /* channel racing to close */
        }
        bundle.state = 'connected';
        this.refreshPeers();
        this.updateAggregateStatus();
        // Resume any transfers parked by a dropped link, then re-offer
        // batches that were still waiting in the queue.
        bundle.engine.resumeQueued();
        const parked = bundle.pendingBatches.splice(0, bundle.pendingBatches.length);
        for (const batch of parked) {
          bundle.engine.enqueue(batch.entries, batch.options);
        }
        const migrating = this.migratingBatches.splice(0, this.migratingBatches.length);
        for (const batch of migrating) {
          bundle.engine.enqueue(batch.entries, batch.options);
        }
      },
    });

    const engine = new TransferEngine(connection, {
      onTransferUpdate: (item) => this.onTransferUpdate(peerId, item),
      onText: (entry) => this.onTextReceived(entry),
      onOfferReceived: (offer) => this.onOfferReceived(peerId, offer),
      onPasswordRequired: (batchId) => this.onPasswordRequired(peerId, batchId),
      onOfferSettled: (batchId) => this.setSnapshot({
        offers: this.snapshot.offers.filter((offer) => offer.batchId !== batchId),
      }),
      onOfferWithdrawn: (batchId) => this.setSnapshot({
        offers: this.snapshot.offers.filter((offer) => offer.batchId !== batchId),
        passwordPrompts: this.snapshot.passwordPrompts.filter((prompt) => prompt.batchId !== batchId),
      }),
      onPeerName: (name) => {
        bundle.peerName = name;
        this.refreshPeers();
      },
      onPeerIdentity: (deviceId) => {
        bundle.peerIdentity = deviceId;
        this.resumeInterruptedOffers(bundle, deviceId);
      },
      onPeerKind: (kind) => {
        bundle.peerKind = kind;
        this.refreshPeers();
      },
      onProtocolMismatch: (received) => {
        bundle.state = 'failed';
        this.setSnapshot({
          errorMessage: `This device uses transfer protocol v${received}, which is incompatible with this version of Droply. Update both devices and reconnect.`,
        });
        this.refreshPeers();
        this.updateAggregateStatus();
      },
      onAuthFailed: (batchId) => this.onAuthFailed(peerId, batchId),
      onZipProgress: (progress) => {
        // 'done' clears that peer's indicator; the pending items appear
        // immediately after with their own consent cards.
        const next = { ...this.snapshot.zipProgress };
        if (progress.phase === 'done') delete next[peerId];
        else next[peerId] = progress;
        this.setSnapshot({ zipProgress: next });
      },
    });

    bundle.connection = connection;
    bundle.engine = engine;
    engine.setConcurrency(this.concurrentTransfers);
    this.peers.set(peerId, bundle);
    connection.init(polite);
    this.refreshPeers();
    this.updateAggregateStatus();
    return bundle;
  }

  /**
   * True when THIS device should be the initiator toward `peerId`:
   * the lexicographically smaller peer id breaks the glare deterministically.
   */
  private selfInitiates(selfPeerId: string, peerId: string): boolean {
    return selfPeerId < peerId;
  }

  private async handleSignal(from: string, sdp?: string, candidate?: RTCIceCandidateInit | null): Promise<void> {
    // Adopt the connection lazily if the signal arrived before any
    // peer-joined for it. Roles are per-bundle, not per-session: a bundle
    // this side initiated (impolite) receives answers; anything else
    // receives offers.
    const existing = this.peers.get(from);
    const bundle = this.ensurePeer(from, true);
    try {
      if (sdp !== undefined) {
        if (existing && existing.polite === false) {
          await bundle.connection.handleAnswer(sdp);
        } else {
          await bundle.connection.handleOffer(sdp);
        }
      }
      if (candidate) {
        await bundle.connection.handleCandidate(candidate);
      }
    } catch {
      bundle.state = 'failed';
      this.refreshPeers();
      this.updateAggregateStatus();
    }
  }

  private sendSignal(to: string, payload: { sdp?: string; candidate?: RTCIceCandidateInit | null }): void {
    this.signaling?.send({ type: 'signal', to, ...payload });
  }

  private removePeer(peerId: string): void {
    const bundle = this.peers.get(peerId);
    if (!bundle) return;
    bundle.engine.dispose();
    bundle.connection.close();
    this.peers.delete(peerId);
    this.clearOffersForPeer(peerId);
    this.refreshPeers();
    this.updateAggregateStatus();
  }

  /** Keep only unresolved offers for the exact tab identity that disconnected. */
  private retainInterruptedOffers(peerId: string): void {
    const bundle = this.peers.get(peerId);
    if (!bundle?.peerIdentity || !this.snapshot.roomId) return;
    const pending = bundle.engine.takePendingOffersForReconnect();
    if (pending.length === 0) return;
    const key = `${this.snapshot.roomId}:${bundle.peerIdentity}`;
    const stored = this.interruptedOffers.get(key) ?? [];
    stored.push(...pending);
    this.interruptedOffers.set(key, stored.slice(-64));
  }

  /** Reissue old consent requests only when the same browser tab rejoins. */
  private resumeInterruptedOffers(bundle: PeerBundle, deviceId: string): void {
    if (!bundle.connection.isChannelOpen() || !this.snapshot.roomId) return;
    const key = `${this.snapshot.roomId}:${deviceId}`;
    const pending = this.interruptedOffers.get(key);
    if (!pending?.length) return;
    const remaining = pending.filter((offer) => !bundle.engine.enqueue(offer.entries, offer.options, offer.transferIds));
    if (remaining.length === 0) this.interruptedOffers.delete(key);
    else this.interruptedOffers.set(key, remaining);
  }

  private teardownPeers(): void {
    for (const peerId of [...this.peers.keys()]) {
      this.removePeer(peerId);
    }
  }

  private clearOffersForPeer(peerId: string): void {
    this.setSnapshot({
      offers: this.snapshot.offers.filter((offer) => offer.peerId !== peerId),
      passwordPrompts: this.snapshot.passwordPrompts.filter((prompt) => prompt.peerId !== peerId),
    });
  }

  private refreshPeers(): void {
    const peers: PeerInfo[] = [...this.peers.entries()].map(([peerId, bundle]) => ({
      peerId,
      state: bundle.state,
      name: bundle.peerName,
      kind: bundle.peerKind,
    }));
    this.setSnapshot({ peers });
  }

  private updateAggregateStatus(): void {
    const s = this.snapshot;
    if (s.status === 'error' || s.status === 'expired' || s.status === 'connecting' || s.status === 'reconnecting') return;
    if (s.roomId === null) return;
    const bundles = [...this.peers.values()];
    if (bundles.some((bundle) => bundle.connection.isChannelOpen())) {
      if (s.status !== 'ready') this.setSnapshot({ status: 'ready' });
      return;
    }
    if (bundles.some((bundle) => bundle.state === 'new' || bundle.state === 'connecting' || bundle.state === 'reconnecting')) {
      if (s.status !== 'connecting-peers') this.setSnapshot({ status: 'connecting-peers' });
      return;
    }
    // Either nobody has joined yet, or everyone who did is unreachable. Both
    // mean the same thing to the user - there is no device to send to - so the
    // room falls back to "waiting" and the send surfaces stay disabled. The
    // device list shows which peers are down.
    if (s.status !== 'waiting') this.setSnapshot({ status: 'waiting' });
  }

  // ---- public actions ----------------------------------------------------

  /** Offers files (or a zipped bundle) to connected peers for consent. When
   *  `targetPeerIds` is given, only those peers receive the offer. */
  async sendFiles(files: File[], options?: Partial<SendOptions>, targetPeerIds?: string[]): Promise<void> {
    const targets = this.pickTargets(targetPeerIds);
    if (targets.length === 0) {
      this.setSnapshot({
        errorMessage: targetPeerIds
          ? 'The chosen device is not connected. Wait for it to join, or pick another target.'
          : 'No device is connected yet. Wait for a peer to join, then try again.',
      });
      return;
    }
    const entries: OutgoingEntry[] = files.map((file) => ({
      file,
      relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || undefined,
    }));
    const sendOptions: SendOptions = {
      zip: options?.zip ?? false,
      zipLevel: options?.zipLevel ?? 6,
      password: options?.password ?? null,
    };
    for (const [, bundle] of targets) {
      void bundle.engine.enqueue(entries, sendOptions);
    }
    void this.acquireWakeLock();
  }

  /** Sends a text message to connected peers (all, or only `targetPeerIds`). */
  sendText(text: string, targetPeerIds?: string[]): boolean {
    const targets = this.pickTargets(targetPeerIds);
    if (targets.length === 0) return false;
    const entry: ConversationEntry = { id: '', direction: 'outgoing', text, receivedAt: Date.now() };
    for (const [, bundle] of targets) {
      const { id } = bundle.engine.sendTextMessage(text);
      entry.id = id;
    }
    this.pushConversation(entry);
    return true;
  }

  /** Receiver UI: accept all items of an offer, optionally streaming the
   *  batch's first file straight to a disk writer picked during the click. */
  acceptOffer(batchId: string, writer?: DiskWriter | null): void {
    for (const bundle of this.peers.values()) {
      if (bundle.engine.respondToOffer(batchId, { decision: 'accepted' }, undefined, writer)) return;
    }
    this.setSnapshot({ offers: this.snapshot.offers.filter((offer) => offer.batchId !== batchId) });
  }

  /** Receiver UI: accept only the selected item indices of an offer. */
  acceptOfferItems(batchId: string, selected: number[]): void {
    for (const bundle of this.peers.values()) {
      if (bundle.engine.respondToOffer(batchId, { decision: 'accepted', selected })) return;
    }
    this.setSnapshot({ offers: this.snapshot.offers.filter((offer) => offer.batchId !== batchId) });
  }

  /** Receiver UI: decline an offer. */
  declineOffer(batchId: string): void {
    for (const bundle of this.peers.values()) {
      if (bundle.engine.respondToOffer(batchId, { decision: 'declined' })) return;
    }
    this.setSnapshot({ offers: this.snapshot.offers.filter((offer) => offer.batchId !== batchId) });
  }

  /**
   * Receiver UI: submit the password for a secure batch. Returns false only
   * when the attempt could not even start (e.g. no usable crypto on this
   * origin); a wrong password re-opens the prompt with an error instead.
   */
  async submitOfferPassword(batchId: string, password: string): Promise<boolean> {
    // Close the prompt immediately for a responsive UI: a missing auth entry
    // (already-settled batch) still closes it, and a wrong password re-opens
    // it with an error via onAuthFailed so the user can retry.
    this.setSnapshot({
      passwordPrompts: this.snapshot.passwordPrompts.filter((prompt) => prompt.batchId !== batchId),
    });
    for (const bundle of this.peers.values()) {
      try {
        if (await bundle.engine.submitPassword(batchId, password)) return true;
      } catch {
        /* a torn-down engine must not block the other peers */
      }
    }
    return false;
  }

  /** Receiver UI: abandon the password prompt; the sender is notified. */
  cancelOfferPassword(batchId: string): void {
    for (const bundle of this.peers.values()) {
      if (bundle.engine.cancelPassword(batchId)) break;
    }
    this.setSnapshot({
      passwordPrompts: this.snapshot.passwordPrompts.filter((prompt) => prompt.batchId !== batchId),
    });
  }

  cancelTransfer(transferId: string): void {
    this.engineFor(transferId)?.cancelTransfer(transferId, true);
    this.updateTransfer(transferId, (item) => ({ ...item, status: 'cancelled' }));
  }

  pauseTransfer(transferId: string): void {
    this.engineFor(transferId)?.pauseTransfer(transferId);
  }

  resumeTransfer(transferId: string): void {
    this.engineFor(transferId)?.resumeTransfer(transferId);
  }

  /**
   * The engine that owns a transfer. Commands used to be broadcast to every
   * peer, which meant a cancel on one device could also settle an unrelated
   * transfer that happened to share the same id.
   */
  private engineFor(transferId: string): TransferEngine | null {
    const item = this.snapshot.transfers.find((transfer) => transfer.transferId === transferId);
    return item ? this.peers.get(item.peerId)?.engine ?? null : null;
  }

  /** Sets how many files stream in parallel per peer (1–3). */
  setConcurrentTransfers(value: number): void {
    const next = Math.min(Math.max(1, Math.round(value)), MAX_CONCURRENT_TRANSFERS);
    this.concurrentTransfers = next;
    for (const bundle of this.peers.values()) {
      bundle.engine.setConcurrency(next);
    }
  }

  getConcurrentTransfers(): number {
    return this.concurrentTransfers;
  }

  /** Pauses every actively streaming outgoing transfer. */
  pauseAllTransfers(): void {
    for (const item of [...this.snapshot.transfers]) {
      if (item.direction === 'outgoing' && item.status === 'active') this.pauseTransfer(item.transferId);
    }
  }

  /** Resumes every user-paused outgoing transfer. */
  resumeAllTransfers(): void {
    for (const item of [...this.snapshot.transfers]) {
      if (item.direction === 'outgoing' && item.status === 'queued' && item.paused) {
        this.resumeTransfer(item.transferId);
      }
    }
  }

  /** Cancels everything still active or queued, in both directions. */
  cancelAllTransfers(): void {
    for (const item of [...this.snapshot.transfers]) {
      if (item.status === 'active' || item.status === 'queued') this.cancelTransfer(item.transferId);
    }
  }

  /**
   * Moves a stream-queued outgoing item one position up or down, both in the
   * visible list and in the engine's stream waitlist. Returns false when the
   * item cannot move (not queued for streaming, already at the edge).
   */
  moveQueuedTransfer(transferId: string, direction: 'up' | 'down'): boolean {
    const transfers = this.snapshot.transfers;
    const index = transfers.findIndex((transfer) => transfer.transferId === transferId);
    if (index < 0 || !transfers[index]?.queuedForStream) return false;
    const step = direction === 'up' ? -1 : 1;
    let target = -1;
    for (let i = index + step; i >= 0 && i < transfers.length; i += step) {
      if (transfers[i]?.queuedForStream) {
        target = i;
        break;
      }
    }
    if (target < 0) return false;
    const reordered = [...transfers];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(target, 0, moved!);
    this.setSnapshot({ transfers: reordered });
    const peerId = transfers[index]!.peerId;
    this.peers.get(peerId)?.engine.moveQueued(transferId, step);
    return true;
  }

  /**
   * Re-offers a failed or peer-declined outgoing transfer to its original peer as a new batch.
   * Returns false when the item cannot be retried (unknown, not failed, or
   * the peer is gone).
   */
  retryTransfer(transferId: string): boolean {
    const item = this.snapshot.transfers.find((transfer) => transfer.transferId === transferId);
    const retryableStatus = item?.status === 'failed' ||
      (item?.status === 'cancelled' && item.error === 'Declined by the receiving device.');
    if (!item || item.direction !== 'outgoing' || !retryableStatus) return false;
    const bundle = this.peers.get(item.peerId);
    if (!bundle) return false;
    return bundle.engine.retryTransfer(transferId);
  }

  /**
   * Removes a terminal transfer row from the list (user dismiss). Active and
   * queued transfers must be cancelled first. Frees the download object URL
   * and the engine's per-transfer bookkeeping.
   */
  dismissTransfer(transferId: string): void {
    const item = this.snapshot.transfers.find((transfer) => transfer.transferId === transferId);
    if (!item || !isTerminalStatus(item.status)) return;
    if (item.downloadUrl) {
      URL.revokeObjectURL(item.downloadUrl);
      releaseDownloadMemory(item.downloadUrl);
    }
    this.peers.get(item.peerId)?.engine.forgetTransfer(transferId);
    this.setSnapshot({ transfers: this.snapshot.transfers.filter((transfer) => transfer.transferId !== transferId) });
  }

  /** Revokes the object URL of a completed incoming transfer. */
  revokeDownloadUrl(transferId: string): void {
    const item = this.snapshot.transfers.find((transfer) => transfer.transferId === transferId);
    if (item?.downloadUrl) {
      URL.revokeObjectURL(item.downloadUrl);
      releaseDownloadMemory(item.downloadUrl);
      this.updateTransfer(transferId, (transfer) => ({ ...transfer, downloadUrl: null }));
    }
  }

  statsFor(transferId: string): { bytesPerSecond: number; etaSeconds: number | null } {
    const item = this.snapshot.transfers.find((transfer) => transfer.transferId === transferId);
    const bundle = item ? this.peers.get(item.peerId) : undefined;
    if (!item || !bundle) return { bytesPerSecond: 0, etaSeconds: null };
    return bundle.engine.statsFor(item.transferId, item.bytesTransferred, item.size);
  }

  /**
   * Explicitly closes the link to one peer (user "Disconnect" action). The
   * peer stays in the room on the server; the WebRTC connection is torn down
   * locally and its pending offers/prompts are cleared.
   */
  disconnectPeer(peerId: string): void {
    this.removePeer(peerId);
  }

  /** Transport health snapshot for one peer, for the diagnostics panel. */
  async getDiagnostics(peerId: string): Promise<ConnectionDiagnostics | null> {
    const bundle = this.peers.get(peerId);
    if (!bundle) return null;
    try {
      return await bundle.connection.getDiagnostics();
    } catch {
      return null;
    }
  }

  /**
   * Remembers File System Access handles for the files being sent so a
   * completed history row can offer one-click "Send again". Keyed by transfer
   * id, not file name: two files called report.pdf would otherwise overwrite
   * each other and the repeat would send the wrong one.
   */
  attachHandles(files: File[], handles: FileSystemFileHandle[], transferIds?: string[]): void {
    for (const [index, file] of files.entries()) {
      const handle = handles[index];
      if (!handle) continue;
      const key = transferIds?.[index] ?? file.name;
      if (this.recentHandles.size >= MAX_RECENT_HANDLES) {
        const oldest = this.recentHandles.keys().next().value;
        if (oldest !== undefined) this.recentHandles.delete(oldest);
      }
      this.recentHandles.set(key, handle);
    }
  }

  /**
   * One-click repeat of a sent history row: reopens the exact file through its
   * stored File System Access handle (the browser asks the user to confirm
   * read access). Returns null when there is no usable handle - the caller
   * falls back to the regular file picker. `targetPeerIds` honours the same
   * "send to" selection the room is currently on, so a repeat never
   * broadcasts to devices the user had deliberately excluded.
   */
  async repeatSend(entry: HistoryEntry, targetPeerIds?: string[]): Promise<'started' | 'no-handle' | 'denied' | 'no-peer'> {
    if (this.pickTargets(targetPeerIds).length === 0) return 'no-peer';
    const handle = await getHandle(entry.id);
    if (!handle) return 'no-handle';
    try {
      const request = (handle as FileSystemFileHandle & {
        requestPermission?: (descriptor: { mode: string }) => Promise<PermissionState>;
      }).requestPermission;
      const permission = (await request?.call(handle, { mode: 'read' })) ?? 'granted';
      if (permission !== 'granted') return 'denied';
      const file = await handle.getFile();
      await this.sendFiles([file], undefined, targetPeerIds);
      return 'started';
    } catch {
      return 'no-handle';
    }
  }

  /** Leaves the room and tears down all state. */
  leaveRoom(): void {
    this.reset();
    this.setSnapshot({ ...INITIAL_SNAPSHOT, deviceName: this.snapshot.deviceName });
  }

  dispose(): void {
    this.disposed = true;
    this.intentionalClose = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleNetworkOnline);
      window.removeEventListener('offline', this.handleNetworkOffline);
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reset();
    this.listeners.clear();
    void this.releaseWakeLock();
  }

  // ---- offers & password prompts -------------------------------------------

  private onOfferReceived(peerId: string, offer: IncomingOffer): void {
    const entry: OfferEntry = {
      batchId: offer.batchId,
      peerId,
      senderName: this.peers.get(peerId)?.peerName ?? null,
      secure: offer.secure,
      items: offer.items.map((meta) => ({
        name: meta.name,
        relativePath: meta.relativePath,
        size: meta.size,
        mimeType: meta.mimeType,
      })),
    };
    this.setSnapshot({ offers: [...this.snapshot.offers, entry] });
  }

  private onPasswordRequired(peerId: string, batchId: string): void {
    const exists = this.snapshot.passwordPrompts.some((prompt) => prompt.batchId === batchId);
    if (exists) return;
    this.setSnapshot({
      passwordPrompts: [
        ...this.snapshot.passwordPrompts,
        { batchId, peerId, senderName: this.peers.get(peerId)?.peerName ?? null, error: null },
      ],
    });
  }

  /** The entered password did not match: re-open the prompt with an error. */
  private onAuthFailed(peerId: string, batchId: string): void {
    const senderName = this.peers.get(peerId)?.peerName ?? null;
    const prompts = this.snapshot.passwordPrompts;
    const existing = prompts.find((prompt) => prompt.batchId === batchId);
    if (existing) {
      this.setSnapshot({
        passwordPrompts: prompts.map((prompt) =>
          prompt.batchId === batchId
            ? { ...prompt, error: 'That password did not match. Check it with the sender and try again.' }
            : prompt,
        ),
      });
      return;
    }
    this.setSnapshot({
      passwordPrompts: [
        ...prompts,
        {
          batchId,
          peerId,
          senderName,
          error: 'That password did not match. Check it with the sender and try again.',
        },
      ],
    });
  }

  // ---- wake lock -------------------------------------------------------------

  private async acquireWakeLock(): Promise<void> {
    if (this.wakeLock) return;
    try {
      const { requestWakeLock } = await import('../wakeLock');
      const handle = await requestWakeLock();
      if (handle) this.wakeLock = handle;
    } catch {
      /* wake lock is best-effort */
    }
  }

  private releaseWakeLockIfIdle(): void {
    const anyActive = [...this.peers.values()].some((bundle) => bundle.engine.hasActiveWork());
    if (!anyActive) void this.releaseWakeLock();
  }

  private async releaseWakeLock(): Promise<void> {
    const handle = this.wakeLock;
    this.wakeLock = null;
    if (handle) await handle.release();
  }

  // ---- snapshot plumbing ---------------------------------------------------

  private connectedPeers(): PeerBundle[] {
    return this.connectedPeerEntries().map(([, bundle]) => bundle);
  }

  private connectedPeerEntries(): [string, PeerBundle][] {
    return [...this.peers.entries()].filter(([, b]) => b.connection.isChannelOpen());
  }

  private pickTargets(targetPeerIds?: string[]): [string, PeerBundle][] {
    const connected = this.connectedPeerEntries();
    if (!targetPeerIds) return connected;
    const wanted = new Set(targetPeerIds);
    return connected.filter(([peerId]) => wanted.has(peerId));
  }

  private onTransferUpdate(peerId: string, item: TransferItem): void {
    const { replacesTransferId, ...visibleItem } = item;
    const withPeer: TransferItem = { ...visibleItem, peerId, peerName: this.peers.get(peerId)?.peerName ?? item.peerName };
    if (replacesTransferId) {
      this.setSnapshot({ transfers: this.snapshot.transfers.filter((transfer) => transfer.transferId !== replacesTransferId) });
    }
    const existing = this.snapshot.transfers.findIndex((transfer) => transfer.transferId === withPeer.transferId);
    const previous = existing >= 0 ? this.snapshot.transfers[existing] : undefined;
    let transfers: TransferItem[];
    if (existing >= 0) {
      transfers = this.snapshot.transfers.map((transfer, index) => (index === existing ? withPeer : transfer));
    } else {
      transfers = [...this.snapshot.transfers, withPeer];
      if (transfers.length > MAX_TRANSFERS_IN_STATE) {
        const removable = transfers.findIndex(
          (transfer) =>
            transfer.status === 'completed' || transfer.status === 'failed' || transfer.status === 'cancelled',
        );
        if (removable >= 0) {
          const dropped = transfers[removable];
          if (dropped?.downloadUrl) {
            URL.revokeObjectURL(dropped.downloadUrl);
            releaseDownloadMemory(dropped.downloadUrl);
          }
          transfers = transfers.filter((_, i) => i !== removable);
        }
      }
    }
    this.setSnapshot({ transfers });
    // Persist to the local history exactly once, when the transfer reaches a
    // terminal state (completed / failed / cancelled).
    if (isTerminalStatus(withPeer.status) && (!previous || !isTerminalStatus(previous.status))) {
      this.recordHistory(withPeer);
    }
  }

  /** Records a finished transfer. Only ever called with a terminal status. */
  private recordHistory(item: TransferItem): void {
    if (!isTerminalStatus(item.status) || !isHistoryEnabled()) return;
    const selfName = this.snapshot.deviceName;
    const id = `${item.transferId}:${item.direction}`;
    appendHistory({
      id,
      name: item.name,
      size: item.size,
      bytesTransferred: item.bytesTransferred,
      direction: item.direction === 'outgoing' ? 'sent' : 'received',
      status: item.status,
      senderName: item.direction === 'outgoing' ? selfName : item.peerName,
      receiverName: item.direction === 'outgoing' ? item.peerName : selfName,
      secure: item.secure,
      zipped: item.zipped,
      finishedAt: Date.now(),
    });
    const handle = this.recentHandles.get(item.transferId);
    if (item.direction === 'outgoing' && item.status === 'completed' && handle) {
      void putHandle(id, handle);
    }
    this.recentHandles.delete(item.transferId);
  }

  private updateTransfer(transferId: string, mutate: (item: TransferItem) => TransferItem): void {
    const transfers = this.snapshot.transfers.map((transfer) =>
      transfer.transferId === transferId ? mutate(transfer) : transfer,
    );
    this.setSnapshot({ transfers });
  }

  private onTextReceived(entry: { id: string; text: string }): void {
    this.pushConversation({ id: entry.id, direction: 'incoming', text: entry.text, receivedAt: Date.now() });
  }

  private pushConversation(entry: ConversationEntry): void {
    let conversation = [...this.snapshot.conversation, entry];
    if (conversation.length > MAX_CONVERSATION_ENTRIES) {
      conversation = conversation.slice(conversation.length - MAX_CONVERSATION_ENTRIES);
    }
    saveConversation(conversation);
    this.setSnapshot({ conversation });
  }

  /** Clears the shared-text conversation on this device (and its storage). */
  clearConversation(): boolean {
    if (!clearStoredConversation()) return false;
    if (this.snapshot.conversation.length > 0) this.setSnapshot({ conversation: [] });
    return true;
  }

  private setSnapshot(partial: Partial<RoomSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...partial };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  private failSession(message: string): void {
    this.teardownPeers();
    this.signaling?.close();
    this.signaling = null;
    this.setSnapshot({ status: 'error', errorMessage: message, peers: [] });
  }

  private reset(): void {
    // History completeness: anything still in flight (or queued) when the
    // room is left or reset never reaches a terminal status, so it would
    // otherwise vanish from the transfer history. Record it as cancelled
    // with the bytes that actually moved.
    for (const item of this.snapshot.transfers) {
      if (!isTerminalStatus(item.status)) this.recordHistory({ ...item, status: 'cancelled' });
    }
    this.teardownPeers();
    this.signaling?.close();
    this.signaling = null;
    this.pendingInitial = null;
    this.rejoining = false;
    this.migratingBatches = [];
    this.interruptedOffers.clear();
    for (const item of this.snapshot.transfers) {
      if (item.downloadUrl) {
        URL.revokeObjectURL(item.downloadUrl);
        releaseDownloadMemory(item.downloadUrl);
      }
    }
    // The device identity survives room changes; everything else resets.
    this.setSnapshot({ ...INITIAL_SNAPSHOT, deviceName: this.snapshot.deviceName });
  }
}
