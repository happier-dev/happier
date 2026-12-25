import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionSystemRecordStoredSchema } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';

import { renderHook } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { useSessionBoardItemTabPresentations } = await import('@/components/sessions/board/useSessionBoardItemTitles');
const { createActionConfirmationPresenter } = await import('./actionConfirmationPresenter');
const { Modal } = await import('@/modal');
const { t } = await import('@/text');

const sessionId = 'board-delete';
const revision = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';

describe('confirming the deletion of a Board item', () => {
    beforeEach(async () => { await homes.reset(); vi.mocked(Modal.confirm).mockClear(); vi.mocked(Modal.show).mockClear(); });
    afterEach(async () => { await homes.reset(); });

    it('names the item by its title and never shows its id', async () => {
        const serverId = await homes.addHome({ name: 'Board', serverUrl: 'https://board-delete.example.test', accountId: 'alice' });
        homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId, serverId })) });
        homes.answer(serverId, `/v2/sessions/${sessionId}/system-records/record?owner=host&namespace=surface&kind=item.v1&localId=note-1`, { body: { record:
            SessionSystemRecordStoredSchema.parse({ id: 'note-1', revision, address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: 'note-1' },
                content: { t: 'plain', v: { v: 1, destination: 'board', title: 'Support answers', frame: 'card', height: { mode: 'auto', fallback: 'regular' },
                    source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: 'Say sorry.' } } } } },
                createdAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z' }) } });
        const addresses = [{ serverId, sessionId, itemId: 'note-1', demanded: true }];
        const board = await renderHook(() => useSessionBoardItemTabPresentations(addresses));
        try {
            await waitForHomeGovernance(() => expect(board.getCurrent()[0]?.title).toBe('Support answers'));
            const present = createActionConfirmationPresenter({ serverId, accountId: 'alice', assertCurrent: () => {} } as Parameters<typeof createActionConfirmationPresenter>[0]);
            const input = { sessionId, itemId: 'note-1', expectedItemRevision: revision };
            const confirmed = await present({ actionId: 'session.board.item.remove', input, preview: { summary: 'Remove a Session visual.' },
                context: { surface: 'ui', serverId } } as Parameters<typeof present>[0]);
            expect(confirmed).toBe(true);
            expect(Modal.show).not.toHaveBeenCalled();
            expect(Modal.confirm).toHaveBeenCalledWith(t('artifacts.deleteConfirm', { name: 'Support answers' }), t('approvals.irreversibleNote'),
                expect.objectContaining({ confirmText: t('sessionBoard.item.actions.remove'), destructive: true }));
        } finally { await board.unmount(); }
    });

    it('says that the button comes from another person', async () => {
        const serverId = await homes.addHome({ name: 'Board', serverUrl: 'https://board-press.example.test', accountId: 'alice' });
        const present = createActionConfirmationPresenter({ serverId, accountId: 'alice', assertCurrent: () => {} } as Parameters<typeof createActionConfirmationPresenter>[0]);
        await present({ actionId: 'session.stop', input: { sessionId }, context: { surface: 'ui', serverId, contentFromAnotherPerson: true } } as Parameters<typeof present>[0]);
        expect(vi.mocked(Modal.confirm).mock.calls[0]?.[1]).toContain(t('actionConfirmation.buttonFromAnotherPerson'));
    });
});
