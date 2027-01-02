import { timingSafeEqual } from 'node:crypto';

import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import type { ExternalActionExecutionAuthorizationBindingV1, ExternalActionRequestEnvelopeV2 } from '@happier-dev/protocol/actions/externalActionApi';
import { readOwnApiTokenKeylessSessionStatusTargetV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { openLimitedApiTokenRequestV1 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { API_TOKEN_MAKER_RULES_CHANGED_REFUSAL, API_TOKEN_RULES_CHANGED_REFUSAL } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { isSessionOpenRequestV1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';
import type { SessionEffectiveAccessV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { shareStatementNamesRecipientV1, type ShareStatementV1 } from '@happier-dev/protocol/teams/shareStatementV1';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { verifyRequesterAccountKeyProofV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import type { ProvenRequesterRequestV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createAccountKeyProofRequiredFailure, createOwnMachineAccountKeysFailure } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import type { AccountE2eeCustody } from '@happier-dev/sync-client';
import tweetnacl from 'tweetnacl';

import { resolveCliAccountContentStorageForIdentity } from '@/api/client/accountKvJsonTransport';
import { lendStoredCredentialRecoveryHistory } from '@/api/client/storedCredentialRecoveryHistory';
import { openInstallationSealedDataKey } from '@/api/machine/openMachineInstallationDataKey';
import { resolveCliAccountScopedCryptoMaterial, resolveCliAccountScopedPredecessorMaterial } from '@/auth/accountScopedCryptoMaterial';
import { apiTokenEncryptionAccessRequired } from '@/auth/apiTokenDeploymentCustody';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { readPendingSessionWakeProofV1, type PendingSessionWakeProofBindingV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { decodeJwtPayload, readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { ResolveExternalActionEncryption } from '@/daemon/externalActions/executeExternalAction';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { preserveStoredCredentialsHostContext, readAccountE2eeCustody,
  type AccountEncryptionCredentials,
  type StoredCredentials } from '@/persistence';
import type { AdmittedRequesterSessionBootstrap } from './requesterSessionCredentials';

/** The installed keys without the recovery secret, which stays with the installed sign-in. */
function projectInstalledAccountKeys(installed: StoredCredentials, custody: AccountE2eeCustody = 'active'):
  Exclude<AccountEncryptionCredentials, { type: 'legacy' }> | null {
  if (!installed.encryption || readAccountE2eeCustody(installed) !== custody) return null;
  const { encryption } = installed;
  if (encryption.type !== 'legacy') return encryption;
  const contentRoot = deriveAccountContentRootV2(encryption.secret);
  if (encryption.recoveryLocator) return { type: 'rotatedContent', contentRoot, recoveryLocator: encryption.recoveryLocator,
    ...(encryption.legacyContentKey ? { legacyContentKey: encryption.legacyContentKey } : {}) };
  const machineKey = resolveAccountContentSecretKey(encryption);
  return { type: 'dataKey', machineKey, publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey, contentRoot };
}

/** What shows that a request is this computer's own person's work. */
export type OwnMachineRequestEvidence =
  /** The received request with the sender's proof. */
  | Readonly<{ kind: 'request'; proven: ProvenRequesterRequestV1 }>
  /** This computer's own private record of work it admitted before; the record holds the person's key. */
  | Readonly<{ kind: 'custody' }>;

/**
 * Whether this Session process is signed in as someone else than the person whose Machine it runs on. Private
 * custody that doesn't name the Machine's Account counts as someone else's: its owner's files must not be used.
 */
export function isSignedInOnAnotherAccountsMachine(
  installed: Pick<StoredCredentials, 'token' | 'requesterSessionCredentialScope'>,
): boolean {
  const session = installed.requesterSessionCredentialScope?.requesterSession;
  return session !== undefined && session.machineAdmission?.custodianAccountId !== readAccountIdFromToken(installed.token);
}

/**
 * The installed sign-in identifies the Machine's Account at requester ingress. A guest's own Session process
 * is signed in as the guest; there the daemon's private custody names whose Machine it is.
 */
export function admitOwnMachineAccount(
  installed: Pick<StoredCredentials, 'token' | 'requesterSessionCredentialScope'> | null | undefined,
  requesterAccountId: string,
  reportedCustodianAccountId: string | undefined,
): boolean {
  const signedInAccountId = installed ? readAccountIdFromToken(installed.token) : null;
  const localAccountId = installed?.requesterSessionCredentialScope?.requesterSession?.machineAdmission?.custodianAccountId
    ?? signedInAccountId;
  if (localAccountId && reportedCustodianAccountId !== undefined && reportedCustodianAccountId !== localAccountId) {
    throw createActionExecuteFailureError({
      ok: false, errorCode: 'target_not_local',
      error: "The Home's Machine owner does not match this Machine's installed Account.",
      effectAttempted: false,
    });
  }
  return localAccountId === requesterAccountId && signedInAccountId === requesterAccountId;
}

/**
 * Whether this computer's own sign-in can carry a start for this Account: it is the same Account and holds the same keys.
 * The caller decides whose work it is. Keys are compared with the ones the work holds, or with the ones the Home publishes.
 */
export async function installedSignInCarriesAccount(
  installed: StoredCredentials, accountId: string,
  keys: Readonly<{ held: StoredCredentials; mode: AdmittedRequesterSessionBootstrap['accountEncryptionMode'] }>
    | Readonly<{ published: Parameters<typeof admitRotatedAccountContent>[0] }>,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!admitOwnMachineAccount(installed, accountId, undefined)) return false;
  if ('published' in keys) return await admitRotatedAccountContent(keys.published, installed, 'exclude', signal) !== null;
  if (keys.mode === 'plain') return true;
  const [held, own] = [keys.held, installed].map(credentials => {
    const account = projectInstalledAccountKeys(credentials);
    return account && (account.type === 'rotatedContent' ? account.contentRoot : account.machineKey);
  });
  return !!held && !!own && held.length === own.length && timingSafeEqual(held, own);
}

/**
 * Whether the work that starts a Session belongs to the person signed in on this computer, so the Session runs on the
 * installed sign-in like one they start by hand. Work that carries an API token itself keeps that token's custody.
 */
export async function startsOnInstalledSignIn(
  installed: StoredCredentials | null | undefined,
  work: Pick<AdmittedRequesterSessionBootstrap, 'credentials' | 'attribution' | 'accountEncryptionMode' | 'allowNativeAccountCredentials'>,
): Promise<boolean> {
  if (!installed || !work.allowNativeAccountCredentials) return false;
  const kind = readAuthTokenProvenance(decodeJwtPayload(work.credentials.token), { allowLegacyHome: true })?.provenance.kind;
  return (kind === 'account' || kind === 'terminal')
    && await installedSignInCarriesAccount(installed, work.attribution.accountId, { held: work.credentials, mode: work.accountEncryptionMode });
}

/** An encrypted Machine can confirm a request against only its installed Account credential. */
export function requireOwnMachineAccountKeyProof(installed: StoredCredentials, proven: ProvenRequesterRequestV1): void {
  const failure = readOwnMachineAccountKeyProofFailure(installed, proven);
  if (failure) throw createActionExecuteFailureError(failure);
}

function readOwnMachineAccountKeyProofFailure(installed: StoredCredentials, proven: ProvenRequesterRequestV1) {
  const accepts = resolveAccountProofKeys(installed);
  if ((!accepts.contentKey && !accepts.contentRoot) || (accepts.contentKey && proven.proof && 'contentRoot' in proven.proof)) {
    return createOwnMachineAccountKeysFailure();
  }
  return verifyRequesterAccountKeyProofV1({ request: proven.request, proof: proven.proof, accepts })
    ? null : createAccountKeyProofRequiredFailure();
}

/** The exact conversation an Agent keeps in its own files on this computer. */
export type OwnSessionLocalConversation = Readonly<{ vendorResumeId: string; cwd: string }>;

/**
 * Whether this computer may start a Session of its own encrypted Account although nobody here asked for it. The Account
 * itself must have made the key for this Session, or the sender must have proved the request, or the Agent's local
 * files must hold the exact conversation.
 */
export async function admitUnattendedOwnSessionStart(input: Readonly<{
  accountMadeSessionKey: boolean;
  hasSenderProof?: () => boolean;
  /** Only reads the local Agent transcript. Absent when the ids and the messages are not under one key. */
  verifyLocalNativeResume?: () => Promise<OwnSessionLocalConversation | null>;
}>): Promise<Readonly<{ nativeResume?: OwnSessionLocalConversation }> | null> {
  if (input.accountMadeSessionKey || input.hasSenderProof?.()) return {};
  const nativeResume = await input.verifyLocalNativeResume?.();
  return nativeResume ? { nativeResume } : null;
}

/**
 * Whether the message a Home says is waiting may start this person's Agent. Someone with only the Account's public key
 * can seal a Session key and a message, so opening the message counts only under a key the Account itself made for this
 * Session. Other keys need the sender's Account proof, or a local conversation named by metadata under the same key as
 * the message. The Home can write a Plain Session's message itself, so only the proof counts there.
 */
export async function admitOwnEncryptedPendingWake(input: Readonly<{
  installed: StoredCredentials;
  message: unknown;
  accountMadeSessionKey: boolean;
  binding: PendingSessionWakeProofBindingV1 | null;
  guest?: Readonly<{
    accountId: string;
    statement: ShareStatementV1 | undefined;
    readCurrentAccess: () => Promise<SessionEffectiveAccessV1 | null>;
  }>;
  verifyLocalNativeResume?: () => Promise<OwnSessionLocalConversation | null>;
}>): Promise<Readonly<{ nativeResume?: OwnSessionLocalConversation }> | null> {
  const { message, binding, guest } = input;
  const isUserMessage = typeof message === 'object' && message !== null && 'role' in message && message.role === 'user';
  if (!isUserMessage && !isSessionOpenRequestV1(message)) return null;
  const decision = await admitUnattendedOwnSessionStart({
    accountMadeSessionKey: input.accountMadeSessionKey,
    hasSenderProof: () => {
      const proven = !guest && binding ? readPendingSessionWakeProofV1(message, binding) : null;
      return proven !== null && !readOwnMachineAccountKeyProofFailure(input.installed, proven);
    },
    ...(input.verifyLocalNativeResume ? { verifyLocalNativeResume: input.verifyLocalNativeResume } : {}),
  });
  if (!decision) return null;
  if (guest) {
    const { accountId, statement } = guest;
    if (!statement) return null;
    const access = await guest.readCurrentAccess();
    if (!access?.capabilities.submitAgentInput
      || !(shareStatementNamesRecipientV1(statement, { kind: 'account', accountId })
        || access.sources.some(source => (source.kind === 'team' || source.kind === 'group')
          && shareStatementNamesRecipientV1(statement, { kind: 'team', teamId: source.teamId })))) return null;
  }
  return decision;
}

/**
 * A requester's sign-in arrives without Account keys. On their own Machine the daemon adds the keys it already holds,
 * after a proof or when reopening its own private record of admitted work. Both sign-ins must name the same Account.
 * API tokens and restricted credentials never receive these keys.
 */
export async function attachOwnMachineAccountKeys(input: Readonly<{
  requester: StoredCredentials;
  requesterAccountId: string;
  installed: StoredCredentials | null | undefined;
  evidence: OwnMachineRequestEvidence;
  onAccountKeyProofChecked?: () => void;
}>): Promise<StoredCredentials> {
  const { requester, requesterAccountId, installed, evidence } = input;
  const kind = readAuthTokenProvenance(decodeJwtPayload(requester.token), { allowLegacyHome: true })?.provenance.kind;
  if (kind !== 'account' && kind !== 'terminal') return requester;
  if (!installed || readAccountIdFromToken(installed.token) !== requesterAccountId
    || readAccountIdFromToken(requester.token) !== requesterAccountId) {
    throw createActionExecuteFailureError(createOwnMachineAccountKeysFailure());
  }
  const encryption = projectInstalledAccountKeys(installed);
  if (!encryption) throw createActionExecuteFailureError(createOwnMachineAccountKeysFailure());
  if (evidence.kind === 'request') {
    requireOwnMachineAccountKeyProof(installed, evidence.proven);
    input.onAccountKeyProofChecked?.();
  }
  else if (readAccountE2eeCustody(requester) !== 'active') {
    throw createActionExecuteFailureError(createAccountKeyProofRequiredFailure());
  }
  return lendStoredCredentialRecoveryHistory(installed, preserveStoredCredentialsHostContext(requester, { ...requester, encryption }));
}

/**
 * A Plain Account's request to continue an older encrypted Session. When it proves the key this computer kept, that key
 * reads the older Session for this one request. The sign-in the request runs on stays without keys. Undefined without a
 * kept key or a matching proof.
 */
export function readOlderSourceCredentials(input: Readonly<{
  requester: StoredCredentials;
  installed: StoredCredentials | null | undefined;
  proven: ProvenRequesterRequestV1;
}>): StoredCredentials | undefined {
  const { requester, installed, proven } = input;
  const accountId = readAccountIdFromToken(requester.token);
  const encryption = installed && accountId !== null && readAccountIdFromToken(installed.token) === accountId
    ? projectInstalledAccountKeys(installed, 'historical') : null;
  if (!installed || !encryption || !verifyRequesterAccountKeyProofV1({ request: proven.request, proof: proven.proof,
    accepts: resolveAccountProofKeys(installed, 'historical') })) return undefined;
  return preserveStoredCredentialsHostContext(requester, { ...requester, encryption, accountE2eeCustody: 'historical' });
}

/** Whether the held keys are the Account's current ones: the current root after a replacement, else its content key. */
export async function holdsCurrentAccountKeys(
  currentness: Parameters<typeof resolveCliAccountContentStorageForIdentity>[0]['currentness'],
  credentials: StoredCredentials, signal?: AbortSignal,
): Promise<boolean> {
  if (currentness.mode !== 'e2ee' || !credentials.encryption) return false;
  if (currentness.rotatedContentKeyFingerprint) return await admitRotatedAccountContent(currentness, credentials, 'exclude', signal) !== null;
  if (!currentness.contentKeyFingerprint) return true;
  const material = resolveCliAccountScopedPredecessorMaterial(credentials);
  return material !== null && computeAccountEncryptionMigrateKeyFingerprintV1(
    tweetnacl.box.keyPair.fromSecretKey(resolveAccountContentSecretKey(material)).publicKey) === currentness.contentKeyFingerprint;
}

/** Current-root custody for a rotated Account, proven by the canonical storage owner; null when it is not held. */
export async function admitRotatedAccountContent(
  currentness: Parameters<typeof resolveCliAccountContentStorageForIdentity>[0]['currentness'],
  credentials: StoredCredentials, predecessor: 'read' | 'exclude', signal?: AbortSignal,
  historyScope?: Pick<Parameters<typeof resolveCliAccountContentStorageForIdentity>[0], 'predecessorHistoryHome' | 'shouldContinue'>,
) {
  try {
    return await resolveCliAccountContentStorageForIdentity({ currentness, credentials, predecessor, signal, ...historyScope });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'account_storage_currentness_unavailable') return null;
    throw error;
  }
}

/**
 * A limited API token's call on its owner's computer. The owner's statement and the token's keyed hash travel sealed with
 * the call; the Home can add neither. An exact Session call must prove its key unless the verified grant is for a
 * content-free Status read. The call then runs without the Account's keys. Null means the call isn't proven.
 */
export async function openOwnLimitedTokenRequest(input: Readonly<{
  envelope: ExternalActionRequestEnvelopeV2;
  binding: ExternalActionExecutionAuthorizationBindingV1;
  own: Pick<NonNullable<Awaited<ReturnType<ResolveExternalActionEncryption>>>, 'serverIdentityId' | 'accountContentEncryption' | 'readOwnSessionDataKey'>;
  signal?: AbortSignal;
}>) {
  const { envelope, binding, own } = input;
  const installation = readInstallationIdentityIfExistsSync();
  const contentRoot = own.accountContentEncryption ? resolveCliAccountScopedCryptoMaterial({ encryption: own.accountContentEncryption })?.contentRoot : undefined;
  const sealedKey = envelope.invocationKeys?.find(entry => entry.installationId === installation?.installationId)?.encryptedKey;
  if (!installation || !contentRoot || !sealedKey || !('credentialId' in binding) || envelope.pluginInvocation
    || binding.accountEncryptionMode !== 'e2ee' || binding.accountId !== binding.custodianAccountId
    || binding.serverIdentityId !== own.serverIdentityId || binding.installationId !== installation.installationId
    || binding.homeMcp || binding.sessionActionOrigin || binding.workflowActionOrigin) return null;
  const { accountId, serverIdentityId, credentialId, actionId, requestId, target, machineId } = binding;
  const invocationKey = await openInstallationSealedDataKey({ envelope: sealedKey, scope: { purpose: 'external-action-request', requestId },
    homeServerIdentityId: serverIdentityId, accountId, machineId, installation });
  if (!invocationKey) return null;
  const opened = await openLimitedApiTokenRequestV1({ envelope, invocationKey, contentRoot, homeGrant: binding.grant, nowMs: Date.now(),
    binding: { serverIdentityId, accountId, credentialId, actionId, requestId, target },
    computer: { machineId, installationId: installation.installationId }, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
  if (opened === 'rules_changed' || opened === 'maker_rules_changed') {
    return { refusal: apiTokenEncryptionAccessRequired(opened === 'rules_changed'
      ? API_TOKEN_RULES_CHANGED_REFUSAL : API_TOKEN_MAKER_RULES_CHANGED_REFUSAL), invocationKey };
  }
  if (!opened) return null;
  if (target.kind !== 'session') return { ...opened, sessionDataKey: undefined, invocationKey, keylessSessionStatusTarget: undefined };
  const keylessSessionStatusTarget = readOwnApiTokenKeylessSessionStatusTargetV1(binding);
  if (keylessSessionStatusTarget) {
    if (!opened.sessionDataKey) return { ...opened, invocationKey, keylessSessionStatusTarget };
    opened.sessionDataKey.fill(0);
    invocationKey.fill(0);
    return null;
  }
  const ownSessionKey = opened.sessionDataKey ? await own.readOwnSessionDataKey?.(target.sessionId, input.signal) : null;
  return ownSessionKey && opened.sessionDataKey && timingSafeEqual(ownSessionKey, opened.sessionDataKey)
    ? { ...opened, invocationKey, keylessSessionStatusTarget: undefined } : null;
}

export type ProvenOwnLimitedToken = Extract<NonNullable<Awaited<ReturnType<typeof openOwnLimitedTokenRequest>>>, { request: unknown }>;
