import { usePageMeta } from '../hooks/usePageMeta';
import { InfoPage } from './InfoPages';
import { Link } from 'react-router-dom';

const updated = '9 December 2026';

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

export function AboutPage() {
  return (
    <InfoPage
      meta={{
        title: 'About Droply',
        description:
          'How Droply moves files between devices, what the server does, and who makes the product.',
        path: '/about',
        structuredData: softwareApp,
      }}
    >
      <h1>About Droply</h1>
      <p>
        Droply is a browser based tool for sending files, folders, and text between devices. Create a
        room, then connect another device with its invitation link or room code. Droply does not require
        an account or ask you to upload files to a central file store.
      </p>
      <h2>How it works</h2>
      <p>
        The service coordinates room membership and WebRTC signaling so browsers can find a connection.
        When a direct peer connection is available, file and text payloads travel between the connected
        browsers over an encrypted WebRTC data channel. If the operator has configured a TURN relay, some
        connections may be relayed through it. The service does not provide a cloud backup or guarantee
        that a transfer will complete.
      </p>
      <h2>Rooms and transfers</h2>
      <p>
        Active room state is held temporarily in server memory and expires. Droply does not maintain a
        server side file or message history. This is a transfer tool, not a storage service; keep your
        own copy of important files. See <Link to="/privacy">Privacy</Link> for details about temporary
        service data and information stored in your browser.
      </p>
      <h2>Publisher</h2>
      <p>
        Droply is built and published by Venkata Dhanush Kakarlamudi, an individual publishing products
        under the name AllKVD. AllKVD is a publishing name, not a company. Visit{' '}
        <a href="https://allkvd.dev/">allkvd.dev</a> or email{' '}
        <a href="mailto:admin@allkvd.dev">admin@allkvd.dev</a> with product or privacy questions.
      </p>
    </InfoPage>
  );
}

export function PrivacyPage() {
  return (
    <InfoPage
      meta={{
        title: 'Privacy',
        description:
          'What Droply, your browser, connected peers, and network services can observe during a transfer.',
        path: '/privacy',
      }}
    >
      <h1>Privacy</h1>
      <p><strong>Last updated:</strong> {updated}</p>
      <p>
        Droply is built and published by Venkata Dhanush Kakarlamudi, an individual publishing products
        under the name AllKVD (not a company). The publisher is responsible for the Droply application.
        Venkata Dhanush Kakarlamudi is the privacy and grievance contact. For privacy requests or
        complaints, email <a href="mailto:admin@allkvd.dev">admin@allkvd.dev</a>.
      </p>

      <h2>Information processed and why</h2>
      <ul>
        <li>
          To create and connect a room, the signaling service processes the room identifier, temporary
          peer identifiers, device names, connection state, room timing, and WebRTC signaling messages
          (session descriptions and ICE candidates). This information is used to provide the room and
          connect its participants. It is not used to create advertising profiles.
        </li>
        <li>
          The server uses a client network address in temporary in-memory rate limits to protect service
          availability and reduce abuse. WebRTC candidates may include network addresses. The application
          logger records operational events such as room creation, joins, errors, and rate limits, but its
          source code does not intentionally log client IP addresses, room or peer identifiers, file
          contents, message text, passwords, or complete signaling payloads.
        </li>
        <li>
          The browser stores preferences and history described below so the app can remember them across
          page refreshes. This storage is controlled by your browser profile, not by a Droply account.
        </li>
      </ul>

      <h2>Legal basis where GDPR or UK GDPR applies</h2>
      <p>
        Data needed to create a room and provide a transfer is processed to provide the feature you
        request. Limited network and operational data is processed for the publisher’s legitimate
        interests in securing, rate limiting, troubleshooting, and maintaining Droply, taking account of
        users’ rights and expectations. You may object to processing based on legitimate interests where
        the law gives you that right. Other jurisdictions may require a different legal basis or additional
        steps.
      </p>

      <h2>Files, text, and password protection</h2>
      <ul>
        <li>
          Droply does not upload file or text payloads to its signaling server. Payloads are sent between
          connected browsers over an encrypted WebRTC data channel when the connection is established.
          A configured TURN relay may carry encrypted traffic as a network fallback.
        </li>
        <li>
          Optional password protection derives encryption material in the browsers; the password itself
          is not sent to the signaling service. A person who obtains the protected transfer data may still
          try guesses offline, so use a unique, long password and share it separately from the room link.
        </li>
        <li>
          Encryption does not identify a person or protect a device that is compromised. A recipient can
          save, copy, or share content after receiving it. Direct WebRTC connections may expose network
          address information to peers; STUN is not an anonymity service. A relay operator can observe
          connection metadata such as addresses, timing, and traffic volume.
        </li>
      </ul>

      <h2>Information saved in your browser</h2>
      <p>
        Browser data is stored on the device in the browser profile and remains there until you clear it
        or the browser removes it. It is not copied into a Droply server account.
      </p>
      <ul>
        <li>
          Local storage can contain the theme preference, device name, transfer history (file names,
          sizes, direction, status, peer names, and time; up to 200 entries), the history recording
          preference, and sent or received text message history (up to 100 entries and 250,000 text
          characters). Message text is stored locally, not sent to the signaling server.
        </li>
        <li>
          Session storage holds a temporary tab identity and device name used to resume that tab after a
          refresh. Device names are shared with room peers so the interface can identify participants.
        </li>
        <li>
          IndexedDB may hold file-picker handles to support sending a previously selected file again.
          Up to 100 handles are retained by the app. They do not contain file bytes, but can refer to files
          you selected; the browser controls any later access permission.
        </li>
        <li>
          The service worker caches the public application shell and static app assets for loading the
          site. It does not cache room transfer payloads.
        </li>
      </ul>
      <p>
        Active room data is kept in server memory until everyone leaves, the room is inactive for 30
        minutes, or the server process restarts. Rate-limit entries are held in server memory and idle
        entries are removed after 10 minutes. The application does not write room contents or transfers
        to a database or server file store. Application log output is sent to the hosting platform; its
        retention period is controlled by that provider and is not set by the Droply application.
      </p>
      <p>
        Browser history remains until you clear it or browser storage is removed. Use the history controls
        to stop recording or clear transfer history and saved file handles. Text conversation history has
        its own clear control. To remove remaining Droply browser data, clear this site’s storage in your
        browser settings. Files downloaded or saved by your browser are governed by your device settings.
      </p>

      <h2>Service providers and network connections</h2>
      <p>
        The repository’s Render deployment template specifies a Singapore region and Google’s public STUN
        service (<code>stun.l.google.com:19302</code>). A TURN relay is optional and may be configured by
        the deployment operator; its provider cannot be identified from the application source. The live
        deployment may also use hosting, DNS, proxy, or other infrastructure providers. These providers
        can process connection metadata under their own terms. Their current live configuration, data
        locations, and retention periods should be confirmed with the publisher and relevant providers.
        A direct peer connection can expose network-address information to the other participant; STUN
        is not an anonymity service. TURN can relay encrypted traffic, while the relay operator can observe
        connection metadata such as addresses, timing, and traffic volume.
      </p>
      <p>
        The application source contains no advertising or analytics integration. It uses browser storage
        and a service worker to retain preferences, history, and public application assets as described
        above. Required notices or consent for these technologies depend on the law where you use Droply.
      </p>

      <h2>Your rights and choices</h2>
      <p>
        You can leave a room, avoid sending content, change your device name, stop or clear local history,
        and clear the site’s browser storage. There is no Droply account to delete. Depending on the law
        that applies, you may have rights to request access to, correction or deletion of personal data;
        restrict or object to processing; receive or transfer certain data; withdraw consent; or complain
        to your data protection authority. Email{' '}
        <a href="mailto:admin@allkvd.dev">admin@allkvd.dev</a> to make a request or complaint. The
        publisher may ask for information reasonably needed to verify a request and will respond within
        the timeframe required by applicable law. Because Droply does not keep accounts or transfer
        payloads on its server, some information may exist only in your browser or with a network provider.
      </p>
      <p>
        Privacy rights, notice and consent requirements, age rules, and response deadlines differ by
        country. This notice describes the application and is not a certification of compliance in every
        jurisdiction. For questions, requests, or complaints, contact the individual publisher, Venkata
        Dhanush Kakarlamudi, at <a href="mailto:admin@allkvd.dev">admin@allkvd.dev</a>.
      </p>
      <p>
        Droply does not ask for a user’s age. If you are a parent or guardian with a concern about a
        child’s use of Droply or personal information, contact{' '}
        <a href="mailto:admin@allkvd.dev">admin@allkvd.dev</a>.
      </p>
    </InfoPage>
  );
}

export function TermsPage() {
  return (
    <InfoPage
      meta={{
        title: 'Terms of use',
        description: 'Terms for using Droply, a browser based peer-to-peer transfer service.',
        path: '/terms',
      }}
    >
      <h1>Terms of use</h1>
      <p><strong>Last updated:</strong> {updated}</p>
      <p>
        Droply is built and published by Venkata Dhanush Kakarlamudi, an individual publishing products
        under the name AllKVD (not a company). These terms apply when you use Droply. By using the
        service, you agree to follow these terms and the laws that apply to you. If you do not agree, do
        not use Droply.
      </p>
      <h2>Using Droply</h2>
      <ul>
        <li>
          You are responsible for the files and text you send, and must have the rights and permissions
          needed to share them with the recipients you choose.
        </li>
        <li>
          Do not send content that is unlawful, that you do not have permission to share, that violates
          another person’s privacy or intellectual property rights, or that is abusive, threatening,
          harassing, deceptive, or intended to harm another person. Do not use Droply to share malware,
          facilitate crime, exploit or endanger children, or send non-consensual intimate material.
        </li>
        <li>
          Do not interfere with Droply, overload or probe its infrastructure, distribute malicious code,
          or bypass its security measures and usage limits.
        </li>
        <li>
          You are responsible for sharing room invitations only with intended participants and for
          choosing a strong password when using optional password protection. A room invitation is not
          proof of a participant’s identity.
        </li>
        <li>
          You must be legally able to use Droply where you live. If local law requires parent or guardian
          permission for you to use an online service, obtain that permission before using Droply.
        </li>
        <li>
          Check files before opening them and keep your own backup. Droply is a transfer tool, not a
          permanent storage or backup service.
        </li>
      </ul>
      <h2>Availability and network services</h2>
      <p>
        Transfers depend on browsers, devices, networks, and sometimes third party STUN or TURN services.
        A connection or transfer may fail, be interrupted, or be unavailable. Droply may change, limit,
        suspend, or discontinue features to maintain or protect the service.
      </p>
      <h2>Disclaimers and legal rights</h2>
      <p>
        To the extent permitted by applicable law, Droply is provided “as is” and “as available,” without
        promises that it will always be available, error free, or suitable for a particular purpose. Nothing
        in these terms limits a consumer right or other protection that applicable law does not allow to
        be limited or waived.
      </p>
      <p>
        To report a suspected terms violation, make a complaint, or ask about these terms, contact the
        individual publisher, Venkata Dhanush Kakarlamudi, at{' '}
        <a href="mailto:admin@allkvd.dev">admin@allkvd.dev</a>. You may also visit{' '}
        <a href="https://allkvd.dev/">allkvd.dev</a>. Complaints will be reviewed and handled as required
        by applicable law. Mandatory consumer rights remain unaffected by these terms.
      </p>
    </InfoPage>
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
