import tweetnacl from 'tweetnacl';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';

import type { AccountScopedBlobKind } from './accountScopedCipherEnvelope.js';
import { computeCanonicalDomainSeparatedHexDigest } from './canonicalDigest.js';
import { createCanonicalJsonSigningInput } from './canonicalJson.js';

function encodeUtf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function hmacSha512(key: Uint8Array, data: Uint8Array): Uint8Array {
  return hmac(sha512, key, data);
}

type KeyTreeState = Readonly<{ key: Uint8Array; chainCode: Uint8Array }>;

// Adapters encode these labels as UTF-8 before their platform HMAC.
export function keyTreeRootLabel(usage: string): string {
  return `${usage} Master Seed`;
}

export function keyTreeChildLabel(index: string): string {
  return `\0${index}`;
}

function deriveSecretKeyTreeRoot(seed: Uint8Array, usage: string): KeyTreeState {
  const I = hmacSha512(encodeUtf8(keyTreeRootLabel(usage)), seed);
  return { key: I.slice(0, 32), chainCode: I.slice(32) };
}

function deriveSecretKeyTreeChild(chainCode: Uint8Array, index: string): KeyTreeState {
  const I = hmacSha512(chainCode, encodeUtf8(keyTreeChildLabel(index)));
  return { key: I.slice(0, 32), chainCode: I.slice(32) };
}

export function deriveKey(master: Uint8Array, usage: string, path: readonly string[]): Uint8Array {
  let state = deriveSecretKeyTreeRoot(master, usage);
  for (const index of path) {
    state = deriveSecretKeyTreeChild(state.chainCode, index);
  }
  return state.key;
}

const PASSWORD_ENVELOPE_KEY_USAGE_V1 = 'Happier Password Envelope';

type AsyncKeyTreeDerivation = (master: Uint8Array, usage: string, path: string[]) => Promise<Uint8Array>;

export function derivePasswordEnvelopeWrapKeyV1(root: Uint8Array, derive: AsyncKeyTreeDerivation): Promise<Uint8Array> {
  return derive(root, PASSWORD_ENVELOPE_KEY_USAGE_V1, ['v1', 'wrap']);
}

export function derivePasswordEnvelopeAuthKeyV1(root: Uint8Array, derive: AsyncKeyTreeDerivation): Promise<Uint8Array> {
  return derive(root, PASSWORD_ENVELOPE_KEY_USAGE_V1, ['v1', 'auth']);
}

export const ACCOUNT_SIGNING_KEY_USAGE_V2 = 'Happier Account Signing';

const encryptedDataKeyPurposes = [
  'session',
  'machine',
  'machine-installation-key-binding',
  'external-action-request',
  'artifact',
  'library-item',
  'review',
  'plugin-archive',
  'artifact-provenance',
  'discussion',
  'task',
  'saved-secret',
  'private-label',
  'machine-preset',
  'workflow-run',
  'collection',
  'account-notice',
  'transfer-key',
] as const;

export type EncryptedDataKeyPurpose = typeof encryptedDataKeyPurposes[number];

export type DataKeySelfBindingV1<Purpose extends EncryptedDataKeyPurpose = EncryptedDataKeyPurpose> =
  | Readonly<{ purpose: Exclude<Purpose, 'library-item'>; artifactId?: never }>
  | ('library-item' extends Purpose ? Readonly<{ purpose: 'library-item'; artifactId: string }> : never);

/** A stored item's key. The two excluded purposes seal one transfer or request and always name its context. */
export type ResourceDataKeyPurpose = Exclude<EncryptedDataKeyPurpose, 'transfer-key' | 'external-action-request'>;

/** Purpose for Account notices and encrypted push content; readers derive the same purpose key. */
export const ACCOUNT_NOTICE_DATA_KEY_PURPOSE = 'account-notice' satisfies EncryptedDataKeyPurpose;

export function isEncryptedDataKeyPurpose(value: unknown): value is EncryptedDataKeyPurpose {
  return encryptedDataKeyPurposes.some(purpose => purpose === value);
}

export type AccountScopedCipherKindV2 =
  | AccountScopedBlobKind
  | 'raw_kv'
  | 'settings_secret_string';

function requireKeyBytes(key: Uint8Array): void {
  if (key.byteLength !== 32) throw new RangeError('Expected a 32-byte key');
}

export function deriveAccountContentRootV2(recoverySecret: Uint8Array): Uint8Array {
  requireKeyBytes(recoverySecret);
  return deriveKey(recoverySecret, 'Happier Content Root', ['v2']);
}

export function deriveAccountSigningSeedV2(recoverySecret: Uint8Array): Uint8Array {
  requireKeyBytes(recoverySecret);
  return deriveKey(recoverySecret, ACCOUNT_SIGNING_KEY_USAGE_V2, ['v2']);
}

/**
 * The seed of a computer's ML-DSA-65 key, from the whole 64-byte secret it stores. The key signs every statement of that
 * computer; nothing else derives it, and it is never stored.
 */
export function deriveMachineInstallationMlDsa65Seed(installationSecretKey: Uint8Array): Uint8Array {
  if (installationSecretKey.byteLength !== 64) throw new RangeError('Expected the 64-byte installation secret');
  return deriveKey(installationSecretKey, 'Happier Computer Signing', ['ml-dsa-65', 'v1']);
}

function deriveContentRootChild(contentRoot: Uint8Array, label: string): Uint8Array {
  requireKeyBytes(contentRoot);
  return hmacSha512(contentRoot, encodeUtf8(label)).slice(0, 32);
}

export function deriveDataKeySelfWrappingKeyV1(
  contentRoot: Uint8Array,
  binding: DataKeySelfBindingV1 | Exclude<EncryptedDataKeyPurpose, 'library-item'>,
): Uint8Array {
  if (typeof binding !== 'string' && binding.purpose === 'library-item') {
    if (!binding.artifactId) throw new TypeError('An artifact ID is required');
    return deriveContentRootChild(contentRoot, `happier:dek-self:v1:library-item:${binding.artifactId}`);
  }
  const purpose: string = typeof binding === 'string' ? binding : binding.purpose;
  if (purpose === 'library-item') throw new TypeError('An artifact ID is required');
  return deriveContentRootChild(contentRoot, `happier:dek-self:v1:${purpose}`);
}

export function deriveResourceOwnerKeyV1(contentRoot: Uint8Array, purpose: string): Uint8Array {
  return deriveContentRootChild(contentRoot, `happier:${purpose}-owner:v1`);
}

const repositoryWorkflowLookupDomainV1 = 'happier:repository-workflow-lookup:v1';

/** Equality tag over the repository source accepted for a Run. */
export function deriveRepositoryWorkflowLookupKeyV1(
  source: Readonly<{ homeId: string; accountId: string; projectIdentity: string; branch: string | null; normalizedRef: string }>,
  account: Readonly<{ mode: 'plain' }> | Readonly<{ mode: 'e2ee'; contentRoot?: Uint8Array }>,
): string | undefined {
  if (!source.branch) return undefined;
  const input = createCanonicalJsonSigningInput([
    source.homeId, source.accountId, source.projectIdentity, source.branch, source.normalizedRef,
  ]);
  if (account.mode === 'plain') return computeCanonicalDomainSeparatedHexDigest(repositoryWorkflowLookupDomainV1, [input]);
  if (!account.contentRoot) return undefined;
  const key = deriveContentRootChild(account.contentRoot, repositoryWorkflowLookupDomainV1);
  try {
    return bytesToHex(hmac(sha256, key, encodeUtf8(input)));
  } finally {
    key.fill(0);
  }
}

export function deriveSavedSecretOwnerKeyV1(contentRoot: Uint8Array): Uint8Array {
  return deriveResourceOwnerKeyV1(contentRoot, 'saved-secret');
}

export function deriveAccountXWingSeedV1(contentRoot: Uint8Array): Uint8Array {
  return deriveContentRootChild(contentRoot, 'happier:xwing:account:v1');
}

/** A holder of a Run or Session key can derive the key for that parent's exact child Session. */
export function deriveChildSessionDataKeyV1(parentDataKey: Uint8Array, sessionId: string): Uint8Array {
  requireKeyBytes(parentDataKey);
  return hkdf(sha256, parentDataKey, undefined, encodeUtf8(`happier:child-session-data-key:v1\0${sessionId}`), 32);
}

/** Fixed bytes for one Workflow step's Session start, so repeating the step repeats the same start. */
export function deriveWorkflowStepSessionSeedV1(runDataKey: Uint8Array, creationKey: string, purpose: string, length: number): Uint8Array {
  requireKeyBytes(runDataKey);
  return hkdf(sha256, runDataKey, undefined, encodeUtf8(`happier:workflow-step-session:v1\0${purpose}\0${creationKey}`), length);
}

/** Shows that a saved start holds this one Action. It says nothing about the start's other Actions. */
export function deriveArmedActionKeyV1(armKeySeed: Uint8Array, actionId: string): Uint8Array {
  requireKeyBytes(armKeySeed);
  return hkdf(sha256, armKeySeed, undefined, encodeUtf8(`happier:armed-action-key:v1\0${actionId}`), 32);
}

/** Seals the owner facts of a parent's child Session until the owner's own device rewrites them with its own key. */
export function deriveChildSessionOwnerFactsRootV1(parentDataKey: Uint8Array, sessionId: string): Uint8Array {
  requireKeyBytes(parentDataKey);
  return hkdf(sha256, parentDataKey, undefined, encodeUtf8(`happier:child-session-owner-facts:v1\0${sessionId}`), 32);
}

/** The pair another person's name for commits is sealed to: only the computer that runs this Session can derive it. */
export function deriveSessionGitIdentitySeedV1(input: Readonly<{ installationPrivateKey: Uint8Array; homeId: string; sessionId: string }>): Uint8Array {
  return hkdf(sha256, input.installationPrivateKey, undefined,
    encodeUtf8(JSON.stringify(['happier:session-git-identity:v1', input.homeId, input.sessionId])), 32);
}

export function deriveScopedWorkProofKeyV1(contentRoot: Uint8Array, scope: Readonly<{
  homeId: string; accountId: string; installationId: string;
}>): Uint8Array {
  const root = deriveContentRootChild(contentRoot, 'happier:guest-work-proof:v1');
  try {
    return deriveKey(root, 'Happier scoped work proof', [scope.homeId, scope.accountId, scope.installationId]);
  } finally {
    root.fill(0);
  }
}

type ArmedWorkflowRunScopeV1 = Readonly<{
  homeId: string; accountId: string; automationId: string;
}>;

export function deriveArmedWorkflowRunKeySeedV1(contentRoot: Uint8Array, scope: ArmedWorkflowRunScopeV1 & Readonly<{ machineId?: string }>): Uint8Array {
  const { homeId, accountId, automationId, machineId } = scope;
  const root = deriveContentRootChild(contentRoot, machineId === undefined ? 'happier:home-armed-run-key:v1' : 'happier:armed-run-key:v1');
  try {
    const path = [homeId, accountId, automationId];
    if (machineId !== undefined) path.push(machineId);
    return deriveKey(root, 'Happier armed Workflow', path);
  } finally {
    root.fill(0);
  }
}

export function deriveArmedWorkflowRunKeyV1(seed: Uint8Array, scope: ArmedWorkflowRunScopeV1 & Readonly<{ runId: string }>): Uint8Array {
  const { homeId, accountId, automationId, runId } = scope;
  return deriveKey(seed, 'Happier armed Workflow Run', [homeId, accountId, automationId, runId]);
}

/**
 * What one Run on another person's computer needs to seal its questions to the person who started it. Only the person's
 * own devices can derive it; it opens no other Run's questions.
 */
export function deriveWorkflowRunQuestionKeyV1(contentRoot: Uint8Array, run: Readonly<{ homeId: string; runId: string }>): Uint8Array {
  const root = deriveContentRootChild(contentRoot, 'happier:workflow_question_root:v1');
  try {
    return hkdf(sha256, root, undefined, encodeUtf8(JSON.stringify(['happier:workflow_question_run:v1', run.homeId, run.runId])), 32);
  } finally {
    root.fill(0);
  }
}

export function deriveRunStartChoicesReceiptKeyV1(contentRoot: Uint8Array, scope: Readonly<{
  serverIdentityId: string; accountId: string; installationId: string; runId: string;
}>): Uint8Array {
  return deriveContentRootChild(contentRoot, `happier:run_start_choices_receipt:v1:${JSON.stringify([
    scope.serverIdentityId, scope.accountId, scope.installationId, scope.runId,
  ])}`);
}

/** The key of one question of that Run and of its answer. */
export function deriveWorkflowQuestionDataKeyV1(runQuestionKey: Uint8Array, questionId: string): Uint8Array {
  requireKeyBytes(runQuestionKey);
  return hkdf(sha256, runQuestionKey, undefined, encodeUtf8(JSON.stringify(['happier:workflow_question:v1', questionId])), 32);
}

/** The ML-DSA-65 seed that signs what the person lets a limited API token do; see `embedSessionRecipientBindingV2`. */
export function deriveApiTokenPermissionSigningSeedV1(contentRoot: Uint8Array): Uint8Array {
  return deriveContentRootChild(contentRoot, 'happier:api-token-permission:ml-dsa-65:v1');
}

/**
 * The secret of a limited API token or an Embed. The person's own computer derives it again from the Account's content
 * root, so it can check the token's keyed hashes. The secret of a full-access token is random.
 */
export function deriveLimitedApiTokenSecretV1(contentRoot: Uint8Array, token: Readonly<{
  homeId: string; accountId: string; tokenId: string;
}>): Uint8Array {
  const root = deriveContentRootChild(contentRoot, 'happier:limited-api-token-secret:v1');
  try {
    return deriveKey(root, 'Happier limited API token secret', [token.homeId, token.accountId, token.tokenId]);
  } finally {
    root.fill(0);
  }
}

/** The secret of a token made by a limited token or an Embed. Its maker and the person's computers can derive it. */
export function deriveChildApiTokenSecretV1(makerSecret: Uint8Array, tokenId: string): Uint8Array {
  requireKeyBytes(makerSecret);
  return hkdf(sha256, makerSecret, undefined, encodeUtf8(`happier:child-api-token-secret:v1\0${tokenId}`), 32);
}

/** A token's keyed hash over what it says about a token it makes; see `apiTokenChildStatementV1`. */
export function deriveApiTokenChildStatementKeyV1(tokenSecret: Uint8Array): Uint8Array {
  requireKeyBytes(tokenSecret);
  return hkdf(sha256, tokenSecret, undefined, encodeUtf8('happier:api-token-child-statement-key:v1'), 32);
}

/** A token's keyed hash over each of its calls; see `sealLimitedApiTokenRequestV1`. */
export function deriveApiTokenCallProofKeyV1(tokenSecret: Uint8Array): Uint8Array {
  requireKeyBytes(tokenSecret);
  return hkdf(sha256, tokenSecret, undefined, encodeUtf8('happier:api-token-call-proof-key:v1'), 32);
}

export function deriveApiTokenBrokerSigningSeedV1(tokenSecret: Uint8Array): Uint8Array {
  requireKeyBytes(tokenSecret);
  return hkdf(sha256, tokenSecret, undefined, encodeUtf8('happier:api-token-broker-signing:ml-dsa-65:v1'), 32);
}

/**
 * The key of a deployment record that the owner's computer writes for another person. It is sealed to that person, and
 * only the owner's own devices can derive it again. The Home picks the record's id, so the key names its Environment too.
 */
export function deriveDeploymentReceiptDataKeyV1(contentRoot: Uint8Array, receipt: Readonly<{ environmentId: string; artifactId: string }>): Uint8Array {
  const root = deriveContentRootChild(contentRoot, 'happier:deployment_receipt_root:v1');
  try {
    return hkdf(sha256, root, undefined, encodeUtf8(JSON.stringify(['happier:deployment_receipt:v1', receipt.environmentId, receipt.artifactId])), 32);
  } finally {
    root.fill(0);
  }
}

/** The key of an Approval created with its Account's content root. */
export function deriveAccountApprovalDataKeyV1(contentRoot: Uint8Array, artifactId: string): Uint8Array {
  return deriveContentRootChild(contentRoot, `happier:approval_artifact:v1:${JSON.stringify(artifactId)}`);
}

/** The creator's private Discussion uses the same content key on every attempt with the same creation id. */
export function deriveDiscussionCreationDataKeyV1(contentRoot: Uint8Array, creation: Readonly<{
  homeId: string;
  accountId: string;
  creationLocalId: string;
}>): Uint8Array {
  const root = deriveContentRootChild(contentRoot, 'happier:discussion_creation_root:v1');
  try {
    return hkdf(sha256, root, undefined, encodeUtf8(JSON.stringify([
      'happier:discussion_creation:v1', creation.homeId, creation.accountId, creation.creationLocalId,
    ])), 32);
  } finally {
    root.fill(0);
  }
}

/** The key the person's app proves a remote assistant consent with; see `remoteAssistantConsentProof`. */
export function deriveRemoteAssistantConsentKeyV1(contentRoot: Uint8Array): Uint8Array {
  return deriveContentRootChild(contentRoot, 'happier:remote_assistant_consent:v1');
}

export function deriveAccountScopedCipherKeyV2(
  contentRoot: Uint8Array,
  kind: AccountScopedCipherKindV2,
): Uint8Array {
  return deriveContentRootChild(contentRoot, `happier:account_scoped_v2:${kind}`);
}

function ownedResourceIdTag(purpose: string, key: Uint8Array, random: Uint8Array): Uint8Array {
  const domain = encodeUtf8(`happier:${purpose}:id:v1\0`);
  const tag = hmac.create(sha256, key).update(domain).update(random).digest().subarray(0, 8);
  tag[0] = (tag[0]! & 0x3f) | 0x80;
  return tag;
}

export function makeOwnedResourceIdV1(purpose: string, key: Uint8Array, randomBytes: (length: number) => Uint8Array): string {
  const random = randomBytes(8).slice();
  if (random.length !== 8) throw new RangeError('Expected eight random bytes');
  random[6] = (random[6]! & 0x0f) | 0x40;
  const bytes = bytesToHex(random) + bytesToHex(ownedResourceIdTag(purpose, key, random));
  return `${bytes.slice(0, 8)}-${bytes.slice(8, 12)}-${bytes.slice(12, 16)}-${bytes.slice(16, 20)}-${bytes.slice(20)}`;
}

export function mayRecognizeOwnedResourceIdV1(resourceId: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(resourceId);
}

export function recognizesOwnedResourceIdV1(purpose: string, key: Uint8Array, resourceId: string): boolean {
  if (!mayRecognizeOwnedResourceIdV1(resourceId)) return false;
  const bytes = hexToBytes(resourceId.replaceAll('-', ''));
  return tweetnacl.verify(bytes.subarray(8), ownedResourceIdTag(purpose, key, bytes.subarray(0, 8)));
}
