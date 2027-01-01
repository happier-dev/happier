import { describe, expect, it } from 'vitest';
import { SessionTeamCredentialBindingRejectionV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingV1';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { teamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { normalizeSpawnSessionErrorDetail } from '@happier-dev/protocol/spawnSession';
import { installReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';

installReactNativeWebMock();
const {
  SUPPORTED_LANGUAGE_CODES,
  preloadTranslations,
  setPreferredLanguageFromSettings,
  t,
} = await import('@/text');
const {
  resolveSessionSpawnErrorDetailFailureMessage,
  resolveSessionSpawnNewActionFailureMessage,
  resolveSessionSpawnNewOperationFailureMessage,
  resolveSessionSpawnNewResultFailureMessage,
} = await import('./sessionSpawnFailurePresentation');

const REASONS = SessionTeamCredentialBindingRejectionV1Schema.options;
const CODE = 'session_team_credential_binding_rejected';

function refusal(reason: (typeof REASONS)[number]) {
  const parsed = SessionSpawnNewResultV1Schema.parse({
    type: 'error',
    code: CODE,
    reason,
    retryable: false,
  });
  if (parsed.type !== 'error') throw new Error('Expected a creation refusal');
  return parsed;
}

describe('a refused Team credential binding, said once for New Session and Fork', () => {
  it('never shows the bare code when the shared material itself could not be opened for a created Session', async () => {
    await preloadTranslations('en');
    setPreferredLanguageFromSettings('en');
    expect(resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown',
      failureCause: projectActionFailureCauseV1(new PluginError({ code: teamCredentialRefusalCodeV1('preparing'), message: 'Unavailable' }),
        'external_action.session_birth.publish') }))
      .toBe([t('session.startFailure.teamCredentialSessionCreated'), t('session.startFailure.teamCredentialBinding.sharedSignInWaiting')].join(' '));
  });

  it('says the same when the Machine\'s launch finds the Team credential refused, and leaves other Team codes alone', async () => {
    await preloadTranslations('en');
    setPreferredLanguageFromSettings('en');
    const launch = (code: string) => {
      const parsed = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: false,
        launchError: { kind: 'launch_error', code, message: code } });
      if (parsed.type !== 'error') throw new Error('Expected a failed launch');
      return resolveSessionSpawnNewResultFailureMessage(parsed);
    };
    for (const reason of ['access_removed', 'resource_missing'] as const) {
      expect(launch(teamCredentialRefusalCodeV1(reason))).toContain(t(`session.startFailure.teamCredentialBinding.${reason}`));
    }
    expect(launch('team_credential_provider_binding_unavailable')).toContain(t('session.startFailure.cause.teamModelUnavailable'));
  });

  it('tells the recipient what to do when a shared sign-in is pending or access was withdrawn', async () => {
    await preloadTranslations('en');
    setPreferredLanguageFromSettings('en');
    const waiting = 'This shared sign-in is waiting for the computer of the person who shared it. Try again once that computer is online, or choose another account.';
    for (const reason of ['source_changed', 'preparing', 'recipient_binding_changed']) {
      const detail = normalizeSpawnSessionErrorDetail({
        kind: 'launch_error', code: `plugin_connected_account_direct_material_${reason}`, message: 'Unavailable',
      });
      expect.soft(resolveSessionSpawnErrorDetailFailureMessage(detail)).toBe(waiting);
    }
    expect(resolveSessionSpawnNewResultFailureMessage(refusal('access_removed')))
      .toBe('You no longer have access to this shared model. Choose another model.');

    const failure = {
      errorCode: 'resource_unavailable',
      error: 'resource_unavailable',
      failureCause: projectActionFailureCauseV1(new PluginError({
        code: 'plugin_connected_account_direct_material_recipient_binding_changed',
      }), 'providers.team_credential.readiness'),
    };
    expect.soft(resolveSessionSpawnNewActionFailureMessage({ ok: false, ...failure })).toBe(waiting);
    expect(resolveSessionSpawnNewOperationFailureMessage({ error: failure })).toBe(waiting);
    expect(resolveSessionSpawnErrorDetailFailureMessage(normalizeSpawnSessionErrorDetail({
      kind: 'launch_error', code: 're_link_required', message: 'Unavailable',
    }))).toBe(t('settingsAccount.encryptionMachineKeyUnavailable', { name: t('machine.thisMachineInSentence') }));
  });

  it('uses the Session access sign-in recovery for a refused restricted Team attachment', async () => {
    await preloadTranslations('en');
    setPreferredLanguageFromSettings('en');
    const parsed = SessionSpawnNewResultV1Schema.parse({
      type: 'error',
      code: 'session_access_authentication_required',
      retryable: false,
    });
    if (parsed.type !== 'error') throw new Error('Expected a creation refusal');
    expect(resolveSessionSpawnNewResultFailureMessage(parsed)).toBe(t('session.access.authenticationRequired'));
    expect(resolveSessionSpawnErrorDetailFailureMessage(normalizeSpawnSessionErrorDetail({
      kind: 'session_creation_access_refused',
      code: parsed.code,
    }))).toBe(t('session.access.authenticationRequired'));
  });

  it('uses the same sign-in recovery when creation settles as a retained operation', async () => {
    await preloadTranslations('en');
    setPreferredLanguageFromSettings('en');
    const errorCode = 'session_access_authentication_required';
    expect(resolveSessionSpawnNewOperationFailureMessage({ error: { errorCode, error: errorCode } }))
      .toBe(t('session.access.authenticationRequired'));
  });

  it.each([
    ['session_access_subject_not_found', 'session.access.subjectNotFound'],
    ['session_access_subject_ineligible', 'session.access.subjectIneligible'],
    ['recipient_key_unavailable', 'session.access.setup'],
    ['recipient_envelope_required', 'session.access.preparationKeyUnavailable'],
    ['session_access_invalid_recipient_envelope', 'session.access.preparationKeyUnavailable'],
    ['data_key_not_required', 'session.access.notRequired'],
    ['session_access_sharing_unavailable', 'session.collaboration.accessUnavailableReason'],
  ] as const)('keeps the cause for %s after a direct start, retained operation, or Fork', async (code, message) => {
    await preloadTranslations('en');
    setPreferredLanguageFromSettings('en');
    const result = SessionSpawnNewResultV1Schema.parse({ type: 'error', code, retryable: false });
    if (result.type !== 'error') throw new Error('Expected a creation refusal');
    const detail = normalizeSpawnSessionErrorDetail({ kind: 'session_creation_access_refused', code });
    expect([
      resolveSessionSpawnNewResultFailureMessage(result),
      resolveSessionSpawnNewOperationFailureMessage({ error: { errorCode: code, error: code } }),
      resolveSessionSpawnErrorDetailFailureMessage(detail),
    ]).toEqual([t(message), t(message), t(message)]);
  });

  it.each([
    ['session_access_external_sharing_disabled', 'teams.policy.externalSharingDisabled'],
    ['session_access_external_sharing_requires_team_admin', 'teams.policy.externalSharingAdmins'],
  ] as const)('names the affected policy for %s after a direct start, retained operation, or Fork', async (code, policy) => {
    await preloadTranslations('en');
    setPreferredLanguageFromSettings('en');
    const result = SessionSpawnNewResultV1Schema.parse({ type: 'error', code, retryable: false });
    if (result.type !== 'error') throw new Error('Expected a creation refusal');
    const detail = normalizeSpawnSessionErrorDetail({ kind: 'session_creation_access_refused', code });
    const message = `${t('teams.settings.externalSharingSection')}: ${t(policy)}`;
    expect([
      resolveSessionSpawnNewResultFailureMessage(result),
      resolveSessionSpawnNewOperationFailureMessage({ error: { errorCode: code, error: code } }),
      resolveSessionSpawnErrorDetailFailureMessage(detail),
    ]).toEqual([message, message, message]);
  });

  it('gives every closed reason its own sentence in every locale, never a code or a key', async () => {
    for (const language of SUPPORTED_LANGUAGE_CODES) {
      await preloadTranslations(language as never);
      setPreferredLanguageFromSettings(language);
      for (const reason of REASONS) {
        const message = resolveSessionSpawnNewResultFailureMessage(
          refusal(reason),
        );
        expect(message, `${language}:${reason}`).toBeTruthy();
        expect(message, `${language}:${reason}`).not.toContain(CODE);
        expect(message, `${language}:${reason}`).not.toContain(reason);
        expect(message, `${language}:${reason}`).not.toContain(
          'session.startFailure',
        );
        expect(message, `${language}:${reason}`).not.toBe(
          t('newSession.failedToStart'),
        );
      }
    }
  });

  it('tells a person refused on an older shared-model revision to choose it again', async () => {
    await preloadTranslations('en');
    setPreferredLanguageFromSettings('en');
    expect(
      resolveSessionSpawnNewResultFailureMessage(refusal('resource_changed')),
    ).toBe(t('session.startFailure.teamCredentialBinding.resource_changed'));
  });

  it('reads a Fork refusal detail through the same sentence as the refused start', async () => {
    await preloadTranslations('en');
    setPreferredLanguageFromSettings('en');
    const detail = normalizeSpawnSessionErrorDetail({
      kind: 'session_creation_team_credential_refused',
      code: CODE,
      reason: 'team_context_required',
    });
    expect(resolveSessionSpawnErrorDetailFailureMessage(detail)).toBe(
      resolveSessionSpawnNewResultFailureMessage(
        refusal('team_context_required'),
      ),
    );
    expect(resolveSessionSpawnErrorDetailFailureMessage(undefined)).toBeNull();
  });
});
