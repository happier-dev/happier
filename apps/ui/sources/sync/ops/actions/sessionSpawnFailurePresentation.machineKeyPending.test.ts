import { describe, expect, it } from 'vitest';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { installReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';

installReactNativeWebMock();
const { SUPPORTED_LANGUAGE_CODES, preloadTranslations, setPreferredLanguageFromSettings, t } = await import('@/text');
const { resolveSessionSpawnNewActionFailureMessage } = await import('./sessionSpawnFailurePresentation');
const { resolveActionExecutionFailureMessage } = await import('./resolveActionExecutionFailureMessage');

describe("a start on another person's Machine that doesn't have the member's key yet", () => {
    it('says what the member can do, in words, in every language', async () => {
        // The refusal as the start returns it today (observed on nl3 for a classic encrypted member, BOARD 19:04).
        const refusal = { ok: false as const, errorCode: 'recipient_key_pending', error: 'recipient_key_pending', effectAttempted: false as const,
            failureCause: projectActionFailureCauseV1({ code: 'recipient_key_pending' }, 'dispatch.machine_selection', { allowUnknownErrorCode: true }) };
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await preloadTranslations(language);
            setPreferredLanguageFromSettings(language);
            const message = resolveSessionSpawnNewActionFailureMessage(refusal, 'inline');
            expect(message).toBe(t('errors.machineKeyPending'));
            expect(message).not.toContain('recipient_key_pending');
        }
    });
});

it('tells the guest to try again when the daemon has not received a just-granted share yet', async () => {
    await preloadTranslations('en');
    setPreferredLanguageFromSettings('en');
    const message = resolveSessionSpawnNewActionFailureMessage({
        ok: false, errorCode: 'machine_share_sync_pending', error: 'machine_share_sync_pending', effectAttempted: false,
    }, 'inline');
    expect(message).toContain('Try again in a moment');
});

it('tells an Environment member that the computer needs its owner to share it', async () => {
    await preloadTranslations('en');
    setPreferredLanguageFromSettings('en');
    expect(resolveActionExecutionFailureMessage({ ok: false, errorCode: 'machine_owner_share_required',
        error: 'machine_owner_share_required', effectAttempted: false }, 'Something went wrong')).toBe('The owner has to share this computer with you first.');
});

it('presents the Cloud start refusal owned by Home', () => {
    const explanation = 'One-start work settings are unavailable for Cloud Sessions.';
    const refusal = { ok: false as const, errorCode: 'cloud_start_settings_unsupported',
        error: explanation, effectAttempted: false as const };
    expect(resolveSessionSpawnNewActionFailureMessage(refusal, 'details')).toBe(explanation);
});
