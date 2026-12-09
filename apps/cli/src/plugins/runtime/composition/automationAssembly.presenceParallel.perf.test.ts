import { describe, expect, it, vi } from 'vitest';
import type { PluginMachineMaterializationRefV1 } from '@happier-dev/protocol';
import type { ResolvedContributionRegistry } from '../../projection/registry/types';
import type { PluginSourceCustody } from '../sourceAuthority';

const state = vi.hoisted(() => ({
    definitions: [] as Array<Record<string, unknown>>,
    reportActive: 0,
    reportPeak: 0,
    reportCount: 0,
    admitActive: 0,
    admitPeak: 0,
    admitCount: 0,
}));

vi.mock('../automations/automationEventAdoptedDefinitionSetHost', () => ({
    createAutomationEventAdoptedDefinitionSetHostV1: () => ({
        reconcileCatalog: async () => ({ kind: 'adopted' as const, revision: 'rev-1', definitions: state.definitions }),
        readPublicProjection: (filter?: { definitions?: readonly { triggerId: string }[] }) => {
            const defs = filter?.definitions
                ? state.definitions.filter((d) => filter.definitions!.some((f) => f.triggerId === d.triggerId))
                : state.definitions;
            return { kind: 'available' as const, revision: 'rev-1', definitions: defs };
        },
        invalidate: () => {},
        readCurrentCheckpointedPullSource: async () => null,
    }),
}));

vi.mock('../automations/automationEventActionExecutor', () => ({
    createAutomationEventActionExecutor: () => async (req: { actionId: string }) => {
        if (req.actionId === 'automation.event.source.status.report') {
            state.reportActive += 1;
            state.reportPeak = Math.max(state.reportPeak, state.reportActive);
            state.reportCount += 1;
            await new Promise((resolve) => setTimeout(resolve, 15));
            state.reportActive -= 1;
            return { ok: true };
        }
        if (req.actionId === 'automation.event.admit') {
            state.admitActive += 1;
            state.admitPeak = Math.max(state.admitPeak, state.admitActive);
            state.admitCount += 1;
            await new Promise((resolve) => setTimeout(resolve, 15));
            state.admitActive -= 1;
            return { ok: true };
        }
        return { ok: true };
    },
}));

import { assembleAutomationRuntime } from './automationAssembly';

function createFixture(count: number) {
    const caller: PluginMachineMaterializationRefV1 = {
        pluginId: 'happier.machine.services',
        machineId: 'machine-host',
        materializationId: 'mat-1',
    };
    const custody = { kind: 'bundled' } as unknown as PluginSourceCustody;
    const activationTargets = [{
        pluginId: 'happier.machine.services',
        manifest: {
            contributes: {
                events: [
                    {
                        kind: 'event',
                        localId: 'machine-offline',
                        automation: {
                            eligible: true,
                            source: { supportedObservationTransports: ['checkpointedPull'] },
                        },
                    },
                    {
                        kind: 'event',
                        localId: 'machine-online',
                        automation: {
                            eligible: true,
                            source: { supportedObservationTransports: ['checkpointedPull'] },
                        },
                    },
                ],
            },
        },
    }] as unknown as ResolvedContributionRegistry['activationTargets'];

    state.definitions = Array.from({ length: count }, (_, i) => ({
        automationId: `auto-${i}`,
        triggerId: `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`,
        triggerRevision: 1,
        eventRef: { pluginId: 'happier.machine.services', localId: 'machine-offline' },
        sourceSelectorId: `22222222-2222-4222-8222-${String(i).padStart(12, '0')}`,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller },
        subject: { kind: 'machine', serverId: 'srv-1', machineId: `watched-machine-${i}` },
        sourceConfig: { serverId: 'srv-1', machineId: `watched-machine-${i}` },
    }));

    return { caller, custody, activationTargets };
}

describe('automationAssembly machine-presence bounded concurrency perf contracts', () => {
    it('fans out reportNativePresenceObservation, replayMachinePresence, and admitMachinePresenceOccurrences concurrently instead of serially', async () => {
        state.reportActive = 0;
        state.reportPeak = 0;
        state.reportCount = 0;
        state.admitActive = 0;
        state.admitPeak = 0;
        state.admitCount = 0;

        const count = 16;
        const { caller, custody, activationTargets } = createFixture(count);
        let readPresenceActive = 0;
        let readPresencePeak = 0;
        let readPresenceCount = 0;

        const assembly = assembleAutomationRuntime({
            credentials: { token: 'tok', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
            activationTargets,
            activatedPluginIds: new Set(['happier.machine.services']),
            resolveCurrentMaterialization: () => caller,
            readPluginOccurrenceId: () => 'occ-1',
            readPluginSourceCustody: () => custody,
            resolveConsumerLifecycle: () => ({ isCurrent: () => true, retirementSignal: new AbortController().signal }),
            revalidateCallerMaterialization: async () => true,
            revalidateCallerOccurrence: async () => true,
            readNativePresence: async (_def, target) => {
                readPresenceActive += 1;
                readPresencePeak = Math.max(readPresencePeak, readPresenceActive);
                readPresenceCount += 1;
                await new Promise((resolve) => setTimeout(resolve, 15));
                readPresenceActive -= 1;
                const index = Number(target.machineId.replace('watched-machine-', ''));
                return {
                    kind: 'present',
                    machineId: target.machineId,
                    transitions: null,
                    occurrences: [{
                        v: 1,
                        serverId: target.serverId,
                        machineId: target.machineId,
                        transition: 'offline',
                        revision: 5,
                        occurredAt: 1_700_000_000_000 + index,
                        definitions: [{
                            automationId: `auto-${index}`,
                            triggerId: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`,
                            triggerRevision: 1,
                            sourceSelectorId: `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`,
                        }],
                    }],
                };
            },
        });

        await assembly.refreshActivatedPlugin('happier.machine.services');

        expect(state.reportCount).toBe(count);
        expect(readPresenceCount).toBe(count);
        expect(state.admitCount).toBe(count);

        // Before fix: all 3 loops ran strictly serially (peak === 1 for every loop).
        // After fix: all 3 loops run with bounded concurrency (>= 4 concurrent, capped <= 8).
        expect(state.reportPeak).toBeGreaterThanOrEqual(4);
        expect(state.reportPeak).toBeLessThanOrEqual(8);
        expect(readPresencePeak).toBeGreaterThanOrEqual(4);
        expect(readPresencePeak).toBeLessThanOrEqual(8);
        expect(state.admitPeak).toBeGreaterThanOrEqual(4);
        expect(state.admitPeak).toBeLessThanOrEqual(8);
    });
});
