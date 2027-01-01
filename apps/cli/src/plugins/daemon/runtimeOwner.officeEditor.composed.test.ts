import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { OFFICE_EDITOR_OPEN, OFFICE_EDITOR_RECOVERY_ACTIONS } from '@happier-dev/plugins-office-editor';
import { readContributedActionMachineAdmissionV1 } from '@happier-dev/protocol/actions/contributedActionMachineAdmissionV1';
import { GITHUB_STAR_PLUGIN_ID_V1 } from '@happier-dev/protocol/plans/githubStarV1';
import { expect, it } from 'vitest';

import { buildPluginProjectionV2 } from '@/plugins/projection/registry/projection/v2';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';

import { createPackedTestConnectedAccountsRuntime } from './packedTestConnectedAccounts';
import { createDaemonPluginRuntimeOwner } from './runtimeOwner';

it('admits the bundled Office Actions and establishes their Connected Account on a source daemon', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-office-editor-runtime-'));
    const controller = createPluginReloadController({ happyHomeDir });
    const owner = createDaemonPluginRuntimeOwner({
        happyHomeDir,
        reloadController: controller,
        staleCandidateCleanup: 'disabled',
        connectedAccounts: createPackedTestConnectedAccountsRuntime({ happyHomeDir, pluginId: OFFICE_EDITOR_OPEN.pluginId }).owner,
        accountStorageDependencies: { readCredentials: async () => null },
    });
    try {
        await owner.initialize();
        const registry = controller.getState().activeRegistry!;
        const projection = buildPluginProjectionV2({ registry: registry.contributes, generation: registry.generation });
        const actions = Object.values(projection.actionsById);
        const services = registry.connectedAccountContributions;

        expect(actions.some(action => action.pluginId === 'happier.document-previews')).toBe(true);
        expect(actions.some(action => action.pluginId === GITHUB_STAR_PLUGIN_ID_V1 && action.execution.target === 'daemon')).toBe(true);
        expect(services.list().some(service => service.ref.pluginId === GITHUB_STAR_PLUGIN_ID_V1 && service.isCurrent())).toBe(true);

        const collabora = { pluginId: OFFICE_EDITOR_OPEN.pluginId, localId: 'collabora' };
        expect({
            officeActions: actions.filter(action => action.pluginId === collabora.pluginId).map(action => action.id).sort(),
            collaboraCurrent: services.describe(collabora)?.isCurrent() ?? false,
        }).toEqual({
            officeActions: [OFFICE_EDITOR_OPEN.localId, OFFICE_EDITOR_RECOVERY_ACTIONS.inspect.localId, OFFICE_EDITOR_RECOVERY_ACTIONS.discard.localId].sort(),
            collaboraCurrent: true,
        });
        expect((await services.resolve(collabora))?.isCurrent()).toBe(true);
    } finally {
        await owner.changeService.shutdown();
        await controller.shutdown();
        await rm(happyHomeDir, { recursive: true, force: true });
    }
});

it('declares Machine Use for exactly the Office editor Actions exposed by the plugin', () => {
    const actions = [OFFICE_EDITOR_OPEN, ...Object.values(OFFICE_EDITOR_RECOVERY_ACTIONS)];
    for (const action of actions) {
        expect(readContributedActionMachineAdmissionV1(action)).toBe('use');
    }
    expect(readContributedActionMachineAdmissionV1({ ...OFFICE_EDITOR_OPEN, localId: 'other' })).toBeUndefined();
});
