import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import tweetnacl from 'tweetnacl';

import {
  ACCOUNT_DIRECTORY_MAX_LABEL_UTF8_BYTES,
  HomeConnectionDescriptorV1Schema,
  type HomeConnectionDescriptorV1,
} from '../auth/accountDirectory.js';
import { decodeBase64, encodeBase64 } from './base64.js';
import { BOX_BUNDLE_PUBLIC_KEY_BYTES } from './boxBundleFormat.js';
import { isValidBoxBundlePublicKey } from './boxPublicKeyValidation.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from './encryptedDataKeyEnvelopeFormatV1.js';
import { createHomeEnrollmentTokenRecipient, readHomeEnrollmentTokenRecipient, type HomeEnrollmentTokenRecipientProfile } from './homeEnrollmentTokenRecipient.js';
import { encodeCanonicalLengthDelimited } from './canonicalDigest.js';

import {
  claimPairingProvisioningResponse,
  sealPairingProvisioningResponse,
  type HomeQrProvisioningMaterial,
  type PairingProvisioningClaim,
  PAIRING_CONTENT_RELINK_REQUIRED,
} from './pairingProvisioning.js';

/**
 * Single canonical owner of the Home QR V2 invite payload, rendezvous/binding
 * derivations, and binding proof (lane-05 §6.2, A6 known-target amendment).
 *
 * One random 32-byte QR-only secret is domain separated into:
 *   rendezvousSecret = HMAC-SHA256(qrSecret, "happier/qr/rendezvous/v2")
 *   bindingKey       = HMAC-SHA256(qrSecret, "happier/qr/binding/v2")
 *
 * The relay sees only the SHA-256 verifier of the rendezvous secret; it never
 * receives the raw secret or the binding key, so it cannot derive the binding
 * proof. The compact base64url invite encoding is implemented exactly once here;
 * consumers must not hand-roll it.
 *
 * A6: every invite carries a strict display direction,
 * `trusted_home_displays | requester_displays`, and the direction is
 * part of the canonical HMAC binding input. For requester-displayed invites the
 * requester is a credentialless but known-target client: it generates the
 * CSPRNG pair-ID candidate, QR secret, ephemeral box keypair, and bounded exact
 * expiry, and the enrolled scanner authenticates the existing pairing-start
 * route with that proposed tuple. The direction itself is never a server-side
 * decision; it is enforced by verifying the direction-bound proof.
 */

export const HOME_QR_RENDEZVOUS_DOMAIN_V2 = 'happier/qr/rendezvous/v2' as const;
export const HOME_QR_BINDING_DOMAIN_V2 = 'happier/qr/binding/v2' as const;

export const HOME_QR_SECRET_V2_BYTES = 32;
export const HOME_QR_REQUESTER_PUBLIC_KEY_V2_BYTES = BOX_BUNDLE_PUBLIC_KEY_BYTES;
/** A compact commitment carries the exact requester key in the displayed QR. */
const HOME_QR_REQUESTER_IDENTITY_BYTES = 32;
/** Bounded invite lifetime; matches the existing pairing policy TTL clamp maximum (600s). */
export const HOME_QR_INVITE_V2_MAX_TTL_MS = 600_000;
/** Default pairing window, aligned with the Home pairing policy's production default. */
const HOME_QR_INVITE_V2_DEFAULT_TTL_MS = 120_000;
/** Narrow clock tolerance for an invite issued slightly in the future. */
export const HOME_QR_INVITE_V2_MAX_FUTURE_ISSUANCE_SKEW_MS = 30_000;
/** Bounded opaque payload budget for QR/deep-link carriers. */
export const HOME_QR_INVITE_V2_MAX_PAYLOAD_UTF8_BYTES = 16 * 1024;

const HOME_QR_BINDING_PROTOCOL_VERSION_V2 = 'v2';
const HOME_QR_BINDING_INTENT_V2 = 'home_device';

/** Strict display direction; the value is required and bound into the HMAC input. */
export const HOME_QR_CONSUME_INTENTS = ['reject', 'cancel', PAIRING_CONTENT_RELINK_REQUIRED] as const;
export type HomeQrConsumeIntent = typeof HOME_QR_CONSUME_INTENTS[number];

export const HOME_QR_INVITE_DIRECTIONS_V2 = ['trusted_home_displays', 'requester_displays'] as const;
export type HomeQrInviteDirectionV2 = (typeof HOME_QR_INVITE_DIRECTIONS_V2)[number];

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

const HomeQrInviteV2CommonShape = {
  v: z.literal(2),
  intent: z.literal('home_device'),
  pairId: z.string().check(z.minLength(1), z.maxLength(128), z.superRefine((value, context) => {
    if (UTF8_ENCODER.encode(value).byteLength > 128) {
      context.addIssue({ code: "custom", message: 'Pair ID exceeds its UTF-8 byte limit' });
    }
  })),
  home: HomeConnectionDescriptorV1Schema,
  qrSecretBase64Url: z.string().check(z.regex(/^[A-Za-z0-9_-]+$/u), z.maxLength(64)),
  issuedAtMs: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  expiresAtMs: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  requestedDeviceLabel: z.optional(z.string().check(z.minLength(1), z.superRefine((value, context) => {
    if (UTF8_ENCODER.encode(value).byteLength > ACCOUNT_DIRECTORY_MAX_LABEL_UTF8_BYTES) {
      context.addIssue({ code: "custom", message: 'Requested device label exceeds its UTF-8 byte limit' });
    }
  }))),
} as const;

const HomeQrRequesterIdentityBase64UrlV2Schema = lazyZodSchema(() => z.string().check(z.regex(/^[A-Za-z0-9_-]+$/u), z.maxLength(64), z.superRefine((value, context) => {
    try {
      const identity = decodeBase64(value, 'base64url');
      if (identity.length !== HOME_QR_REQUESTER_IDENTITY_BYTES) {
        context.addIssue({ code: "custom", message: 'Requester identity must be 32 bytes' });
      } else if (encodeBase64(identity, 'base64url') !== value) {
        context.addIssue({ code: "custom", message: 'Requester identity must be canonical base64url' });
      }
    } catch {
      context.addIssue({ code: "custom", message: 'Invalid requester identity' });
    }
  })));

export const HomeQrInviteV2Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    ...HomeQrInviteV2CommonShape,
    direction: z.literal('trusted_home_displays'),
  }),
  z.strictObject({
    ...HomeQrInviteV2CommonShape,
    direction: z.literal('requester_displays'),
    requesterKeyCommitmentBase64Url: HomeQrRequesterIdentityBase64UrlV2Schema,
  }),
  z.strictObject({
    ...HomeQrInviteV2CommonShape,
    direction: z.literal('requester_displays'),
    requesterPublicKeyBase64Url: HomeQrRequesterIdentityBase64UrlV2Schema,
  }),
]).check(z.superRefine((value, context) => {
  try {
    const secretBytes = decodeBase64(value.qrSecretBase64Url, 'base64url');
    if (secretBytes.length !== HOME_QR_SECRET_V2_BYTES) {
      context.addIssue({ code: "custom", message: 'QR secret must be 32 bytes' });
    } else if (encodeBase64(secretBytes, 'base64url') !== value.qrSecretBase64Url) {
      context.addIssue({ code: "custom", message: 'QR secret must be canonical base64url' });
    }
  } catch {
    context.addIssue({ code: "custom", message: 'Invalid QR secret' });
  }
  if (value.expiresAtMs <= value.issuedAtMs) {
    context.addIssue({ code: "custom", message: 'Invalid invite expiry' });
  } else if (value.expiresAtMs - value.issuedAtMs > HOME_QR_INVITE_V2_MAX_TTL_MS) {
    context.addIssue({ code: "custom", message: 'Invite TTL exceeds the pairing maximum' });
  }
})));
export type HomeQrInviteV2 = z.infer<typeof HomeQrInviteV2Schema>;

export type HomeQrBindingContextV2 = Readonly<{
  direction: HomeQrInviteDirectionV2;
  pairId: string;
  homeServerIdentityId: string;
  requesterPublicKey: Uint8Array;
  expiresAtMs: number;
}>;

export type HomeQrBindingParamsV2 = Readonly<HomeQrBindingContextV2 & {
  qrSecret: Uint8Array;
}>;

export type HomeQrProvisioningContextV2 = Readonly<HomeQrBindingParamsV2 & {
  issuedAtMs: number;
}>;

function homeQrProvisioningContext(context: HomeQrProvisioningContextV2) {
  return {
    suite: 'home-qr-v2',
    outOfBandSecret: context.qrSecret,
    // Retain the hardened OOB profile's X25519 recipient. The independent
    // QR binding proof covers the complete requester key before approval.
    recipientPublicKey: context.requesterPublicKey.subarray(-BOX_BUNDLE_PUBLIC_KEY_BYTES),
    transcript: [context.direction, context.pairId, context.homeServerIdentityId],
    issuedAtMs: context.issuedAtMs,
    expiresAtMs: context.expiresAtMs,
  } as const;
}

export function sealHomeQrProvisioningResponseV2(
  context: HomeQrProvisioningContextV2,
  material: HomeQrProvisioningMaterial,
  randomBytes: (length: number) => Uint8Array,
): Uint8Array {
  assertHomeQrBindingContextV2(context);
  return sealPairingProvisioningResponse(homeQrProvisioningContext(context), material, randomBytes);
}

export function claimHomeQrProvisioningResponseV2(
  context: HomeQrProvisioningContextV2,
  payload: Uint8Array,
  nowMs: number,
): PairingProvisioningClaim<HomeQrProvisioningMaterial> {
  if (!HOME_QR_INVITE_DIRECTIONS_V2.includes(context.direction)) return { ok: false, reason: 'wrong_pairing_transcript' };
  return claimPairingProvisioningResponse(homeQrProvisioningContext(context), payload, nowMs);
}

export function openHomeQrProvisioningResponseV2(
  context: HomeQrProvisioningContextV2,
  payload: Uint8Array,
  nowMs: number,
): HomeQrProvisioningMaterial | null {
  const claim = claimHomeQrProvisioningResponseV2(context, payload, nowMs);
  return claim.ok ? claim.material : null;
}

const CanonicalHomeQrPairingExpiryV2Schema = lazyZodSchema(() => z.string().check(z.superRefine((value, context) => {
  const timestamp = Date.parse(value);
  if (!Number.isSafeInteger(timestamp) || new Date(timestamp).toISOString() !== value) {
    context.addIssue({ code: "custom", message: 'Pairing expiry must be a canonical ISO timestamp' });
  }
})));

const CanonicalHomeQrRequesterPublicKeyV2Schema = lazyZodSchema(() => z.string().check(z.refine(
  (value) => readHomeEnrollmentTokenRecipient(value) !== null,
  'Expected a canonical Home enrollment recipient key',
)));

const CanonicalHomeQrBindingProofV2Schema = lazyZodSchema(() => z.string().check(z.superRefine((value, context) => {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) {
    context.addIssue({ code: "custom", message: 'Invalid binding proof' });
    return;
  }
  try {
    const bytes = decodeBase64(value, 'base64url');
    if (bytes.length !== 32 || encodeBase64(bytes, 'base64url') !== value) {
      context.addIssue({ code: "custom", message: 'Binding proof must be canonical base64url for 32 bytes' });
    }
  } catch {
    context.addIssue({ code: "custom", message: 'Invalid binding proof' });
  }
})));

const HomeQrPairingStatusPairIdV2Schema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(128), z.superRefine((value, context) => {
  if (UTF8_ENCODER.encode(value).byteLength > 128) {
    context.addIssue({ code: "custom", message: 'Pair ID exceeds its UTF-8 byte limit' });
  }
})));

export const HomeQrPairingStatusV2Schema = lazyZodSchema(() => z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('pending'),
    pairId: HomeQrPairingStatusPairIdV2Schema,
    expiresAt: CanonicalHomeQrPairingExpiryV2Schema,
  }),
  z.strictObject({
    state: z.literal('requested'),
    pairId: HomeQrPairingStatusPairIdV2Schema,
    expiresAt: CanonicalHomeQrPairingExpiryV2Schema,
    requestedPublicKey: CanonicalHomeQrRequesterPublicKeyV2Schema,
    requestedDeviceLabel: z.nullable(z.string().check(z.maxLength(256))),
    bindingProof: CanonicalHomeQrBindingProofV2Schema,
    homeServerIdentityId: z.string().check(z.minLength(1), z.maxLength(256)),
  }),
]));
export type HomeQrPairingStatusV2 = z.infer<typeof HomeQrPairingStatusV2Schema>;

/** Strict normalizer for the existing direct-Home pairing status response. */
export function parseHomeQrPairingStatusV2(value: unknown): HomeQrPairingStatusV2 | null {
  const parsed = HomeQrPairingStatusV2Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function assertQrSecretV2(qrSecret: Uint8Array): void {
  if (qrSecret.length !== HOME_QR_SECRET_V2_BYTES) throw new Error('QR secret must be 32 bytes');
}

function assertHomeQrBindingContextV2(context: HomeQrBindingContextV2): void {
  if (!HOME_QR_INVITE_DIRECTIONS_V2.includes(context.direction)) {
    throw new Error('Invalid Home QR invite direction');
  }
  if (context.requesterPublicKey.length !== XWING_DRAFT11_PUBLIC_KEY_BYTES
      && !isValidBoxBundlePublicKey(context.requesterPublicKey)) {
    throw new Error('Invalid Home QR requester public key');
  }
  if (!Number.isSafeInteger(context.expiresAtMs) || context.expiresAtMs < 0) {
    throw new Error('Invalid invite expiry timestamp');
  }
}

/**
 * Canonical binding input, length-delimited in this exact conceptual order:
 * protocol version, intent, display direction, pairId, target
 * homeServerIdentityId, exact requester public key,
 * expiresAtMs.
 */
export function createHomeQrBindingInputV2(context: HomeQrBindingContextV2): Uint8Array {
  assertHomeQrBindingContextV2(context);
  return encodeCanonicalLengthDelimited([
    HOME_QR_BINDING_PROTOCOL_VERSION_V2,
    HOME_QR_BINDING_INTENT_V2,
    context.direction,
    context.pairId,
    context.homeServerIdentityId,
    context.requesterPublicKey,
    String(context.expiresAtMs),
  ]);
}

export function deriveHomeQrRendezvousSecretV2(qrSecret: Uint8Array): Uint8Array {
  assertQrSecretV2(qrSecret);
  return hmac(sha256, qrSecret, UTF8_ENCODER.encode(HOME_QR_RENDEZVOUS_DOMAIN_V2));
}

export function deriveHomeQrBindingKeyV2(qrSecret: Uint8Array): Uint8Array {
  assertQrSecretV2(qrSecret);
  return hmac(sha256, qrSecret, UTF8_ENCODER.encode(HOME_QR_BINDING_DOMAIN_V2));
}

/**
 * Verifier handed to the relay for the pending pairing row: a plain SHA-256
 * of the high-entropy rendezvous secret. The relay can match the row without
 * learning the secret and can never derive the binding key from it.
 */
export function deriveHomeQrRendezvousVerifierV2(qrSecret: Uint8Array): Uint8Array {
  return sha256(deriveHomeQrRendezvousSecretV2(qrSecret));
}

function equalBytesConstantTime(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index]! ^ right[index]!;
  }
  return difference === 0;
}

/** Verifies the already-derived rendezvous secret sent by the joining client. */
export function verifyHomeQrRendezvousSecretV2(
  rendezvousSecret: Uint8Array,
  verifier: Uint8Array,
): boolean {
  if (rendezvousSecret.length !== HOME_QR_SECRET_V2_BYTES || verifier.length !== HOME_QR_SECRET_V2_BYTES) {
    return false;
  }
  return equalBytesConstantTime(sha256(rendezvousSecret), verifier);
}

function computeHomeQrBindingProofBytesV2(params: HomeQrBindingParamsV2): Uint8Array {
  assertQrSecretV2(params.qrSecret);
  return hmac(sha256, deriveHomeQrBindingKeyV2(params.qrSecret), createHomeQrBindingInputV2(params));
}

/** Canonical base64url binding proof over the canonical binding input. */
export function computeHomeQrBindingProofV2(params: HomeQrBindingParamsV2): string {
  return encodeBase64(computeHomeQrBindingProofBytesV2(params), 'base64url');
}

/** Constant-time verification; rejects noncanonical or wrong-length proof encodings. */
export function verifyHomeQrBindingProofV2(params: HomeQrBindingParamsV2, proofBase64Url: string): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(proofBase64Url)) return false;
  try {
    const proofBytes = decodeBase64(proofBase64Url, 'base64url');
    if (proofBytes.length !== 32) return false;
    if (encodeBase64(proofBytes, 'base64url') !== proofBase64Url) return false;
    return equalBytesConstantTime(proofBytes, computeHomeQrBindingProofBytesV2(params));
  } catch {
    return false;
  }
}

/**
 * Client-neutral trusted-device admission for a requested pairing status.
 * Returns the exact requester key only after the wire, identity, expiry, optional
 * expected requester, and QR-secret-bound proof all agree.
 */
export function verifyHomeQrRequesterProofV2(input: Readonly<Omit<HomeQrBindingParamsV2, 'requesterPublicKey'> & {
  issuedAtMs: number;
  nowMs: number;
  status: Extract<HomeQrPairingStatusV2, { state: 'requested' }>;
  expectedRequesterKeyCommitment?: Uint8Array;
  expectedRequesterPublicKey?: Uint8Array;
}>): Uint8Array | null {
  const parsedStatus = HomeQrPairingStatusV2Schema.safeParse(input.status);
  if (!parsedStatus.success || parsedStatus.data.state !== 'requested') return null;
  if (!Number.isSafeInteger(input.issuedAtMs) || !Number.isSafeInteger(input.nowMs)) return null;
  // A code the requester displays carries that device's clock; its scanner already admitted the same difference.
  const issuanceSkewMs = input.direction === 'requester_displays' ? HOME_QR_INVITE_V2_MAX_FUTURE_ISSUANCE_SKEW_MS : 0;
  if (input.nowMs + issuanceSkewMs < input.issuedAtMs || input.nowMs >= input.expiresAtMs) return null;
  if (
    parsedStatus.data.pairId !== input.pairId
    || parsedStatus.data.homeServerIdentityId !== input.homeServerIdentityId
    || Date.parse(parsedStatus.data.expiresAt) !== input.expiresAtMs
  ) return null;

  const requesterPublicKey = decodeBase64(parsedStatus.data.requestedPublicKey, 'base64');
  if (input.expectedRequesterKeyCommitment !== undefined) {
    if (requesterPublicKey.length !== XWING_DRAFT11_PUBLIC_KEY_BYTES
      || !equalBytesConstantTime(sha256(requesterPublicKey), input.expectedRequesterKeyCommitment)) return null;
  }
  if (input.expectedRequesterPublicKey !== undefined
    && !equalBytesConstantTime(requesterPublicKey, input.expectedRequesterPublicKey)) return null;
  return verifyHomeQrBindingProofV2({
    direction: input.direction,
    qrSecret: input.qrSecret,
    pairId: input.pairId,
    homeServerIdentityId: input.homeServerIdentityId,
    requesterPublicKey,
    expiresAtMs: input.expiresAtMs,
  }, parsedStatus.data.bindingProof)
    ? requesterPublicKey
    : null;
}

/** Constant-time verifier check against a stored relay verifier. */
export function verifyHomeQrRendezvousVerifierV2(qrSecret: Uint8Array, verifier: Uint8Array): boolean {
  try {
    return verifyHomeQrRendezvousSecretV2(deriveHomeQrRendezvousSecretV2(qrSecret), verifier);
  } catch {
    return false;
  }
}

// The v2 link implies the invite version, intent and descriptor version. Within
// the payload, one byte selects the display direction and requester identity
// kind, followed by the raw secret, optional raw identity, and JSON metadata.
const HOME_QR_INVITE_FORWARD = 0;
const HOME_QR_INVITE_REVERSE_PUBLIC_KEY = 1;
const HOME_QR_INVITE_REVERSE_COMMITMENT = 2;

/**
 * Canonical, lossless invite encoding. Only the outer payload uses base64url.
 * A new invite or descriptor field must be added to this array and its reader:
 * the writer would otherwise leave it out silently.
 */
export function encodeHomeQrInviteV2Payload(invite: HomeQrInviteV2): string {
  return encodeValidatedHomeQrInviteV2Payload(HomeQrInviteV2Schema.parse(invite));
}

function encodeValidatedHomeQrInviteV2Payload(invite: HomeQrInviteV2): string {
  const { home } = invite;
  const endpoints = home.endpoints.map((endpoint) => endpoint.kind === 'https'
    ? (endpoint.url === home.canonicalServerUrl ? null : endpoint.url)
    : [endpoint.endpointId, endpoint.relayUrls ?? null, endpoint.directAddresses ?? null]);
  const { machineRelayUrls } = home;
  const sharedRelayEndpointIndex = machineRelayUrls === undefined ? -1 : home.endpoints.findIndex((endpoint) =>
    endpoint.kind === 'iroh' && endpoint.relayUrls?.length === machineRelayUrls.length
    && endpoint.relayUrls.every((url, index) => url === machineRelayUrls[index]));
  const metadata = UTF8_ENCODER.encode(JSON.stringify([
    invite.pairId, invite.issuedAtMs, invite.expiresAtMs, invite.requestedDeviceLabel ?? null,
    home.homeServerIdentityId, home.canonicalServerUrl, home.revision, endpoints,
    sharedRelayEndpointIndex >= 0 ? sharedRelayEndpointIndex : machineRelayUrls ?? null,
  ]));
  const kind = invite.direction === 'trusted_home_displays' ? HOME_QR_INVITE_FORWARD
    : 'requesterPublicKeyBase64Url' in invite ? HOME_QR_INVITE_REVERSE_PUBLIC_KEY : HOME_QR_INVITE_REVERSE_COMMITMENT;
  const requester = invite.direction === 'requester_displays'
    ? decodeBase64('requesterPublicKeyBase64Url' in invite ? invite.requesterPublicKeyBase64Url : invite.requesterKeyCommitmentBase64Url, 'base64url')
    : undefined;
  const metadataOffset = 1 + HOME_QR_SECRET_V2_BYTES + (requester?.length ?? 0);
  const byteLength = metadataOffset + metadata.length;
  if (byteLength > HOME_QR_INVITE_V2_MAX_PAYLOAD_UTF8_BYTES) {
    throw new Error('Home QR invite payload exceeds its size limit');
  }
  const bytes = new Uint8Array(byteLength);
  bytes[0] = kind;
  bytes.set(decodeBase64(invite.qrSecretBase64Url, 'base64url'), 1);
  if (requester) bytes.set(requester, 1 + HOME_QR_SECRET_V2_BYTES);
  bytes.set(metadata, metadataOffset);
  return encodeBase64(bytes, 'base64url');
}

function decodeHomeQrInviteV2Bytes(bytes: Uint8Array): unknown {
  const kind = bytes[0];
  if (kind !== HOME_QR_INVITE_FORWARD && kind !== HOME_QR_INVITE_REVERSE_PUBLIC_KEY && kind !== HOME_QR_INVITE_REVERSE_COMMITMENT) return null;
  const secretEnd = 1 + HOME_QR_SECRET_V2_BYTES;
  const metadataOffset = kind === HOME_QR_INVITE_FORWARD ? secretEnd : secretEnd + HOME_QR_REQUESTER_IDENTITY_BYTES;
  if (bytes.length <= metadataOffset) return null;
  const metadata: unknown = JSON.parse(UTF8_DECODER.decode(bytes.subarray(metadataOffset)));
  if (!Array.isArray(metadata)) return null;
  const [pairId, issuedAtMs, expiresAtMs, label, homeServerIdentityId, canonicalServerUrl, revision, endpointValues, machineRelays] = metadata;
  if (!Array.isArray(endpointValues)) return null;
  const endpoints = endpointValues.map((endpoint: unknown) => {
    if (!Array.isArray(endpoint)) return { kind: 'https' as const, url: endpoint === null ? canonicalServerUrl : endpoint };
    const [endpointId, relayUrls, directAddresses] = endpoint;
    return {
      kind: 'iroh' as const, endpointId,
      ...(relayUrls === null ? {} : { relayUrls }),
      ...(directAddresses === null ? {} : { directAddresses }),
    };
  });
  let machineRelayUrls: unknown = machineRelays ?? undefined;
  if (typeof machineRelays === 'number') {
    const relayEndpoint = endpoints[machineRelays];
    machineRelayUrls = relayEndpoint?.kind === 'iroh' ? relayEndpoint.relayUrls : undefined;
  }
  const requester = kind === HOME_QR_INVITE_FORWARD ? {} : {
    [kind === HOME_QR_INVITE_REVERSE_PUBLIC_KEY ? 'requesterPublicKeyBase64Url' : 'requesterKeyCommitmentBase64Url']:
      encodeBase64(bytes.subarray(secretEnd, metadataOffset), 'base64url'),
  };
  return {
    v: 2, intent: 'home_device',
    direction: kind === HOME_QR_INVITE_FORWARD ? 'trusted_home_displays' : 'requester_displays',
    pairId, issuedAtMs, expiresAtMs,
    qrSecretBase64Url: encodeBase64(bytes.subarray(1, secretEnd), 'base64url'),
    ...requester,
    ...(label === null ? {} : { requestedDeviceLabel: label }),
    home: {
      v: 1, homeServerIdentityId, canonicalServerUrl, revision, endpoints,
      ...(machineRelayUrls === undefined ? {} : { machineRelayUrls }),
    },
  };
}

/**
 * Strict opaque-payload parse for happier:// link consumers. Rejects
 * noncanonical base64url, noncanonical JSON byte forms, unknown/missing/
 * invalid fields, oversized payloads, and non-fresh invites. Returns null on
 * every failure; never throws, never logs payload contents.
 */
export function parseHomeQrInviteV2Payload(
  payload: string,
  options: Readonly<{ nowMs: number }>,
): HomeQrInviteV2 | null {
  const inspection = inspectHomeQrInviteV2Payload(payload, options);
  return inspection?.kind === 'valid' ? inspection.invite : null;
}

/** Expired payloads are recognized for recovery presentation without exposing pairing material. */
export function inspectHomeQrInviteV2Payload(
  payload: string,
  options: Readonly<{ nowMs: number }>,
): Readonly<{ kind: 'valid'; invite: HomeQrInviteV2 }>
  | Readonly<{ kind: 'expired'; homeServerIdentityId: string; direction: HomeQrInviteDirectionV2 }>
  | null {
  if (payload.length > Math.ceil(HOME_QR_INVITE_V2_MAX_PAYLOAD_UTF8_BYTES / 3) * 4) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(payload)) return null;
  let parsed: ReturnType<typeof HomeQrInviteV2Schema.safeParse>;
  try {
    const bytes = decodeBase64(payload, 'base64url');
    if (bytes.byteLength > HOME_QR_INVITE_V2_MAX_PAYLOAD_UTF8_BYTES) return null;
    parsed = HomeQrInviteV2Schema.safeParse(decodeHomeQrInviteV2Bytes(bytes));
    if (!parsed.success) return null;
    // Reject noncanonical base64url, metadata, or references (including tuples
    // whose missing or extra entries would otherwise normalize away).
    if (encodeValidatedHomeQrInviteV2Payload(parsed.data) !== payload) return null;
  } catch {
    return null;
  }

  const { nowMs } = options;
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) return null;
  if (parsed.data.issuedAtMs > nowMs + HOME_QR_INVITE_V2_MAX_FUTURE_ISSUANCE_SKEW_MS) return null;
  if (nowMs > parsed.data.expiresAtMs) {
    return { kind: 'expired', homeServerIdentityId: parsed.data.home.homeServerIdentityId, direction: parsed.data.direction };
  }
  return { kind: 'valid', invite: parsed.data };
}

export type HomeQrReverseInviteV2Material = Readonly<{
  invite: Extract<HomeQrInviteV2, { direction: 'requester_displays' }>;
  qrSecret: Uint8Array;
  requesterPublicKey: Uint8Array;
  requesterSecretKey: Uint8Array;
}>;

/**
 * A6 requester-displayed invite material: the credentialless but known-target
 * requester owns one CSPRNG pair-ID candidate, one 32-byte QR secret, one
 * ephemeral requester keypair, and the bounded exact invite window. The
 * descriptor must already be verified by the caller; the returned invite is
 * encoded canonically through `encodeHomeQrInviteV2Payload` and the pairing is
 * started by the enrolled scanner with the proposed (pairId, verifier, exact
 * expiry) tuple — the server never rewrites the expiry.
 */
export async function createHomeQrReverseInviteV2(input: Readonly<{
  home: HomeConnectionDescriptorV1;
  recipientProfile: HomeEnrollmentTokenRecipientProfile;
  nowMs: number;
  ttlMs?: number;
  requestedDeviceLabel?: string;
  randomBytes?: (length: number) => Uint8Array;
}>): Promise<HomeQrReverseInviteV2Material> {
  const { nowMs, randomBytes = tweetnacl.randomBytes } = input;
  const ttlMs = input.ttlMs ?? HOME_QR_INVITE_V2_DEFAULT_TTL_MS;
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new Error('Invalid issuance timestamp');
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > HOME_QR_INVITE_V2_MAX_TTL_MS) {
    throw new Error('Invite TTL exceeds the pairing maximum');
  }
  const qrSecret = randomBytes(HOME_QR_SECRET_V2_BYTES);
  const keyPair = await createHomeEnrollmentTokenRecipient(input.recipientProfile, randomBytes);
  const invite: HomeQrReverseInviteV2Material['invite'] = {
    v: 2,
    intent: 'home_device',
    direction: 'requester_displays',
    ...(input.recipientProfile === 'xwing-other'
      ? { requesterKeyCommitmentBase64Url: encodeBase64(sha256(keyPair.publicKey), 'base64url') }
      : { requesterPublicKeyBase64Url: encodeBase64(keyPair.publicKey, 'base64url') }),
    pairId: encodeBase64(randomBytes(HOME_QR_SECRET_V2_BYTES), 'base64url'),
    home: input.home,
    qrSecretBase64Url: encodeBase64(qrSecret, 'base64url'),
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs,
    ...(input.requestedDeviceLabel === undefined ? {} : { requestedDeviceLabel: input.requestedDeviceLabel }),
  };
  return {
    invite,
    qrSecret,
    requesterPublicKey: new Uint8Array(keyPair.publicKey),
    requesterSecretKey: new Uint8Array(keyPair.secretKey),
  };
}
