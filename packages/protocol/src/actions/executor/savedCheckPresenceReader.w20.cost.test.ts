import { describe, expect, it, vi } from 'vitest';
import {
  AutomationDefinitionDetailSchema,
  AutomationDefinitionListRequestSchema,
  HomeMonitorStoredAutomationDefinitionV1Schema,
  type AutomationDefinitionDetail,
  type AutomationDefinitionListRequest,
} from '../../automations/automationApiV3.js';
import {
  HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1,
  HEALTH_CHECK_EVENT_REFS_V1,
  HOME_MONITOR_EVENT_REFS_V1,
} from '../../deployments/healthCheckV1.js';
import {
  HEALTH_CHECK_EVENT_SOURCE_SELECTION_V1,
  isHealthCheckEventSourceV1,
  isMachineHealthCheckEventSourceV1,
} from '../../deployments/healthCheckSourceV1.js';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '../../automations/automationTriggerDefinitionStoredContent.js';
import { AutomationSourceSelectorIdV1Schema } from '../../automations/automationEventDeclarationV1.js';
import { createAccountSavedCheckPresenceReaderV1 } from './workflowTriggerAccountHost.js';

function makeUnrelated(id: string): AutomationDefinitionDetail {
  return AutomationDefinitionDetailSchema.parse({
    id,
    name: `Unrelated ${id}`,
    description: null,
    enabled: true,
    targetType: null,
    existingSessionId: null,
    templateVersion: 1,
    lastRunAt: null,
    createdAt: 1,
    updatedAt: 1,
    assignments: [],
    managedTarget: null,
    observationOnly: { kind: 'observationOnly', templateVersion: 1 },
    triggers: [],
  });
}

function makeHomeMonitor(id: string): AutomationDefinitionDetail {
  return AutomationDefinitionDetailSchema.parse({
    ...makeUnrelated(id),
    name: 'Home Monitor',
    triggers: [{
      id: '11111111-1111-4111-8111-111111111111',
      revision: 1,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
      kind: 'pluginEvent',
      eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor,
      sourceSelectorId: '22222222-2222-4222-8222-222222222222',
      sourceContractVersion: 1,
      observation: { kind: 'checkpointedPull', watcher: null },
      sourceStatus: null,
      sourceCatalogStatus: null,
      triggerDefinitionEnvelope: JSON.stringify(HomeMonitorStoredAutomationDefinitionV1Schema.parse({
        v: 1,
        definition: {
          kind: 'http',
          target: { endpoint: 'https://status.example.test/health', expectStatus: 200 },
          intervalSeconds: 300,
          timeoutMs: 1000,
          consecutiveFailuresBeforeAlerting: 1,
        },
      })),
    }],
  });
}

function makeMachineCheck(id: string): AutomationDefinitionDetail {
  const triggerId = '33333333-3333-4333-8333-333333333333';
  const sourceSelectorId = '44444444-4444-4444-8444-444444444444';
  return AutomationDefinitionDetailSchema.parse({
    ...makeUnrelated(id),
    name: 'Machine Check',
    triggers: [{
      id: triggerId,
      revision: 1,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
      kind: 'pluginEvent',
      eventRef: HEALTH_CHECK_EVENT_REFS_V1.status,
      sourceSelectorId,
      sourceContractVersion: 1,
      observation: { kind: 'checkpointedPull', watcher: null },
      sourceStatus: null,
      sourceCatalogStatus: null,
      triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: 'plain',
        binding: {
          v: 1,
          automationId: id,
          triggerId,
          triggerRevision: 1,
          triggerKind: 'pluginEvent',
          eventRef: HEALTH_CHECK_EVENT_REFS_V1.status,
          sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(sourceSelectorId),
        },
        definition: {
          v: 1,
          sourceInstanceId: `health:test:${id}`,
          sourceConfig: {
            v: 1,
            subject: { kind: 'machineService', machineId: 'mach-1', serviceId: 'svc-1' },
            checks: [{
              checkId: 'c1',
              kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' },
              binding: { kind: 'healthCheck' },
              periodMs: 60_000,
              consecutiveFailuresBeforeAlerting: 1,
              config: { endpoint: 'https://api.example.test/health', expectStatus: 200 },
            }],
          },
          displayLabel: 'API Check',
          filter: null,
          maximumObservationAgeMs: null,
        },
      })),
    }],
  });
}

function createServerListDetails(rows: readonly AutomationDefinitionDetail[]) {
  const requests: Partial<AutomationDefinitionListRequest>[] = [];
  const listDetails = vi.fn(async (input: Readonly<Partial<AutomationDefinitionListRequest>>) => {
    requests.push(input);
    const parsed = AutomationDefinitionListRequestSchema.parse(input);
    const health = parsed.healthCheckSources;
    const includeHome = health !== undefined && 'includeHomeMonitors' in health && health.includeHomeMonitors === true;
    const filtered = !health ? rows : rows.filter(row => row.triggers.some(trigger => {
      if (trigger.kind !== 'pluginEvent') return false;
      if (trigger.sourceContractVersion !== HEALTH_CHECK_EVENT_SOURCE_SELECTION_V1.sourceContractVersion) return false;
      return includeHome ? isHealthCheckEventSourceV1(trigger) : isMachineHealthCheckEventSourceV1(trigger);
    }));
    const offset = parsed.cursor ? Number(parsed.cursor) : 0;
    const limit = Math.min(parsed.limit, 5);
    const page = filtered.slice(offset, offset + limit);
    const nextCursor = offset + limit < filtered.length ? String(offset + limit) : null;
    return { automations: page, nextCursor };
  });
  return { listDetails, requests };
}

describe('W20-F1 createAccountSavedCheckPresenceReaderV1 server-filtered presence at N=2 and N=20', () => {
  for (const n of [2, 20]) {
    it(`returns absent in 1 limit:1 query with 0 rows and 0 decrypts for N=${n} unrelated Automations`, async () => {
      const rows = Array.from({ length: n }, (_, i) => makeUnrelated(`auto-${i}`));
      const { listDetails, requests } = createServerListDetails(rows);
      const resolveEncryption = vi.fn(async () => ({ kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } }));

      const reader = createAccountSavedCheckPresenceReaderV1({
        automations: { listDetails },
        resolveEncryption,
      });

      expect(await reader()).toBe('absent');
      expect(requests).toEqual([{ healthCheckSources: { includeHomeMonitors: true }, limit: 1 }]);
      expect(resolveEncryption).not.toHaveBeenCalled();
    });

    it(`reports present for Home-Monitor-only and Machine-Check-only Accounts with N=${n} unrelated Automations`, async () => {
      const unrelated = Array.from({ length: n }, (_, i) => makeUnrelated(`auto-${i}`));

      const homeServer = createServerListDetails([...unrelated, makeHomeMonitor('home-1')]);
      const homeEncrypt = vi.fn(async () => ({ kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } }));
      const homeReader = createAccountSavedCheckPresenceReaderV1({
        automations: { listDetails: homeServer.listDetails },
        resolveEncryption: homeEncrypt,
      });
      expect(await homeReader()).toBe('present');
      expect(homeServer.requests).toEqual([{ healthCheckSources: { includeHomeMonitors: true }, limit: 1 }]);
      expect(homeEncrypt).not.toHaveBeenCalled();

      const machineServer = createServerListDetails([...unrelated, makeMachineCheck('mach-1')]);
      const machineEncrypt = vi.fn(async () => ({ kind: 'available' as const, witness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } }));
      const machineReader = createAccountSavedCheckPresenceReaderV1({
        automations: { listDetails: machineServer.listDetails },
        resolveEncryption: machineEncrypt,
      });
      expect(await machineReader()).toBe('present');
      expect(machineServer.requests).toEqual([{ healthCheckSources: { includeHomeMonitors: true }, limit: 1 }]);
    });
  }
});
