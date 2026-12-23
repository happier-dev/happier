import { describe, expect, it } from 'vitest';

import { t } from '@/text';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import { sessionDisplayTitle } from './sessionDisplayTitle';
import { getSessionName, resolveLockedSessionTitle } from './sessionUtils';

describe('resolveLockedSessionTitle', () => {
    it('keeps a safe cached title while encrypted access is still pending', () => {
        // Encryption pending is not a reason to forget a name this device already holds.
        for (const encryptedContentAvailability of ['encrypted_access_pending', undefined] as const) {
            const session = createSessionFixture({ encryptionMode: 'e2ee', encryptedContentAvailability, metadata: null });
            expect(resolveLockedSessionTitle(session, 'Refactor the payments importer'))
                .toBe('Refactor the payments importer');
        }
    });

    it('names an encrypted Session instead of reporting it as unknown', () => {
        // Use the display owner's actual fallback, not a runtime-status label.
        const unnamedSession = createSessionFixture({
            encryptionMode: 'e2ee',
            encryptedContentAvailability: 'encrypted_access_pending',
            metadata: null,
        });
        expect(resolveLockedSessionTitle(unnamedSession, getSessionName(unnamedSession)))
            .toBe(t('session.access.lockedTitleFallback'));
        expect(resolveLockedSessionTitle(unnamedSession, '   ')).toBe(t('session.access.lockedTitleFallback'));
        expect(resolveLockedSessionTitle(unnamedSession, '')).toBe(t('session.access.lockedTitleFallback'));
    });

    it('calls a Session nobody has read yet a Session, not an encrypted one', () => {
        const unread = createSessionFixture({ encryptionMode: 'e2ee', encryptedContentAvailability: undefined, metadata: null });
        expect(resolveLockedSessionTitle(unread, getSessionName(unread))).toBe(t('message.provenanceSession'));
        expect(sessionDisplayTitle(unread)).toBe(t('message.provenanceSession'));
    });
});
