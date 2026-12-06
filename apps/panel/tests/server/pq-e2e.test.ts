import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  deriveDevIdentityKeys,
  generateLocalIdentityKeys,
  identityKeysFromPrivate,
  openE2eEnvelope,
  PqE2eError,
  publicKeysFromIdentity,
  ReplayGuard,
  sealE2eEnvelope,
  signLicenseLease,
  verifyLicenseLease,
  type LicenseLeasePayload,
} from '../../src/shared/pq-e2e.js';

function flipMiddleChar(value: string): string {
  const index = Math.floor(value.length / 2);
  const current = value[index]!;
  return `${value.slice(0, index)}${current === 'A' ? 'B' : 'A'}${value.slice(index + 1)}`;
}

describe('panel hybrid post-quantum cryptography and servus-e2e-v1', () => {
  it('reconstructs matching public keys and derives deterministic dev identities', () => {
    const generated = generateLocalIdentityKeys('panel-pq-v1');
    const restored = identityKeysFromPrivate({
      kid: generated.sign.publicKey.kid,
      ed25519Private: generated.sign.ed25519Private,
      mlDsa65Private: generated.sign.mlDsa65Private,
      x25519Private: generated.kem.x25519Private,
      mlKem768Private: generated.kem.mlKem768Private,
    });
    expect(publicKeysFromIdentity(restored)).toEqual(publicKeysFromIdentity(generated));

    const d1 = deriveDevIdentityKeys('seed-alpha', 'panel-test', 'dev-kid');
    const d2 = deriveDevIdentityKeys('seed-alpha', 'panel-test', 'dev-kid');
    expect(d1).toEqual(d2);
  });

  it('verifies hybrid Ed25519 + ML-DSA-65 leases and fails closed on either signature tamper', () => {
    const apiKeys = generateLocalIdentityKeys('servus-api-key');
    const otherKeys = generateLocalIdentityKeys('servus-api-other');
    const now = Date.now();
    const payload: LicenseLeasePayload = {
      v: 1,
      leaseId: randomUUID(),
      machineId: randomUUID(),
      ownerUserId: 'owner-1',
      ownerEmail: 'owner@servus.test',
      tier: 'business',
      status: 'active',
      features: ['unlimited_projects', 'host_domains', 'branding_basic', 'white_label'],
      limits: { maxProjects: null, maxUsers: null },
      issuedAt: new Date(now).toISOString(),
      refreshAfter: new Date(now + 3600_000).toISOString(),
      leaseExpiresAt: new Date(now + 14 * 86_400_000).toISOString(),
      graceUntil: null,
      subscriptionExpiresAt: null,
    };

    const lease = signLicenseLease(payload, apiKeys.sign);
    expect(verifyLicenseLease(lease, [apiKeys.sign.publicKey])).toEqual(payload);
    expect(verifyLicenseLease(lease, [otherKeys.sign.publicKey])).toBeNull();

    // Tamper Ed25519 half only
    expect(
      verifyLicenseLease(
        { ...lease, signature: { ...lease.signature, ed25519: flipMiddleChar(lease.signature.ed25519) } },
        [apiKeys.sign.publicKey],
      ),
    ).toBeNull();

    // Tamper ML-DSA-65 half only
    expect(
      verifyLicenseLease(
        { ...lease, signature: { ...lease.signature, mlDsa65: flipMiddleChar(lease.signature.mlDsa65) } },
        [apiKeys.sign.publicKey],
      ),
    ).toBeNull();

    // Tamper payload claim
    expect(
      verifyLicenseLease(
        { ...lease, payload: { ...lease.payload, ownerEmail: 'attacker@servus.test' } },
        [apiKeys.sign.publicKey],
      ),
    ).toBeNull();
  });

  it('encrypts and authenticates servus-e2e-v1 envelopes and rejects tamper, skew, and replay', () => {
    const apiKeys = generateLocalIdentityKeys('api-pq-v1');
    const panelKeys = generateLocalIdentityKeys('panel-pq-v1');
    const machineId = randomUUID();
    const guard = new ReplayGuard(300_000, 100);

    const envelope = sealE2eEnvelope({
      endpoint: '/api/connect/exchange',
      dir: 'req',
      senderId: machineId,
      recipientId: 'servus-api',
      payload: { flowId: 'flow-id-1', verifier: 'secret-verifier' },
      senderSignKeys: panelKeys.sign,
      recipientKemPub: apiKeys.kem.publicKey,
      senderPublicKeys: publicKeysFromIdentity(panelKeys),
    });

    expect(JSON.stringify(envelope)).not.toContain('secret-verifier');

    const opened = openE2eEnvelope<{ flowId: string; verifier: string }>({
      envelope,
      expectedEndpoint: '/api/connect/exchange',
      expectedDir: 'req',
      expectedRecipientId: 'servus-api',
      recipientKemKeys: apiKeys.kem,
      allowEmbeddedSenderKeys: true,
      replayGuard: guard,
    });
    expect(opened.payload).toEqual({ flowId: 'flow-id-1', verifier: 'secret-verifier' });

    expect(() =>
      openE2eEnvelope({
        envelope,
        expectedEndpoint: '/api/connect/exchange',
        expectedDir: 'req',
        expectedRecipientId: 'servus-api',
        recipientKemKeys: apiKeys.kem,
        allowEmbeddedSenderKeys: true,
        replayGuard: guard,
      }),
    ).toThrow(PqE2eError);

    expect(() =>
      openE2eEnvelope({
        envelope: { ...envelope, ciphertext: flipMiddleChar(envelope.ciphertext) },
        expectedEndpoint: '/api/connect/exchange',
        expectedDir: 'req',
        expectedRecipientId: 'servus-api',
        recipientKemKeys: apiKeys.kem,
        senderSignPub: panelKeys.sign.publicKey,
      }),
    ).toThrow(PqE2eError);

    expect(() =>
      openE2eEnvelope({
        envelope: { ...envelope, header: { ...envelope.header, senderId: randomUUID() } },
        expectedEndpoint: '/api/connect/exchange',
        expectedDir: 'req',
        expectedRecipientId: 'servus-api',
        recipientKemKeys: apiKeys.kem,
        senderSignPub: panelKeys.sign.publicKey,
      }),
    ).toThrow(PqE2eError);

    expect(() =>
      openE2eEnvelope({
        envelope,
        expectedEndpoint: '/api/connect/exchange',
        expectedDir: 'req',
        expectedRecipientId: 'servus-api',
        recipientKemKeys: apiKeys.kem,
        senderSignPub: panelKeys.sign.publicKey,
        nowMs: envelope.header.ts + 125_000,
      }),
    ).toThrow(PqE2eError);
  });
});
