import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import * as React from 'react';
import { createManualSystemTaskRunner } from '@/dev/testkit/harness/manualSystemTaskRunner';
import { renderScreen, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { useLocalDaemonControl } from './useLocalDaemonControl';

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

describe('W3-7 localDaemonSharedState coalesces concurrent default-scope status probes', () => {
    it('coalesces 3 concurrent useLocalDaemonControl mounts into 1 runner.start call and allows a fresh probe after settlement', async () => {
        const manual = createManualSystemTaskRunner();
        const startSpy = vi.spyOn(manual.runner, 'start');

        const observed: Array<ReturnType<typeof useLocalDaemonControl>> = [];
        function Probe(props: Readonly<{ index: number }>) {
            observed[props.index] = useLocalDaemonControl({ runner: manual.runner });
            return null;
        }

        await renderScreen(
            React.createElement(
                React.Fragment,
                null,
                React.createElement(Probe, { index: 0 }),
                React.createElement(Probe, { index: 1 }),
                React.createElement(Probe, { index: 2 }),
            ),
        );
        await act(async () => {
            await flushHookEffects();
        });

        const statusStarts = startSpy.mock.calls.filter(([spec]) => spec.kind === 'daemon.service.status.v1');
        expect(statusStarts).toHaveLength(1);
        expect(manual.bridge.start).toHaveBeenCalledTimes(1);

        const taskId = 'personal-home-task-1';
        await act(async () => {
            manual.emitResult(taskId, {
                protocolVersion: 1,
                taskId,
                ok: true,
                data: {
                    serviceInstalled: true,
                    daemonRunning: true,
                    needsAuth: false,
                    machineId: 'machine-coalesced-1',
                },
            });
            await flushHookEffects();
        });

        expect(observed[0]?.status?.machineId).toBe('machine-coalesced-1');
        expect(observed[1]?.status?.machineId).toBe('machine-coalesced-1');
        expect(observed[2]?.status?.machineId).toBe('machine-coalesced-1');

        // After settlement, an explicit readStatus starts a new probe.
        const secondReadPromise = observed[0]!.readStatus();
        await act(async () => {
            await flushHookEffects();
        });
        expect(startSpy.mock.calls.filter(([spec]) => spec.kind === 'daemon.service.status.v1')).toHaveLength(2);
        const secondTaskId = 'personal-home-task-2';
        await act(async () => {
            manual.emitResult(secondTaskId, {
                protocolVersion: 1,
                taskId: secondTaskId,
                ok: true,
                data: {
                    serviceInstalled: true,
                    daemonRunning: false,
                    needsAuth: false,
                    machineId: 'machine-coalesced-1',
                },
            });
            await secondReadPromise;
        });
    });
});
