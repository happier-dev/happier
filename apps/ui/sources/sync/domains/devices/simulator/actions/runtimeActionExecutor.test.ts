import { describe, expect, it, vi } from 'vitest';
import { SIMULATOR_DEVICE_OPERATION_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';

import type {
    RuntimeActionExecuteArgs} from '@happier-dev/protocol/actions/executor/types';
import type {
    SimulatorPreviewActionResultV1,
    SimulatorPreviewSnapshotV1,
} from '@happier-dev/protocol/devices/simulator/runtimeV1';
import type { SimulatorDeviceOperationResultV1 } from '@happier-dev/protocol/devices/simulator/operationsV1';

// Cold transforms belong to collection, outside each action behavior's deadline.
await import('./runtimeActionExecutor');
await import('@/sync/ops/actions/defaultRuntimeActionExecutor');

function runtimeArgs(
    args: Omit<RuntimeActionExecuteArgs, 'context'> & Partial<Pick<RuntimeActionExecuteArgs, 'context'>>,
): RuntimeActionExecuteArgs {
    return {
        context: {},
        ...args,
    };
}

const snapshot: SimulatorPreviewSnapshotV1 = {
    v: 1,
    machineId: 'machine_1',
    generatedAt: 2_000,
    refreshState: 'idle',
    resources: [],
    diagnostics: [],
};

const acceptedControlResult: SimulatorPreviewActionResultV1 = {
    v: 1,
    eventType: 'simulator.control.send',
    status: 'accepted',
    diagnostics: [],
};

const screenshotResult: SimulatorDeviceOperationResultV1 = {
    ok: true,
    media: { mediaId: 'image_1', mediaKind: 'image', width: 100, height: 200, sizeBytes: 250 },
};

describe('UI simulator runtime action executor', () => {
    it("passes the Machine’s typed snapshot refusal through the simulator Action front door", async () => {
        const { installSessionOpsNetworkBoundary } = await import('@/dev/testkit/harness/sessionOpsNetworkBoundary');
        const network = await installSessionOpsNetworkBoundary();
        try {
            const { storage } = await import('@/sync/domains/state/storageStore');
            const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
            const home = await network.addHome('https://simulator-cause-loss.test', 'simulator-account');
            const machineId = 'simulator-refused-machine';
            storage.getState().applyMachines([createMachineFixture({ id: machineId, storageMode: 'plain' })], false, { sourceServerId: home.id });
            const refusal = { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'PRIVATE_MACHINE_PROSE', effectAttempted: false,
                requestId: 'simulator-boundary-request', details: { reason: 'private_project_name' },
                failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: 403 } } as const;
            network.setRpcResponder(async () => refusal);
            const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
            const { createActionExecutorBoundaryFixture } = await import('@/dev/testkit/fixtures/actionExecutorBoundary');
            const { createSimulatorPreviewRuntimeActionExecutor } = await import('./runtimeActionExecutor');
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({
                runtimeActionExecute: createSimulatorPreviewRuntimeActionExecutor({ resolveMachineId: () => machineId }),
            }));
            const result = await executor.execute('devices.simulator.list', { type: 'simulator.devices.list' },
                { surface: 'ui', serverId: home.id });
            expect(result).toMatchObject({ ok: false, errorCode: refusal.errorCode, error: refusal.errorCode,
                requestId: refusal.requestId, effectAttempted: false, failureCause: refusal.failureCause });
            expect(result).not.toHaveProperty('details');
            expect(JSON.stringify(result)).not.toContain('PRIVATE_MACHINE_PROSE');
        } finally { await network.dispose(); }
    });

    it('routes a device screenshot through the captured Machine Action transport with its explicit target and context', async () => {
        const { createSimulatorPreviewRuntimeActionExecutor } = await import('./runtimeActionExecutor');
        const result = screenshotResult;
        const executeOnMachine = vi.fn(async () => result);
        const dispatchAction = vi.fn(async () => ({ ok: true as const, result: acceptedControlResult }));
        const execute = createSimulatorPreviewRuntimeActionExecutor({ resolveMachineId: () => 'session_machine', executeOnMachine, dispatchAction });
        const args = runtimeArgs({
            actionId: 'devices.simulator.stream.snapshot',
            input: { operation: 'screenshot', platform: 'ios', deviceId: 'device_1', sessionId: 'session_1' },
            context: {
                serverId: 'server_1', expectedAccountId: 'account_1', actionRequestId: 'request_1',
                externalActionTarget: { kind: 'machine', machineId: 'selected_machine' },
                signal: new AbortController().signal,
            },
        });

        await expect(execute(args)).resolves.toEqual(result);
        expect(executeOnMachine).toHaveBeenCalledExactlyOnceWith(args);
        expect(dispatchAction).not.toHaveBeenCalled();
    });

    it('addresses device operations to the resolved Session Machine when no explicit Machine target is supplied', async () => {
        const { createSimulatorPreviewRuntimeActionExecutor } = await import('./runtimeActionExecutor');
        const result: SimulatorDeviceOperationResultV1 = { ok: false, errorCode: 'simulator_device_unavailable', step: 'screenshot' };
        const executeOnMachine = vi.fn(async () => result);
        const execute = createSimulatorPreviewRuntimeActionExecutor({ resolveMachineId: () => 'session_machine', executeOnMachine });
        const args = runtimeArgs({
            actionId: SIMULATOR_DEVICE_OPERATION_ACTION_IDS_V1.screenshot,
            input: { operation: 'screenshot', platform: 'android', deviceId: 'emulator-5554', sessionId: 'session_1' },
            context: { serverId: 'server_1', defaultSessionId: 'session_1', expectedAccountId: 'account_1' },
        });

        await expect(execute(args)).resolves.toEqual(result);
        expect(executeOnMachine).toHaveBeenCalledExactlyOnceWith({ ...args, context: {
            ...args.context, externalActionTarget: { kind: 'machine', machineId: 'session_machine' },
        } });
    });

    it('returns a typed disabled result when device operations have no Machine Action transport', async () => {
        const { createSimulatorPreviewRuntimeActionExecutor } = await import('./runtimeActionExecutor');
        const dispatchAction = vi.fn(async () => ({ ok: true as const, result: acceptedControlResult }));
        const execute = createSimulatorPreviewRuntimeActionExecutor({ resolveMachineId: () => 'machine_1', dispatchAction });

        await expect(execute(runtimeArgs({
            actionId: 'devices.simulator.stream.snapshot',
            input: { operation: 'screenshot', platform: 'ios', deviceId: 'device_1', sessionId: 'session_1' },
        }))).resolves.toEqual({ ok: false, errorCode: 'runtime_action_disabled',
            error: 'runtime_action_disabled:devices.simulator:simulator_action_route_unavailable' });
        expect(dispatchAction).not.toHaveBeenCalled();
    });

    it('keeps the Machine Action transport reachable through the default UI runtime composition', async () => {
        const { createDefaultRuntimeActionExecutor } = await import('@/sync/ops/actions/defaultRuntimeActionExecutor');
        const result = screenshotResult;
        const executeOnMachine = vi.fn(async () => result);
        const execute = createDefaultRuntimeActionExecutor({}, undefined, executeOnMachine);
        const args = runtimeArgs({
            actionId: SIMULATOR_DEVICE_OPERATION_ACTION_IDS_V1.screenshot,
            input: { operation: 'screenshot', platform: 'ios', deviceId: 'device_1', sessionId: 'session_1' },
            context: { serverId: 'server_1', expectedAccountId: 'account_1',
                externalActionTarget: { kind: 'machine', machineId: 'selected_machine' } },
        });

        await expect(execute(args)).resolves.toEqual(result);
        expect(executeOnMachine).toHaveBeenCalledExactlyOnceWith(args);
    });

    it('maps devices.simulator.list to the simulator snapshot machine route without exposing raw RPC ids', async () => {
        const mod = await import('./runtimeActionExecutor').catch(() => null);

        expect(mod?.createSimulatorPreviewRuntimeActionExecutor).toBeTypeOf('function');
        if (!mod?.createSimulatorPreviewRuntimeActionExecutor) return;

        const fetchSnapshot = vi.fn(async () => ({ ok: true as const, snapshot }));
        const dispatchAction = vi.fn(async () => ({ ok: true as const, result: acceptedControlResult }));
        const execute = mod.createSimulatorPreviewRuntimeActionExecutor({
            resolveMachineId: () => 'machine_1',
            fetchSnapshot,
            dispatchAction,
        });

        await expect(execute(runtimeArgs({
            actionId: 'devices.simulator.list',
            input: { type: 'simulator.devices.list' },
            context: { serverId: 'server_1' },
        }))).resolves.toEqual(snapshot);
        expect(fetchSnapshot).toHaveBeenCalledWith({
            machineId: 'machine_1',
            serverId: 'server_1',
        });
        expect(dispatchAction).not.toHaveBeenCalled();
    });

    it('maps simulator input actions to the daemon simulator action route and preserves the event payload', async () => {
        const mod = await import('./runtimeActionExecutor').catch(() => null);

        expect(mod?.createSimulatorPreviewRuntimeActionExecutor).toBeTypeOf('function');
        if (!mod?.createSimulatorPreviewRuntimeActionExecutor) return;

        const fetchSnapshot = vi.fn(async () => ({ ok: true as const, snapshot }));
        const dispatchAction = vi.fn(async () => ({ ok: true as const, result: acceptedControlResult }));
        const execute = mod.createSimulatorPreviewRuntimeActionExecutor({
            resolveMachineId: () => 'machine_1',
            fetchSnapshot,
            dispatchAction,
        });
        const event = {
            type: 'simulator.control.send' as const,
            control: {
                v: 1 as const,
                kind: 'tap' as const,
                streamId: 'stream_1',
                sourceId: 'source_1',
                eventId: 'tap_1',
                leaseId: 'lease_1',
                x: 0.5,
                y: 0.25,
            },
        };

        await expect(execute(runtimeArgs({
            actionId: 'devices.simulator.input.tap',
            input: event,
            context: { serverId: 'server_1' },
        }))).resolves.toEqual(acceptedControlResult);
        expect(dispatchAction).toHaveBeenCalledWith({
            machineId: 'machine_1',
            serverId: 'server_1',
            event,
        });
        expect(fetchSnapshot).not.toHaveBeenCalled();
    });

    it('rejects Action ID/event and input-control kind mismatches before machine RPC dispatch', async () => {
        const mod = await import('./runtimeActionExecutor').catch(() => null);

        expect(mod?.createSimulatorPreviewRuntimeActionExecutor).toBeTypeOf('function');
        if (!mod?.createSimulatorPreviewRuntimeActionExecutor) return;

        const fetchSnapshot = vi.fn(async () => ({ ok: true as const, snapshot }));
        const dispatchAction = vi.fn(async () => ({ ok: true as const, result: acceptedControlResult }));
        const execute = mod.createSimulatorPreviewRuntimeActionExecutor({
            resolveMachineId: () => 'machine_1',
            fetchSnapshot,
            dispatchAction,
        });
        const tapEvent = {
            type: 'simulator.control.send' as const,
            control: {
                v: 1 as const,
                kind: 'tap' as const,
                streamId: 'stream_1',
                sourceId: 'source_1',
                eventId: 'tap_1',
                leaseId: 'lease_1',
                x: 0.5,
                y: 0.5,
            },
        };
        const swipeEvent = {
            type: 'simulator.control.send' as const,
            control: {
                v: 1 as const,
                kind: 'swipe' as const,
                streamId: 'stream_1',
                sourceId: 'source_1',
                eventId: 'swipe_1',
                leaseId: 'lease_1',
                fromX: 0.1,
                fromY: 0.1,
                toX: 0.9,
                toY: 0.9,
            },
        };

        for (const args of [
            runtimeArgs({ actionId: 'devices.simulator.lease.acquire', input: tapEvent }),
            runtimeArgs({ actionId: 'devices.simulator.sideband.request', input: tapEvent }),
            runtimeArgs({ actionId: 'devices.simulator.input.tap', input: swipeEvent }),
        ]) {
            await expect(execute(args)).resolves.toEqual({
                ok: false,
                errorCode: 'invalid_parameters',
                error: 'invalid_parameters',
            });
        }
        expect(fetchSnapshot).not.toHaveBeenCalled();
        expect(dispatchAction).not.toHaveBeenCalled();
    });

    it('fails closed when no machine target can be resolved for the simulator action', async () => {
        const mod = await import('./runtimeActionExecutor').catch(() => null);

        expect(mod?.createSimulatorPreviewRuntimeActionExecutor).toBeTypeOf('function');
        if (!mod?.createSimulatorPreviewRuntimeActionExecutor) return;

        const fetchSnapshot = vi.fn(async () => ({ ok: true as const, snapshot }));
        const dispatchAction = vi.fn(async () => ({ ok: true as const, result: acceptedControlResult }));
        const execute = mod.createSimulatorPreviewRuntimeActionExecutor({
            resolveMachineId: () => null,
            fetchSnapshot,
            dispatchAction,
        });

        await expect(execute(runtimeArgs({
            actionId: 'devices.simulator.list',
            input: { type: 'simulator.devices.list' },
        }))).resolves.toEqual({
            ok: false,
            errorCode: 'runtime_action_disabled',
            error: 'runtime_action_disabled:devices.simulator:simulator_machine_unavailable',
        });
        expect(fetchSnapshot).not.toHaveBeenCalled();
        expect(dispatchAction).not.toHaveBeenCalled();
    });

    it('keeps statically-unbacked simulator orientation actions and non-simulator families fail-closed', async () => {
        const mod = await import('./runtimeActionExecutor').catch(() => null);

        expect(mod?.createSimulatorPreviewRuntimeActionExecutor).toBeTypeOf('function');
        if (!mod?.createSimulatorPreviewRuntimeActionExecutor) return;

        const execute = mod.createSimulatorPreviewRuntimeActionExecutor({
            resolveMachineId: () => 'machine_1',
            fetchSnapshot: vi.fn(async () => ({ ok: true as const, snapshot })),
            dispatchAction: vi.fn(async () => ({ ok: true as const, result: acceptedControlResult })),
        });

        // Absolute orientation has no scrcpy producer path → statically-unbacked, pre-denied.
        await expect(execute(runtimeArgs({
            actionId: 'devices.simulator.input.orientation',
            input: {
                type: 'simulator.control.send',
                control: {
                    v: 1,
                    kind: 'orientation',
                    streamId: 'stream_1',
                    sourceId: 'source_1',
                    eventId: 'orientation_1',
                    leaseId: 'lease_1',
                    orientation: 'landscapeLeft',
                },
            },
        }))).resolves.toEqual({
            ok: false,
            errorCode: 'runtime_action_disabled',
            error: 'runtime_action_disabled:devices.simulator:simulator_runtime_action_unbacked',
        });

        await expect(execute(runtimeArgs({
            actionId: 'browser.navigate',
            input: {
                commandId: 'cmd_1',
                kind: 'navigate',
                browserSessionId: 'browser_session_1',
                viewId: 'view_1',
                url: 'https://example.com',
            },
        }))).resolves.toEqual({
            ok: false,
            errorCode: 'runtime_action_disabled',
            error: 'runtime_action_disabled:browser:runtime_family_unimplemented',
        });
    });

    it('keeps absolute orientation disabled but forwards encoder-control stream actions to the daemon (resource-gated)', async () => {
        const mod = await import('./runtimeActionExecutor').catch(() => null);

        expect(mod?.createSimulatorPreviewRuntimeActionExecutor).toBeTypeOf('function');
        if (!mod?.createSimulatorPreviewRuntimeActionExecutor) return;

        const dispatchAction = vi.fn(async () => ({ ok: true as const, result: acceptedControlResult }));
        const executeOnMachine = vi.fn(async () => acceptedControlResult);
        const execute = mod.createSimulatorPreviewRuntimeActionExecutor({
            resolveMachineId: () => 'machine_1',
            fetchSnapshot: vi.fn(async () => ({ ok: true as const, snapshot })),
            dispatchAction,
            executeOnMachine,
        });
        const disabledResult = {
            ok: false,
            errorCode: 'runtime_action_disabled',
            error: 'runtime_action_disabled:devices.simulator:simulator_runtime_action_unbacked',
        };

        // The Android scrcpy server-restart producer backs every encoder-control stream action, so
        // these are now resource-gated: the UI forwards them to the daemon (sole authority) rather
        // than pre-denying them. The daemon makes the final resource-gated decision.
        const forwardedStreamActions: readonly RuntimeActionExecuteArgs[] = [
            runtimeArgs({
                actionId: 'devices.simulator.stream.keyframe',
                input: {
                    type: 'simulator.keyframe.request',
                    simulatorId: 'sim_1',
                    streamId: 'stream_1',
                    sourceId: 'source_1',
                    control: {
                        v: 1,
                        kind: 'request_keyframe',
                        streamId: 'stream_1',
                        sourceId: 'source_1',
                        eventId: 'keyframe_1',
                    },
                },
            }),
            runtimeArgs({
                actionId: 'devices.simulator.stream.quality.set',
                input: {
                    type: 'simulator.quality.set',
                    simulatorId: 'sim_1',
                    streamId: 'stream_1',
                    sourceId: 'source_1',
                    control: {
                        v: 1,
                        kind: 'set_quality',
                        streamId: 'stream_1',
                        sourceId: 'source_1',
                        eventId: 'quality_1',
                        maxFramesPerSecond: 24,
                    },
                },
            }),
        ];
        const machineQualityActions: readonly RuntimeActionExecuteArgs[] = [
            runtimeArgs({
                actionId: 'devices.simulator.stream.fps.set',
                input: {
                    simulatorId: 'sim_1',
                    streamId: 'stream_1',
                    sourceId: 'source_1',
                    value: 12,
                },
            }),
            runtimeArgs({
                actionId: 'devices.simulator.stream.scale.set',
                input: {
                    simulatorId: 'sim_1',
                    streamId: 'stream_1',
                    sourceId: 'source_1',
                    value: 0.5,
                },
            }),
        ];

        for (const args of forwardedStreamActions) {
            await expect(execute(args)).resolves.toEqual(acceptedControlResult);
        }
        expect(dispatchAction).toHaveBeenCalledTimes(forwardedStreamActions.length);

        expect(executeOnMachine).not.toHaveBeenCalled();
        for (const [index, args] of machineQualityActions.entries()) {
            await expect(execute(args)).resolves.toEqual(acceptedControlResult);
            expect(executeOnMachine).toHaveBeenNthCalledWith(index + 1, {
                ...args,
                context: { ...args.context, externalActionTarget: { kind: 'machine', machineId: 'machine_1' } },
            });
        }
        expect(executeOnMachine).toHaveBeenCalledTimes(machineQualityActions.length);
        expect(dispatchAction).toHaveBeenCalledTimes(forwardedStreamActions.length);

        // Absolute orientation has no scrcpy producer path and remains disabled.
        dispatchAction.mockClear();
        executeOnMachine.mockClear();
        await expect(execute(runtimeArgs({
            actionId: 'devices.simulator.input.orientation',
            input: {
                type: 'simulator.control.send',
                control: {
                    v: 1,
                    kind: 'orientation',
                    streamId: 'stream_1',
                    sourceId: 'source_1',
                    eventId: 'orientation_1',
                    leaseId: 'lease_1',
                    orientation: 'landscapeLeft',
                },
            },
        }))).resolves.toEqual(disabledResult);
        expect(dispatchAction).not.toHaveBeenCalled();
        expect(executeOnMachine).not.toHaveBeenCalled();
    });

    it('forwards resource-gated scrcpy gestures to the daemon instead of pre-denying them (M1)', async () => {
        const mod = await import('./runtimeActionExecutor').catch(() => null);

        expect(mod?.createSimulatorPreviewRuntimeActionExecutor).toBeTypeOf('function');
        if (!mod?.createSimulatorPreviewRuntimeActionExecutor) return;

        const dispatchAction = vi.fn(async () => ({ ok: true as const, result: acceptedControlResult }));
        const execute = mod.createSimulatorPreviewRuntimeActionExecutor({
            resolveMachineId: () => 'machine_1',
            fetchSnapshot: vi.fn(async () => ({ ok: true as const, snapshot })),
            dispatchAction,
        });

        // The UI defers resource-gated/statically-backed decisions to the daemon (sole authority).
        const forwardedActions: readonly RuntimeActionExecuteArgs[] = [
            runtimeArgs({
                actionId: 'devices.simulator.input.pinch',
                input: {
                    type: 'simulator.control.send',
                    control: {
                        v: 1,
                        kind: 'pinch',
                        streamId: 'stream_1',
                        sourceId: 'source_1',
                        eventId: 'pinch_1',
                        leaseId: 'lease_1',
                        centerX: 0.5,
                        centerY: 0.5,
                        startDistance: 0.2,
                        endDistance: 0.5,
                    },
                },
                context: { serverId: 'server_1' },
            }),
            runtimeArgs({
                actionId: 'devices.simulator.input.rotate',
                input: {
                    type: 'simulator.control.send',
                    control: {
                        v: 1,
                        kind: 'rotate',
                        streamId: 'stream_1',
                        sourceId: 'source_1',
                        eventId: 'rotate_1',
                        leaseId: 'lease_1',
                        centerX: 0.5,
                        centerY: 0.5,
                        radius: 0.25,
                        startAngle: 0,
                        endAngle: 90,
                    },
                },
                context: { serverId: 'server_1' },
            }),
        ];

        for (const args of forwardedActions) {
            await expect(execute(args)).resolves.toEqual(acceptedControlResult);
        }
        expect(dispatchAction).toHaveBeenCalledTimes(forwardedActions.length);
    });

    it('keeps non-produced sideband runtime actions disabled without dispatching daemon actions', async () => {
        const mod = await import('./runtimeActionExecutor').catch(() => null);

        expect(mod?.createSimulatorPreviewRuntimeActionExecutor).toBeTypeOf('function');
        if (!mod?.createSimulatorPreviewRuntimeActionExecutor) return;

        const dispatchAction = vi.fn(async () => ({ ok: true as const, result: acceptedControlResult }));
        const execute = mod.createSimulatorPreviewRuntimeActionExecutor({
            resolveMachineId: () => 'machine_1',
            fetchSnapshot: vi.fn(async () => ({ ok: true as const, snapshot })),
            dispatchAction,
        });

        await expect(execute(runtimeArgs({
            actionId: 'devices.simulator.sideband.request',
            input: {
                type: 'simulator.sideband.request',
                simulatorId: 'sim_1',
                // Logs are produced since 568cc878abe.
                kind: 'network_diagnostics',
            },
        }))).resolves.toEqual({
            ok: false,
            errorCode: 'runtime_action_disabled',
            error: 'runtime_action_disabled:devices.simulator:simulator_sideband_unbacked',
        });
        expect(dispatchAction).not.toHaveBeenCalled();
    });
});
