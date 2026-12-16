import { stripVTControlCharacters } from 'node:util';

import { assertCommandArguments, argvBeforeOptionTerminator, invalidCommandArguments, readCommandPositionals } from '@/cli/commands/shared/argvFlags';
import { printJsonEnvelope, wantsJson } from '@/cli/output/jsonEnvelope';
import { AUTH_DEVICES_USAGE } from './devicesHelp';

const failureMessages: Readonly<Record<string, string>> = {
  action_home_signed_out: 'This device is signed out. Run happier auth login to sign in again.',
  confirmation_declined: 'Sign-out cancelled.',
  not_authenticated: 'Run happier auth login for the selected Home first.',
  present_user_required: 'Open Settings → Account → Devices in the Happier app to manage devices.',
  sign_in_not_found: 'This device is no longer signed in to the selected Home.',
  unsupported: 'This Home does not support managing signed-in devices.',
};

export async function handleAuthDevices(args: string[], signal?: AbortSignal): Promise<void> {
  const json = wantsJson(args);
  let kind = 'auth_devices';
  try {
    const { applyServerSelectionFromArgs } = await import('@/server/serverSelection');
    args = await applyServerSelectionFromArgs(args);
    signal?.throwIfAborted();
    const command = args[0];
    if (!command || command === 'help' || argvBeforeOptionTerminator(args).includes('--help')) {
      console.log(AUTH_DEVICES_USAGE);
      return;
    }
    if (command !== 'list' && command !== 'sign-out') {
      throw invalidCommandArguments(AUTH_DEVICES_USAGE, 'Unknown devices subcommand.');
    }
    const signOut = command === 'sign-out';
    kind = signOut ? 'auth_devices_sign_out' : 'auth_devices_list';
    assertCommandArguments(args, {
      usage: AUTH_DEVICES_USAGE,
      startIndex: 1,
      booleanFlags: signOut ? ['--json', '--yes'] : ['--json'],
      maxPositionals: signOut ? 1 : 0,
    });
    const revokeInput = signOut
      ? (await import('@happier-dev/protocol/auth/accountSignIns')).AccountSignInsRevokeInputSchema.safeParse({
        signInId: readCommandPositionals(args, { startIndex: 1 })[0],
      })
      : null;
    if (revokeInput && !revokeInput.success) {
      throw invalidCommandArguments(AUTH_DEVICES_USAGE, 'Provide a device sign-in ID.');
    }
    const [
      { hasStoredSessionCredentialProvenance, readStoredCredentials },
      { configuration },
      { resolveServerHttpBaseUrl },
      { ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1 },
    ] = await Promise.all([
      import('@/persistence'),
      import('@/configuration'),
      import('@/api/client/serverHttpBaseUrl'),
      import('@happier-dev/protocol/actions/actionIds'),
    ]);
    const credentials = await readStoredCredentials();
    if (!credentials) throw Object.assign(new Error(), { code: 'not_authenticated' });
    if (!hasStoredSessionCredentialProvenance(credentials)) {
      throw Object.assign(new Error(), { code: 'present_user_required' });
    }
    const serverId = configuration.activeServerId;
    const serverApiUrl = resolveServerHttpBaseUrl();
    const actionId = signOut ? ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1 : ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1;
    if (revokeInput?.success) {
      const explicitConsent = argvBeforeOptionTerminator(args).includes('--yes');
      if (!explicitConsent) {
        const [{ getActionSpec }, { promptConfirmYesNo }] = await Promise.all([
          import('@happier-dev/protocol/actions/actionSpecs'),
          import('@/terminal/prompts/promptConfirmYesNo'),
        ]);
        const spec = getActionSpec(ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1);
        const consequences = spec.approvalPresentation?.summary?.(revokeInput.data) ?? spec.description;
        const confirmed = !json && await promptConfirmYesNo(
          `Sign out device ${stripVTControlCharacters(revokeInput.data.signInId)}? ${consequences}`,
          { default: 'no', signal },
        );
        if (!confirmed) {
          throw Object.assign(new Error(json ? `${consequences} Rerun with --yes to confirm.` : ''),
            { code: 'confirmation_declined' });
        }
      }
    }
    const [
      { createCliActionExecutorFromCredentials },
      { tryHandleApprovalRequestCreated },
    ] = await Promise.all([
      import('@/session/actions/createCliActionExecutorFromCredentials'),
      import('../session/shared/tryHandleApprovalRequestCreated'),
    ]);
    const executor = createCliActionExecutorFromCredentials({
      credentials,
      serverId,
      serverApiUrl,
    });
    const result = await executor.execute(actionId, revokeInput?.data ?? {}, {
      surface: 'cli',
      actionCaller: { kind: 'host' },
      serverId,
      ...(signOut ? { presentUserConfirmation: { actionId } } : {}),
      ...(signal ? { signal } : {}),
    });
    if (!result.ok) {
      const { createActionExecuteFailureError } = await import('@happier-dev/protocol/actions/actionExecutionResult');
      throw createActionExecuteFailureError(result);
    }
    if (await tryHandleApprovalRequestCreated({ envelopeKind: kind, json, result: result.result })) return;

    if (json) await printJsonEnvelope({ ok: true, kind, data: result.result });
    else if (signOut) console.log('Signed out the device.');
    else {
      const { AccountSignInsListOutputSchema } = await import('@happier-dev/protocol/auth/accountSignIns');
      const { signIns, legacySignIns } = AccountSignInsListOutputSchema.parse(result.result);
      if (signIns.length === 0 && legacySignIns === 'none') console.log('No devices to show.');
      if (legacySignIns === 'possible') console.log('Signed in before this update. Use Settings → Account → Devices to sign out older devices together.');
      if (legacySignIns === 'sign_in_required') console.log('Signed in before this update. Sign in again to manage older devices.');
      for (const signIn of signIns) {
        const description = [signIn.kind, signIn.method].filter(Boolean).join(' · ');
        const label = stripVTControlCharacters(signIn.label ?? description).replace(/\s+/gu, ' ').trim() || signIn.kind;
        const lastSeen = signIn.lastSeenAt === null ? 'Never' : new Date(signIn.lastSeenAt).toISOString();
        console.log(`${signIn.id}  ${label}${signIn.current ? ' (this device)' : ''}  Last seen ${lastSeen}`);
      }
    }
  } catch (error) {
    const { projectSafeAuthError } = await import('./errorDiagnostic');
    const { code: domainCode } = projectSafeAuthError(error);
    const code = typeof domainCode === 'string' ? domainCode : signal?.aborted ? 'cancelled' : 'action_failed';
    const commandMessage = error instanceof Error && (code === 'invalid_arguments' || code === 'confirmation_declined')
      ? error.message : '';
    const message = commandMessage || failureMessages[code] || code;
    if (json) await printJsonEnvelope({ ok: false, kind, error: { code, message } });
    else {
      console.error(message);
      process.exitCode = 1;
    }
  }
}
