import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SimulatorDeviceResourceV1 } from '@happier-dev/protocol';

import type { SimulatorOperationChild } from '../process';
import type { MachineLiveStreamCaptureStartInput } from '../../../peer/mediation/stream/captureAdapter';
import { createSimulatorFrameProducerCaptureAdapter } from './adapter';
import { readSimulatorLogSideband, withSimulatorSidebands } from './logs';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
// Device log subprocesses are an OS boundary; framing and the pushed-log owner stay real.
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn }));

afterEach(() => spawn.mockReset());

describe('capture log delivery', () => {
    it.each([undefined, 512])('delivers logs and recording changes with frame ceiling %s and clears them on capture stop', async maxFrameBytes => {
        const child = Object.assign(new EventEmitter(), {
            stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill: vi.fn(() => true),
        }) satisfies SimulatorOperationChild;
        spawn.mockReturnValue(child);
        const resource: SimulatorDeviceResourceV1 = {
            v: 1, simulatorId: 'logs-device', deviceId: 'logs-device', platform: 'ios', displayName: 'iPhone',
            capture: { status: 'available', sourceId: 'screen', supportedCodecs: ['image.mjpeg'], inputMode: 'none' },
        };
        const frames: { sequence: number; payloadKind: string; payloadBase64: string }[] = [];
        const observers = new Set<() => void>();
        const input: MachineLiveStreamCaptureStartInput = {
            streamId: 'logs-stream', streamFamily: 'screen', sourceMachineId: 'mac', targetMachineId: 'mac',
            caps: maxFrameBytes === undefined ? {} : { maxFrameBytes },
            startRequest: { v: 1, streamId: 'logs-stream', streamFamily: 'screen', sourceMachineId: 'mac', targetMachineId: 'mac', routeKind: 'server_relay', codecId: 'image.mjpeg' },
            startedAtMs: 0, expiresAtMs: Infinity, nowMs: () => 1,
            offerFrame: frame => { frames.push(frame); return { ok: true }; },
            applyControl: () => ({ ok: true }), emitReceipt: () => {},
        };
        const adapter = withSimulatorSidebands(resource, createSimulatorFrameProducerCaptureAdapter({
            sourceId: 'screen', sourceCodecs: ['image.mjpeg'],
            // Platform frame producer boundary: this test exercises its real capture adapter.
            producer: { start: async () => ({ stop() {} }) },
        }), (_sourceId, observe) => {
            observers.add(observe);
            return () => { observers.delete(observe); };
        });
        const result = await adapter.start(input);
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error('Capture failed to start');
        try {
            for (const observe of observers) observe();
            child.stdout.write('I/App: viewer log\n');
            expect(frames[0]).toMatchObject({ sequence: 1, payloadKind: 'metadata' });
            expect(JSON.parse(Buffer.from(frames[0]!.payloadBase64, 'base64').toString())).toEqual({
                v: 1, kind: 'recordingChanged',
            });
            expect(frames[1]).toMatchObject({ sequence: 2, payloadKind: 'metadata' });
            expect(readSimulatorLogSideband(resource.simulatorId)).toMatchObject({ kind: 'logs', message: 'I/App: viewer log' });
            expect(frames.map(frame => JSON.parse(Buffer.from(frame.payloadBase64, 'base64').toString()))).toContainEqual(
                expect.objectContaining({ kind: 'logs', message: 'I/App: viewer log' }),
            );
        } finally {
            await result.session.stop();
        }
        expect(readSimulatorLogSideband(resource.simulatorId)).toBeUndefined();
        expect(child.kill).toHaveBeenCalledOnce();
        expect(observers.size).toBe(0);
        const sent = frames.length;
        for (const observe of observers) observe();
        expect(frames).toHaveLength(sent);
    });
});
