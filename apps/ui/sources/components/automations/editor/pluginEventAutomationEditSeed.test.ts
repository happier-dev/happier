import {
    AutomationDefinitionDetailSchema, buildHealthCheckMonitorPlacementInputV1 } from '@happier-dev/protocol/automations/automationApiV3';
import {
    AutomationSourceSelectorIdV1Schema} from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import {
    AutomationTriggerIdSchema} from '@happier-dev/protocol/automations/automationTriggerIdentity';
import {
    sealAutomationTriggerDefinitionStoredEnvelopeV1} from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
    type PluginJsonValueV2,
} from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { HEALTH_CHECK_EVENT_REFS_V1, HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import type { HealthCheckDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { PluginWebhookEndpointIdV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { describe, expect, it, vi } from 'vitest';

import { createAutomationDefinitionFromDetail } from '@/sync/domains/automations/automationDefinitionProjection';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
    createPluginEventAutomationPrivateDetailReader,
    pluginEventAutomationEditSeedFromDraftInput,
    readHealthCheckMonitorPlacementEditSeed,
    readPluginEventAutomationEditSeed,
    readPluginEventAutomationPrivateDetail,
} from '@/sync/domains/automations/pluginEventAutomationEditSeed';

const triggerId = AutomationTriggerIdSchema.parse('trigger-event-1');
await loadSyncSingletonForTests();

function eventDefinition(
    revision = 4,
    observationKind: 'checkpointedPull' | 'socket' = 'checkpointedPull',
    storedFields: Readonly<Record<string, PluginJsonValueV2>> = {},
    eventRef = { pluginId: 'acme.github', localId: 'issue-opened' },
    sourceContractVersion = 3,
) {
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('11111111-1111-4111-8111-111111111111');
    const triggerDefinitionEnvelope = JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: 'plain',
        binding: {
            v: 1,
            automationId: 'automation-1',
            triggerId,
            triggerRevision: revision,
            triggerKind: 'pluginEvent',
            eventRef,
            sourceSelectorId,
        },
        definition: {
            v: 1,
            sourceInstanceId: 'repository:42',
            sourceConfig: { repository: 'acme/widgets' },
            displayLabel: 'acme/widgets',
            filter: null,
            maximumObservationAgeMs: null,
            ...storedFields,
        },
    }));
    const detail = AutomationDefinitionDetailSchema.parse({
        id: 'automation-1', name: 'Repository triage', description: null, enabled: true,
        targetType: 'newSession', existingSessionId: null, templateVersion: 7,
        lastRunAt: null, createdAt: 1, updatedAt: 2,
        assignments: [{ machineId: 'machine-1', enabled: true, priority: 100, updatedAt: null }],
        triggers: [{
            id: triggerId, revision, enabled: false, createdAt: 1, updatedAt: 2, kind: 'pluginEvent',
            eventRef, sourceSelectorId, sourceContractVersion,
            observation: {
                kind: observationKind,
                watcher: {
                    machineId: 'machine-1', machineInstallationId: 'installation-1',
                    pluginId: eventRef.pluginId, materializationId: 'github-1',
                },
            },
            sourceStatus: null, sourceCatalogStatus: null, triggerDefinitionEnvelope,
        }],
        executionRecipe: {
            v: 1, templateVersion: 7,
            template: { t: 'plain', v: { v: 1, prompt: 'Review the issue.' } },
            triggerEvidence: null,
            target: {
                kind: 'newSession',
                spawn: {
                    executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
                    directory: { kind: 'path', path: '/workspace' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                },
            },
        },
    });
    return createAutomationDefinitionFromDetail(detail);
}

describe('pluginEventAutomationEditSeed', () => {
    it('reads a check in both placements, with the source it can go back to', async () => {
        const subject = { kind: 'environment', environmentId: 'environment-1' } as const;
        const check = {
            checkId: 'ready',
            kind: { pluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId, localId: 'http' },
            binding: { kind: 'healthCheck' }, config: { endpoint: 'https://service.example/ready', expectStatus: 204 },
            periodMs: 60_000, consecutiveFailuresBeforeAlerting: 2,
        } satisfies HealthCheckDefinitionV1;
        const source = {
            sourceInstanceId: createHealthCheckSourceInstanceIdV1(subject),
            sourceConfig: { v: 1, subject, checks: [check] },
            displayLabel: 'Service readiness',
        };
        const machine = eventDefinition(4, 'checkpointedPull', source, HEALTH_CHECK_EVENT_REFS_V1.status, 1);
        if (machine.detail.kind !== 'available') throw new Error('Expected Machine detail');
        const seed = readHealthCheckMonitorPlacementEditSeed(machine, triggerId, { mode: 'plain' });
        if (seed?.placement !== 'machine') throw new Error('Expected Machine placement seed');
        expect(seed).toMatchObject({ homeChecks: [], source: { triggerId, revision: 4, enabled: false, config: source.sourceConfig,
            trigger: { ...source, kind: 'pluginEvent', eventRef: HEALTH_CHECK_EVENT_REFS_V1.status, sourceContractVersion: 1,
                filter: null, maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: {
                    machineId: 'machine-1', pluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId, materializationId: 'github-1' } } } } });
        const homeTriggerId = AutomationTriggerIdSchema.parse('trigger-home-1');
        const request = buildHealthCheckMonitorPlacementInputV1({ automationId: seed.automationId, triggerId: homeTriggerId,
            expectedRevision: null, check, timeoutMs: 4_000 });
        if (!request) throw new Error('Expected Home placement request');
        const detail = machine.detail.value;
        const homeOf = (sourceSelectorId: string) => createAutomationDefinitionFromDetail(AutomationDefinitionDetailSchema.parse({
            ...detail,
            triggers: [...detail.triggers, {
                ...detail.triggers[0], id: homeTriggerId, revision: 5, enabled: true, eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor,
                sourceSelectorId, observation: { kind: 'checkpointedPull', watcher: null },
                triggerDefinitionEnvelope: JSON.stringify({ v: 1, definition: request.definition, consecutiveFailures: 0 }),
            }],
        }));
        const home = homeOf('11111111-1111-4111-8111-111111111111');
        expect(readHealthCheckMonitorPlacementEditSeed(home, homeTriggerId, { mode: 'plain' })).toEqual({
            automationId: machine.id, triggerId: homeTriggerId, expectedRevision: 5, enabled: true,
            placement: 'home', definition: request.definition, state: {}, machineSource: { ...seed.source, originalCheckId: undefined,
                waitingCheckId: 'ready', waitsForThisCheck: true },
        });
        // A source that is off and gave the Home another check is no place to put this one.
        const elsewhere = readHealthCheckMonitorPlacementEditSeed(homeOf('22222222-2222-4222-8222-222222222222'), homeTriggerId, { mode: 'plain' });
        expect(elsewhere).toMatchObject({ placement: 'home' });
        expect(elsewhere).not.toHaveProperty('machineSource');
        expect(readHealthCheckMonitorPlacementEditSeed(home, triggerId, { mode: 'plain' })).toMatchObject({
            homeChecks: [] });
        expect(readPluginEventAutomationEditSeed(home, homeTriggerId, { mode: 'plain' })).toBeNull();

        const original = readPluginEventAutomationPrivateDetail(machine, triggerId, { mode: 'plain' });
        const [machineTrigger] = detail.triggers;
        if (!original || machineTrigger.kind !== 'pluginEvent' || home.detail.kind !== 'available') throw new Error('Expected both check definitions');
        const predecessorRoot = new Uint8Array(32).fill(17);
        const envelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'e2ee', material: { type: 'contentRoot', contentRoot: predecessorRoot },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            randomBytes: length => new Uint8Array(length).fill(31),
            binding: { v: 1, automationId: machine.id, triggerId, triggerRevision: machineTrigger.revision,
                triggerKind: 'pluginEvent', eventRef: machineTrigger.eventRef,
                sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(machineTrigger.sourceSelectorId) },
            definition: original.storedDefinition,
        });
        const rotated = createAutomationDefinitionFromDetail({ ...home.detail.value, triggers: [
            { ...machineTrigger, triggerDefinitionEnvelope: JSON.stringify(envelope) }, home.detail.value.triggers[1]!,
        ] });
        const access = {
            mode: 'e2ee' as const,
            material: { type: 'contentRoot' as const, contentRoot: new Uint8Array(32).fill(18) },
            readPredecessorHistory: async () => ({ legacyContentKey: new Uint8Array(32), predecessorContentRoots: [predecessorRoot.slice()] }),
        };
        const reader = createPluginEventAutomationPrivateDetailReader(access);
        try {
            expect(await reader.readEditAndPlacementSeed(rotated, triggerId)).toMatchObject({
                editSeed: { triggerId },
                placementSeed: { placement: 'machine', sealed: true, source: seed.source },
            });
            expect(await reader.readPlacementSeed(rotated, homeTriggerId)).toMatchObject({
                placement: 'home', machineSource: { ...seed.source, waitingCheckId: 'ready', waitsForThisCheck: true },
            });
        } finally {
            reader.dispose();
        }
    });

    it('retains observation-only intent when reopening a definition without an execution recipe', () => {
        const definition = eventDefinition();
        if (definition.detail.kind !== 'available') throw new Error('Expected private detail');
        const { executionRecipe: _recipe, ...detail } = definition.detail.value;
        const observation = createAutomationDefinitionFromDetail(AutomationDefinitionDetailSchema.parse({ ...detail,
            targetType: null, assignments: [], observationOnly: { kind: 'observationOnly', templateVersion: detail.templateVersion } }));
        expect(readPluginEventAutomationEditSeed(observation, triggerId, { mode: 'plain' })?.source.observationOnly)
            .toEqual({ kind: 'observationOnly' });
    });
    it('opens retained event definitions without discarding opaque source config', () => {
        const sourceConfig = { repository: 'acme/widgets', retired: { nativeField: 'opaque-source-value' } };
        const definition = eventDefinition(4, 'checkpointedPull', { sourceConfig, retired: { enabled: true } });
        const privateDetail = readPluginEventAutomationPrivateDetail(definition, triggerId, { mode: 'plain' });
        expect(privateDetail?.storedDefinition).toEqual({
            v: 1, sourceInstanceId: 'repository:42', sourceConfig, displayLabel: 'acme/widgets', filter: null, maximumObservationAgeMs: null,
        });
        expect(readPluginEventAutomationEditSeed(definition, triggerId, { mode: 'plain' })?.source.sourceConfig).toEqual(sourceConfig);
    });
    it('reopens the retained private trigger for both saved observations and the editor after rotation', async () => {
        const fixture = eventDefinition(4, 'checkpointedPull', {
            strangersCanWrite: false, defaultApprovalProfileId: null,
        });
        expect(readPluginEventAutomationEditSeed(fixture, triggerId, { mode: 'plain' })).toMatchObject({
            source: { strangersCanWrite: false }, defaultApprovalProfileId: null,
        });
        if (fixture.detail.kind !== 'available') throw new Error('Expected private detail fixture');
        const [trigger] = fixture.detail.value.triggers;
        const original = readPluginEventAutomationPrivateDetail(fixture, triggerId, { mode: 'plain' });
        if (trigger.kind !== 'pluginEvent' || !original) throw new Error('Expected plugin trigger fixture');
        const predecessorRoot = new Uint8Array(32).fill(17);
        const triggerDefinitionEnvelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'e2ee', material: { type: 'contentRoot', contentRoot: predecessorRoot },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            randomBytes: length => new Uint8Array(length).fill(31),
            binding: { v: 1, automationId: fixture.id, triggerId, triggerRevision: trigger.revision,
                triggerKind: 'pluginEvent', eventRef: trigger.eventRef,
                sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(trigger.sourceSelectorId) },
            definition: original.storedDefinition,
        });
        const definition = createAutomationDefinitionFromDetail({ ...fixture.detail.value, triggers: [
            { ...trigger, triggerDefinitionEnvelope: JSON.stringify(triggerDefinitionEnvelope) },
        ] });
        const access = {
            mode: 'e2ee' as const,
            material: { type: 'contentRoot' as const, contentRoot: new Uint8Array(32).fill(18) },
            predecessorHistory: { legacyContentKey: new Uint8Array(32), predecessorContentRoots: [predecessorRoot] },
        };
        expect(readPluginEventAutomationPrivateDetail(definition, triggerId, access)?.storedDefinition).toEqual(original.storedDefinition);
        expect(readPluginEventAutomationEditSeed(definition, triggerId, access)?.source.sourceConfig).toEqual(original.storedDefinition.sourceConfig);
        const selected = access.predecessorHistory;
        const readPredecessorHistory = vi.fn(async () => selected);
        const reader = createPluginEventAutomationPrivateDetailReader({ mode: access.mode, material: access.material, readPredecessorHistory });
        try {
            await expect(reader.readEditSeed(definition, triggerId)).resolves.toMatchObject({
                source: { sourceConfig: original.storedDefinition.sourceConfig, strangersCanWrite: false },
                defaultApprovalProfileId: null,
            });
            await expect(reader.read(definition, triggerId)).resolves.toMatchObject({ storedDefinition: original.storedDefinition });
            expect(readPredecessorHistory).toHaveBeenCalledTimes(1);
        } finally { reader.dispose(); }
        expect(predecessorRoot).toEqual(new Uint8Array(32));
    });
    it.each(['available', 'unloaded'] as const)('opens a saved event through Sync currentness, acquiring private content only when needed (%s)', async detailKind => {
        const { sync } = await import('@/sync/sync');
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        const { storage } = await import('@/sync/domains/state/storage');
        const owner = sync as unknown as {
            credentials: import('@/auth/storage/tokenStorage').AuthCredentials | undefined;
            appliedServerTarget: { serverId: string; serverUrl: string; generation: number } | null;
            getAutomationPluginEventEditSeed(automationId: string, triggerId: string): Promise<unknown>;
        };
        const previousCredentials = owner.credentials;
        const previousTarget = owner.appliedServerTarget;
        const previousAutomations = storage.getState().automations;
        const definition = eventDefinition();
        if (definition.detail.kind !== 'available') throw new Error('Expected private detail');
        storage.setState({ automations: { [definition.id]: detailKind === 'available' ? definition
            : { ...definition, detail: { kind: 'unloaded', templateVersion: definition.templateVersion } } } });
        // apiSocket's prepared request is the network boundary; API parsing, currentness and opening stay real.
        const paths: string[] = [];
        const answer = (path: string) => {
            paths.push(path);
            return new Response(JSON.stringify(path === '/v1/account/encryption/currentness'
                ? { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }
                : definition.detail.kind === 'available' ? definition.detail.value : null), { status: 200 });
        };
        function request(path: string): Promise<Response>;
        function request<T>(path: string, init: unknown, options: unknown, consumeResponse: (response: Response) => Promise<T>): Promise<T>;
        async function request<T>(path: string, _init?: unknown, _options?: unknown, consumeResponse?: (response: Response) => Promise<T>) {
            return consumeResponse ? await consumeResponse(answer(path)) : answer(path);
        }
        const transport = vi.spyOn(apiSocket, 'createRequestForPreparedTarget').mockReturnValue(request);
        owner.credentials = { token: 'event-authoring-token' };
        owner.appliedServerTarget = { serverId: 'event-authoring-home', serverUrl: 'https://event-authoring.test', generation: 0 };
        try {
            await expect(owner.getAutomationPluginEventEditSeed('automation-1', triggerId)).resolves.toMatchObject({
                triggerId, expectedTriggerRevision: 4, source: { sourceInstanceId: 'repository:42', sourceConfig: { repository: 'acme/widgets' } },
            });
            expect(paths.filter(path => path === '/v3/automations/automation-1')).toHaveLength(detailKind === 'available' ? 0 : 1);
            expect(paths.filter(path => path === '/v1/account/encryption/currentness')).toHaveLength(1);
        } finally {
            transport.mockRestore();
            owner.credentials = previousCredentials;
            owner.appliedServerTarget = previousTarget;
            storage.setState({ automations: previousAutomations });
        }
    });
    it('opens and seeds only the explicitly requested trigger identity and revision', () => {
        const definition = eventDefinition();
        const privateDetail = readPluginEventAutomationPrivateDetail(definition, triggerId, { mode: 'plain' });
        const seed = readPluginEventAutomationEditSeed(definition, triggerId, { mode: 'plain' });

        expect(privateDetail?.storedDefinition.displayLabel).toBe('acme/widgets');
        expect(seed).toMatchObject({
            automationId: 'automation-1',
            triggerId: 'trigger-event-1', expectedTriggerRevision: 4, enabled: false,
            eventRef: { pluginId: 'acme.github', localId: 'issue-opened' },
            source: { sourceInstanceId: 'repository:42', sourceContractVersion: 3 },
            observation: {
                kind: 'checkpointedPull',
                watcherMaterializationRef: { machineId: 'machine-1', pluginId: 'acme.github', materializationId: 'github-1' },
            },
        });
        expect(readPluginEventAutomationEditSeed(definition, 'another-trigger', { mode: 'plain' })).toBeNull();
    });

    it('rejects a summary/detail revision that no longer matches the private binding', () => {
        const definition = eventDefinition();
        const stale = {
            ...definition,
            triggers: definition.triggers.map((trigger) => ({ ...trigger, revision: trigger.revision + 1 })),
        };
        expect(readPluginEventAutomationPrivateDetail(stale, triggerId, { mode: 'plain' })).toBeNull();
    });

    it('rehydrates a socket trigger as a watcher arm without inventing webhook fields', () => {
        const seed = readPluginEventAutomationEditSeed(
            eventDefinition(4, 'socket'),
            triggerId,
            { mode: 'plain' },
        );

        expect(seed?.observation).toEqual({
            kind: 'socket',
            watcherMaterializationRef: {
                machineId: 'machine-1',
                pluginId: 'acme.github',
                materializationId: 'github-1',
            },
        });
        expect(seed?.observation).not.toHaveProperty('webhookEndpointId');

        const draft = pluginEventAutomationEditSeedFromDraftInput({
            automationId: 'automation-draft',
            triggerId: 'trigger-draft',
            value: {
                kind: 'pluginEvent',
                enabled: true,
                eventRef: { pluginId: 'acme.github', localId: 'issue-opened' },
                sourceInstanceId: 'repository:42',
                sourceContractVersion: 3,
                sourceConfig: { repository: 'acme/widgets' },
                displayLabel: 'acme/widgets',
                observationTransport: {
                    kind: 'socket',
                    watcherMaterializationRef: {
                        machineId: 'machine-1',
                        pluginId: 'acme.github',
                        materializationId: 'github-1',
                    },
                },
                filter: null,
                maximumObservationAgeMs: null,
            },
        });
        expect(draft.observation).toEqual({
            kind: 'socket',
            watcherMaterializationRef: {
                machineId: 'machine-1',
                pluginId: 'acme.github',
                materializationId: 'github-1',
            },
        });
    });

    it.each([
        ['github:installation:123', { webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAQ', sourceInstanceId: 'github:installation:123' }],
        ['repository:42', undefined],
    ])('keeps the endpoint another instance routes to (%s) when a webhook trigger is reopened', (routing, webhookEndpoint) => {
        const draft = pluginEventAutomationEditSeedFromDraftInput({
            automationId: 'automation-draft',
            triggerId: 'trigger-draft',
            value: {
                kind: 'pluginEvent', enabled: true, eventRef: { pluginId: 'acme.github', localId: 'issue-opened' },
                sourceInstanceId: 'repository:42', sourceContractVersion: 3, sourceConfig: { repository: 'acme/widgets' },
                displayLabel: 'acme/widgets', filter: null, maximumObservationAgeMs: null,
                observationTransport: {
                    kind: 'durablePush', webhookEndpointId: PluginWebhookEndpointIdV1Schema.parse('wh_ep_AAAAAAAAAAAAAAAAAAAAAQ'),
                    webhookRoutingSourceInstanceId: routing,
                    endpointMaterializationRef: { machineId: 'machine-1', pluginId: 'acme.github', materializationId: 'github-1' },
                },
            },
        });
        expect(draft.source.webhookEndpoint).toEqual(webhookEndpoint);
    });
});
