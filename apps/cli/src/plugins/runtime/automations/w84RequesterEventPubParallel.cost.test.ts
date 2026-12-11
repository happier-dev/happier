import { describe, expect, it, vi } from 'vitest';
import { MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const tracker = vi.hoisted(() => ({
  admitActive: 0,
  admitPeak: 0,
  defAdmitActive: 0,
  defAdmitPeak: 0,
  overlapWithRefresh: false,
  refreshInFlight: false,
}));

vi.mock('@/daemon/sessionEncryption/requesterAccountActionContext', () => ({
  readRequesterAccountActionContext: vi.fn(() => ({
    serverHttpBaseUrl: 'http://w84-requester.test',
    credentials: { token: 'req-tok', encryption: null },
  })),
}));

vi.mock('@/api/client/serverHttpBaseUrl', () => ({
  runWithServerHttpBaseUrl: vi.fn(async (_url: string, fn: () => Promise<unknown>) => await fn()),
}));

vi.mock('../reload/runtimeLease', () => ({
  acquireAuthoritativePluginRuntimeRegistryLease: vi.fn(async () => ({
    registry: {
      contributes: {
        events: [{
          pluginId: 'happier.machine-services',
          definition: {
            kind: 'event',
            localId: 'backup-succeeded',
            automation: { source: { setupActionRef: { pluginId: 'happier.machine-services', localId: 'setup-backup' } } },
          },
        }],
      },
      activateContributionsOnDemand: vi.fn(async () => {}),
      readPluginOccurrenceId: vi.fn(() => 'occ-1'),
      readPluginSourceCustody: vi.fn(() => ({ kind: 'bundled_first_party', packagedRuntime: { kind: 'cli_version_root', versionRootId: 'v1' } })),
      isPluginOccurrenceCurrent: vi.fn(() => true),
    },
    resolveCurrentPluginMaterializationRef: vi.fn(() => ({
      pluginId: 'happier.machine-services',
      machineId: 'mach-1',
      materializationId: 'mat-1',
    })),
    release: vi.fn(async () => {}),
  })),
}));

vi.mock('@happier-dev/plugins-machine-services/native-events', () => ({
  projectMachineServiceObservation: vi.fn(() => ({
    eventRef: { pluginId: 'happier.machine-services', localId: 'backup-succeeded' },
    observationReceivedAt: 1000,
  })),
  projectMachineServiceObservationForSource: vi.fn((_obs: unknown, def: { triggerId: string }) => ({
    eventRef: { pluginId: 'happier.machine-services', localId: 'backup-succeeded' },
    sourceId: def.triggerId,
  })),
  projectNativeEventObservationAdmissionInput: vi.fn((obs: unknown) => ({ obs })),
}));

vi.mock('./automationEventAdoptedDefinitionSetHost', () => ({
  createAutomationEventStoredDefinitionsHttpTransportV1: vi.fn(() => ({ read: vi.fn(async () => ({ definitions: [] })) })),
  createAutomationEventAdoptedDefinitionSetHostV1: vi.fn(() => ({
    refresh: vi.fn(async () => {
      tracker.refreshInFlight = true;
      await delay(25);
      tracker.refreshInFlight = false;
    }),
    readPublicProjection: vi.fn(() => ({
      kind: 'available',
      definitions: Array.from({ length: 5 }, (_, i) => ({
        automationId: `auto-${i}`,
        triggerId: `trig-${i}`,
        triggerRevision: 1,
        sourceSelectorId: `sel-${i}`,
      })),
    })),
  })),
}));

vi.mock('@/session/actions/createCliActionDeps', () => ({
  createCliActionDeps: vi.fn(() => ({
    automationEventAction: vi.fn(async (req: { input: { definitions: unknown[] } }) => {
      tracker.admitActive += 1;
      tracker.admitPeak = Math.max(tracker.admitPeak, tracker.admitActive);
      const isDef = req.input.definitions.length > 0;
      if (!isDef) {
        await delay(25);
        if (tracker.refreshInFlight) tracker.overlapWithRefresh = true;
      } else {
        tracker.defAdmitActive += 1;
        tracker.defAdmitPeak = Math.max(tracker.defAdmitPeak, tracker.defAdmitActive);
        await delay(25);
        tracker.defAdmitActive -= 1;
      }
      tracker.admitActive -= 1;
      return { ok: true };
    }),
  })),
}));

import { publishRequesterMachineServiceObservation } from './requesterMachineServicePublication';

describe('W84 requesterMachineServicePublication parallel admission cost contract', () => {
  it('overlaps native completion with owner.refresh and parallelizes per-definition admissions', async () => {
    tracker.admitActive = 0;
    tracker.admitPeak = 0;
    tracker.defAdmitActive = 0;
    tracker.defAdmitPeak = 0;
    tracker.overlapWithRefresh = false;
    tracker.refreshInFlight = false;

    await publishRequesterMachineServiceObservation({
      publisherCredentials: { token: 'pub-tok' },
      authorization: {
        token: 'auth-tok',
        binding: { requestId: 'req-1', accountId: 'acct-1', serverIdentityId: 'srv-1' },
      } as never,
      observation: {
        kind: MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1,
      } as never,
    });

    expect(tracker.overlapWithRefresh).toBe(true);
    expect(tracker.defAdmitPeak).toBeGreaterThanOrEqual(4);
  });
});
