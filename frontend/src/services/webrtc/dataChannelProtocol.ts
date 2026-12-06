import { MAX_OFFER_BYTES } from '../transfer/protocol';

export type DecodedDataChannelFrame =
  | { kind: 'hello' }
  | { kind: 'text'; payload: string }
  | { kind: 'binary'; payload: ArrayBuffer };

const ENVELOPE_VERSION = 1;
const BINARY_MAGIC = 0xd3;
const BINARY_HEADER_BYTES = 22;
const MAX_SEQUENCE = 0xffff_ffff;
const MAX_TEXT_FRAME_LENGTH = MAX_OFFER_BYTES * 2 + 256;
const SESSION_ID_PATTERN = /^[0-9a-f]{32}$/;

export class DataChannelProtocol {
  private outgoingSequence = 0;
  private incomingSequence = 1;
  private remoteSessionId: string | null = null;
  private helloSent = false;
  private remoteSessionInvalid = false;

  constructor(private readonly sessionId: string = createSessionId()) {
    if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error('Invalid DataChannel session identifier.');
  }

  createHello(): string {
    if (this.helloSent) throw new Error('DataChannel session hello was already sent.');
    this.helloSent = true;
    return JSON.stringify({ v: ENVELOPE_VERSION, sid: this.sessionId, seq: 0, kind: 'hello' });
  }

  encodeText(payload: string): string {
    const sequence = this.nextOutgoingSequence();
    return JSON.stringify({ v: ENVELOPE_VERSION, sid: this.sessionId, seq: sequence, kind: 'text', payload });
  }

  encodeBinary(payload: ArrayBuffer): ArrayBuffer {
    const sequence = this.nextOutgoingSequence();
    const output = new Uint8Array(BINARY_HEADER_BYTES + payload.byteLength);
    output[0] = BINARY_MAGIC;
    output[1] = ENVELOPE_VERSION;
    output.set(hexToBytes(this.sessionId), 2);
    new DataView(output.buffer).setUint32(18, sequence, false);
    output.set(new Uint8Array(payload), BINARY_HEADER_BYTES);
    return output.buffer;
  }

  receive(data: string | ArrayBuffer): DecodedDataChannelFrame | null {
    if (typeof data === 'string') return this.receiveText(data);
    return this.receiveBinary(data);
  }

  private nextOutgoingSequence(): number {
    if (!this.helloSent) throw new Error('DataChannel session hello must be sent first.');
    if (this.outgoingSequence >= MAX_SEQUENCE) throw new Error('DataChannel sequence limit reached.');
    this.outgoingSequence += 1;
    return this.outgoingSequence;
  }

  private receiveText(raw: string): DecodedDataChannelFrame | null {
    if (raw.length > MAX_TEXT_FRAME_LENGTH) return null;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!isRecord(value) || value.v !== ENVELOPE_VERSION || !isSessionId(value.sid)) return null;

    if (value.kind === 'hello') {
      if (
        !hasKeys(value, ['v', 'sid', 'seq', 'kind']) ||
        value.seq !== 0 ||
        value.sid === this.sessionId ||
        this.remoteSessionId !== null
      ) return null;
      this.remoteSessionId = value.sid;
      this.incomingSequence = 1;
      return { kind: 'hello' };
    }

    if (
      value.kind !== 'text' ||
      !hasKeys(value, ['v', 'sid', 'seq', 'kind', 'payload']) ||
      typeof value.payload !== 'string' ||
      !this.acceptSequence(value.sid, value.seq)
    ) {
      return null;
    }
    return { kind: 'text', payload: value.payload };
  }

  private receiveBinary(frame: ArrayBuffer): DecodedDataChannelFrame | null {
    if (frame.byteLength <= BINARY_HEADER_BYTES || this.remoteSessionId === null) return null;
    const bytes = new Uint8Array(frame);
    if (bytes[0] !== BINARY_MAGIC || bytes[1] !== ENVELOPE_VERSION) return null;
    const sessionId = bytesToHex(bytes.subarray(2, 18));
    const sequence = new DataView(frame).getUint32(18, false);
    if (!this.acceptSequence(sessionId, sequence)) return null;
    return { kind: 'binary', payload: frame.slice(BINARY_HEADER_BYTES) };
  }

  private acceptSequence(sessionId: string, sequence: unknown): boolean {
    if (
      this.remoteSessionId === null ||
      sessionId !== this.remoteSessionId ||
      !Number.isInteger(sequence) ||
      this.remoteSessionInvalid ||
      this.incomingSequence > MAX_SEQUENCE
    ) {
      return false;
    }
    if (sequence !== this.incomingSequence) {
      // SCTP is ordered and reliable. A forward gap means state may have been
      // lost or frames were injected out of order, so this session cannot be
      // safely continued. Old duplicates are discarded without advancing.
      if (typeof sequence === 'number' && sequence > this.incomingSequence) this.remoteSessionInvalid = true;
      return false;
    }
    this.incomingSequence += 1;
    return true;
  }
}

function createSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return bytesToHex(bytes);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value);
}

function hasKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

function hexToBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
