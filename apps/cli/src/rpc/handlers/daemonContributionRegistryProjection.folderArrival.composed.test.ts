import { EventEmitter } from 'node:events';
import type { watch } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import type { PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1, type AutomationEventStoredDefinitionsReadResultV1 } from '@happier-dev/protocol/automations/event';
import { DaemonPluginUiResourceReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
    FOLDER_FILE_ARRIVED_EVENT_REF_V1,
    FOLDER_PENDING_READ_ACTION_REF_V1,
    FOLDER_PENDING_RESOURCE_REF_V1,
    FolderPendingReadResultV1Schema,
} from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration } from '@/configuration';
import * as installation from '@/daemon/identity/currentMachineInstallation';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';
import {
    createFolderArrivalEventSourceAdapter,
    createFolderPendingReadAction,
    folderArrivalEventActions,
    folderArrivalEventResources,
    folderArrivalEvents,
} from '../../../../../packages/plugins/machine-services/src/folderArrivalEvents';
import { registerDaemonContributionRegistryProjectionHandler } from './daemonContributionRegistryProjection';

it('reads a settling file from the Events surface only for the Account admitted to its Folder Watch', async () => {
    const { pluginId, localId } = FOLDER_PENDING_RESOURCE_REF_V1;
    const owner = 'folder-watch-owner';
    const guest = 'different-account';
    const machineId = 'folder-watch-machine';
    const credentials = { token: 'folder-watch-home-token', encryption: null };
    const installationId = 'folder-watch-installation';
    const directoryPath = await mkdtemp(join(tmpdir(), 'happier-folder-rpc-'));
    const filename = 'still-copying-invoice.pdf';
    const definitionReady = Promise.withResolvers<void>();
    const watcher = Object.assign(new EventEmitter(), { close() {} });
    const watchAtBoundary = ((_path: string, callback: (event: string, filename: string) => void) => {
        watcher.on('change', callback);
        return watcher;
    }) as unknown as typeof watch;
    const adapter = createFolderArrivalEventSourceAdapter(Date.now, watchAtBoundary);
    const binding = {
        v: 1 as const, automationId: 'folder-watch-workflow',
        triggerId: AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111'),
        triggerRevision: 1, triggerKind: 'pluginEvent' as const, eventRef: FOLDER_FILE_ARRIVED_EVENT_REF_V1,
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('c79a9957-537c-4f21-a08d-289245801c05'),
    };
    const source = { v: 1 as const, machineId, directoryPath, settleMs: 120_000 };
    const stored = { v: 1 as const, sourceInstanceId: 'watched-folder', displayLabel: 'Invoices', filter: null,
        maximumObservationAgeMs: null, sourceConfig: source };
    let materializationId: string | undefined;
    function definition(): PluginCheckpointedEventSourceDefinitionV1 {
        if (!materializationId) throw new Error('Missing admitted Folder Watch materialization');
        return { ...binding, ...stored, sourceContractVersion: 1,
            observationTransport: { kind: 'checkpointedPull',
                watcherMaterializationRef: { pluginId, machineId, materializationId } } };
    }

    const keypair = tweetnacl.sign.keyPair();
    vi.spyOn(installation, 'readCurrentMachineInstallation').mockResolvedValue({
        machineId, identity: { version: 1, installationId, createdAt: 1,
            publicKey: encodeBase64(keypair.publicKey, 'base64url'), privateKey: encodeBase64(keypair.secretKey, 'base64url') },
    });
    installAxiosRequestMethodAdapter();
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(url).pathname;
        if (path === '/v1/account/profile') return { status: 200, data: { id: owner } };
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    });
    vi.spyOn(axios, 'post').mockImplementation(async url => {
        const path = new URL(url).pathname;
        if (path !== AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1) {
            return { status: 200, data: {} };
        }
        const active = definition();
        const data = {
            kind: 'page', revision: '1',
            eventDeclarationRelease: { release: { pluginId, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}` },
            definitions: [{
                automationId: active.automationId,
                triggerId: active.triggerId,
                triggerRevision: active.triggerRevision,
                eventRef: active.eventRef,
                sourceSelectorId: active.sourceSelectorId,
                sourceContractVersion: active.sourceContractVersion,
                observationTransport: active.observationTransport,
                payloadSchema: { type: 'object', additionalProperties: true },
                storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding, definition: stored }),
            }],
            nextCursor: null,
        } satisfies AutomationEventStoredDefinitionsReadResultV1;
        return { status: 200, data };
    });

    const plugin = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
        actions: { ...folderArrivalEventActions, [FOLDER_PENDING_READ_ACTION_REF_V1.localId]: createFolderPendingReadAction(adapter) },
        events: folderArrivalEvents, resources: folderArrivalEventResources,
        backgroundServices: [{ declaration: { id: 'folder-test-observer', title: 'Folder Watch fixture' }, async runner(context) {
            const sub = adapter.subscribeWake!(async () => {});
            try {
                const active = definition();
                const args = { context, definition: active, definitions: [active], source, isCurrent: async () => true };
                // This new folder has no legacy checkpoint on the Account Home.
                const baseline = await adapter.observe({ ...args, context: {
                    ...context, services: { ...context.services, storage: { ...context.services.storage,
                        account: { kv: { get: async () => null } } as NonNullable<typeof context.services.storage.account>,
                    } },
                } });
                await adapter.save({ ...args, checkpoint: baseline.checkpoint! });
                definitionReady.resolve();
                await new Promise<void>(resolve => {
                    if (context.signal.aborted) resolve();
                    else context.signal.addEventListener('abort', () => resolve(), { once: true });
                });
            } catch (error) {
                definitionReady.reject(error);
                throw error;
            } finally {
                sub.dispose();
            }
        } }],
    });

    let fixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    try {
        fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: plugin.manifest,
            files: { 'daemon.mjs': 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
            async resolveContributes(happyHomeDir) {
                const contributes = createResolvedContributionRegistry(projectLoadedPluginContributes({
                    loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
                }));
                materializationId = contributes.materializationIdsByPluginId?.[pluginId];
                return contributes;
            },
            runtimeOptions: {
                resolveCurrentMachineId: () => machineId,
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: configuration.activeServerId, machineId }),
                credentials,
                scopedActionRuntime: { credentials,
                    actionsSettingsProvider: createActionSettingsProvider() },
            },
        });
        const registry = fixture.registry;
        expect(registry.resolveCurrentPluginMaterializationRef?.(pluginId)).toEqual({ pluginId, machineId, materializationId });
        const occurrenceId = registry.readPluginOccurrenceId?.(pluginId);
        if (!occurrenceId) throw new Error('Missing admitted Folder Watch Resource occurrence');
        await definitionReady.promise;
        await writeFile(join(directoryPath, filename), 'partial file');
        watcher.emit('change', 'change', filename);

        const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain', logger: () => {} });
        registerDaemonContributionRegistryProjectionHandler(rpc, {
            resolveRuntimeRegistry: async () => registry,
            resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId: configuration.activeServerId, machineId }),
            resolveInstalledPackages: async () => [],
        });
        const scope: 'surface' | 'global' = plugin.manifest.contributes.resources?.find(resource => resource.id === localId)?.scope
            === 'surface' ? 'surface' : 'global';
        const read = async (actorAccountId: string) => DaemonPluginUiResourceReadResponseSchema.parse(await rpc.invokeLocal(
            RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, {
                machineId, callerPluginId: pluginId, expectedCallerOccurrenceId: occurrenceId,
                resource: { pluginId, localId },
                context: scope === 'surface' ? { kind: scope, mountInstanceKey: `events-${actorAccountId}`, launchInput: null } : { kind: scope },
            }, { rpcContext: { callerAuthority: 'present_user', verifyMachineAdmissionCurrent: async () => true,
                machineAdmission: { actorAccountId, custodianAccountId: owner, machineId, installationId, role: 'use', encryptionMode: 'plain' } } }));
        const allowed = await read(owner);
        if (!allowed.ok) throw new Error(`Folder Watch RPC failed: ${JSON.stringify(allowed)}`);
        expect(FolderPendingReadResultV1Schema.parse(JSON.parse(Buffer.from(allowed.bytesBase64, 'base64').toString('utf8'))))
            .toMatchObject({ files: [{ relativePath: filename, sizeBytes: 12 }] });
        const refused = await read(guest);
        expect(refused).toEqual({ ok: false, code: 'automation_event_requester_unavailable', reason: 'unavailable' });
        expect(JSON.stringify(refused)).not.toContain(filename);
    } finally {
        await fixture?.dispose();
        vi.restoreAllMocks();
        await rm(directoryPath, { recursive: true, force: true });
    }
});
