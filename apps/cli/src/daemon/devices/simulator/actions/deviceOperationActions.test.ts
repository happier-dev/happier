import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol';
import { SIMULATOR_DEVICE_OPERATION_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';

import { createSessionImageMediaWriter } from '@/session/media/createSessionImageMediaWriter';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import { createSimulatorPreviewDaemonRuntime } from '../runtime';
import { createSimulatorDaemonRuntimeActionExecutor } from './runtimeActionExecutor';

const gate = { isEnabled: () => true, refresh: async () => {} };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');

describe('simulator device Action integration', () => {
    it('refuses the retired keyframe-only snapshot event', async () => {
        const runtime = createSimulatorPreviewDaemonRuntime({ machineId: 'machine' });
        try {
            expect(await runtime.routes.dispatchAction({ type: 'simulator.snapshot.request',
                simulatorId: 'device', streamId: 'stream', sourceId: 'source', eventId: 'capture' }))
                .toMatchObject({ status: 'unavailable', reasonCode: 'simulator_screenshot_requires_device_action' });
        } finally { await runtime.stop(); }
    });

    it('refuses a device operation when the device-operation owner is unavailable', async () => {
        const runtime = createSimulatorPreviewDaemonRuntime({ machineId: 'machine' });
        const execute = createSimulatorDaemonRuntimeActionExecutor({ routes: runtime.routes, featureGate: gate });
        try {
            expect(await execute({ actionId: 'devices.simulator.device.boot',
                input: { operation: 'boot', platform: 'ios', deviceId: 'owned-device' }, context: {} }))
                .toMatchObject({ ok: false, errorCode: 'simulator_device_operations_unavailable', step: 'boot' });
        } finally { await runtime.stop(); }
    });

    it('carries a failed iOS Launch diagnosis through the route and Action completion', async () => {
        const { createSimulatorDeviceOperations } = await import('../operations/deviceOperations');
        const { createSimulatorDeviceOperationRoutes } = await import('../operations/routes');
        const runtime = createSimulatorPreviewDaemonRuntime({ machineId: 'machine' });
        const operations = createSimulatorDeviceOperations({ platform: 'darwin', run: async () => ({
            exitCode: 14, stdout: Buffer.alloc(0),
            stderr: 'The application is not installed at /Users/fixture/Library/Example.app',
        }) });
        const routes = createSimulatorDeviceOperationRoutes({
            previewRoutes: runtime.routes,
            execute: (operation, context) => operations.execute(operation, context.signal),
            mediaWriter: createSessionImageMediaWriter({ workingDirectory: tmpdir(), storage: 'daemon',
                pathAllowanceRegistry: createTransferPathAllowanceRegistry() }),
        });
        const operation = { operation: 'app_launch', platform: 'ios', deviceId: 'device', appId: 'example.app' } as const;
        const failure = { ok: false, errorCode: 'simulator_tool_failed', step: 'app_launch', exitCode: 14,
            nativeErrorText: expect.stringContaining('The application is not installed') };
        const action = createActionExecutor({
            runtimeActionExecute: createSimulatorDaemonRuntimeActionExecutor({ routes, featureGate: gate }),
        });
        try {
            const routeResult = await routes.dispatchDeviceOperation?.(operation, { authority: 'present_user' });
            const actionResult = await action.execute(SIMULATOR_DEVICE_OPERATION_ACTION_IDS_V1.app_launch, operation,
                { authority: 'present_user', surface: 'ui', bypassApprovals: true });
            expect(routeResult).toMatchObject(failure);
            expect(JSON.stringify(routeResult)).not.toContain('/Users/fixture');
            expect(actionResult).toMatchObject({ ok: false, errorCode: failure.errorCode, details: failure });
        } finally {
            await runtime.stop();
        }
    });

    it.each(['ios', 'android'] as const)('persists %s screenshot bytes from the selected device through Session media', async platform => {
        const { createSimulatorDeviceOperations } = await import('../operations/deviceOperations');
        const { createSimulatorDeviceOperationRoutes } = await import('../operations/routes');
        const cwd = await mkdtemp(join(tmpdir(), 'happier-simulator-media-'));
        const runtime = createSimulatorPreviewDaemonRuntime({ machineId: 'machine' });
        // The native process is the boundary; operation dispatch and media persistence are real.
        let nativeCaptures = 0;
        const operations = createSimulatorDeviceOperations({
            platform: platform === 'ios' ? 'darwin' : 'linux',
            resolveAdb: async () => ({ ok: true, command: '/sdk/adb', source: 'path' }),
            run: async ({ args }) => {
                if (platform === 'ios' && args[1] === 'list') {
                    const devices = { 'com.apple.CoreSimulator.SimRuntime.iOS-18-6': [
                        { udid: 'owned-device', name: 'iPhone', state: 'Booted', isAvailable: true },
                    ] };
                    return { exitCode: 0, stdout: Buffer.from(JSON.stringify({ devices })), stderr: '' };
                }
                nativeCaptures += 1;
                if (platform === 'ios') {
                    const screenshotPath = args[5];
                    expect(args.slice(0, 5)).toEqual(['simctl', 'io', 'owned-device', 'screenshot', '--type=png']);
                    expect(screenshotPath).toBeDefined();
                    await writeFile(screenshotPath, PNG);
                    return { exitCode: 0, stdout: Buffer.alloc(0), stderr: '' };
                }
                expect(args).toEqual(['-s', 'owned-device', 'exec-out', 'screencap', '-p']);
                return { exitCode: 0, stdout: PNG, stderr: '' };
            },
        });
        const routes = createSimulatorDeviceOperationRoutes({ previewRoutes: runtime.routes,
            execute: (operation, context) => operations.execute(operation, context.signal),
            mediaWriter: createSessionImageMediaWriter({ workingDirectory: cwd, storage: 'daemon',
                pathAllowanceRegistry: createTransferPathAllowanceRegistry() }) });
        const execute = createSimulatorDaemonRuntimeActionExecutor({ routes, featureGate: gate });
        try {
            const input = { operation: 'screenshot', platform, deviceId: 'owned-device', sessionId: 'session-1' };
            const captured = await execute({ actionId: 'devices.simulator.screenshot.capture', input,
                context: { defaultSessionId: 'session-1' } });
            expect(captured).toMatchObject({ ok: true, media: { width: 1, height: 1,
                file: { sessionId: 'session-1', storage: 'daemon', mimeType: 'image/png' } } });
            const { SimulatorDeviceOperationResultV1Schema } = await import('@happier-dev/protocol/devices/simulator/operationsV1');
            const result = SimulatorDeviceOperationResultV1Schema.parse(captured);
            if (!result.ok || !result.media?.file) throw new Error('Expected real screenshot media');
            expect(await readFile(join(cwd, result.media.file.path))).toEqual(PNG);

            expect(await execute({ actionId: 'devices.simulator.stream.snapshot', input: { ...input, sessionId: 'other-session' },
                context: { defaultSessionId: 'session-1' } }))
                .toMatchObject({ ok: false, errorCode: 'simulator_screenshot_session_mismatch', step: 'screenshot' });
            expect(await execute({ actionId: 'devices.simulator.screenshot.capture', input, context: {} }))
                .toMatchObject({ ok: false, errorCode: 'simulator_screenshot_session_required', step: 'screenshot' });
            expect(nativeCaptures).toBe(1);
        } finally {
            await runtime.stop();
            await rm(cwd, { recursive: true, force: true });
        }
    });
});
