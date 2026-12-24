import { Buffer } from 'node:buffer';
import { writeSync } from 'node:fs';
import { connect } from 'node:net';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

import type { SimulatorOperationRunner } from '../process';
import { bootAndroidSimulator } from './androidBoot';

describe('Android emulator boot identity', () => {
    it('adopts the native reported console port and waits for that exact adb transport without polling', async () => {
        const child = Object.assign(new EventEmitter(), { kill: vi.fn(), unref: vi.fn() });
        const spawn = vi.fn((_command: string, args: readonly string[]) => {
            const report = args[args.indexOf('-report-console') + 1];
            const port = Number(report?.split(':')[1]);
            const socket = connect(port, '127.0.0.1', () => socket.end('5682'));
            return child;
        });
        const run = vi.fn<SimulatorOperationRunner>(async () => ({ exitCode: 0, stdout: Buffer.from('Phone_AVD\nOK\n'), stderr: '' }));
        const serial = await bootAndroidSimulator({ emulator: '/sdk/emulator', adb: '/sdk/adb', avdName: 'Phone_AVD', run, spawn });
        expect(serial).toBe('emulator-5682');
        expect(run.mock.calls.map(([input]) => input.args)).toEqual([
            ['-s', 'emulator-5682', 'wait-for-device'],
            ['-s', 'emulator-5682', 'emu', 'avd', 'name'],
        ]);
        expect(child.kill).not.toHaveBeenCalled();
        expect(child.unref).toHaveBeenCalled();
    });

    it.each([
        ['a computer without hardware acceleration', 'android_emulator_acceleration_unavailable',
            "INFO         | Android emulator version 37\nERROR        | Selected GPU option is not valid\nERROR        | x86_64 emulation currently requires hardware acceleration!\nCPU acceleration status: This user doesn't have permissions to use KVM (/dev/kvm).\nMore info on configuring VM acceleration\n",
            "x86_64 emulation currently requires hardware acceleration! CPU acceleration status: This user doesn't have permissions to use KVM (/dev/kvm)."],
        ['a computer without a library it needs', 'android_emulator_exited',
            'INFO         | Graphics backend: gfxstream\nqemu-system: error while loading shared libraries: libpulse.so.0: cannot open shared object file\n',
            'qemu-system: error while loading shared libraries: libpulse.so.0: cannot open shared object file'],
    ])('says why the emulator ended on %s', async (_name, code, output, nativeErrorText) => {
        const child = Object.assign(new EventEmitter(), { kill: vi.fn(), unref: vi.fn() });
        const run = vi.fn<SimulatorOperationRunner>(async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: '' }));
        const boot = bootAndroidSimulator({ emulator: 'emulator', adb: 'adb', avdName: 'Phone', run, spawn: (_command, _args, options) => {
            const log = Array.isArray(options.stdio) ? options.stdio[1] : undefined;
            if (typeof log === 'number') writeSync(log, output);
            queueMicrotask(() => child.emit('exit', 1, null));
            return child;
        } });
        await expect(boot).rejects.toMatchObject({ code, exitCode: 1, nativeErrorText });
    });

    it.each([
        ['linux', {}, true], ['linux', { DISPLAY: ':0' }, false], ['linux', { WAYLAND_DISPLAY: 'wayland-0' }, false],
        ['darwin', {}, false], ['win32', {}, false],
    ] as const)('on %s with %o starts without a window: %s', async (platform, env, withoutWindow) => {
        const child = Object.assign(new EventEmitter(), { kill: vi.fn(), unref: vi.fn() });
        const run = vi.fn<SimulatorOperationRunner>(async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: '' }));
        let args: readonly string[] = [];
        await bootAndroidSimulator({ emulator: 'emulator', adb: 'adb', avdName: 'Phone', run, platform, env, spawn: (_command, received) => {
            args = received;
            queueMicrotask(() => child.emit('exit', 1, null));
            return child;
        } }).catch(() => {});
        expect(args.includes('-no-window')).toBe(withoutWindow);
    });

    it('cleans up only its child on cancellation and preserves native launch errors', async () => {
        const controller = new AbortController();
        const child = Object.assign(new EventEmitter(), { kill: vi.fn(), unref: vi.fn() });
        const run = vi.fn<SimulatorOperationRunner>(async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: '' }));
        const promise = bootAndroidSimulator({ emulator: 'emulator', adb: 'adb', avdName: 'Phone', run, signal: controller.signal, spawn: () => {
            queueMicrotask(() => controller.abort());
            return child;
        } });
        await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
        expect(child.kill).toHaveBeenCalledWith('SIGTERM');
        const missing = bootAndroidSimulator({ emulator: 'missing', adb: 'adb', avdName: 'Phone', run, spawn: () => {
            queueMicrotask(() => child.emit('error', Object.assign(new Error('missing'), { code: 'ENOENT' })));
            return child;
        } });
        await expect(missing).rejects.toMatchObject({ code: 'ENOENT' });
    });
});
