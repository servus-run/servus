import { z } from 'zod';

export const LICENSE_TIERS = ['free', 'pro', 'business'] as const;
export type LicenseTier = (typeof LICENSE_TIERS)[number];

export const LICENSE_FEATURES = [
  'unlimited_projects',
  'host_domains',
  'branding_basic',
  'white_label',
  'multi_user_rbac',
  'remote_backups',
  'alerts',
  'cve_scanner',
  'db_migration_wizard',
  'db_admin_tools',
  'project_transfer',
  'cron_scripts',
  'remote_mcp_deploy',
] as const;
export type LicenseFeature = (typeof LICENSE_FEATURES)[number];

export const LICENSE_STATUSES = ['active', 'past_due', 'free', 'expired', 'revoked'] as const;
export type LicenseStatus = (typeof LICENSE_STATUSES)[number];

export const hybridSignPublicKeySchema = z.object({
  kid: z.string().min(1).max(64),
  ed25519: z.string().min(16).max(128),
  mlDsa65: z.string().min(1000).max(4096),
}).strict();
export type HybridSignPublicKey = z.infer<typeof hybridSignPublicKeySchema>;

export const hybridKemPublicKeySchema = z.object({
  kid: z.string().min(1).max(64),
  x25519: z.string().min(16).max(128),
  mlKem768: z.string().min(800).max(3072),
}).strict();
export type HybridKemPublicKey = z.infer<typeof hybridKemPublicKeySchema>;

export const peerPublicKeysSchema = z.object({
  sign: hybridSignPublicKeySchema,
  kem: hybridKemPublicKeySchema,
}).strict();
export type PeerPublicKeys = z.infer<typeof peerPublicKeysSchema>;

export const hybridSignatureSchema = z.object({
  kid: z.string().min(1).max(64),
  ed25519: z.string().min(32).max(256),
  mlDsa65: z.string().min(2000).max(8192),
}).strict();
export type HybridSignature = z.infer<typeof hybridSignatureSchema>;

export const licenseLeasePayloadSchema = z.object({
  v: z.literal(1),
  leaseId: z.string().min(1).max(128),
  machineId: z.string().uuid(),
  ownerUserId: z.string().min(1).max(128),
  ownerEmail: z.string().email().max(254),
  tier: z.enum(LICENSE_TIERS),
  status: z.enum(LICENSE_STATUSES),
  features: z.array(z.enum(LICENSE_FEATURES)),
  limits: z.object({
    maxProjects: z.number().int().nonnegative().nullable(),
    maxUsers: z.number().int().nonnegative().nullable(),
  }).strict(),
  issuedAt: z.string().datetime(),
  refreshAfter: z.string().datetime(),
  leaseExpiresAt: z.string().datetime(),
  graceUntil: z.string().datetime().nullable(),
  subscriptionExpiresAt: z.string().datetime().nullable(),
}).strict();
export type LicenseLeasePayload = z.infer<typeof licenseLeasePayloadSchema>;

export const signedLicenseLeaseSchema = z.object({
  payload: licenseLeasePayloadSchema,
  signature: hybridSignatureSchema,
}).strict();
export type SignedLicenseLease = z.infer<typeof signedLicenseLeaseSchema>;

export interface EffectiveLicenseState {
  enforced: boolean;
  linked: boolean;
  tier: LicenseTier;
  status: LicenseStatus;
  features: LicenseFeature[];
  limits: {
    maxProjects: number | null;
    maxUsers: number | null;
  };
  ownerEmail: string | null;
  machineId: string | null;
  hostname: string | null;
  serverName: string | null;
  pqVerified: boolean;
  e2eActive: boolean;
  issuedAt: string | null;
  refreshAfter: string | null;
  leaseExpiresAt: string | null;
  graceUntil: string | null;
  subscriptionExpiresAt: string | null;
  appOrigin: string;
  upgradeUrl: string;
  lastRefreshedAt: string | null;
  lastRefreshError: string | null;
}

export const FREE_FALLBACK_FEATURES: readonly LicenseFeature[] = [
  'unlimited_projects',
  'host_domains',
  'remote_backups',
  'alerts',
  'cve_scanner',
  'db_migration_wizard',
  'db_admin_tools',
  'project_transfer',
  'cron_scripts',
  'remote_mcp_deploy',
  'multi_user_rbac',
];

export const ALL_LICENSE_FEATURES: readonly LicenseFeature[] = [...LICENSE_FEATURES];

export function hasFeature(state: Pick<EffectiveLicenseState, 'features'>, feature: LicenseFeature): boolean {
  return state.features.includes(feature);
}

export function brandingCapabilities(state: Pick<EffectiveLicenseState, 'features'>): {
  canEditNameAndColor: boolean;
  canWhiteLabel: boolean;
} {
  return {
    canEditNameAndColor: hasFeature(state, 'branding_basic') || hasFeature(state, 'white_label'),
    canWhiteLabel: hasFeature(state, 'white_label'),
  };
}

export function requiredTierForFeature(feature: LicenseFeature): 'pro' | 'business' {
  if (feature === 'white_label') return 'business';
  return 'pro';
}
