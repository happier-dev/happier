import { randomBytes as nodeRandomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, AccountDirectoryMeResponseV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { normalizeAccountServiceEndpoint } from '@happier-dev/protocol/auth/accountServiceEndpoint';
import { createExternalOAuthFinalizeContinuationV1, ExternalOAuthFinalizeAuthSuccessResponseSchema, ExternalOAuthParamsResponseSchema } from '@happier-dev/protocol/auth/externalOAuth';
import { KeyChallengeV2IssueResponseSchema, canonicalizeKeyChallengeV2AudienceOrigin, createKeyChallengeProofSigningInputV3, createMtlsAccountEnrollmentContinuationV1, type KeyChallengeContinuationV1, type KeyChallengeProofSuite, type KeyChallengeV2IssueResponse } from '@happier-dev/protocol/auth/keyChallenge';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';

import { HomeClientCertificateUnavailableError, readHomeHttpsOrigin } from '@/server/homeClientCertificateFiles';
import { confirmAccountSignInLogout } from '@/api/accountSignInLogout';
import { enrollAccountPqWithRecoverySecret } from '@/auth/enrollAccountPqFromStoredCredentials';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { captureLoopbackOauthRedirect } from '@/cloud/loopbackOauthPkce';
import { describeBrowserHandoffFallback, openBrowser } from '@/ui/openBrowser';
import { assertRecoveryKeySignInAllowed, RestrictedMachineRecoveryKeySignInError } from '@/auth/assertRecoveryKeySignInAllowed';
import { configuration } from '@/configuration';
import { presentNewRecoveryKey } from '@/auth/presentNewRecoveryKey';
import { signInWithUnansweredKey } from '@/auth/signInWithUnansweredKey';
import type { promptInput } from '@/terminal/prompts/promptInput';
import { confirmCliCertificateAccountCreation } from '@/auth/cliHomeCertificateSignIn';
import { createExternalAuthProof } from '@/auth/externalAuthProof';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { clearRecoverySelectedResealHistory, type RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { readCliAccountRecoveryResealHistory } from '@/auth/readCliAccountRecoveryContentHistory';
import { admitCliReportedAccountMode, CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import type { CliAccountServiceRestrictedCredential, CliAccountServiceSelection } from './cliAccountServiceSession';

import type { CliAccountServiceRequestedMethod } from './cliAccountServiceHomeEntry';

export type CliAccountServiceAuthOutcome =
  | Readonly<{
      kind: 'authenticated';
      credential: CliAccountServiceRestrictedCredential;
      recoveryKey?: Uint8Array;
      /** The person already saw the key, while it was unclear whether the Account exists. */
      recoveryKeyShown?: true;
    }>
  | Readonly<{ kind: 'key_required' | 'account-not-found' | 'signup-disabled' | 'update_required' | 'account_service_unavailable' | 'cancelled' | 'timed_out' | 'identity_mismatch' | 'destination_mismatch' | typeof RestrictedMachineRecoveryKeySignInError.code | 'failed' }>;

type CallbackBinding = Readonly<{
  pending: string;
  provisioning?: string;
  purpose: string;
  credentialTarget: string;
  endpointUrl: string;
  endpointServerIdentityId: string;
  canonicalServerUrl: string;
}>;

type AuthDependencies = Readonly<{
  request?: (path: string, init?: RequestInit) => Promise<Response>;
  readPriorCredential?: () => Promise<CliAccountServiceRestrictedCredential | null>;
  takeRecoveryHistory?: (accountId: string, history: RecoverySelectedResealHistory) => void;
  randomBytes?: (size: number) => Uint8Array;
  /**
   * Terminal writer and question. The composing coordinator injects ones that
   * yield its progress animation first.
   */
  write?: (line: string) => void;
  prompt?: typeof promptInput;
  runBrowserCallback?: (input: Readonly<{
    providerId: string;
    expected: Omit<CallbackBinding, 'pending' | 'provisioning'>;
    signal?: AbortSignal;
    resolveAuthorizationUrl(callbackOrigin: string): Promise<string>;
  }>) => Promise<CallbackBinding>;
}>;

function defaultRequest(endpoint: string): NonNullable<AuthDependencies['request']> {
  return async (path, init) => await fetch(path.startsWith('/') ? `${endpoint}${path}` : path, init);
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error(`Sign-in request failed (${response.status})`);
  return await response.json();
}

function expectedBinding(service: CliAccountServiceSelection): Omit<CallbackBinding, 'pending' | 'provisioning'> {
  return {
    purpose: 'account_directory',
    credentialTarget: 'account_directory',
    endpointUrl: service.endpoint,
    endpointServerIdentityId: service.serverIdentityId,
    canonicalServerUrl: service.canonicalServerUrl,
  };
}

class RecoveryKeyAccountMismatchError extends Error {}

function mapError(error: unknown): CliAccountServiceAuthOutcome {
  if (error instanceof CredentialRequestRedirectError || error instanceof HomeClientCertificateUnavailableError
    || error instanceof CliAccountModeDowngradeUnverifiedError) throw error;
  if (error instanceof RestrictedMachineRecoveryKeySignInError) return { kind: error.code };
  if (error instanceof RecoveryKeyAccountMismatchError) return { kind: 'account-not-found' };
  if (error instanceof Error && error.name === 'AbortError') return { kind: 'cancelled' };
  if (error instanceof Error && /timeout/iu.test(error.message)) return { kind: 'timed_out' };
  return { kind: 'account_service_unavailable' };
}

type RotatedCliAccountServiceRecoveryKey = Readonly<{ bytes: Uint8Array; locator: Uint8Array }>;
export type CliAccountServiceRecoveryKey = Uint8Array | RotatedCliAccountServiceRecoveryKey;

export function parseCliAccountServiceRecoveryKey(input: string): CliAccountServiceRecoveryKey | null {
  const parsed = parseRecoveryKey(input);
  if (!parsed.ok) return null;
  return parsed.locator === undefined ? parsed.bytes : { bytes: parsed.bytes, locator: parsed.locator };
}

async function signCliRecoveryChallenge(input: Readonly<{
  key: Uint8Array;
  locator: Uint8Array;
  legacySigningKey?: Uint8Array;
  challenge: KeyChallengeV2IssueResponse & Readonly<{ expectedAccountId?: string; requireExistingAccount?: true }>;
  proofSuite: KeyChallengeProofSuite;
  credentialKind: 'account_directory' | 'terminal' | 'account';
  continuation?: KeyChallengeContinuationV1;
}>) {
  const { key, locator, legacySigningKey, challenge, proofSuite, credentialKind, continuation } = input;
  const transcript = createKeyChallengeProofSigningInputV3({
    proofSuite, purpose: continuation?.kind ?? (credentialKind === 'account_directory' ? 'account_directory' : 'account'),
    credentialKind, locator, challenge, continuation: continuation?.digest,
  });
  const signature = proofSuite === 'ml-dsa-65'
    ? await (await import('@happier-dev/protocol/crypto/accountMlDsa65')).signInitialAccountMlDsa65Proof(transcript, key, nodeRandomBytes)
    : legacySigningKey ? tweetnacl.sign.detached(transcript, legacySigningKey) : null;
  if (!signature) throw new Error('Legacy recovery signing material is missing');
  return {
    challengeId: challenge.challengeId,
    proofSuite,
    signature: encodeBase64(signature),
    publicKey: encodeBase64(locator),
    ...(challenge.expectedAccountId ? { expectedAccountId: challenge.expectedAccountId } : {}),
    ...(challenge.requireExistingAccount ? { requireExistingAccount: true as const } : {}),
  };
}

function deriveDirectoryContentKeys(recoverySecret: Uint8Array) {
  return {
    accountContentPrivateKey: deriveAccountMachineKeyFromRecoverySecret(recoverySecret),
    accountContentRoot: deriveAccountContentRootV2(recoverySecret),
  };
}

/** A Home that makes this key's Account encrypted needs its content key, vouched for by the key itself. One with an ML-DSA-65 key has it already. */
function createContentKeyBinding(recoverySecret: Uint8Array, accountSigningSecretKey: Uint8Array) {
  const { publicKey: contentPublicKey } = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(recoverySecret));
  return {
    contentPublicKey: encodeBase64(contentPublicKey),
    contentPublicKeySig: encodeBase64(signAccountContentKeyBindingV1({ accountSigningSecretKey, contentPublicKey })),
  };
}

async function recoverDirectoryContentKeys(input: Readonly<{
  service: CliAccountServiceSelection;
  request: NonNullable<AuthDependencies['request']>;
  canonicalOrigin: string;
  key: RotatedCliAccountServiceRecoveryKey;
  directoryToken: string;
  signal?: AbortSignal;
  takeRecoveryHistory?: AuthDependencies['takeRecoveryHistory'];
}>): Promise<ReturnType<typeof deriveDirectoryContentKeys> | null> {
  const { service, request, key, directoryToken, signal } = input;
  const accountId = readAccountIdFromToken(directoryToken);
  if (!accountId) return null;
  const post = async (path: string, body: unknown, token?: string) => {
    signal?.throwIfAborted();
    return await readJson(await request(path, { method: 'POST', signal, body: JSON.stringify(body), headers: {
      'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
    } }));
  };
  const challenge = KeyChallengeV2IssueResponseSchema.parse(await post('/v1/auth/challenge', { expectedAccountId: accountId }));
  const homeId = service.serverIdentityId;
  if (challenge.audience.origin !== input.canonicalOrigin || challenge.audience.serverIdentityId !== homeId) return null;
  const signed = await signCliRecoveryChallenge({ key: key.bytes, locator: key.locator, proofSuite: 'ml-dsa-65', credentialKind: 'terminal',
    challenge: { ...challenge, expectedAccountId: accountId, requireExistingAccount: true } });
  const ordinary = await post('/v1/auth', { ...signed, credentialKind: 'terminal' });
  if (typeof ordinary !== 'object' || ordinary === null || !('token' in ordinary) || typeof ordinary.token !== 'string'
    || readAccountIdFromToken(ordinary.token) !== accountId) return null;
  const currentRoot = deriveAccountContentRootV2(key.bytes);
  const ordinaryToken = ordinary.token;
  let history: RecoverySelectedResealHistory | null = null;
  try {
    const currentRecipient = await deriveAccountXWingDraft11PublicKey(currentRoot);
    history = await readCliAccountRecoveryResealHistory({
      homeId, accountId, locator: key.locator, contentRoot: currentRoot,
      signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(key.locator),
      rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(currentRecipient),
      read: (path, body) => post(path, body, ordinaryToken),
    });
    signal?.throwIfAborted();
    if (!history) return null;
    const contentKeys = { accountContentPrivateKey: history.legacyContentKey.slice(), accountContentRoot: currentRoot.slice() };
    if (input.takeRecoveryHistory) {
      input.takeRecoveryHistory(accountId, history);
      history = null;
    }
    return contentKeys;
  } finally {
    clearRecoverySelectedResealHistory(history);
    currentRoot.fill(0);
    const signedOut = await confirmAccountSignInLogout(
      ordinaryToken, AbortSignal.timeout(configuration.sessionControlHttpTimeoutMs), request,
    );
    if (!signedOut) console.error('Could not confirm sign-out of the temporary sign-in used to recover Account Service data.');
  }
}

type CliAccountServiceAuthInput = Readonly<{
  service: CliAccountServiceSelection;
  method: CliAccountServiceRequestedMethod;
  key?: CliAccountServiceRecoveryKey;
  expectedAccountId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}>;

export async function authenticateCliAccountService(
  input: CliAccountServiceAuthInput,
  deps: AuthDependencies = {},
): Promise<CliAccountServiceAuthOutcome> {
  return await authenticateCliAccountServiceAttempt(input, deps, 'sign-in');
}

async function authenticateCliAccountServiceAttempt(
  input: CliAccountServiceAuthInput,
  deps: AuthDependencies,
  purpose: 'sign-in' | 'settle-provision',
): Promise<CliAccountServiceAuthOutcome> {
  const endpoint = normalizeAccountServiceEndpoint(input.service.endpoint);
  const canonicalUrl = input.service.canonicalServerUrl;
  const canonicalOrigin = canonicalizeKeyChallengeV2AudienceOrigin(canonicalUrl);
  // A signed audience has only an origin; transport and callback binding keep the exact address.
  if (!endpoint || !canonicalOrigin
    || (canonicalUrl !== canonicalOrigin && canonicalUrl !== normalizeAccountServiceEndpoint(canonicalUrl))) {
    return { kind: 'destination_mismatch' };
  }
  if (input.signal?.aborted) return { kind: 'cancelled' };
  const transport = deps.request ?? defaultRequest(endpoint);
  const request: NonNullable<AuthDependencies['request']> = async (path, init) =>
    await fetchWithCredentialRedirectRefusal(`${endpoint}${path}`, init, async (requestUrl, requestInit) => {
      const url = String(requestUrl);
      // Keep the injected path transport's contract while giving the shared
      // redirect owner the absolute URL of every actual HTTP hop.
      return await transport(url.startsWith(`${endpoint}/`) ? url.slice(endpoint.length) : url, requestInit);
    });
  const enrollAccount = async (token: string, recoverySecret: Uint8Array): Promise<void> => {
    const accountId = readAccountIdFromToken(token);
    if (!accountId) throw new Error('Account Service credential has no Account identity');
    await enrollAccountPqWithRecoverySecret({
      accountId, homeId: input.service.serverIdentityId, serverBaseUrl: endpoint, token, recoverySecret,
      credentialIsCurrent: async () => input.signal?.aborted !== true,
      signal: input.signal, request,
    });
  };
  const enrollNewAccount = async (
    token: string,
    recoverySecret: Uint8Array,
    recoveryKeyShown = false,
  ): Promise<void> => {
    try {
      await enrollAccount(token, recoverySecret);
      input.signal?.throwIfAborted();
    } catch (error) {
      // The service has created the Account. Preserve access to this recovery key if enrollment fails.
      try {
        if (!recoveryKeyShown) presentNewRecoveryKey(recoverySecret, deps.write);
      } finally {
        recoverySecret.fill(0);
      }
      throw error;
    }
  };
  const keyedCredential = async (
    token: string,
    acquireContentKeys: () => ReturnType<typeof deriveDirectoryContentKeys> | ReturnType<typeof recoverDirectoryContentKeys> | null,
    newAccountKey: Uint8Array | null = null,
  ): Promise<CliAccountServiceRestrictedCredential | null> => {
    const read = async () => AccountDirectoryMeResponseV1Schema.parse(await readJson(await request(ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, {
      headers: { Authorization: `Bearer ${token}` }, signal: input.signal,
    })));
    // The key of an Account made a moment ago exists only here. A read that fails must not lose it;
    // the service makes such an Account encrypted.
    const account = newAccountKey ? await read().catch((error: unknown) => {
      if (error instanceof CredentialRequestRedirectError) throw error;
      return null;
    }) : await read();
    if (input.expectedAccountId && account?.accountId !== input.expectedAccountId) {
      throw new RecoveryKeyAccountMismatchError();
    }
    if (account?.encryptionMode === 'plain') {
      const prior = await deps.readPriorCredential?.();
      const priorAccountId = prior && readAccountIdFromToken(prior.token);
      const encryption = priorAccountId && priorAccountId !== account.accountId ? null : prior?.accountContentPrivateKey ?? null;
      await admitCliReportedAccountMode(account.encryptionMode, { scope: 'account_service', encryption });
      return { token };
    }
    if (newAccountKey) await enrollNewAccount(token, newAccountKey);
    const contentKeys = await acquireContentKeys();
    return contentKeys && { token, ...contentKeys };
  };
  /** The request that creates an Account for this new key was sent, and no readable answer came back. */
  const settleUnansweredSignUp = async (key: Uint8Array, failure: unknown): Promise<CliAccountServiceAuthOutcome> => {
    if (failure instanceof HomeClientCertificateUnavailableError && failure.reason !== 'handshake_closed') throw failure;
    if (input.signal?.aborted) {
      try {
        presentNewRecoveryKey(key, deps.write);
      } finally {
        key.fill(0);
      }
      return { kind: 'cancelled' };
    }
    const { signedIn: credential, keyShown } = await signInWithUnansweredKey(key, {
      name: 'sign-in service', signal: input.signal, write: deps.write, prompt: deps.prompt,
      signIn: async () => {
        const outcome = await authenticateCliAccountServiceAttempt({
          service: input.service, method: { kind: 'key', action: 'login', mode: 'keyed' }, key, signal: input.signal,
        }, deps, 'settle-provision');
        if (outcome.kind !== 'authenticated') throw Object.assign(new Error(outcome.kind), { code: outcome.kind });
        return outcome.credential;
      },
    });
    if (credential?.accountContentPrivateKey) {
      await enrollNewAccount(credential.token, key, keyShown);
      return { kind: 'authenticated', credential, recoveryKey: key, ...(keyShown ? { recoveryKeyShown: true as const } : {}) };
    }
    input.signal?.throwIfAborted();
    if (!credential) throw failure;
    return { kind: 'authenticated', credential };
  };

  try {
    if (input.method.kind === 'certificate') {
      if (!readHomeHttpsOrigin(endpoint)) return { kind: 'destination_mismatch' };
      const post = async (path: string, body: object, signal?: AbortSignal) => await request(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
      });
      const readAnswer = async (response: Response) => {
        const payload: unknown = await response.json().catch(() => null);
        const answer = payload && typeof payload === 'object' ? payload : {};
        return {
          token: response.ok && 'success' in answer && answer.success === true
            && 'token' in answer && typeof answer.token === 'string' ? answer.token.trim() : '',
          pending: response.ok && 'success' in answer && answer.success === true
            && 'pending' in answer && typeof answer.pending === 'string' ? answer.pending : '',
          error: 'error' in answer ? answer.error : null,
        };
      };
      const refusal = (response: Response, error: unknown): CliAccountServiceAuthOutcome => {
        if (error === 'identity-changed') return { kind: 'identity_mismatch' };
        if (error === 'signup-provider-disabled' || error === 'keyed-authentication-required'
          || (input.method.action === 'provision' && error === 'not-eligible')) return { kind: 'signup-disabled' };
        if (response.status === 400 || response.status === 404) return { kind: 'update_required' };
        return { kind: 'account_service_unavailable' };
      };
      const provision = input.method.action === 'provision';
      const keyed = provision && input.method.mode === 'keyed';
      const hosted = provision && isHappierCloudServerUrl(input.service.canonicalServerUrl);
      if (provision && !await confirmCliCertificateAccountCreation({
        keyed, hosted, signal: input.signal, prompt: deps.prompt,
      })) return { kind: 'cancelled' };
      const terms = hosted ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {};
      const proof = keyed ? createExternalAuthProof(deps.randomBytes) : null;
      input.signal?.throwIfAborted();
      const started = await post('/v1/auth/mtls', {
        credentialKind: 'account_directory',
        ...(proof ? { provisionE2ee: true, proofHash: proof.proofHash }
          : provision ? { provisionPlain: true, ...terms } : {}),
      }, input.signal);
      const entry = await readAnswer(started);
      if (entry.token && !proof) return { kind: 'authenticated', credential: { token: entry.token } };
      if (!proof || !entry.pending) return refusal(started, entry.error);

      const continuation = createMtlsAccountEnrollmentContinuationV1(entry.pending);
      const issued = await post('/v1/auth/challenge', { continuation }, input.signal);
      const challenge = KeyChallengeV2IssueResponseSchema.safeParse(await issued.json().catch(() => null));
      if (!issued.ok || !challenge.success) return { kind: 'account_service_unavailable' };
      if (challenge.data.audience.serverIdentityId !== input.service.serverIdentityId) return { kind: 'identity_mismatch' };
      if (challenge.data.audience.origin !== canonicalOrigin) return { kind: 'destination_mismatch' };

      const key = (deps.randomBytes ?? (size => new Uint8Array(nodeRandomBytes(size))))(32);
      const signing = tweetnacl.sign.keyPair.fromSeed(key);
      let keepKey = false;
      try {
        const { challengeId, proofSuite, publicKey, signature } = await signCliRecoveryChallenge({
          key, locator: signing.publicKey, legacySigningKey: signing.secretKey, challenge: challenge.data,
          proofSuite: 'ed25519', credentialKind: 'account_directory', continuation,
        });
        input.signal?.throwIfAborted();
        const claim = {
          purpose: 'account_directory', provisionE2ee: true, code: entry.pending, proof: proof.proof,
          challengeId, proofSuite, publicKey, signature, ...createContentKeyBinding(key, signing.secretKey), ...terms,
        };
        let token: string;
        try {
          const response = await post('/v1/auth/mtls/claim', claim);
          const answer = await readAnswer(response);
          const spent = response.status === 401 && answer.error === 'invalid-code';
          if (!answer.token && (response.ok || response.status >= 500 || spent)) {
            throw new Error(`Certificate enrollment returned no credential (${response.status})`);
          }
          if (!answer.token) return refusal(response, answer.error);
          token = answer.token;
        } catch (error) {
          if (error instanceof CredentialRequestRedirectError) throw error;
          const recovered = await settleUnansweredSignUp(key, error);
          keepKey = recovered.kind === 'authenticated' && recovered.recoveryKey === key;
          return recovered;
        }
        // This endpoint returns a token here only after creating the new encrypted Account with these keys.
        await enrollNewAccount(token, key);
        const credential = { token, ...deriveDirectoryContentKeys(key) };
        keepKey = true;
        return { kind: 'authenticated', credential, recoveryKey: key };
      } finally {
        signing.secretKey.fill(0);
        if (!keepKey) key.fill(0);
      }
    }

    if (input.method.kind === 'key') {
      const generatedKey = input.method.action === 'provision'
        ? (deps.randomBytes ?? ((size: number) => new Uint8Array(nodeRandomBytes(size))))(32)
        : null;
      const bootstrap = input.method.action === 'provision';
      if (!bootstrap) await assertRecoveryKeySignInAllowed(configuration.activeServerId);
      const rotatedKey = input.key && !(input.key instanceof Uint8Array) ? input.key : null;
      if (bootstrap && rotatedKey) return { kind: 'key_required' };
      const key = rotatedKey?.bytes ?? (input.key instanceof Uint8Array ? input.key : generatedKey);
      if (!key || key.byteLength !== 32 || (rotatedKey && rotatedKey.locator.byteLength !== 32)) return { kind: 'key_required' };
      const keyPair = rotatedKey ? null : tweetnacl.sign.keyPair.fromSeed(key);
      const locator = rotatedKey?.locator ?? keyPair?.publicKey;
      if (!locator) return { kind: 'key_required' };
      let signUpSent = false;
      const { expectedAccountId } = input;
      const redeem = async (proofSuite: KeyChallengeProofSuite) => {
        input.signal?.throwIfAborted();
        const issue = KeyChallengeV2IssueResponseSchema.safeParse(await readJson(await request(
          '/v1/auth/account-directory/challenge',
          {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ expectedAccountId }), signal: input.signal,
          },
        )));
        if (!issue.success) return { kind: 'update_required' as const };
        if (issue.data.audience.origin !== canonicalOrigin
          || issue.data.audience.serverIdentityId !== input.service.serverIdentityId) {
          return { kind: 'identity_mismatch' as const };
        }
        input.signal?.throwIfAborted();
        const proof = await signCliRecoveryChallenge({ key, locator, legacySigningKey: keyPair?.secretKey, proofSuite,
          credentialKind: 'account_directory', challenge: {
            ...issue.data,
            ...(expectedAccountId ? { expectedAccountId } : {}),
            ...(bootstrap ? {} : { requireExistingAccount: true }),
          } });
        input.signal?.throwIfAborted();
        signUpSent = bootstrap;
        const response = await request('/v1/auth/account-directory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: input.signal,
          body: JSON.stringify({ ...proof, ...(keyPair && proofSuite === 'ed25519' ? createContentKeyBinding(key, keyPair.secretKey) : {}) }),
        });
        return { kind: 'response' as const, response, proofSuite };
      };

      let authPayload: unknown;
      let redeemedProofSuite: KeyChallengeProofSuite;
      try {
        let attempt = await redeem(bootstrap ? 'ed25519' : 'ml-dsa-65');
        if (attempt.kind !== 'response') return attempt;
        if (!bootstrap && !rotatedKey && attempt.response.status === 401) {
          const failure: unknown = await attempt.response.clone().json().catch(() => null);
          if (typeof failure === 'object' && failure !== null && 'error' in failure && failure.error === 'Invalid signature') {
            attempt = await redeem('ed25519');
          }
        }
        if (attempt.kind !== 'response') return attempt;
        authPayload = await attempt.response.json();
        if (typeof authPayload === 'object' && authPayload !== null && 'error' in authPayload) {
          if (attempt.response.status === 401 && (authPayload.error === 'account-not-found'
            || (expectedAccountId && authPayload.error === 'Invalid signature'))) {
            return { kind: 'account-not-found' };
          }
          if (attempt.response.status === 403 && authPayload.error === 'signup-disabled') {
            return { kind: 'signup-disabled' };
          }
        }
        if (bootstrap && attempt.response.status >= 500) throw new Error(`Sign-in request failed (${attempt.response.status})`);
        if (!attempt.response.ok) return { kind: 'account_service_unavailable' };
        redeemedProofSuite = attempt.proofSuite;
      } catch (error) {
        if (!signUpSent || error instanceof CredentialRequestRedirectError) throw error;
        return await settleUnansweredSignUp(key, error);
      } finally {
        keyPair?.secretKey.fill(0);
      }
      const token = typeof authPayload === 'object' && authPayload !== null && typeof (authPayload as { token?: unknown }).token === 'string'
        ? (authPayload as { token: string }).token.trim()
        : '';
      if (!token) return { kind: 'failed' };
      const credential = await keyedCredential(token, () => rotatedKey
        ? recoverDirectoryContentKeys({ service: input.service, request, canonicalOrigin, key: rotatedKey, directoryToken: token,
            signal: input.signal, takeRecoveryHistory: deps.takeRecoveryHistory })
        : deriveDirectoryContentKeys(key), generatedKey);
      if (!credential) return { kind: 'failed' };
      // The service only accepts Ed25519 when it has no PQ signer. Its prepare
      // response decides whether to publish the pair. Provision settlement owns its own enrollment.
      if (purpose === 'sign-in' && !bootstrap && redeemedProofSuite === 'ed25519' && credential.accountContentPrivateKey) {
        try {
          await enrollAccount(token, key);
        } catch {
          // The Account Service admitted the sign-in even if enrollment could not finish.
        }
        input.signal?.throwIfAborted();
      }
      return { kind: 'authenticated', credential,
        ...(generatedKey ? { recoveryKey: generatedKey } : {}) };
    }

    const providerId = input.method.providerId.trim().toLowerCase();
    if (!providerId || !input.service.advertisedMethods.oauthProviderIds.includes(providerId)) return { kind: 'update_required' };
    const result = await executeCliOAuthSignIn({
      method: { ...input.method, providerId },
      target: { kind: 'account_directory', binding: expectedBinding(input.service),
        serverIdentityId: input.service.serverIdentityId, canonicalServerUrl: input.service.canonicalServerUrl },
      request, signal: input.signal, timeoutMs: input.timeoutMs,
    }, deps);
    if (result.kind === 'unanswered') return await settleUnansweredSignUp(result.recoveryKey, result.error);
    if (result.kind === 'declined') return { kind: 'cancelled' };
    if (result.kind === 'keyless-disabled') return { kind: 'account_service_unavailable' };
    if (result.kind !== 'finalized') return result;
    const { token, recoveryKey: createdKey } = result;
    const credential: CliAccountServiceRestrictedCredential | null = result.usedKeyedMode
      ? await keyedCredential(token, () => createdKey && deriveDirectoryContentKeys(createdKey), createdKey)
      : { token };
    return credential ? { kind: 'authenticated', credential, ...(createdKey && credential.accountContentPrivateKey ? { recoveryKey: createdKey } : {}) } : { kind: 'key_required' };
  } catch (error) {
    return input.signal?.aborted ? { kind: 'cancelled' } : mapError(error);
  }
}

type CliOAuthTarget = Readonly<{
  serverIdentityId: string;
  canonicalServerUrl: string;
}> & (Readonly<{
  kind: 'account_directory';
  binding: Omit<CallbackBinding, 'pending' | 'provisioning'>;
}> | Readonly<{
  kind: 'home';
  confirmProvision(mode: 'keyed' | 'keyless'): Promise<false | { termsAcceptance?: { version: string } }>;
}>);

type CliOAuthSignInResult = Readonly<{
  kind: 'finalized';
  token: string;
  recoveryKey: Uint8Array | null;
  usedKeyedMode: boolean;
}> | Readonly<{ kind: 'unanswered'; recoveryKey: Uint8Array; error: unknown }>
  | Readonly<{ kind: 'identity_mismatch' | 'destination_mismatch' | 'account_service_unavailable' | 'key_required' }>
  | Readonly<{ kind: 'keyless-disabled' }>
  | Readonly<{ kind: 'signup-disabled'; reason?: 'username-required' }>
  | Readonly<{ kind: 'declined' }>;

export async function executeCliOAuthSignIn(input: Readonly<{
  method: Extract<CliAccountServiceRequestedMethod, { kind: 'provider' }>;
  target: CliOAuthTarget;
  request: NonNullable<AuthDependencies['request']>;
  signal?: AbortSignal;
  timeoutMs?: number;
}>, deps: Pick<AuthDependencies, 'randomBytes' | 'runBrowserCallback' | 'write'> = {}): Promise<CliOAuthSignInResult> {
  const { request } = input;
  const { providerId } = input.method;
  const admittedOAuthMode = input.method.mode;
  const randomBytes = deps.randomBytes ?? ((size: number) => new Uint8Array(nodeRandomBytes(size)));
  const recoveryKey = admittedOAuthMode === 'keyed' ? randomBytes(32) : null;
  const keylessProof = admittedOAuthMode === 'keyless' || input.target.kind === 'home'
    ? createExternalAuthProof(randomBytes)
    : null;
  const proof = keylessProof?.proof ?? null;
  const proofHash = keylessProof?.proofHash ?? null;
  const publicKey = recoveryKey
    ? encodeBase64(tweetnacl.sign.keyPair.fromSeed(recoveryKey).publicKey)
    : null;
  const directory = input.target.kind === 'account_directory' ? input.target.binding : null;
  const serverIdentityId = input.target.serverIdentityId;
  const canonicalServerUrl = input.target.canonicalServerUrl;
  let callbackPort = '';
  const resolveAuthorizationUrl = async (callbackOrigin: string): Promise<string> => {
    callbackPort = new URL(callbackOrigin).port;
    const query = new URLSearchParams({
      mode: admittedOAuthMode,
      ...(proofHash ? { proofHash } : {}),
      ...(publicKey ? { publicKey } : {}),
      ...(directory ? {
        purpose: directory.purpose,
        endpointUrl: directory.endpointUrl,
        endpointServerIdentityId: directory.endpointServerIdentityId,
        canonicalServerUrl: directory.canonicalServerUrl,
      } : {}),
    });
    const parsed = ExternalOAuthParamsResponseSchema.safeParse(await readJson(await request(
      `/v1/auth/external/${encodeURIComponent(providerId)}/params?${query}`,
      { method: 'GET', headers: { Origin: callbackOrigin }, signal: input.signal },
    )));
    if (!parsed.success || Boolean('purpose' in parsed.data) !== Boolean(directory)) {
      throw new Error('Sign-in with this service is unsupported');
    }
    if (directory && (!('purpose' in parsed.data) || parsed.data.purpose !== directory.purpose
      || !('credentialTarget' in parsed.data)
      || parsed.data.credentialTarget !== directory.credentialTarget
      || !('endpointUrl' in parsed.data)
      || parsed.data.endpointUrl !== directory.endpointUrl
      || !('endpointServerIdentityId' in parsed.data)
      || parsed.data.endpointServerIdentityId !== directory.endpointServerIdentityId
      || !('canonicalServerUrl' in parsed.data)
      || parsed.data.canonicalServerUrl !== directory.canonicalServerUrl)) {
      throw new Error('Sign-in destination mismatch');
    }
    return parsed.data.url;
  };
  const callback = directory && deps.runBrowserCallback
    ? await deps.runBrowserCallback({
        providerId,
        expected: directory,
        ...(input.signal ? { signal: input.signal } : {}),
        resolveAuthorizationUrl,
      })
    : await captureLoopbackOauthRedirect({
        callbackPath: `/oauth/${providerId}`,
        timeoutMs: input.timeoutMs,
        signal: input.signal,
        resolveAuthorizationUrl,
        openAuthorizationUrl: async (url) => {
          // A machine with no browser is the headless case this entry exists
          // for: print the link and keep the loopback listener waiting rather
          // than reporting the reachable sign-in service as unavailable.
          if (await openBrowser(url)) return;
          const write = deps.write ?? ((line: string) => console.log(line));
          for (const line of describeBrowserHandoffFallback(url, callbackPort)) write(line);
        },
      });
  if (directory) {
    if (callback.endpointServerIdentityId !== serverIdentityId) return { kind: 'identity_mismatch' };
    if (callback.purpose !== directory.purpose
      || callback.credentialTarget !== directory.credentialTarget
      || callback.endpointUrl !== directory.endpointUrl
      || callback.canonicalServerUrl !== canonicalServerUrl) return { kind: 'destination_mismatch' };
  } else if (callback.purpose || callback.credentialTarget) return { kind: 'destination_mismatch' };
  if (!callback.pending || ('error' in callback && callback.error)) return { kind: 'account_service_unavailable' };
  const homeProvisioningRequired = input.target.kind === 'home' && callback.provisioning === 'required';
  let consent: { termsAcceptance?: { version: string } } = {};
  if (input.target.kind === 'home') {
    if ('status' in callback && callback.status === 'username_required') {
      return { kind: 'signup-disabled', reason: 'username-required' };
    }
    if (admittedOAuthMode === 'keyed' && input.method.action === 'login') return { kind: 'key_required' };
    if (admittedOAuthMode === 'keyed' || homeProvisioningRequired) {
      // A keyless automatic login can discover a new Account only after the browser
      // returns. Use the Home's decision for that identity before asking for consent.
      const canProvision = admittedOAuthMode === 'keyless' && 'provisioningModes' in callback
        ? callback.provisioningModes.split(',').includes('plain')
        : input.method.action === 'provision';
      if (!canProvision) return { kind: 'signup-disabled' };
      const accepted = await input.target.confirmProvision(admittedOAuthMode);
      if (!accepted) return { kind: 'declined' };
      consent = accepted;
    }
  }
  const finalize = async (finalizeBody: object) => await request(
    `/v1/auth/external/${encodeURIComponent(providerId)}/${admittedOAuthMode === 'keyless' ? 'finalize-keyless' : 'finalize'}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(finalizeBody), signal: input.signal },
  );
  let finalizeResponse: Response;
  if (recoveryKey) {
    const keyPair = tweetnacl.sign.keyPair.fromSeed(recoveryKey);
    const operation = createExternalOAuthFinalizeContinuationV1({ providerId, pending: callback.pending });
    const provisions = input.method.action === 'provision';
    let signUpSent = false;
    const redeem = async (proofSuite: KeyChallengeProofSuite) => {
      const issue = KeyChallengeV2IssueResponseSchema.parse(await readJson(await request('/v1/auth/challenge', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ continuation: operation }), signal: input.signal,
      })));
      if (issue.audience.serverIdentityId !== serverIdentityId
        || issue.audience.origin !== canonicalizeKeyChallengeV2AudienceOrigin(canonicalServerUrl)) {
        throw new Error('Sign-in destination mismatch');
      }
      input.signal?.throwIfAborted();
      const signedProof = await signCliRecoveryChallenge({
        key: recoveryKey, locator: keyPair.publicKey, legacySigningKey: keyPair.secretKey,
        challenge: issue, proofSuite, continuation: operation, credentialKind: directory ? 'account_directory' : 'account',
      });
      input.signal?.throwIfAborted();
      signUpSent = provisions;
      return await finalize({ pending: callback.pending, ...signedProof, ...consent,
        ...(proofSuite === 'ed25519' ? createContentKeyBinding(recoveryKey, keyPair.secretKey) : {}),
        ...(!directory && proof ? { proof } : {}),
      });
    };
    try {
      finalizeResponse = await redeem(provisions ? 'ed25519' : 'ml-dsa-65');
      if (provisions) {
        const { ok, status } = finalizeResponse;
        const answer: unknown = ok || status === 400 ? await finalizeResponse.clone().json().catch(() => null) : null;
        // A sign-in works once. A used one can mean this same request arrived twice and the first one created the Account.
        const spent = typeof answer === 'object' && answer !== null && 'error' in answer && answer.error === 'invalid-pending';
        if (status >= 500 || spent || (ok && !ExternalOAuthFinalizeAuthSuccessResponseSchema.safeParse(answer).success)) {
          throw new Error(`Sign-in request failed (${status})`);
        }
      }
      if (!provisions && finalizeResponse.status === 400) {
        const failure: unknown = await finalizeResponse.clone().json().catch(() => null);
        if (typeof failure === 'object' && failure !== null && 'error' in failure && failure.error === 'invalid-signature') {
          finalizeResponse = await redeem('ed25519');
        }
      }
    } catch (error) {
      if (!signUpSent || error instanceof CredentialRequestRedirectError) throw error;
      return { kind: 'unanswered', recoveryKey, error };
    } finally {
      keyPair.secretKey.fill(0);
    }
  } else {
    const provisionPlain = directory && input.method.action === 'provision' && callback.provisioning === 'required';
    finalizeResponse = await finalize({
      pending: callback.pending,
      proof,
      ...consent,
      ...(provisionPlain ? { provisionPlain: true } : {}),
    });
  }
  if (!finalizeResponse.ok) {
    const failure = await finalizeResponse.json().catch(() => null) as { error?: unknown } | null;
    if (!directory && failure?.error === 'keyless-disabled') return { kind: 'keyless-disabled' };
    const attemptedProvision = input.method.action === 'provision' || homeProvisioningRequired;
    if (attemptedProvision && (
      failure?.error === 'keyed-authentication-required' || failure?.error === 'signup-provider-disabled'
      || (callback.provisioning === 'required' && failure?.error === 'not-eligible')
    )) return { kind: 'signup-disabled' };
    if (!directory && (failure?.error === 'restore-required' || failure?.error === 'provider-already-linked')) return { kind: 'key_required' };
    return typeof failure?.error === 'string' && /key|e2ee/iu.test(failure.error)
      ? { kind: 'key_required' }
      : { kind: 'account_service_unavailable' };
  }
  const finalized = ExternalOAuthFinalizeAuthSuccessResponseSchema.safeParse(await finalizeResponse.json());
  if (!finalized.success) return { kind: 'key_required' };
  const { token, accountCreated } = finalized.data;
  return { kind: 'finalized', token, recoveryKey: accountCreated ? recoveryKey : null,
    usedKeyedMode: recoveryKey !== null };
}
