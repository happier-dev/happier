import { describe, expect, it } from 'vitest';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SOURCE_CONTRACT_VERSION } from '@happier-dev/database-protocol';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import type { AutomationEventSourceDefinitionV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { projectCollectorDatabaseFindingDemand, readCollectorDatabaseBindings } from './readCollectorDatabaseBindings';

describe('Environment Capture binding demand', () => {
    it('does not request Environment access when no Workbench source is armed', async () => {
        const host = { readEnvironment() { throw new Error('Unarmed observation attempted Environment access'); } };
        await expect(readCollectorDatabaseBindings(host as unknown as Parameters<typeof readCollectorDatabaseBindings>[0],
            'production', new AbortController().signal, new Set())).resolves.toEqual([]);
    });

    it('uses only adopted Workbench sources addressed to the collector Home and Machine', () => {
        const sourceScope = { serverId: 'home', machineId: 'collector' };
        const subject = projectAutomationDatabaseFindingSubjectV1(sourceScope.serverId, {
            kind: 'environment_binding', environmentId: 'production', address: { service: 'orders' },
        });
        const definition = {
            automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'trigger', triggerRevision: 1,
            eventRef: DATABASE_FINDING_EVENT_REF, sourceContractVersion: DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
            sourceInstanceId: 'finding-source', sourceSelectorId: '22222222-2222-4222-8222-222222222222',
            sourceConfig: { v: 1, subject, sourceScope }, filter: null, maximumObservationAgeMs: null,
            observationTransport: {
                kind: 'checkpointedPull', watcherMaterializationRef: {
                    pluginId: DATABASE_FINDING_EVENT_REF.pluginId, machineId: sourceScope.machineId, materializationId: 'installed',
                },
            },
        } satisfies AutomationEventSourceDefinitionV1;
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
