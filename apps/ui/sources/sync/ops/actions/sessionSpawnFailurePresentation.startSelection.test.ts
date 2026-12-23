import { beforeAll, expect, it, vi } from 'vitest';
import { preloadTranslations, t } from '@/text';
import { resolveSessionSpawnNewActionFailureMessage } from './sessionSpawnFailurePresentation';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

beforeAll(async () => { await preloadTranslations('en'); });

// The refusals a real start returned for a Preset whose Agent, a Preset or a Role that is gone.
it.each([
  { gone: 'Agent', errorCode: 'target_unavailable', details: { code: 'target_unavailable', reason: 'selection_unavailable' }, key: 'newSession.startAgentUnavailable' },
  { gone: 'Preset', errorCode: 'target_unavailable', details: { code: 'target_unavailable', reason: 'profile_unavailable' }, key: 'newSession.startPresetUnavailable' },
  { gone: 'Role', errorCode: 'role_target_unavailable', details: undefined, key: 'newSession.startRoleUnavailable' },
] as const)('names the $gone that is no longer available when a start is refused', ({ errorCode, details, key }) => {
  const failure = { ok: false, errorCode, error: errorCode, details, failureCause: { phase: 'session.creation.preparation',
    errorClass: 'Error', errorCode, httpStatus: null } } as const;
  for (const placement of ['inline', 'details'] as const) expect(resolveSessionSpawnNewActionFailureMessage(failure, placement)).toBe(t(key));
});

it('keeps the general sentence for a target refusal without a named choice', () => {
  expect(resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' }, 'details'))
    .toBe(t('newSession.failedToStart'));
});
