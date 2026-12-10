import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SOURCE_CONTRACT_VERSION, databaseEndpointKey } from '@happier-dev/database-protocol';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { AutomationEventSourceDefinitionV1Schema, type AutomationEventSourceDefinitionV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { AccountSettingsSchema } from '@happier-dev/protocol';
import { isRecord } from '@happier-dev/protocol/common/records';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { clearActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createDeploymentTargetRoleAdmissionFixture } from '../targets/deploymentTargetRoleAdmission.testkit';
import { projectCollectorDatabaseFindingDemand, readCollectorDatabaseBindings } from './readCollectorDatabaseBindings';

describe('Environment Capture binding demand', () => {
    it('resolves an exact endpoint in one admitted Environment and one credential batch only when its binding is unique', async () => {
        const stored = createDeploymentTargetRoleAdmissionFixture();
        const { environment, content, targetLinks: [link] } = stored.state.environment;
        const ids = ['selected', 'sibling'];
        const native = 'own-server-password';
        const resourceIds = [...ids, native];
        const savedSecretRevisions = resourceIds.map(resourceId => ({ resourceId, revision: 1 }));
        const managedBindings = ids.map(targetLinkId => ({ purpose: 'dataRole' as const, targetLinkId, role: 'write' as const,
            source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(targetLinkId), resourceRevision: 1 } }));
        const bindings = [...managedBindings, { purpose: 'dataRole' as const, service: 'database', role: 'write' as const,
            source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1(native), resourceRevision: 1 } }];
        const readEnvironment = vi.fn(async () => ({
            ...stored.state.environment, content: { ...content!, bindings, template: {
                templateRef: { sourceId: 'catalog', itemId: 'postgres', version: '1', ref: { kind: 'version' as const, version: '1' } },
                definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` },
                services: ['database'], data: [{ engine: 'postgres' as const, service: 'database', version: '16' }],
            } }, savedSecretRevisions,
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
            });
        } finally {
            clearActiveAccountSettingsSnapshot();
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

    it('uses only adopted Workbench sources addressed to the collector Home and Machine', () => {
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
    });
});
