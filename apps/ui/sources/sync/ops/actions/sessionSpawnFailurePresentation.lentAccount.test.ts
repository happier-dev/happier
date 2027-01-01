import { describe, expect, it } from 'vitest';
import { installReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';

installReactNativeWebMock();
const { SUPPORTED_LANGUAGE_CODES, preloadTranslations, setPreferredLanguageFromSettings, t } = await import('@/text');
const { presentSessionStartupFailureCause } = await import('@/components/sessions/presentation/sessionRuntimeIssuePresentation');
const { resolveSessionSpawnNewActionFailureMessage } = await import('./sessionSpawnFailurePresentation');

// The refusals a member's start gets when the account they picked can't be lent to another person's Machine.
const LENT_ACCOUNT_REFUSALS = ['connected_account_not_lendable', 'access_only_expired', 'access_only_expiry_unavailable', 'connected_account_own_machine_required'] as const;

it('names the Pool without an account in every language', async () => {
  const details = { serviceId: 'happier.agent.codex/openai-api-key', poolName: 'Night shift' };
  for (const language of SUPPORTED_LANGUAGE_CODES) {
    await preloadTranslations(language);
    setPreferredLanguageFromSettings(language);
    const message = resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: 'no_eligible_member', error: 'no_eligible_member', details }, 'details');
    expect(message).toBe(t('session.startFailure.poolWithoutAccount', { pool: 'Night shift' }));
    expect(message).toContain('Night shift');
  }
});

describe("a picked account that can't be lent to another person's Machine", () => {
  it.each(LENT_ACCOUNT_REFUSALS)('says why %s refused the start, in words, in every language', async (code) => {
    for (const language of SUPPORTED_LANGUAGE_CODES) {
      await preloadTranslations(language);
      setPreferredLanguageFromSettings(language);
      const message = resolveSessionSpawnNewActionFailureMessage({ ok: false, errorCode: code, error: code }, 'details');
      expect(message).toBe(t(`session.startFailure.cause.${code}`));
      expect(message).not.toBe(t('newSession.failedToStart'));
      // A Workflow step that needed the account says the same.
      expect(presentSessionStartupFailureCause(code)).toBe(message);
    }
  });
});
