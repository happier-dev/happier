import { afterEach, expect, it, vi } from 'vitest';
import { TaskAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';

import { act, renderHook } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { t } from '@/text';
import { usePluginUiPeopleDirectory } from './usePluginUiPeopleDirectory';

// Vitest substitutes Metro's lazy loader. The mounted Actions run normally.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

let fixture: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await fixture?.dispose(); fixture = undefined; });

it('says at a person that the Task it was shared with can’t be opened, as it stands at each opening', async () => {
    const me = 'artifact-account';
    let shared = false;
    const readiness = { readyCount: 0, pendingCount: 0, unavailableCounts: { plain_account: 1, encryption_setup_required: 0, encryption_inconsistent: 0 } };
    const store = fixture = await createPlainArtifactHomeFixture('https://people-directory.test', { serverFeatures: createRootLayoutFeaturesResponse(), handleRequest: async path => {
        const { pathname } = new URL(path, 'https://people-directory.test');
        if (pathname === `/v1/tasks/${me}/task-7/grants`) return Response.json(TaskAccessGrantsListResponseV1Schema.parse({
            ownerAccountId: me, taskId: 'task-7', access: 'owner', grants: shared ? [
                { principal: { kind: 'account', accountId: me }, accessLevel: 'edit', createdByAccountId: me, createdAt: 1, display: { name: null }, readiness }] : [] }));
        return null;
    } });
    const scope = { serverId: store.home.id, accountId: me };
    const hook = await renderHook(({ opened }: { opened: number }) => usePluginUiPeopleDirectory({ scope, enabled: true,
        task: { taskId: 'task-7', ownerAccountId: me, opened } }), { initialProps: { opened: 0 } });
    const reads = () => store.requests.filter(request => request.path.endsWith('/grants')).length;
    const note = () => hook.getCurrent().people.find(person => person.accountId === me)?.note;
    expect(reads()).toBe(0);
    await hook.rerender({ opened: 1 });
    await waitForHomeGovernance(() => expect(reads()).toBe(1));
    expect(note()).toBeUndefined();
    shared = true;
    await act(async () => { await hook.rerender({ opened: 2 }); });
    await waitForHomeGovernance(() => expect(note()).toBe(t('shareSheet.tasks.readiness.homeManaged')));
    expect(reads()).toBe(2);
    await hook.unmount();
});
