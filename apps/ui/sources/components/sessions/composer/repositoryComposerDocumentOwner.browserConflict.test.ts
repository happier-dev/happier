import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessionDraftPrivatePayloadV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
    (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

import * as records from '@/sync/domains/state/browserRecordStorage';
import { createSessionDraftPersistenceStorage, discardSessionDraftPersistenceWrites, prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { createSessionDraftRepository, flushSessionDraftLocally, getSessionDraftSnapshot, resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { createRepositoryComposerDocumentOwner } from './repositoryComposerDocumentOwner';
import { submitComposerSnapshot } from './composerSubmissionCoordinator';
import { createDeferred } from '@/dev/testkit';

const scope = { serverId: 'composer-conflict-home', accountId: 'composer-conflict-account' };
const ref = { kind: 'session', sessionId: 'conflicted-send' } as const;

afterEach(async () => {
    await discardSessionDraftPersistenceWrites();
    resetSessionDraftRepositoryForTests();
    await records.clearBrowserRecords();
});

describe('accepted composer handoff with a browser draft conflict', () => {
    it('can recover the same text and input identity when a page closes before Home accepts Send', async () => {
        const transaction = createDeferred<void>();
        const stored = new Map<string, string>();
        const makeStorage = () => createSessionDraftPersistenceStorage({
            legacy: { getAllKeys: () => [], getString: () => undefined, delete: () => {} },
            records: {
                list: async () => new Map(stored),
                read: async (key) => stored.get(key),
                updateMany: async (keys, update) => {
                    await transaction.promise;
                    const { values, result } = update(new Map(keys.map(key => [key, stored.get(key)])));
                    for (const [key, value] of values) {
                        if (value === undefined) stored.delete(key);
                        else stored.set(key, value);
                    }
                    return result;
                },
            },
        });
        const cipher = {
            seal: async (address: Parameters<typeof createSessionDraftPrivatePayloadV2>[0],
                document: Parameters<typeof createSessionDraftPrivatePayloadV2>[1]) => ({
                t: 'plain' as const, v: createSessionDraftPrivatePayloadV2(address, document),
            }),
            open: async () => null,
        };
        const repository = createSessionDraftRepository({ storage: makeStorage(), cipher, syncEnabled: false });
        await repository.prepareLocalSessionDraftScope(scope);
        const text = 'message after access was restored';
        const localId = 'original-send';
        repository.writeExistingSessionDraft({ scope, sessionId: ref.sessionId, patch: { text } });
        const currentness = repository.captureSessionDraftCurrentness({
            scope, address: ref, fieldIds: ['composer.text', 'composer.mentions', 'composer.attachments'],
        });
        let saved: Promise<void> | undefined;
        const admit = vi.fn(async () => {
            // Send has left before this device's storage answers.
            transaction.resolve();
            await saved;
            const reopened = createSessionDraftRepository({ storage: makeStorage(), cipher, syncEnabled: false });
            await reopened.prepareLocalSessionDraftScope(scope);
            const abandoned = reopened.takeAbandonedSubmittedComposerDrafts({ scope, address: ref });
            expect(abandoned).toEqual([{ currentness, localId }]);
            expect(reopened.restoreSubmittedComposerDraft({ scope, address: ref, currentness: abandoned[0]!.currentness })).toBe(true);
            expect(reopened.getSessionComposerDraftSnapshot(scope, ref)?.composer.text.value).toBe(text);
            return { status: 'rejected', reason: { type: 'rejected', errorCode: 'session_input_machine_binding_unavailable',
                callerSurface: 'session_composer', destination: 'sessionAgent' } } as const;
        });
        const submission = submitComposerSnapshot({
            snapshot: {
                ref, revision: 1, text, references: [], attachments: [], layout: 'wrap',
                capabilities: { text: true, references: true, attachments: true, submit: true },
                state: { focused: true, editable: true, submittable: true, submitting: false, running: false },
            },
            route: { kind: 'session', ref, admit },
            submitted: {
                hold: () => {
                    repository.holdSubmittedComposerDraft({ scope, address: ref, currentness, localId });
                    saved = repository.flushSessionDraftLocally({ scope, address: ref });
                },
                restore: () => { repository.restoreSubmittedComposerDraft({ scope, address: ref, currentness }); },
            },
            clearAcceptedSnapshot: () => false,
        });
        await expect(submission).resolves.toMatchObject({
            status: 'rejected', reason: { errorCode: 'session_input_machine_binding_unavailable' },
        });
        expect(admit).toHaveBeenCalledOnce();
        expect(repository.getSessionComposerDraftSnapshot(scope, ref)?.composer.text.value).toBe(text);
    });

    it('settles accepted text without leaking the failed draft flush or discarding the other tab', async () => {
        await prepareSessionDraftPersistenceStorage();
        const owner = createRepositoryComposerDocumentOwner({ scope, ref });
        owner.replaceDocument({ text: 'shared baseline', structuredInputMentions: [], composerAttachments: [] });
        await flushSessionDraftLocally({ scope });

        const otherStorage = createSessionDraftPersistenceStorage({
            legacy: { getAllKeys: () => [], getString: () => undefined, delete: () => {} },
            records: { list: () => records.listBrowserRecords('session-drafts-repository-v1:'),
                read: records.readBrowserRecord, updateMany: records.updateBrowserRecords },
        });
        await otherStorage.prepare();
        const otherTab = createSessionDraftRepository({ storage: otherStorage, syncEnabled: false, cipher: {
            seal: async (address, document) => ({ t: 'plain', v: createSessionDraftPrivatePayloadV2(address, document) }),
            open: async (_address, content) => content.t === 'plain' ? content.v.document : null,
        } });
        otherTab.getSessionDraftSnapshot(scope, ref);
        otherTab.writeExistingSessionDraft({ scope, sessionId: ref.sessionId, patch: { text: 'saved by the other tab' } });
        await otherTab.flushSessionDraftLocally({ scope });

        owner.replaceDocument({ text: 'the message being sent', structuredInputMentions: [], composerAttachments: [] });
        await expect(flushSessionDraftLocally({ scope })).rejects.toThrow();
        expect(owner.read().document.text).toBe('the message being sent');
        const accepted = owner.captureCurrentness();

        // Ordinary Send calls this only after the message handoff has been accepted.
        // Vitest also fails this case if its asynchronous persistence escapes unhandled.
        expect(owner.clearAccepted(accepted)).toMatchObject({ changed: true });
        expect(owner.read().document.text).toBe('');
        await vi.waitFor(() => expect(getSessionDraftSnapshot(scope, ref)?.status).toBe('error'));
        await new Promise(resolve => setTimeout(resolve, 0));
        const stored = [...(await records.listBrowserRecords('session-drafts-repository-v1:')).values()];
        expect(stored).toHaveLength(1);
        expect(stored[0]).toContain('saved by the other tab');
        expect(stored[0]).not.toContain('the message being sent');
    });
});
