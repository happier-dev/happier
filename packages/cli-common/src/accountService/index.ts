import { OpenedAccountDirectoryHomeEntryV1Schema, type OpenedAccountDirectoryHomeEntryV1 } from '@happier-dev/protocol/auth/openedAccountDirectoryHome';
import { normalizeAccountServiceEndpoint } from '@happier-dev/protocol/auth/accountServiceEndpoint';
import type { HomeSignInServicePolicyV1 } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import {
  ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES,
  createHomeCredentialDestinationDigestV1,
  createHomeCredentialDestinationV1,
  getHomeLoginAdmissionId,
  HomeLoginCredentialPayloadV1Schema,
  isHomeCredentialDestinationAllowedV1,
  type AccountDirectoryMeResponseV1,
  type HomeConnectionDescriptorV1,
  type HomeCredentialDestinationSelectionV1,
  type HomeLoginAssertionV1,
  type HomeLoginRedemptionResultV1,
} from '@happier-dev/protocol/auth/accountDirectory';
import {
  decodeHomeEnrollmentTokenOtherEnvelope,
  openHomeEnrollmentTokenOther,
  type HomeEnrollmentTokenAdmission,
} from '@happier-dev/protocol/crypto/homeEnrollmentTokenOther';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openBoxBundleWithSecretKey } from '@happier-dev/protocol/crypto/boxBundle';
import type { XWingBoxOpener } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { readHomeEnrollmentTokenRecipient } from '@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient';
import { matchesObservedHomeCredentialDestination, type HomeTargetInput } from '../homeTarget/homeTarget.js';
import { CredentialRequestRedirectError } from '../homeTarget/credentialRequestRedirectPolicy.js';

export type EffectiveSignInService =
  | Readonly<{ kind: 'not_offered' }>
  | Readonly<{ kind: 'self'; target: HomeTargetInput }>
  | Readonly<{
      kind: 'external' | 'no_target_default';
      endpoint: string;
      expectedServerIdentityId?: string;
    }>;

export function resolveEffectiveSignInService(input: Readonly<{
  targetContext:
    | Readonly<{ kind: 'home'; target: HomeTargetInput; policy?: HomeSignInServicePolicyV1; selfEndpoint?: string }>
    | Readonly<{ kind: 'none' }>;
  deviceSelection?: Readonly<{ endpoint: string; expectedServerIdentityId?: string }>;
  builtInNoTargetDefault?: Readonly<{ endpoint: string; expectedServerIdentityId?: string }>;
}>): EffectiveSignInService {
  if (input.targetContext.kind === 'home') {
    const policy = input.targetContext.policy;
    if (!policy || policy.mode === 'disabled') return { kind: 'not_offered' };
    if (policy.mode === 'self') {
      return input.targetContext.selfEndpoint && !normalizeAccountServiceEndpoint(input.targetContext.selfEndpoint)
        ? { kind: 'not_offered' }
        : { kind: 'self', target: input.targetContext.target };
    }
    return {
      kind: 'external',
      endpoint: policy.endpoint,
      ...(policy.expectedServerIdentityId
        ? { expectedServerIdentityId: policy.expectedServerIdentityId }
        : {}),
    };
  }
  const selected = input.deviceSelection ?? input.builtInNoTargetDefault;
  if (!selected) return { kind: 'not_offered' };
  return {
    kind: 'no_target_default',
    endpoint: selected.endpoint,
    ...(selected.expectedServerIdentityId
      ? { expectedServerIdentityId: selected.expectedServerIdentityId }
      : {}),
  };
}

export type AccountServiceRequestedAuthenticationMethod =
  | Readonly<{ kind: 'key' }>
  | Readonly<{ kind: 'oauth'; providerId?: string | null }>;

export type AccountServiceAdvertisedAuthenticationMethods = Readonly<{
  keyLoginAvailable: boolean;
  oauthProviderIds: readonly string[];
}>;

export type AccountServiceAuthenticationMethodSelection =
  | Readonly<{ kind: 'selected'; method: Readonly<{ kind: 'key' } | { kind: 'oauth'; providerId: string }> }>
  | Readonly<{
      kind: 'requested_method_unavailable';
      requestedMethod: AccountServiceRequestedAuthenticationMethod;
    }>
  | Readonly<{ kind: 'no_authentication_method' }>;

function normalizeProviderId(value: string | null | undefined): string | null {
  const normalized = value?.trim().toLowerCase() ?? '';
  return normalized || null;
}

/** Selects only from the exact methods advertised by the chosen Account Service. */
export function selectAccountServiceAuthenticationMethod(input: Readonly<{
  advertised: AccountServiceAdvertisedAuthenticationMethods;
  requested?: AccountServiceRequestedAuthenticationMethod;
}>): AccountServiceAuthenticationMethodSelection {
  const oauthProviderIds = [...new Set(input.advertised.oauthProviderIds
    .map(normalizeProviderId)
    .filter((providerId): providerId is string => providerId !== null))];
  const requested = input.requested;
  if (requested?.kind === 'key') {
    return input.advertised.keyLoginAvailable
      ? { kind: 'selected', method: { kind: 'key' } }
      : { kind: 'requested_method_unavailable', requestedMethod: requested };
  }
  if (requested?.kind === 'oauth') {
    const providerId = normalizeProviderId(requested.providerId);
    const selectedProviderId = providerId ?? oauthProviderIds[0] ?? null;
    return selectedProviderId && oauthProviderIds.includes(selectedProviderId)
      ? { kind: 'selected', method: { kind: 'oauth', providerId: selectedProviderId } }
      : { kind: 'requested_method_unavailable', requestedMethod: requested };
  }
  if (oauthProviderIds[0]) {
    return { kind: 'selected', method: { kind: 'oauth', providerId: oauthProviderIds[0] } };
  }
  if (input.advertised.keyLoginAvailable) {
    return { kind: 'selected', method: { kind: 'key' } };
  }
  return { kind: 'no_authentication_method' };
}

export type AccountServiceDirectoryProjection = Readonly<{
  homes: readonly OpenedAccountDirectoryHomeEntryV1[];
  preferredHomeServerIdentityId: string | null;
}>;

export type AccountContinuationIntent =
  | Readonly<{ kind: 'refresh' }>
  | Readonly<{
      kind: 'enter';
      target:
        | Readonly<{ kind: 'automatic' }>
        | Readonly<{ kind: 'explicit'; homeServerIdentityId: string }>;
    }>
  | Readonly<{ kind: 'link'; homeServerIdentityId: string }>
  | Readonly<{ kind: 'enroll'; homeServerIdentityId: string }>;

export type AccountServiceHomeTargetResolution =
  | Readonly<{ kind: 'invalid_directory'; reason: Extract<AccountServiceDirectoryClassification, { kind: 'invalid' }>['reason'] }>
  | Readonly<{ kind: 'selected'; basis: 'explicit' | 'preferred' | 'sole'; home: OpenedAccountDirectoryHomeEntryV1 }>
  | Readonly<{ kind: 'choose_home'; homes: OpenedAccountDirectoryHomeEntryV1[] }>
  | Readonly<{ kind: 'no_homes' }>
  | Readonly<{ kind: 'explicit_target_not_linked'; homeServerIdentityId: string }>;

export type AccountServiceDirectoryClassification =
  | Readonly<{
      kind: 'ready';
      homes: readonly OpenedAccountDirectoryHomeEntryV1[];
      preferredHome: OpenedAccountDirectoryHomeEntryV1 | null;
    }>
  | Readonly<{
      kind: 'invalid';
      reason: 'home_identity_mismatch' | 'descriptor_mismatch' | 'invalid_directory';
      homeServerIdentityId: string | null;
    }>;

/** Validates the Directory's identity/descriptor invariants before any Home transport opens. */
export function classifyAccountServiceDirectory(
  directory: AccountServiceDirectoryProjection,
): AccountServiceDirectoryClassification {
  const seen = new Set<string>();
  for (const home of directory.homes) {
    const topLevelIdentity = typeof home.homeServerIdentityId === 'string'
      ? home.homeServerIdentityId.trim()
      : '';
    const descriptorIdentity = home.connectionDescriptor?.homeServerIdentityId;
    if (!topLevelIdentity || descriptorIdentity !== topLevelIdentity) {
      return {
        kind: 'invalid',
        reason: 'home_identity_mismatch',
        homeServerIdentityId: topLevelIdentity || null,
      };
    }
    if (home.connectionDescriptor.canonicalServerUrl !== home.canonicalServerUrl) {
      return {
        kind: 'invalid',
        reason: 'descriptor_mismatch',
        homeServerIdentityId: topLevelIdentity,
      };
    }
    if (!OpenedAccountDirectoryHomeEntryV1Schema.safeParse(home).success || seen.has(topLevelIdentity)) {
      return {
        kind: 'invalid',
        reason: 'invalid_directory',
        homeServerIdentityId: topLevelIdentity,
      };
    }
    seen.add(topLevelIdentity);
  }
  const preferredIdentity = directory.preferredHomeServerIdentityId;
  const preferredHome = preferredIdentity === null
    ? null
    : directory.homes.find((home) => home.homeServerIdentityId === preferredIdentity) ?? null;
  const preferredEntries = directory.homes.filter((home) => home.preferred);
  if (
    (preferredIdentity !== null && (!preferredHome || preferredEntries.length !== 1
      || preferredEntries[0]!.homeServerIdentityId !== preferredIdentity))
    || (preferredIdentity === null && preferredEntries.length !== 0)
  ) {
    return { kind: 'invalid', reason: 'invalid_directory', homeServerIdentityId: preferredIdentity };
  }
  return { kind: 'ready', homes: directory.homes, preferredHome };
}

export function resolveAccountServiceHomeTarget(input: Readonly<{
  directory: AccountServiceDirectoryProjection;
  explicitHomeServerIdentityId?: string;
}>): AccountServiceHomeTargetResolution {
  const directory = classifyAccountServiceDirectory(input.directory);
  if (directory.kind === 'invalid') return { kind: 'invalid_directory', reason: directory.reason };
  if (input.explicitHomeServerIdentityId !== undefined) {
    const home = directory.homes.find((entry) => entry.homeServerIdentityId === input.explicitHomeServerIdentityId);
    return home
      ? { kind: 'selected', basis: 'explicit', home }
      : { kind: 'explicit_target_not_linked', homeServerIdentityId: input.explicitHomeServerIdentityId };
  }
  if (directory.preferredHome) return { kind: 'selected', basis: 'preferred', home: directory.preferredHome };
  if (directory.homes.length === 1) return { kind: 'selected', basis: 'sole', home: directory.homes[0]! };
  if (directory.homes.length > 1) return { kind: 'choose_home', homes: [...directory.homes] };
  return { kind: 'no_homes' };
}

export type AccountServiceDirectoryAdoptionTarget = Readonly<{
  homeServerIdentityId: string;
  label: string;
}>;

export type AccountServiceDirectoryAdoptionFailure = AccountServiceDirectoryAdoptionTarget
  & Readonly<{ error: unknown }>;

export type AccountServiceDirectoryAdoptionResult = Readonly<{
  kind: 'completed' | 'partial' | 'failed' | 'cancelled';
  adopted: readonly AccountServiceDirectoryAdoptionTarget[];
  failures: readonly AccountServiceDirectoryAdoptionFailure[];
}>;

export function findAccountServiceDirectoryAdoptionFailure(
  adoption: AccountServiceDirectoryAdoptionResult,
  homeServerIdentityId: string,
): AccountServiceDirectoryAdoptionFailure | null {
  return adoption.failures.find((failure) => failure.homeServerIdentityId === homeServerIdentityId) ?? null;
}

/** Adopts every valid Directory Home without owning or consulting client focus. */
export async function adoptAccountServiceDirectoryHomes(input: Readonly<{
  homes: readonly OpenedAccountDirectoryHomeEntryV1[];
  adoptHome: (home: OpenedAccountDirectoryHomeEntryV1) => Promise<unknown>;
  shouldCancel?: () => boolean;
}>): Promise<AccountServiceDirectoryAdoptionResult> {
  const adopted: AccountServiceDirectoryAdoptionTarget[] = [];
  const failures: Array<AccountServiceDirectoryAdoptionTarget & Readonly<{ error: unknown }>> = [];
  for (const home of input.homes) {
    if (input.shouldCancel?.()) return { kind: 'cancelled', adopted, failures };
    const target = { homeServerIdentityId: home.homeServerIdentityId, label: home.label ?? home.canonicalServerUrl };
    try {
      await input.adoptHome(home);
      adopted.push(target);
    } catch (error) {
      if (error instanceof CredentialRequestRedirectError) throw error;
      failures.push({ ...target, error });
    }
  }
  return {
    kind: input.shouldCancel?.()
      ? 'cancelled'
      : failures.length === 0
        ? 'completed'
        : adopted.length === 0
          ? 'failed'
          : 'partial',
    adopted,
    failures,
  };
}

export type AccountServiceAssertionVerificationFailureReason =
  | 'home_identity_mismatch'
  | 'descriptor_mismatch'
  | 'assertion_issuer_mismatch'
  | 'assertion_audience_mismatch'
  | 'requester_key_mismatch'
  | 'credential_destination_mismatch';

export type AccountServiceAssertionVerificationResult =
  | Readonly<{ kind: 'verified' }>
  | Readonly<{ kind: 'verification_failed'; reason: AccountServiceAssertionVerificationFailureReason }>;

/** Verifies the assertion and its exact Directory row before transport or redemption. */
export function verifyAccountServiceHomeAssertionRequest(input: Readonly<{
  home: OpenedAccountDirectoryHomeEntryV1;
  issuerServerIdentityId: string;
  requesterPublicKeyBase64: string;
  assertion: HomeLoginAssertionV1;
}>): AccountServiceAssertionVerificationResult {
  const { home, assertion } = input;
  if (home.connectionDescriptor.homeServerIdentityId !== home.homeServerIdentityId) {
    return { kind: 'verification_failed', reason: 'home_identity_mismatch' };
  }
  if (home.connectionDescriptor.canonicalServerUrl !== home.canonicalServerUrl) {
    return { kind: 'verification_failed', reason: 'descriptor_mismatch' };
  }
  if (assertion.issuerServerIdentityId !== input.issuerServerIdentityId) {
    return { kind: 'verification_failed', reason: 'assertion_issuer_mismatch' };
  }
  if (assertion.audienceHomeServerIdentityId !== home.homeServerIdentityId) {
    return { kind: 'verification_failed', reason: 'assertion_audience_mismatch' };
  }
  if (assertion.clientBoxPublicKeyBase64 !== input.requesterPublicKeyBase64) {
    return { kind: 'verification_failed', reason: 'requester_key_mismatch' };
  }
  try {
    if (
      assertion.credentialDestinationDigestBase64Url
      !== createHomeCredentialDestinationDigestV1(home.connectionDescriptor)
    ) {
      return { kind: 'verification_failed', reason: 'credential_destination_mismatch' };
    }
  } catch {
    return { kind: 'verification_failed', reason: 'descriptor_mismatch' };
  }
  return { kind: 'verified' };
}

export type AccountServiceAuthenticatedHomeObservation = Readonly<{
  homeServerIdentityId: string;
  connectionDescriptor: HomeConnectionDescriptorV1;
  /** Authority of the feature projection that supplied this observation. */
  provenance: 'authenticated' | 'public';
}>;

export function verifyAccountServiceAuthenticatedHomeObservation(input: Readonly<{
  home: OpenedAccountDirectoryHomeEntryV1;
  assertion: HomeLoginAssertionV1;
  observation: AccountServiceAuthenticatedHomeObservation;
}>): AccountServiceAssertionVerificationResult {
  if (input.observation.homeServerIdentityId !== input.home.homeServerIdentityId
    || input.observation.connectionDescriptor.homeServerIdentityId !== input.home.homeServerIdentityId) {
    return { kind: 'verification_failed', reason: 'home_identity_mismatch' };
  }
  try {
    const { home, observation, assertion } = input;
    const assertionBoundDescriptor = observation.provenance === 'public'
      ? home.connectionDescriptor
      : observation.connectionDescriptor;
    if (createHomeCredentialDestinationDigestV1(assertionBoundDescriptor) !== assertion.credentialDestinationDigestBase64Url
      || (observation.provenance === 'public' && !matchesObservedHomeCredentialDestination(
        createHomeCredentialDestinationV1(assertionBoundDescriptor), observation.connectionDescriptor, observation.provenance,
      ))) {
      return { kind: 'verification_failed', reason: 'credential_destination_mismatch' };
    }
  } catch {
    return { kind: 'verification_failed', reason: 'descriptor_mismatch' };
  }
  return { kind: 'verified' };
}

export async function openDirectoryHomeLoginToken(input: Readonly<{
  redemption: Exclude<HomeLoginRedemptionResultV1, { outcome: 'approval_required' }>;
  assertion: HomeLoginAssertionV1;
  admission?: HomeEnrollmentTokenAdmission;
  secretKey: Uint8Array;
}>, openBox?: XWingBoxOpener) {
  const recipient = readHomeEnrollmentTokenRecipient(input.assertion.clientBoxPublicKeyBase64);
  if (!recipient) return null;
  const maxPlaintextBytes = ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES;
  const encodedToken = input.redemption.sealedHomeTokenBase64Url;
  let protectedPlaintext: Uint8Array | null = null;
  if (recipient.profile === 'xwing-other') {
    if (!input.admission) return null;
    const envelope = decodeHomeEnrollmentTokenOtherEnvelope(encodedToken, 'base64url', maxPlaintextBytes);
    if (!envelope) return null;
    const opening = openHomeEnrollmentTokenOther({
      purpose: 'home-directory-approval',
      admission: input.admission,
      recipient: { publicKey: recipient.publicKey, secretKey: input.secretKey },
      envelope,
      maxPlaintextBytes,
    }, openBox);
    // Platform worker failures belong to the caller. The portable decoder keeps its null result.
    protectedPlaintext = await (openBox ? opening : opening.catch(() => null));
  }

  try {
    const plaintext = recipient.profile === 'xwing-other' ? protectedPlaintext : openBoxBundleWithSecretKey({
      bundle: decodeBase64(encodedToken, 'base64url'),
      recipientSecretKey: input.secretKey,
    });
    if (!plaintext || plaintext.byteLength === 0 || plaintext.byteLength > maxPlaintextBytes) return null;
    const payload: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
    const parsed = HomeLoginCredentialPayloadV1Schema.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export type AccountServiceHomeEnrollmentAdapters<SecretKey, Transport, HomeCredential, Commit> = Readonly<{
  createRequesterKeyPair: () => Promise<Readonly<{
    publicKeyBase64: string;
    secretKey: SecretKey;
  }>>;
  requestAssertion: (input: Readonly<{
    homeServerIdentityId: string;
    clientBoxPublicKeyBase64: string;
  }>) => Promise<HomeLoginAssertionV1>;
  openHomeTransport: (home: OpenedAccountDirectoryHomeEntryV1) => Promise<Readonly<{
    transport: Transport;
    authenticatedCredentialDestination: HomeCredentialDestinationSelectionV1;
  }>>;
  observeHomeBeforeRedemption: (input: Readonly<{
    transport: Transport;
    home: OpenedAccountDirectoryHomeEntryV1;
  }>) => Promise<AccountServiceAuthenticatedHomeObservation>;
  redeemAssertion: (input: Readonly<{
    transport: Transport;
    assertion: HomeLoginAssertionV1;
    approvalId?: string;
  }>) => Promise<HomeLoginRedemptionResultV1>;
  decodeHomeCredential: (input: Readonly<{
    redemption: Exclude<HomeLoginRedemptionResultV1, { outcome: 'approval_required' }>;
    assertion: HomeLoginAssertionV1;
    admission?: HomeEnrollmentTokenAdmission;
    secretKey: SecretKey;
  }>) => Promise<HomeCredential | null>;
  observeAuthenticatedHome: (input: Readonly<{
    transport: Transport;
    credential: HomeCredential;
    home: OpenedAccountDirectoryHomeEntryV1;
  }>) => Promise<AccountServiceAuthenticatedHomeObservation>;
  commitHomeCredential: (input: Readonly<{
    transport: Transport;
    home: OpenedAccountDirectoryHomeEntryV1;
    assertion: HomeLoginAssertionV1;
    credential: HomeCredential;
    observation: AccountServiceAuthenticatedHomeObservation;
  }>) => Promise<Commit>;
  reconcileAuthenticatedHome: (input: Readonly<{
    home: OpenedAccountDirectoryHomeEntryV1;
    assertion: HomeLoginAssertionV1;
    observation: AccountServiceAuthenticatedHomeObservation;
  }>) => Promise<void>;
  closeHomeTransport: (transport: Transport) => Promise<void>;
}>;

export type AccountServiceHomeApproval<SecretKey> = Readonly<{
  approvalId: string;
  homeAccountId?: string;
  homeServerIdentityId: string;
  expiresAtMs: number;
  home: OpenedAccountDirectoryHomeEntryV1;
  assertion: HomeLoginAssertionV1;
  requesterSecretKey: SecretKey;
}>;

export type AccountServiceHomeEnrollmentResult<SecretKey, Commit> =
  | Readonly<{ kind: 'enrolled'; commit: Commit }>
  | Readonly<{ kind: 'approval_required'; approval: AccountServiceHomeApproval<SecretKey> }>
  | Readonly<{
      kind: 'verification_failed';
      reason: AccountServiceAssertionVerificationFailureReason | 'transport_destination_mismatch' | 'redemption_identity_mismatch' | 'approval_mismatch' | 'redemption_expired' | 'credential_invalid';
    }>
  | Readonly<{
      kind: 'verification_failed';
      stage: 'post_redemption';
      reason: AccountServiceAssertionVerificationFailureReason | 'authenticated_observation_required' | 'authenticated_reconciliation_failed';
      retry?: (input?: Readonly<{
        nowMs?: number;
        shouldCancel?: () => boolean;
      }>) => Promise<AccountServiceHomeEnrollmentResult<SecretKey, Commit>>;
    }>
  | Readonly<{ kind: 'cancelled' }>
  | Readonly<{ kind: 'unavailable'; error: unknown }>;

export async function continueAccountServiceHomeEnrollment<SecretKey, Transport, HomeCredential, Commit>(input: Readonly<{
  home: OpenedAccountDirectoryHomeEntryV1;
  assertion: HomeLoginAssertionV1;
  requesterSecretKey: SecretKey;
  approvalId?: string;
  approvedHomeAccountId?: string;
  adapters: AccountServiceHomeEnrollmentAdapters<SecretKey, Transport, HomeCredential, Commit>;
  nowMs: number;
  shouldCancel?: () => boolean;
}>): Promise<AccountServiceHomeEnrollmentResult<SecretKey, Commit>> {
  if (input.shouldCancel?.()) return { kind: 'cancelled' };
  const recipient = readHomeEnrollmentTokenRecipient(input.assertion.clientBoxPublicKeyBase64);
  if (!recipient) return { kind: 'verification_failed', reason: 'credential_invalid' };
  const protectedToken = recipient.profile === 'xwing-other';
  if (protectedToken && Boolean(input.approvalId) !== Boolean(input.approvedHomeAccountId)) {
    return { kind: 'verification_failed', reason: 'approval_mismatch' };
  }
  if (input.assertion.expiresAtMs <= input.nowMs) {
    return { kind: 'verification_failed', reason: 'redemption_expired' };
  }
  let opened: Awaited<ReturnType<typeof input.adapters.openHomeTransport>>;
  try {
    opened = await input.adapters.openHomeTransport(input.home);
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError) throw error;
    return input.shouldCancel?.()
      ? { kind: 'cancelled' }
      : { kind: 'unavailable', error };
  }
  let credentialCommitStarted = false;
  try {
    if (input.shouldCancel?.()) return { kind: 'cancelled' };
    if (input.assertion.audienceHomeServerIdentityId !== input.home.homeServerIdentityId) {
      return { kind: 'verification_failed', reason: 'assertion_audience_mismatch' };
    }
    try {
      if (createHomeCredentialDestinationDigestV1(input.home.connectionDescriptor)
        !== input.assertion.credentialDestinationDigestBase64Url) {
        return { kind: 'verification_failed', reason: 'credential_destination_mismatch' };
      }
    } catch {
      return { kind: 'verification_failed', reason: 'descriptor_mismatch' };
    }
    const destination = createHomeCredentialDestinationV1(input.home.connectionDescriptor);
    if (!isHomeCredentialDestinationAllowedV1(
      destination,
      opened.authenticatedCredentialDestination,
    )) {
      return { kind: 'verification_failed', reason: 'transport_destination_mismatch' };
    }
    const preRedemptionObservation = await input.adapters.observeHomeBeforeRedemption({
      transport: opened.transport,
      home: input.home,
    });
    const verifiedPreRedemptionObservation = verifyAccountServiceAuthenticatedHomeObservation({
      home: input.home,
      assertion: input.assertion,
      observation: preRedemptionObservation,
    });
    if (verifiedPreRedemptionObservation.kind !== 'verified') return verifiedPreRedemptionObservation;
    if (input.shouldCancel?.()) return { kind: 'cancelled' };
    const redemption = await input.adapters.redeemAssertion({
      transport: opened.transport,
      assertion: input.assertion,
      ...(input.approvalId ? { approvalId: input.approvalId } : {}),
    });
    const admittedAccountId = 'homeAccountId' in redemption ? redemption.homeAccountId : undefined;
    if (protectedToken !== (admittedAccountId !== undefined)
      || (input.approvedHomeAccountId && admittedAccountId !== input.approvedHomeAccountId)) {
      return { kind: 'verification_failed', reason: 'approval_mismatch' };
    }
    if ('outcome' in redemption) {
      if (redemption.homeServerIdentityId !== input.home.homeServerIdentityId) {
        return { kind: 'verification_failed', reason: 'redemption_identity_mismatch' };
      }
      if (redemption.expiresAtMs <= input.nowMs) {
        return { kind: 'verification_failed', reason: 'redemption_expired' };
      }
      if (input.approvalId && redemption.approvalId !== input.approvalId) {
        return { kind: 'verification_failed', reason: 'approval_mismatch' };
      }
      return {
        kind: 'approval_required',
        approval: Object.freeze({
          approvalId: redemption.approvalId,
          ...(admittedAccountId ? { homeAccountId: admittedAccountId } : {}),
          homeServerIdentityId: redemption.homeServerIdentityId,
          expiresAtMs: redemption.expiresAtMs,
          home: input.home,
          assertion: input.assertion,
          requesterSecretKey: input.requesterSecretKey,
        }),
      };
    }
    if (redemption.homeServerIdentityId !== input.home.homeServerIdentityId) {
      return { kind: 'verification_failed', reason: 'redemption_identity_mismatch' };
    }
    if (redemption.expiresAtMs <= redemption.issuedAtMs || redemption.expiresAtMs <= input.nowMs) {
      return { kind: 'verification_failed', reason: 'redemption_expired' };
    }
    const credential = await input.adapters.decodeHomeCredential({
      redemption,
      assertion: input.assertion,
      ...(admittedAccountId ? {
        admission: {
          homeId: input.home.homeServerIdentityId,
          accountId: admittedAccountId,
          admissionId: getHomeLoginAdmissionId(input.assertion, input.approvalId),
        },
      } : {}),
      secretKey: input.requesterSecretKey,
    });
    if (credential === null) return { kind: 'verification_failed', reason: 'credential_invalid' };
    if (input.shouldCancel?.()) return { kind: 'cancelled' };
    const observation = await input.adapters.observeAuthenticatedHome({
      transport: opened.transport,
      credential,
      home: input.home,
    });
    if (observation.provenance !== 'authenticated') {
      return {
        kind: 'verification_failed',
        stage: 'post_redemption',
        reason: 'authenticated_observation_required',
      };
    }
    const verifiedObservation = verifyAccountServiceAuthenticatedHomeObservation({
      home: input.home,
      assertion: input.assertion,
      observation,
    });
    if (verifiedObservation.kind !== 'verified') {
      return { ...verifiedObservation, stage: 'post_redemption' };
    }
    if (input.shouldCancel?.()) return { kind: 'cancelled' };
    try {
      await input.adapters.reconcileAuthenticatedHome({
        home: input.home,
        assertion: input.assertion,
        observation,
      });
    } catch (error) {
      if (error instanceof CredentialRequestRedirectError) throw error;
      return input.shouldCancel?.()
        ? { kind: 'cancelled' }
        : {
            kind: 'verification_failed',
            stage: 'post_redemption',
            reason: 'authenticated_reconciliation_failed',
          };
    }
    if (input.shouldCancel?.()) return { kind: 'cancelled' };
    credentialCommitStarted = true;
    const commit = await input.adapters.commitHomeCredential({
      transport: opened.transport,
      home: input.home,
      assertion: input.assertion,
      credential,
      observation,
    });
    return { kind: 'enrolled', commit };
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError) throw error;
    return !credentialCommitStarted && input.shouldCancel?.()
      ? { kind: 'cancelled' }
      : { kind: 'unavailable', error };
  } finally {
    await input.adapters.closeHomeTransport(opened.transport).catch(() => {});
  }
}

export async function enrollAccountServiceHome<SecretKey, Transport, HomeCredential, Commit>(input: Readonly<{
  home: OpenedAccountDirectoryHomeEntryV1;
  issuerServerIdentityId: string;
  adapters: AccountServiceHomeEnrollmentAdapters<SecretKey, Transport, HomeCredential, Commit>;
  nowMs?: number;
  shouldCancel?: () => boolean;
}>): Promise<AccountServiceHomeEnrollmentResult<SecretKey, Commit>> {
  if (input.shouldCancel?.()) return { kind: 'cancelled' };
  let keyPair: Awaited<ReturnType<typeof input.adapters.createRequesterKeyPair>>;
  let assertion: HomeLoginAssertionV1;
  try {
    keyPair = await input.adapters.createRequesterKeyPair();
    if (input.shouldCancel?.()) return { kind: 'cancelled' };
    assertion = await input.adapters.requestAssertion({
      homeServerIdentityId: input.home.homeServerIdentityId,
      clientBoxPublicKeyBase64: keyPair.publicKeyBase64,
    });
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError) throw error;
    return { kind: 'unavailable', error };
  }
  const verification = verifyAccountServiceHomeAssertionRequest({
    home: input.home,
    issuerServerIdentityId: input.issuerServerIdentityId,
    requesterPublicKeyBase64: keyPair.publicKeyBase64,
    assertion,
  });
  if (verification.kind !== 'verified') return verification;
  const continueInvocation = async (
    nowMs: number,
    shouldCancel: (() => boolean) | undefined,
  ): Promise<AccountServiceHomeEnrollmentResult<SecretKey, Commit>> => {
    const result = await continueAccountServiceHomeEnrollment({
      home: input.home,
      assertion,
      requesterSecretKey: keyPair.secretKey,
      adapters: input.adapters,
      nowMs,
      shouldCancel,
    });
    if (result.kind !== 'verification_failed' || !('stage' in result)) return result;
    return {
      ...result,
      retry: async (retryInput = {}) => await continueInvocation(
        retryInput.nowMs ?? Date.now(),
        retryInput.shouldCancel ?? shouldCancel,
      ),
    };
  };
  return await continueInvocation(input.nowMs ?? Date.now(), input.shouldCancel);
}

export async function observeAccountServiceHomeApproval<SecretKey, Transport, HomeCredential, Commit>(input: Readonly<{
  approval: AccountServiceHomeApproval<SecretKey>;
  adapters: AccountServiceHomeEnrollmentAdapters<SecretKey, Transport, HomeCredential, Commit>;
  nowMs?: number;
  shouldCancel?: () => boolean;
}>): Promise<AccountServiceHomeEnrollmentResult<SecretKey, Commit>> {
  const continueInvocation = async (
    nowMs: number,
    shouldCancel: (() => boolean) | undefined,
  ): Promise<AccountServiceHomeEnrollmentResult<SecretKey, Commit>> => {
    if (input.approval.expiresAtMs <= nowMs) {
      return { kind: 'verification_failed', reason: 'redemption_expired' };
    }
    const result = await continueAccountServiceHomeEnrollment({
      home: input.approval.home,
      assertion: input.approval.assertion,
      requesterSecretKey: input.approval.requesterSecretKey,
      approvalId: input.approval.approvalId,
      approvedHomeAccountId: input.approval.homeAccountId,
      adapters: input.adapters,
      nowMs,
      shouldCancel,
    });
    if (result.kind !== 'verification_failed' || !('stage' in result)) return result;
    return {
      ...result,
      retry: async (retryInput = {}) => await continueInvocation(
        retryInput.nowMs ?? Date.now(),
        retryInput.shouldCancel ?? shouldCancel,
      ),
    };
  };
  return await continueInvocation(input.nowMs ?? Date.now(), input.shouldCancel);
}

export type AccountServiceDirectoryJourneyResult<SecretKey, Commit> =
  | Readonly<{
      kind: 'home_enrolled';
      selection: 'explicit' | 'preferred' | 'sole';
      homeServerIdentityId: string;
      adoption: AccountServiceDirectoryAdoptionResult;
      enrollment: Extract<AccountServiceHomeEnrollmentResult<SecretKey, Commit>, { kind: 'enrolled' }>;
    }>
  | Readonly<{
      kind: 'home_awaiting_approval';
      selection: 'explicit' | 'preferred' | 'sole';
      homeServerIdentityId: string;
      adoption: AccountServiceDirectoryAdoptionResult;
      enrollment: Extract<AccountServiceHomeEnrollmentResult<SecretKey, Commit>, { kind: 'approval_required' }>;
    }>
  | Readonly<{
      kind: 'home_failed';
      selection: 'explicit' | 'preferred' | 'sole';
      homeServerIdentityId: string | null;
      adoption: AccountServiceDirectoryAdoptionResult;
      enrollment: Exclude<AccountServiceHomeEnrollmentResult<SecretKey, Commit>, { kind: 'enrolled' | 'approval_required' }>;
    }>
  | Readonly<{
      kind: 'home_adoption_failed';
      selection: 'explicit' | 'preferred' | 'sole';
      homeServerIdentityId: string;
      adoption: AccountServiceDirectoryAdoptionResult;
      failure: AccountServiceDirectoryAdoptionFailure;
    }>
  | Readonly<{ kind: 'no_linked_homes'; adoption: AccountServiceDirectoryAdoptionResult }>
  | Readonly<{ kind: 'choose_home'; homes: OpenedAccountDirectoryHomeEntryV1[]; adoption: AccountServiceDirectoryAdoptionResult }>
  | Readonly<{ kind: 'explicit_target_not_linked'; homeServerIdentityId: string; adoption: AccountServiceDirectoryAdoptionResult }>
  | Readonly<{ kind: 'cancelled'; adoption: AccountServiceDirectoryAdoptionResult }>
  | Readonly<{
      kind: 'invalid_directory';
      reason: Extract<AccountServiceDirectoryClassification, { kind: 'invalid' }>['reason'];
      homeServerIdentityId: string | null;
      adoption: AccountServiceDirectoryAdoptionResult;
      enrollment: Readonly<{
        kind: 'verification_failed';
        reason: Extract<AccountServiceDirectoryClassification, { kind: 'invalid' }>['reason'];
      }>;
    }>;

export async function runAccountServiceDirectoryJourney<SecretKey, Transport, HomeCredential, Commit>(input: Readonly<{
  directory: AccountServiceDirectoryProjection;
  explicitHomeServerIdentityId?: string;
  issuerServerIdentityId: string;
  adoptHome: (home: OpenedAccountDirectoryHomeEntryV1) => Promise<unknown>;
  enrollmentAdapters: AccountServiceHomeEnrollmentAdapters<SecretKey, Transport, HomeCredential, Commit>;
  nowMs?: number;
  shouldCancel?: () => boolean;
}>): Promise<AccountServiceDirectoryJourneyResult<SecretKey, Commit>> {
  const target = resolveAccountServiceHomeTarget(input);
  if (target.kind === 'invalid_directory') {
    const adoption = { kind: 'completed', adopted: [], failures: [] } as const;
    return {
      kind: 'invalid_directory',
      reason: target.reason,
      homeServerIdentityId: null,
      adoption,
      enrollment: { kind: 'verification_failed', reason: target.reason },
    };
  }
  const adoption = await adoptAccountServiceDirectoryHomes({
    homes: input.directory.homes,
    adoptHome: input.adoptHome,
    shouldCancel: input.shouldCancel,
  });
  if (adoption.kind === 'cancelled') return { kind: 'cancelled', adoption };
  if (target.kind === 'no_homes') return { kind: 'no_linked_homes', adoption };
  if (target.kind !== 'selected') return { ...target, adoption };
  const adoptionFailure = findAccountServiceDirectoryAdoptionFailure(
    adoption,
    target.home.homeServerIdentityId,
  );
  if (adoptionFailure) {
    return {
      kind: 'home_adoption_failed',
      selection: target.basis,
      homeServerIdentityId: target.home.homeServerIdentityId,
      adoption,
      failure: adoptionFailure,
    };
  }
  const enrollment = await enrollAccountServiceHome({
    home: target.home,
    issuerServerIdentityId: input.issuerServerIdentityId,
    adapters: input.enrollmentAdapters,
    nowMs: input.nowMs,
    shouldCancel: input.shouldCancel,
  });
  if (enrollment.kind === 'enrolled') {
    return {
      kind: 'home_enrolled',
      selection: target.basis,
      homeServerIdentityId: target.home.homeServerIdentityId,
      adoption,
      enrollment,
    };
  }
  if (enrollment.kind === 'approval_required') {
    return {
      kind: 'home_awaiting_approval',
      selection: target.basis,
      homeServerIdentityId: target.home.homeServerIdentityId,
      adoption,
      enrollment,
    };
  }
  return {
    kind: 'home_failed',
    selection: target.basis,
    homeServerIdentityId: target.home.homeServerIdentityId,
    adoption,
    enrollment,
  };
}

export type AccountServiceHomeLinkTarget = Pick<
  OpenedAccountDirectoryHomeEntryV1,
  'homeServerIdentityId' | 'canonicalServerUrl' | 'label' | 'connectionDescriptor'
>;

/** The authenticated Directory subject and its persisted author mode. */
export type AccountServiceHomeLinkIssuer = Pick<AccountDirectoryMeResponseV1, 'accountId' | 'encryptionMode'>;

export type AccountServiceHomeLinkAdapters<HomeCredential, AccountServiceCredential> = Readonly<{
  readHomeCredential: (homeServerIdentityId: string) => Promise<HomeCredential | null>;
  readAccountServiceCredential: (issuerServerIdentityId: string) => Promise<AccountServiceCredential | null>;
  readAccountSubject: (credential: AccountServiceCredential) => Promise<AccountServiceHomeLinkIssuer>;
  publishLinkToHome: (input: Readonly<{
    home: AccountServiceHomeLinkTarget;
    credential: HomeCredential;
    issuerServerIdentityId: string;
    issuerSubjectId: string;
    issuerSigningKeyId: string;
    issuerSigningPublicKeyBase64Url: string;
    relink: boolean;
  }>) => Promise<void>;
  publishHomeToAccountService: (input: Readonly<{
    home: AccountServiceHomeLinkTarget;
    credential: AccountServiceCredential;
    issuer: AccountServiceHomeLinkIssuer;
  }>) => Promise<void>;
}>;

export type AccountServiceHomeLinkResult =
  | Readonly<{ kind: 'linked'; homeServerIdentityId: string }>
  | Readonly<{ kind: 'unavailable'; reason: 'home_credentials_unavailable' | 'account_service_credentials_unavailable' }>
  | Readonly<{ kind: 'cancelled' }>
  | Readonly<{ kind: 'failed'; error: unknown }>;

/** Publishes a link while keeping Home and Account Service credential custody separate. */
export async function publishAccountServiceHomeLink<HomeCredential, AccountServiceCredential>(input: Readonly<{
  home: AccountServiceHomeLinkTarget;
  issuerServerIdentityId: string;
  issuerSigningKeyId: string;
  issuerSigningPublicKeyBase64Url: string;
  relink?: boolean;
  shouldCancel?: () => boolean;
  adapters: AccountServiceHomeLinkAdapters<HomeCredential, AccountServiceCredential>;
}>): Promise<AccountServiceHomeLinkResult> {
  if (input.shouldCancel?.()) return { kind: 'cancelled' };
  try {
    const [homeCredential, accountServiceCredential] = await Promise.all([
      input.adapters.readHomeCredential(input.home.homeServerIdentityId),
      input.adapters.readAccountServiceCredential(input.issuerServerIdentityId),
    ]);
    if (homeCredential === null) {
      return { kind: 'unavailable', reason: 'home_credentials_unavailable' };
    }
    if (accountServiceCredential === null) {
      return { kind: 'unavailable', reason: 'account_service_credentials_unavailable' };
    }
    const issuer = await input.adapters.readAccountSubject(accountServiceCredential);
    const issuerSubjectId = issuer.accountId.trim();
    if (!issuerSubjectId) return { kind: 'failed', error: new Error('account_service_subject_unavailable') };
    if (input.shouldCancel?.()) return { kind: 'cancelled' };
    await input.adapters.publishLinkToHome({
      home: input.home,
      credential: homeCredential,
      issuerServerIdentityId: input.issuerServerIdentityId,
      issuerSubjectId,
      issuerSigningKeyId: input.issuerSigningKeyId,
      issuerSigningPublicKeyBase64Url: input.issuerSigningPublicKeyBase64Url,
      relink: input.relink === true,
    });
    await input.adapters.publishHomeToAccountService({
      home: input.home,
      credential: accountServiceCredential,
      issuer: { ...issuer, accountId: issuerSubjectId },
    });
    return { kind: 'linked', homeServerIdentityId: input.home.homeServerIdentityId };
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError) throw error;
    return { kind: 'failed', error };
  }
}
