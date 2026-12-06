import type { ConnectionDiagnostics, IceServerConfig, PeerConnectionState } from '../../types';
import { TRANSFER_PROTOCOL } from '../transfer/protocol';
import { DataChannelProtocol } from './dataChannelProtocol';

const ICE_RESTART_DELAY_MS = 4000;

export interface PeerConnectionEvents {
  onStateChange: (state: PeerConnectionState) => void;
  onData: (data: string | ArrayBuffer) => void;
  onSignalOffer: (sdp: string) => void;
  onSignalAnswer: (sdp: string) => void;
  onSignalCandidate: (candidate: RTCIceCandidateInit | null) => void;
  onDataChannelOpen: () => void;
}

function mapState(state: RTCPeerConnectionState, restarting: boolean): PeerConnectionState {
  switch (state) {
    case 'new':
      return 'new';
    case 'connecting':
      return restarting ? 'reconnecting' : 'connecting';
    case 'connected':
      return 'connected';
    case 'disconnected':
      return restarting ? 'reconnecting' : 'disconnected';
    case 'failed':
      return restarting ? 'reconnecting' : 'failed';
    case 'closed':
      return 'closed';
  }
}

/**
 * Owns one RTCPeerConnection plus its single ordered, reliable DataChannel.
 * All signaling I/O is delegated to the caller through the `onSignal*`
 * callbacks, keeping this class free of networking concerns.
 */
export class PeerConnection {
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private dataChannelProtocol: DataChannelProtocol | null = null;
  private localChannelOpen = false;
  private remoteChannelOpen = false;
  private openEventSent = false;
  private readonly events: PeerConnectionEvents;
  private readonly iceServers: IceServerConfig[];
  private state: PeerConnectionState = 'new';
  private restarting = false;
  private iceRestartTimer: number | null = null;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private closed = false;

  constructor(iceServers: IceServerConfig[], events: PeerConnectionEvents) {
    this.iceServers = iceServers;
    this.events = events;
  }

  isChannelOpen(): boolean {
    return this.channel !== null && this.channel.readyState === 'open';
  }

  /**
   * Transport health snapshot for the diagnostics panel: connection, ICE and
   * DTLS states plus the candidate pair currently carrying traffic, so users
   * can tell a direct path from a TURN relay and see the round-trip time.
   */
  async getDiagnostics(): Promise<ConnectionDiagnostics> {
    const pc = this.pc;
    if (!pc || this.closed) {
      return {
        connectionState: this.closed ? 'closed' : 'new',
        iceConnectionState: 'unknown',
        dtlsState: null,
        candidatePair: null,
      };
    }
    const base: ConnectionDiagnostics = {
      connectionState: pc.connectionState,
      iceConnectionState: pc.iceConnectionState,
      dtlsState: pc.sctp?.state ?? null,
      candidatePair: null,
    };
    let stats: RTCStatsReport;
    try {
      stats = await pc.getStats();
    } catch {
      return base;
    }
    let selectedPair: Record<string, unknown> | null = null;
    let dtlsState: string | null = null;
    const candidates = new Map<string, Record<string, unknown>>();
    stats.forEach((report) => {
      const statsReport = report as unknown as Record<string, unknown>;
      if (statsReport.type === 'transport') {
        dtlsState = (statsReport.dtlsState as string | undefined) ?? dtlsState;
        return;
      }
      if (statsReport.type === 'local-candidate' || statsReport.type === 'remote-candidate') {
        candidates.set(String(statsReport.id), statsReport);
        return;
      }
      if (statsReport.type !== 'candidate-pair') return;
      const isSucceeded = statsReport.state === 'succeeded';
      const isSelected = statsReport.selected === true || statsReport.nominated === true;
      if (isSucceeded && isSelected) selectedPair = statsReport;
    });
    if (dtlsState !== null) base.dtlsState = dtlsState;
    if (!selectedPair) {
      stats.forEach((report) => {
        const statsReport = report as unknown as Record<string, unknown>;
        if (statsReport.type === 'candidate-pair' && statsReport.state === 'succeeded') {
          selectedPair = statsReport;
        }
      });
    }
    if (!selectedPair) return base;
    const candidatePair = selectedPair as Record<string, unknown>;
    const local = candidates.get(String(candidatePair.localCandidateId)) ?? null;
    const remote = candidates.get(String(candidatePair.remoteCandidateId)) ?? null;
    const kind = (() => {
      const localCandidateType = local?.candidateType as string | undefined;
      const remoteCandidateType = remote?.candidateType as string | undefined;
      if (localCandidateType === 'relay' || remoteCandidateType === 'relay') return 'relay' as const;
      if (localCandidateType !== undefined && remoteCandidateType !== undefined) return 'direct' as const;
      return 'unknown' as const;
    })();
    const roundTripTimeMs =
      typeof candidatePair.currentRoundTripTime === 'number' ? candidatePair.currentRoundTripTime * 1000 : null;
    return {
      ...base,
      candidatePair: {
        kind,
        localCandidateType: (local?.candidateType as string | undefined) ?? null,
        remoteCandidateType: (remote?.candidateType as string | undefined) ?? null,
        currentRoundTripTimeMs: roundTripTimeMs !== null ? Math.round(roundTripTimeMs) : null,
      },
    };
  }

  /** The polite side (joiner) waits for the channel created by the impolite side. */
  init(polite: boolean): void {
    this.teardownPc();
    this.closed = false;
    this.pendingCandidates = [];
    const pc = new RTCPeerConnection({ iceServers: this.iceServers as RTCIceServer[] });
    this.pc = pc;

    pc.onicecandidate = (event) => {
      // Skip the end-of-candidates null: our signaling server rejects frames
      // with neither sdp nor candidate.
      if (event.candidate) {
        this.events.onSignalCandidate(event.candidate.toJSON());
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.closed || !this.pc) return;
      const raw = pc.connectionState;
      if (raw === 'failed' && !polite && !this.restarting) {
        this.startIceRestart();
      }
      this.setState(mapState(raw, this.restarting));
    };

    pc.ondatachannel = (event) => {
      this.attachChannel(event.channel);
    };

    if (!polite) {
      const channel = pc.createDataChannel(TRANSFER_PROTOCOL, { ordered: true });
      channel.binaryType = 'arraybuffer';
      this.attachChannel(channel);
      void this.createAndSendOffer();
    }
  }

  private attachChannel(channel: RTCDataChannel): void {
    channel.binaryType = 'arraybuffer';
    this.channel = channel;
    const protocol = new DataChannelProtocol();
    this.dataChannelProtocol = protocol;
    this.localChannelOpen = false;
    this.remoteChannelOpen = false;
    this.openEventSent = false;
    channel.onopen = () => {
      if (this.channel !== channel || this.dataChannelProtocol !== protocol) return;
      this.localChannelOpen = true;
      try {
        channel.send(protocol.createHello());
      } catch {
        return;
      }
      this.notifyChannelReady();
    };
    channel.onmessage = (event) => {
      const data = event.data as unknown;
      if (typeof data === 'string') {
        this.receiveChannelData(protocol, data);
      } else if (data instanceof ArrayBuffer) {
        this.receiveChannelData(protocol, data);
      } else if (data instanceof Blob) {
        void data.arrayBuffer().then((buf) => this.receiveChannelData(protocol, buf));
      }
    };
    // No onerror handler: a DataChannel error is always followed by the
    // RTCPeerConnection reporting the same failure through connectionState,
    // and that path already parks transfers and drives the status badge.
  }

  private receiveChannelData(protocol: DataChannelProtocol, data: string | ArrayBuffer): void {
    if (this.dataChannelProtocol !== protocol) return;
    const frame = protocol.receive(data);
    if (frame === null) return;
    if (frame.kind === 'hello') {
      this.remoteChannelOpen = true;
      this.notifyChannelReady();
      return;
    }
    this.events.onData(frame.payload);
  }

  private notifyChannelReady(): void {
    if (!this.localChannelOpen || !this.remoteChannelOpen || this.openEventSent) return;
    this.openEventSent = true;
    this.events.onDataChannelOpen();
  }

  private async createAndSendOffer(options?: RTCOfferOptions): Promise<void> {
    const pc = this.pc;
    if (!pc || this.closed) return;
    try {
      const offer = await pc.createOffer(options);
      await pc.setLocalDescription(offer);
      if (pc.localDescription) this.events.onSignalOffer(pc.localDescription.sdp);
    } catch {
      this.setState('failed');
    }
  }

  async handleOffer(sdp: string): Promise<void> {
    const pc = this.pc;
    if (!pc || this.closed) return;
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (pc.localDescription) this.events.onSignalAnswer(pc.localDescription.sdp);
      await this.flushPendingCandidates();
    } catch {
      this.setState('failed');
    }
  }

  async handleAnswer(sdp: string): Promise<void> {
    const pc = this.pc;
    if (!pc || this.closed) return;
    try {
      await pc.setRemoteDescription({ type: 'answer', sdp });
      await this.flushPendingCandidates();
    } catch {
      this.setState('failed');
    }
  }

  async handleCandidate(candidate: RTCIceCandidateInit | null): Promise<void> {
    const pc = this.pc;
    if (!pc || this.closed) return;
    if (candidate === null) return; // End-of-candidates signal.
    if (!pc.remoteDescription) {
      this.pendingCandidates.push(candidate);
      return;
    }
    try {
      await pc.addIceCandidate(candidate);
    } catch {
      // Stale or duplicate candidates are not fatal.
    }
  }

  private async flushPendingCandidates(): Promise<void> {
    const pending = this.pendingCandidates;
    this.pendingCandidates = [];
    for (const candidate of pending) {
      await this.handleCandidate(candidate);
    }
  }

  /**
   * Best-effort hint that the underlying network changed (online event,
   * connection-type change). The browser may re-probe the current path; the
   * impolite side still runs the full ICE-restart fallback on 'failed'.
   */
  hintIceRestart(): void {
    try {
      this.pc?.restartIce();
    } catch {
      /* restartIce is unavailable on some engines; the failed fallback covers us */
    }
  }

  private startIceRestart(): void {
    this.restarting = true;
    void this.createAndSendOffer({ iceRestart: true });
    if (this.iceRestartTimer !== null) window.clearTimeout(this.iceRestartTimer);
    this.iceRestartTimer = window.setTimeout(() => {
      if (this.restarting) {
        this.restarting = false;
        this.setState('failed');
      }
    }, ICE_RESTART_DELAY_MS);
  }

  sendText(payload: string): void {
    if (!this.isChannelOpen()) throw new Error('Data channel is not open.');
    const protocol = this.dataChannelProtocol;
    if (!protocol || !this.openEventSent) throw new Error('Data channel session is not ready.');
    this.channel!.send(protocol.encodeText(payload));
  }

  sendBinary(buffer: ArrayBuffer): void {
    if (!this.isChannelOpen()) throw new Error('Data channel is not open.');
    const protocol = this.dataChannelProtocol;
    if (!protocol || !this.openEventSent) throw new Error('Data channel session is not ready.');
    const frame = protocol.encodeBinary(buffer);
    try {
      this.channel!.send(frame);
    } catch {
      // Fall back to a copied view: some browsers reject a detached or
      // neutered buffer instead of queueing it.
      this.channel!.send(new Uint8Array(frame).slice().buffer);
    }
  }

  /** Flushes any frames still queued in the SCTP stack before sending text. */
  async flushWrites(): Promise<void> {
    const channel = this.channel;
    if (!channel || channel.readyState !== 'open') return;
    if (channel.bufferedAmount === 0) return;
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => {
          cleanup();
          reject(new Error('Timed out flushing data channel.'));
        }, 30_000);
        const cleanup = () => {
          window.clearTimeout(timeout);
          channel.removeEventListener('bufferedamountlow', onLow);
        };
        const onLow = () => {
          cleanup();
          resolve();
        };
        channel.bufferedAmountLowThreshold = 0;
        channel.addEventListener('bufferedamountlow', onLow);
      });
    } catch {
      /* best-effort: the receiver still validates counts at file-end */
    }
  }

  getBufferedAmount(): number {
    return this.channel?.bufferedAmount ?? 0;
  }

  /**
   * Resolves once the channel's buffered amount falls to or below `threshold`.
   * Used by the file sender for backpressure.
   */
  waitForBufferDrain(threshold: number): Promise<void> {
    const channel = this.channel;
    return new Promise((resolve, reject) => {
      if (!channel || channel.readyState !== 'open') {
        reject(new Error('Data channel closed.'));
        return;
      }
      if (channel.bufferedAmount <= threshold) {
        resolve();
        return;
      }
      channel.bufferedAmountLowThreshold = threshold;
      const onLow = () => {
        channel.removeEventListener('bufferedamountlow', onLow);
        channel.removeEventListener('close', onClose);
        resolve();
      };
      const onClose = () => {
        channel.removeEventListener('bufferedamountlow', onLow);
        channel.removeEventListener('close', onClose);
        reject(new Error('Data channel closed while draining.'));
      };
      channel.addEventListener('bufferedamountlow', onLow);
      channel.addEventListener('close', onClose);
    });
  }

  private setState(state: PeerConnectionState): void {
    if (state === 'connected' && this.restarting) {
      this.restarting = false;
      if (this.iceRestartTimer !== null) {
        window.clearTimeout(this.iceRestartTimer);
        this.iceRestartTimer = null;
      }
    }
    if (this.state === state) return;
    this.state = state;
    this.events.onStateChange(state);
  }

  private teardownPc(): void {
    if (this.iceRestartTimer !== null) {
      window.clearTimeout(this.iceRestartTimer);
      this.iceRestartTimer = null;
    }
    if (this.channel) {
      this.channel.onopen = null;
      this.channel.onmessage = null;
      this.channel.onerror = null;
      try {
        this.channel.close();
      } catch {
        /* ignore */
      }
      this.channel = null;
    }
    this.dataChannelProtocol = null;
    this.localChannelOpen = false;
    this.remoteChannelOpen = false;
    this.openEventSent = false;
    if (this.pc) {
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      this.pc.ondatachannel = null;
      try {
        this.pc.close();
      } catch {
        /* ignore */
      }
      this.pc = null;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.teardownPc();
    this.setState('closed');
  }
}
