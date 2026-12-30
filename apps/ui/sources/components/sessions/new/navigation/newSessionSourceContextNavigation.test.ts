import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { openNewSessionSourceContextNavigation } from './newSessionSourceContextNavigation';
import { readSessionAttachmentDrafts, resolveSessionAttachmentDraftScope, writeSessionAttachmentDrafts } from '@/components/sessions/attachments/sessionAttachmentDraftStore';
import { readNewSessionAttachmentDrafts } from '@/components/sessions/new/attachments/newSessionAttachmentDraftStore';
import { resolveNewSessionDraftAttachmentFlowId } from '@/components/sessions/new/attachments/newSessionDraftAttachmentFlowId';
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries({ ...homes, request: createSessionReadBatchFetchBoundary(homes.request) });
let scope = { serverId: '', accountId: 'account-a' };
beforeEach(async () => {
    await homes.reset();
    scope = { serverId: await homes.addHome({ name: 'Authoring', serverUrl: 'https://continuation.test', accountId: 'account-a', currentAccount: true }), accountId: 'account-a' };
    publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://continuation.test', generation: 1 });
    storage.getState().activateProfileScope(scope);
});
afterEach(async () => { resetSessionDraftRepositoryForTests(); publishAppliedActiveServerRuntimeAvailability(false); await homes.reset(); });
describe('openNewSessionSourceContextNavigation', () => {
    it('opens the admitted editable continuation with restored text and exact replay cutoff', async () => {
        const session = createSessionFixture({ id: 'source-session', serverId: scope.serverId,
            metadata: { path: '/repo', host: 'dev', machineId: 'machine-a', flavor: 'codex' } });
        storage.getState().applySessions([session]);
        const navigate = vi.fn();
        const outcome = await openNewSessionSourceContextNavigation({ sourceSessionId: session.id,
            forkPoint: { type: 'latest' }, serverId: scope.serverId,
            createDraftId: () => 'continuation-draft', restoredDraftText: 'Continue from this edited message',
            openMachinePicker: true, navigateToNewSession: navigate });
        expect(outcome.kind).toBe('opened');
        const route = navigate.mock.calls[0]![0];
        expect(route.params).toMatchObject({ draftId: 'continuation-draft', draftServerId: scope.serverId, draftAccountId: scope.accountId,
            openMachinePicker: '1' });
        expect(readNewSessionDraftFromRepository({ scope, draftId: route.params.draftId }))
            .toMatchObject({ input: 'Continue from this edited message', selectedMachineId: 'machine-a' });
        // Fork and other source-context entries do not move "allow for this Session" rows.
        expect(readNewSessionDraftFromRepository({ scope, draftId: route.params.draftId })?.continuedSession).toEqual({ sourceContext: {
            v: 1, kind: 'session_replay', sourceSessionId: session.id, forkPoint: { type: 'latest' },
        } });
    });
    it('marks only Continue after a failed resume, so its Session approval rows move to the child', async () => {
        const session = createSessionFixture({ id: 'continued-session', serverId: scope.serverId,
            metadata: { path: '/repo', host: 'dev', machineId: 'machine-a', flavor: 'codex' } });
        storage.getState().applySessions([session]);
        // Continue reads the Session from its Home, which may have moved it to another computer.
        homes.answer(scope.serverId, `GET /v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
        const navigate = vi.fn();
        expect((await openNewSessionSourceContextNavigation({ sourceSessionId: session.id, forkPoint: { type: 'latest' },
            serverId: scope.serverId, createDraftId: () => 'continue-draft', continuation: true, navigateToNewSession: navigate })).kind)
            .toBe('opened');
        expect(readNewSessionDraftFromRepository({ scope, draftId: navigate.mock.calls[0]![0].params.draftId })?.continuedSession)
            .toEqual({ sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: session.id, forkPoint: { type: 'latest' }, continuation: true } });
    });
    it('goes back to the unsent draft that already continues this Session, with the messages it took over', async () => {
        const session = createSessionFixture({ id: 'continued-twice', serverId: scope.serverId,
            metadata: { path: '/repo', host: 'dev', machineId: 'machine-a', flavor: 'codex' } });
        storage.getState().applySessions([session]);
        homes.answer(scope.serverId, `GET /v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
        const open = async (draftId: string, waiting: readonly string[], restoredDraftText?: string) => {
            const navigate = vi.fn();
            await openNewSessionSourceContextNavigation({ sourceSessionId: session.id, forkPoint: { type: 'latest' }, serverId: scope.serverId,
                createDraftId: () => draftId, continuation: true, restoredDraftText, navigateToNewSession: navigate, waitingMessages: { someStay: false,
                    document: { text: waiting.join('\n\n'), structuredInputMentions: [], composerAttachments: [] },
                    messages: waiting.map(text => ({ localId: text, text })) } });
            return navigate.mock.calls[0]![0].params.draftId;
        };
        expect(await open('first-press', ['one', 'two'], 'refused Send')).toBe('first-press');
        const held = () => readNewSessionDraftFromRepository({ scope, draftId: 'first-press' });
        expect(held()).toMatchObject({ input: 'one\n\ntwo\n\nrefused Send', continuedSession: { waiting: { someStay: false, messages: [{ localId: 'one' }, { localId: 'two' }] } } });
        // "one" already left the old Session, whose queue no longer names it.
        expect(await open('second-press', ['two'], 'another refused Send')).toBe('first-press');
        expect(held()).toMatchObject({ input: 'one\n\ntwo\n\nrefused Send', continuedSession: { waiting: { someStay: false } } });
        // One that came since isn't in the draft, and the form says so.
        expect(await open('third-press', ['two', 'three'])).toBe('first-press');
        expect(held()).toMatchObject({ input: 'one\n\ntwo\n\nrefused Send', continuedSession: { waiting: { someStay: true, messages: [{ localId: 'one' }, { localId: 'two' }] } } });
    });
    it('takes the draft\'s files along unsent, and only when the draft itself is taken along', async () => {
        const session = createSessionFixture({ id: 'session-with-files', serverId: scope.serverId,
            metadata: { path: '/repo', host: 'dev', machineId: 'machine-a', flavor: 'codex' } });
        storage.getState().applySessions([session]);
        const source = { kind: 'memory' as const, name: 'notes.txt', mimeType: 'text/plain', bytes: new Uint8Array([1, 2]) };
        const oldDraft = resolveSessionAttachmentDraftScope({ ...scope, sessionId: session.id });
        // The file was already uploaded for the old Session, whose computer the new one may not use.
        writeSessionAttachmentDrafts(oldDraft, [{ id: 'file-1', source, status: 'uploaded', uploadedPath: '/repo/.happier/notes.txt' }]);
        const filesAtNavigation: unknown[] = [];
        const open = (draftId: string, withDraftFiles?: true) => openNewSessionSourceContextNavigation({ sourceSessionId: session.id,
            forkPoint: { type: 'latest' }, serverId: scope.serverId, createDraftId: () => draftId, restoredDraftText: 'Read notes.txt', withDraftFiles,
            navigateToNewSession: () => filesAtNavigation.push(readNewSessionAttachmentDrafts(resolveNewSessionDraftAttachmentFlowId(draftId), scope)) });
        await open('draft-with-files', true);
        await open('fork-draft');
        expect(filesAtNavigation).toEqual([[{ id: 'file-1', source, status: 'pending' }], []]);
        expect(readSessionAttachmentDrafts(oldDraft)).toEqual([expect.objectContaining({ id: 'file-1', source })]);
    });
    it('refuses a retired source Account without opening a draft', async () => {
        const navigate = vi.fn();
        expect(await openNewSessionSourceContextNavigation({ sourceSessionId: 'source-session',
            forkPoint: { type: 'latest' }, serverId: scope.serverId,
            accountLifetime: { scope, isCurrent: () => false, onRetire: () => ({ dispose() {} }) }, navigateToNewSession: navigate }))
            .toEqual({ kind: 'stale', reason: 'host_retired' });
        expect(navigate).not.toHaveBeenCalled();
    });
});
