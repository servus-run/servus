import { describe, expect, it } from 'vitest';
import {
  ENTITY_ID_PATTERN,
  SNOWFLAKE_PATTERN,
  entityIdSchema,
  isEntityId,
  isSnowflakeId,
  snowflakeId,
  snowflakeTimestamp,
} from '../../src/shared/snowflake.js';

describe('snowflake IDs', () => {
  it('generates strictly monotonic unique 64-bit decimal IDs', () => {
    const ids = Array.from({ length: 1000 }, () => snowflakeId());
    expect(new Set(ids).size).toBe(1000);
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      expect(SNOWFLAKE_PATTERN.test(id)).toBe(true);
      expect(isSnowflakeId(id)).toBe(true);
      expect(isEntityId(id)).toBe(true);
      expect(entityIdSchema.safeParse(id).success).toBe(true);
      const parsed = BigInt(id);
      expect(parsed > 0n && parsed < (1n << 63n)).toBe(true);
      if (i > 0) {
        expect(parsed > BigInt(ids[i - 1]!)).toBe(true);
      }
    }
  });

  it('embeds an accurate UTC timestamp', () => {
    const before = Date.now();
    const id = snowflakeId();
    const after = Date.now();
    const extracted = snowflakeTimestamp(id);
    expect(extracted).not.toBeNull();
    expect(extracted!.getTime()).toBeGreaterThanOrEqual(before - 5);
    expect(extracted!.getTime()).toBeLessThanOrEqual(after + 5);
  });

  it('keeps backwards compatibility with legacy UUIDs and rejects invalid values', () => {
    const legacyUuid = '2492a283-dacb-4e45-b53c-86137170d97c';
    expect(isSnowflakeId(legacyUuid)).toBe(false);
    expect(isEntityId(legacyUuid)).toBe(true);
    expect(ENTITY_ID_PATTERN.test(legacyUuid)).toBe(true);
    expect(entityIdSchema.safeParse(legacyUuid).success).toBe(true);
    expect(snowflakeTimestamp(legacyUuid)).toBeNull();

    for (const invalid of ['', '0', '01234567890123456', '../etc/passwd', 'not-an-id', '12345', '9'.repeat(21)]) {
      expect(isSnowflakeId(invalid)).toBe(false);
      expect(isEntityId(invalid)).toBe(false);
      expect(entityIdSchema.safeParse(invalid).success).toBe(false);
    }
  });
});
