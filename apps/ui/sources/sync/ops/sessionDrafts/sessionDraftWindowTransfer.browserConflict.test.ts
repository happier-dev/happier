import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
    (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

import * as records from '@/sync/domains/state/browserRecordStorage';
import { openOtherDraftTab } from './sessionDraftOtherTab.testkit';
import { discardSessionDraftPersistenceWrites, prepareSessionDraftPersistenceStorage } from './sessionDraftPersistenceStorage';
import { flushSessionDraftLocally, getSessionComposerDraftSnapshot, resetSessionDraftRepositoryForTests, writeExistingSessionDraft } from './sessionDraftRepository';
import { prepareSessionDraftWindowTransfer, resumeSessionDraftWindowPresentation } from './sessionDraftWindowTransfer';

const scope = { serverId: 'home', accountId: 'account' };
const moved = { ...scope, sessionId: 'moved' };
const text = (sessionId: string) => getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId })?.composer.text.value;

/** Another tab stored a newer draft of `sessionId`; this window then edited its older copy. */
async function conflictOn(sessionId: string) {
    await prepareSessionDraftPersistenceStorage();
    writeExistingSessionDraft({ scope, sessionId: 'moved', patch: { text: 'Moved before' } });
    writeExistingSessionDraft({ scope, sessionId: 'other', patch: { text: 'Other before' } });
    await flushSessionDraftLocally({ scope });
    const otherTab = await openOtherDraftTab();
    otherTab.writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Newer text of the other tab' } });
    await otherTab.flushSessionDraftLocally({ scope });
    writeExistingSessionDraft({ scope, sessionId, patch: { text: 'My unsaved text' } });
}

afterEach(async () => {
    await discardSessionDraftPersistenceWrites();
    resetSessionDraftRepositoryForTests();
    await records.clearBrowserRecords();
});

describe('Moving a draft to another window with a browser draft conflict', () => {
    it('releases the moved draft once it is saved, whatever another draft of the Account does', async () => {
        await conflictOn('other');
        writeExistingSessionDraft({ scope, sessionId: 'moved', patch: { text: 'Moved text' } });

        await prepareSessionDraftWindowTransfer(moved);

        const nextWindow = await openOtherDraftTab();
        expect(nextWindow.getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId: 'moved' })?.composer.text.value).toBe('Moved text');
        expect(text('other')).toBe('My unsaved text');
    });

    it('takes the draft back with the text the other window left, and keeps the unsaved text of the conflicting draft', async () => {
        await conflictOn('other');
        const previousWindow = await openOtherDraftTab();
        previousWindow.writeExistingSessionDraft({ scope, sessionId: 'moved', patch: { text: 'Typed in the other window' } });
        await previousWindow.flushSessionDraftLocally({ scope });

        const release = await resumeSessionDraftWindowPresentation(moved);
        release();

        expect(text('moved')).toBe('Typed in the other window');
        expect(text('other')).toBe('My unsaved text');
    });

    it('still refuses both ways when the moved draft itself is the one that could not be saved', async () => {
        await conflictOn('moved');
        await expect(prepareSessionDraftWindowTransfer(moved)).rejects.toThrow('changed in another tab');
        await expect(resumeSessionDraftWindowPresentation(moved)).rejects.toThrow('changed in another tab');
        expect(text('moved')).toBe('My unsaved text');
    });
});
