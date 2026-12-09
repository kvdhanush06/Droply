import { useEffect, useState } from 'react';
import type { ConnectionDiagnostics, PeerInfo } from '../types';
import { shortPeerId } from '../utils/format';
import type { RoomSession } from '../services/room/roomSession';

function describeConnectionDiagnostics(diagnostics: ConnectionDiagnostics): string {
  const parts = [diagnostics.connectionState, `ICE ${diagnostics.iceConnectionState}`];
  if (diagnostics.dtlsState) parts.push(`DTLS ${diagnostics.dtlsState}`);
  if (diagnostics.candidatePair) {
    const pair = diagnostics.candidatePair;
    if (pair.kind === 'relay') {
      parts.push('via TURN relay');
    } else if (pair.kind === 'direct') {
      parts.push(`direct (${pair.localCandidateType ?? '?'} → ${pair.remoteCandidateType ?? '?'})`);
    }
    if (pair.currentRoundTripTimeMs !== null) parts.push(`${pair.currentRoundTripTimeMs} ms`);
  }
  return parts.join(' · ');
}

/**
 * Live transport health for every connected peer: connection / ICE / DTLS
 * states and whether the path is direct or relayed through TURN. Polled
 * every few seconds while visible.
 */
export function ConnectionDiagnosticsPanel({
  session,
  peers,
}: {
  session: RoomSession;
  peers: PeerInfo[];
}) {
  const peerIds = peers.map((peer) => peer.peerId).join(',');
  const [diagnosticsByPeerId, setDiagnosticsByPeerId] = useState<Record<string, ConnectionDiagnostics>>({});

  useEffect(() => {
    let alive = true;
    const refresh = async (): Promise<void> => {
      const ids = peerIds.length === 0 ? [] : peerIds.split(',');
      const nextDiagnostics: Record<string, ConnectionDiagnostics> = {};
      for (const peerId of ids) {
        const peerDiagnostics = await session.getDiagnostics(peerId);
        if (peerDiagnostics) nextDiagnostics[peerId] = peerDiagnostics;
      }
      if (alive) setDiagnosticsByPeerId(nextDiagnostics);
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 3000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [session, peerIds]);

  if (peers.length === 0) {
    return <p className="hint">No peer connections yet.</p>;
  }

  return (
    <ul className="diag-list" aria-label="Connection status by device">
      {peers.map((peer) => (
        <li key={peer.peerId} className="diag-row">
          <strong className="diag-peer-name">{peer.name ?? `Device ${shortPeerId(peer.peerId)}`}</strong>
          <span className="hint diag-peer-state">
            {diagnosticsByPeerId[peer.peerId]
              ? describeConnectionDiagnostics(diagnosticsByPeerId[peer.peerId]!)
              : 'collecting…'}
          </span>
        </li>
      ))}
    </ul>
  );
}
