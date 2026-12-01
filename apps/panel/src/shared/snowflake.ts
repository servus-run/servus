import { z } from 'zod';

/** Custom Servus Snowflake epoch: 2025-01-01T00:00:00.000Z */
export const SERVUS_EPOCH_MS = 1735689600000n;

const WORKER_BITS = 10n;
const SEQUENCE_BITS = 12n;
const MAX_SEQUENCE = (1n << SEQUENCE_BITS) - 1n;
const WORKER_SHIFT = SEQUENCE_BITS;
const TIMESTAMP_SHIFT = WORKER_BITS + SEQUENCE_BITS;

// 10-bit per-process random worker ID (Web Crypto works identically in Node 24 and browsers).
const DEFAULT_WORKER_ID = (() => {
  const bytes = new Uint16Array(1);
  globalThis.crypto.getRandomValues(bytes);
  return BigInt(bytes[0]! & 0x3ff);
})();

export const SNOWFLAKE_PATTERN = /^[1-9][0-9]{14,19}$/;
export const LEGACY_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ENTITY_ID_PATTERN = /^(?:[1-9][0-9]{14,19}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function isSnowflakeId(value: string): boolean {
  return SNOWFLAKE_PATTERN.test(value);
}

export function isEntityId(value: string): boolean {
  return ENTITY_ID_PATTERN.test(value);
}

export const entityIdSchema = z.string().regex(ENTITY_ID_PATTERN, 'Invalid identifier');

let lastTimestamp = -1n;
let sequence = 0n;

/**
 * Generate a 64-bit time-sortable, collision-free Snowflake ID as a decimal string.
 * Layout: 42 bits ms timestamp since 2025-01-01 UTC | 10 bits worker ID | 12 bits per-ms sequence.
 */
export function snowflakeId(workerId: bigint = DEFAULT_WORKER_ID): string {
  const safeWorker = workerId & ((1n << WORKER_BITS) - 1n);
  let now = BigInt(Date.now()) - SERVUS_EPOCH_MS;
  if (now < 1n) now = 1n;

  if (now < lastTimestamp) {
    // Guard against NTP clock step backwards while preserving monotonicity.
    now = lastTimestamp;
  }

  if (now === lastTimestamp) {
    sequence = (sequence + 1n) & MAX_SEQUENCE;
    if (sequence === 0n) {
      now = lastTimestamp + 1n;
    }
  } else {
    sequence = 0n;
  }

  lastTimestamp = now;
  const id = (now << TIMESTAMP_SHIFT) | (safeWorker << WORKER_SHIFT) | sequence;
  return id.toString();
}

/** Extract the UTC timestamp embedded in a Servus Snowflake ID, or null for legacy UUIDs. */
export function snowflakeTimestamp(id: string): Date | null {
  if (!SNOWFLAKE_PATTERN.test(id)) return null;
  try {
    const ms = (BigInt(id) >> TIMESTAMP_SHIFT) + SERVUS_EPOCH_MS;
    return new Date(Number(ms));
  } catch {
    return null;
  }
}
