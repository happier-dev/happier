import { afterEach, expect, it } from 'vitest';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { getErrorMessage } from '@/utils/errors/getErrorMessage';
import { SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { createNotAuthenticatedError } from './authErrors';

afterEach(() => { setPreferredLanguageFromSettings('en'); });

it('says a signed-out Home and an unread Session in the person’s language', async () => {
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const signedOut = t('session.accountSignedOut.detail');
    expect(getErrorMessage(createNotAuthenticatedError(401))).toBe(signedOut);
    expect(getErrorMessage(new SessionSnapshotReadError('unauthorized'))).toBe(signedOut);
    expect(getErrorMessage(new SessionSnapshotReadError('unavailable', 503)))
        .toBe('Diese Unterhaltung konnte nicht geladen werden');
});
