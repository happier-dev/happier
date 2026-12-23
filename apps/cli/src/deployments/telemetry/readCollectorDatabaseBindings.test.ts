import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SOURCE_CONTRACT_VERSION, databaseEndpointKey } from '@happier-dev/database-protocol';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { AutomationEventSourceDefinitionV1Schema, type AutomationEventSourceDefinitionV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { AccountSettingsSchema } from '@happier-dev/protocol';
import { isRecord } from '@happier-dev/protocol/common/records';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createAutomationEventAdoptedDefinitionSetV1 } from '@/plugins/runtime/automations/automationEventAdoptedDefinitionSet';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { clearActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createDeploymentTargetRoleAdmissionFixture } from '../targets/deploymentTargetRoleAdmission.testkit';
import { createCollectorDatabaseFindingDemand, projectCollectorDatabaseFindingDemand, readCollectorDatabaseBindings } from './readCollectorDatabaseBindings';

describe('Environment Capture binding demand', () => {
    it('resolves an exact endpoint in one admitted Environment and one credential batch only when its binding is unique', async () => {
        const stored = createDeploymentTargetRoleAdmissionFixture();
        const { environment, content, targetLinks: [link] } = stored.state.environment;
        const ids = ['selected', 'sibling'];
        const native = 'own-server-password';
        let nativeDatabase = '';
        const resourceIds = [...ids, native];
        const savedSecretRevisions = resourceIds.map(resourceId => ({ resourceId, revision: 1 }));
        const managedBindings = ids.map(targetLinkId => ({ purpose: 'dataRole' as const, targetLinkId, role: 'write' as const,
            source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(targetLinkId), resourceRevision: 1 } }));
        const bindings = [...managedBindings, { purpose: 'dataRole' as const, service: 'database', role: 'write' as const,
            source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(native), resourceRevision: 1 } }];
        const readEnvironment = vi.fn(async () => ({
            ...stored.state.environment, content: { ...content!, template: {
                templateRef: { sourceId: 'catalog', itemId: 'postgres', version: '1', ref: { kind: 'version' as const, version: '1' } },
                definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` },
                services: ['database'], data: [{ engine: 'postgres' as const, service: 'database', version: '16',
                    variables: { host: 'DB_HOST', database: 'DB_NAME' } }],
            }, bindings: [...bindings,
                { purpose: 'variable' as const, phase: 'runtime' as const, name: 'DB_HOST',
                    grantRef: '11111111-1111-4111-8111-111111111111', source: { kind: 'value' as const, value: 'db.internal' } },
                { purpose: 'variable' as const, phase: 'runtime' as const, name: 'DB_NAME',
                    grantRef: '22222222-2222-4222-8222-222222222222', source: { kind: 'value' as const, value: nativeDatabase } },
            ] }, savedSecretRevisions,
            targetLinks: ids.map(id => ({ ...link!, targetLink: { ...link!.targetLink, id, role: 'data' as const } })),
        }));
        const host = { ...stored.host, readEnvironment };
        const connectionUrl = (hostname: string) => `postgresql://writer:fixture@${hostname}/orders`;
        let siblingHost = 'separate.internal';
        const readMaterials = vi.spyOn(axios, 'get').mockImplementation(async (_url, config) => {
            const params = config?.params;
            const requested = isRecord(params) && Array.isArray(params.resourceIds) ? params.resourceIds : [];
            return { status: 200, data: { resources: resourceIds.filter(resourceId => requested.includes(resourceId)).map(resourceId => ({
                resourceId, encryptionMode: 'plain', recipientEnvelope: null,
                entry: { ref: formatSharedSavedSecretRefV1(resourceId), source: 'shared_resource', relationship: 'owner',
                    name: resourceId, kind: 'token', ownerAccountId: 'custody-account', revision: 1, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
                storedContent: { t: 'plain', v: { v: 1, name: resourceId, kind: 'token',
                    // A native writer password can resemble a URL without identifying a database endpoint.
                    value: connectionUrl(resourceId === 'sibling' ? siblingHost : 'db.internal') } },
            })) } };
        });
        try {
            await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, async () => {
                setActiveAccountSettingsSnapshot({
                    source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1, loadedAtMs: 1,
                    settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(host.credentials.token),
                });
                const signal = new AbortController().signal;
                const endpointKey = databaseEndpointKey({ engine: 'postgresql', hostname: 'db.internal', port: 5432, database: 'orders' });
                const read = () => readCollectorDatabaseBindings(host, environment.id, signal, true, endpointKey);
                const subject = projectAutomationDatabaseFindingSubjectV1(host.serverId, {
                    kind: 'environment_binding', environmentId: environment.id, address: { targetLinkId: 'selected' },
                });
                expect((await read()).map(binding => binding.subject)).toEqual([subject]);
                expect(readEnvironment).toHaveBeenCalledExactlyOnceWith({ environmentId: environment.id, context: { signal } });
                expect(readMaterials).toHaveBeenCalledExactlyOnceWith(`${host.serverHttpBaseUrl}/v1/account/saved-secrets/resources/materials`,
                    expect.objectContaining({ params: { resourceIds: ids } }));

                siblingHost = 'db.internal';
                await expect(read()).resolves.toEqual([]);

                siblingHost = 'separate.internal';
                nativeDatabase = 'orders';
                readEnvironment.mockClear();
                readMaterials.mockClear();
                const demand = new Set([subject.target.bindingId]);
                await expect(readCollectorDatabaseBindings(host, environment.id, signal, demand, endpointKey)).resolves.toEqual([]);
                expect(readEnvironment).toHaveBeenCalledExactlyOnceWith({ environmentId: environment.id, context: { signal } });
                expect(readMaterials).toHaveBeenCalledExactlyOnceWith(`${host.serverHttpBaseUrl}/v1/account/saved-secrets/resources/materials`,
                    expect.objectContaining({ params: { resourceIds: ids } }));
            });
        } finally {
            clearActiveAccountSettingsSnapshot();
            readMaterials.mockRestore();
        }
    });

    it.each([
        { engine: 'postgresql', literalHost: 'db-alias', literalPort: '6543', declaredPort: 5433, hostname: 'db-alias', port: 6543 },
        { engine: 'postgresql', literalHost: '', literalPort: '65536', declaredPort: 5433, hostname: 'database', port: 5433 },
        { engine: 'postgresql', literalHost: '', literalPort: '5e3', declaredPort: undefined, hostname: 'database', port: 5432 },
        { engine: 'mysql', literalHost: '', literalPort: '', declaredPort: undefined, hostname: 'database', port: 3306 },
    ] as const)(
    'resolves the declared native $engine address $hostname:$port without reading writer material', async ({
        engine, literalHost, literalPort, declaredPort, hostname, port,
    }) => {
        const stored = createDeploymentTargetRoleAdmissionFixture();
        const { environment, content } = stored.state.environment;
        const runtimeVariables = { DB_HOST: literalHost, DB_PORT: literalPort, DB_NAME: 'orders' };
        const host = { ...stored.host, readEnvironment: vi.fn(async () => ({
            ...stored.state.environment,
            savedSecretRevisions: [{ resourceId: 'native-writer', revision: 1 }],
            content: { ...content!, bindings: [
                ...Object.entries(runtimeVariables).map(([name, value], position) => ({ purpose: 'variable' as const, phase: 'runtime' as const,
                    name, grantRef: `${position}1111111-1111-4111-8111-111111111111`, source: { kind: 'value' as const, value } })),
                { purpose: 'dataRole' as const, service: 'database', role: 'write' as const,
                    source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1('native-writer'), resourceRevision: 1 } },
            ], template: {
                templateRef: { sourceId: 'catalog', itemId: 'postgres', version: '1', ref: { kind: 'version' as const, version: '1' } },
                definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` },
                services: ['database'], data: [{ engine: engine === 'postgresql' ? 'postgres' as const : engine, service: 'database', version: '16', port: declaredPort,
                    variables: { host: 'DB_HOST', port: 'DB_PORT', database: 'DB_NAME' } }],
            } },
        })) };
        const readMaterials = vi.spyOn(axios, 'get').mockRejectedValue(new Error('Native attribution attempted credential access'));
        try {
            const signal = new AbortController().signal;
            const endpoint = { engine, hostname, port, database: 'orders' };
            const subject = projectAutomationDatabaseFindingSubjectV1(host.serverId, {
                kind: 'environment_binding', environmentId: environment.id, address: { service: 'database' },
            });
            await expect(readCollectorDatabaseBindings(host, environment.id, signal, new Set([subject.target.bindingId]),
                databaseEndpointKey(endpoint))).resolves.toEqual([{ ...endpoint, subject }]);
            expect(host.readEnvironment).toHaveBeenCalledExactlyOnceWith({ environmentId: environment.id, context: { signal } });
            expect(readMaterials).not.toHaveBeenCalled();
        } finally {
            readMaterials.mockRestore();
        }
    });

    it('does not request Environment access when no Workbench source is armed', async () => {
        const host = { readEnvironment() { throw new Error('Unarmed observation attempted Environment access'); } };
        await expect(readCollectorDatabaseBindings(host as unknown as Parameters<typeof readCollectorDatabaseBindings>[0],
            'production', new AbortController().signal, new Set())).resolves.toEqual([]);
    });

    it('leaves attribution unresolved when the admitted Environment has no content', async () => {
        const stored = createDeploymentTargetRoleAdmissionFixture();
        const environment = { ...stored.state.environment, content: null };
        const host = { ...stored.host, readEnvironment: async () => environment };
        await expect(readCollectorDatabaseBindings(host, environment.environment.id,
            new AbortController().signal, true)).resolves.toEqual([]);
    });

    it('uses only adopted Workbench sources addressed to the collector Home and Machine', async () => {
        const sourceScope = { serverId: 'home', machineId: 'collector' };
        const subject = projectAutomationDatabaseFindingSubjectV1(sourceScope.serverId, {
            kind: 'environment_binding', environmentId: 'production', address: { service: 'orders' },
        });
        const definition = AutomationEventSourceDefinitionV1Schema.parse({
            automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'trigger', triggerRevision: 1,
            eventRef: DATABASE_FINDING_EVENT_REF, sourceContractVersion: DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
            sourceInstanceId: 'finding-source', sourceSelectorId: '22222222-2222-4222-8222-222222222222',
            sourceConfig: { v: 1, subject, sourceScope }, filter: null, maximumObservationAgeMs: null,
            observationTransport: {
                kind: 'checkpointedPull', watcherMaterializationRef: {
                    pluginId: DATABASE_FINDING_EVENT_REF.pluginId, machineId: sourceScope.machineId, materializationId: 'installed',
                },
            },
        });
        const elsewhere = { ...definition, sourceConfig: { v: 1, sourceScope: { ...sourceScope, machineId: 'elsewhere' } } };
        const wrongHome = { ...definition, sourceConfig: { v: 1, sourceScope: { ...sourceScope, serverId: 'another-home' } } };
        const unrelated = { ...definition, eventRef: { pluginId: 'happier.telemetry', localId: 'production-finding-observed' } };
        const wrongVersion = { ...definition, sourceContractVersion: 1, sourceConfig: { v: 1, sourceScope } };
        const read = (definitions: readonly AutomationEventSourceDefinitionV1[]) =>
            projectCollectorDatabaseFindingDemand(definitions, sourceScope.serverId, sourceScope.machineId);
        expect(read([elsewhere, wrongHome, unrelated, wrongVersion])).toEqual(new Set());
        expect(read([definition, elsewhere, wrongHome, unrelated])).toEqual(new Set([subject.target.bindingId]));
        expect(read([{ ...definition, sourceConfig: { v: 1, sourceScope } }])).toBe(true);

        const materialization = definition.observationTransport.kind === 'checkpointedPull'
            ? definition.observationTransport.watcherMaterializationRef : undefined;
        if (!materialization) throw new Error('Expected a checkpointed Capture source');
        let current = true;
        const signal = new AbortController().signal;
        const demand = createCollectorDatabaseFindingDemand(pluginId =>
            current && pluginId === materialization.pluginId ? owner : null);
        const owner = createAutomationEventAdoptedDefinitionSetV1({
            caller: materialization,
            transport: { kind: 'checkpointedPull' },
            occurrenceSignal: signal,
            isOccurrenceCurrent: () => current,
            revalidateCallerMaterialization: async () => current,
            resolveAccountEncryption: async () => ({
                kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
            }),
            onAdopted: () => demand.notifyChanged([materialization.pluginId]),
            readStoredDefinitions: async () => ({
                kind: 'page', revision: '1', nextCursor: null,
                eventDeclarationRelease: {
                    release: { pluginId: materialization.pluginId, version: '1.0.0' },
                    archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                },
                definitions: [{
                    automationId: definition.automationId, triggerId: definition.triggerId,
                    triggerRevision: definition.triggerRevision, eventRef: definition.eventRef,
                    sourceSelectorId: definition.sourceSelectorId, sourceContractVersion: definition.sourceContractVersion,
                    observationTransport: definition.observationTransport,
                    storedDefinitionEnvelope: { t: 'plain', v: {
                        v: 1, sourceInstanceId: definition.sourceInstanceId, sourceConfig: definition.sourceConfig,
                        filter: null, maximumObservationAgeMs: null,
                    } }, payloadSchema: { type: 'object' },
                }],
            }),
            projectStoredDefinition: async () => definition,
        });
        const reset = vi.fn();
        const unsubscribe = demand.subscribeChanged(reset);
        try {
            await expect(demand.read(sourceScope.serverId, sourceScope.machineId, signal))
                .resolves.toEqual(new Set([subject.target.bindingId]));
            expect(reset).not.toHaveBeenCalled(); // The first collector read initiated this adoption.
            demand.notifyChanged([unrelated.eventRef.pluginId]);
            expect(reset).not.toHaveBeenCalled();
            current = false;
            demand.notifyChanged([materialization.pluginId]);
            expect(reset).toHaveBeenCalledOnce();
            await expect(demand.read(sourceScope.serverId, sourceScope.machineId, signal)).resolves.toEqual(new Set());
        } finally {
            unsubscribe();
        }
    });
});
