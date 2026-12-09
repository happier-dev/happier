import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';

import {
    admitSessionSocketPluginEventObservationV1,
    projectPluginEventSourceConnectionStatusV1,
} from './eventAutomation.js';

function makeDefinition(index: number) {
    return {
        automationId: `auto-${index}`,
        triggerId: `trigger-${index}`,
        triggerRevision: 1,
        eventRef: { pluginId: 'happier.channel.slack', localId: 'automation/message-v1' },
        sourceInstanceId: `slack:T1:A1:channel:C${index}`,
        sourceSelectorId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        sourceContractVersion: 1,
        sourceConfig: { v: 1, teamId: 'T1', appId: 'A1', channelId: `C${index}` },
        observationTransport: {
            kind: 'socket' as const,
            watcherMaterializationRef: {
                pluginId: 'happier.channel.slack',
                machineId: 'machine-1',
                materializationId: 'mat-1',
            },
        },
        filter: null,
        maximumObservationAgeMs: null,
    };
}

describe('W25-A Event Automation admission & connection status cost contracts', () => {
    it('dispatches admission status reports concurrently instead of serially across N matching workflows', async () => {
        const count = 12;
        const definitions = Array.from({ length: count }, (_, i) => ({
            ...makeDefinition(i + 1),
            sourceInstanceId: 'slack:T1:A1:channel:C1',
        }));
        let activeSourceReports = 0;
        let peakConcurrentSourceReports = 0;
        const reportedTriggerIds: string[] = [];

        const execute = vi.fn(async (actionId: string, input: unknown) => {
            if (actionId === 'automation.event.sources.list') {
                return { kind: 'page', revision: '9', definitions, nextCursor: null };
            }
            if (actionId === 'automation.event.admit') {
                return {
                    results: definitions.map((_, i) => ({
                        kind: 'admitted',
                        runId: `run-${i + 1}`,
                        checkpointSafe: true,
                    })),
                };
            }
            if (actionId === 'automation.event.source.status.report') {
                const record = input as Readonly<{ kind: string; triggerId?: string }>;
                if (record.kind === 'source') {
                    activeSourceReports += 1;
                    peakConcurrentSourceReports = Math.max(peakConcurrentSourceReports, activeSourceReports);
                    reportedTriggerIds.push(record.triggerId ?? '');
                    await new Promise((resolve) => setTimeout(resolve, 15));
                    activeSourceReports -= 1;
                }
                return {};
            }
            throw new Error(`Unexpected action: ${actionId}`);
        });

        const context = {
            signal: new AbortController().signal,
            services: { actions: { execute } },
        } as unknown as PluginInvocationContext;

        const disposition = await admitSessionSocketPluginEventObservationV1({
            eventRef: { pluginId: 'happier.channel.slack', localId: 'automation/message-v1' },
            sourceInstanceId: 'slack:T1:A1:channel:C1',
            sourceContractVersion: 1,
            occurrenceId: 'occ-1',
            occurredAt: 1_000,
            observationReceivedAt: 1_050,
            observedDelta: 1,
            payload: { text: 'hello' },
        }, context);

        expect(disposition.kind).toBe('checkpointSafe');
        expect(reportedTriggerIds).toHaveLength(count);
        // Before: serial for-loop -> peakConcurrentSourceReports === 1.
        // After: bounded concurrent wave (<= 8) -> peakConcurrentSourceReports >= 4.
        expect(peakConcurrentSourceReports).toBeGreaterThanOrEqual(4);
    });

    it('dispatches connection status projections concurrently instead of serially across N sources', async () => {
        const count = 12;
        const definitions = Array.from({ length: count }, (_, i) => makeDefinition(i + 1));
        let activeSourceReports = 0;
        let peakConcurrentSourceReports = 0;
        const reportedTriggerIds: string[] = [];

        const execute = vi.fn(async (actionId: string, input: unknown) => {
            if (actionId === 'automation.event.sources.list') {
                return { kind: 'page', revision: '11', definitions, nextCursor: null };
            }
            if (actionId === 'automation.event.source.status.report') {
                const record = input as Readonly<{ kind: string; triggerId?: string }>;
                if (record.kind === 'source') {
                    activeSourceReports += 1;
                    peakConcurrentSourceReports = Math.max(peakConcurrentSourceReports, activeSourceReports);
                    reportedTriggerIds.push(record.triggerId ?? '');
                    await new Promise((resolve) => setTimeout(resolve, 15));
                    activeSourceReports -= 1;
                }
                return {};
            }
            throw new Error(`Unexpected action: ${actionId}`);
        });

        const context = {
            signal: new AbortController().signal,
            services: { actions: { execute } },
        } as unknown as PluginInvocationContext;

        await projectPluginEventSourceConnectionStatusV1({
            eventRef: { pluginId: 'happier.channel.slack', localId: 'automation/message-v1' },
            sourceContractVersion: 1,
            sourceInstanceIdPrefix: 'slack:T1:A1:channel:',
            scope: { kind: 'socket' },
            status: 'ready',
        }, context);

        expect(reportedTriggerIds).toHaveLength(count);
        // Before: serial for-loop -> peakConcurrentSourceReports === 1.
        // After: bounded concurrent wave (<= 8) -> peakConcurrentSourceReports >= 4.
        expect(peakConcurrentSourceReports).toBeGreaterThanOrEqual(4);
    });
});
