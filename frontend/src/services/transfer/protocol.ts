import { z } from 'zod';
import { sha256 } from '@noble/hashes/sha2.js';
import { PROTOCOL_VERSION, TRANSFER_PROTOCOL } from './constants';
import { MAX_DEVICE_NAME_LENGTH } from '../../utils/deviceName';
import { isReservedFileName, stripInvisible } from '../../utils/safeText';

export type DeviceKind = 'phone' | 'tablet' | 'laptop' | 'desktop';

export const CHUNK_SIZE = 16 * 1024;

/**
 * Transfer ids are fixed width so the chunk envelope header is a fixed size
 * and the receiver can route an interleaved chunk with a single substring.
 */
export const TRANSFER_ID_LENGTH = 10;

export const MAX_TEXT_LENGTH = 100_000;
export const MAX_FILE_NAME_LENGTH = 255;
/** Upper bound accepted for a single file; guards against absurd metadata. */
export const MAX_FILE_SIZE = 16 * 1024 * 1024 * 1024; // 16 GiB
export const MAX_TRANSFERS_PER_SESSION = 10_000;
/** Upper bound for a sender-side queued batch. */
export const MAX_QUEUE_FILES = 5_000;
/** Upper bound for items declared in one offer. */
export const MAX_OFFER_ITEMS = 5_000;
/** Upper bound for the UTF-8 encoded offer frame itself. */
export const MAX_OFFER_BYTES = 2 * 1024 * 1024;
/** Upper bound for the sender batch id. */
export const MAX_BATCH_ID_LENGTH = 40;
/** Salt and key lengths for the password handshake. */
export const SALT_BYTES = 16;
export const KEY_BYTES = 32;
export const PBKDF2_ITERATIONS = 250_000;
/**
 * Bytes of PBKDF2 output beyond the AES key that the sender proves it holds
 * the password by hashing. Not a nonce: the GCM nonce is generated per chunk
 * and never leaves the wire format.
 */
export const VERIFIER_BYTES = 16;
/** AES-GCM nonce length. Fixed at 96 bits, which is what GCM is defined for. */
export const GCM_NONCE_BYTES = 12;
export const GCM_TAG_BYTES = 16;
/** Smallest iteration count a peer may ask for; see the sender-side clamp. */
export const MIN_PBKDF2_ITERATIONS = 100_000;

const TRANSFER_ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const TRANSFER_ID_PATTERN = new RegExp(`^[${TRANSFER_ID_ALPHABET}]{${TRANSFER_ID_LENGTH}}$`);

/**
 * Binary chunk framing: `version ‖ transferId ‖ payload`. The transfer id in
 * the clear allows two streams to interleave chunks on one ordered channel
 * (concurrent transfers) while the payload itself may be AES-GCM sealed.
 * Version 1 marks the framed format; frames without it are stray/invalid.
 */
const CHUNK_FRAME_VERSION = 1;
const CHUNK_FRAME_HEADER_BYTES = 1 + TRANSFER_ID_LENGTH;

export function wrapChunkFrame(transferId: string, payload: ArrayBuffer): ArrayBuffer {
  const idBytes = new TextEncoder().encode(transferId);
  const out = new Uint8Array(CHUNK_FRAME_HEADER_BYTES + payload.byteLength);
  out[0] = CHUNK_FRAME_VERSION;
  out.set(idBytes, 1);
  out.set(new Uint8Array(payload), CHUNK_FRAME_HEADER_BYTES);
  return out.buffer;
}

export function unwrapChunkFrame(buffer: ArrayBuffer): { transferId: string; payload: ArrayBuffer } | null {
  if (buffer.byteLength <= CHUNK_FRAME_HEADER_BYTES) return null;
  const bytes = new Uint8Array(buffer);
  if (bytes[0] !== CHUNK_FRAME_VERSION) return null;
  const transferId = new TextDecoder().decode(bytes.subarray(1, CHUNK_FRAME_HEADER_BYTES));
  if (!TRANSFER_ID_PATTERN.test(transferId)) return null;
  return { transferId, payload: buffer.slice(CHUNK_FRAME_HEADER_BYTES) };
}

export function generateTransferId(
  rand: () => number = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32,
): string {
  let id = '';
  for (let i = 0; i < TRANSFER_ID_LENGTH; i += 1) {
    id += TRANSFER_ID_ALPHABET[Math.floor(rand() * TRANSFER_ID_ALPHABET.length)];
  }
  return id;
}

export interface FileMeta {
  name: string;
  relativePath?: string;
  size: number;
  mimeType: string;
  chunkSize: number;
  totalChunks: number;
}

export type OfferDecision = 'accepted' | 'declined';

export type ControlMessage =
  | { type: 'hello'; protocol: number; name?: string; kind?: DeviceKind; deviceId?: string }
  | { type: 'offer'; batchId: string; secure: boolean; items: FileMeta[] }
  | { type: 'offer-response'; batchId: string; decision: OfferDecision; items?: number[]; withdrawn?: boolean }
  | { type: 'auth-challenge'; batchId: string; salt: number[]; iterations: number }
  | { type: 'auth-verify'; batchId: string; proof: number[] }
  | { type: 'auth-result'; batchId: string; ok: boolean }
  | { type: 'auth-cancel'; batchId: string }
  | { type: 'file-start'; batchId: string; transferId: string; file: FileMeta; offset: number }
  | { type: 'file-end'; transferId: string; sha256: string }
  | { type: 'file-offset'; transferId: string; offset: number }
  | { type: 'transfer-ack'; transferId: string }
  | { type: 'transfer-cancel'; transferId: string; reason?: string }
  | { type: 'transfer-error'; transferId: string; message: string }
  | { type: 'text'; id: string; text: string };

/* ------------------------------------------------------------------ */
/* Zod schemas — every inbound control frame is validated strictly.   */
/* ------------------------------------------------------------------ */

// Fixed width, matching what the chunk envelope encodes: a control frame
// naming a different length could never be routed to an incoming transfer.
const transferIdSchema = z.string().regex(TRANSFER_ID_PATTERN);
const batchIdSchema = z.string().min(6).max(MAX_BATCH_ID_LENGTH).regex(/^[A-Za-z0-9-]+$/);

// Both handshake byte strings are small and fixed-size. Without a cap a peer
// could send a control frame holding hundreds of thousands of array
// elements, each one cheap to validate and expensive to walk.
const saltSchema = z.array(z.number().int().min(0).max(255)).max(SALT_BYTES);
const proofSchema = z.array(z.number().int().min(0).max(255)).max(VERIFIER_BYTES);

const fileMetaSchema = z
  .object({
    name: z.string().min(1).max(MAX_FILE_NAME_LENGTH).transform(sanitizeFileName),
    relativePath: z
      .string()
      .max(1024)
      .optional()
      .refine((value) => value === undefined || isValidRelativePath(value))
      .transform((value) => (value === undefined ? undefined : sanitizeRelativePath(value))),
    size: z.number().int().min(0).max(MAX_FILE_SIZE),
    mimeType: z.string().max(128),
    chunkSize: z.number().int().min(1024).max(64 * 1024),
    totalChunks: z.number().int().min(0),
  })
  .strict()
  .refine((meta) => meta.totalChunks === computeTotalChunks(meta.size, meta.chunkSize));

export const controlMessageSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('hello'),
      protocol: z.literal(PROTOCOL_VERSION),
      /** Self-declared device name; sanitized again by the receiver. */
      name: z.string().max(MAX_DEVICE_NAME_LENGTH * 2).optional(),
      /** Self-declared device kind, used only for UI iconography. */
      kind: z.enum(['phone', 'tablet', 'laptop', 'desktop']).optional(),
      /** Tab-scoped continuity hint; it is not an authentication credential. */
      deviceId: z.string().regex(/^[a-f0-9]{32}$/).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('offer'),
      batchId: batchIdSchema,
      secure: z.boolean(),
      items: z.array(fileMetaSchema).min(1).max(MAX_OFFER_ITEMS),
    })
    .strict()
    .refine((message) => hasUniqueManifestPaths(message.items)),
  z
    .object({
      type: z.literal('offer-response'),
      batchId: batchIdSchema,
      decision: z.enum(['accepted', 'declined']),
      /** Indices into the offer's item list when accepting a subset. */
      items: z.array(z.number().int().min(0)).max(MAX_OFFER_ITEMS).optional(),
      /** True when the sender itself withdrew the offer before consent. */
      withdrawn: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('auth-challenge'),
      batchId: batchIdSchema,
      salt: saltSchema,
      iterations: z.number().int().min(MIN_PBKDF2_ITERATIONS).max(1_000_000),
    })
    .strict(),
  z
    .object({
      type: z.literal('auth-verify'),
      batchId: batchIdSchema,
      proof: proofSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('auth-result'),
      batchId: batchIdSchema,
      ok: z.boolean(),
    })
    .strict(),
  z.object({ type: z.literal('auth-cancel'), batchId: batchIdSchema }).strict(),
  z
    .object({
      type: z.literal('file-start'),
      batchId: batchIdSchema,
      transferId: transferIdSchema,
      file: fileMetaSchema,
      offset: z.number().int().min(0),
    })
    .strict()
    .refine((message) => message.offset <= message.file.size),
  z
    .object({
      type: z.literal('file-end'),
      transferId: transferIdSchema,
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .strict(),
  z
    .object({
      type: z.literal('file-offset'),
      transferId: transferIdSchema,
      offset: z.number().int().min(0),
    })
    .strict(),
  z.object({ type: z.literal('transfer-ack'), transferId: transferIdSchema }).strict(),
  z
    .object({
      type: z.literal('transfer-cancel'),
      transferId: transferIdSchema,
      reason: z.string().max(200).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('transfer-error'),
      transferId: transferIdSchema,
      message: z.string().max(300),
    })
    .strict(),
  z
    .object({
      type: z.literal('text'),
      id: z.string().max(24),
      text: z.string().min(1).max(MAX_TEXT_LENGTH),
    })
    .strict(),
]);

export function computeTotalChunks(size: number, chunkSize: number): number {
  if (size <= 0) return 0;
  return Math.ceil(size / chunkSize);
}

/** Returns a maintained incremental SHA-256 hasher for bounded file chunks. */
export function createFileHasher() {
  return sha256.create();
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}

/**
 * Cleans one untrusted path segment down to something safe to show a user
 * and safe to hand a filesystem. Path separators become underscores, the
 * invisible characters that enable extension spoofing are dropped, Windows
 * reserved names are escaped, and anything that sanitizes away entirely
 * becomes a placeholder.
 */
export function sanitizeFileName(name: string): string {
  let cleaned = '';
  for (const ch of stripInvisible(name).normalize('NFC')) {
    cleaned += ch === '\\' || ch === '/' || '<>:"|?*'.includes(ch) ? '_' : ch;
  }
  // Truncating after the trim can leave a trailing space or dot, which
  // Windows silently strips and would otherwise produce a name the user
  // never sees.
  let trimmed = cleaned.trim().replace(/[. ]+$/u, '');
  if (trimmed.length > MAX_FILE_NAME_LENGTH) {
    trimmed = trimmed.slice(0, MAX_FILE_NAME_LENGTH).trim().replace(/[. ]+$/u, '');
  }
  if (trimmed.length === 0 || trimmed === '.' || trimmed === '..') return 'droply-file';
  return isReservedFileName(trimmed) ? `_${trimmed}` : trimmed;
}

/**
 * Validates and normalizes a client-supplied folder path: rejects absolute,
 * traversing, invalid, or overlong paths; splits both separator styles and
 * rejoins with '/'. Returns undefined for unusable paths, which callers must
 * handle rather than interpolate into an archive entry.
 */
export function sanitizeRelativePath(path: string): string | undefined {
  if (!isValidRelativePath(path)) return undefined;
  const parts = path
    .normalize('NFC')
    .split(/[\\/]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part !== '.');
  if (parts.length === 0) return undefined;
  return parts.map(sanitizeFileName).join('/');
}

/** Returns false for paths that can escape or alias a destination path. */
function isValidRelativePath(path: string): boolean {
  if (
    /^[\\/]/u.test(path) ||
    /^[a-z]:/i.test(path) ||
    /[<>:"|?*]/u.test(path) ||
    stripInvisible(path) !== path
  ) {
    return false;
  }
  const parts = path.normalize('NFC').split(/[\\/]+/).filter((part) => part.length > 0 && part !== '.');
  return (
    parts.length > 0 &&
    parts.length <= 32 &&
    parts.every((part) => part !== '..' && part.trim().length > 0 && part.length <= MAX_FILE_NAME_LENGTH)
  );
}

/** Reject duplicate files and file/directory aliases on case-insensitive filesystems. */
function hasUniqueManifestPaths(items: FileMeta[]): boolean {
  const files = new Set<string>();
  const directories = new Set<string>();
  for (const item of items) {
    const segments = [...(item.relativePath?.split('/') ?? []), item.name];
    const path = segments.map((segment) => segment.normalize('NFC').toLowerCase()).join('/');
    if (files.has(path) || directories.has(path)) return false;
    for (let index = 1; index < segments.length; index += 1) {
      const parent = segments.slice(0, index).map((segment) => segment.normalize('NFC').toLowerCase()).join('/');
      if (files.has(parent)) return false;
      directories.add(parent);
    }
    files.add(path);
  }
  return true;
}

/**
 * The name a file takes inside a zipped batch: its folder path followed by
 * the file's own name, or just the name when there is no usable path.
 */
export function zipEntryName(relativePath: string | undefined, fileName: string): string {
  const clean = relativePath ? sanitizeRelativePath(relativePath) : undefined;
  return clean ? `${clean}/${sanitizeFileName(fileName)}` : sanitizeFileName(fileName);
}

/** Parses one JSON control frame. Returns null when the frame is invalid. */
export function parseControlMessage(raw: string, maxBytes = MAX_OFFER_BYTES): ControlMessage | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (raw.length > maxBytes) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = controlMessageSchema.safeParse(data);
  return result.success ? (result.data as ControlMessage) : null;
}

export function serializeControl(message: ControlMessage): string {
  return JSON.stringify(message);
}

/** Upper bound for the UTF-8 encoded offer frame itself. */
export function offerByteSize(message: Extract<ControlMessage, { type: 'offer' }>): number {
  return new TextEncoder().encode(JSON.stringify(message)).length;
}

export { PROTOCOL_VERSION, TRANSFER_PROTOCOL };
