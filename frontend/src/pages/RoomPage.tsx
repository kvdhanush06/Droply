import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Copy, Share2, Users, Wifi, WifiOff, Home, MonitorSmartphone, KeyRound, Archive, Pause, Play, X, RotateCcw, Activity, ShieldCheck, Laptop, Smartphone, Tablet, Monitor } from 'lucide-react';
import { RoomCountdown } from '../components/RoomCountdown';
import { ConnectionDiagnosticsPanel } from '../components/ConnectionDiagnosticsPanel';
import { MAX_CONCURRENT_TRANSFERS } from '../services/transfer/constants';
import { useRoomSession } from '../hooks/useRoomSession';
import { normalizeRoomCode } from '../utils/roomCode';
import { canShare, copyTextToClipboard, shareLink } from '../services/clipboard/clipboard';
import { useToast } from '../components/Toast';
import { StatusBadge } from '../components/StatusBadge';
import { QrCode } from '../components/QrCode';
import { DropZone } from '../components/DropZone';
import { TextPanel } from '../components/TextPanel';
import { TransferItemCard } from '../components/TransferItemCard';
import { OfferPanel } from '../components/OfferPanel';
import { PasswordPrompt } from '../components/PasswordPrompt';
import { PasswordDialog } from '../components/PasswordDialog';
import { HistoryPanel } from '../components/HistoryPanel';
import type { HistoryEntry } from '../services/history/transferHistory';
import type { DeviceKind } from '../services/transfer/protocol';
import { shortPeerId } from '../utils/format';
import { MAX_DEVICE_NAME_LENGTH, sanitizeDeviceName } from '../utils/deviceName';
import { canStreamToDisk } from '../services/transfer/diskStreaming';
import { usePageMeta } from '../hooks/usePageMeta';

/** Device-name form for conflicts; prefilled with the clashing name. */
function NameConflictForm({ currentName, onSave }: { currentName: string; onSave: (name: string) => void }) {
  const [draft, setDraft] = useState(currentName);
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = sanitizeDeviceName(draft);
    if (!name) {
      setError('Enter a name for this device to join the room.');
      return;
    }
    if (name.toLowerCase() === currentName.trim().toLowerCase()) {
      setError('That name is the one already taken — please choose a different one.');
      return;
    }
    onSave(name);
  };

  return (
    <form onSubmit={submit} className="device-gate-form">
      <label className="label" htmlFor="conflict-device-name">
        This device’s name
      </label>
      <input
        id="conflict-device-name"
        className="input"
        value={draft}
        maxLength={MAX_DEVICE_NAME_LENGTH}
        autoComplete="off"
        spellCheck={false}
        autoFocus
        onChange={(event) => {
          setDraft(event.target.value);
          if (error) setError(null);
        }}
      />
      {error && (
        <p role="alert" style={{ color: 'var(--danger)', margin: 0 }}>
          {error}
        </p>
      )}
      <button type="submit" className="btn btn-primary" disabled={!sanitizeDeviceName(draft)}>
        Save name &amp; join the room
      </button>
    </form>
  );
}

/**
 * Confirmation screen shown on a room link before anything joins: the user
 * sees exactly which room they will enter and under which device name. The
 * join fires only when they press the button, so a name conflict surfaces
 * at that moment (with the rename form) instead of after a phantom
 * navigation or a refresh.
 */
function JoinInterstitial({
  roomId,
  deviceName,
  currentRoomId,
  invitationAvailable,
  onJoin,
  onLeaveAndJoin,
  onRename,
}: {
  roomId: string;
  deviceName: string;
  currentRoomId: string | null;
  invitationAvailable: boolean;
  onJoin: () => void;
  onLeaveAndJoin: () => void;
  onRename: (name: string) => void;
}) {
  const [changing, setChanging] = useState(false);
  const inAnotherRoom = currentRoomId !== null && currentRoomId !== roomId;

  return (
    <section className="card device-gate" aria-labelledby="join-interstitial-heading">
      <h1 id="join-interstitial-heading" style={{ fontSize: '1.3rem' }}>
        <MonitorSmartphone size={20} aria-hidden style={{ verticalAlign: '-3px', marginRight: 8 }} />
        Join room <span className="room-code">{roomId}</span>
      </h1>
      {inAnotherRoom ? (
        <p>
          This device is currently in room <strong>{currentRoomId}</strong>. Leave it to join room{' '}
          <strong>{roomId}</strong> instead.
        </p>
      ) : (
        <p>
          You are about to join this room as <strong>{deviceName}</strong>. Device names must be unique per room —
          if the name is already taken you can pick another before connecting.
        </p>
      )}
      {!invitationAvailable && (
        <p role="alert" style={{ color: 'var(--danger)' }}>
          A room code alone cannot join. Ask the room owner to share the current invitation link or QR code.
        </p>
      )}
      {changing ? (
        <NameConflictForm currentName={deviceName} onSave={onRename} />
      ) : (
        <div className="share-row" style={{ justifyContent: 'flex-start' }}>
          {inAnotherRoom ? (
            <button type="button" className="btn btn-primary" onClick={onLeaveAndJoin} disabled={!invitationAvailable}>
              Leave room {currentRoomId} &amp; join {roomId}
            </button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={onJoin} disabled={!invitationAvailable}>
              Join as {deviceName}
            </button>
          )}
          <button type="button" className="btn btn-outline" onClick={() => setChanging(true)}>
            Change name
          </button>
        </div>
      )}
    </section>
  );
}

/** Mandatory device-name gate shown before joining a room from a link. */
function DeviceNameGate({ onSave }: { onSave: (name: string) => void }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = sanitizeDeviceName(draft);
    if (!name) {
      setError('Enter a name for this device to join the room.');
      return;
    }
    onSave(name);
  };

  return (
    <section className="card device-gate" aria-labelledby="device-gate-heading">
      <h1 id="device-gate-heading" style={{ fontSize: '1.3rem' }}>
        <MonitorSmartphone size={20} aria-hidden style={{ verticalAlign: '-3px', marginRight: 8 }} />
        Name this device first
      </h1>
      <p>
        The other devices in the room will see this name next to everything you send and receive.
      </p>
      <form onSubmit={submit} className="device-gate-form">
        <label className="label" htmlFor="gate-device-name">
          This device’s name
        </label>
        <input
          id="gate-device-name"
          className="input"
          placeholder="e.g. Maya’s Phone"
          value={draft}
          maxLength={MAX_DEVICE_NAME_LENGTH}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          onChange={(event) => {
            setDraft(event.target.value);
            if (error) setError(null);
          }}
        />
        {error && (
          <p role="alert" style={{ color: 'var(--danger)', margin: 0 }}>
            {error}
          </p>
        )}
        <button type="submit" className="btn btn-primary" disabled={!sanitizeDeviceName(draft)}>
          Save &amp; join the room
        </button>
      </form>
    </section>
  );
}

function DeviceKindIcon({ kind, size = 16 }: { kind: DeviceKind | null; size?: number }) {
  switch (kind) {
    case 'phone':
      return <Smartphone size={size} aria-hidden />;
    case 'tablet':
      return <Tablet size={size} aria-hidden />;
    case 'laptop':
      return <Laptop size={size} aria-hidden />;
    default:
      return <Monitor size={size} aria-hidden />;
  }
}

export function RoomPage() {
  const { roomId: rawParam } = useParams<{ roomId: string }>();
  const roomId = rawParam ? normalizeRoomCode(rawParam) : null;
  // The room code is only a locator. The high-entropy invite is kept in the
  // URL fragment so browsers never send it in HTTP requests or referrers.
  usePageMeta({
    title: roomId ? `Room ${roomId}` : 'Room',
    description: 'A private Droply transfer room. Files move directly between the devices in this room.',
    path: '/room',
  });
  const { session, snapshot } = useRoomSession();
  const navigate = useNavigate();
  const { notify } = useToast();
  const notifiedTransfers = useRef(new Set<string>());
  const lastErrorRef = useRef<string | null>(null);
  const [zipEnabled, setZipEnabled] = useState(false);
  const [invitationToken] = useState(() => {
    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    const token = hashParams.get('invite');
    return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
  });
  const [passwordEnabled, setPasswordEnabled] = useState(false);
  const [passwordFiles, setPasswordFiles] = useState<File[] | null>(null);
  const [concurrency, setConcurrency] = useState(session.getConcurrentTransfers());
  /** null = every connected device; otherwise the chosen peer id. */
  const [sendTarget, setSendTarget] = useState<string | null>(null);
  /** Batches whose password is being verified right now (receiver side). */
  const [verifyingBatches, setVerifyingBatches] = useState<string[]>([]);

  const hasActiveOutgoingTransfers = snapshot.transfers.some(
    (transfer) => transfer.direction === 'outgoing' && transfer.status === 'active',
  );
  const hasPausedOutgoingTransfers = snapshot.transfers.some(
    (transfer) => transfer.direction === 'outgoing' && transfer.status === 'queued' && transfer.paused,
  );
  const hasPendingTransfers = snapshot.transfers.some(
    (transfer) => transfer.status === 'active' || transfer.status === 'queued',
  );

  // A room URL never auto-joins: the interstitial below confirms the room and
  // the device name first, so a name conflict surfaces the moment the user
  // commits to joining — never after a phantom navigation or a refresh.
  // Entering this page also clears a stale name-conflict from another room.
  useEffect(() => {
    if (snapshot.nameConflictError !== null) session.clearNameConflict();
  }, [roomId, session, snapshot.nameConflictError]);

  // Notify on completed / failed transfers (once per transfer).
  useEffect(() => {
    for (const transfer of snapshot.transfers) {
      const key = `${transfer.transferId}:${transfer.status}`;
      if (notifiedTransfers.current.has(key)) continue;
      if (transfer.status === 'completed' && transfer.direction === 'incoming') {
        notifiedTransfers.current.add(key);
        notify('success', `Received “${transfer.name}”.`);
      } else if (transfer.status === 'failed') {
        notifiedTransfers.current.add(key);
        notify('error', `Transfer of “${transfer.name}” failed.`);
      }
    }
  }, [snapshot.transfers, notify]);

  // Surface session-level problems instead of failing silently.
  useEffect(() => {
    const message = snapshot.errorMessage;
    if (!message || message === lastErrorRef.current) return;
    lastErrorRef.current = message;
    notify('error', message);
  }, [snapshot.errorMessage, notify]);

  // The “checking password” card clears as soon as the first file of the
  // unlocked batch arrives, when the prompt re-opens (wrong password), or —
  // as a bounded safety net for races like a sender withdrawal — after 45s.
  const verifyingSince = useRef(new Map<string, number>());
  const incomingCount = snapshot.transfers.filter((transfer) => transfer.direction === 'incoming').length;
  const incomingCountRef = useRef(incomingCount);
  useEffect(() => {
    const grew = incomingCount > incomingCountRef.current;
    incomingCountRef.current = incomingCount;
    if (grew && verifyingBatches.length > 0) {
      verifyingSince.current.clear();
      setVerifyingBatches([]);
    }
  }, [incomingCount, verifyingBatches.length]);
  useEffect(() => {
    if (verifyingBatches.length === 0) return;
    const reopened = verifyingBatches.filter((batchId) =>
      snapshot.passwordPrompts.some((prompt) => prompt.batchId === batchId),
    );
    const expired = verifyingBatches.filter(
      (batchId) => Date.now() - (verifyingSince.current.get(batchId) ?? 0) > 45_000,
    );
    const stale = [...reopened, ...expired];
    if (stale.length > 0) {
      setVerifyingBatches((prev) => prev.filter((batchId) => !stale.includes(batchId)));
      for (const batchId of stale) verifyingSince.current.delete(batchId);
    }
  }, [snapshot.passwordPrompts, verifyingBatches]);

  // NOTE: every hook must live above the early returns below (invalid room
  // code, name gate, join interstitial) so the hook order never changes
  // between renders (React error #310).

  // Paste-to-send: files on the clipboard join the queue directly. Ignored
  // while typing in an input (message box, name fields) so normal text
  // pasting is never hijacked.
  //
  // onFiles lives below the early returns, so the listener cannot close over
  // it directly. Instead it reads `latest` — a ref the render body repoints at
  // the current onFiles. Assigning in an effect rather than during render
  // keeps this safe under concurrent rendering and StrictMode's double invoke,
  // which would otherwise let the gate and interstitial screens keep firing
  // the previous room's onFiles.
  const latest = useRef<{ onFiles: (files: File[]) => void; ready: boolean }>({
    onFiles: () => undefined,
    ready: false,
  });
  useEffect(() => {
    const handler = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length === 0 || !latest.current.ready) return;
      event.preventDefault();
      latest.current.onFiles(files);
      notify('info', `Pasted ${files.length === 1 ? '1 file' : `${files.length} files`} — sending.`);
    };
    document.addEventListener('paste', handler);
    return () => document.removeEventListener('paste', handler);
  }, [notify]);

  // "New room": leaves the current room, creates a fresh one (fresh code and
  // QR), and swaps the URL without a full page reload.
  const creatingNewRoom = useRef(false);
  useEffect(() => {
    if (!creatingNewRoom.current) return;
    if (snapshot.roomId && snapshot.roomId !== roomId) {
      creatingNewRoom.current = false;
      navigate(`/room/${snapshot.roomId}`, { replace: true });
    }
  }, [snapshot.roomId, roomId, navigate]);

  const repeatInputRef = useRef<HTMLInputElement>(null);

  const activeInvitation = snapshot.invitationToken ?? invitationToken;
  const roomUrl = useMemo(
    () =>
      snapshot.roomId && activeInvitation
        ? `${window.location.origin}/room/${snapshot.roomId}#invite=${encodeURIComponent(activeInvitation)}`
        : '',
    [snapshot.roomId, activeInvitation],
  );

  useEffect(() => {
    if (!snapshot.roomId || !snapshot.invitationToken) return;
    const expectedHash = `#invite=${encodeURIComponent(snapshot.invitationToken)}`;
    if (window.location.hash !== expectedHash) {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}${expectedHash}`);
    }
  }, [snapshot.roomId, snapshot.invitationToken]);

  if (!roomId) {
    return (
      <section className="card" role="alert">
        <h1>That room link doesn’t look right</h1>
        <p>The address should contain an 8-character room code, for example K7QF-9X2A.</p>
        <Link to="/" className="btn btn-primary">
          <Home size={16} aria-hidden /> Back to Droply
        </Link>
      </section>
    );
  }

  // Naming this device is mandatory before the session joins the room.
  if (!snapshot.deviceName) {
    return <DeviceNameGate onSave={(name) => session.setDeviceName(name)} />;
  }

  // Fresh arrival on a room URL (shared link / code entry): confirm the room
  // and the device name before any join request leaves this device.
  const inRoomFlow =
    snapshot.roomId === roomId || snapshot.nameConflictError !== null || snapshot.status !== 'idle';
  if (!inRoomFlow) {
    return (
      <JoinInterstitial
        roomId={roomId}
        deviceName={snapshot.deviceName}
        currentRoomId={snapshot.roomId}
        invitationAvailable={invitationToken !== null || snapshot.invitationToken !== null}
        onJoin={() => session.joinRoom(roomId, invitationToken ?? snapshot.invitationToken)}
        onLeaveAndJoin={() => session.joinRoom(roomId, invitationToken ?? snapshot.invitationToken)}
        onRename={(name) => {
          session.setDeviceName(name);
          session.joinRoom(roomId, invitationToken ?? snapshot.invitationToken);
        }}
      />
    );
  }

  // The server refused the join because another device in the room already
  // uses this name. Let the user pick a different one without leaving the page.
  if (snapshot.nameConflictError) {
    return (
      <section className="card device-gate" aria-labelledby="name-conflict-heading">
        <h1 id="name-conflict-heading" style={{ fontSize: '1.3rem' }}>
          <MonitorSmartphone size={20} aria-hidden style={{ verticalAlign: '-3px', marginRight: 8 }} />
          Name already in use
        </h1>
        <p role="alert" style={{ color: 'var(--danger)', margin: '0 0 var(--space-4)' }}>
          {snapshot.nameConflictError}
        </p>
        <NameConflictForm
          currentName={snapshot.deviceName}
          onSave={(name) => {
            session.setDeviceName(name);
            session.joinRoom(roomId, invitationToken ?? snapshot.invitationToken);
          }}
        />
      </section>
    );
  }

  const copyLink = async () => {
    const ok = await copyTextToClipboard(roomUrl);
    notify(ok ? 'success' : 'error', ok ? 'Room link copied.' : 'Could not copy the link.');
  };

  const copyCode = async () => {
    if (!snapshot.roomId) return;
    const ok = await copyTextToClipboard(snapshot.roomId);
    notify(ok ? 'success' : 'error', ok ? 'Room code copied.' : 'Could not copy the code.');
  };

  const share = async () => {
    const shared = await shareLink('Join my Droply room', 'Send files directly between our devices.', roomUrl);
    if (!shared) await copyLink();
  };

  const ready = snapshot.status === 'ready';
  const showPairing = snapshot.status === 'waiting' || snapshot.status === 'connecting-peers' || ready;

  const onFiles = (files: File[], handles?: FileSystemFileHandle[]) => {
    if (handles) session.attachHandles(files, handles);
    if (passwordEnabled) {
      // Ask for the password in the custom dialog before anything is sent.
      setPasswordFiles(files);
      return;
    }
    void session.sendFiles(files, { zip: zipEnabled, zipLevel: 6, password: null }, sendTarget ? [sendTarget] : undefined);
  };
  latest.current = { onFiles, ready };

  // History "Send again": one-click through the stored File System Access
  // handle when available; otherwise the user re-picks the file.
  const handleSendAgain = async (entry: HistoryEntry) => {
    const targets = sendTarget ? [sendTarget] : undefined;
    const result = await session.repeatSend(entry, targets);
    if (result === 'started') return;
    if (result === 'denied') {
      notify('error', 'Read access to the file was denied.');
      return;
    }
    if (result === 'no-peer') {
      notify('error', 'No device is connected yet.');
      return;
    }
    repeatInputRef.current?.click();
  };

  const startNewRoom = () => {
    creatingNewRoom.current = true;
    session.leaveRoom();
    session.createRoom();
  };

  const confirmPasswordSend = (password: string) => {
    const files = passwordFiles;
    setPasswordFiles(null);
    setPasswordEnabled(false);
    if (files && files.length > 0) {
      if (zipEnabled) notify('info', 'Preparing your archive — the transfer starts automatically.');
      void session.sendFiles(files, {
        zip: zipEnabled,
        zipLevel: 6,
        password,
      }, sendTarget ? [sendTarget] : undefined);
    }
  };

  return (
    <section aria-labelledby="room-heading">
      <div className="room-status-row">
        <div>
          <h1 id="room-heading" style={{ marginBottom: 4 }}>
            Room <span className="room-code">{snapshot.roomId ?? roomId}</span>
          </h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <StatusBadge status={snapshot.status} />
            {ready && (
              <span
                className="hint"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                title="All file and text data travels over a DTLS-encrypted WebRTC connection; the server only relays connection setup."
              >
                <ShieldCheck size={13} aria-hidden color="var(--success)" /> Encrypted link
              </span>
            )}
            <RoomCountdown expiresAt={snapshot.expiresAt} />
          </div>
        </div>
        <div className="share-row">
          <button type="button" className="btn btn-outline btn-sm" onClick={startNewRoom}>
            <RotateCcw size={14} aria-hidden /> New room
          </button>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => {
              session.leaveRoom();
              navigate('/');
            }}
          >
            <Home size={14} aria-hidden /> Leave room
          </button>
        </div>
      </div>

      {snapshot.status === 'error' && (
        <div className="card" role="alert" style={{ borderColor: 'var(--danger)', marginBottom: 'var(--space-5)' }}>
          <h2 style={{ fontSize: '1.1rem' }}>Something went wrong</h2>
          <p style={{ marginBottom: 'var(--space-3)' }}>{snapshot.errorMessage ?? 'The connection failed.'}</p>
          <div className="share-row" style={{ justifyContent: 'flex-start' }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => session.joinRoom(roomId, invitationToken ?? snapshot.invitationToken)}
            >
              Try again
            </button>
            <Link to="/" className="btn btn-outline btn-sm">
              Back home
            </Link>
          </div>
        </div>
      )}

      {snapshot.status === 'expired' && (
        <div className="card" role="alert" style={{ marginBottom: 'var(--space-5)' }}>
          <h2 style={{ fontSize: '1.1rem' }}>This room expired</h2>
          <p>Rooms disappear after a period of inactivity. Create a fresh room to keep sending.</p>
          <Link to="/" className="btn btn-primary btn-sm">
            Create a new room
          </Link>
        </div>
      )}

      <OfferPanel
        offers={snapshot.offers}
        canStreamToDisk={canStreamToDisk()}
        onAcceptAll={(batchId, writer) => session.acceptOffer(batchId, writer)}
        onAcceptSelected={(batchId, selected) => session.acceptOfferItems(batchId, selected)}
        onDecline={(batchId) => session.declineOffer(batchId)}
      />

      <PasswordPrompt
        prompts={snapshot.passwordPrompts}
        onSubmit={(batchId, password) => {
          verifyingSince.current.set(batchId, Date.now());
          setVerifyingBatches((prev) => (prev.includes(batchId) ? prev : [...prev, batchId]));
          void session.submitOfferPassword(batchId, password).then((ok) => {
            if (!ok) {
              verifyingSince.current.delete(batchId);
              setVerifyingBatches((prev) => prev.filter((id) => id !== batchId));
              notify('error', 'Could not start the password check. Please check the transfer is still active and try again.');
            }
          });
        }}
        onCancel={(batchId) => {
          verifyingSince.current.delete(batchId);
          setVerifyingBatches((prev) => prev.filter((id) => id !== batchId));
          session.cancelOfferPassword(batchId);
        }}
      />

      {verifyingBatches.length > 0 && (
        <section className="card password-panel" aria-live="polite">
          <h2>
            <KeyRound size={16} aria-hidden style={{ verticalAlign: '-3px', marginRight: 6 }} />
            Checking the password…
          </h2>
          <p className="hint" style={{ marginTop: 0 }}>
            Verifying it securely with the sending device. This takes a few seconds — the transfer
            starts automatically afterwards.
          </p>
          <div className="progress" role="progressbar" aria-label="Checking password">
            <div className="progress-fill indeterminate" />
          </div>
        </section>
      )}

      {Object.entries(snapshot.zipProgress).length > 0 && (
        <section className="card password-panel" aria-live="polite">
          <h2>
            <Archive size={16} aria-hidden style={{ verticalAlign: '-3px', marginRight: 6 }} />
            Preparing your files…
          </h2>
          {Object.entries(snapshot.zipProgress).map(([peerId, progress]) => {
            const peerName = snapshot.peers.find((peer) => peer.peerId === peerId)?.name;
            const percent = Math.round((progress.done / Math.max(1, progress.total)) * 100);
            return (
              <div key={peerId} style={{ marginBottom: 'var(--space-3)' }}>
                <p className="hint" style={{ marginTop: 0, marginBottom: 6 }}>
                  Compressing {progress.done} of {progress.total} {progress.total === 1 ? 'file' : 'files'}
                  {peerName ? ` for ${peerName}` : ''} — the transfer starts automatically when the
                  archive is ready. You can keep using the page meanwhile.
                </p>
                <div
                  className="progress"
                  role="progressbar"
                  aria-label={`Preparing archive${peerName ? ` for ${peerName}` : ''}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                >
                  <div className="progress-fill" style={{ width: `${percent}%` }} />
                </div>
              </div>
            );
          })}
        </section>
      )}

      {passwordFiles && (
        <PasswordDialog
          fileCount={passwordFiles.length}
          onConfirm={confirmPasswordSend}
          onCancel={() => setPasswordFiles(null)}
        />
      )}

      <div className="room-grid">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
          {snapshot.peers.length > 0 && (
            <div className="select-row">
              <label className="label" htmlFor="send-target">
                Send to
              </label>
              <select
                id="send-target"
                className="input select-sm"
                value={sendTarget ?? ''}
                onChange={(event) => setSendTarget(event.target.value === '' ? null : event.target.value)}
              >
                <option value="">All devices</option>
                {snapshot.peers
                  .filter((peer) => peer.state === 'connected')
                  .map((peer) => (
                    <option key={peer.peerId} value={peer.peerId}>
                      {peer.name ?? `Device ${shortPeerId(peer.peerId)}`}
                    </option>
                  ))}
              </select>
            </div>
          )}
          <DropZone
            disabled={!ready}
            onFiles={onFiles}
            zipEnabled={zipEnabled}
            onToggleZip={setZipEnabled}
            passwordEnabled={passwordEnabled}
            onTogglePassword={setPasswordEnabled}
          />

          {snapshot.transfers.length > 0 && (
            <section aria-label="Transfers">
              <div className="transfers-header">
                <h2 style={{ fontSize: '1.05rem' }}>
                  Transfers{' '}
                  <span className="hint" style={{ fontWeight: 400 }}>
                    ·{' '}
                    {snapshot.transfers.filter((transfer) => transfer.status === 'completed').length} of{' '}
                    {snapshot.transfers.length} complete
                  </span>
                </h2>
                <div className="transfer-toolbar">
                  <label className="hint" htmlFor="concurrency-select">
                    Simultaneous
                  </label>
                  <select
                    id="concurrency-select"
                    className="input select-sm"
                    value={concurrency}
                    onChange={(event) => {
                      const nextConcurrency = Number(event.target.value);
                      setConcurrency(nextConcurrency);
                      session.setConcurrentTransfers(nextConcurrency);
                    }}
                  >
                    {Array.from({ length: MAX_CONCURRENT_TRANSFERS }, (_, index) => index + 1).map((concurrencyLimit) => (
                      <option key={concurrencyLimit} value={concurrencyLimit}>
                        {concurrencyLimit}
                      </option>
                    ))}
                  </select>
                  {hasActiveOutgoingTransfers && (
                    <button
                      type="button"
                      className="btn btn-sm btn-outline"
                      onClick={() => session.pauseAllTransfers()}
                    >
                      <Pause size={14} aria-hidden /> Pause all
                    </button>
                  )}
                  {hasPausedOutgoingTransfers && (
                    <button
                      type="button"
                      className="btn btn-sm btn-outline"
                      onClick={() => session.resumeAllTransfers()}
                    >
                      <Play size={14} aria-hidden /> Resume all
                    </button>
                  )}
                  {hasPendingTransfers && (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => session.cancelAllTransfers()}
                    >
                      <X size={14} aria-hidden /> Cancel all
                    </button>
                  )}
                </div>
              </div>
              <ul className="transfer-list">
                {snapshot.transfers.map((item) => (
                  <TransferItemCard
                    key={item.transferId}
                    item={item}
                    stats={session.statsFor(item.transferId)}
                    onCancel={(id) => session.cancelTransfer(id)}
                    onPause={(id) => session.pauseTransfer(id)}
                    onResume={(id) => session.resumeTransfer(id)}
                    onRetry={(id) => {
                      if (!session.retryTransfer(id)) {
                        notify('error', 'Could not retry — the receiving device is not connected.');
                      }
                    }}
                    onDismiss={(id) => session.dismissTransfer(id)}
                    onMove={(id, direction) => session.moveQueuedTransfer(id, direction)}
                  />
                ))}
              </ul>
            </section>
          )}

          <TextPanel
            disabled={!ready}
            conversation={snapshot.conversation}
            onSend={(text) => session.sendText(text, sendTarget ? [sendTarget] : undefined)}
            onClear={() => session.clearConversation()}
          />
        </div>

        <aside style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
          {showPairing && snapshot.roomId && (
            <section className="card qr-panel" aria-labelledby="pair-heading">
              <h2 id="pair-heading" style={{ fontSize: '1.05rem', marginBottom: 0 }}>
                Add a device
              </h2>
              <QrCode value={roomUrl} fallbackText={snapshot.roomId} />
              <p className="hint" style={{ margin: 0 }}>
                Scan the QR or share the invitation link. The code below is only a reference and cannot authorize a join by itself:
              </p>
              <p className="room-code" style={{ margin: 0 }}>
                {snapshot.roomId}
              </p>
              <div className="share-row">
                <button type="button" className="btn btn-sm btn-outline" onClick={() => void copyLink()}>
                  <Copy size={14} aria-hidden /> Copy link
                </button>
                <button type="button" className="btn btn-sm btn-outline" onClick={() => void copyCode()}>
                  <Copy size={14} aria-hidden /> Copy code
                </button>
                {canShare() && (
                  <button type="button" className="btn btn-sm btn-outline" onClick={() => void share()}>
                    <Share2 size={14} aria-hidden /> Share
                  </button>
                )}
              </div>
              <p className="hint" style={{ margin: 'var(--space-2) 0 0' }}>
                Anyone in this room can replace the invitation. Old links stop working; connected devices stay connected.
              </p>
              <button
                type="button"
                className="btn btn-sm btn-outline"
                onClick={() => {
                  if (!session.rotateInvitation()) notify('error', 'Could not refresh the invitation. Check the room connection and try again.');
                }}
                disabled={snapshot.status === 'reconnecting' || snapshot.status === 'connecting'}
              >
                Refresh invitation link
              </button>
            </section>
          )}

          <section className="card" aria-labelledby="devices-heading">
            <h2 id="devices-heading" style={{ fontSize: '1.05rem' }}>
              <Users size={16} aria-hidden style={{ verticalAlign: '-3px', marginRight: 6 }} />
              Devices in this room
            </h2>
            <ul className="peer-list" role="list">
              <li className="peer-row peer-self">
                <Wifi size={16} aria-hidden color="var(--success)" />
                <span>{snapshot.deviceName}</span>
                <span className="hint" style={{ margin: 0 }}>
                  this device
                </span>
              </li>
              {snapshot.peers.map((peer) => (
                <li key={peer.peerId} className="peer-row">
                  {peer.state === 'connected' ? (
                    peer.kind ? (
                      <DeviceKindIcon kind={peer.kind} />
                    ) : (
                      <Wifi size={16} aria-hidden color="var(--success)" />
                    )
                  ) : (
                    <WifiOff size={16} aria-hidden color="var(--warning)" />
                  )}
                  <span>{peer.name ?? `Device ${shortPeerId(peer.peerId)}`}</span>
                  <span className="hint" style={{ margin: 0 }}>
                    {peer.state === 'connected' ? 'connected' : peer.state}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => session.disconnectPeer(peer.peerId)}
                    aria-label={`Disconnect from ${peer.name ?? shortPeerId(peer.peerId)}`}
                  >
                    Disconnect
                  </button>
                </li>
              ))}
            </ul>
            {snapshot.peers.length === 0 && (
              <p className="hint">
                Only this device is here. Open the room link on another device to connect.
              </p>
            )}
            <p className="hint" style={{ marginTop: 'var(--space-2)', marginBottom: 0 }}>
              Rooms hold up to 4 devices — an intentional limit that keeps the direct mesh fast and
              reliable.
            </p>
            <details className="diag-details" style={{ marginTop: 'var(--space-3)' }}>
              <summary style={{ cursor: 'pointer' }}>
                <Activity size={14} aria-hidden style={{ verticalAlign: '-2px', marginRight: 6 }} />
                Connection details
              </summary>
              <ConnectionDiagnosticsPanel session={session} peers={snapshot.peers} />
              {snapshot.reconnectAttempts > 0 && (
                <p className="hint" style={{ marginTop: 'var(--space-2)' }}>
                  Signaling reconnect attempt {snapshot.reconnectAttempts} of 6.
                </p>
              )}
            </details>
          </section>

          <HistoryPanel onSendAgain={(entry) => void handleSendAgain(entry)} />
          <input
            ref={repeatInputRef}
            type="file"
            multiple
            className="visually-hidden"
            tabIndex={-1}
            aria-hidden
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              if (files.length > 0) onFiles(files);
              event.target.value = '';
            }}
          />
        </aside>
      </div>
    </section>
  );
}
