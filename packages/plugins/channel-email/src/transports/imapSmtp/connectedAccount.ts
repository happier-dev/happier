import { createHash } from 'node:crypto';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1, type ConnectedAccountAuthenticationContext,
  type ConnectedAccountAuthCompletionResult, type ConnectedAccountHealthResult,
  type ConnectedAccountManualCompletion, type ConnectedAccountReadContext,
  type ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { normalizeEmailAddress } from '../../email/address.js';
import { createImapSmtpTransport, type ImapSmtpAccount } from './client.js';
import { EmailCredentialError, requestMicrosoftAppOnlyTokenGrant, type MicrosoftAppOnlyTokenGrant } from './credentials.js';
import { isResendApiKey, RESEND_API_KEY_ENVIRONMENT_KEY, RESEND_API_KEY_FIELD, RESEND_API_KEY_PATTERN } from '../resend/credentials.js';

export { IMAP_SMTP_CONNECTED_ACCOUNT_ID } from '@happier-dev/channels-protocol/v1';
export const IMAP_SMTP_CREDENTIAL_PURPOSE = 'email-mailbox';
export const IMAP_SMTP_ENVIRONMENT_KEY = 'HAPPIER_EMAIL_IMAP_SMTP_ACCOUNT';

type AuthenticationMode = 'password' | 'microsoft-app-only';
const RESEND_PASSWORD_MODE = 'resend-password';
const RESEND_MICROSOFT_MODE = 'resend-microsoft-app-only';
type AccountContext = Pick<ConnectedAccountAuthenticationContext, 'configuration' | 'services' | 'signal'>;

function accountConfiguration(context: AccountContext): Omit<ImapSmtpAccount, 'auth'> & { username: string } {
  const values = context.configuration.values;
  const mailbox = typeof values.mailbox === 'string' ? normalizeEmailAddress(values.mailbox) : null;
  const host = (key: string) => {
    const value = values[key];
    if (typeof value !== 'string' || !value.trim() || /[\s\x00-\x1f/\\]/.test(value)) throw new EmailCredentialError('invalidConfiguration');
    return value;
  };
  const port = (key: string, fallback: number) => {
    const value = values[key] ?? fallback;
    // TCP's actual unsigned 16-bit port boundary, not a Happier limit.
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) throw new EmailCredentialError('invalidConfiguration');
    return value;
  };
  const folder = (key: string, fallback?: string) => {
    const value = values[key] ?? fallback;
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !value || /[\x00-\x1f]/.test(value)) throw new EmailCredentialError('invalidConfiguration');
    return value;
  };
  if (!mailbox) throw new EmailCredentialError('invalidConfiguration');
  if (values.smtpSecurity !== undefined && values.smtpSecurity !== 'tls' && values.smtpSecurity !== 'starttls') throw new EmailCredentialError('invalidConfiguration');
  if (values.tlsCaPem !== undefined && (typeof values.tlsCaPem !== 'string' || !values.tlsCaPem.trim())) throw new EmailCredentialError('invalidConfiguration');
  const username = typeof values.username === 'string' && values.username.trim() ? values.username.trim() : mailbox;
  return { mailbox, username, imapHost: host('imapHost'), imapPort: port('imapPort', 993),
    smtpHost: host('smtpHost'), smtpPort: port('smtpPort', 587), inboxFolder: folder('inboxFolder', 'INBOX')!,
    ...(folder('sentFolder') ? { sentFolder: folder('sentFolder') } : {}),
    ...(values.smtpSecurity ? { smtpSecurity: values.smtpSecurity } : {}),
    ...(typeof values.tlsCaPem === 'string' ? { tlsCaPem: values.tlsCaPem } : {}) };
}

type CachedMicrosoftToken = Readonly<{ accessToken: string; refreshAfterMs: number }>;
type InFlightMicrosoftToken = {
  promise: Promise<MicrosoftAppOnlyTokenGrant>;
  controller: AbortController;
  waiters: number;
};

const MAX_CACHED_MICROSOFT_TOKENS = 64;
const MAX_REFRESH_LEEWAY_MS = 60_000;
const cachedMicrosoftTokens = new Map<string, CachedMicrosoftToken>();
const inFlightMicrosoftTokens = new Map<string, InFlightMicrosoftToken>();

function microsoftTokenCacheKey(application: Readonly<{ tenantId: string; clientId: string; clientSecret: string }>): string {
  return createHash('sha256')
    .update(`${application.tenantId}\0${application.clientId}\0${application.clientSecret}`)
    .digest('hex');
}

function storeCachedMicrosoftToken(key: string, grant: MicrosoftAppOnlyTokenGrant, issuedAtMs: number): void {
  if (grant.expiresInSeconds === null || grant.expiresInSeconds <= 0) return;
  const ttlMs = grant.expiresInSeconds * 1000;
  const leewayMs = Math.min(MAX_REFRESH_LEEWAY_MS, Math.floor(ttlMs / 10));
  const refreshAfterMs = issuedAtMs + ttlMs - leewayMs;
  if (refreshAfterMs <= issuedAtMs) return;
  cachedMicrosoftTokens.delete(key);
  if (cachedMicrosoftTokens.size >= MAX_CACHED_MICROSOFT_TOKENS) {
    const oldestKey = cachedMicrosoftTokens.keys().next().value;
    if (oldestKey !== undefined) cachedMicrosoftTokens.delete(oldestKey);
  }
  cachedMicrosoftTokens.set(key, { accessToken: grant.accessToken, refreshAfterMs });
}

export function invalidateCachedMicrosoftAppOnlyToken(accessToken: string): void {
  for (const [key, entry] of cachedMicrosoftTokens) {
    if (entry.accessToken === accessToken) cachedMicrosoftTokens.delete(key);
  }
}

function awaitWithSignal<T>(flight: InFlightMicrosoftToken, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error('Aborted'));
  }
  flight.waiters += 1;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const detach = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      flight.waiters -= 1;
      if (flight.waiters <= 0) flight.controller.abort(signal.reason);
    };
    const onAbort = () => {
      detach();
      reject(signal.reason ?? new Error('Aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    flight.promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        flight.waiters -= 1;
        resolve(value as unknown as T);
      },
      (error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        flight.waiters -= 1;
        reject(error);
      },
    );
  });
}

async function resolveMicrosoftAppOnlyToken(
  application: Readonly<{ tenantId: string; clientId: string; clientSecret: string }>,
  http: AccountContext['services']['http'],
  signal: AbortSignal,
  bypassCache: boolean,
): Promise<string> {
  signal.throwIfAborted();
  const key = microsoftTokenCacheKey(application);
  const now = Date.now();
  if (!bypassCache) {
    const cached = cachedMicrosoftTokens.get(key);
    if (cached !== undefined) {
      if (now < cached.refreshAfterMs) return cached.accessToken;
      cachedMicrosoftTokens.delete(key);
    }
    let flight = inFlightMicrosoftTokens.get(key);
    if (flight === undefined) {
      const controller = new AbortController();
      const startedAt = now;
      const promise = requestMicrosoftAppOnlyTokenGrant(application, http, controller.signal).then((grant) => {
        storeCachedMicrosoftToken(key, grant, startedAt);
        return grant;
      }).finally(() => {
        if (inFlightMicrosoftTokens.get(key) === flight) inFlightMicrosoftTokens.delete(key);
      });
      flight = { promise, controller, waiters: 0 };
      inFlightMicrosoftTokens.set(key, flight);
    }
    const grant = await awaitWithSignal<MicrosoftAppOnlyTokenGrant>(flight, signal);
    return grant.accessToken;
  }
  cachedMicrosoftTokens.delete(key);
  const grant = await requestMicrosoftAppOnlyTokenGrant(application, http, signal);
  storeCachedMicrosoftToken(key, grant, now);
  return grant.accessToken;
}

async function authenticate(
  mode: AuthenticationMode,
  fields: Readonly<Record<string, string>>,
  context: AccountContext,
  signal: AbortSignal,
  options?: Readonly<{ bypassTokenCache?: boolean }>,
): Promise<ImapSmtpAccount> {
  const config = accountConfiguration(context);
  if (mode === 'password') {
    if (!fields.password) throw new EmailCredentialError('credentialInvalid');
    return { ...config, auth: { user: config.username, pass: fields.password } };
  }
  const accessToken = await resolveMicrosoftAppOnlyToken(
    { tenantId: fields.tenantId ?? '', clientId: fields.clientId ?? '', clientSecret: fields.clientSecret ?? '' },
    context.services.http,
    signal,
    options?.bypassTokenCache === true,
  );
  return { ...config, auth: { user: config.mailbox, accessToken } };
}

const authenticationFailureMessage = 'The mailbox could not be authenticated. Check its settings and credentials.';
function diagnostic(code: string) { return { code, severity: 'error' as const, message: authenticationFailureMessage }; }
function rejected(error: unknown): boolean {
  return error instanceof EmailCredentialError ? error.reason !== 'network'
    : Boolean(error && typeof error === 'object' && (
      ('authenticationFailed' in error && error.authenticationFailed === true)
      || ('code' in error && error.code === 'EAUTH')
      || ('responseCode' in error && typeof error.responseCode === 'number' && error.responseCode >= 500 && error.responseCode < 600)));
}

async function complete(mode: AuthenticationMode, withResend: boolean, input: ConnectedAccountManualCompletion,
  context: ConnectedAccountAuthenticationContext, options?: Readonly<{ signal?: AbortSignal }>): Promise<ConnectedAccountAuthCompletionResult> {
  const signal = options?.signal ?? context.signal;
  try {
    const resendKey = withResend ? input.fields[RESEND_API_KEY_FIELD] : undefined;
    if (withResend && !isResendApiKey(resendKey)) {
      return { status: 'rejected', diagnostic: { code: 'email_resend_api_key_invalid', severity: 'error', message: 'Enter a Resend API key.' } };
    }
    const account = await authenticate(mode, input.fields, context, signal, { bypassTokenCache: true });
    await createImapSmtpTransport(account).connectionTest(signal);
    signal.throwIfAborted();
    // Only a verified login reaches the host's attempt credential store.
    const keys = mode === 'password' ? ['password'] : ['tenantId', 'clientId', 'clientSecret'];
    const entries: Array<readonly [string, string]> = [
      ...keys.map((key) => [key, input.fields[key]] as const),
      ...(resendKey ? [[RESEND_API_KEY_FIELD, resendKey] as const] : []),
      ['authenticationMode', mode] as const,
    ];
    await Promise.all(entries.map(([key, value]) => context.attemptCredentials.set(key, value, { signal })));
    return { status: 'connected', credentialKind: 'token', accountId: account.mailbox, providerIdentity: { accountId: account.mailbox }, displayName: account.mailbox, scopes: [] };
  } catch (error) {
    signal.throwIfAborted();
    if (rejected(error)) return { status: 'rejected', diagnostic: diagnostic('email_mailbox_login_failed') };
    return { status: 'unavailable', diagnostic: diagnostic('email_mailbox_login_failed') };
  }
}

async function readAccount(
  context: ConnectedAccountReadContext,
  signal: AbortSignal,
  options?: Readonly<{ bypassTokenCache?: boolean }>,
): Promise<ImapSmtpAccount> {
  const mode = await context.credentials.get('authenticationMode', { signal });
  if (mode !== 'password' && mode !== 'microsoft-app-only') throw new EmailCredentialError('credentialInvalid');
  const keys = mode === 'password' ? ['password'] : ['tenantId', 'clientId', 'clientSecret'];
  const values = await Promise.all(keys.map((key) => context.credentials.get(key, { signal })));
  const fields: Record<string, string> = {};
  for (let index = 0; index < keys.length; index += 1) fields[keys[index]!] = values[index] ?? '';
  return authenticate(mode, fields, context, signal, options);
}

async function health(context: ConnectedAccountReadContext, options?: Readonly<{ signal?: AbortSignal }>): Promise<ConnectedAccountHealthResult> {
  const signal = options?.signal ?? context.signal;
  try {
    const account = await readAccount(context, signal, { bypassTokenCache: true });
    await createImapSmtpTransport(account).connectionTest(signal);
    return { status: 'connected', displayName: account.mailbox, scopes: [] };
  } catch (error) {
    signal.throwIfAborted();
    return { status: rejected(error) ? 'reconnectRequired' : 'unavailable', diagnostic: diagnostic('email_mailbox_login_failed') };
  }
}

export const imapSmtpConnectedAccountRuntime: ConnectedAccountRuntime = {
  authentication: { modes: {
    password: { kind: 'manual', complete: (input, context, options) => complete('password', false, input, context, options) },
    'microsoft-app-only': { kind: 'manual', complete: (input, context, options) => complete('microsoft-app-only', false, input, context, options) },
    [RESEND_PASSWORD_MODE]: { kind: 'manual', complete: (input, context, options) => complete('password', true, input, context, options) },
    [RESEND_MICROSOFT_MODE]: { kind: 'manual', complete: (input, context, options) => complete('microsoft-app-only', true, input, context, options) },
  } },
  status: health, refresh: health,
  async revoke() { return { status: 'remoteUnsupported' }; },
  async materialize(request, context, options) {
    if (request.kind !== 'environment') throw new EmailCredentialError('invalidConfiguration');
    const env: Record<string, string> = {};
    const signal = options?.signal ?? context.signal;
    const needsAccount = request.keys.includes(IMAP_SMTP_ENVIRONMENT_KEY);
    const needsResendKey = request.keys.includes(RESEND_API_KEY_ENVIRONMENT_KEY);
    const [account, resendKey] = await Promise.all([
      needsAccount ? readAccount(context, signal).catch((error: unknown) => {
        signal.throwIfAborted();
        if (!(error instanceof EmailCredentialError) || !rejected(error)) throw error;
        throw new PluginError({
          code: 'connected_service_credential_reconnect_required',
          message: authenticationFailureMessage,
          retryable: false,
        }, { cause: error });
      }) : Promise.resolve(undefined),
      needsResendKey ? context.credentials.get(RESEND_API_KEY_FIELD, { signal }) : Promise.resolve(undefined),
    ]);
    if (account !== undefined) {
      // Application secrets remain in Connected Accounts; callers receive only the current bearer.
      env[IMAP_SMTP_ENVIRONMENT_KEY] = JSON.stringify(account);
    }
    if (needsResendKey && isResendApiKey(resendKey)) {
      env[RESEND_API_KEY_ENVIRONMENT_KEY] = resendKey;
    }
    return { kind: 'environment', env };
  },
};

const textField = (id: string, title: string, required = true) => ({ id, title: { key: `channels.email.account.${id}`, fallback: title }, required, secret: false as const, schema: { type: 'string' as const, minLength: 1 } });
const resendApiKeyField = {
  id: RESEND_API_KEY_FIELD, title: { key: 'plugins.channelEmail.text.resendApiKey', fallback: 'Resend API key' }, secret: true as const, required: true as const,
  description: { key: 'plugins.channelEmail.text.useAResendKeyWithAccessTo', fallback: 'Use a Resend key with access to received emails.' },
  schema: { type: 'string' as const, pattern: RESEND_API_KEY_PATTERN },
};
/** A form without an order sorts its fields by id. */
const inThisOrder = <Field extends object>(fields: readonly Field[]) => fields.map((field, order) => (
  { ...field, presentation: { ...('presentation' in field ? field.presentation as object : {}), order } }));
const configuration = {
  scope: 'account' as const, changeBehavior: 'reconnect' as const,
  fields: inThisOrder([textField('mailbox', 'Mailbox address'), { ...textField('username', 'Username', false), description: { key: 'plugins.channelEmail.text.defaultsToTheMailboxAddress', fallback: 'Defaults to the mailbox address.' } },
    textField('imapHost', 'Incoming mail server (IMAP)'), { id: 'imapPort', title: { key: 'plugins.channelEmail.text.imapTlsPort', fallback: 'Incoming port' }, secret: false as const, default: 993, schema: { type: 'integer' as const, minimum: 1, maximum: 65535 } },
    textField('smtpHost', 'Outgoing mail server (SMTP)'), { id: 'smtpPort', title: { key: 'plugins.channelEmail.text.smtpSubmissionPort', fallback: 'Outgoing port' }, secret: false as const, default: 587, schema: { type: 'integer' as const, minimum: 1, maximum: 65535 } },
    { id: 'smtpSecurity', title: { key: 'plugins.channelEmail.text.smtpSecurity', fallback: 'Outgoing encryption' }, description: { key: 'plugins.channelEmail.text.port465UsesTlsOtherPortsUse', fallback: 'Leave it empty: Happier picks what fits the port.' }, required: false, secret: false as const,
      schema: { type: 'string' as const, enum: ['starttls', 'tls'] },
      presentation: { control: 'select' as const, options: [{ value: 'starttls', title: 'STARTTLS' }, { value: 'tls', title: 'TLS' }] } },
    { ...textField('inboxFolder', 'Inbox folder', false), default: 'INBOX' }, { ...textField('sentFolder', 'Sent folder', false), description: { key: 'plugins.channelEmail.text.foundAutomaticallyWhenLeftEmpty', fallback: 'Found automatically when left empty.' } },
    { ...textField('tlsCaPem', 'Your own server certificate (PEM)', false),
      presentation: { control: 'textarea' as const },
      description: { key: 'plugins.channelEmail.text.trustThisCertificateAuthorityForBothImap', fallback: 'Only for a mail server that signs its own certificates: paste the certificate of its certificate authority. Otherwise leave it empty.' } }]),
};

const mailboxMode = {
  kind: 'manual' as const, outcomeReconciliation: 'none' as const, credentialOrigin: 'authentication' as const,
  directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 }, configuration,
};
const passwordMode = {
  ...mailboxMode, id: 'password', title: { key: 'bundledPlugins.shared.appPassword', fallback: 'App password' },
  setup: {
    url: 'https://support.mozilla.org/en-US/kb/manual-account-configuration',
    checklist: [{ key: 'plugins.channelEmail.text.checkYourMailProviderInstructionsForImap', fallback: 'Check your mail provider instructions for IMAP and SMTP access and the required server settings.' }, { key: 'plugins.channelEmail.text.ifYourProviderRequiresAnAppPassword', fallback: 'If your provider requires an app password, create one in that provider account; otherwise use the mailbox password it supports.' }, { key: 'plugins.channelEmail.text.enterThatPasswordAndTheMatchingMailbox', fallback: 'Enter that password and the matching mailbox and server settings here.' }],
    createKeyTitle: { key: 'plugins.channelEmail.text.readManualMailboxSetupGuidance', fallback: 'Read manual mailbox setup guidance' },
  },
  fields: [{ id: 'password', title: { key: 'plugins.channelEmail.text.passwordOrAppPassword', fallback: 'Password or app password' }, secret: true as const, schema: { type: 'string' as const, minLength: 1 } }],
};
const microsoftMode = {
  ...mailboxMode, id: 'microsoft-app-only', title: { key: 'plugins.channelEmail.text.microsoftAppOnly', fallback: 'Microsoft 365 through an Entra app' },
  setup: {
    url: 'https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth/',
    checklist: [{ key: 'plugins.channelEmail.text.registerAnApplicationInMicrosoftEntraAnd', fallback: 'Register an application in Microsoft Entra and create a client secret.' }, { key: 'plugins.channelEmail.text.grantTheExchangeOnlineApplicationPermissionsImap', fallback: 'Grant the Exchange Online application permissions IMAP.AccessAsApp and SMTP.SendAsApp, obtain admin consent, and register its service principal in Exchange.' }, { key: 'plugins.channelEmail.text.grantAccessToTheMailboxThenEnter', fallback: 'Grant access to the mailbox, then enter the tenant ID, application client ID, client secret, and mailbox server settings here.' }],
    createKeyTitle: { key: 'plugins.channelEmail.text.readMicrosoftMailboxApplicationSetup', fallback: 'Read Microsoft mailbox application setup' },
  },
  fields: [{ id: 'tenantId', title: { key: 'plugins.channelEmail.text.entraTenantIdOrDomain', fallback: 'Entra tenant ID or domain' }, secret: false as const, schema: { type: 'string' as const, minLength: 1 } },
    { id: 'clientId', title: { key: 'plugins.channelEmail.text.applicationClientId', fallback: 'Application client ID' }, secret: false as const, schema: { type: 'string' as const, minLength: 1 } },
    { id: 'clientSecret', title: { key: 'plugins.channelEmail.text.applicationClientSecret', fallback: 'Application client secret' }, secret: true as const, schema: { type: 'string' as const, minLength: 1 } }],
};

const resendDirectExport = {
  ...mailboxMode.directExport,
  homeCloudCredentialFields: [RESEND_API_KEY_FIELD],
};

export const imapSmtpConnectedAccountDescriptor = {
  declaration: { title: { key: 'plugins.channelEmail.text.emailImapSmtp', fallback: 'Email' }, description: { key: 'plugins.channelEmail.text.mailboxCredentialsForSecureImapReceivingAnd', fallback: 'Sign in to a mailbox so Happier can read and send mail. Works with any provider that offers IMAP and SMTP.' },
    authentication: { defaultModeId: 'password', modes: [
      passwordMode,
      microsoftMode,
      { ...passwordMode, id: RESEND_PASSWORD_MODE, directExport: resendDirectExport, title: { key: 'plugins.channelEmail.text.appPasswordWithResend', fallback: 'App password with Resend' }, fields: [...passwordMode.fields, resendApiKeyField] },
      { ...microsoftMode, id: RESEND_MICROSOFT_MODE, directExport: resendDirectExport, title: { key: 'plugins.channelEmail.text.microsoftAppOnlyWithResend', fallback: 'Microsoft 365 through an Entra app, with Resend' }, fields: [...microsoftMode.fields, resendApiKeyField] },
    ] } }, runtime: imapSmtpConnectedAccountRuntime,
};
