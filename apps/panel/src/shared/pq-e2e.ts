import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { z } from 'zod';
import {
  hybridKemPublicKeySchema,
  hybridSignatureSchema,
  hybridSignPublicKeySchema,
  LICENSE_FEATURES,
  LICENSE_STATUSES,
  LICENSE_TIERS,
  licenseLeasePayloadSchema,
  peerPublicKeysSchema,
  signedLicenseLeaseSchema,
  type HybridKemPublicKey,
  type HybridSignature,
  type HybridSignPublicKey,
  type LicenseFeature,
  type LicenseLeasePayload,
  type LicenseStatus,
  type LicenseTier,
  type PeerPublicKeys,
  type SignedLicenseLease,
} from './licensing.js';

export {
  hybridKemPublicKeySchema,
  hybridSignatureSchema,
  hybridSignPublicKeySchema,
  LICENSE_FEATURES,
  LICENSE_STATUSES,
  LICENSE_TIERS,
  licenseLeasePayloadSchema,
  peerPublicKeysSchema,
  signedLicenseLeaseSchema,
  type HybridKemPublicKey,
  type HybridSignature,
  type HybridSignPublicKey,
  type LicenseFeature,
  type LicenseLeasePayload,
  type LicenseStatus,
  type LicenseTier,
  type PeerPublicKeys,
  type SignedLicenseLease,
};

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

export const E2E_PROTOCOL_VERSION = 'servus-e2e-v1' as const;
export const E2E_CONTENT_TYPE = 'application/vnd.servus.e2e+json' as const;
export const DEFAULT_MAX_SKEW_MS = 120_000;

export const hybridSignKeyPairSchema = z.object({
  publicKey: hybridSignPublicKeySchema,
  ed25519Private: z.string().min(16).max(256),
  mlDsa65Private: z.string().min(2000).max(8192),
}).strict();
export type HybridSignKeyPair = z.infer<typeof hybridSignKeyPairSchema>;

export const hybridKemKeyPairSchema = z.object({
  publicKey: hybridKemPublicKeySchema,
  x25519Private: z.string().min(16).max(256),
  mlKem768Private: z.string().min(1600).max(6144),
}).strict();
export type HybridKemKeyPair = z.infer<typeof hybridKemKeyPairSchema>;

export const localIdentityKeysSchema = z.object({
  sign: hybridSignKeyPairSchema,
  kem: hybridKemKeyPairSchema,
}).strict();
export type LocalIdentityKeys = z.infer<typeof localIdentityKeysSchema>;

export const e2eEnvelopeHeaderSchema = z.object({
  v: z.literal(E2E_PROTOCOL_VERSION),
  id: z.string().uuid(),
  ts: z.number().int().nonnegative(),
  endpoint: z.string().min(1).max(160),
  dir: z.enum(['req', 'res']),
  senderId: z.string().min(1).max(128),
  recipientId: z.string().min(1).max(128),
  kemKid: z.string().min(1).max(64),
  ephemeralX25519: z.string().min(16).max(128),
  mlKemCiphertext: z.string().min(800).max(3072),
}).strict();
export type E2eEnvelopeHeader = z.infer<typeof e2eEnvelopeHeaderSchema>;

export const e2eEnvelopeSchema = z.object({
  header: e2eEnvelopeHeaderSchema,
  senderPublicKeys: peerPublicKeysSchema.optional(),
  iv: z.string().min(8).max(64),
  tag: z.string().min(16).max(64),
  ciphertext: z.string().min(1).max(2 * 1024 * 1024),
  signature: hybridSignatureSchema,
}).strict();
export type E2eEnvelope = z.infer<typeof e2eEnvelopeSchema>;

export class PqE2eError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'PqE2eError';
  }
}

function toBase64Url(data: Uint8Array | Buffer): string {
  return Buffer.from(data).toString('base64url');
}

function fromBase64Url(value: string): Buffer {
  return Buffer.from(value, 'base64url');
}

function hashTranscript(domain: string, payload: Uint8Array): Buffer {
  return createHash('sha384')
    .update(domain, 'utf8')
    .update(Uint8Array.of(0))
    .update(payload)
    .digest();
}

function canonicalHeaderBytes(header: E2eEnvelopeHeader): Buffer {
  return Buffer.from(
    JSON.stringify([
      header.v,
      header.id,
      header.ts,
      header.endpoint,
      header.dir,
      header.senderId,
      header.recipientId,
      header.kemKid,
      header.ephemeralX25519,
      header.mlKemCiphertext,
    ]),
    'utf8',
  );
}

function canonicalPeerKeysBytes(keys: PeerPublicKeys | undefined): Buffer {
  if (!keys) return Buffer.alloc(0);
  return Buffer.from(
    JSON.stringify([
      keys.sign.kid,
      keys.sign.ed25519,
      keys.sign.mlDsa65,
      keys.kem.kid,
      keys.kem.x25519,
      keys.kem.mlKem768,
    ]),
    'utf8',
  );
}

function envelopeSignatureInput(
  header: E2eEnvelopeHeader,
  senderPublicKeys: PeerPublicKeys | undefined,
  iv: Buffer,
  tag: Buffer,
  ciphertext: Buffer,
): Buffer {
  return Buffer.concat([
    canonicalHeaderBytes(header),
    Buffer.from('\0', 'utf8'),
    canonicalPeerKeysBytes(senderPublicKeys),
    Buffer.from('\0', 'utf8'),
    iv,
    tag,
    ciphertext,
  ]);
}

function deriveAeadKey(
  mlKemSharedSecret: Uint8Array,
  x25519SharedSecret: Buffer,
  ephemeralX25519Pub: Buffer,
  recipientX25519Pub: Buffer,
  aad: Buffer,
): Buffer {
  const ikm = Buffer.concat([
    Buffer.from(mlKemSharedSecret),
    x25519SharedSecret,
    ephemeralX25519Pub,
    recipientX25519Pub,
  ]);
  const salt = createHash('sha384').update(aad).digest();
  return Buffer.from(
    hkdfSync('sha384', ikm, salt, Buffer.from(`${E2E_PROTOCOL_VERSION}:aes-256-gcm`, 'utf8'), 32),
  );
}

export function generateHybridSignKeyPair(kid = 'pq-sign-v1'): HybridSignKeyPair {
  const ed = generateKeyPairSync('ed25519');
  const dsa = ml_dsa65.keygen();
  return {
    publicKey: {
      kid,
      ed25519: toBase64Url(ed.publicKey.export({ type: 'spki', format: 'der' })),
      mlDsa65: toBase64Url(dsa.publicKey),
    },
    ed25519Private: toBase64Url(ed.privateKey.export({ type: 'pkcs8', format: 'der' })),
    mlDsa65Private: toBase64Url(dsa.secretKey),
  };
}

export function generateHybridKemKeyPair(kid = 'pq-kem-v1'): HybridKemKeyPair {
  const x = generateKeyPairSync('x25519');
  const kem = ml_kem768.keygen();
  return {
    publicKey: {
      kid,
      x25519: toBase64Url(x.publicKey.export({ type: 'spki', format: 'der' })),
      mlKem768: toBase64Url(kem.publicKey),
    },
    x25519Private: toBase64Url(x.privateKey.export({ type: 'pkcs8', format: 'der' })),
    mlKem768Private: toBase64Url(kem.secretKey),
  };
}

export function generateLocalIdentityKeys(kid = 'pq-v1'): LocalIdentityKeys {
  return {
    sign: generateHybridSignKeyPair(kid),
    kem: generateHybridKemKeyPair(kid),
  };
}

/** Deterministic key derivation intended strictly for non-production development and tests. */
export function deriveDevIdentityKeys(secret: string, label: string, kid = 'pq-dev-v1'): LocalIdentityKeys {
  const edSeed = Buffer.from(hkdfSync('sha384', Buffer.from(secret, 'utf8'), Buffer.from(`ed25519:${label}`, 'utf8'), Buffer.from('servus-pq-dev', 'utf8'), 32));
  const dsaSeed = new Uint8Array(hkdfSync('sha384', Buffer.from(secret, 'utf8'), Buffer.from(`ml-dsa-65:${label}`, 'utf8'), Buffer.from('servus-pq-dev', 'utf8'), 32));
  const xSeed = Buffer.from(hkdfSync('sha384', Buffer.from(secret, 'utf8'), Buffer.from(`x25519:${label}`, 'utf8'), Buffer.from('servus-pq-dev', 'utf8'), 32));
  const kemSeed = new Uint8Array(hkdfSync('sha384', Buffer.from(secret, 'utf8'), Buffer.from(`ml-kem-768:${label}`, 'utf8'), Buffer.from('servus-pq-dev', 'utf8'), 64));

  const edPriv = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, edSeed]), format: 'der', type: 'pkcs8' });
  const edPub = createPublicKey(edPriv);
  const dsa = ml_dsa65.keygen(dsaSeed);

  const xPriv = createPrivateKey({ key: Buffer.concat([X25519_PKCS8_PREFIX, xSeed]), format: 'der', type: 'pkcs8' });
  const xPub = createPublicKey(xPriv);
  const kem = ml_kem768.keygen(kemSeed);

  return {
    sign: {
      publicKey: {
        kid,
        ed25519: toBase64Url(edPub.export({ type: 'spki', format: 'der' })),
        mlDsa65: toBase64Url(dsa.publicKey),
      },
      ed25519Private: toBase64Url(edPriv.export({ type: 'pkcs8', format: 'der' })),
      mlDsa65Private: toBase64Url(dsa.secretKey),
    },
    kem: {
      publicKey: {
        kid,
        x25519: toBase64Url(xPub.export({ type: 'spki', format: 'der' })),
        mlKem768: toBase64Url(kem.publicKey),
      },
      x25519Private: toBase64Url(xPriv.export({ type: 'pkcs8', format: 'der' })),
      mlKem768Private: toBase64Url(kem.secretKey),
    },
  };
}

export function publicKeysFromIdentity(keys: LocalIdentityKeys): PeerPublicKeys {
  return {
    sign: keys.sign.publicKey,
    kem: keys.kem.publicKey,
  };
}

export function identityKeysFromPrivate(params: {
  kid: string;
  ed25519Private: string;
  mlDsa65Private: string;
  x25519Private: string;
  mlKem768Private: string;
}): LocalIdentityKeys {
  const edPriv = createPrivateKey({ key: fromBase64Url(params.ed25519Private), format: 'der', type: 'pkcs8' });
  const edPub = createPublicKey(edPriv);
  const dsaPriv = new Uint8Array(fromBase64Url(params.mlDsa65Private));
  if (dsaPriv.length !== ml_dsa65.lengths.secretKey) {
    throw new PqE2eError('INVALID_KEY', 'ML-DSA-65 private key has invalid length.');
  }
  const dsaPub = ml_dsa65.getPublicKey(dsaPriv);

  const xPriv = createPrivateKey({ key: fromBase64Url(params.x25519Private), format: 'der', type: 'pkcs8' });
  const xPub = createPublicKey(xPriv);
  const kemPriv = new Uint8Array(fromBase64Url(params.mlKem768Private));
  if (kemPriv.length !== ml_kem768.lengths.secretKey) {
    throw new PqE2eError('INVALID_KEY', 'ML-KEM-768 private key has invalid length.');
  }
  const kemPub = ml_kem768.getPublicKey(kemPriv);

  return localIdentityKeysSchema.parse({
    sign: {
      publicKey: {
        kid: params.kid,
        ed25519: toBase64Url(edPub.export({ type: 'spki', format: 'der' })),
        mlDsa65: toBase64Url(dsaPub),
      },
      ed25519Private: params.ed25519Private,
      mlDsa65Private: params.mlDsa65Private,
    },
    kem: {
      publicKey: {
        kid: params.kid,
        x25519: toBase64Url(xPub.export({ type: 'spki', format: 'der' })),
        mlKem768: toBase64Url(kemPub),
      },
      x25519Private: params.x25519Private,
      mlKem768Private: params.mlKem768Private,
    },
  });
}

export function signHybrid(domain: string, payload: Uint8Array, keys: HybridSignKeyPair): HybridSignature {
  const digest = hashTranscript(domain, payload);
  const edPriv = createPrivateKey({ key: fromBase64Url(keys.ed25519Private), format: 'der', type: 'pkcs8' });
  const edSig = cryptoSign(null, digest, edPriv);
  const dsaPriv = new Uint8Array(fromBase64Url(keys.mlDsa65Private));
  const dsaSig = ml_dsa65.sign(digest, dsaPriv);
  return {
    kid: keys.publicKey.kid,
    ed25519: toBase64Url(edSig),
    mlDsa65: toBase64Url(dsaSig),
  };
}

export function verifyHybrid(
  domain: string,
  payload: Uint8Array,
  signature: HybridSignature,
  pub: HybridSignPublicKey,
): boolean {
  try {
    if (signature.kid !== pub.kid) return false;
    const digest = hashTranscript(domain, payload);
    const edPub = createPublicKey({ key: fromBase64Url(pub.ed25519), format: 'der', type: 'spki' });
    const edSig = fromBase64Url(signature.ed25519);
    if (!cryptoVerify(null, digest, edPub, edSig)) return false;
    const dsaPub = new Uint8Array(fromBase64Url(pub.mlDsa65));
    const dsaSig = new Uint8Array(fromBase64Url(signature.mlDsa65));
    if (dsaPub.length !== ml_dsa65.lengths.publicKey || dsaSig.length !== ml_dsa65.lengths.signature) return false;
    return ml_dsa65.verify(dsaSig, digest, dsaPub);
  } catch {
    return false;
  }
}

export class ReplayGuard {
  private readonly seen = new Map<string, number>();

  constructor(private readonly ttlMs = 300_000, private readonly maxEntries = 20_000) {}

  consume(id: string, nowMs = Date.now()): boolean {
    if (this.seen.size > this.maxEntries) {
      for (const [entryId, expiresAt] of this.seen) {
        if (expiresAt <= nowMs) this.seen.delete(entryId);
      }
      if (this.seen.size > this.maxEntries) {
        const overflow = this.seen.size - this.maxEntries;
        let removed = 0;
        for (const entryId of this.seen.keys()) {
          this.seen.delete(entryId);
          removed++;
          if (removed >= overflow) break;
        }
      }
    }
    const existing = this.seen.get(id);
    if (existing !== undefined && existing > nowMs) return false;
    this.seen.set(id, nowMs + this.ttlMs);
    return true;
  }
}

export function sealE2eEnvelope<T>(params: {
  endpoint: string;
  dir: 'req' | 'res';
  senderId: string;
  recipientId: string;
  payload: T;
  senderSignKeys: HybridSignKeyPair;
  recipientKemPub: HybridKemPublicKey;
  senderPublicKeys?: PeerPublicKeys;
  nowMs?: number;
}): E2eEnvelope {
  const recipientX25519Spki = fromBase64Url(params.recipientKemPub.x25519);
  const recipientX25519Pub = createPublicKey({ key: recipientX25519Spki, format: 'der', type: 'spki' });
  const recipientMlKemPub = new Uint8Array(fromBase64Url(params.recipientKemPub.mlKem768));
  if (recipientMlKemPub.length !== ml_kem768.lengths.publicKey) {
    throw new PqE2eError('INVALID_RECIPIENT_KEY', 'Recipient ML-KEM-768 public key has invalid length.');
  }

  const ephemeralX = generateKeyPairSync('x25519');
  const ephemeralXSpki = ephemeralX.publicKey.export({ type: 'spki', format: 'der' });
  const xShared = diffieHellman({ privateKey: ephemeralX.privateKey, publicKey: recipientX25519Pub });
  const kemEncap = ml_kem768.encapsulate(recipientMlKemPub);

  const header: E2eEnvelopeHeader = {
    v: E2E_PROTOCOL_VERSION,
    id: randomUUID(),
    ts: params.nowMs ?? Date.now(),
    endpoint: params.endpoint,
    dir: params.dir,
    senderId: params.senderId,
    recipientId: params.recipientId,
    kemKid: params.recipientKemPub.kid,
    ephemeralX25519: toBase64Url(ephemeralXSpki),
    mlKemCiphertext: toBase64Url(kemEncap.cipherText),
  };

  const aad = canonicalHeaderBytes(header);
  const aesKey = deriveAeadKey(kemEncap.sharedSecret, xShared, ephemeralXSpki, recipientX25519Spki, aad);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', aesKey, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(params.payload), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  const sigInput = envelopeSignatureInput(header, params.senderPublicKeys, iv, tag, ciphertext);
  const signature = signHybrid(E2E_PROTOCOL_VERSION, sigInput, params.senderSignKeys);

  return {
    header,
    ...(params.senderPublicKeys ? { senderPublicKeys: params.senderPublicKeys } : {}),
    iv: toBase64Url(iv),
    tag: toBase64Url(tag),
    ciphertext: toBase64Url(ciphertext),
    signature,
  };
}

export function openE2eEnvelope<T>(params: {
  envelope: unknown;
  expectedEndpoint: string;
  expectedDir: 'req' | 'res';
  expectedRecipientId?: string;
  recipientKemKeys: HybridKemKeyPair;
  senderSignPub?: HybridSignPublicKey;
  allowEmbeddedSenderKeys?: boolean;
  replayGuard?: ReplayGuard;
  maxSkewMs?: number;
  nowMs?: number;
}): {
  payload: T;
  senderId: string;
  envelopeId: string;
  embeddedSenderKeys?: PeerPublicKeys;
} {
  const parsedResult = e2eEnvelopeSchema.safeParse(params.envelope);
  if (!parsedResult.success) {
    throw new PqE2eError('INVALID_ENVELOPE', 'Malformed E2E envelope.');
  }
  const envelope = parsedResult.data;
  const { header } = envelope;
  const nowMs = params.nowMs ?? Date.now();
  const maxSkewMs = params.maxSkewMs ?? DEFAULT_MAX_SKEW_MS;

  if (header.endpoint !== params.expectedEndpoint || header.dir !== params.expectedDir) {
    throw new PqE2eError('ENVELOPE_TARGET_MISMATCH', 'E2E envelope endpoint or direction mismatch.');
  }
  if (params.expectedRecipientId && header.recipientId !== params.expectedRecipientId) {
    throw new PqE2eError('ENVELOPE_RECIPIENT_MISMATCH', 'E2E envelope recipient mismatch.');
  }
  if (header.kemKid !== params.recipientKemKeys.publicKey.kid) {
    throw new PqE2eError('UNKNOWN_KEM_KEY', 'E2E envelope targets an unknown KEM key ID.');
  }
  if (Math.abs(nowMs - header.ts) > maxSkewMs) {
    throw new PqE2eError('ENVELOPE_EXPIRED', 'E2E envelope timestamp is outside the allowed window.');
  }

  let verifyPub: HybridSignPublicKey | undefined;
  if (params.senderSignPub) {
    if (
      envelope.senderPublicKeys &&
      (envelope.senderPublicKeys.sign.kid !== params.senderSignPub.kid ||
        envelope.senderPublicKeys.sign.ed25519 !== params.senderSignPub.ed25519 ||
        envelope.senderPublicKeys.sign.mlDsa65 !== params.senderSignPub.mlDsa65)
    ) {
      throw new PqE2eError('SENDER_KEY_MISMATCH', 'Embedded sender signing keys do not match pinned keys.');
    }
    verifyPub = params.senderSignPub;
  } else if (params.allowEmbeddedSenderKeys && envelope.senderPublicKeys) {
    verifyPub = envelope.senderPublicKeys.sign;
  }

  if (!verifyPub) {
    throw new PqE2eError('UNTRUSTED_SENDER', 'No trusted sender verification key is available.');
  }

  const iv = fromBase64Url(envelope.iv);
  const tag = fromBase64Url(envelope.tag);
  const ciphertext = fromBase64Url(envelope.ciphertext);
  if (iv.length !== 12 || tag.length !== 16) {
    throw new PqE2eError('INVALID_ENVELOPE', 'Invalid AEAD nonce or tag length.');
  }

  const sigInput = envelopeSignatureInput(header, envelope.senderPublicKeys, iv, tag, ciphertext);
  if (!verifyHybrid(E2E_PROTOCOL_VERSION, sigInput, envelope.signature, verifyPub)) {
    throw new PqE2eError('INVALID_SIGNATURE', 'Hybrid post-quantum envelope signature verification failed.');
  }

  if (params.replayGuard && !params.replayGuard.consume(header.id, nowMs)) {
    throw new PqE2eError('ENVELOPE_REPLAYED', 'E2E envelope replay detected.');
  }

  try {
    const ephX25519Spki = fromBase64Url(header.ephemeralX25519);
    const ephX25519Pub = createPublicKey({ key: ephX25519Spki, format: 'der', type: 'spki' });
    const recipientX25519Spki = fromBase64Url(params.recipientKemKeys.publicKey.x25519);
    const recipientX25519Priv = createPrivateKey({
      key: fromBase64Url(params.recipientKemKeys.x25519Private),
      format: 'der',
      type: 'pkcs8',
    });
    const xShared = diffieHellman({ privateKey: recipientX25519Priv, publicKey: ephX25519Pub });

    const mlKemCt = new Uint8Array(fromBase64Url(header.mlKemCiphertext));
    const mlKemPriv = new Uint8Array(fromBase64Url(params.recipientKemKeys.mlKem768Private));
    if (mlKemCt.length !== ml_kem768.lengths.cipherText || mlKemPriv.length !== ml_kem768.lengths.secretKey) {
      throw new PqE2eError('DECRYPTION_FAILED', 'Invalid ML-KEM-768 ciphertext or secret key length.');
    }
    const mlKemSharedSecret = ml_kem768.decapsulate(mlKemCt, mlKemPriv);

    const aad = canonicalHeaderBytes(header);
    const aesKey = deriveAeadKey(mlKemSharedSecret, xShared, ephX25519Spki, recipientX25519Spki, aad);
    const decipher = createDecipheriv('aes-256-gcm', aesKey, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return {
      payload: JSON.parse(plaintext) as T,
      senderId: header.senderId,
      envelopeId: header.id,
      ...(envelope.senderPublicKeys ? { embeddedSenderKeys: envelope.senderPublicKeys } : {}),
    };
  } catch (error) {
    if (error instanceof PqE2eError) throw error;
    throw new PqE2eError('DECRYPTION_FAILED', 'Failed to decrypt E2E envelope.');
  }
}

function canonicalLeaseBytes(payload: LicenseLeasePayload): Buffer {
  return Buffer.from(
    JSON.stringify([
      payload.v,
      payload.leaseId,
      payload.machineId,
      payload.ownerUserId,
      payload.ownerEmail.toLowerCase(),
      payload.tier,
      payload.status,
      [...new Set(payload.features)].sort(),
      payload.limits.maxProjects,
      payload.limits.maxUsers,
      payload.issuedAt,
      payload.refreshAfter,
      payload.leaseExpiresAt,
      payload.graceUntil,
      payload.subscriptionExpiresAt,
    ]),
    'utf8',
  );
}

export function signLicenseLease(payload: LicenseLeasePayload, keys: HybridSignKeyPair): SignedLicenseLease {
  const validPayload = licenseLeasePayloadSchema.parse(payload);
  const signature = signHybrid('servus-license-lease-v1', canonicalLeaseBytes(validPayload), keys);
  return {
    payload: validPayload,
    signature,
  };
}

export function verifyLicenseLease(
  lease: unknown,
  trustedSignKeys: readonly HybridSignPublicKey[],
): LicenseLeasePayload | null {
  const parsed = signedLicenseLeaseSchema.safeParse(lease);
  if (!parsed.success) return null;
  const key = trustedSignKeys.find((candidate) => candidate.kid === parsed.data.signature.kid);
  if (!key) return null;
  if (!verifyHybrid('servus-license-lease-v1', canonicalLeaseBytes(parsed.data.payload), parsed.data.signature, key)) {
    return null;
  }
  return parsed.data.payload;
}
