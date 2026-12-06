/**
 * Droply transfer protocol constants shared by the sender, receiver and
 * worker code paths.
 */

export const PROTOCOL_VERSION = 3;
export const TRANSFER_PROTOCOL = 'droply-transfer-v3';

/** How many files one peer streams in parallel (interleaved on one channel). */
export const DEFAULT_CONCURRENT_TRANSFERS = 2;
export const MAX_CONCURRENT_TRANSFERS = 3;
export const MAX_IN_MEMORY_RECEIVE_BYTES = 256 * 1024 * 1024;
