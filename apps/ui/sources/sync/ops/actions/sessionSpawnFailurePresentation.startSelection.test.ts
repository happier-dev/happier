import { beforeAll, expect, it, vi } from 'vitest';
import { ExternalActionHttpErrorSchema, projectExternalActionHttpError, projectExternalActionHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import { preloadTranslations, t } from '@/text';
import { describeCrewRowStartRefusal, resolveSessionSpawnNewActionFailureMessage, resolveSessionSpawnNewResultFailureMessage } from './sessionSpawnFailurePresentation';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

beforeAll(async () => { await preloadTranslations('en'); });

it('explains why this computer cannot receive an encrypted start', () => {
    const refusal = projectExternalActionHttpError('computer_owner_encryption_disabled', 'guest-start');
    const failure = projectExternalActionHttpFailureV1(ExternalActionHttpErrorSchema.parse(refusal.payload));
    expect(resolveSessionSpawnNewActionFailureMessage(failure, 'details'))
        .toBe(t('errors.computerOwnerEncryptionDisabled'));
});

it('names the offline computer from a Home Session start refusal that carries its ID', () => {
  const machine = 'Office Linux';
  const diagnostic = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine',
    machineId: 'offline-machine' };
  const failure = projectExternalActionHttpFailureV1(ExternalActionHttpErrorSchema.parse({
    error: 'invalid_request', code: 'target_unavailable', diagnostic,
  }));
  expect(failure.details).toEqual(diagnostic);
  expect(resolveSessionSpawnNewActionFailureMessage(failure, 'details', { displayName: machine }))
    .toBe(t('errors.machineNotAnsweringNamed', { machine }));
});

// The refusals a real start returned for a Preset whose Agent, a Preset or a Role that is gone.
it.each([
  { gone: 'Agent', errorCode: 'target_unavailable', details: { code: 'target_unavailable', reason: 'selection_unavailable' }, key: 'newSession.startAgentUnavailable' },
  { gone: 'Preset', errorCode: 'target_unavailable', details: { code: 'target_unavailable', reason: 'profile_unavailable' }, key: 'newSession.startPresetUnavailable' },
  { gone: 'Role', errorCode: 'role_target_unavailable', details: undefined, key: 'newSession.startRoleUnavailable' },
  { gone: 'Role of the crew’s lead', errorCode: 'role_target_unavailable', details: { roleId: 'role', crewId: 'crew' }, key: 'crews.leadRoleGone' },
  { gone: 'crew', errorCode: 'crew_not_found', details: undefined, key: 'crews.sessionStartUnavailable' },
  { gone: 'saved working copy', errorCode: 'session_checkout_choice_unavailable', details: undefined, key: 'profiles.launchCheckout.unreadable' },
  { gone: 'working copy of a Preset that always asks', errorCode: 'session_checkout_choice_required', details: undefined, key: 'profiles.launchCheckout.askRefused' },
] as const)('names the $gone that is no longer available when a start is refused', ({ errorCode, details, key }) => {
  const failure = { ok: false, errorCode, error: errorCode, details, failureCause: { phase: 'session.creation.preparation',
    errorClass: 'Error', errorCode, httpStatus: null } } as const;
  for (const placement of ['inline', 'details'] as const) expect(resolveSessionSpawnNewActionFailureMessage(failure, placement)).toBe(t(key));
});

it('says why the chosen Role could not come along to that computer', () => {
  const failure = { ok: false, errorCode: 'role_target_unavailable', error: 'role_target_unavailable', effectAttempted: false,
    details: { roleLeftOut: { roleId: 'mine', name: 'Shop helper', reason: 'library_document' } } } as const;
  for (const placement of ['inline', 'details'] as const) {
    expect(resolveSessionSpawnNewActionFailureMessage(failure, placement)).toBe(t('workflows.problem.roleLeftOut.library_document', { role: 'Shop helper' }));
  }
});

it.each([
  { reason: 'linked_to_vault', key: 'newSession.startSecretLinkedToVault' },
  { reason: 'not_shareable', key: 'newSession.startSecretNotShareable' },
  { reason: 'unavailable', key: 'newSession.startSecretUnavailable' },
] as const)('names the saved secret a start is refused for: $reason', ({ reason, key }) => {
  const failure = { ok: false, errorCode: 'saved_secret_unavailable', error: 'saved_secret_unavailable', effectAttempted: false,
    details: { name: 'DB_PASSWORD', reason } } as const;
  expect(resolveSessionSpawnNewActionFailureMessage(failure)).toBe(t(key, { name: 'DB_PASSWORD' }));
});

it('tells the requester to use their own Shared secret for a Restricted start', () => {
  const failure = { ok: false, errorCode: 'saved_secret_unavailable', error: 'saved_secret_unavailable', effectAttempted: false,
    details: { name: 'ANTHROPIC_API_KEY', reason: 'not_shareable' } } as const;
  expect(resolveSessionSpawnNewActionFailureMessage(failure)).toMatch(/save .+ as shared\b.*\bselect/i);
});

it('says why the chosen folder did not take the new Session', () => {
  const refusal = (errorCode: string) => ({ type: 'error', code: 'organization_invalid', retryable: false,
    failureCause: { phase: 'session.organization', errorClass: 'Error', errorCode, httpStatus: null } } as const);
  expect(resolveSessionSpawnNewResultFailureMessage(refusal('folder_project_mismatch'))).toBe(t('entityDragDrop.reasons.otherGroup'));
  expect(resolveSessionSpawnNewResultFailureMessage(refusal('folder_not_found'))).toBe(t('entityDragDrop.reasons.gone'));
});

it('names the refused Crew row Preset when a Session start is refused', () => {
  const failure = { ok: false, errorCode: 'target_unavailable', error: 'Choose another setup', effectAttempted: false,
    details: { code: 'target_unavailable', reason: 'profile_unavailable', presetId: 'preset', presetName: 'Release checks' } } as const;
  const name = t('crews.memberPresetGone', { name: 'Release checks' });
  const message = resolveSessionSpawnNewActionFailureMessage(failure);
  expect(message).toContain(name);
  expect(message).toContain(t('crews.chooseSetup'));
});

it('uses the existing folder-required sentence when a Crew Run starts after its folder was removed', () => {
  const details = { missing: 'directory', directory: '/repo/crew-worktree' };
  const expected = `${t('crews.memberFolderRequired')} (${details.directory})`;
  expect(describeCrewRowStartRefusal('invalid_parameters', details)).toBe(expected);
  expect(resolveSessionSpawnNewActionFailureMessage({
    ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters', details,
  }, 'inline', { crewRow: true })).toBe(expected);
});

it.each([
  { errorCode: 'target_unavailable', details: { code: 'target_unavailable', reason: 'profile_unavailable', name: 'Release Preset' }, name: 'Release Preset' },
  { errorCode: 'role_target_unavailable', details: { roleId: 'role', name: 'Release Role' }, name: 'Release Role' },
  { errorCode: 'role_target_unavailable', details: { roleId: 'role', crewId: 'crew', crewName: 'Release Crew' }, name: 'Release Crew' },
  { errorCode: 'crew_not_found', details: { crewName: 'Release Crew' }, name: 'Release Crew' },
] as const)('shows $name in the existing start refusal', ({ errorCode, details, name }) => {
  for (const placement of ['inline', 'details'] as const) {
    expect(resolveSessionSpawnNewActionFailureMessage({ ok: false, error: errorCode, errorCode, details }, placement)).toContain(name);
  }
});

it('keeps the general sentence for a target refusal without a named choice', () => {
  expect(resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' }, 'details'))
    .toBe(t('newSession.failedToStart'));
});

it('asks for a model when the active shared Pool account requires a choice', () => {
  const errorCode = 'team_credential_model_selection_required';
  const failure = { ok: false, errorCode, error: errorCode, effectAttempted: false } as const;
  expect(resolveSessionSpawnNewActionFailureMessage(failure, 'details'))
    .toBe(t('session.startFailure.cause.team_credential_model_selection_required'));
});
