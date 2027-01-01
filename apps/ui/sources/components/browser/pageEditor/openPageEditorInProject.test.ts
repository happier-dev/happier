// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAnsweredMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';

const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
const said = vi.hoisted(() => [] as string[]);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: {
    alert: (title: string) => { said.push(title); },
} }).module);

const { useOpenPageEditor } = await import('./openPageEditor');

const scope = { serverId: 'home', accountId: 'person' };
let home: Awaited<ReturnType<typeof activateStorageAccountScope>> | undefined;

afterEach(async () => {
    await standardCleanup();
    home?.dispose();
    said.length = 0;
});

it('names the computer that is offline when the Project is only there', async () => {
    home = await activateStorageAccountScope(scope);
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [
        { id: 'site', serverId: scope.serverId, machineId: 'studio', rootPath: '/work/site', createdAtMs: 1, source: { sourceId: 'website', revision: 1 } },
    ] });
    await publishMachineInventoryForTest(scope, [createAnsweredMachineFixture({ id: 'studio', active: false, activeAt: 1,
        metadata: createMachineMetadataFixture({ displayName: 'Studio' }) })]);
    const hook = await renderHook(() => useOpenPageEditor(captureActiveServerAccountScopeLifetime()));
    await expect(hook.getCurrent()({ projectSourceId: 'website', environmentId: 'production', address: 'https://site.test/' })).resolves.toEqual({ kind: 'ok' });
    expect(said).toEqual([expect.stringContaining('Studio')]);
    expect(router.spies.push).not.toHaveBeenCalled();
});
