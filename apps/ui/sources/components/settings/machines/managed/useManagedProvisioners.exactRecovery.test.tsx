import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MachineProvisionersListResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { renderHook, standardCleanup } from '@/dev/testkit';
import {
    createEnabledMachinePluginIntentReadFixture,
    createManagedControllerMachineFixture,
} from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import {
    clearPluginAccountAvailabilityProjection,
    replacePluginAccountAvailabilityProjection,
} from '@/sync/domains/plugins/availability/projection';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { createManagedProvisionerClient } from './managedProvisionerClient';

// test-policy-boundary: only the provisioner read transport is substituted so the hook's exact-availability recovery runs real.
const readProvisionersMock = vi.fn();
vi.mock('./managedProvisionerClient', async (importOriginal) => {
    const original = await importOriginal<typeof import('./managedProvisionerClient')>();
    return {
        ...original,
        createManagedProvisionerClient: (...args: Parameters<typeof createManagedProvisionerClient>) => ({
            ...original.createManagedProvisionerClient(...args),
            read: (...readArgs: unknown[]) => readProvisionersMock(...readArgs),
        }),
    };
});

installApprovalCommonModuleMocks({
    text: async () => vi.importActual<typeof import('@/text')>('@/text'),
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);

beforeEach(async () => {
    readProvisionersMock.mockReset();
    await harness.reset();
});
afterEach(async () => {
    standardCleanup();
    clearPluginAccountAvailabilityProjection();
    await harness.reset();
});

describe('useManagedConfigurationProvisioners exact-availability cold recovery', () => {
    it('recovers a named Devcontainer preset read after an exact (namedInventoryOnly) Account Availability publication', async () => {
        const { DEVCONTAINER_PLUGIN } = await import('../../../../../../../packages/plugins/devcontainer/src/manifest');
        const manifest = PluginPortableReleaseManifestV1Schema.parse(DEVCONTAINER_PLUGIN.manifest);
        onTestFinished(installBundledPluginUiDeclarationsForTests([{
            pluginId: manifest.id,
            pluginVersion: manifest.version,
            packageName: '@happier-dev/plugins-devcontainer',
            displayName: 'Docker container Machines',
            hasMachineProvisioners: true,
            entriesById: {},
            normalizedManifest: manifest,
        }]));

        const serverId = await harness.addHome({
            name: 'Compute',
            serverUrl: 'https://devcontainer-exact-recovery.example.test',
            serverIdentityId: 'srv_devcontainer_exact_recovery',
            accountId: 'owner',
            currentAccount: true,
        });
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'owner' };
        const provisionerKey = 'happier.devcontainer/devcontainer';
        const descriptor = manifest.contributes.machineProvisioners[0]!;
        const listResult = MachineProvisionersListResultV1Schema.parse({
            provisioners: [{
                contribution: { pluginId: manifest.id, localId: descriptor.id },
                occurrenceId: JSON.stringify(['@happier-dev/plugins-devcontainer', manifest.id, manifest.version]),
                acquireExecutionTarget: 'daemon',
                credentialPurposes: [],
                descriptor,
            }],
        });

        let calls = 0;
        readProvisionersMock.mockImplementation(async () => {
            calls += 1;
            if (calls === 1) return { kind: 'failed' as const, code: 'account_availability_not_loaded' };
            return { kind: 'succeeded' as const, value: listResult };
        });

        const { useManagedConfigurationProvisioners } = await import('./useManagedProvisioners');
        const hook = await renderHook(() => useManagedConfigurationProvisioners({
            serverId,
            provisionerKey,
            catalogContributionKey: provisionerKey,
            enabled: true,
            presetOnly: true,
            standalone: false,
            pooled: false,
            controllerIsNamed: false,
            onApprovalPending: () => {},
        }));
        onTestFinished(() => hook.unmount());

        await waitForHomeGovernance(() => expect(calls).toBe(1));
        expect(hook.getCurrent().provisioner).toBeUndefined();

        // Exact single-plugin availability publication sets namedInventoryOnly: true.
        // Without checking the exact plugin's readiness, the recovery effect sees
        // readCurrentAccountExecutionCandidatePluginIds() -> account_availability_not_loaded
        // and never retries the preset catalog read.
        await act(async () => {
            replacePluginAccountAvailabilityProjection({
                scope,
                pluginIds: [manifest.id],
                snapshot: {
                    availabilityCursor: 1,
                    inventoryComplete: true,
                    intentReads: [{
                        pluginId: manifest.id,
                        response: createEnabledMachinePluginIntentReadFixture(manifest),
                    }],
                    materializations: [],
                    snapshots: [],
                },
            });
        });

        await waitForHomeGovernance(() => {
            expect(calls).toBe(2);
            expect(hook.getCurrent().provisioner?.contribution).toEqual({
                pluginId: 'happier.devcontainer',
                localId: 'devcontainer',
            });
        });
    });

    it('recovers when exact Account Availability publishes before the cold read settles with account_availability_not_loaded', async () => {
        const { DEVCONTAINER_PLUGIN } = await import('../../../../../../../packages/plugins/devcontainer/src/manifest');
        const manifest = PluginPortableReleaseManifestV1Schema.parse(DEVCONTAINER_PLUGIN.manifest);
        onTestFinished(installBundledPluginUiDeclarationsForTests([{
            pluginId: manifest.id,
            pluginVersion: manifest.version,
            packageName: '@happier-dev/plugins-devcontainer',
            displayName: 'Docker container Machines',
            hasMachineProvisioners: true,
            entriesById: {},
            normalizedManifest: manifest,
        }]));

        const serverId = await harness.addHome({
            name: 'Compute',
            serverUrl: 'https://devcontainer-race-recovery.example.test',
            serverIdentityId: 'srv_devcontainer_race_recovery',
            accountId: 'owner',
            currentAccount: true,
        });
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'owner' };
        const provisionerKey = 'happier.devcontainer/devcontainer';
        const descriptor = manifest.contributes.machineProvisioners[0]!;
        const listResult = MachineProvisionersListResultV1Schema.parse({
            provisioners: [{
                contribution: { pluginId: manifest.id, localId: descriptor.id },
                occurrenceId: JSON.stringify(['@happier-dev/plugins-devcontainer', manifest.id, manifest.version]),
                acquireExecutionTarget: 'daemon',
                credentialPurposes: [],
                descriptor,
            }],
        });

        let calls = 0;
        let resolveFirstRead!: (value: unknown) => void;
        readProvisionersMock.mockImplementation(() => {
            calls += 1;
            if (calls === 1) {
                return new Promise((resolve) => {
                    resolveFirstRead = resolve;
                });
            }
            return Promise.resolve({ kind: 'succeeded' as const, value: listResult });
        });

        const { useManagedConfigurationProvisioners } = await import('./useManagedProvisioners');
        const hook = await renderHook(() => useManagedConfigurationProvisioners({
            serverId,
            provisionerKey,
            catalogContributionKey: provisionerKey,
            enabled: true,
            presetOnly: true,
            standalone: false,
            pooled: false,
            controllerIsNamed: false,
            onApprovalPending: () => {},
        }));
        onTestFinished(() => hook.unmount());

        await waitForHomeGovernance(() => expect(calls).toBe(1));

        // Account Availability publishes while the initial read is still in flight.
        await act(async () => {
            replacePluginAccountAvailabilityProjection({
                scope,
                pluginIds: [manifest.id],
                snapshot: {
                    availabilityCursor: 1,
                    inventoryComplete: true,
                    intentReads: [{
                        pluginId: manifest.id,
                        response: createEnabledMachinePluginIntentReadFixture(manifest),
                    }],
                    materializations: [],
                    snapshots: [],
                },
            });
        });

        // Now the in-flight cold read settles with account_availability_not_loaded.
        // Without checking live readiness on settlement, awaitingAccountAvailabilityRef
        // is set after accountReader already published and never retries.
        await act(async () => {
            resolveFirstRead({ kind: 'failed' as const, code: 'account_availability_not_loaded' });
            await Promise.resolve();
        });

        await waitForHomeGovernance(() => {
            expect(calls).toBe(2);
            expect(hook.getCurrent().provisioner?.contribution).toEqual({
                pluginId: 'happier.devcontainer',
                localId: 'devcontainer',
            });
        });
    });

    it('reads a daemon-only provisioner from the present controller during presetOnly authoring', async () => {
        onTestFinished(clearPluginAccountAvailabilityProjection);
        onTestFinished(installBundledPluginUiDeclarationsForTests([]));
        const { DEVCONTAINER_PLUGIN } = await import('@happier-dev/plugins-devcontainer/manifest');
        const manifest = PluginPortableReleaseManifestV1Schema.parse(DEVCONTAINER_PLUGIN.manifest);
        const serverId = await harness.addHome({
            name: 'Compute',
            serverUrl: 'https://devcontainer-preset-controller.example.test',
            serverIdentityId: 'srv_devcontainer_preset_controller',
            accountId: 'owner',
            currentAccount: true,
        });
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId) || serverId, accountId: 'owner' };
        replacePluginAccountAvailabilityProjection({
            scope,
            snapshot: {
                availabilityCursor: 1,
                inventoryComplete: true,
                intentReads: [],
                materializations: [],
                snapshots: [],
            },
        });
        const controller = { machineId: 'devbox', installationId: 'installation' };
        const machine = createManagedControllerMachineFixture({
            id: controller.machineId,
            installationId: controller.installationId,
            activeAt: Date.now(),
            kind: 'persistent',
            isShared: false,
        });
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);

        const pluginId = 'sandbox.controller-only';
        const provisionerKey = `${pluginId}/devcontainer`;
        const descriptor = manifest.contributes.machineProvisioners[0]!;
        const listResult = MachineProvisionersListResultV1Schema.parse({
            controller,
            provisioners: [{
                contribution: { pluginId, localId: descriptor.id },
                occurrenceId: JSON.stringify(['@happier-dev/plugins-devcontainer', pluginId, manifest.version]),
                acquireExecutionTarget: 'daemon',
                credentialPurposes: [],
                descriptor,
            }],
        });

        readProvisionersMock.mockImplementation((_actionId: string, input: { controller?: { machineId: string; installationId: string } }) => {
            if (input.controller?.machineId === controller.machineId && input.controller?.installationId === controller.installationId) {
                return Promise.resolve({ kind: 'succeeded' as const, value: listResult });
            }
            return Promise.resolve({ kind: 'failed' as const, code: 'plugin_account_execution_unavailable' });
        });

        const { useManagedConfigurationProvisioners } = await import('./useManagedProvisioners');
        const hook = await renderHook(() => useManagedConfigurationProvisioners({
            serverId,
            provisionerKey,
            catalogContributionKey: provisionerKey,
            enabled: true,
            presetOnly: true,
            standalone: false,
            pooled: false,
            controllerCandidate: controller,
            controllerIsNamed: true,
            onApprovalPending: () => {},
        }));
        onTestFinished(() => hook.unmount());

        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().catalogController).toEqual(controller);
            expect(hook.getCurrent().provisioner?.contribution).toEqual({
                pluginId,
                localId: 'devcontainer',
            });
        });
    });
});
