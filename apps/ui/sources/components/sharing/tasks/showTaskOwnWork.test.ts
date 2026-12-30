import { afterEach, expect, it, vi } from 'vitest';
import { TaskResourceV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { Modal } from '@/modal';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { showTaskOwnWork } from './showTaskOwnWork';

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: navigation }).module;
});
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// Vitest substitutes Metro's lazy loader. The mounted Actions run normally.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

let fixture: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await fixture?.dispose(); fixture = undefined; retirePresentationNotice(); vi.clearAllMocks(); });

/** The Home's HTTP is the replaced boundary; `offline` refuses every Discussion request. */
async function openHome(offline: { current: boolean }) {
    const writes: string[] = [];
    const anchors: unknown[] = [];
    fixture = await createPlainArtifactHomeFixture('https://own-work.test', { serverFeatures: createRootLayoutFeaturesResponse(), handleRequest: async (path, init) => {
        const url = new URL(path, 'https://own-work.test');
        if (url.pathname === '/v1/tasks/sarah/task-7') return Response.json(TaskResourceV1Schema.parse({ ownerAccountId: 'sarah', taskId: 'task-7',
            access: 'edit', encryptionMode: 'plain', encryptedDataKey: null, version: 1,
            content: { t: 'plain', v: { id: 'task-7', title: 'Checkout figures', done: false, createdAt: 1, updatedAt: 1, owner: 'artifact-account' } } }));
        if (!url.pathname.startsWith('/v1/discussions')) return null;
        if (offline.current) return Response.json({ error: 'discussion_archived' }, { status: 409 });
        if ((init?.method ?? 'GET') === 'GET') {
            anchors.push(JSON.parse(url.searchParams.get('anchorTask') ?? 'null'));
            return Response.json({ discussions: [], nextCursor: null });
        }
        writes.push(String(init?.body));
        return Response.json({ error: 'discussion_archived' }, { status: 409 });
    } });
    return { writes, anchors, scope: { serverId: fixture.home.id, accountId: 'artifact-account' } };
}

const task = (scope: { serverId: string; accountId: string }) => ({ title: 'Checkout figures',
    notes: 'Completion fell last week.', taskRef: { taskId: 'task-7', ownerAccountId: 'sarah', scope } });
const composer = () => navigation.push.mock.calls.map(([href]) => href);

it('opens a fresh private composer with the Task’s words as plain text, and posts nothing without a note', async () => {
    const home = await openHome({ current: false });
    vi.mocked(Modal.prompt).mockResolvedValueOnce('  ');
    await showTaskOwnWork(task(home.scope));
    expect(composer()).toEqual([{ pathname: '/new', params: { draftId: expect.any(String), draftServerId: home.scope.serverId, draftAccountId: home.scope.accountId } }]);
    const { draftId } = composer()[0].params;
    const draft = readNewSessionDraftFromRepository({ scope: home.scope, draftId });
    expect(draft).toMatchObject({ input: 'Checkout figures\n\nCompletion fell last week.' });
    // Words only: nothing in the draft leads back to the Task.
    expect(JSON.stringify(draft)).not.toContain('task-7');
    // Asked again, an unsent draft stays as it is and a new one opens.
    vi.mocked(Modal.prompt).mockResolvedValueOnce('');
    await showTaskOwnWork({ ...task(home.scope), notes: undefined });
    expect(composer()[1].params.draftId).not.toBe(draftId);
    expect(readNewSessionDraftFromRepository({ scope: home.scope, draftId: composer()[1].params.draftId })).toMatchObject({ input: 'Checkout figures' });
    expect(readNewSessionDraftFromRepository({ scope: home.scope, draftId })).toEqual(draft);
    expect(home.anchors).toEqual([]);
    expect(home.writes).toEqual([]);
});

it('stays on the Task when the person cancels', async () => {
    const home = await openHome({ current: false });
    vi.mocked(Modal.prompt).mockResolvedValueOnce(null);
    await showTaskOwnWork(task(home.scope));
    expect(composer()).toEqual([]);
});

it('opens the composer although the note isn’t posted, keeps its words, and sends the same note again', async () => {
    const offline = { current: true };
    const home = await openHome(offline);
    vi.mocked(Modal.prompt).mockResolvedValueOnce('I check the figures first');
    await showTaskOwnWork(task(home.scope));
    expect(composer()).toHaveLength(1);
    expect(readPresentationNotice()).toMatchObject({ sticky: true, message: expect.stringContaining('I check the figures first') });

    offline.current = false;
    readPresentationNotice()!.action!.run();
    await vi.waitFor(() => expect(home.writes).toHaveLength(1));
    expect(home.anchors).toContainEqual({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-7', 'sarah') });
    expect(home.writes[0]).toContain('I check the figures first');
    expect(composer()).toHaveLength(1);
});
