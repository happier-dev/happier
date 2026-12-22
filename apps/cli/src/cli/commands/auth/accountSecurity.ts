import { randomBytes } from 'node:crypto';
import { ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1, ACCOUNT_IDENTITY_DISCONNECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ACCOUNT_SECURITY_COMMAND_USAGE, ACCOUNT_SECURITY_USAGE } from './accountSecurityHelp';
export { ACCOUNT_SECURITY_USAGE } from './accountSecurityHelp';
import axios from '@/api/client/credentialAxios';

import { ACCOUNT_PASSWORD_MUTATION_CHALLENGE_PATH_V1, ACCOUNT_PASSWORD_ENROLL_EMAIL_REQUEST_PATH_V1, AccountEmailChangeRequestV1Schema, AccountPasswordEnrollRequestV1Schema, AccountPasswordEnrollEmailRequestV1Schema, AccountEmailChangeRequestResponseV1Schema, AccountPasswordChangeRequestV1Schema, AccountPasswordRemoveRequestV1Schema, AccountSecurityGetResponseV1Schema, AccountSecurityRouteErrorV1Schema, PasswordMutationPreparationRequestV1Schema, PasswordMutationPreparationResponseV1Schema } from '@happier-dev/protocol/auth/accountSecurity';
import { AccountExternalAuthProofV1Schema } from '@happier-dev/protocol/auth/accountExternalAuthProof';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { buildE2eeAccountPasswordChangeRequestV1, buildE2eeAccountPasswordEnrollRequestV1, buildE2eeAccountPasswordRemoveRequestV1 } from '@happier-dev/protocol/auth/accountSecurityCrypto';
import { canonicalizeKeyChallengeV2AudienceOrigin } from '@happier-dev/protocol/auth/keyChallenge';
import { createPasswordCredentialMutationDigestV1, createPasswordCredentialTargetDigestV1 } from '@happier-dev/protocol/auth/passwordMutationChallenge';
import { parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { normalizeVerifiedEmail } from '@happier-dev/protocol/auth/verifiedEmail';
import type { ActionExecuteResult, ActionId, AccountSecurityGetResponseV1 } from '@happier-dev/protocol';

import { isAuthenticationError } from '@/api/client/httpStatusError';
import { configuration } from '@/configuration';
import { decodeJwtPayload } from '@/cloud/decodeJwtPayload';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { CliReloginRequiredError, hasStoredSessionCredentialProvenance, readStoredCredentials, type StoredCredentials } from '@/persistence';
import { assertCommandArguments, readFlagValue, readRawFlagValue } from '@/cli/commands/shared/argvFlags';
import { printJsonEnvelope, wantsJson, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { applyServerSelectionFromArgs } from '@/server/serverSelection';
import { AuthSecretsStdinError, expandAuthSecretsFromStdin } from './stdinSecrets';



export class AccountSecurityCommandError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    const messages: Readonly<Record<string, string>> = {
      unsupported: 'This Home does not support this operation. Update it and try again.',
      not_authenticated: 'Run happier auth login for the selected Home first.',
      present_user_required:
        'Use the selected Home’s stored interactive login to manage Account security. API tokens cannot change passwords or email.',
      cancelled: 'The Account security operation was cancelled before any change began.',
      confirmation_declined: 'Confirmation declined. No change was made.',
      invalid_arguments: ACCOUNT_SECURITY_USAGE,
      invalid_recovery_key: 'Enter a valid Account recovery key.',
      home_identity_unavailable: 'The selected Home identity could not be verified. No password change was made.',
      certificate_destination_unavailable: 'Certificate sign-in needs a verified HTTPS address for this Home.',
      reauthentication_required:
        'A linked OAuth or mTLS sign-in could not authorize this exact password enrollment. No change was made.',
    };
    super(message ?? messages[code] ?? code);
  }
}

async function createAccountSecurityActionRuntime(
  credentials: StoredCredentials,
  signal?: AbortSignal,
  confirmedActionId?: ActionId,
) {
  const { createCliActionExecutorFromCredentials } = await import(
    '@/session/actions/createCliActionExecutorFromCredentials'
  );
  const serverId = configuration.activeServerId;
  const serverUrl = configuration.serverUrl;
  const serverApiUrl = resolveServerHttpBaseUrl();
  const context = {
    surface: 'cli' as const,
    actionCaller: { kind: 'host' as const },
    serverId,
    ...(signal ? { signal } : {}),
  };
  return {
    serverId,
    serverUrl,
    serverApiUrl,
    executor: createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl }),
    context,
    mutationContext: confirmedActionId
      ? { ...context, presentUserConfirmation: { actionId: confirmedActionId } }
      : context,
  };
}

async function readAccountSecurityRoute(
  serverApiUrl: string,
  credentials: StoredCredentials,
  signal?: AbortSignal,
): Promise<AccountSecurityGetResponseV1> {
  signal?.throwIfAborted();
  const response = await axios.get<unknown>(`${serverApiUrl}/v1/account/security`, {
    headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' },
    ...(signal ? { signal } : {}),
    validateStatus: () => true,
  });
  signal?.throwIfAborted();
  if (response.status < 200 || response.status >= 300) {
    if (response.status === 404 || response.status === 405 || response.status === 501) {
      throw new AccountSecurityCommandError('unsupported');
    }
    const parsed = AccountSecurityRouteErrorV1Schema.safeParse(response.data);
    throw new AccountSecurityCommandError(
      parsed.success ? parsed.data.error : 'account_security_operation_failed',
    );
  }
  return AccountSecurityGetResponseV1Schema.parse(response.data);
}

async function readAccountSecurityProjection(
  runtime: Awaited<ReturnType<typeof createAccountSecurityActionRuntime>>,
) {
  return AccountSecurityGetResponseV1Schema.parse(
    unwrap(await runtime.executor.execute('account.security.get', {}, runtime.context)),
  );
}

async function readSelectedAccountSecurity(credentials: StoredCredentials, signal?: AbortSignal) {
  if (hasStoredSessionCredentialProvenance(credentials)) {
    return await readAccountSecurityProjection(await createAccountSecurityActionRuntime(credentials, signal));
  }
  return await readAccountSecurityRoute(resolveServerHttpBaseUrl(), credentials, signal);
}

async function withRecoverySecret<T>(
  credentials: StoredCredentials,
  args: readonly string[],
  signal: AbortSignal | undefined,
  use: (secret: Uint8Array, locator?: Uint8Array) => Promise<T>,
): Promise<T> {
  if (credentials.encryption?.type === 'legacy') {
    return await use(credentials.encryption.secret, credentials.encryption.recoveryLocator);
  }
  let entered = readSecretFlag(args, '--recovery-key');
  if (!entered) {
    if (wantsJson(args)) {
      throw new AccountSecurityCommandError('invalid_arguments', 'Supply the Account recovery key with --recovery-key-stdin.');
    }
    const { promptSecretInput } = await import('@/terminal/prompts/promptInput');
    entered = await promptSecretInput('Account recovery key: ', { signal });
    if (!entered) throw new AccountSecurityCommandError('cancelled');
  }
  signal?.throwIfAborted();
  const key = parseRecoveryKey(entered);
  if (!key.ok) throw new AccountSecurityCommandError('invalid_recovery_key');
  try {
    return await use(key.bytes, key.locator);
  } finally {
    key.bytes.fill(0);
  }
}

function normalizeSecurityEmail(email: string | null): string | null {
  if (email === null) return null;
  const normalized = normalizeVerifiedEmail(email);
  if (!normalized) throw new AccountSecurityCommandError('account_security_operation_failed');
  return normalized.normalizedEmail;
}

async function resolveMutationAudience(
  runtime: Awaited<ReturnType<typeof createAccountSecurityActionRuntime>>,
  credentials: StoredCredentials,
  signal?: AbortSignal,
) {
  const { fetchServerFeaturesSnapshot } = await import('@/features/serverFeaturesClient');
  const origin = canonicalizeKeyChallengeV2AudienceOrigin(runtime.serverUrl);
  const snapshot = await fetchServerFeaturesSnapshot({
    serverUrl: runtime.serverApiUrl,
    token: credentials.token,
    ...(signal ? { signal } : {}),
  });
  const serverIdentityId = snapshot.status === 'ready'
    ? snapshot.features.capabilities.serverIdentity.serverIdentityId?.trim() ?? ''
    : '';
  if (!origin || !serverIdentityId) throw new AccountSecurityCommandError('home_identity_unavailable');
  return { origin, serverIdentityId };
}

async function resolveAccountProfile(
  runtime: Awaited<ReturnType<typeof createAccountSecurityActionRuntime>>,
  credentials: StoredCredentials,
  signal?: AbortSignal,
) {
  const { AccountProfileResponseSchema } = await import('@happier-dev/protocol/account/profile');
  signal?.throwIfAborted();
  const response = await axios.get<unknown>(`${runtime.serverApiUrl}/v1/account/profile`, {
    headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' },
    ...(signal ? { signal } : {}),
    validateStatus: () => true,
  });
  signal?.throwIfAborted();
  if (response.status < 200 || response.status >= 300) {
    throw new AccountSecurityCommandError('account_security_operation_failed');
  }
  const profile = AccountProfileResponseSchema.safeParse(response.data);
  if (!profile.success || profile.data.id.trim().length === 0) {
    throw new AccountSecurityCommandError('account_security_operation_failed');
  }
  return profile.data;
}

async function resolveAccountId(
  runtime: Awaited<ReturnType<typeof createAccountSecurityActionRuntime>>,
  credentials: StoredCredentials,
  signal?: AbortSignal,
): Promise<string> {
  return (await resolveAccountProfile(runtime, credentials, signal)).id;
}

async function acquirePlainEnrollmentExternalAuthProof(input: Readonly<{
  runtime: Awaited<ReturnType<typeof createAccountSecurityActionRuntime>>;
  credentials: StoredCredentials;
  linkedProviderIds: readonly string[];
  requestDigest: string;
  signal?: AbortSignal;
}>) {
  const { AuthEntryProjectionV1Schema, AuthEntryRequestV1Schema } = await import('@happier-dev/protocol/auth/entry');
  const entryResponse = await axios.post<unknown>(
    `${input.runtime.serverApiUrl}/v1/auth/entry`,
    AuthEntryRequestV1Schema.parse({ v: 1, scope: { kind: 'home' } }),
    {
      headers: { Authorization: `Bearer ${input.credentials.token}`, 'Content-Type': 'application/json' },
      ...(input.signal ? { signal: input.signal } : {}),
      validateStatus: () => true,
    },
  );
  input.signal?.throwIfAborted();
  const entry = entryResponse.status >= 200 && entryResponse.status < 300
    ? AuthEntryProjectionV1Schema.safeParse(entryResponse.data)
    : null;
  if (!entry?.success || entry.data.scope.kind !== 'home' || entry.data.state !== 'ready') {
    throw new AccountSecurityCommandError('reauthentication_required');
  }
  const available = new Set(entry.data.actions.flatMap((action) => {
    if (action.action !== 'login' || action.origin !== 'home') return [];
    if (action.methodId === 'mtls') return ['mtls'];
    return action.mode === 'keyless' || action.mode === 'either'
      ? [action.methodId.trim().toLowerCase()]
      : [];
  }));
  const provider = input.linkedProviderIds
    .map((id) => id.trim().toLowerCase())
    .find((id) => id.length > 0 && available.has(id));
  if (!provider) throw new AccountSecurityCommandError('reauthentication_required');

  const { createExternalAuthProof } = await import('@/auth/externalAuthProof');
  const { proof, proofHash } = createExternalAuthProof();
  if (provider === 'mtls') {
    const expected = await resolveMutationAudience(input.runtime, input.credentials, input.signal);
    const { resolveCliHomeCertificateTarget } = await import('@/auth/resolveCliHomeCertificateTarget');
    const gateway = await resolveCliHomeCertificateTarget({
      serverId: input.runtime.serverId,
      serverIdentityId: expected.serverIdentityId,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (!gateway) throw new AccountSecurityCommandError('certificate_destination_unavailable');
    const { fetchWithCredentialRedirectRefusal } = await import('@happier-dev/cli-common/homeTarget');
    const { fetchWithConfiguredHomeTransport } = await import('@/utils/proxy/resolveHomeTransportForUrl');
    const response = await fetchWithCredentialRedirectRefusal(`${gateway}/v1/auth/mtls`, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${input.credentials.token}`, 'Content-Type': 'application/json' },
      ...(input.signal ? { signal: input.signal } : {}),
      body: JSON.stringify({
        purpose: 'account_password_enrollment',
        proofHash,
        requestDigest: input.requestDigest,
      }),
    }, fetchWithConfiguredHomeTransport);
    const payload: unknown = response.ok ? await response.json() : null;
    input.signal?.throwIfAborted();
    if (
      !payload
      || typeof payload !== 'object'
      || !('success' in payload)
      || payload.success !== true
      || !('pending' in payload)
      || typeof payload.pending !== 'string'
    ) {
      throw new AccountSecurityCommandError('reauthentication_required');
    }
    return AccountExternalAuthProofV1Schema.parse({ provider, pending: payload.pending, proof });
  }

  const { captureLoopbackOauthRedirect } = await import('@/cloud/loopbackOauthPkce');
  const { openBrowser } = await import('@/ui/openBrowser');
  const callback = await captureLoopbackOauthRedirect({
    callbackPath: `/oauth/${provider}`,
    ...(input.signal ? { signal: input.signal } : {}),
    resolveAuthorizationUrl: async (callbackOrigin) => {
      const { ExternalOAuthParamsResponseSchema } = await import('@happier-dev/protocol/auth/externalOAuth');
      const query = new URLSearchParams({
        mode: 'keyless',
        purpose: 'account_password_enrollment',
        proofHash,
        requestDigest: input.requestDigest,
      });
      const response = await axios.get<unknown>(
        `${input.runtime.serverApiUrl}/v1/auth/external/${encodeURIComponent(provider)}/params?${query}`,
        {
          headers: { Authorization: `Bearer ${input.credentials.token}`, Origin: callbackOrigin },
          ...(input.signal ? { signal: input.signal } : {}),
          validateStatus: () => true,
        },
      );
      const parsed = response.status >= 200 && response.status < 300
        ? ExternalOAuthParamsResponseSchema.safeParse(response.data)
        : null;
      if (!parsed?.success) throw new AccountSecurityCommandError('reauthentication_required');
      return parsed.data.url;
    },
    openAuthorizationUrl: async (url) => {
      if (!await openBrowser(url)) throw new AccountSecurityCommandError('reauthentication_required');
    },
  });
  if (
    callback.error
    || callback.flow !== 'auth'
    || callback.mode !== 'keyless'
    || callback.purpose !== 'account_password_enrollment'
    || typeof callback.pending !== 'string'
    || callback.pending.length === 0
  ) {
    throw new AccountSecurityCommandError('reauthentication_required');
  }
  return AccountExternalAuthProofV1Schema.parse({ provider, pending: callback.pending, proof });
}

async function preparePasswordMutation(
  runtime: Awaited<ReturnType<typeof createAccountSecurityActionRuntime>>,
  credentials: StoredCredentials,
  body: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  signal?.throwIfAborted();
  const response = await axios.post<unknown>(
    `${runtime.serverApiUrl}${ACCOUNT_PASSWORD_MUTATION_CHALLENGE_PATH_V1}`,
    PasswordMutationPreparationRequestV1Schema.parse(body),
    {
      headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' },
      ...(signal ? { signal } : {}),
      validateStatus: () => true,
    },
  );
  signal?.throwIfAborted();
  if (response.status < 200 || response.status >= 300) {
    const parsed = AccountSecurityRouteErrorV1Schema.safeParse(response.data);
    throw new AccountSecurityCommandError(
      parsed.success ? parsed.data.error : 'account_security_operation_failed',
    );
  }
  return response.data;
}

function projectAccountSecurityFailure(error: unknown): { code: string; message: string } {
  if (error instanceof AccountSecurityCommandError || error instanceof CliReloginRequiredError) {
    return { code: error.code, message: error.message };
  }
  if (
    axios.isCancel(error)
    || (error instanceof Error && (error.name === 'AbortError' || error.name === 'CanceledError'))
  ) {
    const cancelled = new AccountSecurityCommandError('cancelled');
    return { code: cancelled.code, message: cancelled.message };
  }
  if (isAuthenticationError(error)) {
    const unauthenticated = new AccountSecurityCommandError('not_authenticated');
    return { code: unauthenticated.code, message: unauthenticated.message };
  }
  return { code: 'account_security_operation_failed', message: 'The Account security operation failed.' };
}

function unwrap(result: ActionExecuteResult): unknown {
  if (!result.ok) {
    throw new AccountSecurityCommandError(result.errorCode ?? 'account_security_operation_failed',
      // This refusal's own text says how to recover; other failure text stays private here.
      result.errorCode === 'approval_origin_unavailable' ? result.error : undefined);
  }
  return result.result;
}

function readSecretFlag(args: readonly string[], flag: string): string | null {
  // Password bytes are caller-owned authentication material. The generic
  // flag reader trims identifier-shaped values, while password inputs must
  // preserve their exact Unicode/UTF-8 sequence across every client.
  const value = readRawFlagValue(args, flag);
  return value && value.length > 0 ? value : null;
}

async function readSecretFlagOrPrompt(args: readonly string[], flag: string, prompt: string): Promise<string> {
  const fromFlag = readSecretFlag(args, flag);
  if (fromFlag) return fromFlag;
  if (args.includes('--json')) {
    throw new AccountSecurityCommandError(
      'invalid_arguments',
      `Option ${flag} requires a value in --json mode. Pass ${flag} <value>.`,
    );
  }
  const { promptSecretInput } = await import('@/terminal/prompts/promptInput');
  const entered = await promptSecretInput(prompt);
  if (!entered) throw new AccountSecurityCommandError('invalid_arguments', `Option ${flag} requires a value.`);
  return entered;
}

async function confirmDangerousAction(message: string, args: readonly string[]): Promise<void> {
  if (args.includes('--yes')) return;
  if (args.includes('--json')) {
    throw new AccountSecurityCommandError(
      'confirmation_declined',
      'Refusing a dangerous Account security change without confirmation. Re-run with --yes after reviewing the consequences.',
    );
  }
  const { promptConfirmYesNo } = await import('@/terminal/prompts/promptConfirmYesNo');
  const confirmed = await promptConfirmYesNo(message, { default: 'no' });
  if (!confirmed) throw new AccountSecurityCommandError('confirmation_declined');
}

export async function handleAuthSecurityCommand(args: string[], signal?: AbortSignal): Promise<void> {
  const kind = 'auth_security_get';
  try {
    args = await applyServerSelectionFromArgs(args);
    signal?.throwIfAborted();
    const subcommand = args[0];
    if (args.includes('--help') || args.includes('-h')) {
      console.log(ACCOUNT_SECURITY_COMMAND_USAGE);
      return;
    }
    if (subcommand === 'connect-certificate' || subcommand === 'replace-certificate' || subcommand === 'disconnect-certificate') {
      assertCommandArguments(args, {
        usage: ACCOUNT_SECURITY_COMMAND_USAGE,
        startIndex: 1,
        booleanFlags: ['--json'],
        valueFlags: [],
        maxPositionals: 0,
      });
      const disconnect = subcommand === 'disconnect-certificate';
      const input = disconnect ? { provider: 'mtls' } : {
        provider: 'mtls', intent: subcommand === 'replace-certificate' ? 'replace' : 'connect',
      };
      const { handleActionsCommand } = await import('../actions');
      await handleActionsCommand([
        'invoke', disconnect ? ACCOUNT_IDENTITY_DISCONNECT_ACTION_ID_V1 : ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1,
        '--input-json', JSON.stringify(input), ...args.slice(1),
      ], {}, signal);
      return;
    }
    if (subcommand !== 'get') {
      console.error(ACCOUNT_SECURITY_COMMAND_USAGE);
      process.exitCode = 1;
      return;
    }
    assertCommandArguments(args, {
      usage: 'Usage: happier auth security get [--json]',
      startIndex: 1,
      booleanFlags: ['--json'],
      valueFlags: [],
      maxPositionals: 0,
    });
    const credentials = await readStoredCredentials();
    if (!credentials) throw new AccountSecurityCommandError('not_authenticated');
    // The safe projection is intentionally readable with either interactive
    // credentials or a PAT. Mutations below retain the stricter provenance
    // check. PAT reads use the canonical authenticated route directly; the
    // shared Action remains the interactive host adapter for the same owner.
    const data = await readSelectedAccountSecurity(credentials, signal);
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else await writeJsonStdout(data, { pretty: true });
  } catch (error) {
    const { code, message } = projectAccountSecurityFailure(error);
    if (wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: { code, message } });
    else {
      console.error(message);
      process.exitCode = 1;
    }
  }
}

export async function handleAuthPasswordCommand(args: string[], signal?: AbortSignal): Promise<void> {
  const subcommand = args[0];
  if (!subcommand || subcommand === 'help' || args.includes('--help')) {
    console.log(ACCOUNT_SECURITY_USAGE);
    return;
  }
  if (subcommand === 'change') await handleAuthPasswordChange(args.slice(1), signal);
  else if (subcommand === 'remove') await handleAuthPasswordRemove(args.slice(1), signal);
  else if (subcommand === 'enroll-email-request') await handleAuthPasswordEnrollEmailRequest(args.slice(1), signal);
  else if (subcommand === 'enroll') await handleAuthPasswordEnroll(args.slice(1), signal);
  else {
    console.error(ACCOUNT_SECURITY_USAGE);
    process.exitCode = 1;
  }
}

async function readAccountSecurityMutationCredentials(): Promise<StoredCredentials> {
  const credentials = await readStoredCredentials();
  if (!credentials) throw new AccountSecurityCommandError('not_authenticated');
  if (!hasStoredSessionCredentialProvenance(credentials)) {
    throw new AccountSecurityCommandError('present_user_required');
  }
  // Use stored provenance for the handoff message. Home still admits the direct operation.
  const provenance = readAuthTokenProvenance(decodeJwtPayload(credentials.token), { allowLegacyHome: true });
  if (provenance?.provenance.kind === 'terminal') {
    throw new AccountSecurityCommandError('present_user_required',
      'Open Account Security in the Happier app for the selected Home to change your password or sign-in email.');
  }
  return credentials;
}

export async function prepareAccountSecurityMutation(args: string[], signal?: AbortSignal): Promise<{
  args: string[];
  credentials: StoredCredentials;
}> {
  const selectedArgs = await applyServerSelectionFromArgs(args);
  signal?.throwIfAborted();
  const credentials = await readAccountSecurityMutationCredentials();
  try {
    const expandedArgs = await expandAuthSecretsFromStdin(selectedArgs);
    signal?.throwIfAborted();
    return { args: expandedArgs, credentials };
  } catch (error) {
    if (error instanceof AuthSecretsStdinError) throw new AccountSecurityCommandError('invalid_arguments');
    throw error;
  }
}

async function handleAuthPasswordEnrollEmailRequest(args: string[], signal?: AbortSignal): Promise<void> {
  const kind = 'auth_password_enroll_email_request';
  const jsonRequested = wantsJson(args);
  try {
    const { args: preparedArgs, credentials } = await prepareAccountSecurityMutation(args, signal);
    args = preparedArgs;
    assertCommandArguments(args, {
      usage: 'Usage: happier auth password enroll-email-request --email <email> [--json]',
      startIndex: 0,
      booleanFlags: ['--json'],
      valueFlags: ['--email'],
      maxPositionals: 0,
    });
    const request = AccountPasswordEnrollEmailRequestV1Schema.parse({
      v: 1,
      email: readFlagValue(args, '--email') ?? '',
    });
    const response = await axios.post<unknown>(
      `${resolveServerHttpBaseUrl()}${ACCOUNT_PASSWORD_ENROLL_EMAIL_REQUEST_PATH_V1}`,
      request,
      {
        headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' },
        ...(signal ? { signal } : {}),
        validateStatus: () => true,
      },
    );
    signal?.throwIfAborted();
    if (response.status < 200 || response.status >= 300) {
      const parsed = AccountSecurityRouteErrorV1Schema.safeParse(response.data);
      throw new AccountSecurityCommandError(
        parsed.success ? parsed.data.error : 'account_security_operation_failed',
      );
    }
    const data = AccountEmailChangeRequestResponseV1Schema.parse(response.data);
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else console.log(`Verification sent to ${request.email}.`);
  } catch (error) {
    const failure = projectAccountSecurityFailure(error);
    if (jsonRequested || wantsJson(args)) {
      await printJsonEnvelope({ ok: false, kind, error: failure });
    } else {
      console.error(failure.message);
      process.exitCode = 1;
    }
  }
}

async function handleAuthPasswordChange(args: string[], signal?: AbortSignal): Promise<void> {
  const kind = 'auth_password_change';
  // Capture the full argv for --json detection in the failure path before
  // server-selection strips Home-routing flags.
  const jsonRequested = wantsJson(args);
  try {
    const { args: preparedArgs, credentials } = await prepareAccountSecurityMutation(args, signal);
    args = preparedArgs;
    assertCommandArguments(args, {
      usage: 'Usage: happier auth password change [--current-password <password>] --new-password <password> [--revision <n>] [--recover] [--yes] [--json]',
      startIndex: 0,
      booleanFlags: ['--json', '--yes', '--recover'],
      valueFlags: ['--current-password', '--new-password', '--revision', '--recovery-key'],
      maxPositionals: 0,
    });
    const newPassword = await readSecretFlagOrPrompt(args, '--new-password', 'New password: ');
    const revisionRaw = readFlagValue(args, '--revision');
    const expectedCredentialRevision = revisionRaw ? Number.parseInt(revisionRaw, 10) : null;
    await confirmDangerousAction('Change the Account password on the selected Home?', args);
    const runtime = await createAccountSecurityActionRuntime(credentials, signal, 'account.password.change');
    const security = await readAccountSecurityProjection(runtime);
    if (security.password.status !== 'enrolled') {
      throw new AccountSecurityCommandError('account_security_operation_failed');
    }
    const currentRevision = security.password.revision;
    let request: ReturnType<typeof AccountPasswordChangeRequestV1Schema.parse>;
    if (security.encryptionMode === 'e2ee') {
      request = await withRecoverySecret(credentials, args, signal, async (secret, locator) => {
        const accountId = await resolveAccountId(runtime, credentials, signal);
        const expectedAudience = await resolveMutationAudience(runtime, credentials, signal);
        const normalizedNativeEmail = normalizeSecurityEmail(security.nativeEmail);
        const { prepareNativeEmailPasswordCredential } = await import('@/auth/nativeEmailPasswordCrypto');
        const preparedCredential = await prepareNativeEmailPasswordCredential({
          password: newPassword,
          secret,
          ...(signal ? { signal } : {}),
        }, locator ? { accountId, homeId: expectedAudience.serverIdentityId, locator } : undefined);
        const preparation = await preparePasswordMutation(runtime, credentials, {
          v: 1,
          action: args.includes('--recover') ? 'recover' : 'change',
          expectedCredentialRevision: expectedCredentialRevision ?? currentRevision,
          normalizedNativeEmail,
          newE2eePassword: {
            envelope: preparedCredential.envelope,
            authKey: preparedCredential.authKey,
          },
        }, signal);
        return buildE2eeAccountPasswordChangeRequestV1({
          randomBytes: randomBytes,
          action: args.includes('--recover') ? 'recover' : 'change',
          accountId,
          normalizedNativeEmail,
          expectedCredentialRevision: expectedCredentialRevision ?? currentRevision,
          recoverySecret: secret,
          ...(locator ? { recoveryLocator: locator } : {}),
          expectedAudience,
          expectedEnvelope: preparedCredential.envelope,
          preparation,
        });
      });
    } else {
      const currentPassword = await readSecretFlagOrPrompt(args, '--current-password', 'Current password: ');
      request = AccountPasswordChangeRequestV1Schema.parse({
        v: 1,
        kind: 'plain',
        expectedCredentialRevision: expectedCredentialRevision ?? currentRevision,
        currentPassword,
        newPassword,
      });
    }
    // The exact completed CLI confirmation is host context, not Action input.
    // Shared policy consumes it only for this Action and still honors an
    // explicit configured approval requirement.
    const data = unwrap(await runtime.executor.execute('account.password.change', request, runtime.mutationContext));
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else await writeJsonStdout(data, { pretty: true });
  } catch (error) {
    const failure = projectAccountSecurityFailure(error);
    const { code } = failure;
    const message = failure.code === 'account_security_operation_failed'
      ? 'The password change failed.'
      : failure.message;
    if (jsonRequested || wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: { code, message } });
    else {
      console.error(message);
      process.exitCode = 1;
    }
  }
}

async function handleAuthPasswordRemove(args: string[], signal?: AbortSignal): Promise<void> {
  const kind = 'auth_password_remove';
  const jsonRequested = wantsJson(args);
  try {
    const { args: preparedArgs, credentials } = await prepareAccountSecurityMutation(args, signal);
    args = preparedArgs;
    assertCommandArguments(args, {
      usage: 'Usage: happier auth password remove [--current-password <password>] [--revision <n>] [--yes] [--json]',
      startIndex: 0,
      booleanFlags: ['--json', '--yes'],
      valueFlags: ['--current-password', '--revision', '--recovery-key'],
      maxPositionals: 0,
    });
    const revisionRaw = readFlagValue(args, '--revision');
    await confirmDangerousAction(
      'Remove email/password sign-in? The Account keeps another viable sign-in route or this fails.',
      args,
    );
    const runtime = await createAccountSecurityActionRuntime(credentials, signal, 'account.password.remove');
    const security = await readAccountSecurityProjection(runtime);
    if (security.password.status !== 'enrolled') {
      throw new AccountSecurityCommandError('account_security_operation_failed');
    }
    const currentRevision = security.password.revision;
    let request: ReturnType<typeof AccountPasswordRemoveRequestV1Schema.parse>;
    if (security.encryptionMode === 'e2ee') {
      request = await withRecoverySecret(credentials, args, signal, async (secret, locator) => {
        const accountId = await resolveAccountId(runtime, credentials, signal);
        const expectedAudience = await resolveMutationAudience(runtime, credentials, signal);
        const expectedCredentialRevision = revisionRaw
          ? Number.parseInt(revisionRaw, 10)
          : currentRevision;
        const preparation = await preparePasswordMutation(runtime, credentials, {
          v: 1,
          action: 'remove',
          expectedCredentialRevision,
          normalizedNativeEmail: normalizeSecurityEmail(security.nativeEmail),
        }, signal);
        return buildE2eeAccountPasswordRemoveRequestV1({
          randomBytes: randomBytes,
          accountId,
          normalizedNativeEmail: normalizeSecurityEmail(security.nativeEmail),
          expectedCredentialRevision,
          recoverySecret: secret,
          ...(locator ? { recoveryLocator: locator } : {}),
          expectedAudience,
          preparation,
        });
      });
    } else {
      const currentPassword = await readSecretFlagOrPrompt(args, '--current-password', 'Current password: ');
      request = AccountPasswordRemoveRequestV1Schema.parse({
        v: 1,
        kind: 'plain',
        expectedCredentialRevision: revisionRaw
          ? Number.parseInt(revisionRaw, 10)
          : currentRevision,
        currentPassword,
      });
    }
    const data = unwrap(await runtime.executor.execute('account.password.remove', request, runtime.mutationContext));
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else await writeJsonStdout(data, { pretty: true });
  } catch (error) {
    const failure = projectAccountSecurityFailure(error);
    const { code } = failure;
    const message = failure.code === 'account_security_operation_failed'
      ? 'Removing the password failed.'
      : failure.message;
    if (jsonRequested || wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: { code, message } });
    else {
      console.error(message);
      process.exitCode = 1;
    }
  }
}

async function handleAuthPasswordEnroll(args: string[], signal?: AbortSignal): Promise<void> {
  const kind = 'auth_password_enroll';
  const jsonRequested = wantsJson(args);
  try {
    const { args: preparedArgs, credentials } = await prepareAccountSecurityMutation(args, signal);
    args = preparedArgs;
    assertCommandArguments(args, {
      usage:
        'Usage: happier auth password enroll --email <email> --password <password> [--verification-token <token>] [--yes] [--json]',
      startIndex: 0,
      booleanFlags: ['--json', '--yes'],
      valueFlags: ['--email', '--password', '--verification-token', '--recovery-key'],
      maxPositionals: 0,
    });
    const email = readFlagValue(args, '--email');
    const verificationToken = readFlagValue(args, '--verification-token');
    const password = await readSecretFlagOrPrompt(args, '--password', 'New password: ');
    const normalizedEmail = email ? normalizeVerifiedEmail(email) : null;
    if (!normalizedEmail) throw new AccountSecurityCommandError('invalid_arguments', ACCOUNT_SECURITY_USAGE);
    await confirmDangerousAction('Add email/password sign-in to this Account?', args);
    const runtime = await createAccountSecurityActionRuntime(credentials, signal, 'account.password.enroll');
    const security = await readAccountSecurityProjection(runtime);
    if (security.password.status !== 'not_enrolled') {
      throw new AccountSecurityCommandError('account_security_operation_failed');
    }
    let request: ReturnType<typeof AccountPasswordEnrollRequestV1Schema.parse>;
    if (security.encryptionMode === 'e2ee') {
      request = await withRecoverySecret(credentials, args, signal, async (secret, locator) => {
        const accountId = await resolveAccountId(runtime, credentials, signal);
        const expectedAudience = await resolveMutationAudience(runtime, credentials, signal);
        const { prepareNativeEmailPasswordCredential } = await import('@/auth/nativeEmailPasswordCrypto');
        const preparedCredential = await prepareNativeEmailPasswordCredential({
          password,
          secret,
          ...(signal ? { signal } : {}),
        }, locator ? { accountId, homeId: expectedAudience.serverIdentityId, locator } : undefined);
        const preparation = await preparePasswordMutation(runtime, credentials, {
          v: 1,
          action: 'connect',
          expectedCredentialRevision: null,
          normalizedNativeEmail: normalizedEmail.normalizedEmail,
          newE2eePassword: {
            envelope: preparedCredential.envelope,
            authKey: preparedCredential.authKey,
          },
        }, signal);
        return buildE2eeAccountPasswordEnrollRequestV1({
          randomBytes: randomBytes,
          email: normalizedEmail.normalizedEmail,
          ...(verificationToken ? { verificationToken } : {}),
          accountId,
          normalizedNativeEmail: normalizedEmail.normalizedEmail,
          recoverySecret: secret,
          ...(locator ? { recoveryLocator: locator } : {}),
          expectedAudience,
          expectedEnvelope: preparedCredential.envelope,
          preparation,
        });
      });
    } else {
      const preparation = PasswordMutationPreparationResponseV1Schema.parse(
        await preparePasswordMutation(runtime, credentials, {
          v: 1,
          action: 'connect',
          expectedCredentialRevision: null,
          normalizedNativeEmail: normalizedEmail.normalizedEmail,
          newPlainPassword: password,
        }, signal),
      );
      if (!('targetCredential' in preparation) || preparation.targetCredential.kind !== 'plain_password_hash') {
        throw new AccountSecurityCommandError('account_security_operation_failed');
      }
      const profile = await resolveAccountProfile(runtime, credentials, signal);
      const requestDigest = createPasswordCredentialMutationDigestV1({
        v: 1,
        action: 'connect',
        accountId: profile.id,
        expectedCredentialRevision: null,
        normalizedNativeEmail: normalizedEmail.normalizedEmail,
        newCredentialDigest: createPasswordCredentialTargetDigestV1(preparation.targetCredential),
      });
      const externalAuthProof = await acquirePlainEnrollmentExternalAuthProof({
        runtime,
        credentials,
        linkedProviderIds: profile.linkedProviders.map((linked) => linked.id),
        requestDigest,
        ...(signal ? { signal } : {}),
      });
      request = AccountPasswordEnrollRequestV1Schema.parse({
        v: 1,
        kind: 'plain',
        email: normalizedEmail.normalizedEmail,
        targetCredential: preparation.targetCredential,
        ...(verificationToken ? { verificationToken } : {}),
        reauthentication: externalAuthProof,
      });
    }
    const data = unwrap(
      await runtime.executor.execute('account.password.enroll', request, runtime.mutationContext),
    );
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else await writeJsonStdout(data, { pretty: true });
  } catch (error) {
    const failure = projectAccountSecurityFailure(error);
    const { code } = failure;
    const message = failure.code === 'account_security_operation_failed'
      ? 'Enrolling a password failed.'
      : failure.message;
    if (jsonRequested || wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: { code, message } });
    else {
      console.error(message);
      process.exitCode = 1;
    }
  }
}

export async function handleAuthEmailCommand(args: string[], signal?: AbortSignal): Promise<void> {
  const subcommand = args[0];
  if (!subcommand || subcommand === 'help' || args.includes('--help')) {
    console.log(ACCOUNT_SECURITY_USAGE);
    return;
  }
  if (subcommand === 'change-request') await handleAuthEmailChangeRequest(args.slice(1), signal);
  else {
    console.error(ACCOUNT_SECURITY_USAGE);
    process.exitCode = 1;
  }
}

async function handleAuthEmailChangeRequest(args: string[], signal?: AbortSignal): Promise<void> {
  const kind = 'auth_email_change_request';
  const jsonRequested = wantsJson(args);
  try {
    const { args: preparedArgs, credentials } = await prepareAccountSecurityMutation(args, signal);
    args = preparedArgs;
    assertCommandArguments(args, {
      usage: 'Usage: happier auth email change-request --email <new-email> [--yes] [--json]',
      startIndex: 0,
      booleanFlags: ['--json', '--yes'],
      valueFlags: ['--email'],
      maxPositionals: 0,
    });
    const email = readFlagValue(args, '--email');
    const parsed = AccountEmailChangeRequestV1Schema.safeParse({ v: 1, email: email ?? '' });
    if (!parsed.success) throw new AccountSecurityCommandError('invalid_arguments', ACCOUNT_SECURITY_USAGE);
    // The pending verification presentation stays process-local; the server
    // RepeatKey operation remains the authority. No unverified address is
    // persisted by this command.
    await confirmDangerousAction(`Send sign-in-email verification to ${email}?`, args);
    const runtime = await createAccountSecurityActionRuntime(credentials, signal, 'account.email.change.request');
    const data = unwrap(
      await runtime.executor.execute('account.email.change.request', parsed.data, runtime.mutationContext),
    );
    if (wantsJson(args)) await printJsonEnvelope({ ok: true, kind, data });
    else await writeJsonStdout(data, { pretty: true });
  } catch (error) {
    const failure = projectAccountSecurityFailure(error);
    const { code } = failure;
    const message = failure.code === 'account_security_operation_failed'
      ? 'Requesting the email change failed.'
      : failure.message;
    if (jsonRequested || wantsJson(args)) await printJsonEnvelope({ ok: false, kind, error: { code, message } });
    else {
      console.error(message);
      process.exitCode = 1;
    }
  }
}
