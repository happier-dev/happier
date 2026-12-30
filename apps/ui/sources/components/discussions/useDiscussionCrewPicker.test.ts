import { expect, it, vi } from 'vitest';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { ArtifactReadBatchHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';

import { act, createDeferred, flushHookEffects, renderHook } from '@/dev/testkit';
import { discussionTestCrewId, serveDiscussionCrewHome } from '@/dev/testkit/harness/discussionCrewHomeFixture';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { applyHomeSessionDefaultsProjection } from '@/sync/store/home/governance/homeSessionDefaultsSnapshots';

import { useDiscussionCrewPicker } from './useDiscussionCrewPicker';

it('withholds Crew members while Roles load and refuses only the member whose Role was deleted', async () => {
    let roleReadPending = false;
    const allowRoles = createDeferred<void>();
    const { accountLifetime, httpRequests } = await serveDiscussionCrewHome('picker', async request => {
        if (request.method === 'GET' && (request.path === PROMPT_LIBRARY_ROWS_ROUTE_V1 || request.path === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`)) {
            roleReadPending = true;
            await allowRoles.promise;
        }
    });
    await publishMachineInventoryForTest(accountLifetime.scope, [createMachineFixture({ id: 'my-computer' })]);
    applyHomeSessionDefaultsProjection(accountLifetime.scope, { homeDefaults: null }, true);
    const hook = await renderHook<ReturnType<typeof useDiscussionCrewPicker>, string | null>((crewId) =>
        useDiscussionCrewPicker({ scope: accountLifetime.scope, open: true, crewId }), { initialProps: null });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().crews.map(crew => crew.crewId)).toContain(discussionTestCrewId));
        await hook.rerender(discussionTestCrewId);
        await vi.waitFor(() => expect(roleReadPending).toBe(true));
        await vi.waitFor(() => expect(httpRequests.some(request => {
            if (request.method === 'GET') return request.path === `/v1/artifacts/${discussionTestCrewId}`;
            if (request.method !== 'POST' || request.path !== '/v1/artifacts/read') return false;
            const input = ArtifactReadBatchHttpInputV1Schema.safeParse(request.body);
            return input.success && !('projection' in input.data) && input.data.artifactIds.includes(discussionTestCrewId);
        })).toBe(true));
        await flushHookEffects();
        expect(hook.getCurrent()).toMatchObject({ pending: true, members: [] });

        await act(async () => allowRoles.resolve(undefined));
        await vi.waitFor(() => {
            expect(hook.getCurrent().pending).toBe(false);
            expect(hook.getCurrent().members).toMatchObject([
                { crewRowId: 'build', state: 'ready' },
                { crewRowId: 'assist', state: 'ready', machineId: 'my-computer' },
                { crewRowId: 'deleted-role', state: 'cannotAnswer', reason: 'role_target_unavailable' },
            ]);
        });
    } finally {
        allowRoles.resolve(undefined);
        await hook.unmount();
    }
});
