import { ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1, ACCOUNT_IDENTITY_DISCONNECT_ACTION_ID_V1, ACCOUNT_PASSWORD_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ACCOUNT_SECURITY_COMMAND_USAGE, ACCOUNT_SECURITY_USAGE } from './accountSecurityHelp';
export { ACCOUNT_SECURITY_USAGE } from './accountSecurityHelp';
import axios from '@/api/client/credentialAxios';

import {
  AccountEmailChangeRequestV1Schema,
  AccountSecurityGetResponseV1Schema,
  AccountSecurityRouteErrorV1Schema,
} from '@happier-dev/protocol/auth/accountSecurity';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import type { ActionExecuteResult, ActionId, AccountSecurityGetResponseV1 } from '@happier-dev/protocol';

import { isAuthenticationError } from '@/api/client/httpStatusError';
import { configuration } from '@/configuration';
import { decodeJwtPayload } from '@/cloud/decodeJwtPayload';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { CliReloginRequiredError, hasStoredSessionCredentialProvenance, readStoredCredentials, type StoredCredentials } from '@/persistence';
import { assertCommandArguments, readFlagValue } from '@/cli/commands/shared/argvFlags';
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
      invalid_arguments: ACCOUNT_SECURITY_USAGE,
      not_authenticated: 'Run happier auth login for the selected Home first.',
      present_user_required:
        'Use the selected Home’s stored interactive login to manage Account security. API tokens cannot change passwords or email.',
      cancelled: 'The Account security operation was cancelled before any change began.',
      confirmation_declined: 'Confirmation declined. No change was made.',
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
  const serverApiUrl = resolveServerHttpBaseUrl();
  const context = {
    surface: 'cli' as const,
    actionCaller: { kind: 'host' as const },
    serverId,
    ...(signal ? { signal } : {}),
  };
  return {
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
  if (error instanceof Error && 'code' in error && error.code === 'invalid_arguments') {
    return { code: 'invalid_arguments', message: ACCOUNT_SECURITY_USAGE };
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
  const operation = subcommand === 'enroll-email-request' ? 'enroll' : subcommand;
  if (operation !== 'change' && operation !== 'remove' && operation !== 'enroll') {
    console.error(ACCOUNT_SECURITY_USAGE);
    process.exitCode = 1;
    return;
  }
  const kind = `auth_password_${subcommand.replaceAll('-', '_')}`;
  const json = wantsJson(args);
  try {
    args = await applyServerSelectionFromArgs(args);
    signal?.throwIfAborted();
    const credentials = await readStoredCredentials();
    if (!credentials) throw new AccountSecurityCommandError('not_authenticated');
    if (!hasStoredSessionCredentialProvenance(credentials)) {
      throw new AccountSecurityCommandError('present_user_required');
    }
    // Older callers may still pass confirmation or supply a pipe. Neither is
    // consumed: the App Inbox owns approval and the form collects credentials.
    assertCommandArguments(args, {
      usage: ACCOUNT_SECURITY_USAGE,
      startIndex: 1,
      booleanFlags: ['--json', '--yes', '--secrets-json-stdin'],
      valueFlags: [],
      maxPositionals: 0,
    });
    const runtime = await createAccountSecurityActionRuntime(credentials, signal);
    const result = unwrap(await runtime.executor.execute(
      ACCOUNT_PASSWORD_REQUEST_ACTION_ID_V1, { v: 1, operation }, runtime.context,
    ));
    const { tryHandleApprovalRequestCreated } = await import('../session/shared/tryHandleApprovalRequestCreated');
    if (!(await tryHandleApprovalRequestCreated({ envelopeKind: kind, json, result }))) {
      throw new AccountSecurityCommandError('account_security_operation_failed');
    }
    if (!json) console.log('Open Inbox in the signed-in Happier app to approve and finish your password request.');
  } catch (error) {
    const failure = projectAccountSecurityFailure(error);
    if (json) await printJsonEnvelope({ ok: false, kind, error: failure });
    else {
      console.error(failure.message);
      process.exitCode = 1;
    }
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
      'Open Account Security in the Happier app for the selected Home to change your sign-in email.');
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
