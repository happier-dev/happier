import { NATIVE_EMAIL_USAGE } from './nativeEmailHelp';
export { NATIVE_EMAIL_USAGE } from './nativeEmailHelp';
import { renewStoredCredentialsForActiveHome, renewStoredCredentialsForServerId } from '@/auth/refreshStoredCredentials';
import { presentNewRecoveryKey } from '@/auth/presentNewRecoveryKey';
import { fetchCliAuthEntry } from '@/auth/accountService/cliAuthEntryClient';
import { projectAuthenticationMethodCatalog } from '@happier-dev/cli-common/authentication/authMethodCatalog';
import { assertRecoveryKeySignInAllowed, RestrictedMachineRecoveryKeySignInError } from '@/auth/assertRecoveryKeySignInAllowed';
import * as z from 'zod/mini';
import axios from '@/api/client/credentialAxios';
import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';

import { createNativeEmailProvisionContinuationV1, NATIVE_AUTH_EMAIL_PRELOGIN_PATH_V1, NATIVE_AUTH_EMAIL_LOGIN_PATH_V1, NATIVE_AUTH_EMAIL_UNLOCK_PATH_V1, NATIVE_AUTH_EMAIL_PROVISION_PATH_V1, NATIVE_AUTH_EMAIL_VERIFY_REQUEST_PATH_V1, NATIVE_AUTH_PASSWORD_RESET_REQUEST_PATH_V1, NativeAuthEmailAcceptedResponseV1Schema, NativeEmailVerifyRequestV1Schema, NativePasswordResetRequestV1Schema, NativeEmailPasswordLoginResponseV1Schema, NativeEmailPasswordErrorResponseV1Schema, NativeEmailPasswordLoginRequestV1Schema, NativeEmailPasswordPreloginRequestV1Schema, NativeEmailPasswordPreloginResponseV1Schema, NativeEmailPasswordUnlockRequestV1Schema, NativeEmailPasswordUnlockResponseV1Schema, NativeEmailPasswordProvisionRequestV1Schema, NativeEmailPasswordProvisionResponseV1Schema } from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';
import { NATIVE_AUTH_PASSWORD_RESET_SUBMIT_PATH_V1, PlainPasswordResetSubmitResponseV1Schema, PlainPasswordResetSubmitRequestV1Schema, ACCOUNT_EMAIL_CHANGE_PATH_V1, AccountSecurityRouteErrorV1Schema, AccountPasswordMutationResponseV1Schema, AccountEmailChangeCompleteRequestV1Schema } from '@happier-dev/protocol/auth/accountSecurity';
import { normalizeVerifiedEmail } from '@happier-dev/protocol/auth/verifiedEmail';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/protocol/account/encryptionMode';
import { readAccountEncryptionOffAtMsV1 } from '@happier-dev/protocol/account/encryptionOffStatementV1';
import { parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { KeyChallengeV2AuthRequestSchema, KeyChallengeV2IssueResponseSchema, createKeyChallengeProofSigningInputV3 } from '@happier-dev/protocol/auth/keyChallenge';
import { deriveAccountMachineKeyFromRecoverySecret, type AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { AccountRecipientKeyUnavailableError, requireOwnAccountSealRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { readCliAccountRecoveryContentHistory } from '@/auth/readCliAccountRecoveryContentHistory';
import { acceptPasswordTextV1, decodePasswordCredentialFieldV1, encodePasswordCredentialFieldV1, PASSWORD_MIN_SCALARS_V1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { redactBugReportSensitiveText, registerSensitiveDiagnosticValues, type SensitiveDiagnosticValuesLease } from '@happier-dev/protocol/bugs/reports/redaction';

import { createHttpStatusError, isAuthenticationStatus, readHttpStatus, readServerRefusalCode } from '@/api/client/httpStatusError';
import { AccountEncryptionCurrentnessUnavailableError, fetchAccountEncryptionCurrentnessFromServer } from '@/api/client/accountEncryptionCurrentness';
import { confirmAccountSignInLogout } from '@/api/accountSignInLogout';
import { readKeyChallengeRefusal } from '@/auth/readKeyChallengeRefusal';
import { acceptSignInHome } from '@/api/client/savedHttpHomeAnswer';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { SESSION_CONTENT_ROOT_UPGRADE_COMMAND, SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { configuration } from '@/configuration';
import { CLI_HOME_UNREACHABLE_MESSAGE } from '@/auth/terminalAuthEnrollmentClient';
import { CredentialRequestRedirectError, parseApplicationUrl } from '@happier-dev/cli-common/homeTarget';
import { warnAboutPrivateHomeHttp } from '@/server/warnAboutPrivateHomeHttp';
import { resolveCurrentCliHomeTargetWithProfile } from '@/server/homeTarget';
import { resolveRecoveryHomeSelection, type RecoveryHomeAddress } from '@/configuration/serverSelection';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { fetchServerFeaturesSnapshot, isOlderHome, OLDER_HOME_CODE, OLDER_HOME_MESSAGE, readMissingHomeIdentityCause } from '@/features/serverFeaturesClient';
import { CliReloginRequiredError, StoredSignInAddressConflictError, readAccountE2eeCustody, readStoredCredentialCustodyForServerId, readStoredCredentials, saveHttpHomeIdentityId, writeCredentialsDataKey, writeCredentialsLegacy, writeCredentialsTokenOnly, writeRotatedTerminalCredentials, type StoredCredentials } from '@/persistence';
import { admitCliReportedAccountMode, CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import {
  deriveNativeEmailPasswordAuthenticationKey,
  deriveNativeEmailPasswordKeys,
  prepareNativeEmailPasswordSignInKey,
  openNativeEmailPasswordEnvelope,
  openRotatedNativeEmailPasswordEnvelope,
  passwordEnvelopeKdfsEqual,
  prepareNativeEmailPasswordCredential,
} from '@/auth/nativeEmailPasswordCrypto';
import { assertCommandArguments, readFlagValue, readRawFlagValue } from '@/cli/commands/shared/argvFlags';
import { printJsonEnvelope, wantsJson, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { applyServerSelectionFromArgs } from '@/server/serverSelection';
import { formatDifferentHomeRefusal, getServerProfile, ServerProfileIdentityMismatchError } from '@/server/serverProfiles';
import { isInteractiveTerminal, promptInput, promptSecretInput } from '@/terminal/prompts/promptInput';
import { promptMultipleChoice } from '@/terminal/prompts/promptMultipleChoice';
import { confirmSignInRemoval } from './confirmSignInRemoval';
import { confirmKeepEncryptionKeys, saveCliPlainAccountAcceptance } from './keepEncryptionKeys';
import { logger } from '@/ui/logger';
import { isMachineLimitReachedError, isMachineSignInRefusedError } from '@/api/machine/machineRegistrationErrors';
import { projectSafeAuthError } from './errorDiagnostic';
import type { SignInFailure } from './exitCodes';
import { expandAuthSecretsFromStdin } from './stdinSecrets';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';


class NativeEmailCommandError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    const messages: Readonly<Record<string, string>> = {
      unsupported: 'This Home does not support this operation. Update it and try again.',
      [OLDER_HOME_CODE]: OLDER_HOME_MESSAGE,
      home_not_selected: `No Home is selected. Run ${readCliToolName()} server set --server-url <address> first.`,
      home_unreachable: CLI_HOME_UNREACHABLE_MESSAGE,
      not_authenticated: `Run ${readCliToolName()} auth login for the selected Home first.`,
      present_user_required:
        'Use the selected Home\u2019s stored interactive login. API tokens cannot change email or passwords.',
      invalid_arguments: NATIVE_EMAIL_USAGE,
      authentication_failed: 'Sign-in failed. Check your sign-in details and the selected Home, then try again.',
      'home-address-mismatch': `This Home gives a different address as its own. If you reach it over https or on this computer (localhost), run ${readCliToolName()} auth login instead. Otherwise repeat this command with --server-url <the Home\u2019s own address> --local-server-url <the address you use> --persist.`,
      'home-identity-mismatch': 'The sign-in challenge belongs to a different Home identity. Check the selected Home before trying again.',
      cancelled: 'The email operation was cancelled before any change began.',
      'account-disabled': 'This Account is disabled. Contact a Home administrator.',
      'method_not_available': 'Email/password is not available for this operation on the selected Home.',
      'invalid-token': 'This link is invalid, expired, or already used. Request a new one.',
      'not-eligible': 'This operation is no longer eligible. Return to the selected Home and try again.',
      terms_acceptance_required: 'Read https://docs.happier.dev/legal/terms and retry with --accept-terms. Happier Cloud provides tools, not managed IT. Liability is capped at the greater of US$100 or the fees you paid in the prior 12 months, subject to the stated legal exceptions.',
      password_hash_overloaded: 'The Home is temporarily unable to process passwords. Try again shortly.',
      challenge_unavailable: 'The Home could not issue the required key challenge. Try again.',
      history_unavailable: 'This Home could not verify the Account recovery history. Retry with your current recovery key.',
      invalid_reset: 'This password reset link is invalid, expired, or already used. Request a new one.',
      verification_invalid: 'This email verification link is invalid, expired, or already used. Request a new one.',
    };
    super(message ?? messages[code] ?? code);
  }
}

function assertNewPasswordAccepted(password: string): void {
  const accepted = acceptPasswordTextV1(password);
  if (accepted.accepted) {
    accepted.utf8.fill(0);
    return;
  }
  throw new NativeEmailCommandError('invalid_arguments', accepted.reason === 'too_few_scalars'
    ? `Choose a password with at least ${PASSWORD_MIN_SCALARS_V1} characters.`
    : accepted.reason === 'too_many_bytes'
      ? 'This password is too long. Choose a shorter one.'
      : 'This password contains characters that can\u2019t be used. Choose another one.');
}

function throwNativeResponseFailure(data: unknown, fallback = 'authentication_failed', status?: number): never {
  const parsed = NativeEmailPasswordErrorResponseV1Schema.safeParse(data);
  if (!parsed.success) {
    if (status !== undefined) {
      throw createHttpStatusError(status, 'The Home refused the key challenge.', readServerRefusalCode(data) ?? fallback);
    }
    throw new NativeEmailCommandError(fallback);
  }
  if (parsed.data.error === 'provider-required') {
    throw new NativeEmailCommandError(
      'provider-required',
      `This Account requires ${parsed.data.provider} authentication for this operation.`,
    );
  }
  throw new NativeEmailCommandError(parsed.data.error);
}

function throwAccountSecurityResponseFailure(data: unknown, fallback = 'authentication_failed'): never {
  const parsed = AccountSecurityRouteErrorV1Schema.safeParse(data);
  if (!parsed.success) throw new NativeEmailCommandError(fallback);
  if (parsed.data.error === 'provider-required') {
    throw new NativeEmailCommandError(
      'provider-required',
      `This Account requires ${parsed.data.provider} authentication for this operation.`,
    );
  }
  throw new NativeEmailCommandError(parsed.data.error);
}

function projectNativeCommandFailure(error: unknown, fallback: string): Readonly<{ code: string; message: string }> {
  if (error instanceof NativeEmailCommandError || error instanceof StoredSignInAddressConflictError
    || error instanceof CredentialRequestRedirectError || isMachineSignInRefusedError(error) || isMachineLimitReachedError(error)) return { code: error.code, message: error.message };
  if (
    (error instanceof Error && error.name === 'AbortError')
    || (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ERR_CANCELED')
  ) {
    return { code: 'cancelled', message: 'The operation was cancelled before a local result was accepted.' };
  }
  return { code: fallback, message: fallback === 'authentication_failed' ? 'Authentication failed.' : 'The operation failed.' };
}

type ProvisionFinishingPhase = 'machine_registration' | 'credential_persistence';

/** The Home already holds the Account, so the person signs in instead of creating it again. */
function projectFailureAfterProvision(error: unknown, phase: ProvisionFinishingPhase, mode: 'plain' | 'e2ee') {
  const diagnostic = projectSafeAuthError(error);
  const code = projectNativeCommandFailure(error, '').code || String(diagnostic.code ?? `${phase}_failed`);
  const reason = [code, ...(diagnostic.serverCode ? [diagnostic.serverCode] : []), ...(diagnostic.status ? [`HTTP ${diagnostic.status}`] : [])].join(', ');
  const step = phase === 'machine_registration' ? 'this computer could not be registered' : 'the sign-in could not be finished on this computer';
  return {
    code,
    message: `The Account was created, but ${step} (${reason}). `
      + `Do not create it again. Sign in with the same email and password, and the same --server option if you used one: ${readCliToolName()} auth login --email <email>`
      + (mode === 'e2ee' ? '. Keep that password so you can unlock this Account on another device.' : ''),
    phase,
    accountCreated: true,
    ...(diagnostic.status ? { status: diagnostic.status } : {}),
    ...(diagnostic.serverCode ? { serverCode: diagnostic.serverCode } : {}),
  };
}

type CapturedNativeAttempt = Readonly<{
  serverId: string;
  serverUrl: string;
  serverApiUrl: string;
  serverIdentityId: string;
  normalizedEmail: string;
  redirect?: 'error';
  invitationToken: string | null;
  /** Configuration still names the saved route until a moved Home signs in. */
  startingAddress?: RecoveryHomeAddress;
}>;

function readSecretFlagOrPrompt(args: readonly string[], flag: string, prompt: string, jsonMode: boolean): Promise<string> {
  // Secret values are never identifier-shaped CLI data. In particular,
  // password bytes must not be trimmed or normalized before the canonical
  // password acceptance owner receives them.
  const direct = readRawFlagValue(args, flag);
  if (direct && direct.length > 0) return Promise.resolve(direct);
  if (jsonMode) {
    throw new NativeEmailCommandError(
      'invalid_arguments',
      `Option ${flag} requires a value in --json mode. Pass ${flag} <value>.`,
    );
  }
  return promptSecretInput(prompt).then((entered) => {
    if (!entered) throw new NativeEmailCommandError('invalid_arguments', NATIVE_EMAIL_USAGE);
    return entered;
  });
}

function assertStillCaptured(captured: CapturedNativeAttempt): void {
  // Late work from another Home or email cannot authenticate this attempt.
  // Server selection is process-global; a concurrent selection change between
  // prelogin and credential persistence must not land credentials for the
  // wrong Home.
  const address = captured.startingAddress ?? { serverUrl: captured.serverUrl, apiServerUrl: captured.serverApiUrl };
  if (
    configuration.activeServerId !== captured.serverId
    || configuration.serverUrl !== address.serverUrl
    || resolveServerHttpBaseUrl() !== address.apiServerUrl
  ) {
    throw new NativeEmailCommandError(
      'cancelled',
      'The selected Home changed during sign-in. Credentials were not changed; run the command again for the intended Home.',
    );
  }
}

/** Signing in here is the person's choice of Home for this address, including a reinstalled one. */
async function saveSignedInHome(home: CapturedNativeAttempt): Promise<void> {
  await saveHttpHomeIdentityId({ serverId: home.serverId, serverUrl: home.serverApiUrl,
    homeServerIdentityId: home.serverIdentityId, replace: true });
}

async function readNativeSignInKeptEnrollment() {
  return configuration.serverUrl ? (await resolveCurrentCliHomeTargetWithProfile()).keptEnrollment : null;
}

async function captureNativeAttempt(args: readonly string[], email: string): Promise<CapturedNativeAttempt> {
  const normalized = normalizeVerifiedEmail(email);
  if (!normalized) throw new NativeEmailCommandError('invalid_arguments', NATIVE_EMAIL_USAGE);
  const serverId = configuration.activeServerId;
  const serverUrl = configuration.serverUrl;
  const serverApiUrl = resolveServerHttpBaseUrl();
  const keptEnrollment = await readNativeSignInKeptEnrollment();
  const redirect = serverApiUrl === keptEnrollment?.applicationUrl ? keptEnrollment.redirect : undefined;
  const snapshot = await fetchServerFeaturesSnapshot({ serverUrl: serverApiUrl, redirect });
  const serverIdentityId =
    snapshot.status === 'ready' ? snapshot.features.capabilities.serverIdentity.serverIdentityId?.trim() ?? '' : '';
  if (!serverIdentityId) throw new NativeEmailCommandError(readMissingHomeIdentityCause(serverUrl, snapshot));
  if (isOlderHome(snapshot)) throw new NativeEmailCommandError(OLDER_HOME_CODE);
  parseApplicationUrl(serverApiUrl);
  acceptSignInHome(serverApiUrl);
  const invitationToken = readFlagValue(args, '--invitation-token');
  return {
    serverId,
    serverUrl,
    serverApiUrl,
    serverIdentityId,
    normalizedEmail: normalized.normalizedEmail,
    redirect,
    invitationToken: invitationToken && invitationToken.length > 0 ? invitationToken : null,
  };
}

async function postNative(params: Readonly<{
  path: string;
  body: unknown;
  serverApiUrl: string;
  signal?: AbortSignal;
  token?: string;
}>): Promise<{ status: number; data: unknown }> {
  const response = await axios.post<unknown>(`${params.serverApiUrl}${params.path}`, params.body, {
    headers: { 'Content-Type': 'application/json', ...(params.token ? { Authorization: `Bearer ${params.token}` } : {}) },
    ...(params.signal ? { signal: params.signal } : {}),
    validateStatus: () => true,
  });
  return { status: response.status, data: response.data };
}

async function recoverNativeOriginalContentKey(input: Readonly<{
  captured: CapturedNativeAttempt;
  accountId: string;
  token: string;
  secret: Uint8Array;
  locator: Uint8Array;
  signal?: AbortSignal;
}>): Promise<Uint8Array> {
  const { captured, accountId, token, secret, locator, signal } = input;
  const contentRoot = deriveAccountContentRootV2(secret);
  const xWingSeed = deriveAccountXWingSeedV1(contentRoot);
  try {
    const recipient = await createXWingDraft11Recipient(xWingSeed);
    recipient.secretKey.fill(0);
    const history = await readCliAccountRecoveryContentHistory({
      homeId: captured.serverIdentityId, accountId, locator, contentRoot,
      read: async (path, body) => {
        const response = await postNative({ path, body, serverApiUrl: captured.serverApiUrl, token, signal });
        if (response.status !== 200) throw new NativeEmailCommandError('history_unavailable');
        return response.data;
      },
    });
    if (!history) throw new NativeEmailCommandError('history_unavailable');
    if (history.accountXWingPublicKey !== encodeBase64(recipient.publicKey, 'base64url')) {
      history.legacyContentKey.fill(0);
      throw new NativeEmailCommandError('history_unavailable');
    }
    return history.legacyContentKey;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof NativeEmailCommandError) throw error;
    throw new NativeEmailCommandError('history_unavailable');
  } finally {
    xWingSeed.fill(0);
    contentRoot.fill(0);
  }
}

class InvalidNativeAccountProof extends NativeEmailCommandError {
  constructor() {
    super('authentication_failed');
  }
}

async function assertNativeChallengeSignable(input: Readonly<{
  captured: CapturedNativeAttempt;
  challenge: import('@happier-dev/protocol').KeyChallengeV2IssueResponse;
  signal?: AbortSignal;
}>): Promise<void> {
  const refusal = await readKeyChallengeRefusal({
    challenge: input.challenge,
    serverIdentityId: input.captured.serverIdentityId,
    serverUrl: input.captured.serverUrl,
    endpointUrl: input.captured.serverApiUrl,
    redirect: input.captured.redirect,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (refusal) throw new NativeEmailCommandError(refusal);
}

async function redeemNativeAccountKeyChallenge(input: Readonly<{
  captured: CapturedNativeAttempt;
  expectedAccountId?: string;
  requireExistingAccount?: true;
  credentialKind?: 'account';
  challenge: import('@happier-dev/protocol').KeyChallengeV2IssueResponse;
  proofSuite?: 'ml-dsa-65';
  secret: Uint8Array;
  locator?: Uint8Array;
  signal?: AbortSignal;
  /** Called on a successful or uncertain reply, before decoding the token. */
  onPossibleProvision?: (outcome: 'created' | 'unanswered') => void;
}>): Promise<string> {
  await assertNativeChallengeSignable(input);
  const keyPair = input.locator ? null : tweetnacl.sign.keyPair.fromSeed(input.secret);
  const locator = input.locator ?? keyPair!.publicKey;
  const proofSuite = input.locator ? 'ml-dsa-65' : input.proofSuite ?? 'ed25519';
  const credentialKind = input.credentialKind ?? 'terminal';
  const challenge = {
    ...input.challenge,
    ...(input.expectedAccountId ? { expectedAccountId: input.expectedAccountId } : {}),
    ...(input.locator || input.requireExistingAccount ? { requireExistingAccount: true as const } : {}),
  };
  const request = await (async () => {
    try {
      const signingInput = createKeyChallengeProofSigningInputV3({
        proofSuite, purpose: 'account', credentialKind, locator, challenge,
      });
      const signature = proofSuite === 'ml-dsa-65'
        ? await (await import('@happier-dev/protocol/crypto/accountMlDsa65')).signInitialAccountMlDsa65Proof(
            signingInput, input.secret, randomBytes)
        : tweetnacl.sign.detached(signingInput, keyPair!.secretKey);
      let legacyBinding: Readonly<{ contentPublicKey: string; contentPublicKeySig: string }> | undefined;
      // An Account with an ML-DSA-65 key has its content key stored already.
      if (keyPair && proofSuite === 'ed25519') {
        const contentPrivateKey = deriveAccountMachineKeyFromRecoverySecret(input.secret);
        try {
          const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(contentPrivateKey).publicKey;
          legacyBinding = {
            contentPublicKey: encodeBase64(contentPublicKey),
            contentPublicKeySig: encodeBase64(signAccountContentKeyBindingV1({
              accountSigningSecretKey: keyPair.secretKey, contentPublicKey,
            })),
          };
        } finally {
          contentPrivateKey.fill(0);
        }
      }
      return KeyChallengeV2AuthRequestSchema.parse({
        ...(credentialKind === 'terminal' ? { credentialKind } : {}),
        challengeId: input.challenge.challengeId,
        publicKey: encodeBase64(locator),
        signature: encodeBase64(signature),
        proofSuite,
        ...legacyBinding,
        ...(input.expectedAccountId ? { expectedAccountId: input.expectedAccountId } : {}),
        ...(challenge.requireExistingAccount ? { requireExistingAccount: true } : {}),
      });
    } finally {
      keyPair?.secretKey.fill(0);
    }
  })();
  if (input.onPossibleProvision) {
    input.signal?.throwIfAborted();
    assertStillCaptured(input.captured);
  }
  const response = await postNative({
    path: '/v1/auth',
    body: request,
    serverApiUrl: input.captured.serverApiUrl,
    ...(input.signal ? { signal: input.signal } : {}),
  }).catch((error: unknown) => {
    input.onPossibleProvision?.('unanswered');
    throw error;
  });
  if (response.status >= 500) input.onPossibleProvision?.('unanswered');
  if (response.status < 200 || response.status >= 300) {
    if (response.status === 401 && response.data && typeof response.data === 'object'
      && 'error' in response.data && response.data.error === 'Invalid signature') {
      throw new InvalidNativeAccountProof();
    }
    throwNativeResponseFailure(response.data, 'authentication_failed', input.requireExistingAccount ? response.status : undefined);
  }
  input.onPossibleProvision?.('created');
  // /v1/auth includes `success: true`; the native-email finalizer's response
  // schema is strict and only describes its own { token } endpoint.
  return (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.unknown() }) as z.ZodMiniObject<T['shape'], z.core.$loose>)(NativeEmailPasswordLoginResponseV1Schema).parse(response.data).token;
}

async function issueHomeAccountKeyChallenge(input: Readonly<{
  captured: CapturedNativeAttempt;
  expectedAccountId?: string;
  signal?: AbortSignal;
}>) {
  input.signal?.throwIfAborted();
  assertStillCaptured(input.captured);
  const issued = await postNative({
    path: '/v1/auth/challenge',
    body: input.expectedAccountId ? { expectedAccountId: input.expectedAccountId } : {},
    serverApiUrl: input.captured.serverApiUrl,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (issued.status < 200 || issued.status >= 300) throwNativeResponseFailure(issued.data, 'challenge_unavailable', issued.status);
  const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.data);
  assertStillCaptured(input.captured);
  return challenge;
}

/** Bind an explicit recovery sign-in to the current Home without provisioning an Account. */
type ExistingAccountRecoverySignIn = Readonly<{
  /** A person who proves their recovery key signs in as the Account. Background sign-ins stay terminals. */
  credentialKind?: 'account';
  secret: Uint8Array;
  expectedAccountId?: string;
  locator?: Uint8Array;
  signal?: AbortSignal;
}>;

type SelectedRecoveryHome = Readonly<{
  serverApiUrl: string;
  serverIdentityId: string;
  /** The Home's own address, when this computer selected it by another one. */
  canonicalServerUrl?: string;
  redirect?: 'error';
}>;

function captureSelectedRecoveryHome(input: SelectedRecoveryHome): CapturedNativeAttempt {
  return {
    serverId: configuration.activeServerId,
    serverUrl: input.canonicalServerUrl ?? configuration.serverUrl,
    startingAddress: { serverUrl: configuration.serverUrl, apiServerUrl: input.serverApiUrl },
    serverApiUrl: input.serverApiUrl,
    serverIdentityId: input.serverIdentityId,
    redirect: input.redirect,
    normalizedEmail: '',
    invitationToken: null,
  };
}

export async function authenticateExistingAccountWithLegacySecret(input: ExistingAccountRecoverySignIn & SelectedRecoveryHome): Promise<string> {
  return (await authenticateExistingAccountRecoveryProof(input, captureSelectedRecoveryHome(input))).token;
}

/**
 * An Account this command just created needs two things only its recovery key can sign: the Account's recipient keys
 * and this registered computer's acknowledgement of them. Call it before that key is dropped.
 */
export async function finishCreatedAccountWithRecoverySecret(input: SelectedRecoveryHome & Readonly<{
  token: string;
  secret: Uint8Array;
  signal?: AbortSignal;
}>): Promise<boolean> {
  const { token, secret, signal } = input;
  const captured = captureSelectedRecoveryHome(input);
  const accountId = readAccountIdFromToken(token);
  if (!accountId) throw new NativeEmailCommandError('authentication_failed');
  await enrollWhileRecoverySecretHeld({ captured, accountId, token, secret, signal });
  return await acknowledgeMachineWhileRecoverySecretHeld({ captured, token, recovery: { secret }, signal });
}

/** The sign-in itself is good; only this computer's confirmation of the Account's keys is missing. */
export function formatUnfinishedEncryptionSetup(recoveryKeyHint = ''): string {
  return 'The encryption setup of this Account did not finish, so Sessions cannot start on this computer yet. '
    + `To finish it, run ${SESSION_CONTENT_ROOT_UPGRADE_COMMAND}${recoveryKeyHint}.`;
}

/** The registered Machine confirms the Account's keys while this process still holds the Account proof. Returns whether the Home has it. */
async function acknowledgeMachineWhileRecoverySecretHeld(input: Readonly<{
  captured: CapturedNativeAttempt;
  token: string;
  recovery: Readonly<{ secret: Uint8Array; locator?: Uint8Array }>;
  expected?: Readonly<{ machineId: string; installationId?: string }>;
  signal?: AbortSignal;
}>): Promise<boolean> {
  const { captured, token, recovery, expected, signal } = input;
  const [{ readCurrentMachineInstallation }, { upgradeOwnMachineContentRoot }] = await Promise.all([
    import('@/daemon/identity/currentMachineInstallation'),
    import('@/daemon/identity/upgradeMachineContentRoot'),
  ]);
  const installation = await readCurrentMachineInstallation();
  const persisted = await readStoredCredentialCustodyForServerId(captured.serverId);
  signal?.throwIfAborted();
  assertStillCaptured(captured);
  if (!installation || persisted?.token !== token
    || (expected && installation.machineId !== expected.machineId)
    || (expected?.installationId && installation.identity.installationId !== expected.installationId)) return false;
  return await upgradeOwnMachineContentRoot({
    installation, credentials: persisted, homeId: captured.serverIdentityId, serverId: captured.serverId,
    serverHttpBaseUrl: captured.serverApiUrl, signal: signal ?? new AbortController().signal, recovery,
  });
}

/** Enroll while the incumbent secret is still available. */
async function enrollWhileRecoverySecretHeld(input: Readonly<{
  captured: CapturedNativeAttempt;
  accountId: string;
  token: string;
  secret: Uint8Array;
  proofSuite?: 'ml-dsa-65';
  /** A Plain Account gets its signing key alone. */
  signingKeyOnly?: boolean;
  signal?: AbortSignal;
}>): Promise<void> {
  const { captured, accountId, token, secret, proofSuite, signingKeyOnly, signal } = input;
  const { enrollAccountPqWithRecoverySecret } = await import('@/auth/enrollAccountPqFromStoredCredentials');
  await enrollAccountPqWithRecoverySecret({
    accountId,
    homeId: captured.serverIdentityId,
    serverBaseUrl: captured.serverApiUrl,
    token,
    recoverySecret: secret,
    signingKeyOnly,
    ...(signal ? { signal } : {}),
    credentialIsCurrent: async () => {
      if (signal?.aborted) return false;
      assertStillCaptured(captured);
      return true;
    },
    acquirePresentUserToken: async () => {
      const challenge = await issueHomeAccountKeyChallenge({ captured, expectedAccountId: accountId, signal });
      return Buffer.from(await redeemNativeAccountKeyChallenge({
        captured, challenge, expectedAccountId: accountId, credentialKind: 'account', secret, proofSuite, signal,
      }), 'utf8');
    },
  });
}

async function authenticateExistingAccountRecoveryProof(input: ExistingAccountRecoverySignIn, captured: CapturedNativeAttempt) {
  const redeem = async (proofSuite?: 'ml-dsa-65') => {
    const challenge = await issueHomeAccountKeyChallenge({
      captured, expectedAccountId: input.expectedAccountId, signal: input.signal,
    });
    return await redeemNativeAccountKeyChallenge({
      captured, challenge, expectedAccountId: input.expectedAccountId, secret: input.secret, locator: input.locator, requireExistingAccount: true,
      ...(input.credentialKind ? { credentialKind: input.credentialKind } : {}),
      ...(proofSuite ? { proofSuite } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  };
  let token: string;
  let proofSuite: 'ml-dsa-65' | undefined = 'ml-dsa-65';
  try {
    token = await redeem(proofSuite);
  } catch (error) {
    if (input.locator || input.expectedAccountId || !(error instanceof InvalidNativeAccountProof)) throw error;
    proofSuite = undefined;
    token = await redeem();
  }
  assertStillCaptured(captured);
  return { token, proofSuite };
}

/** Returns the failure of a sign-in that it already reported; every other command only reports. */
export async function handleAuthEmailNativeCommand(args: string[], signal?: AbortSignal): Promise<SignInFailure | void> {
  const subcommand = args[0];
  if (!subcommand || subcommand === 'help' || args.includes('--help')) {
    console.log(NATIVE_EMAIL_USAGE);
    return;
  }
  const commandArgs = args.slice(1);
  const readSignInArgs = () => expandAuthSecretsFromStdin(commandArgs);
  // Exhaustive dispatch by action ID. email_password never falls through to
  // mTLS or OAuth; unknown variants fail with a typed no-effect result.
  switch (subcommand) {
    case 'login':
      return await handleNativeLogin(await readSignInArgs(), signal);
    case 'provision':
      await handleNativeProvision(await readSignInArgs(), signal);
      return;
    case 'connect':
      await handleNativeConnect(commandArgs, signal);
      return;
    case 'verify-request':
      await handleVerifyRequest(await readSignInArgs(), signal);
      return;
    case 'reset-request':
      await handleResetRequest(await readSignInArgs(), signal);
      return;
    case 'reset-submit':
      await handleResetSubmit(await readSignInArgs(), signal);
      return;
    case 'recovery-key':
      return await handleRecoveryKey(await readSignInArgs(), signal);
    case 'change-complete':
      await handleEmailChangeComplete(commandArgs, signal);
      return;
    case 'change-request':
      await (await import('./accountSecurity.js')).handleAuthEmailCommand(args, signal);
      return;
    default:
      console.error(NATIVE_EMAIL_USAGE);
      process.exitCode = 1;
  }
}

/** Ends an unused sign-in. False when the Home didn't confirm it. */
export async function signOutUnusedSignIn(serverApiUrl: string, token: string): Promise<boolean> {
  return await runWithServerHttpBaseUrl(serverApiUrl, () =>
    confirmAccountSignInLogout(token, AbortSignal.timeout(configuration.sessionControlHttpTimeoutMs))).catch(() => false);
}

/** Registers this computer with the new email sign-in. A sign-in refused for its Machine is ended again. */
async function registerMachineForEmailSignIn(credentials: StoredCredentials, serverApiUrl: string): Promise<Readonly<{ machineId: string }>> {
  const { registerMachineWithAuthenticatedHomeRuntime } = await import('@/ui/auth');
  return await registerMachineWithAuthenticatedHomeRuntime({ credentials, forceNew: true, runtimeOrigin: serverApiUrl }).catch(async (error: unknown) => {
    if (isMachineSignInRefusedError(error) && !await signOutUnusedSignIn(serverApiUrl, credentials.token)) {
      console.error('Could not confirm sign-out of the incomplete email sign-in.');
    }
    throw error;
  });
}

/**
 * One saved sign-in per Home: asks before a sign-in of another Account replaces a key that may exist only here.
 * False means the person kept it. Signing in to the Account of the saved key again loses nothing.
 */
async function confirmReplacingSavedSignIn(input: Readonly<{
  serverId: string;
  /** Null: the Account doesn't exist yet. */
  accountId: string | null;
  args: readonly string[];
  json: boolean;
  signal?: AbortSignal;
}>): Promise<boolean> {
  const saved = await readStoredCredentialCustodyForServerId(input.serverId);
  if (saved && input.accountId && readAccountIdFromToken(saved.token) === input.accountId) return true;
  try {
    return await confirmSignInRemoval({
      serverIds: [input.serverId],
      yes: input.args.includes('--yes'),
      json: input.json,
      question: 'Continue and delete the recovery key from this computer?',
      signal: input.signal,
    });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'invalid_arguments') throw new NativeEmailCommandError('invalid_arguments', error.message);
    throw error;
  }
}

async function handleNativeLogin(args: string[], signal?: AbortSignal): Promise<SignInFailure | void> {
  const kind = 'auth_email_login';
  const jsonRequested = wantsJson(args);
  try {
    args = await applyServerSelectionFromArgs(args);
    signal?.throwIfAborted();
    assertCommandArguments(args, {
      usage: 'Usage: happier auth email login --email <email> --password <password> [--invitation-token <token>] [--yes] [--json]',
      startIndex: 0,
      booleanFlags: ['--json', '--yes'],
      valueFlags: ['--email', '--password', '--invitation-token'],
      maxPositionals: 0,
    });
    const emailFlag = readFlagValue(args, '--email');
    if (!emailFlag) throw new NativeEmailCommandError('invalid_arguments', NATIVE_EMAIL_USAGE);
    const captured = await captureNativeAttempt(args, emailFlag);
    warnAboutPrivateHomeHttp(captured.serverApiUrl);
    const password = await readSecretFlagOrPrompt(args, '--password', 'Password: ', wantsJson(args));
    const preloginBody = NativeEmailPasswordPreloginRequestV1Schema.parse({ v: 1, email: emailFlag });
    const prelogin = await postNative({ path: NATIVE_AUTH_EMAIL_PRELOGIN_PATH_V1, body: preloginBody, serverApiUrl: captured.serverApiUrl, ...(signal ? { signal } : {}) });
    if (prelogin.status === 404 || prelogin.status === 501) throw new NativeEmailCommandError('unsupported');
    if (prelogin.status < 200 || prelogin.status >= 300) {
      if (isAuthenticationStatus(prelogin.status)) throw new NativeEmailCommandError('authentication_failed');
      throw createHttpStatusError(prelogin.status, `Prelogin failed (${prelogin.status})`);
    }
    const routing = NativeEmailPasswordPreloginResponseV1Schema.parse(prelogin.data);
    assertStillCaptured(captured);
    if (routing.kind === 'e2ee_password_unlock') {
      const keys = await deriveNativeEmailPasswordKeys({
        password,
        kdf: routing.kdf,
        ...(signal ? { signal } : {}),
      });
      let secret: Uint8Array | undefined;
      let legacyContentKey: Uint8Array | undefined;
      try {
        const unlockRequest = NativeEmailPasswordUnlockRequestV1Schema.parse({
          v: 1,
          email: emailFlag,
          authKey: encodePasswordCredentialFieldV1(keys.authKey),
        });
        keys.authKey.fill(0);
        const unlockResponse = await postNative({
          path: NATIVE_AUTH_EMAIL_UNLOCK_PATH_V1,
          body: unlockRequest,
          serverApiUrl: captured.serverApiUrl,
          ...(signal ? { signal } : {}),
        });
        if (unlockResponse.status < 200 || unlockResponse.status >= 300) throwNativeResponseFailure(unlockResponse.data);
        const unlocked = NativeEmailPasswordUnlockResponseV1Schema.parse(unlockResponse.data);
        assertStillCaptured(captured);
        if (!passwordEnvelopeKdfsEqual(routing.kdf, unlocked.envelope.kdf)) {
          throw new NativeEmailCommandError('authentication_failed');
        }
        const { envelope } = unlocked;
        if (envelope.v === 2 && (envelope.homeId !== captured.serverIdentityId
          || envelope.accountId !== unlocked.expectedAccountId || unlocked.proofSuite !== 'ml-dsa-65')) {
          throw new NativeEmailCommandError('authentication_failed');
        }
        const recoveryLocator = envelope.v === 2
          ? decodePasswordCredentialFieldV1(envelope.accountSigningPublicKey) : undefined;
        secret = envelope.v === 2 ? await openRotatedNativeEmailPasswordEnvelope(envelope, keys.wrapKey)
          : openNativeEmailPasswordEnvelope(envelope, keys.wrapKey);
        keys.wrapKey.fill(0);
        if (!await confirmReplacingSavedSignIn({
          serverId: captured.serverId, accountId: unlocked.expectedAccountId, args, json: jsonRequested, signal,
        })) return;
        const token = await redeemNativeAccountKeyChallenge({
          captured,
          credentialKind: 'account',
          expectedAccountId: unlocked.expectedAccountId,
          challenge: unlocked.challenge,
          ...(unlocked.proofSuite ? { proofSuite: unlocked.proofSuite } : {}),
          secret,
          locator: recoveryLocator,
          ...(signal ? { signal } : {}),
        });
        if (recoveryLocator) legacyContentKey = await recoverNativeOriginalContentKey({
          captured, accountId: unlocked.expectedAccountId, token, secret, locator: recoveryLocator, signal,
        });
        assertStillCaptured(captured);
        const credentials = { token, encryption: { type: 'legacy' as const, secret, recoveryLocator, legacyContentKey } };
        const registration = await registerMachineForEmailSignIn(credentials, captured.serverApiUrl);
        signal?.throwIfAborted();
        assertStillCaptured(captured);
        await writeCredentialsLegacy({ token, secret, recoveryLocator, legacyContentKey });
        await saveSignedInHome(captured);
        await renewStoredCredentialsForActiveHome();
        const data = {
          accountId: unlocked.expectedAccountId,
          serverId: captured.serverId,
          machineId: registration.machineId,
          ...(captured.invitationToken ? { invitationTokenPreserved: true } : {}),
        };
        if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
        else {
          console.log('Authentication successful');
          console.log(`  Home: ${captured.serverId}`);
        }
        return;
      } finally {
        keys.authKey.fill(0);
        keys.wrapKey.fill(0);
        legacyContentKey?.fill(0);
        secret?.fill(0);
      }
    }
    await admitPlainPasswordSignIn(captured.serverId);
    const authKey = await deriveNativeEmailPasswordAuthenticationKey({ password, kdf: routing.kdf, ...(signal ? { signal } : {}) });
    assertStillCaptured(captured);
    const loginRequest = NativeEmailPasswordLoginRequestV1Schema.parse({ v: 1, email: emailFlag, authKey });
    const login = await postNative({
      path: NATIVE_AUTH_EMAIL_LOGIN_PATH_V1,
      body: loginRequest,
      serverApiUrl: captured.serverApiUrl,
      ...(signal ? { signal } : {}),
    });
    if (login.status === 404 || login.status === 501) throw new NativeEmailCommandError('unsupported');
    if (login.status < 200 || login.status >= 300) throwNativeResponseFailure(login.data);
    const { token } = NativeEmailPasswordLoginResponseV1Schema.parse(login.data);
    assertStillCaptured(captured);
    // Plain login issues the existing token-only credential; no recovery
    // secret or content key is fabricated for a keyless Account.
    const accountId = readAccountIdFromToken(token);
    let replacing = false;
    try {
      replacing = await confirmReplacingSavedSignIn({ serverId: captured.serverId, accountId, args, json: jsonRequested, signal });
    } finally {
      if (!replacing && !await signOutUnusedSignIn(captured.serverApiUrl, token)) {
        console.error('Could not confirm sign-out of the incomplete email sign-in.');
      }
    }
    if (!replacing) return;
    // Captured continuation: exact Home identity plus the optional bounded
    // invitation reference survive into the stored result. Invitation
    // consumption stays with the Lane 01 owner; login never mints membership.
    const registration = await registerMachineForEmailSignIn({ encryption: null, token }, captured.serverApiUrl);
    signal?.throwIfAborted();
    assertStillCaptured(captured);
    await writeCredentialsTokenOnly({ token });
    await saveSignedInHome(captured);
    await renewStoredCredentialsForActiveHome();
    const data = {
      accountId,
      serverId: captured.serverId,
      machineId: registration.machineId,
      ...(captured.invitationToken ? { invitationTokenPreserved: true } : {}),
    };
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else {
      console.log('Authentication successful');
      console.log(`  Home: ${captured.serverId}`);
      if (captured.invitationToken) console.log('  Invitation continuation preserved; complete Join from the invitation.');
    }
  } catch (error) {
    const { code, message } = projectNativeCommandFailure(error, 'authentication_failed');
    if (jsonRequested || wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: { code, message } });
    else {
      console.error(message);
      process.exitCode = 1;
    }
    return { code, message };
  }
}

/**
 * Prelogin names no Account. Active keys for this Home pin the local custody
 * and must be reconciled before the Home can issue a token-only sign-in.
 */
async function admitPlainPasswordSignIn(serverId: string): Promise<void> {
  const stored = await readStoredCredentialCustodyForServerId(serverId);
  if (!stored) return;
  try {
    await admitCliReportedAccountMode('plain', stored);
  } catch (error) {
    if (!(error instanceof CliAccountModeDowngradeUnverifiedError)) throw error;
    throw new NativeEmailCommandError(ACCOUNT_MODE_DOWNGRADE_UNVERIFIED,
      'The Home asks for an unencrypted password sign-in, but this computer holds active encryption keys for an Account on this Home. '
      + `If you switched this Account to unencrypted on another device, run \`${readCliToolName()} auth keep-encryption-keys\` first; `
      + `to sign in to a different Account, run \`${readCliToolName()} auth logout\` first.`);
  }
}

/** An existing answer follows the Account to another computer holding the same recovery key. */
async function admitPlainRecoveryKeySignIn(input: Readonly<{
  serverId: string; accountId: string; homeId: string; token: string; serverBaseUrl: string;
  material: AccountScopedContentCryptoMaterial; encryptionOffStatement?: string;
  keepEncryptionKeys: boolean; canAsk: boolean; signal?: AbortSignal;
}>): Promise<void> {
  const saved = await readStoredCredentialCustodyForServerId(input.serverId);
  const sameAccount = saved && readAccountIdFromToken(saved.token) === input.accountId ? saved : null;
  const custody = sameAccount ? readAccountE2eeCustody(sameAccount) : 'absent';
  if (custody === 'historical') return;
  if (input.encryptionOffStatement) {
    const acceptedAt = readAccountEncryptionOffAtMsV1({ ...input, ciphertext: input.encryptionOffStatement });
    if (acceptedAt !== null && acceptedAt > (sameAccount?.encryptionOffAtMs ?? -1)) return;
  }
  if (input.keepEncryptionKeys || (input.canAsk && await confirmKeepEncryptionKeys(input.signal))) {
    await saveCliPlainAccountAcceptance(input);
    return;
  }
  throw new NativeEmailCommandError(ACCOUNT_MODE_DOWNGRADE_UNVERIFIED, `The Home says this Account isn't encrypted${
    custody === 'active' ? ', but this computer still holds its active encryption keys' : ''
  }. If that is right, run this command again with --keep-encryption-keys.`);
}

const NEW_ACCOUNT_KIND_LABELS = { e2ee: 'with end-to-end encryption', plain: 'without encryption' } as const;

/** Without --mode the Home's own offer for this link decides; a person at a keyboard chooses when it allows both kinds. */
async function chooseNewAccountMode(input: Readonly<{
  captured: CapturedNativeAttempt;
  admission: Readonly<{ kind: 'native_email_verification'; token: string } | { kind: 'invitation'; token: string }>;
  interactive: boolean;
  signal?: AbortSignal;
}>): Promise<'plain' | 'e2ee'> {
  const { captured, admission, interactive, signal } = input;
  const serverUrl = captured.serverApiUrl;
  const entry = await fetchCliAuthEntry({ serverUrl, scope: admission, signal, redirect: captured.redirect });
  let offered: Readonly<{ mode: 'keyed' | 'keyless' | 'either'; recommendedProvisionMode?: 'plain' | 'e2ee' | null }> | undefined;
  if (entry.kind === 'ready') {
    const { projection } = entry;
    if (projection.state !== 'ready' && projection.state !== 'admission_required') {
      throw new NativeEmailCommandError(projection.scope.kind === 'home' ? 'method_not_available' : 'invalid-token');
    }
    for (const action of projection.actions) {
      if (action.kind === 'authenticate' && action.methodId === 'email_password' && action.action === 'provision') offered = action;
    }
  } else {
    // A Home without this route lists what it allows among its features, without a recommendation.
    const snapshot = entry.kind === 'unsupported'
      ? await fetchServerFeaturesSnapshot({ serverUrl, signal, redirect: captured.redirect })
      : null;
    if (snapshot?.status !== 'ready') {
      throw new NativeEmailCommandError('invalid_arguments',
        'This Home did not say which kind of account it creates. Try again, or choose with --mode e2ee or --mode plain.');
    }
    offered = projectAuthenticationMethodCatalog(snapshot.features).methods
      .find(method => method.id === 'email_password')?.enabledActions.find(action => action.id === 'provision');
  }
  if (!offered) throw new NativeEmailCommandError('method_not_available');
  if (offered.mode !== 'either') return offered.mode === 'keyed' ? 'e2ee' : 'plain';
  // The App starts from the same kind when a Home recommends none.
  const recommended = offered.recommendedProvisionMode ?? 'plain';
  if (!interactive) return recommended;
  return await promptMultipleChoice([
    'Which kind of account would you like?',
    `  1) New account (${NEW_ACCOUNT_KIND_LABELS.e2ee})`,
    `  2) New account (${NEW_ACCOUNT_KIND_LABELS.plain})`,
  ].join('\n'), [
    { id: 'e2ee', keys: ['1', 'e2ee'], short: '1' },
    { id: 'plain', keys: ['2', 'plain'], short: '2' },
  ] as const, {
    defaultId: recommended,
    promptInputFn: (question, options) => promptInput(question, { ...options, signal }),
  });
}

/** Nobody signs in here, so the shared sign-in sentence doesn't help. The Home names no reason on purpose. */
function projectRefusedProvision(failure: Readonly<{ code: string; message: string }>, error: unknown, requestedMode: string | null) {
  if (!(error instanceof NativeEmailCommandError) || failure.code !== 'authentication_failed') return failure;
  return { ...failure, message: `The Home did not create the Account. Check the link and the email address it was sent to${
    requestedMode ? ', or run the command without --mode to use the kind of Account this Home creates' : ''}.` };
}

async function handleNativeProvision(args: string[], signal?: AbortSignal): Promise<void> {
  const kind = 'auth_email_provision';
  const jsonRequested = wantsJson(args);
  let recoverySecret: Uint8Array | undefined;
  let provisioned: { phase: ProvisionFinishingPhase; mode: 'plain' | 'e2ee' } | undefined;
  try {
    args = await applyServerSelectionFromArgs(args);
    signal?.throwIfAborted();
    assertCommandArguments(args, {
      usage:
        'Usage: happier auth email provision --email <email> [--password <password> --verification-token <token> [--mode plain|e2ee]] [--invitation-token <token>] [--accept-terms] [--yes] [--json]',
      startIndex: 0,
      booleanFlags: ['--json', '--accept-terms', '--yes'],
      valueFlags: ['--email', '--mode', '--password', '--verification-token', '--invitation-token'],
      maxPositionals: 0,
    });
    const emailFlag = readFlagValue(args, '--email');
    if (!emailFlag) throw new NativeEmailCommandError('invalid_arguments', NATIVE_EMAIL_USAGE);
    const requestedMode = readFlagValue(args, '--mode');
    if (requestedMode !== null && requestedMode !== 'plain' && requestedMode !== 'e2ee') throw new NativeEmailCommandError('invalid_arguments', NATIVE_EMAIL_USAGE);
    const verificationToken = readFlagValue(args, '--verification-token');
    const captured = await captureNativeAttempt(args, emailFlag);
    warnAboutPrivateHomeHttp(captured.serverApiUrl);
    const cloudTermsAcceptance = isHappierCloudServerUrl(captured.serverUrl) && args.includes('--accept-terms')
      ? { version: HAPPIER_CLOUD_TERMS_VERSION } : undefined;
    const suppliedPassword = readRawFlagValue(args, '--password');
    if (!verificationToken && suppliedPassword === null) {
      // Bounded authority: a verification proof authorizes exactly one bounded
      // admission. A transferable invitation must be carried into this request
      // so the Home can bind the proof to that exact invitation and mailbox;
      // the neutral response intentionally does not disclose invitation kind.
      // Requesting it creates no Account and enables no public signup.
      const requested = await postNative({
        path: NATIVE_AUTH_EMAIL_VERIFY_REQUEST_PATH_V1,
        body: NativeEmailVerifyRequestV1Schema.parse({
          v: 1,
          email: emailFlag,
          ...(captured.invitationToken
            ? { admission: { kind: 'team_invitation', token: captured.invitationToken } }
            : {}),
        }),
        serverApiUrl: captured.serverApiUrl,
        ...(signal ? { signal } : {}),
      });
      if (requested.status === 404 || requested.status === 501) throw new NativeEmailCommandError('unsupported');
      NativeAuthEmailAcceptedResponseV1Schema.parse(requested.data);
      assertStillCaptured(captured);
      const data = { verificationRequested: true, serverId: captured.serverId };
      if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
      else {
        console.log(`Verification sent to ${captured.normalizedEmail}. Re-run with --verification-token <token> from the email.`);
      }
      return;
    }
    if (isHappierCloudServerUrl(captured.serverUrl) && !cloudTermsAcceptance) {
      throw new NativeEmailCommandError('terms_acceptance_required');
    }
    if (!await confirmReplacingSavedSignIn({ serverId: captured.serverId, accountId: null, args, json: jsonRequested, signal })) return;
    if (!captured.invitationToken && !verificationToken) throw new NativeEmailCommandError('invalid_arguments', NATIVE_EMAIL_USAGE);
    const mode = requestedMode === 'plain' || requestedMode === 'e2ee' ? requestedMode : await chooseNewAccountMode({
      captured, interactive: !jsonRequested && isInteractiveTerminal(), signal,
      admission: verificationToken ? { kind: 'native_email_verification', token: verificationToken }
        : { kind: 'invitation', token: captured.invitationToken ?? '' },
    });
    const password = await readSecretFlagOrPrompt(args, '--password', 'Choose a password: ', wantsJson(args));
    assertNewPasswordAccepted(password);
    // Strict must-create provision: the shared Account-insert owner never
    // reuses a pre-existing Account, public key, or identity. Email-bound
    // admission proves only the exact invited mailbox; transferable admission
    // requires its separate mailbox proof. Neither mints arbitrary evidence;
    // mismatches fail closed with zero partial rows.
    const admission = captured.invitationToken
      ? {
          kind: 'team_invitation' as const,
          token: captured.invitationToken,
          ...(verificationToken ? { emailVerificationToken: verificationToken } : {}),
        }
      : { kind: 'native_email_verification' as const, token: verificationToken ?? '' };
    let provisionRequest: ReturnType<typeof NativeEmailPasswordProvisionRequestV1Schema.parse>;
    if (mode === 'plain') {
      const passwordKey = await prepareNativeEmailPasswordSignInKey(password, signal);
      provisionRequest = NativeEmailPasswordProvisionRequestV1Schema.parse({
        v: 1,
        email: emailFlag,
        admission,
        account: { mode: 'plain', ...passwordKey },
        ...(cloudTermsAcceptance ? { termsAcceptance: cloudTermsAcceptance } : {}),
      });
    } else {
      recoverySecret = new Uint8Array(randomBytes(32));
      const prepared = await prepareNativeEmailPasswordCredential({
        password,
        secret: recoverySecret,
        ...(signal ? { signal } : {}),
      });
      const continuation = createNativeEmailProvisionContinuationV1({ email: emailFlag, admission });
      if (!continuation) throw new NativeEmailCommandError('authentication_failed');
      const issued = await postNative({
        path: '/v1/auth/challenge',
        body: { continuation },
        serverApiUrl: captured.serverApiUrl,
        ...(signal ? { signal } : {}),
      });
      if (issued.status < 200 || issued.status >= 300) throwNativeResponseFailure(issued.data, 'challenge_unavailable');
      const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.data);
      await assertNativeChallengeSignable({ captured, challenge, ...(signal ? { signal } : {}) });
      const signingKeyPair = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
      try {
        provisionRequest = NativeEmailPasswordProvisionRequestV1Schema.parse({
          v: 1,
          email: emailFlag,
          admission,
          account: {
            mode: 'e2ee',
            authKey: prepared.authKey,
            envelope: prepared.envelope,
            proof: {
              challengeId: challenge.challengeId,
              proofSuite: 'ed25519',
              publicKey: encodeBase64(signingKeyPair.publicKey),
              signature: encodeBase64(tweetnacl.sign.detached(
                createKeyChallengeProofSigningInputV3({
                  challenge,
                  proofSuite: 'ed25519',
                  purpose: continuation.kind,
                  credentialKind: 'account',
                  locator: signingKeyPair.publicKey,
                  continuation: continuation.digest,
                }),
                signingKeyPair.secretKey,
              )),
              contentPublicKey: prepared.contentPublicKey,
              contentPublicKeySig: prepared.contentPublicKeySig,
            },
          },
          ...(cloudTermsAcceptance ? { termsAcceptance: cloudTermsAcceptance } : {}),
        });
      } finally {
        signingKeyPair.secretKey.fill(0);
      }
    }
    assertStillCaptured(captured);
    const provision = await postNative({
      path: NATIVE_AUTH_EMAIL_PROVISION_PATH_V1,
      body: provisionRequest,
      serverApiUrl: captured.serverApiUrl,
      ...(signal ? { signal } : {}),
    });
    if (provision.status === 404 || provision.status === 501) throw new NativeEmailCommandError('unsupported');
    if (provision.status < 200 || provision.status >= 300) throwNativeResponseFailure(provision.data);
    const created = NativeEmailPasswordProvisionResponseV1Schema.parse(provision.data);
    provisioned = { phase: 'machine_registration', mode };
    assertStillCaptured(captured);
    if (created.accountId.trim().length === 0 || created.token.trim().length === 0) {
      throw new NativeEmailCommandError('unsupported');
    }
    if (recoverySecret && !jsonRequested && process.stdout.isTTY === true) presentNewRecoveryKey(recoverySecret);
    else if (recoverySecret && !jsonRequested) {
      console.error('A recovery key was created. It is not written to redirected output. Sign in to the Happier app with your email and password to see it under Settings > Account.');
    }
    const credentials = recoverySecret
      ? { encryption: { type: 'legacy' as const, secret: recoverySecret }, token: created.token }
      : { encryption: null, token: created.token };
    const { registerMachineWithAuthenticatedHomeRuntime } = await import('@/ui/auth');
    const registration = await registerMachineWithAuthenticatedHomeRuntime({
      credentials,
      forceNew: true,
      runtimeOrigin: captured.serverApiUrl,
    });
    signal?.throwIfAborted();
    assertStillCaptured(captured);
    provisioned.phase = 'credential_persistence';
    if (recoverySecret) await writeCredentialsLegacy({ token: created.token, secret: recoverySecret });
    else {
      await writeCredentialsTokenOnly({ token: created.token });
      await renewStoredCredentialsForActiveHome();
    }
    await saveSignedInHome(captured);
    const data = {
      accountId: created.accountId,
      teamId: created.teamId,
      serverId: captured.serverId,
      machineId: registration.machineId,
      accountMode: mode,
      ...(captured.invitationToken ? { invitationTokenPreserved: true } : {}),
    };
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else {
      console.log(`Account created (${NEW_ACCOUNT_KIND_LABELS[mode]}) and authenticated`);
      console.log(`  Home: ${captured.serverId}`);
    }
  } catch (error) {
    const failure = provisioned
      ? projectFailureAfterProvision(error, provisioned.phase, provisioned.mode)
      : projectRefusedProvision(projectNativeCommandFailure(error, 'authentication_failed'), error, readFlagValue(args, '--mode'));
    if (jsonRequested || wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: failure });
    else {
      console.error(failure.message);
      process.exitCode = 1;
    }
  } finally {
    recoverySecret?.fill(0);
  }
}

async function handleNativeConnect(args: string[], signal?: AbortSignal): Promise<void> {
  // This is only an entry-point alias. Account Security remains the single
  // enrollment owner for Plain and E2EE Accounts.
  await (await import('./accountSecurity.js')).handleAuthPasswordCommand(['enroll', ...args], signal);
}

async function handleVerifyRequest(args: string[], signal?: AbortSignal): Promise<void> {
  const kind = 'auth_email_verify_request';
  const jsonRequested = wantsJson(args);
  try {
    args = await applyServerSelectionFromArgs(args);
    signal?.throwIfAborted();
    assertCommandArguments(args, {
      usage: 'Usage: happier auth email verify-request --email <email> [--json]',
      startIndex: 0,
      booleanFlags: ['--json'],
      valueFlags: ['--email'],
      maxPositionals: 0,
    });
    const email = readFlagValue(args, '--email');
    if (!email) throw new NativeEmailCommandError('invalid_arguments', NATIVE_EMAIL_USAGE);
    const captured = await captureNativeAttempt(args, email);
    const response = await postNative({
      path: NATIVE_AUTH_EMAIL_VERIFY_REQUEST_PATH_V1,
      body: NativeEmailVerifyRequestV1Schema.parse({ v: 1, email }),
      serverApiUrl: captured.serverApiUrl,
      ...(signal ? { signal } : {}),
    });
    if (response.status === 404 || response.status === 501) throw new NativeEmailCommandError('unsupported');
    // Existence-neutral: claimed, unknown, and ineligible addresses receive
    // the same accepted projection.
    const data = NativeAuthEmailAcceptedResponseV1Schema.parse(response.data);
    assertStillCaptured(captured);
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else await writeJsonStdout(data, { pretty: true });
  } catch (error) {
    const code = error instanceof NativeEmailCommandError ? error.code : 'authentication_failed';
    const message = error instanceof NativeEmailCommandError ? error.message : 'The request failed.';
    if (jsonRequested || wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: { code, message } });
    else {
      console.error(message);
      process.exitCode = 1;
    }
  }
}

async function handleResetRequest(args: string[], signal?: AbortSignal): Promise<void> {
  const kind = 'auth_password_reset_request';
  const jsonRequested = wantsJson(args);
  try {
    args = await applyServerSelectionFromArgs(args);
    signal?.throwIfAborted();
    assertCommandArguments(args, {
      usage: 'Usage: happier auth email reset-request --email <email> [--json]',
      startIndex: 0,
      booleanFlags: ['--json'],
      valueFlags: ['--email'],
      maxPositionals: 0,
    });
    const email = readFlagValue(args, '--email');
    if (!email) throw new NativeEmailCommandError('invalid_arguments', NATIVE_EMAIL_USAGE);
    const captured = await captureNativeAttempt(args, email);
    const response = await postNative({
      path: NATIVE_AUTH_PASSWORD_RESET_REQUEST_PATH_V1,
      body: NativePasswordResetRequestV1Schema.parse({ v: 1, email: captured.normalizedEmail }),
      serverApiUrl: captured.serverApiUrl,
      ...(signal ? { signal } : {}),
    });
    if (response.status === 404 || response.status === 501) throw new NativeEmailCommandError('unsupported');
    const data = NativeAuthEmailAcceptedResponseV1Schema.parse(response.data);
    assertStillCaptured(captured);
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else await writeJsonStdout(data, { pretty: true });
  } catch (error) {
    const code = error instanceof NativeEmailCommandError ? error.code : 'authentication_failed';
    const message = error instanceof NativeEmailCommandError ? error.message : 'The request failed.';
    if (jsonRequested || wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: { code, message } });
    else {
      console.error(message);
      process.exitCode = 1;
    }
  }
}

async function handleResetSubmit(args: string[], signal?: AbortSignal): Promise<void> {
  const kind = 'auth_password_reset_submit';
  const jsonRequested = wantsJson(args);
  try {
    args = await applyServerSelectionFromArgs(args);
    signal?.throwIfAborted();
    assertCommandArguments(args, {
      usage: 'Usage: happier auth email reset-submit --token <bearer> --new-password <password> [--json]',
      startIndex: 0,
      booleanFlags: ['--json'],
      valueFlags: ['--token', '--new-password'],
      maxPositionals: 0,
    });
    const token = await readSecretFlagOrPrompt(args, '--token', 'Password reset token: ', wantsJson(args));
    const newPassword = await readSecretFlagOrPrompt(args, '--new-password', 'New password: ', wantsJson(args));
    assertNewPasswordAccepted(newPassword);
    const serverApiUrl = resolveServerHttpBaseUrl();
    const serverId = configuration.activeServerId;
    const passwordKey = await prepareNativeEmailPasswordSignInKey(newPassword, signal);
    if (configuration.activeServerId !== serverId || resolveServerHttpBaseUrl() !== serverApiUrl) {
      throw new NativeEmailCommandError('authentication_failed');
    }
    const response = await postNative({
      path: NATIVE_AUTH_PASSWORD_RESET_SUBMIT_PATH_V1,
      body: PlainPasswordResetSubmitRequestV1Schema.parse({ v: 1, token, ...passwordKey }),
      serverApiUrl,
      ...(signal ? { signal } : {}),
    });
    if (response.status === 404 || response.status === 501) throw new NativeEmailCommandError('unsupported');
    if (response.status < 200 || response.status >= 300) throwAccountSecurityResponseFailure(response.data);
    const data = PlainPasswordResetSubmitResponseV1Schema.parse(response.data);
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else await writeJsonStdout(data, { pretty: true });
  } catch (error) {
    const code = error instanceof NativeEmailCommandError ? error.code : 'authentication_failed';
    const message = error instanceof NativeEmailCommandError ? error.message : 'Password reset failed.';
    if (jsonRequested || wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: { code, message } });
    else {
      console.error(message);
      process.exitCode = 1;
    }
  }
}

async function handleEmailChangeComplete(args: string[], signal?: AbortSignal): Promise<void> {
  // The email-link confirmation remains the capability-bound auth continuation
  // route, not a sixth general Action. Its raw bearer never enters Action
  // history, agent context, or generic API/MCP inputs; it is consumed here
  // with the authenticated caller and exact-Home binding only.
  const kind = 'auth_email_change_complete';
  const jsonRequested = wantsJson(args);
  const { AccountSecurityCommandError, prepareAccountSecurityMutation } = await import('./accountSecurity.js');
  try {
    const { args: preparedArgs, credentials } = await prepareAccountSecurityMutation(args, signal);
    args = preparedArgs;
    assertCommandArguments(args, {
      usage: 'Usage: happier auth email change-complete --verification-token <token> [--json]',
      startIndex: 0,
      booleanFlags: ['--json'],
      valueFlags: ['--verification-token'],
      maxPositionals: 0,
    });
    const verificationToken = await readSecretFlagOrPrompt(
      args,
      '--verification-token',
      'Email verification token: ',
      wantsJson(args),
    );
    const serverApiUrl = resolveServerHttpBaseUrl();
    const serverId = configuration.activeServerId;
    const response = await axios.post<unknown>(
      `${serverApiUrl}${ACCOUNT_EMAIL_CHANGE_PATH_V1}`,
      AccountEmailChangeCompleteRequestV1Schema.parse({ v: 1, verificationToken }),
      {
        headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' },
        ...(signal ? { signal } : {}),
        validateStatus: () => true,
      },
    );
    if (response.status === 404 || response.status === 501) throw new NativeEmailCommandError('unsupported');
    if (isAuthenticationStatus(response.status)) throw new NativeEmailCommandError('not_authenticated', `Run ${readCliToolName()} auth login for the selected Home first.`);
    if (response.status < 200 || response.status >= 300) throwAccountSecurityResponseFailure(response.data);
    const data = AccountPasswordMutationResponseV1Schema.parse(response.data);
    void serverId;
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else await writeJsonStdout(data, { pretty: true });
  } catch (error) {
    const { code, message } = error instanceof NativeEmailCommandError || error instanceof CliReloginRequiredError
      || error instanceof AccountSecurityCommandError
      ? error : { code: 'authentication_failed', message: 'Email change failed.' };
    if (jsonRequested || wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: { code, message } });
    else {
      console.error(message);
      process.exitCode = 1;
    }
  }
}

type FreshAccountRecoverySignIn = SelectedRecoveryHome & Readonly<{
  /** A lost provisioning reply leaves only the generated key to identify the Account. */
  accountId?: string;
  secret: Uint8Array;
}>;

export async function signInFreshAccountWithRecoveryKey(
  input: FreshAccountRecoverySignIn,
  signal?: AbortSignal,
): Promise<SignInFailure | void> {
  return await runWithServerHttpBaseUrl(input.serverApiUrl, () => handleRecoveryKey(['login'], signal, input));
}

/**
 * Uses the App's ordinary Home key challenge to create the Account. Only
 * existing-Account recovery proofs follow it, including after a lost reply.
 */
export async function provisionHomeAccountWithRecoveryKey(
  home: SelectedRecoveryHome,
  signal?: AbortSignal,
): Promise<SignInFailure | void> {
  const secret = randomBytes(32);
  let provisionToken: string | undefined;
  try {
    let mayExist = false;
    await runWithServerHttpBaseUrl(home.serverApiUrl, async () => {
      const captured = captureSelectedRecoveryHome(home);
      await assertRecoveryKeySignInAllowed(captured.serverId);
      const challenge = await issueHomeAccountKeyChallenge({ captured, signal });
      provisionToken = await redeemNativeAccountKeyChallenge({
        captured, challenge, credentialKind: 'account', secret, signal,
        onPossibleProvision: (outcome) => {
          mayExist = true;
          if (outcome === 'unanswered') {
            console.log("Setup couldn't confirm whether the Home created your Account. Save this recovery key in case it did.");
          }
          presentNewRecoveryKey(secret);
        },
      }).catch((error: unknown) => {
        if (!mayExist) throw error;
        return undefined;
      });
    });
    const accountId = provisionToken ? readAccountIdFromToken(provisionToken) ?? undefined : undefined;
    const failure = await signInFreshAccountWithRecoveryKey({ ...home, accountId, secret }, signal);
    if (failure) {
      console.error('If the Account was created, use the recovery key shown above to sign in to this Home.');
    }
    return failure;
  } catch (error) {
    const failure = error instanceof RestrictedMachineRecoveryKeySignInError
      ? { code: error.code, message: error.message }
      : projectNativeCommandFailure(error, 'authentication_failed');
    console.error(failure.message);
    return failure;
  } finally {
    secret.fill(0);
    if (provisionToken && !await signOutUnusedSignIn(home.serverApiUrl, provisionToken)) {
      console.error('Could not confirm sign-out of the initial Home sign-in.');
    }
  }
}

async function handleRecoveryKey(
  args: string[],
  signal?: AbortSignal,
  freshAccount?: FreshAccountRecoverySignIn,
): Promise<SignInFailure | void> {
  const subcommand = args[0];
  if (subcommand === 'validate') {
    await (await import('./recoveryKey')).handleRecoveryKeyValidation(args.slice(1));
    return;
  }
  const kind = subcommand === 'login' ? 'auth_recovery_key_login' : 'auth_recovery_key_validate';
  const jsonRequested = wantsJson(args);
  let phase = 'arguments';
  const diagnosticLeases: SensitiveDiagnosticValuesLease[] = [];
  try {
    if (subcommand !== 'login') throw new NativeEmailCommandError('invalid_arguments', NATIVE_EMAIL_USAGE);
    if (subcommand === 'login') args = await applyServerSelectionFromArgs(args);
    const rest = subcommand === 'login' ? args.slice(1) : args;
    assertCommandArguments(rest, {
      usage: 'Usage: happier auth recovery-key login --key <recovery-key> [--force --keep-machine-id] [--keep-encryption-keys] [--yes] [--json]',
      startIndex: 0,
      booleanFlags: ['--json', '--force', '--keep-machine-id', '--keep-encryption-keys', '--yes'],
      valueFlags: ['--key'],
      maxPositionals: 0,
    });
    const keepMachineId = rest.includes('--keep-machine-id');
    if (rest.includes('--force') !== keepMachineId) {
      throw new NativeEmailCommandError('invalid_arguments', 'Use --force and --keep-machine-id together for recovery-key re-pairing.');
    }
    await assertRecoveryKeySignInAllowed(configuration.activeServerId);
    const key = freshAccount ? undefined : await readSecretFlagOrPrompt(rest, '--key', 'Recovery key: ', wantsJson(args));
    if (key !== undefined) diagnosticLeases.push(registerSensitiveDiagnosticValues([key]));
    // Typed secret-safe recovery: reuse the canonical parser, never log or
    // return key material. A valid key proves format only; it never proves
    // Account identity or decrypts content on its own.
    const parsed: ReturnType<typeof parseRecoveryKey> = freshAccount
      ? { ok: true, bytes: freshAccount.secret.slice() }
      : parseRecoveryKey(key ?? '');
    if (!parsed.ok) {
      const data = { ok: false as const, reason: parsed.reason };
      const message = `Invalid recovery key (${parsed.reason}).`;
      if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
      else {
        console.error(message);
        process.exitCode = 1;
      }
      return { code: parsed.reason, message };
    }
    if (subcommand === 'login') {
      diagnosticLeases.push(registerSensitiveDiagnosticValues([
        Buffer.from(parsed.bytes).toString('base64'),
        Buffer.from(parsed.bytes).toString('base64url'),
        Buffer.from(parsed.bytes).toString('hex'),
      ]));
      let legacyContentKey: Uint8Array | undefined;
      let contentRoot: Uint8Array | undefined;
      let retireUnadmittedSignIn: (() => Promise<boolean>) | undefined;
      let startDaemonAgain: (() => Promise<boolean>) | undefined;
      try {
        signal?.throwIfAborted();
        const serverId = configuration.activeServerId;
        const startingAddress = { serverUrl: configuration.serverUrl, apiServerUrl: resolveServerHttpBaseUrl() };
        phase = 'home_features';
        const selected = freshAccount ? {
          ok: true as const,
          serverUrl: freshAccount.canonicalServerUrl ?? configuration.serverUrl,
          apiServerUrl: freshAccount.serverApiUrl,
          serverIdentityId: freshAccount.serverIdentityId,
          addressChanged: false,
          redirect: freshAccount.redirect,
        } : await resolveRecoveryHomeSelection({
          serverId,
          address: startingAddress,
          suppliedAddress: configuration.recoveryHomeAddressOverride,
          keptEnrollment: await readNativeSignInKeptEnrollment(),
          organizationPolicy: configuration.organizationPolicy,
          ...(signal ? { signal } : {}),
        });
        if (!selected.ok) {
          throw new NativeEmailCommandError(selected.code, selected.code === 'home-identity-mismatch'
            ? formatDifferentHomeRefusal(await getServerProfile(serverId)) : undefined);
        }
        const { serverUrl, apiServerUrl: serverApiUrl, serverIdentityId, addressChanged, redirect } = selected;
        parseApplicationUrl(serverApiUrl);
        if (!freshAccount) warnAboutPrivateHomeHttp(serverApiUrl);
        const captured: CapturedNativeAttempt = {
          serverId,
          serverUrl,
          serverApiUrl,
          serverIdentityId,
          startingAddress,
          redirect,
          normalizedEmail: '',
          invitationToken: null,
        };
        acceptSignInHome(serverApiUrl);
        phase = 'machine_registration';
        const rePair = keepMachineId ? await (await import('@/ui/auth')).resolveMachineSignInRePairTarget() : undefined;
        if (rePair) startDaemonAgain = await (await import('@/daemon/stopDaemonForNewSignIn')).stopDaemonForNewSignIn(signal);
        phase = 'challenge_redemption';
        let authenticated: Awaited<ReturnType<typeof authenticateExistingAccountRecoveryProof>>;
        try {
          authenticated = await authenticateExistingAccountRecoveryProof({
            credentialKind: 'account',
            secret: parsed.bytes,
            locator: parsed.locator,
            ...(signal ? { signal } : {}),
          }, captured);
        } catch (error) {
          if (!parsed.locator || !(error instanceof InvalidNativeAccountProof)) throw error;
          const reason = 'requires_enrolled_account';
          const message = 'Use the current recovery key for an enrolled Account on the selected Home.';
          if (jsonRequested) {
            await printJsonEnvelope({ ok: true, kind, data: { ok: false, reason } }, { exitCode: 1 });
          } else {
            console.error(message);
            process.exitCode = 1;
          }
          return { code: reason, message };
        }
        const { token, proofSuite } = authenticated;
        diagnosticLeases.push(registerSensitiveDiagnosticValues([token]));
        // The fresh terminal belongs to this attempt until Machine registration takes it.
        retireUnadmittedSignIn = () => signOutUnusedSignIn(serverApiUrl, token);
        const accountId = readAccountIdFromToken(token);
        if (freshAccount?.accountId && accountId !== freshAccount.accountId) {
          throw new NativeEmailCommandError('authentication_failed', 'The recovery key signed in to a different Account.');
        }
        if (rePair) {
          // Refuse another Account's key before anything is signed or stored for this Machine.
          phase = 'machine_registration';
          (await import('@/ui/auth')).assertMachineSignInRePairMatches(rePair, token);
        }
        phase = 'home_features';
        const { observeAuthenticatedHomeConnection } = await import('@/server/profileObservation');
        const { observation } = await observeAuthenticatedHomeConnection({
          serverUrl: serverApiUrl, token, redirect, ...(signal ? { signal } : {}),
        }, serverIdentityId);
        if (addressChanged && (observation.kind !== 'available'
          || new URL(observation.descriptor.canonicalServerUrl).href !== new URL(serverUrl).href)) {
          throw new NativeEmailCommandError('home-address-mismatch', 'The signed-in Home did not publish the verified address.');
        }
        if (parsed.locator && !accountId) throw new NativeEmailCommandError('authentication_failed');
        if (!await confirmReplacingSavedSignIn({ serverId, accountId, args: rest, json: jsonRequested, signal })) {
          return freshAccount ? { code: 'cancelled' } : undefined;
        }
        let plain = false;
        let needsMachineConfirmation = false;
        if (accountId) {
          phase = 'account_pq_enrollment';
          contentRoot = deriveAccountContentRootV2(parsed.bytes);
          const currentness = await fetchAccountEncryptionCurrentnessFromServer({
            serverBaseUrl: serverApiUrl,
            token,
            // Nothing is saved for this sign-in yet, so the read only reports the mode; a plain one is decided below.
            credentials: { encryption: null },
            allowCredentialRecovery: false,
            timeoutMs: configuration.sessionControlHttpTimeoutMs,
            ...(signal ? { signal } : {}),
          }).catch(error => {
            // Predecessor Homes can lack currentness and cannot require PQ enrollment.
            if (error instanceof AccountEncryptionCurrentnessUnavailableError && readHttpStatus(error.cause) === 404) return null;
            throw error;
          });
          if (currentness?.mode === 'plain') {
            await admitPlainRecoveryKeySignIn({
              serverId, accountId, homeId: serverIdentityId, token, serverBaseUrl: serverApiUrl,
              material: parsed.locator ? { type: 'contentRoot', contentRoot } : { type: 'legacy', secret: parsed.bytes, contentRoot },
              encryptionOffStatement: currentness.encryptionOffStatement,
              keepEncryptionKeys: rest.includes('--keep-encryption-keys'), canAsk: !jsonRequested && isInteractiveTerminal(), signal,
            });
            plain = true;
          }
          if (parsed.locator) {
            legacyContentKey = await recoverNativeOriginalContentKey({
              captured, accountId, token, secret: parsed.bytes, locator: parsed.locator, signal,
            });
          } else if (currentness?.mode === 'e2ee' && currentness.signedXWingRecipient) {
            await requireOwnAccountSealRecipientV1({
              signedXWingRecipient: currentness.signedXWingRecipient, homeId: serverIdentityId,
              own: { accountId, xWingPublicKey: await deriveAccountXWingDraft11PublicKey(contentRoot) },
            });
          } else if (currentness?.mode === 'e2ee' || currentness?.signingKeyEnrollmentRequired) {
            await enrollWhileRecoverySecretHeld({
              captured, accountId, token, secret: parsed.bytes, proofSuite, signingKeyOnly: currentness.mode === 'plain', signal,
            });
          }
          needsMachineConfirmation = currentness?.mode === 'e2ee';
        }
        assertStillCaptured(captured);
        legacyContentKey ??= deriveAccountMachineKeyFromRecoverySecret(parsed.bytes);
        contentRoot ??= deriveAccountContentRootV2(parsed.bytes);
        // After a recovery-key replacement only the current root counts; the original key stays only for older content.
        const replaced = parsed.locator && !plain
          ? { type: 'rotatedContent' as const, contentRoot, recoveryLocator: parsed.locator, legacyContentKey } : null;
        const dataKey = { type: 'dataKey' as const, machineKey: legacyContentKey, contentRoot,
          publicKey: tweetnacl.box.keyPair.fromSecretKey(legacyContentKey).publicKey };
        // Save the Home first: a refusal here still signs out, and leaves no Machine this computer can't use.
        phase = 'credential_persistence';
        if (observation.kind === 'available') {
          const { adoptServerProfileHomeConnectionDescriptor, ServerProfileDescriptorRevisionError } = await import('@/server/serverProfiles');
          const adopted = await adoptServerProfileHomeConnectionDescriptor({
            descriptor: observation.descriptor,
            expectedProfileId: serverId,
            createIfMissing: !addressChanged,
            webappUrl: configuration.webappUrl,
            observation: 'exact',
          });
          if (addressChanged && adopted.outcome === 'stale') {
            throw new ServerProfileDescriptorRevisionError('stale_home_descriptor',
              adopted.profile.homeConnectionDescriptor!.revision, observation.descriptor.revision);
          }
          signal?.throwIfAborted();
          assertStillCaptured(captured);
        }
        phase = 'machine_registration';
        if (rePair && !plain && parsed.locator) {
          const { signOwnInstallationBinding } = await import('@/daemon/machineIdentity/pairedInstallationBinding');
          if (!await signOwnInstallationBinding({ installation: rePair.installation, machineId: rePair.machineId, token,
            homeServerIdentityId: serverIdentityId, recoverySecret: parsed.bytes })) {
            const { MachineSignInRePairUnavailableError } = await import('@/api/machine/machineRegistrationErrors');
            throw new MachineSignInRePairUnavailableError('The Machine registration on this computer changed during sign-in.');
          }
        }
        const { registerMachineWithAuthenticatedHomeRuntime } = await import('@/ui/auth');
        const signOut = retireUnadmittedSignIn;
        retireUnadmittedSignIn = undefined;
        const registration = await registerMachineWithAuthenticatedHomeRuntime({
          credentials: { token, encryption: plain ? null : replaced ?? dataKey },
          ...(rePair ? { rePair } : { forceNew: true }),
          ...(!rePair && needsMachineConfirmation ? { newMachineRecoveryProof: { homeId: serverIdentityId, secret: parsed.bytes } } : {}),
          runtimeOrigin: serverApiUrl,
        }).catch(error => {
          // The Home refused this sign-in for its Machine, so nothing uses it.
          if (isMachineSignInRefusedError(error)) retireUnadmittedSignIn = signOut;
          throw error;
        });
        // A re-paired Machine answers only this sign-in now, so a cancel waits until it is saved.
        if (!rePair) signal?.throwIfAborted();
        assertStillCaptured(captured);
        phase = 'credential_persistence';
        if (replaced) await writeRotatedTerminalCredentials(token, replaced);
        else await writeCredentialsDataKey({ token, ...dataKey, ...(plain ? { accountE2eeCustody: 'historical' } : {}) });
        await saveSignedInHome(captured);
        // A recovery login can acknowledge the registered Machine while it still holds the Account proof.
        let machineConfirmed = false;
        if (!plain) {
          phase = 'machine_content_root_acknowledgment';
          machineConfirmed = await acknowledgeMachineWhileRecoverySecretHeld({
            captured, token, signal,
            recovery: { secret: parsed.bytes, ...(parsed.locator ? { locator: parsed.locator } : {}) },
            expected: { machineId: registration.machineId, ...(rePair ? { installationId: rePair.installation.installationId } : {}) },
          }).catch(error => {
            signal?.throwIfAborted();
            // Another Home was selected meanwhile; that ends this sign-in instead of only its last step.
            assertStillCaptured(captured);
            const diagnostic = projectSafeAuthError(error);
            logger.warnLocalFile('[AUTH] Machine content-root acknowledgment unavailable', {
              ...(diagnostic.status ? { status: diagnostic.status } : {}),
            });
            return false;
          });
        }
        // The Home may have moved during this sign-in; ask at the address that accepted it.
        await renewStoredCredentialsForServerId(serverId, { serverHttpBaseUrl: serverApiUrl, signal }).catch(() => null);
        const unfinished = needsMachineConfirmation && !machineConfirmed ? formatUnfinishedEncryptionSetup() : null;
        const data = { accountId, serverId, machineId: registration.machineId,
          ...(unfinished ? { warning: { code: SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE, message: unfinished } } : {}) };
        if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
        else if (unfinished || !freshAccount) console.log(unfinished ?? 'Recovery-key authentication successful.');
        return;
      } finally {
        contentRoot?.fill(0);
        legacyContentKey?.fill(0);
        parsed.bytes.fill(0);
        if (retireUnadmittedSignIn && !await retireUnadmittedSignIn()) {
          console.error('Could not confirm sign-out of the incomplete recovery-key login.');
        }
        if (startDaemonAgain && !await startDaemonAgain()) {
          console.error(`Happier did not start again on this computer. Run: ${readCliToolName()} daemon start`);
        }
      }
    }
    parsed.bytes.fill(0);
    throw new NativeEmailCommandError('invalid_arguments', NATIVE_EMAIL_USAGE);
  } catch (error) {
    const diagnostic = projectSafeAuthError(error);
    const code = redactBugReportSensitiveText(String(diagnostic.code ?? `recovery_key_${phase}_failed`));
    const reason = error instanceof AccountRecipientKeyUnavailableError ? error.reason : undefined;
    const message = error instanceof NativeEmailCommandError || error instanceof RestrictedMachineRecoveryKeySignInError
      || error instanceof ServerProfileIdentityMismatchError
      || isMachineSignInRefusedError(error) || isMachineLimitReachedError(error)
      ? error.message
      : `Recovery-key login failed during ${phase} (${reason ? `${code}: ${reason}` : code}).`;
    // Only describe the real error's text and actionable fields. Never hand
    // axios config, headers, bodies, argv, or credentials to the logger.
    const stack = typeof error === 'object' && error !== null && 'stack' in error && typeof error.stack === 'string'
      ? redactBugReportSensitiveText(error.stack)
      : undefined;
    try {
      logger.warnLocalFile('[AUTH] Recovery-key login failed', {
        phase,
        ...(diagnostic.status ? { status: diagnostic.status } : {}),
        error: {
          ...diagnostic,
          name: redactBugReportSensitiveText(diagnostic.name),
          message: redactBugReportSensitiveText(diagnostic.message),
          code,
          ...(stack ? { stack } : {}),
        },
      });
      logger.flushSync();
    } catch {
      // Diagnostic I/O must not replace the originating failure.
    }
    if (freshAccount) return { code, message };
    if (jsonRequested || wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: {
      code, message, phase, ...(reason ? { reason } : {}), ...(diagnostic.status ? { status: diagnostic.status } : {}),
    } });
    else {
      console.error(message);
      process.exitCode = 1;
    }
    return { code, message };
  } finally {
    for (const lease of diagnosticLeases) lease.close();
  }
}
