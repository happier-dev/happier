import tweetnacl from 'tweetnacl';

import type { AccountEncryptionCurrentnessResponse } from '../account/encryptionMode.js';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '../account/encryptionKeyFingerprintV1.js';
import {
  inspectPairingProvisioningPayload,
  claimPairingProvisioningResponse,
  sealPairingProvisioningResponse,
  type PairingProvisioningClaim,
  type RotatedTerminalProvisioningMaterial,
  type PairingProvisioningInspection,
  type TerminalProvisioningResponse,
} from './pairingProvisioning.js';

type StandardTerminalProvisioningMaterial = Exclude<TerminalProvisioningResponse, { type: 'restricted' }>;
export type TerminalProvisioningV2Response = TerminalProvisioningResponse;
export type TerminalProvisioningVariantV2 = TerminalProvisioningV2Response['type'];

export { TERMINAL_PROVISIONING_MAX_RESPONSE_BYTES } from './pairingProvisioning.js';

export function inspectTerminalProvisioningV3Payload(
  payload: Uint8Array,
  options: PairingProvisioningInspection | boolean = true,
) {
  return inspectPairingProvisioningPayload(payload, typeof options === 'boolean'
    ? { allowAccountSigningKeyPin: options }
    : { allowAccountSigningKeyPin: true, ...options });
}

type TerminalProvisioningV3Context = Readonly<{
  terminalEphemeralPublicKey: Uint8Array;
  pairingSecret: Uint8Array;
  createdAtMs: number;
  expiresAtMs: number;
}>;

function terminalProvisioningContext(params: TerminalProvisioningV3Context) {
  return {
    suite: 'terminal-v3',
    outOfBandSecret: params.pairingSecret,
    // The ephemeral public key also identifies the terminal auth request at the relay.
    recipientPublicKey: params.terminalEphemeralPublicKey,
    transcript: ['approver_to_terminal'],
    issuedAtMs: params.createdAtMs,
    expiresAtMs: params.expiresAtMs,
  } as const;
}

export function isTerminalProvisioningV3Payload(payload: Uint8Array): boolean {
  return inspectTerminalProvisioningV3Payload(payload) !== null;
}

/** Canonical account-mode policy for terminal and Home QR provisioning. */
export function resolveTerminalProvisioningVariantV2(input: Readonly<{
  encryptionMode: 'plain' | 'e2ee';
  rotatedBinding?: boolean;
}>): StandardTerminalProvisioningMaterial['type'] {
  if (input.encryptionMode === 'plain') return 'tokenOnly';
  return input.rotatedBinding ? 'rotatedContent' : 'dataKey';
}

/** Match local C2 custody and the public locator to the authenticated Home projection. */
export async function matchesRotatedTerminalProvisioningCurrentness(
  material: RotatedTerminalProvisioningMaterial,
  currentness: Partial<Pick<AccountEncryptionCurrentnessResponse, 'signingKeyFingerprint' | 'rotatedContentKeyFingerprint'>>,
): Promise<boolean> {
  const { recoveryLocator, contentRoot } = material;
  if (recoveryLocator.length !== 32 || contentRoot.length !== 32 || !currentness.rotatedContentKeyFingerprint
    || currentness.signingKeyFingerprint !== computeAccountEncryptionMigrateKeyFingerprintV1(recoveryLocator)) return false;
  const { deriveAccountXWingDraft11PublicKey } = await import('./xWingDraft11.js');
  return currentness.rotatedContentKeyFingerprint === computeAccountEncryptionMigrateKeyFingerprintV1(
    await deriveAccountXWingDraft11PublicKey(contentRoot),
  );
}

export function sealTerminalProvisioningV3Response(
  params: TerminalProvisioningV3Context & Readonly<{ randomBytes: (length: number) => Uint8Array }>,
  material: TerminalProvisioningV2Response,
): Uint8Array {
  return sealPairingProvisioningResponse(terminalProvisioningContext(params), material, params.randomBytes);
}

export function sealTerminalProvisioningV3Payload(params: TerminalProvisioningV3Context & Readonly<{
  contentPrivateKey: Uint8Array;
  contentRoot: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Uint8Array {
  return sealTerminalProvisioningV3Response(params, { type: 'dataKey', key: params.contentPrivateKey, contentRoot: params.contentRoot });
}

export function sealTerminalProvisioningV3TokenOnlyPayload(params: TerminalProvisioningV3Context & Readonly<{
  randomBytes: (length: number) => Uint8Array;
}>): Uint8Array {
  return sealTerminalProvisioningV3Response(params, { type: 'tokenOnly' });
}

type OpenTerminalProvisioningV3Params = TerminalProvisioningV3Context & Readonly<{
  payload: Uint8Array;
  recipientSecretKey: Uint8Array;
  nowMs: number;
}>;

type RestrictedTerminalProvisioningOptIn = Readonly<{ supportsRestrictedMachine: true }>;

export function claimTerminalProvisioningV3Response(
  params: OpenTerminalProvisioningV3Params & RestrictedTerminalProvisioningOptIn,
): PairingProvisioningClaim<TerminalProvisioningV2Response>;
export function claimTerminalProvisioningV3Response(
  params: OpenTerminalProvisioningV3Params,
): PairingProvisioningClaim<StandardTerminalProvisioningMaterial>;
export function claimTerminalProvisioningV3Response(
  params: OpenTerminalProvisioningV3Params & Partial<RestrictedTerminalProvisioningOptIn>,
): PairingProvisioningClaim<TerminalProvisioningV2Response> {
  // Check that the local pending keypair matches the request being claimed.
  if (params.recipientSecretKey.length !== tweetnacl.box.secretKeyLength) return { ok: false, reason: 'wrong_pairing_transcript' };
  const { publicKey } = tweetnacl.box.keyPair.fromSecretKey(params.recipientSecretKey);
  if (params.terminalEphemeralPublicKey.length !== publicKey.length || !tweetnacl.verify(publicKey, params.terminalEphemeralPublicKey)) {
    return { ok: false, reason: 'wrong_pairing_transcript' };
  }
  return claimPairingProvisioningResponse(
    terminalProvisioningContext(params), params.payload, params.nowMs, params.supportsRestrictedMachine === true,
  );
}

export function openTerminalProvisioningV3Response(
  params: OpenTerminalProvisioningV3Params & RestrictedTerminalProvisioningOptIn,
): TerminalProvisioningV2Response | null;
export function openTerminalProvisioningV3Response(
  params: OpenTerminalProvisioningV3Params,
): StandardTerminalProvisioningMaterial | null;
export function openTerminalProvisioningV3Response(
  params: OpenTerminalProvisioningV3Params & Partial<RestrictedTerminalProvisioningOptIn>,
): TerminalProvisioningV2Response | null {
  const claim = params.supportsRestrictedMachine === true
    ? claimTerminalProvisioningV3Response({ ...params, supportsRestrictedMachine: true })
    : claimTerminalProvisioningV3Response(params);
  return claim.ok ? claim.material : null;
}

export function openTerminalProvisioningV3Payload(params: OpenTerminalProvisioningV3Params): Uint8Array | null {
  const opened = openTerminalProvisioningV3Response(params);
  return opened?.type === 'dataKey' ? opened.key : null;
}
