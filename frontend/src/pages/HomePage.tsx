import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRightLeft, PlusCircle, LogIn, ShieldCheck, Zap, UserX, MonitorSmartphone, Download } from 'lucide-react';
import { useRoomSession } from '../hooks/useRoomSession';
import { useInstallPrompt } from '../hooks/useInstallPrompt';
import { usePageMeta } from '../hooks/usePageMeta';
import { isWebRtcSupported } from '../config/env';
import { normalizeRoomCode } from '../utils/roomCode';
import { cleanShareTargetSearch } from '../utils/shareTarget';
import { MAX_DEVICE_NAME_LENGTH, sanitizeDeviceName } from '../utils/deviceName';
import { HistoryPanel } from '../components/HistoryPanel';
import { useToast } from '../components/Toast';

export function HomePage() {
  const { session, snapshot } = useRoomSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const { notify } = useToast();
  const [joinCode, setJoinCode] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [pendingCreate, setPendingCreate] = useState(false);
  const [nameDraft, setNameDraft] = useState(snapshot.deviceName ?? '');
  const [nameError, setNameError] = useState<string | null>(null);
  const { installed, canInstall, install } = useInstallPrompt();
  const supported = isWebRtcSupported();
  const hasDeviceName = sanitizeDeviceName(nameDraft) !== null;

  usePageMeta({
    title: 'Droply — Send Files Directly Between Devices',
    description:
      'Move files, folders and text between your devices over an encrypted WebRTC connection. Payloads are not uploaded to Droply storage; signaling and network metadata are still processed.',
    path: '/',
    structuredData: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'SoftwareApplication',
          name: 'Droply',
          url: 'https://droply.allkvd.dev/',
          applicationCategory: 'UtilitiesApplication',
          operatingSystem: 'Web',
          publisher: { '@id': 'https://droply.allkvd.dev/#organization' },
          description:
            'Browser-based peer-to-peer file and text transfer. Files move directly between devices over an encrypted WebRTC connection.',
        },
        {
          '@type': 'Organization',
          '@id': 'https://droply.allkvd.dev/#organization',
          name: 'AllKVD',
          url: 'https://allkvd.dev/',
          logo: 'https://droply.allkvd.dev/apple-touch-icon.png',
        },
      ],
    },
  });

  // The manifest shortcut and the OS share sheet both land here with a hint.
  // The shared payload itself is staged for the room rather than sent, since
  // nothing is connected until the user creates or joins one.
  // Capture the payload before scrubbing it from browser history/address bar.
  const [sharedPayload] = useState(() => params.get('text') ?? params.get('url') ?? params.get('title'));
  const [wantsRoom] = useState(() => params.get('action') === 'create');

  useEffect(() => {
    if (!params.has('text') && !params.has('url') && !params.has('title')) return;
    navigate(
      { pathname: location.pathname, search: cleanShareTargetSearch(location.search), hash: location.hash },
      { replace: true, state: location.state },
    );
  }, [location, navigate, params]);

  useEffect(() => {
    if (wantsRoom && supported && hasDeviceName) {
      setPendingCreate(true);
      session.createRoom();
    }
  }, [wantsRoom, supported, hasDeviceName, session]);

  // Once the room exists server-side, move into it.
  useEffect(() => {
    if (pendingCreate && snapshot.roomId) {
      navigate(`/room/${snapshot.roomId}`);
    }
  }, [pendingCreate, snapshot.roomId, navigate]);

  useEffect(() => {
    if (pendingCreate && snapshot.status === 'error') {
      setPendingCreate(false);
    }
  }, [pendingCreate, snapshot.status]);

  const saveDeviceName = (): boolean => {
    const name = sanitizeDeviceName(nameDraft);
    if (!name) {
      setNameError('Enter a name for this device first — it is shown to the devices you connect with.');
      return false;
    }
    setNameError(null);
    setNameDraft(name);
    return session.setDeviceName(name);
  };

  const createRoom = () => {
    if (!supported) return;
    if (!saveDeviceName()) return;
    setPendingCreate(true);
    session.createRoom();
  };

  const submitJoin = (event: FormEvent) => {
    event.preventDefault();
    if (!saveDeviceName()) return;
    let inviteUrl: URL;
    try {
      inviteUrl = new URL(joinCode.trim());
    } catch {
      inviteUrl = new URL('/', window.location.origin);
    }
    const routeMatch = inviteUrl.pathname.match(/^\/room\/([^/]+)\/?$/);
    const code = routeMatch ? normalizeRoomCode(routeMatch[1]!) : null;
    const invitationToken = new URLSearchParams(inviteUrl.hash.slice(1)).get('invite');
    if (!code || !invitationToken || !/^[A-Za-z0-9_-]{43}$/.test(invitationToken)) {
      setJoinError('Paste the full Droply invitation link or scan its QR code. A room code alone is only a reference.');
      return;
    }
    setJoinError(null);
    navigate(`/room/${code}#invite=${encodeURIComponent(invitationToken)}`);
  };

  const onInstall = async () => {
    const outcome = await install();
    if (outcome === 'unavailable') {
      notify('info', 'Your browser is already running Droply as an installed app, or does not offer installation.');
    }
  };

  return (
    <>
      {!supported && (
        <div className="card" role="alert" style={{ marginBottom: 'var(--space-5)', borderColor: 'var(--danger)' }}>
          <strong>This browser can’t run Droply.</strong>
          <p style={{ margin: '8px 0 0' }}>
            Droply needs WebRTC data channels, which are available in current versions of Chrome, Edge,
            Firefox and Safari. Please update or switch browsers.
          </p>
        </div>
      )}

      <section className="hero">
        <h1 className="hero-title">
          Send files. <span className="highlight">Directly</span> between your devices.
        </h1>
        <p className="hero-sub">
          Open Droply, create a room, scan the invitation QR with your other device — and drop files or text
          straight across. No uploads, no accounts, no cloud storage.
        </p>
        <div className="device-name-box">
          <label className="label" htmlFor="device-name">
            <MonitorSmartphone size={16} aria-hidden style={{ verticalAlign: '-3px', marginRight: 6 }} />
            This device’s name
          </label>
          <input
            id="device-name"
            className="input"
            placeholder="e.g. Maya’s Laptop"
            value={nameDraft}
            maxLength={MAX_DEVICE_NAME_LENGTH}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setNameDraft(event.target.value);
              if (nameError) setNameError(null);
              const name = sanitizeDeviceName(event.target.value);
              if (name) session.setDeviceName(name);
            }}
            onBlur={() => {
              if (sanitizeDeviceName(nameDraft)) saveDeviceName();
            }}
          />
          <p className="hint" style={{ marginTop: 'var(--space-2)' }}>
            Required before joining a room — it is shown to the other devices so everyone knows who is
            sending what.
          </p>
          {nameError && (
            <p role="alert" style={{ color: 'var(--danger)', margin: 'var(--space-2) 0 0' }}>
              {nameError}
            </p>
          )}
        </div>

        <div className="hero-actions">
          <button
            type="button"
            className="btn btn-primary btn-lg"
            onClick={createRoom}
            disabled={!supported || !hasDeviceName || pendingCreate || snapshot.status === 'connecting'}
          >
            <PlusCircle size={20} aria-hidden />
            {pendingCreate ? 'Creating room…' : 'Create a room'}
          </button>
        </div>
        {pendingCreate && snapshot.status === 'error' && (
          <p role="alert" style={{ color: 'var(--danger)', marginTop: 'var(--space-3)' }}>
            {snapshot.errorMessage ?? 'Could not create a room. Please try again.'}
          </p>
        )}

        <form className="join-box" style={{ marginTop: 'var(--space-6)' }} onSubmit={submitJoin}>
          <label className="visually-hidden" htmlFor="join-code">
            Invitation link
          </label>
          <input
            id="join-code"
            className="input"
            placeholder="Paste the Droply invitation link"
            value={joinCode}
            onChange={(event) => setJoinCode(event.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
          />
          <button type="submit" className="btn btn-outline" disabled={!supported || !hasDeviceName}>
            <LogIn size={16} aria-hidden /> Join
          </button>
        </form>
        {joinError && (
          <p role="alert" style={{ color: 'var(--danger)' }}>
            {joinError}
          </p>
        )}

        <div className="trust-points">
          <span>
            <ArrowRightLeft aria-hidden /> Peer-to-peer, browser to browser
          </span>
          <span>
            <UserX aria-hidden /> No account needed
          </span>
          <span>
            <ShieldCheck aria-hidden /> Encrypted in transit (WebRTC DTLS)
          </span>
          <span>
            <Zap aria-hidden /> Nothing stored on a server
          </span>
        </div>

        {sharedPayload && (
          <div className="card" style={{ marginTop: 'var(--space-5)' }} role="status">
            <h2 style={{ fontSize: '1.05rem' }}>Ready to send</h2>
            <p className="hint" style={{ marginTop: 0 }}>
              Something was shared into Droply. Create a room, connect your other device, then send it
              across — it stays on your devices the whole way.
            </p>
            <pre className="shared-payload">{sharedPayload.slice(0, 500)}</pre>
          </div>
        )}

        {canInstall && !installed && (
          <div className="card" style={{ marginTop: 'var(--space-5)' }}>
            <h2 style={{ fontSize: '1.05rem' }}>Install Droply</h2>
            <p className="hint" style={{ marginTop: 0 }}>
              Adds it to your home screen or app launcher and opens it in its own window. Transfers
              still need both devices online, exactly as they do in the browser.
            </p>
            <button type="button" className="btn btn-outline" onClick={() => void onInstall()}>
              <Download size={16} aria-hidden /> Install Droply
            </button>
          </div>
        )}
        {installed && (
          <p className="hint" style={{ marginTop: 'var(--space-4)' }}>
            Droply is installed. It runs in its own window, like a normal app.
          </p>
        )}
      </section>

      <HistoryPanel />
    </>
  );
}
