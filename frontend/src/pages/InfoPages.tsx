import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, X } from 'lucide-react';
import { usePageMeta, type PageMeta } from '../hooks/usePageMeta';

interface StepProps {
  stepNumber: number;
  title: string;
  children: ReactNode;
}

function Step({
  stepNumber,
  title,
  children,
}: StepProps) {
  return (
    <li className="how-step">
      <span className="how-step-number" aria-hidden>
        {stepNumber}
      </span>
      <div>
        <h3>{title}</h3>
        {children}
      </div>
    </li>
  );
}

function Pros({ items }: { items: string[] }) {
  return (
    <ul className="prose-list">
      {items.map((item) => (
        <li key={item}>
          <Check size={15} aria-hidden className="prose-icon prose-icon-yes" /> {item}
        </li>
      ))}
    </ul>
  );
}

function Cons({ items }: { items: string[] }) {
  return (
    <ul className="prose-list">
      {items.map((item) => (
        <li key={item}>
          <X size={15} aria-hidden className="prose-icon prose-icon-no" /> {item}
        </li>
      ))}
    </ul>
  );
}

export function InfoPage({ meta, children }: { meta: PageMeta; children: ReactNode }) {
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

/* ------------------------------------------------------------------ */

export function PhoneToComputerPage() {
  return (
    <InfoPage
      meta={{
        title: 'Transfer files between your phone and PC',
        description:
          'How to move photos, videos and documents from an Android or iPhone to a computer without cables, email or cloud storage — the connection is direct and encrypted.',
        path: '/transfer-files-between-phone-and-pc',
        structuredData: {
          '@context': 'https://schema.org',
          '@type': 'HowTo',
          name: 'Transfer files between a phone and a computer',
          totalTime: 'PT2M',
          step: [
            { '@type': 'HowToStep', name: 'Create a room on the computer' },
            { '@type': 'HowToStep', name: 'Open the link on the phone' },
            { '@type': 'HowToStep', name: 'Send the files and accept them' },
          ],
        },
      }}
    >
      <h1>Transfer files between your phone and PC</h1>
      <p>
        The usual answers are a cable, an email attachment, or a cloud drive. All three make a copy
        somewhere you did not ask for: the email sits in a server’s inbox, the upload is truncated at
        whatever size the free tier allows, and the cable means finding the right port on a laptop
        you may not be sitting next to.
      </p>
      <p>
        Droply takes the third option: the phone and the computer talk to each other directly over an
        encrypted WebRTC connection. The server introduces them and then gets out of the way. There is
        no size limit, no account, and nothing left behind.
      </p>

      <h2>How to do it</h2>
      <ol className="how-steps">
        <Step stepNumber={1} title="Open Droply on the computer and name the device">
          <p>
            Give the computer a name you will recognise — “Maya’s Laptop” rather than
            “DESKTOP-7K2Q1F”. It appears next to every transfer, so it is worth ten seconds.
          </p>
        </Step>
        <Step stepNumber={2} title="Create a room and open it on the phone">
          <p>
            Press <strong>Create a room</strong>. You get a QR code and a link. Scan it with the phone’s
            camera, or send yourself the link and open it. The phone asks for its own device name, then
            joins.
          </p>
        </Step>
        <Step stepNumber={3} title="Drop the files across">
          <p>
            On the phone, pick the files from your gallery or file manager. On the computer, an offer
            appears — nothing arrives until you accept it, and you can accept all of them or pick
            individual ones.
          </p>
        </Step>
        <Step stepNumber={4} title="Save them where you want">
          <p>
            On Chromium browsers you can tick <strong>Save directly to disk</strong> before accepting, and
            the file is written as it downloads instead of being held in memory first. That is what makes
            a multi-gigabyte video from a phone realistic rather than a gamble.
          </p>
        </Step>
      </ol>

      <h2>What works well</h2>
      <Pros
        items={[
          'Files can be up to 16 GiB each; practical limits depend on the browser, available storage and whether direct-to-disk saving is supported',
          'Folders keep their structure, so dropping in a camera roll does not flatten it',
          'Both devices can be on completely different networks, including a phone on cellular data',
          'Room state is temporary; transfer history and conversation text may remain in this browser until you clear them',
        ]}
      />

      <h2>Worth knowing</h2>
      <Cons
        items={[
          'Both devices have to be awake and have the tab open; a phone that has locked and gone to sleep may throttle the connection',
          'Very restrictive corporate networks can block peer connections entirely — see below',
          'This is a transfer tool, not a sync service. If you want automatic backup, this is the wrong thing',
        ]}
      />

      <h2>If the two devices will not connect</h2>
      <p>
        That is almost always a network rather than a bug. The most common cases are a corporate
        firewall blocking the UDP that WebRTC uses, or one device sitting behind a symmetric NAT that
        will not accept an inbound connection. Both need a relay — Droply will use one automatically if
        the operator has configured it, and will say plainly if it cannot connect rather than leaving you
        watching a progress bar that never moves.
      </p>
    </InfoPage>
  );
}

/* ------------------------------------------------------------------ */

export function NoUploadPage() {
  return (
    <InfoPage
      meta={{
        title: 'Send files without uploading them',
        description:
          'Most file transfer services work by uploading your file to a server and sending you a link. Here is what is different when the two browsers connect directly instead.',
        path: '/send-files-without-uploading',
        structuredData: {
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: [
            {
              '@type': 'Question',
              name: 'Does any file pass through a server?',
              acceptedAnswer: {
                '@type': 'Answer',
                text: 'No. The bytes travel directly between the two browsers over a DTLS-encrypted WebRTC DataChannel. The server only relays connection setup messages.',
              },
            },
            {
              '@type': 'Question',
              name: 'Can the operator read my file?',
              acceptedAnswer: {
                '@type': 'Answer',
                text: 'No. Without an optional password the operator controls the encryption key and cannot read the content; with a password the key is derived on your two devices and never transmitted at all.',
              },
            },
          ],
        },
      }}
    >
      <h1>Send files without uploading them</h1>
      <p>
        When you send a file through most services, this is what actually happens: the bytes are uploaded
        to somebody’s disk, the service hands you a link, and the download fetches them back. The
        transfer works, but a copy now exists on infrastructure that is not yours, governed by a
        retention policy you did not write, and removing it is somebody else’s job.
      </p>
      <p>
        Droply does not upload files to application storage. The browsers negotiate a WebRTC path:
        payloads travel directly when possible, or as DTLS-encrypted packets through a configured TURN
        relay. Droply does not keep a stored copy of the transfer.
      </p>

      <h2>What the server does, precisely</h2>
      <p>
        WebRTC needs a way for two browsers to discover each other’s network addresses. That negotiation
        — a few kilobytes of connection descriptions and candidate addresses — goes through the
        signaling server. Once the direct connection is up, the server is not involved.
      </p>
      <p>
        The signaling service processes room codes, temporary peer identifiers, device names,
        connection metadata and client network addresses. The application does not store transfer
        payloads. Its operational logs avoid file, text, password, SDP and ICE-candidate contents, but
        some abuse-control events include a client address and the hosting provider may retain request
        metadata under its own policy.
      </p>

      <h2>Encryption without a password</h2>
      <p>
        WebRTC data channels are encrypted with DTLS automatically. That is the same kind of encryption
        a video call uses, negotiated between the two endpoints. It is not a claim on a website’s
        honour or real-world identity: a compromised endpoint or malicious room participant can still
        access data made available to that browser.
      </p>

      <h2>Encryption with a password</h2>
      <p>
        Tick <strong>Password-protect</strong> and the batch gets a second layer. The receiving device
        sets a random salt and a challenge; both devices derive an AES-GCM key from the password with
        PBKDF2, and every chunk is sealed under that key before it is sent. The password is never
        transmitted, and neither device holds a copy of it after the transfer.
      </p>
      <p>
        The receiver has to enter the password before a single byte arrives. Get it wrong and nothing
        is decrypted. This is worth doing when the two devices are connected over a network you do not
        control even if you trust the room.
      </p>
      <p role="note">
        <strong>Password limitation:</strong> this challenge/response can be checked offline by someone
        who records the handshake. Use a long, unique, randomly generated passphrase; never reuse a short
        or guessable password. The current protocol does not use a password-authenticated key exchange.
      </p>

      <h2>Things this does not solve</h2>
      <Cons
        items={[
          'It does not make you anonymous. The server can still see that two IP addresses connected to the same room.',
          'It does not protect a device that is already compromised — whatever is on the receiving machine is what runs.',
          'It does not survive you. There is no copy anywhere, so if the receiving device is lost the file is gone. This is a transfer tool, not a backup.',
        ]}
      />
    </InfoPage>
  );
}

/* ------------------------------------------------------------------ */

export function PeerToPeerPage() {
  return (
    <InfoPage
      meta={{
        title: 'How peer-to-peer file transfer works',
        description:
          'The technology behind Droply: signaling, WebRTC data channels, ICE, STUN and TURN, and why a direct connection is faster and more private than a server in the middle.',
        path: '/how-peer-to-peer-transfer-works',
        structuredData: {
          '@context': 'https://schema.org',
          '@type': 'TechArticle',
          headline: 'How peer-to-peer file transfer works',
          proficiencyLevel: 'Beginner',
        },
      }}
    >
      <h1>How peer-to-peer file transfer works</h1>
      <p>
        A file transfer is easy when both devices sit on the same network and awkward when they do not.
        Understanding why explains most of the behaviour you will see in any browser-based transfer tool,
        including this one.
      </p>

      <h2>1. Two devices cannot find each other on their own</h2>
      <p>
        Your laptop is behind a router with an address like <code>192.168.1.42</code>. The internet
        cannot see that address; only your router can. So before anything can connect, both devices have
        to learn what address the other one appears to have from the outside, and whether anyone is
        willing to let an incoming connection through.
      </p>

      <h2>2. STUN: “what is my address out there?”</h2>
      <p>
        A STUN server answers one question: what does this connection look like from the internet. It
        returns the public IP and port the traffic is leaving from. That is enough when both devices are
        directly reachable, which covers most home broadband, most office Wi-Fi and most phone networks.
      </p>

      <h2>3. ICE: trying every combination</h2>
      <p>
        Each device gathers every candidate address it can think of — its local address, the one STUN
        reported, and anything it can be reached on over IPv6. Then both sides try every pairing of
        their candidates and keep the first that connects. The result is reported to the peer through the
        signaling channel and the data path is open.
      </p>
      <p>
        This is why a browser-based tool works between two devices on opposite sides of the planet
        without any configuration on your router: the port-mapping problems (a technology called
        <em> hole punching</em>) often solve themselves as a side effect of both sides trying at once.
      </p>

      <h2>4. TURN: when nothing else works</h2>
      <p>
        Some networks genuinely refuse: symmetric NATs on some mobile carriers, and corporate firewalls
        that block UDP outright. A TURN server is a fallback relay — the traffic goes out to it and back
        out to the other device, which always works but costs bandwidth and adds latency.
      </p>
      <p>
        It is worth understanding one property of TURN: the relay forwards <em>encrypted</em> bytes. The
        connection between your two devices is still end-to-end, so the relay cannot read the file — it
        can only see how much is moving and when. Droply uses a relay only when a direct path fails, and
        its diagnostics panel tells you which one you ended up with.
      </p>

      <h2>5. The data channel, and why order matters</h2>
      <p>
        Once connected, files go over a reliable, ordered channel. Droply reads a file in 16 KiB chunks
        in a worker, writes them straight onto the channel, and the receiving device reassembles them.
        Backpressure is handled by the channel’s own buffer: when it fills up, the sender stops reading
        rather than queueing gigabytes in memory.
      </p>
      <p>
        Several files can share one channel because every chunk carries the id of the transfer it belongs
        to. That is why three files can stream in parallel and still land in the right places.
      </p>

      <h2>Why it is faster than going through a server</h2>
      <p>
        A server in the middle uploads your file once and the recipient downloads it again — your
        upload is the bottleneck, and you pay for it twice. Directly, the data crosses the network once.
        On a home connection that is the difference between a file arriving in the background and a file
        arriving before you close the tab.
      </p>
    </InfoPage>
  );
}

/* ------------------------------------------------------------------ */

export function BrowserTransferPage() {
  return (
    <InfoPage
      meta={{
        title: 'Browser file transfer — no install, no account',
        description:
          'Why a browser can move a file as fast as a native app, and what the browser will and will not let it do.',
        path: '/browser-file-transfer',
        structuredData: {
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: [
            {
              '@type': 'Question',
              name: 'Do I have to install anything?',
              acceptedAnswer: {
                '@type': 'Answer',
                text: 'No. Droply runs entirely in the browser tab. You can optionally add it to your home screen so it opens in its own window.',
              },
            },
            {
              '@type': 'Question',
              name: 'Does it work in a phone browser?',
              acceptedAnswer: {
                '@type': 'Answer',
                text: 'Yes. The whole flow is built for touch, and works in Chrome on Android and in Safari on iOS.',
              },
            },
          ],
        },
      }}
    >
      <h1>Browser file transfer — no install, no account</h1>
      <p>
        A browser tab can read a file off your disk and push bytes onto a network socket. That is enough
        to do everything a dedicated transfer app does, which is why Droply has no installer and asks for
        no account: there is nothing to download and nothing to sign up for.
      </p>

      <h2>What the browser is good at here</h2>
      <Pros
        items={[
          'Chunked streaming with real backpressure, so a large file does not have to fit in memory',
          'Web Workers, so compressing an archive or deriving an encryption key never freezes the page',
          'WebRTC, which gives a direct encrypted data channel with no plugin and no native library',
          'The File System Access API, so a receiving device can write straight to a folder you choose',
        ]}
      />

      <h2>Where the browser draws lines</h2>
      <Cons
        items={[
          'Sending files TO a device still needs you to pick them - a page cannot read your disk without a user action',
          'Receiving without keeping the file in memory needs showSaveFilePicker, which is Chromium-only today; other browsers offer a download instead',
          'A background tab may be throttled, so a very long transfer is worth leaving in the foreground',
          'Web Share, clipboard reading and folder picking depend on browser support and permissions',
        ]}
      />

      <h2>Getting the same experience every time</h2>
      <p>
        Droply is an installable web app. Adding it to your home screen or launcher gives it an icon, its
        own window and a launch behaviour that looks like a normal application. What it does not give
        you is offline transfers — both devices need a live connection, because there is no server
        holding a copy in the meantime.
      </p>
    </InfoPage>
  );
}

/* ------------------------------------------------------------------ */

export function DeviceToDevicePage() {
  return (
    <InfoPage
      meta={{
        title: 'Send files between two devices',
        description:
          'Laptop to phone, phone to tablet, desktop to anything: how to pair two devices with a room and keep sending between them.',
        path: '/transfer-files-between-devices',
        structuredData: {
          '@context': 'https://schema.org',
          '@type': 'HowTo',
          name: 'Send files between two devices',
          totalTime: 'PT1M',
          step: [
            { '@type': 'HowToStep', name: 'Create a room on one device' },
            { '@type': 'HowToStep', name: 'Join with the second device' },
            { '@type': 'HowToStep', name: 'Send files, folders or text' },
          ],
        },
      }}
    >
      <h1>Send files between two devices</h1>
      <p>
        The mechanics are the same whatever the devices are: create a room on one, join it from the
        other, send. A few things are worth knowing once you are doing it regularly.
      </p>

      <h2>Rooms hold up to four devices</h2>
      <p>
        A room is a private meeting place that can hold four devices, each connected directly to each
        other. That is a deliberate limit: past four, every device has a connection to every other one and
        the bandwidth each one gets starts to matter. Four covers “my laptop, my phone, my tablet and my
        partner’s”.
      </p>
      <p>
        With several devices you can pick who receives: the <strong>Send to</strong> selector limits a
        send to one device instead of all of them, which matters when you are moving a photo to your
        phone and a document to your laptop at the same time.
      </p>

      <h2>Send to more than one device</h2>
      <p>
        Drop several files in and they queue behind each other. Each one shows its own name, size,
        progress, speed and remaining time, and can be paused, resumed, reordered or cancelled
        independently — including all at once with the pause-all and cancel-all controls.
      </p>

      <h2>Sending whole folders</h2>
      <p>
        The <strong>Choose folder</strong> button sends a directory with its structure intact, and the
        receiving side sees the same tree. If you would rather hand over one file than a tree of two
        thousand, tick <strong>Zip before sending</strong> and the batch is compressed on the fly, in a
        worker, with live progress while you keep using the page. ZIP output is capped at 256 MiB in
        memory; if the archive would exceed that size, send fewer files or turn ZIP off.
      </p>

      <h2>Moving the same thing again</h2>
      <p>
        Every finished transfer is recorded locally with its name, size and direction. Sent files can be
        sent again in one click — on Chromium that reopens the original file after a permission prompt
        instead of sending you back through the file picker. The history lives in this browser only, and
        the panel has a button to stop recording it entirely.
      </p>

      <h2>When a transfer stalls</h2>
      <p>
        Transfers survive a dropped link rather than failing. If the connection blips, both sides keep
        the bytes they already have, the sender asks the receiver exactly how much it holds, and both
        pick up from there — including rewinding when frames were lost in flight. If the connection drops
        entirely, the session rejoins the same room and parked transfers pick back up on their own.
      </p>
    </InfoPage>
  );
}

/* ------------------------------------------------------------------ */

export function SendTextPage() {
  return (
    <InfoPage
      meta={{
        title: 'Send text between devices',
        description:
          'Move links, addresses, passwords, snippets and notes from your phone to your computer — or the other way round — without a notes app in between.',
        path: '/send-text-between-devices',
        structuredData: {
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: [
            {
              '@type': 'Question',
              name: 'Does Droply read my clipboard?',
              acceptedAnswer: {
                '@type': 'Answer',
                text: 'Only when you press Paste. The browser asks your permission first; if direct clipboard access is unavailable, paste into the text box with your keyboard.',
              },
            },
          ],
        },
      }}
    >
      <h1>Send text between devices</h1>
      <p>
        Text is the other half of moving something between devices, and it is the half most tools handle
        badly. Addresses you need on your laptop. A recovery code the other device will not let you paste.
        A snippet you read on your phone and immediately forget.
      </p>

      <h2>Paste, then send when ready</h2>
      <p>
        The panel has a <strong>Paste</strong> button that reads the clipboard into the text box. Sending
        is a separate action. The browser asks for clipboard permission; if direct access is unavailable, the panel
        says so and you can paste into the text box instead. Nothing is read until you press the button.
      </p>
      <p>
        You can also paste files straight onto the page from your clipboard — screenshots, mostly — and
        they join the transfer queue like anything else.
      </p>

      <h2>Reading what arrives</h2>
      <p>
        Shared text is rendered rather than dumped in a box. Droply works out what it is and formats it
        accordingly:
      </p>
      <ul>
        <li><strong>URLs</strong> become clickable links, and open in a new tab</li>
        <li><strong>JSON</strong> gets keys, strings, numbers and literals coloured distinctly</li>
        <li><strong>Code</strong> gets comments, strings, numbers and keywords picked out</li>
        <li><strong>Markdown</strong> gets headers, bold text, inline code and links</li>
      </ul>
      <p>
        It is all done with plain text nodes — no HTML is ever constructed from what a peer sent, so a
        link in a message cannot smuggle markup into the page.
      </p>

      <h2>Going back the other way</h2>
      <p>
        Every message in the conversation has its own copy button, and there is one for your draft.
        The conversation is kept in this browser so you can scroll back through what was sent in this
        session, and the Clear button removes it — the server has never had a copy to remove.
      </p>

      <h2>Sending it privately</h2>
      <p>
        Tick <strong>Password-protect</strong> when sending and the same AES-GCM handshake used for files
        covers text as well. Useful when the text is a credential and the two devices are on a network
        you do not control.
      </p>
    </InfoPage>
  );
}

/* ------------------------------------------------------------------ */

const PAGES = [
  { path: '/transfer-files-between-phone-and-pc', title: 'Transfer files between your phone and PC', priority: '0.9' },
  { path: '/send-files-without-uploading', title: 'Send files without uploading them', priority: '0.8' },
  { path: '/how-peer-to-peer-transfer-works', title: 'How peer-to-peer file transfer works', priority: '0.7' },
  { path: '/transfer-files-between-devices', title: 'Send files between two devices', priority: '0.8' },
  { path: '/send-text-between-devices', title: 'Send text between devices', priority: '0.7' },
  { path: '/browser-file-transfer', title: 'Browser file transfer — no install, no account', priority: '0.7' },
  { path: '/about', title: 'About Droply', priority: '0.5' },
  { path: '/privacy', title: 'Privacy', priority: '0.4' },
  { path: '/terms', title: 'Terms of use', priority: '0.3' },
];

/** Public page metadata shared with the static sitemap. */
export const PUBLIC_PAGES = PAGES;
