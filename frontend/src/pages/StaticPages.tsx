import { usePageMeta, type PageMeta } from '../hooks/usePageMeta';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import type { ReactNode } from 'react';

/**
 * Plain informational pages. They exist because these are the questions people
 * actually arrive with, and answering them properly is more use than a
 * landing page full of adjectives would be.
 */

const softwareApp = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'Droply',
  applicationCategory: 'UtilitiesApplication',
  operatingSystem: 'Any modern browser',
  url: 'https://droply.allkvd.dev/',
  description:
    'Browser-based peer-to-peer file and text transfer. Files move directly between devices over an encrypted WebRTC connection.',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  featureList: [
    'Peer-to-peer file, folder and text transfer',
    'No account or upload required',
    'Optional end-to-end password protection',
    'Works between phone, tablet and computer',
  ],
};

function Article({ meta, children }: { meta: PageMeta; children: ReactNode }) {
  usePageMeta(meta);
  return (
    <article className="prose">
      {children}
      <p className="page-cta">
        <Link to="/" className="btn btn-primary">
          Open Droply <ArrowRight size={16} aria-hidden />
        </Link>
      </p>
    </article>
  );
}

export function AboutPage() {
  return (
    <Article
      meta={{
        title: 'About Droply',
        description:
          'How Droply moves files straight between your devices: what the server does, what it never sees, and when a direct connection is not possible.',
        path: '/about',
        structuredData: softwareApp,
      }}
    >
      <h1>About Droply</h1>
      <p>
        Droply is a small tool for moving files and text between your own devices — or a friend’s —
        without uploading anything to a server. Open the site, create a room, connect a second device
        with a link, code or QR scan, and drop whatever you want to send.
      </p>
      <h2>How it works</h2>
      <p>
        The Droply server has exactly one job: helping two browsers find each other. It relays the tiny
        signaling messages (SDP offers, answers and ICE candidates) that WebRTC needs to open a direct
        connection. After that, the file itself streams device-to-device over an encrypted WebRTC
        DataChannel — it never passes through Droply’s servers in the normal peer-to-peer path.
      </p>
      <h2>Rooms are temporary</h2>
      <p>
        Rooms live only in server memory. They expire after a period of inactivity and vanish entirely
        when everyone leaves or the server restarts. There is no database of transfers, no file storage
        and no accounts.
      </p>
      <h2>When direct connections aren’t possible</h2>
      <p>
        Some networks (strict firewalls, symmetric NATs, captive portals) block direct peer connections.
        If a TURN relay is configured by the operator, traffic can be relayed through that server as a
        fallback. Without one, Droply will tell you the connection could not be established instead of
        silently failing.
      </p>
      <p>
        See <Link to="/privacy">Privacy</Link> for exactly what the server records, or read how{' '}
        <Link to="/send-files-without-uploading">sending files without uploading</Link> works in
        practice.
      </p>
    </Article>
  );
}

export function PrivacyPage() {
  return (
    <Article
      meta={{
        title: 'Privacy',
        description:
          'What Droply servers, network services and connected peers can observe during a browser-to-browser transfer.',
        path: '/privacy',
      }}
    >
      <h1>Privacy</h1>
      <p>
        Droply is designed to move your data between your devices with as little server involvement as
        possible.
      </p>
      <h2>What the server sees</h2>
      <ul>
        <li>Room codes, temporary peer identifiers, device names, connection events and room timing while a room is active.</li>
        <li>WebRTC signaling metadata, including connection descriptions and ICE candidates.</li>
        <li>The signaling process receives client network addresses. Some operational log events include an address, and the hosting provider may retain network or request metadata under its own policies.</li>
        <li>Application logs do not intentionally include file contents, text messages, clipboard contents, passwords, SDP or ICE candidate strings.</li>
      </ul>
      <h2>What the server never sees</h2>
      <ul>
        <li>File contents — they stream directly between browsers over an encrypted WebRTC DataChannel (DTLS).</li>
        <li>Text and clipboard contents you send.</li>
        <li>Your files are never written to disk on the server; there is no upload step.</li>
        <li>Transfer passwords. They are used to derive an encryption key on your two devices and are never transmitted.</li>
      </ul>
      <h2>TURN relays</h2>
      <p>
        If the operator configures a TURN server and your network blocks direct connections, your traffic
        may be relayed through that TURN server. Relayed traffic is still encrypted with DTLS, but the
        relay operator processes network addresses and can observe connection metadata such as timing and
        traffic volume. The signaling service coordinates the connection but does not store transfer data.
        If no TURN server is configured, connections that can’t be established directly simply fail with
        a clear message.
      </p>
      <h2>Network-address privacy</h2>
      <p>
        A direct ICE connection can expose network-address information to the other device. STUN helps
        discover connectivity; it is not an anonymity service. A TURN-only connection can hide a direct
        address from the other peer by using relay candidates, but the TURN provider still sees the
        network connection. Relay-only mode is not currently offered as a user setting.
      </p>
      <p>
        DTLS protects data-channel traffic between the two browser endpoints. It does not verify a
        person’s identity or protect a compromised device, malicious browser extension, or content that
        the recipient chooses to save or share. A matching transfer size is not proof of who sent a file.
      </p>
      <h2>Data you share stays between peers</h2>
      <p>
        Anyone with the room code can attempt to join until the room fills or expires. Room membership is
        temporary and capacity-limited; a room code is not a verified identity or a high-entropy secret.
        Share it only with intended recipients.
      </p>
      <h2>Stored on this device only</h2>
      <ul>
        <li>Your device name and your transfer history (file names, sizes, who sent what, timestamps) live in this browser’s local storage. They are never sent to the server and survive a page refresh.</li>
        <li>Your device name is shared directly with the devices in your room so they can show who is sending what.</li>
      </ul>
      <p>
        The history panel has a <strong>Stop recording</strong> button, which switches recording off and
        deletes anything already stored. It is off the record from the moment you press it — Droply
        cannot recover it for you.
      </p>
    </Article>
  );
}

export function TermsPage() {
  return (
    <Article
      meta={{
        title: 'Terms of use',
        description:
          'Terms for using Droply, a free peer-to-peer transfer tool. No accounts, no uploads, ephemeral rooms.',
        path: '/terms',
      }}
    >
      <h1>Terms of use</h1>
      <p>
        Droply is provided “as is”, without warranties of any kind. By using it you agree that:
      </p>
      <ul>
        <li>You will only transfer content you have the right to share.</li>
        <li>You will not use Droply to break the law or to harm others.</li>
        <li>You understand transfers happen directly between browsers and that network conditions may
          prevent connections.</li>
        <li>Rooms are ephemeral; Droply is not a storage or backup service.</li>
      </ul>
      <p>
        The service may be modified, limited or discontinued at any time. Abuse prevention measures
        (rate limits, room size caps, message size caps) are in place to keep the service usable for
        everyone.
      </p>
    </Article>
  );
}

export function NotFoundPage() {
  usePageMeta({
    title: 'Page not found',
    description: 'That page does not exist. Create a room to start sending files directly between devices.',
    path: '/404',
  });
  return (
    <article className="prose" style={{ textAlign: 'center', margin: '0 auto' }}>
      <h1>404 — nothing here</h1>
      <p>The page you’re looking for doesn’t exist. Maybe the room link was mistyped?</p>
      <Link to="/" className="btn btn-primary">
        Back to Droply
      </Link>
    </article>
  );
}
