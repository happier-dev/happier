import { describe, expect, it, vi } from 'vitest';
import { resolveManagedGuestCliBuildIdentity } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { projectSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { projectSessionSpawnNewRefusalFailureV1, type SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { INSTALLATION_KEY_REFUSAL_CODES_V1 } from '@happier-dev/protocol/sessions/creation/installationKeyRefusalCodesV1';
import { projectGuestInstallationRefusalV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { preloadTranslations, t } from '@/text';
import { resolveSessionSpawnErrorDetailFailureMessage, presentSessionCredentialReconnectFailure, resolveSessionSpawnNewActionFailureMessage, resolveSessionSpawnNewOperationFailureMessage,
  resolveSessionSpawnNewResultFailureMessage } from './sessionSpawnFailurePresentation';
import { presentSessionRuntimeIssue } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

describe('isolation refusal on a member’s session start (UI-LOGIC-R8, B-LAUNCH2)', () => {
  it('shows how to recover from a refused computer key in New Session', async () => {
    await preloadTranslations('en');
    const message = resolveSessionSpawnNewActionFailureMessage({
      ok: false, errorCode: 'machine_key_unconfirmed', error: 'machine_key_unconfirmed', effectAttempted: false,
    }, 'details');
    expect(message).toBe('The owner of this computer needs to pair it again.');
  });

  it.each(INSTALLATION_KEY_REFUSAL_CODES_V1)('explains recovery from %s before the Session start is sent', async code => {
    await preloadTranslations('en');
    const refusal = projectGuestInstallationRefusalV1(code);
    const recovery = t('deploymentRecovery.remedy.installation_key_unbound');
    expect(resolveSessionSpawnNewActionFailureMessage(refusal, 'details')).toBe(recovery);
    const { errorCode, error, effectAttempted } = refusal;
    expect(resolveSessionSpawnNewOperationFailureMessage({ error: { errorCode, error, effectAttempted } }, 'details'))
      .toBe(recovery);
    expect(resolveSessionSpawnNewActionFailureMessage({ ...refusal, effectAttempted: true }, 'details'))
      .toBe(t('newSession.failedToStart'));
  });

  it('explains who can pair a shared computer when target preparation refuses a start', async () => {
    await preloadTranslations('en');
    const launchError = { kind: 'launch_error', code: 'machine_key_unconfirmed',
      message: 'Session target preparation was refused.' } as const;
    const refusal = { type: 'error', code: 'spawn_failed', retryable: false, launchError } satisfies SessionSpawnNewResultV1;
    const action = projectSessionSpawnNewRefusalFailureV1(refusal);
    const recovery = 'The owner of this computer needs to pair it again.';
    expect(resolveSessionSpawnNewResultFailureMessage(refusal, undefined, 'details')).toBe(recovery);
    expect(resolveSessionSpawnNewActionFailureMessage(action, 'details')).toBe(recovery);
    expect(resolveSessionSpawnNewOperationFailureMessage({ result: refusal, error: {
      errorCode: action.errorCode, error: action.error, failureCause: action.failureCause,
    } }, 'details')).toBe(recovery);
    expect(resolveSessionSpawnErrorDetailFailureMessage(launchError)).toBe(recovery);
  });

  it('tells the owner to pair their own computer when it refuses a start', async () => {
    await preloadTranslations('en');
    const refusal = { type: 'error', code: 'spawn_failed', retryable: false, launchError: { kind: 'launch_error',
      code: 'machine_key_unconfirmed', message: 'Session target preparation was refused.' } } satisfies SessionSpawnNewResultV1;
    const own = 'Pair this computer again.';
    expect(resolveSessionSpawnNewResultFailureMessage(refusal, undefined, 'details', null, undefined, undefined, true)).toBe(own);
    expect(resolveSessionSpawnNewActionFailureMessage(projectSessionSpawnNewRefusalFailureV1(refusal), 'details', { ownMachine: true })).toBe(own);
    expect(resolveSessionSpawnNewActionFailureMessage({
      ok: false, errorCode: 'machine_key_unconfirmed', error: 'machine_key_unconfirmed', effectAttempted: false,
    }, 'details', { ownMachine: true })).toBe(own);
  });

  it('retains the redacted launch refusal inside a signed Action error envelope', async () => {
    await preloadTranslations('en');
    const refusal = { type: 'error', code: 'spawn_failed', retryable: false,
      launchError: { kind: 'launch_error', code: 'workspace_preparation_failed',
        message: 'The workspace could not be prepared',
        failureCause: { phase: 'client_start', failureReason: 'unknown' } },
    } satisfies SessionSpawnNewResultV1;
    const message = resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: 'spawn_failed',
      error: 'spawn_failed', details: refusal });
    expect(message).toContain(refusal.launchError.message);
    expect(message).toContain(refusal.launchError.code);
    expect(message).not.toContain(t('newSession.failedToStart'));
  });
  it('shows why a sandbox cannot start when its Home lacks the guest package', async () => {
    await preloadTranslations('en');
    const code = 'guest_payload_missing';
    const failure: unknown = await resolveManagedGuestCliBuildIdentity({
      guestCli: { source: 'home-payload', line: '0.3', channel: 'preview' },
      homeUrl: 'https://home.test', target: { os: 'linux', arch: 'x64' },
    }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code });
    if (!(failure instanceof Error)) throw new Error('Expected the Home payload refusal');
    const result = {
      type: 'error', code: 'spawn_failed', retryable: false,
      launchError: { kind: 'launch_error', code, message: failure.message,
        failureCause: projectSessionRuntimeFailureCause(failure, 'client_start', 'session.target.prepare') },
    } satisfies SessionSpawnNewResultV1;
    const action = projectSessionSpawnNewRefusalFailureV1(result);
    expect(resolveSessionSpawnNewResultFailureMessage(result, undefined, 'details')).toBe(t('managedMachines.creation.homeFilesMissing'));
    expect(resolveSessionSpawnNewActionFailureMessage(action, 'details')).toBe(t('managedMachines.creation.homeFilesMissing'));
    expect(resolveSessionSpawnNewOperationFailureMessage({ result, error: {
      errorCode: action.errorCode, error: action.error, failureCause: action.failureCause,
    } }, 'details')).toBe(t('managedMachines.creation.homeFilesMissing'));
  });
  it('passes the launch refusal through when the chosen connected account is unavailable', async () => {
    await preloadTranslations('en');
    const show = (code: string, message: string) => resolveSessionSpawnNewResultFailureMessage({
      type: 'error', code: 'spawn_failed', retryable: false, launchError: { kind: 'launch_error', code, message },
    }, undefined, 'details');
    const sentence = "The connected account you chose isn't available. Choose another sign-in or start the Session in the Happier app.";
    expect(show('connected_account_session_binding_unavailable', sentence)).toBe(sentence);
    expect(show('credential_scope_denied', 'credential_scope_denied')).toBe(t('newSession.failedToStart'));
  });
  it('keeps the personal reconnect action for own credentials and directs a borrower to the sharer', async () => {
    await preloadTranslations('en');
    const code = 'connected_service_credential_reconnect_required';
    const teamCredential = { v: 1, resourceId: 'team-resource', reasonCode: code } as const;
    const alert = vi.fn();
    const reconnect = vi.fn();

    expect(presentSessionCredentialReconnectFailure({ errorCode: code, message: 'Own credential' }, reconnect, alert)).toBe(true);
    expect(alert).toHaveBeenLastCalledWith(expect.any(String), 'Own credential', expect.arrayContaining([
      expect.objectContaining({ onPress: reconnect }),
    ]));
    alert.mockClear();

    const borrowerFailure = { errorCode: code, message: 'Shared credential', teamCredential };
    expect(presentSessionCredentialReconnectFailure(borrowerFailure, reconnect, alert)).toBe(false);
    expect(alert).not.toHaveBeenCalled();
  });
  it('gives the Home upgrade instruction when authorization refused the start before anything ran', async () => {
    await preloadTranslations('en');
    const failure = {
      ok: false, errorCode: 'client_update_required', error: 'client-upgrade-required', effectAttempted: false,
      failureCause: { phase: 'home.authorization.mint', errorClass: 'HttpStatusError',
        errorCode: 'client-upgrade-required', httpStatus: 426 },
    } as const;

    expect(resolveSessionSpawnNewActionFailureMessage(failure, 'details')).toBe(t('errors.homeNeedsNewerApp'));
    expect(resolveSessionSpawnNewActionFailureMessage({ ...failure, failureCause: undefined }, 'details'))
      .toBe(t('newSession.failedToStart'));
  });

  it('says which step a Machine refused an encrypted start at', async () => {
    await preloadTranslations('en');
    const failureCause = { phase: 'external_action.envelope_admission', errorClass: 'Error', errorCode: 'invalid_encrypted_envelope',
      nativeErrorReason: 'requester_prepare_refused', httpStatus: null } as const;
    const refused = (cause: typeof failureCause | (Omit<typeof failureCause, 'nativeErrorReason'> & { nativeErrorReason: string })) =>
      resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: 'invalid_encrypted_envelope',
        error: 'invalid_encrypted_envelope', failureCause: cause }, 'details');
    expect(refused(failureCause)).toBe(t('errors.envelopeRefusal.requester'));
    // A step this app doesn't know keeps the start's own sentence.
    expect(refused({ ...failureCause, nativeErrorReason: 'a_newer_reason' })).toBe(t('newSession.failedToStart'));
  });
  it('says that a cloud Agent cannot follow the chosen permission when the Home refuses the start', async () => {
    await preloadTranslations('en');
    expect(resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: 'cloud_permission_policy_unsupported',
      error: 'No Session was created.' }, 'details')).toBe(t('session.startFailure.cause.cloud_permission_policy_unsupported'));
  });
  it('says what helps when the person has no account that can read the repository', async () => {
    await preloadTranslations('en');
    const code = 'github_account_access_required';
    const sentence = t('projects.open.githubAccountNeeded');
    expect(resolveSessionSpawnNewOperationFailureMessage({ error: { errorCode: code, error: code } })).toBe(sentence);
    const launch = { type: 'error', code: 'spawn_failed', retryable: false,
      launchError: { kind: 'launch_error', code, message: 'The computer said so',
        failureCause: { phase: 'client_start', failureReason: 'unknown' } },
    } satisfies SessionSpawnNewResultV1;
    expect(resolveSessionSpawnNewResultFailureMessage(launch)).toContain(sentence);
  });
  it('retains the typed sandbox placement reason for direct and operation failures', async () => {
    await preloadTranslations('en');
    const failureCause = { phase: 'session.spawn_new', errorClass: 'Error', errorCode: 'target_unavailable',
      nativeErrorReason: 'not_available_in_sandbox_type', httpStatus: null } as const;
    const messages = [
      resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'target_unavailable', retryable: false, failureCause }),
      resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', failureCause }),
      resolveSessionSpawnNewOperationFailureMessage({ error: { errorCode: 'target_unavailable', error: 'target_unavailable', failureCause } }),
    ];
    for (const message of messages) expect(message).toContain(failureCause.nativeErrorReason);
  });
  it('says the same cause for a refused start read again later as when it was refused', async () => {
    await preloadTranslations('en');
    const result = { type: 'error', code: 'spawn_failed', retryable: false,
      launchError: { kind: 'launch_error', code: 'SPAWN_FAILED', message: 'The folder is read-only.' },
    } satisfies SessionSpawnNewResultV1;
    const message = resolveSessionSpawnNewResultFailureMessage(result);
    expect(message).toContain('The folder is read-only.');
    expect(resolveSessionSpawnNewOperationFailureMessage({ result,
      error: { errorCode: 'spawn_failed', error: 'spawn_failed' } })).toBe(message);
  });
  it('tells the person to run the Agent in the workspace when its controller cannot host workspace tools', async () => {
    await preloadTranslations('en');
    const result = {
      type: 'error', code: 'spawn_failed', retryable: false,
      launchError: { kind: 'launch_error', code: 'controller_workspace_agent_unavailable',
        message: 'Controller Agent workspace tools are unavailable' },
    } satisfies SessionSpawnNewResultV1;
    const message = resolveSessionSpawnNewResultFailureMessage(result, undefined, 'details');
    expect(message).toContain(t('session.startFailure.cause.controller_workspace_agent_unavailable'));
    expect(message).not.toContain(t('newSession.failedToStart'));
  });
  it('asks for an accepted Workspace when native managed placement is ambiguous', async () => {
    await preloadTranslations('en');
    const result = {
      type: 'error', code: 'spawn_failed', retryable: false,
      launchError: { kind: 'launch_error', code: 'agent_isolation_unavailable',
        message: 'Choose an accepted Workspace or path for this Session',
        agentIsolationRefusal: { reason: 'workspace_not_ready', phase: 'native_execution_preparation' } },
    } satisfies SessionSpawnNewResultV1;
    const message = resolveSessionSpawnNewResultFailureMessage(result);
    expect(message).toContain(t('errors.agentIsolationWorkspaceUnavailable'));
    expect(message).not.toContain(t('errors.agentIsolationUnavailable'));
  });
  it('presents a typed Machine admission refusal through the existing launch failure', async () => {
    await preloadTranslations('en');
    const result = {
      type: 'error', code: 'spawn_failed', retryable: true,
      launchError: { kind: 'launch_error', code: 'machine_target_not_current', message: 'root_target_mismatch' },
    } satisfies SessionSpawnNewResultV1;
    const message = resolveSessionSpawnNewResultFailureMessage(result);
    expect(message).toContain(t('session.startFailure.cause.admission_unavailable'));
    expect(message).toContain(result.launchError.code);
    expect(message).not.toContain(t('newSession.failedToStart'));
  });
  it('names why the picked Machine refused when its reason has a remedy, and keeps the generic sentence otherwise', async () => {
    await preloadTranslations('en');
    const refused = (reason: string) => resolveSessionSpawnNewResultFailureMessage({
      type: 'error', code: 'spawn_failed', retryable: true,
      launchError: { kind: 'launch_error', code: 'machine_target_not_current', message: reason },
    } satisfies SessionSpawnNewResultV1);
    for (const reason of ['machine_revoked_or_replaced', 'installation_mismatch', 'setup_manage_required'] as const) {
      const message = refused(reason);
      expect(message).toContain(t(`session.startFailure.cause.${reason}`));
      expect(message).not.toContain(t('session.startFailure.cause.admission_unavailable'));
      expect(message).toContain('machine_target_not_current');
    }
    expect(refused('requester_unavailable')).toContain(t('session.startFailure.cause.admission_unavailable'));
  });
  for (const code of [
    'agent_isolation_unavailable',
    'filesystem_identity_custody_unavailable',
    'session_launch_material_missing',
    'managed_binary_missing',
    'session_mcp_context_missing',
  ] as const) {
    it(`says the real reason for ${code}, not the generic start failure`, async () => {
      await preloadTranslations('en');
      const result = {
        type: 'error',
        code: 'spawn_failed',
        retryable: false,
        launchError: { kind: 'launch_error', code, message: code },
      } satisfies SessionSpawnNewResultV1;
      const message = resolveSessionSpawnNewResultFailureMessage(result);
      expect(message).toContain(t('errors.agentIsolationUnavailable'));
      expect(message).toContain(code);
      expect(message).not.toContain(t('newSession.failedToStart'));
      const banner = presentSessionRuntimeIssue({ v: 1, scope: 'primary_session', status: 'failed', code,
        source: 'agent_session_error', occurredAt: 1, failureCause: { phase: 'client_start', failureReason: 'unknown', code } });
      expect(banner.message).toContain(t('errors.agentIsolationUnavailable'));
      expect(banner.details).toContain(code);
    });
  }
});
