import {
  GCM_NONCE_BYTES,
  GCM_TAG_BYTES,
  KEY_BYTES,
  PBKDF2_ITERATIONS,
  SALT_BYTES,
  VERIFIER_BYTES,
} from './protocol';
import {
  aesExpandKey,
  aesGcmDecrypt as jsGcmDecrypt,
  aesGcmEncrypt as jsGcmEncrypt,
  pbkdf2Sha256,
  timingSafeEqual as jsTimingSafeEqual,
} from './jsCrypto';
import { pbkdf2InWorker } from './heavyTasks';

/**
 * Password-protected transfers
 * ----------------------------
 * The password never crosses the wire and the server never sees it. Both
 * sides derive KEY_BYTES + VERIFIER_BYTES from it with PBKDF2-SHA256: the
 * first 32 bytes are the AES-GCM content key, the remaining 16 are a
 * verifier. The receiver sends the random salt as an open challenge; the
 * sender must return the verifier — a value from which neither the key nor
 * the password can be reconstructed. Chunks are then encrypted with the key,
 * so captured DataChannel traffic is useless without the password.
 *
 * WebCrypto (`crypto.subtle`) is used wherever the browser exposes it.
 * Plain-HTTP LAN origins (e.g. http://192.168.x.x:5000) are insecure
 * contexts where WebCrypto is disabled entirely, and the handshake used to
 * fail there outright. Those environments fall back to the pure-JS
 * implementation in `jsCrypto.ts`, which produces identical wire output.
 */

/** Opaque symmetric key usable by either crypto backend. */
export interface AesKey {
  readonly subtle: CryptoKey | null;
  readonly raw: Uint32Array | null;
  readonly usesJavaScriptFallback: boolean;
}

function subtleAvailable(): boolean {
  return (
    typeof crypto !== 'undefined' &&
    typeof crypto.subtle === 'object' &&
    crypto.subtle !== null &&
    typeof crypto.subtle.deriveBits === 'function'
  );
}

const encoder = new TextEncoder();
/** Total PBKDF2 output: key first, verifier after it. */
const MATERIAL_BYTES = KEY_BYTES + VERIFIER_BYTES;

/** Splits derived material into the two halves the handshake uses. */
function splitMaterial(bits: Uint8Array): { keyMaterial: Uint8Array; verifier: Uint8Array } {
  return { keyMaterial: bits.slice(0, KEY_BYTES), verifier: bits.slice(KEY_BYTES) };
}

async function deriveBitsSubtle(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const baseKey = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: salt as unknown as BufferSource, iterations, hash: 'SHA-256' },
      baseKey,
      MATERIAL_BYTES * 8,
    ),
  );
}

function deriveBitsJsSync(password: string, salt: Uint8Array, iterations: number): Uint8Array {
  return pbkdf2Sha256(encoder.encode(password), salt, iterations, MATERIAL_BYTES);
}

/**
 * Pure-JS derivation, preferring the transfer worker: 250k PBKDF2 rounds take
 * seconds on a phone, and running them on the main thread freezes the page.
 * In the worker the password dialog closes instantly and the "checking
 * password" state shows while the handshake completes.
 */
async function deriveBitsJs(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  return (await pbkdf2InWorker(password, salt, iterations, MATERIAL_BYTES)) ?? deriveBitsJsSync(password, salt, iterations);
}

async function deriveBits(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  if (subtleAvailable()) {
    try {
      return await deriveBitsSubtle(password, salt, iterations);
    } catch {
      /* fall through to the pure-JS path */
    }
  }
  return deriveBitsJs(password, salt, iterations);
}

/** Receiver side: build a fresh challenge for a batch. */
export async function createAuthChallenge(password: string): Promise<{
  challenge: { salt: Uint8Array; iterations: number };
  expectedProof: Uint8Array;
  key: AesKey;
}> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const bits = await deriveBits(password, salt, PBKDF2_ITERATIONS);
  const { keyMaterial, verifier } = splitMaterial(bits);
  const subtle = await importAesKey(keyMaterial);
  return { challenge: { salt, iterations: PBKDF2_ITERATIONS }, expectedProof: verifier, key: subtle };
}

async function importAesKey(keyMaterial: Uint8Array): Promise<AesKey> {
  if (subtleAvailable()) {
    try {
      const subtle = await crypto.subtle.importKey(
        'raw',
        keyMaterial as unknown as BufferSource,
        { name: 'AES-GCM' },
        false,
        ['encrypt', 'decrypt'],
      );
      return { subtle, raw: null, usesJavaScriptFallback: false };
    } catch {
      /* fall through to the pure-JS path */
    }
  }
  return { subtle: null, raw: aesExpandKey(keyMaterial), usesJavaScriptFallback: true };
}

/** Receiver side: check a sender's proof against the expected verifier. */
export function verifyAuthProof(proof: Uint8Array, expectedProof: Uint8Array): boolean {
  return jsTimingSafeEqual(proof, expectedProof);
}

/**
 * Sender side: one derivation, both outputs. The sender needs the verifier to
 * answer the challenge and the key to encrypt the file, and both come out of
 * the same PBKDF2 call — deriving twice doubled a cost that is already the
 * slowest thing in the handshake.
 */
export async function deriveSenderMaterial(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<{ proof: Uint8Array; key: AesKey }> {
  const { keyMaterial, verifier } = splitMaterial(await deriveBits(password, salt, iterations));
  return { proof: verifier, key: await importAesKey(keyMaterial) };
}

/** AES-GCM encrypt one chunk with a random nonce; returns nonce‖ct‖tag. */
export async function encryptChunk(key: AesKey, data: ArrayBuffer): Promise<ArrayBuffer> {
  const iv = crypto.getRandomValues(new Uint8Array(GCM_NONCE_BYTES));
  if (!key.usesJavaScriptFallback && key.subtle) {
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key.subtle, data);
    const out = new Uint8Array(iv.length + ciphertext.byteLength);
    out.set(iv, 0);
    out.set(new Uint8Array(ciphertext), iv.length);
    return out.buffer;
  }
  if (!key.raw) throw new Error('Key material unavailable.');
  const sealed = jsGcmEncrypt(key.raw, iv, new Uint8Array(data));
  const out = new Uint8Array(sealed.length + GCM_NONCE_BYTES);
  out.set(iv, 0);
  out.set(sealed, GCM_NONCE_BYTES);
  return out.buffer;
}

/** AES-GCM decrypt one chunk; returns null when authentication fails. */
export async function decryptChunk(key: AesKey, frame: ArrayBuffer): Promise<ArrayBuffer | null> {
  if (frame.byteLength < GCM_NONCE_BYTES + GCM_TAG_BYTES) return null;
  const iv = new Uint8Array(frame, 0, GCM_NONCE_BYTES);
  const payload = new Uint8Array(frame, GCM_NONCE_BYTES);
  if (!key.usesJavaScriptFallback && key.subtle) {
    try {
      return await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key.subtle, payload);
    } catch {
      return null;
    }
  }
  if (!key.raw) return null;
  const plain = jsGcmDecrypt(key.raw, iv, payload);
  // The JS backend already returns a fresh buffer, but typing it as such is
  // not something its signature promises; copying is cheaper than a cast.
  return plain === null ? null : (plain.slice().buffer as ArrayBuffer);
}
