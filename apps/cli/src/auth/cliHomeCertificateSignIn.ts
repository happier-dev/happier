import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal, resolveHomeCertificateTarget, type HomeCertificateTarget, type ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import {
  createKeyChallengeProofSigningInputV3,
  createMtlsAccountEnrollmentContinuationV1,
  KeyChallengeV2IssueResponseSchema,
} from '@happier-dev/protocol/auth/keyChallenge';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import { fetchCliHomeAuthEntry } from '@/auth/accountService/cliAuthEntryClient';
import { assertRecoveryKeySignInAllowed } from '@/auth/assertRecoveryKeySignInAllowed';
import { createExternalAuthProof } from '@/auth/externalAuthProof';
import { presentNewRecoveryKey } from '@/auth/presentNewRecoveryKey';
import { readKeyChallengeRefusal } from '@/auth/readKeyChallengeRefusal';
import { signInWithUnansweredKey } from '@/auth/signInWithUnansweredKey';
import { resolveCliHomeCertificateTarget } from '@/auth/resolveCliHomeCertificateTarget';
import type { TerminalAuthEnrollmentRuntime } from '@/auth/terminalAuthEnrollmentClient';
import type { OpenTerminalProvisioningResponseResult } from '@/auth/terminalProvisioningResponse';
import { promptInput } from '@/terminal/prompts/promptInput';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { fetchWithConfiguredHomeTransport, hasConfiguredHomeCertificateForUrl } from '@/utils/proxy/resolveHomeTransportForUrl';

export type CliHomeCertificateMethod = 'certificate' | 'certificate-enroll';

export async function readCliHomeCertificateMethods(input: Readonly<{
  target: ResolvedHomeTarget;
  plan?: HomeCertificateTarget;
  runtime: Pick<TerminalAuthEnrollmentRuntime, 'runtimeOrigin'>;
  redirect?: 'error';
  signal?: AbortSignal;
}>): Promise<Readonly<{
  methods: readonly CliHomeCertificateMethod[];
  automatic: CliHomeCertificateMethod | null;
  oauthAutomatic?: Readonly<{ kind: 'provider'; providerId: string; action: 'login' | 'provision'; mode: 'keyed' | 'keyless' }>;
  unavailable?: 'destination_unavailable';
}>> {
  const ordinary = { methods: [], automatic: null };
  const gateway = input.plan ?? resolveHomeCertificateTarget({
    applicationUrl: input.target.applicationUrl,
    descriptor: input.target.descriptor,
    credentialDestination: input.target.credentialDestination,
  });
  const entry = await fetchCliHomeAuthEntry({
    serverUrl: input.runtime.runtimeOrigin,
    purpose: 'home',
    ...(input.redirect ? { redirect: input.redirect } : {}),
    signal: input.signal,
  })
    .catch(error => {
      // The catalog read is optional for pairing when this Home has no certificate destination.
      if (gateway.status === 'unavailable' && error instanceof CredentialRequestRedirectError) return null;
      throw error;
    });
  if (entry?.kind !== 'ready' || entry.projection.state !== 'ready') return ordinary;
  const { actions, autoRedirect } = entry.projection;
  const oauth = actions.find(action => action.kind === 'authenticate' && action.origin === 'home'
    && (action.methodId === 'github' || action.presentation?.providerKind === 'github_app_identity'
      || action.presentation?.providerKind === 'oidc')
    && action.methodId === autoRedirect?.methodId && action.action === autoRedirect.action && action.mode === autoRedirect.mode);
  const oauthAutomatic = oauth?.kind === 'authenticate' && autoRedirect ? {
    kind: 'provider' as const, providerId: autoRedirect.methodId, action: autoRedirect.action,
    mode: autoRedirect.mode === 'keyed' || (autoRedirect.mode === 'either' && oauth.recommendedProvisionMode === 'e2ee')
      ? 'keyed' as const : 'keyless' as const,
  } : undefined;
  const offered = { ...ordinary, ...(oauthAutomatic ? { oauthAutomatic } : {}) };
  const methods = new Set<CliHomeCertificateMethod>();
  let automatic: CliHomeCertificateMethod | null = null;
  for (const action of actions) {
    if (action.methodId !== 'mtls' || action.origin !== 'home') continue;
    let method: CliHomeCertificateMethod;
    if (action.action === 'provision' && action.mode === 'keyed') method = 'certificate-enroll';
    else if (action.action === 'login' || (action.action === 'provision' && action.mode === 'keyless')) method = 'certificate';
    else continue;
    methods.add(method);
    if (autoRedirect?.methodId === action.methodId && autoRedirect.action === action.action && autoRedirect.mode === action.mode) {
      automatic = method;
    }
  }
  if (gateway.status === 'unavailable') return methods.size ? { ...offered, unavailable: 'destination_unavailable' } : offered;
  return {
    ...offered,
    methods: Array.from(methods),
    automatic: automatic && gateway.status === 'ready' && hasConfiguredHomeCertificateForUrl(gateway.applicationUrl) ? automatic : null,
  };
}

type CertificateResponse = Readonly<{
  token: string;
  opened: OpenTerminalProvisioningResponseResult;
  /** Only for an Account created here. The caller finishes its setup with this key, then wipes it. */
  createdWith?: Uint8Array;
}>;
type CertificateOutcome =
  | Readonly<{ kind: 'authenticated'; response: CertificateResponse; runtime: TerminalAuthEnrollmentRuntime }>
  | Readonly<{ kind: 'destination_unavailable'; gatewayUrl?: string }>
  | Readonly<{ kind: 'restore' | 'cancelled' | 'declined' | 'connection_unavailable' | 'refused' }>;

type CertificatePayload = Readonly<{ success?: unknown; error?: unknown; token?: unknown; pending?: unknown }>;
async function readPayload(response: Response): Promise<CertificatePayload> {
  const value: unknown = await response.json().catch(() => null);
  return value && typeof value === 'object' ? value : {};
}

function readToken(payload: CertificatePayload): string | null {
  return payload.success === true && typeof payload.token === 'string' && payload.token ? payload.token : null;
}

function readRefusal(response: Response, payload: CertificatePayload): CertificateOutcome {
  return { kind: response.status === 409 && payload.error === 'restore-required' ? 'restore' : 'refused' };
}

export async function confirmCliCertificateAccountCreation(input: Readonly<{
  keyed: boolean;
  hosted: boolean;
  signal?: AbortSignal;
  prompt?: typeof promptInput;
}>): Promise<boolean> {
  const terms = 'accept the Happier Terms of Service (https://docs.happier.dev/legal/terms)';
  const question = input.keyed
    ? `Create an Account for this certificate with end-to-end encryption${input.hosted ? ` and ${terms}` : ''}`
    : `New here? This makes an Account without end-to-end encryption.${input.hosted ? ` To continue, ${terms}.` : ''}`;
  const decision = await input.prompt?.(`${question} [y/N]? `, { signal: input.signal });
  return decision !== undefined && /^y(?:es)?$/iu.test(decision.trim());
}

/** Runs once this computer is registered. The Account exists and its key was shown, so a failure never undoes the sign-in. */
export async function finishCreatedHomeAccountSetup(input: Readonly<{
  token: string;
  secret: Uint8Array;
  runtimeOrigin: string;
  redirect?: 'error';
  canonicalServerUrl: string;
  serverIdentityId: string;
  signal?: AbortSignal;
}>): Promise<void> {
  const { runtimeOrigin, ...account } = input;
  const { finishCreatedAccountWithRecoverySecret, formatUnfinishedEncryptionSetup } = await import('@/cli/commands/auth/nativeEmail');
  const finished = await runWithServerHttpBaseUrl(runtimeOrigin, () =>
    finishCreatedAccountWithRecoverySecret({ ...account, serverApiUrl: runtimeOrigin })).catch(() => false);
  if (finished) return;
  console.log(formatUnfinishedEncryptionSetup(' with the recovery key above'));
}

export async function signInWithCliHomeCertificate(input: Readonly<{
  method: CliHomeCertificateMethod;
  target: ResolvedHomeTarget;
  plan?: HomeCertificateTarget;
  runtime?: TerminalAuthEnrollmentRuntime;
  canonicalServerUrl: string;
  serverId: string;
  serverIdentityId: string;
  automatic: boolean;
  confirmGateway?: (applicationUrl: string) => Promise<boolean>;
  current: () => boolean;
  signal?: AbortSignal;
}>): Promise<CertificateOutcome> {
  const target = await resolveCliHomeCertificateTarget({
    target: input.target, plan: input.plan, serverIdentityId: input.serverIdentityId, signal: input.signal,
    verifiedEndpointUrl: input.runtime?.carrier === 'https' ? input.runtime.runtimeOrigin : undefined,
    ...(!input.automatic && input.confirmGateway ? { confirmGateway: input.confirmGateway } : {}),
  });
  if (target.status === 'unavailable') {
    return { kind: 'destination_unavailable', ...(target.gatewayUrl ? { gatewayUrl: target.gatewayUrl } : {}) };
  }
  if (!input.current()) return { kind: 'destination_unavailable' };
  const gateway = target.applicationUrl;
  const runtime: TerminalAuthEnrollmentRuntime = input.runtime ?? {
    runtimeOrigin: gateway,
    carrier: 'https',
    authenticatedCredentialDestination: { kind: 'https', applicationUrl: gateway },
    featuresRedirect: 'error',
  };
  const { runtimeOrigin } = runtime;
  const post = (base: string, path: string, body: object, signal?: AbortSignal) =>
    fetchWithCredentialRedirectRefusal(`${base.replace(/\/+$/u, '')}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal, redirect: 'error',
    }, fetchWithConfiguredHomeTransport);

  const postBeforeClaim = (base: string, path: string, body: object) =>
    post(base, path, body, input.signal).catch(error => {
      input.signal?.throwIfAborted();
      const { kind } = classifyServerEndpointError(error, { allowMessageHeuristics: false });
      if (kind === 'network' || kind === 'timeout') return null;
      throw error;
    });

  const keyed = input.method === 'certificate-enroll';
  const proof = keyed ? createExternalAuthProof() : undefined;
  const credentialKind = 'account';
  // The wire only sends a credential kind when requesting a terminal sign-in.
  input.signal?.throwIfAborted();
  let started = await postBeforeClaim(gateway, '/v1/auth/mtls', proof
    ? { purpose: 'mtls_account_enrollment', proofHash: proof.proofHash }
    : {});
  if (!started) return { kind: 'connection_unavailable' };
  let pending = await readPayload(started);
  if (!keyed && started.status === 403 && pending.error === 'keyed-authentication-required' && !input.automatic) {
    input.signal?.throwIfAborted();
    if (!input.current()) return { kind: 'cancelled' };
    if (!await confirmCliCertificateAccountCreation({
      keyed: false, hosted: false, signal: input.signal, prompt: promptInput,
    })) return { kind: 'declined' };
    input.signal?.throwIfAborted();
    if (!input.current()) return { kind: 'cancelled' };
    started = await postBeforeClaim(gateway, '/v1/auth/mtls', { provisionPlain: true });
    if (!started) return { kind: 'connection_unavailable' };
    pending = await readPayload(started);
  }
  if (!started.ok) return readRefusal(started, pending);
  const existingToken = readToken(pending);
  if (existingToken) return { kind: 'authenticated', runtime, response: {
    token: existingToken, opened: { type: 'tokenOnly', authenticated: true },
  } };
  if (!proof || pending.success !== true || typeof pending.pending !== 'string' || !pending.pending) return { kind: 'refused' };

  await assertRecoveryKeySignInAllowed(input.serverId);
  input.signal?.throwIfAborted();
  if (!input.current()) return { kind: 'cancelled' };
  const hosted = isHappierCloudServerUrl(input.canonicalServerUrl);
  if (hosted || input.automatic) {
    const prompt = hosted
      ? 'Accept the Happier Terms of Service (https://docs.happier.dev/legal/terms) [y/N]? '
      : 'Create an encrypted Happier account for this certificate [y/N]? ';
    const accepted = await promptInput(prompt, { signal: input.signal });
    if (!/^y(?:es)?$/iu.test(accepted.trim())) return { kind: 'declined' };
  }
  input.signal?.throwIfAborted();
  if (!input.current()) return { kind: 'cancelled' };
  const code = pending.pending;
  const operation = createMtlsAccountEnrollmentContinuationV1(code);
  const issued = await postBeforeClaim(runtimeOrigin, '/v1/auth/challenge', { continuation: operation });
  if (!issued) return { kind: 'connection_unavailable' };
  if (!issued.ok) return { kind: 'refused' };
  const challenge = KeyChallengeV2IssueResponseSchema.safeParse(await readPayload(issued));
  input.signal?.throwIfAborted();
  if (!challenge.success) return { kind: 'refused' };
  if (await readKeyChallengeRefusal({
    challenge: challenge.data, serverIdentityId: input.serverIdentityId,
    serverUrl: input.canonicalServerUrl, endpointUrl: runtimeOrigin, redirect: runtime.featuresRedirect, signal: input.signal,
  })) return { kind: 'destination_unavailable' };

  const secret = randomBytes(32);
  const signing = tweetnacl.sign.keyPair.fromSeed(secret);
  const machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);
  let keepMachineKey = false;
  try {
    const signature = tweetnacl.sign.detached(createKeyChallengeProofSigningInputV3({
      proofSuite: 'ed25519', purpose: operation.kind, credentialKind, locator: signing.publicKey,
      challenge: challenge.data, continuation: operation.digest,
    }), signing.secretKey);
    const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const contentPublicKeySig = signAccountContentKeyBindingV1({
      accountSigningSecretKey: signing.secretKey, contentPublicKey,
    });
    input.signal?.throwIfAborted();
    if (!input.current()) return { kind: 'cancelled' };
    // A sent claim can commit even if the terminal is cancelled. Read it and
    // show its recovery key before returning to the normal custody checks.
    const answer = await post(runtimeOrigin, '/v1/auth/mtls/claim', {
      purpose: operation.kind, code, proof: proof.proof, challengeId: challenge.data.challengeId, proofSuite: 'ed25519',
      publicKey: encodeBase64(signing.publicKey, 'base64'), signature: encodeBase64(signature, 'base64'),
      contentPublicKey: encodeBase64(contentPublicKey, 'base64'), contentPublicKeySig: encodeBase64(contentPublicKeySig, 'base64'),
      ...(hosted ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}),
    }).then(
      async response => ({ response, payload: await readPayload(response) }),
      (failure: unknown) => ({ failure }),
    );
    let token = 'response' in answer && answer.response.ok ? readToken(answer.payload) : null;
    let keyShown = false;
    if (!token) {
      // A claim works once. A used code can mean this same request arrived twice and the first one created the Account.
      const spent = 'response' in answer && answer.response.status === 401 && answer.payload.error === 'invalid-code';
      if ('response' in answer && !answer.response.ok && answer.response.status < 500 && !spent) return readRefusal(answer.response, answer.payload);
      const { authenticateExistingAccountWithLegacySecret } = await import('@/cli/commands/auth/nativeEmail');
      ({ signedIn: token, keyShown } = await signInWithUnansweredKey(secret, {
        name: 'Home', signal: input.signal,
        signIn: () => runWithServerHttpBaseUrl(runtimeOrigin, () => authenticateExistingAccountWithLegacySecret({
          secret, serverApiUrl: runtimeOrigin, serverIdentityId: input.serverIdentityId, canonicalServerUrl: input.canonicalServerUrl,
          signal: input.signal, credentialKind,
        })),
      }));
      if (!token) {
        if ('failure' in answer) throw answer.failure;
        return { kind: 'refused' };
      }
    }
    if (!keyShown) presentNewRecoveryKey(secret);
    const contentRoot = deriveAccountContentRootV2(secret);
    keepMachineKey = true;
    return { kind: 'authenticated', runtime, response: { token,
      opened: { type: 'dataKey', key: machineKey, contentRoot, authenticated: true }, createdWith: new Uint8Array(secret),
    } };
  } finally {
    secret.fill(0);
    signing.secretKey.fill(0);
    if (!keepMachineKey) machineKey.fill(0);
  }
}
