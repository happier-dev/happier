import { spawn, type SpawnOptions } from 'node:child_process';
import { closeSync, openSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import type { SimulatorOperationRunner, SimulatorOperationSignalChild } from '../process';
import { parseAndroidAvdName } from './inventory';

export type AndroidEmulatorSpawn = (
    command: string, args: readonly string[], options: SpawnOptions,
) => SimulatorOperationSignalChild & Readonly<{
    unref(): unknown;
}>;

/** The emulator's last error and the line that explains it, or its last line when it names no error. */
function readEmulatorFailure(output: string): string | undefined {
    const lines = output.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const error = lines.findLastIndex(line => /^(ERROR|FATAL|PANIC)\b/.test(line));
    const reason = error < 0 ? lines.slice(-1) : lines.slice(error, error + 2);
    return reason.map(line => line.replace(/^(ERROR|FATAL|PANIC)\s*[|:]\s*/, '')).join(' ') || undefined;
}

/** The emulator pushes its allocated console port before emulation starts. The adb server then
 * owns readiness for precisely that transport; inventory polling cannot identify a concurrent boot.
 */
export async function bootAndroidSimulator(input: Readonly<{
    emulator: string;
    adb: string;
    avdName: string;
    run: SimulatorOperationRunner;
    signal?: AbortSignal;
    env?: Readonly<Record<string, string | undefined>>;
    platform?: NodeJS.Platform;
    spawn?: AndroidEmulatorSpawn;
}>): Promise<string> {
    input.signal?.throwIfAborted();
    const server = createServer();
    const report = new Promise<string>((resolve, reject) => {
        server.on('connection', (socket) => {
            let output = '';
            socket.on('data', (chunk) => { output += chunk.toString('utf8'); });
            socket.once('error', reject);
            socket.once('end', () => {
                const port = Number(output.trim());
                if (!Number.isInteger(port) || port <= 0 || port > 65535) {
                    reject(Object.assign(new Error('Emulator reported an invalid console port'), { code: 'android_emulator_identity_invalid' }));
                } else resolve(`emulator-${port}`);
            });
        });
    });
    // Attach a rejection handler before listening/spawning can fail.
    void report.catch(() => {});
    // A file, not a pipe: the phone keeps running after this daemon ends.
    const logPath = join(tmpdir(), `happier-emulator-${randomUUID()}.log`);
    const boot = new AbortController();
    const signal = input.signal ? AbortSignal.any([input.signal, boot.signal]) : boot.signal;
    let log: number | undefined;
    const env = input.env ?? process.env;
    // Without a display (a server, a container) the windowed emulator cannot start; the phone is shown in the App anyway.
    const withoutWindow = (input.platform ?? process.platform) === 'linux' && !env.DISPLAY?.trim() && !env.WAYLAND_DISPLAY?.trim();
    let child: ReturnType<AndroidEmulatorSpawn> | undefined;
    let succeeded = false;
    let abort: (() => void) | undefined;
    let onError: ((error: Error) => void) | undefined;
    let onExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined;
    try {
        log = openSync(logPath, 'wx', 0o600);
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
        const address = server.address();
        if (!address || typeof address === 'string') {
            throw Object.assign(new Error('Emulator console listener has no TCP address'), { code: 'android_emulator_listener_failed' });
        }
        signal.throwIfAborted();
        child = (input.spawn ?? ((command, args, options) => spawn(command, [...args], options)))(input.emulator,
            ['-avd', input.avdName, '-report-console', `tcp:${address.port}`, ...(withoutWindow ? ['-no-window'] : [])],
            { detached: true, stdio: ['ignore', log, log], shell: false, windowsHide: true, ...(input.env ? { env: input.env } : {}) });
        const failed = new Promise<never>((_resolve, reject) => {
            onError = reject;
            onExit = (exitCode, signal) => {
                let nativeErrorText: string | undefined;
                try { nativeErrorText = readEmulatorFailure(readFileSync(logPath, 'utf8')); }
                catch { /* The exit is still authoritative if the log is unavailable. */ }
                reject(Object.assign(new Error('Emulator exited during boot'), {
                    code: /hardware acceleration|\bKVM\b/i.test(nativeErrorText ?? '')
                        ? 'android_emulator_acceleration_unavailable' : 'android_emulator_exited',
                    ...(nativeErrorText ? { nativeErrorText } : {}), ...(exitCode !== null ? { exitCode } : {}), ...(signal ? { signal } : {}),
                }));
            };
            abort = () => reject(input.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
            child?.once('error', onError);
            child?.once('exit', onExit);
            input.signal?.addEventListener('abort', abort, { once: true });
            if (input.signal?.aborted) abort();
        });
        const serial = await Promise.race([report, failed]);
        const ready = await Promise.race([input.run({ command: input.adb,
            args: ['-s', serial, 'wait-for-device'], signal }), failed]);
        if (ready.exitCode !== 0) throw Object.assign(new Error(ready.stderr || ready.cause || 'adb readiness failed'), {
            code: ready.aborted ? 'operation_cancelled' : ready.errorCode ?? 'simulator_tool_failed', exitCode: ready.exitCode,
        });
        const identity = await Promise.race([input.run({ command: input.adb,
            args: ['-s', serial, 'emu', 'avd', 'name'], signal }), failed]);
        if (identity.exitCode !== 0) throw Object.assign(new Error(identity.stderr || identity.cause || 'Emulator identity read failed'), {
            code: identity.errorCode ?? 'simulator_tool_failed', exitCode: identity.exitCode,
        });
        if (parseAndroidAvdName(identity.stdout.toString('utf8')) !== input.avdName) {
            throw Object.assign(new Error('Emulator runtime does not match the requested AVD'), { code: 'android_emulator_identity_mismatch' });
        }
        succeeded = true;
        child.unref();
        return serial;
    } finally {
        boot.abort();
        if (abort) input.signal?.removeEventListener('abort', abort);
        if (onError) child?.removeListener('error', onError);
        if (onExit) child?.removeListener('exit', onExit);
        if (!succeeded) child?.kill('SIGTERM');
        server.close();
        if (log !== undefined) {
            closeSync(log);
            // Windows keeps an open file; its temporary folder is cleaned by the system.
            try { rmSync(logPath, { force: true }); } catch { /* The phone still writes to it. */ }
        }
    }
}
