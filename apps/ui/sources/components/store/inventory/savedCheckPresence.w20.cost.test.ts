import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AutomationDefinitionDetailSchema,
  HomeMonitorStoredAutomationDefinitionV1Schema,
} from '@happier-dev/protocol/automations/automationApiV3';
import {
  HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1,
  HEALTH_CHECK_EVENT_REFS_V1,
  HOME_MONITOR_EVENT_REFS_V1,
} from '@happier-dev/protocol/deployments/healthCheckV1';
import {
  isHealthCheckEventSourceV1,
  isMachineHealthCheckEventSourceV1,
} from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventDeclarationV1';
import { standardCleanup } from '@/dev/testkit';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storage');
const { listSavedServiceCheckOptions, readSavedCheckPresence } = await import('./savedCheckOptions');
const { readAutomationDefinitionDetailsDemand } = await import('@/sync/domains/automations/automationReadDemand');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');

afterEach(async () => {
  standardCleanup();
  await account.reset();
  rpc.reset();
});

function unrelatedAutomation(id: string) {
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

function homeMonitorAutomation(id: string) {
  return AutomationDefinitionDetailSchema.parse({
    ...unrelatedAutomation(id),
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
          target: { endpoint: 'https://status.example.test/ready', expectStatus: 200 },
          intervalSeconds: 300,
          timeoutMs: 1000,
          consecutiveFailuresBeforeAlerting: 1,
        },
      })),
    }],
  });
}

function machineCheckAutomation(id: string) {
  const triggerId = AutomationTriggerIdSchema.parse('33333333-3333-4333-8333-333333333333');
  const sourceSelectorId = '44444444-4444-4444-8444-444444444444';
  return AutomationDefinitionDetailSchema.parse({
    ...unrelatedAutomation(id),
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
          sourceInstanceId: `health:ui:${id}`,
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

function answerQuery(rows: readonly ReturnType<typeof unrelatedAutomation>[]) {
  return {
    'POST /v3/automations/query': {
      select: (input: unknown) => {
        const query = input as {
          limit?: number;
          cursor?: string;
          healthCheckSources?: { includeHomeMonitors?: boolean };
        };
        const health = query.healthCheckSources;
        const filtered = !health ? rows : rows.filter(row => row.triggers.some(trigger => {
          if (trigger.kind !== 'pluginEvent') return false;
          return health.includeHomeMonitors ? isHealthCheckEventSourceV1(trigger) : isMachineHealthCheckEventSourceV1(trigger);
        }));
        const offset = query.cursor ? Number(query.cursor) : 0;
        const limit = Math.min(query.limit ?? 5, 5);
        const page = filtered.slice(offset, offset + limit);
        const nextCursor = offset + limit < filtered.length ? String(offset + limit) : null;
        return { body: { automations: page, nextCursor } };
      },
    },
  };
}

describe('W20-F1 UI readSavedCheckPresence (server-filtered limit:1, no global detail demand)', () => {
  for (const n of [2, 20]) {
    it(`returns absent in 1 limit:1 filtered query without activating global details demand (N=${n})`, async () => {
      const rows = Array.from({ length: n }, (_, i) => unrelatedAutomation(`auto-${i}`));
      let demandObservedDuringQuery = false;
      await account.restore({
        serverIdentityId: `srv_w20_f1_ui_none_${n}`,
        machines: [],
        httpAnswers: {
          'POST /v3/automations/query': {
            select: (input: unknown) => {
              const life = captureActiveServerAccountScopeLifetime();
              if (life && readAutomationDefinitionDetailsDemand(life)) demandObservedDuringQuery = true;
              return answerQuery(rows)['POST /v3/automations/query'].select(input);
            },
          },
        },
      });
      const lifetime = captureActiveServerAccountScopeLifetime()!;
      const reads = () => account.home.requests.filter(request => request.path.split('?')[0] === '/v3/automations/query');
      const beforeCount = reads().length;

      expect(await readSavedCheckPresence(lifetime)).toBe('absent');

      const queryRequests = reads().slice(beforeCount);
      expect(queryRequests).toHaveLength(1);
      expect(queryRequests[0]?.input).toMatchObject({
        details: true,
        limit: 1,
        healthCheckSources: { includeHomeMonitors: true },
      });
      expect(demandObservedDuringQuery).toBe(false);
      expect(readAutomationDefinitionDetailsDemand(lifetime)).toBe(false);
      expect(Object.keys(storage.getState().automations)).toEqual([]);
    });

    it(`reports present for Home-Monitor-only and Machine-Check-only Accounts (N=${n})`, async () => {
      const unrelated = Array.from({ length: n }, (_, i) => unrelatedAutomation(`auto-${i}`));

      await account.restore({
        serverIdentityId: `srv_w20_f1_ui_home_${n}`,
        machines: [],
        httpAnswers: answerQuery([...unrelated, homeMonitorAutomation('home-1')]),
      });
      expect(await readSavedCheckPresence(captureActiveServerAccountScopeLifetime()!)).toBe('present');

      await account.reset();
      await account.restore({
        serverIdentityId: `srv_w20_f1_ui_mach_${n}`,
        machines: [],
        httpAnswers: answerQuery([...unrelated, machineCheckAutomation('mach-1')]),
      });
      expect(await readSavedCheckPresence(captureActiveServerAccountScopeLifetime()!)).toBe('present');
    });
  }

  it('fails closed to unavailable when the server returns an unparseable Check row', async () => {
    const unparseableRow = {
      ...unrelatedAutomation('unparseable-check-1'),
      triggers: [{ kind: 'futureTriggerKind' }],
    };
    await account.restore({
      serverIdentityId: 'srv_w20_f1_ui_unparseable_only',
      machines: [],
      httpAnswers: {
        'POST /v3/automations/query': {
          select: () => ({ body: { automations: [unparseableRow], nextCursor: null } }),
        },
      },
    });
    const lifetime = captureActiveServerAccountScopeLifetime()!;

    expect(await readSavedCheckPresence(lifetime)).toBe('unavailable');
    expect(readAutomationDefinitionDetailsDemand(lifetime)).toBe(false);
  });

  it('aborts the in-flight automations query when readSavedCheckPresence or listSavedServiceCheckOptions is cancelled', async () => {
    for (const kind of ['presence', 'options'] as const) {
      let queryStarted!: () => void;
      const started = new Promise<void>(resolve => { queryStarted = resolve; });
      let observedRequestAborted = false;
      await account.reset();
      await account.restore({
        serverIdentityId: `srv_w20_f1_ui_cancel_${kind}`,
        machines: [],
        httpAnswers: {
          'POST /v3/automations/query': {
            select: (_input: unknown, request: Readonly<{ signal?: AbortSignal | null }>) => new Promise((_resolve, reject) => {
              const reqSignal = request.signal;
              queryStarted();
              if (reqSignal?.aborted) {
                observedRequestAborted = true;
                reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
                return;
              }
              reqSignal?.addEventListener('abort', () => {
                observedRequestAborted = true;
                reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
              }, { once: true });
            }),
          },
        },
      });
      const lifetime = captureActiveServerAccountScopeLifetime()!;
      const abortController = new AbortController();
      const pending = kind === 'presence'
        ? readSavedCheckPresence(lifetime, abortController.signal)
        : listSavedServiceCheckOptions({ serverId: lifetime.scope.serverId }, abortController.signal);
      await started;
      abortController.abort();
      if (kind === 'presence') {
        expect(await pending).toBe('unavailable');
      } else {
        await expect(pending).rejects.toThrow();
      }
      expect(observedRequestAborted).toBe(true);
    }
  });
});
