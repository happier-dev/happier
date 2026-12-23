import { describe, expect, it } from 'vitest';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { installReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';

installReactNativeWebMock();
const { SUPPORTED_LANGUAGE_CODES, preloadTranslations, setPreferredLanguageFromSettings, t } = await import('@/text');
const { resolveSessionSpawnNewActionFailureMessage } = await import('./sessionSpawnFailurePresentation');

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
