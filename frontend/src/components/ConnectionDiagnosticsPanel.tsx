import { useEffect, useState } from 'react';
import type { ConnectionDiagnostics, PeerInfo } from '../types';
import { shortPeerId } from '../utils/format';
import type { RoomSession } from '../services/room/roomSession';

function describe(d: ConnectionDiagnostics): string {
  const parts = [d.connectionState, `ICE ${d.iceConnectionState}`];
  if (d.dtlsState) parts.push(`DTLS ${d.dtlsState}`);
  if (d.candidatePair) {
    const pair = d.candidatePair;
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
  const peerIds = peers.map((p) => p.peerId).join(',');
  const [rows, setRows] = useState<Record<string, ConnectionDiagnostics>>({});

  useEffect(() => {
    let alive = true;
    const refresh = async (): Promise<void> => {
      const ids = peerIds.length === 0 ? [] : peerIds.split(',');
      const next: Record<string, ConnectionDiagnostics> = {};
      for (const peerId of ids) {
        const diag = await session.getDiagnostics(peerId);
        if (diag) next[peerId] = diag;
      }
      if (alive) setRows(next);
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
    <ul className="diag-list""connection-diagnostics">
      {peers.map((peer) => (
        <li key={peer.peerId}>
          <strong>{peer.name ?? `Device ${shortPeerId(peer.peerId)}`}</strong>{' '}
          <span className="hint">
            {rows[peer.peerId] ? describe(rows[peer.peerId]!) : 'collecting…'}
          </span>
        </li>
      ))}
    </ul>
  );
}
