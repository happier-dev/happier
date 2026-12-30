import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SESSION_DRAFT_ROUTE_MUTATE } from '@happier-dev/protocol/drafts/sessionDrafts';
import {
    SESSION_DRAFT_V2_ROUTE_MUTATE,
    SESSION_DRAFT_V2_ROUTE_READ,
    SessionDraftMutateRequestV2Schema,
    type SessionDraftMutateRequestV2,
    type SessionDraftRecordV2,
} from '@happier-dev/protocol/drafts/sessionDraftsV2';

import { readPresentationNotices, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { createSessionDraftAccountStorageFixture } from '@/dev/testkit/fixtures/sessionDraftFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createApiSessionDraftsTransport } from '@/sync/api/account/apiSessionDrafts';
import { createSessionDraftCipher } from '@/sync/encryption/sessionDraftEncryption';
import {
    configureSessionDraftRepository, flushSessionDraft, getSessionDraftSnapshot, materializeExactSessionDraft,
    resetSessionDraftRepositoryForTests, writeExistingSessionDraft,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';

import { deleteExistingSessionDraft } from './deleteExistingSessionDraft';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));

const question = vi.hoisted(() => ({ answer: false, asked: 0 }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { confirm: async () => { question.asked += 1; return question.answer; } },
}).module);

const scope = { serverId: 'draft-home', accountId: 'draft-account' };
const sessionId = 'session-1';
const address = { kind: 'session', sessionId } as const;
const draftText = () => {
    const document = getSessionDraftSnapshot(scope, address)?.document;
    return document && 'composer' in document ? document.composer.text.value : null;
};

function startHome(onMutation: (mutation: SessionDraftMutateRequestV2, apply: () => Response) => Promise<Response>) {
    let home: SessionDraftRecordV2 | undefined;
    const cipher = createSessionDraftCipher({
        accountStorage: createSessionDraftAccountStorageFixture('plain'),
        getSessionContext: () => ({ mode: 'plain' }),
        randomBytes: (length) => new Uint8Array(length),
    });
    const transport = createApiSessionDraftsTransport({ request: async (route, init) => {
        if (route === SESSION_DRAFT_V2_ROUTE_READ) {
            return Response.json(home ? { status: home.content ? 'present' : 'deleted', record: home } : { status: 'absent' });
        }
        if (route !== SESSION_DRAFT_ROUTE_MUTATE && route !== SESSION_DRAFT_V2_ROUTE_MUTATE) {
            throw new Error(`Unexpected Home request: ${route}`);
        }
        const mutation = SessionDraftMutateRequestV2Schema.parse(JSON.parse(String(init?.body)));
        return onMutation(mutation, () => {
            if (mutation.expectedRevision !== (home?.revision ?? 'absent')) {
                return Response.json({ status: 'conflict', current: home ?? { status: 'absent' } });
            }
            const revision = (home?.revision ?? -1) + 1;
            home = { address: mutation.address, revision, createdAt: 1, updatedAt: revision + 1, content: mutation.content };
            return Response.json({ status: 'updated', record: home });
        });
    } });
    configureSessionDraftRepository({ scope, transport, cipher, syncEnabled: true });
    return {
        read: () => home,
        readDocument: async () => home?.content ? cipher.open(address, home.content) : null,
        deleteFromAnotherDevice: () => {
            if (!home?.content) throw new Error('Expected a saved draft');
            home = { ...home, revision: home.revision + 1, updatedAt: home.updatedAt + 1, content: null };
        },
    };
}

describe('deleting what is written for a Session', () => {
    beforeEach(() => {
        resetSessionDraftRepositoryForTests();
        configureSessionDraftRepository({ syncEnabled: false });
        retirePresentationNotice();
        question.answer = false;
        question.asked = 0;
    });

    it('deletes a text draft at once, and Undo puts the words back below newer ones', async () => {
        writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Fix the flaky release test' } });

        await deleteExistingSessionDraft({ scope, sessionId });

        expect(question.asked).toBe(0);
        expect(draftText()).toBeFalsy();
        writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Typed since' } });
        readPresentationNotices().find((notice) => notice.undo)?.undo?.run();
        expect(draftText()).toMatch(/^Typed since\s+Fix the flaky release test$/);
    });

    it.each(['text', 'file', 'file with Home wake', 'no edit', 'an edit reverted before the reply'] as const)('settles a delayed Home deletion with %s in the composer', async (edit) => {
        const deletionCommitted = createDeferred<void>();
        const releaseDeletion = createDeferred<void>();
        const home = startHome(async (mutation, apply) => {
            const response = apply();
            if (mutation.content === null) {
                deletionCommitted.resolve();
                await releaseDeletion.promise;
            }
            return response;
        });

        const originalText = 'Words already saved';
        const attachment = { id: 'new-file' };
        writeExistingSessionDraft({ scope, sessionId, patch: { text: originalText } });
        expect(await flushSessionDraft({ scope, address })).toEqual({ status: 'clean' });

        const deletion = deleteExistingSessionDraft({ scope, sessionId });
        await deletionCommitted.promise;
        if (edit === 'text') writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Typed while deleting' } });
        if (edit === 'an edit reverted before the reply') {
            writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Typed while deleting' } });
            writeExistingSessionDraft({ scope, sessionId, patch: { text: originalText } });
        }
        const addedFile = edit === 'file' || edit === 'file with Home wake';
        if (addedFile) writeExistingSessionDraft({ scope, sessionId, patch: { attachments: [attachment] } });
        const wake = edit === 'file with Home wake' ? materializeExactSessionDraft(scope, address, home.read()?.revision) : undefined;
        if (wake) await new Promise<void>((resolve) => setImmediate(resolve));
        releaseDeletion.resolve();
        await deletion;
        await wake;

        expect(question.asked).toBe(0);
        const undo = readPresentationNotices().find((notice) => notice.undo)?.undo;
        if (edit === 'no edit' || edit === 'an edit reverted before the reply') {
            expect(draftText()).toBeFalsy();
            expect(home.read()?.content).toBeNull();
            expect(undo).toBeDefined();
            undo?.run();
        } else {
            expect.soft(undo).toBeUndefined();
        }

        const expected = {
            text: { value: edit === 'text' ? 'Typed while deleting' : originalText },
            attachments: { value: addedFile ? [attachment] : [] },
        };
        expect.soft(getSessionDraftSnapshot(scope, address)?.document).toMatchObject({ composer: expected });
        expect(await flushSessionDraft({ scope, address })).toEqual({ status: 'clean' });
        expect(await home.readDocument()).toMatchObject({ composer: expected });
    });

    it('keeps words typed after Delete while an ordinary save is still in flight', async () => {
        const saveReachedHome = createDeferred<void>();
        const releaseSave = createDeferred<void>();
        const home = startHome(async (_mutation, apply) => {
            const response = apply();
            saveReachedHome.resolve();
            await releaseSave.promise;
            return response;
        });
        writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Old draft' } });
        const save = flushSessionDraft({ scope, address });
        await saveReachedHome.promise;

        const deletion = deleteExistingSessionDraft({ scope, sessionId });
        await new Promise<void>((resolve) => setImmediate(resolve));
        const text = 'Old draft with words typed after Delete';
        writeExistingSessionDraft({ scope, sessionId, patch: { text } });
        const saveNewer = flushSessionDraft({ scope, address });
        releaseSave.resolve();
        await Promise.all([save, deletion, saveNewer]);

        expect.soft(draftText()).toBe(text);
        expect.soft(readPresentationNotices()).toEqual([]);
        expect(await home.readDocument()).toMatchObject({ composer: { text: { value: text } } });
    });

    it.each(['request failed before reaching Home', 'reply lost after Home deleted'] as const)(
        'preserves the save requested while deleting when the %s',
        async (failure) => {
            const deletionSent = createDeferred<void>();
            const releaseDeletion = createDeferred<void>();
            const home = startHome(async (mutation, apply) => {
                if (mutation.content !== null) return apply();
                if (failure === 'reply lost after Home deleted') apply();
                deletionSent.resolve();
                await releaseDeletion.promise;
                throw new TypeError('Failed to fetch');
            });
            writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Old draft' } });
            await flushSessionDraft({ scope, address });

            const deletion = expect(deleteExistingSessionDraft({ scope, sessionId })).rejects.toMatchObject({ code: 'network_error' });
            await deletionSent.promise;
            const text = 'Words typed during failed deletion';
            writeExistingSessionDraft({ scope, sessionId, patch: { text } });
            const save = flushSessionDraft({ scope, address }).catch((error: unknown) => error);
            releaseDeletion.resolve();
            await Promise.all([deletion, save]);

            expect.soft(draftText()).toBe(text);
            expect.soft(readPresentationNotices()).toEqual([]);
            const snapshot = getSessionDraftSnapshot(scope, address);
            if (failure === 'reply lost after Home deleted' && snapshot?.status === 'conflict') {
                expect(snapshot.conflict).toBeTruthy();
            } else {
                expect(await home.readDocument()).toMatchObject({ composer: { text: { value: text } } });
            }
        },
    );

    it('keeps a file added while another device’s deletion conflicts with this one', async () => {
        const conflictReachedHome = createDeferred<void>();
        const releaseConflict = createDeferred<void>();
        const home = startHome(async (mutation, apply) => {
            const response = apply();
            if (mutation.content === null) {
                conflictReachedHome.resolve();
                await releaseConflict.promise;
            }
            return response;
        });
        writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Old draft' } });
        await flushSessionDraft({ scope, address });
        home.deleteFromAnotherDevice();

        const deletion = deleteExistingSessionDraft({ scope, sessionId });
        await conflictReachedHome.promise;
        const file = { id: 'new-file' };
        writeExistingSessionDraft({ scope, sessionId, patch: { attachments: [file] } });
        const save = flushSessionDraft({ scope, address });
        releaseConflict.resolve();
        await Promise.all([deletion, save]);

        const expected = { composer: { attachments: { value: [file] } } };
        const snapshot = getSessionDraftSnapshot(scope, address);
        expect(snapshot?.document).toMatchObject(expected);
        expect(readPresentationNotices()).toEqual([]);
        if (snapshot?.status === 'conflict') expect(snapshot.conflict).toBeTruthy();
        else expect(await home.readDocument()).toMatchObject(expected);
    });

    it.each([
        ['a chosen recipient', { recipient: { mode: 'manual', recipient: { kind: 'execution_run', runId: 'run-1' } } }],
        ['a plan to continue with another Agent', { agentContinuation: { agentId: 'codex' } }],
    ])('asks first when the draft also holds %s, which Undo cannot bring back', async (_name, routing) => {
        writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Look at this', routing } });

        await deleteExistingSessionDraft({ scope, sessionId });
        expect(question.asked).toBe(1);
        expect(draftText()).toBe('Look at this');

        question.answer = true;
        await deleteExistingSessionDraft({ scope, sessionId });
        expect(draftText()).toBeFalsy();
        expect(readPresentationNotices()).toEqual([]);
    });
});
