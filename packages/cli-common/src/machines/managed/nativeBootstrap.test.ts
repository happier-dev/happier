import { createHash } from 'node:crypto';
import type { JsonValue } from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ManagedEnrollmentFullCorrelationV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { createManagedNativeBootstrapIO, ensureManagedGuestSessionHolder, prepareManagedWorkspaceAttachment } from './nativeBootstrap.js';
import { openManagedNativeChannel } from './nativeChannel.js';
import type { ManagedNativeBootstrapIO } from '../../systemTasks/kinds/managedMachineEnrollment.js';
import type { ManagedNativeInvocationIO } from './reconcile.js';

const correlation = ManagedEnrollmentFullCorrelationV1Schema.parse({ homeId: 'home', managedId: 'managed', requestId: 'request',
    expectedIntentRevision: 0, controller: { machineId: 'controller', installationId: 'installation' },
    resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'same-resource' } } });

describe('portable native enrollment IO', () => {
    it('preserves private Unicode input, binary views and decoded native output', async () => {
        const bytes = new Uint8Array([5, 0, 255, 128, 42]);
        const io = createManagedNativeBootstrapIO(correlation, async (role, body): Promise<JsonValue> => {
            if (role === 'putFile') {
                expect(body).toEqual({ resource: correlation.resource.value, guestPath: '/payload', bytesBase64: encodeBase64(bytes.subarray(1, 4)) });
                return { kind: 'confirmed' };
            }
            expect(role).toBe('exec');
            expect(body).toEqual({ resource: correlation.resource.value, argv: ['sh', '-c', 'read-private'],
                inputBase64: encodeBase64(new TextEncoder().encode('秘密\n')) });
            return { stdoutBase64: encodeBase64(new TextEncoder().encode('\uFEFFhéllo')), stderrBase64: '',
                stdoutTruncated: false, stderrTruncated: false,
                termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: 0 } } };
        });
        await io.putFile({ path: '/payload', bytes: bytes.subarray(1, 4) });
        expect(await io.exec({ command: 'read-private', input: '秘密\n' })).toEqual({ status: 0, stdout: '\uFEFFhéllo', stderr: '' });
    });
    it('never decodes incomplete native output as command success', async () => {
        const io = createManagedNativeBootstrapIO(correlation, async () => ({ stdoutBase64: 'c2VjcmV0', stderrBase64: '',
            stdoutTruncated: true, stderrTruncated: false,
            termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: 0 } } }));
        await expect(io.exec({ command: 'private-command' })).rejects.toMatchObject({ code: 'provider_unavailable' });
    });
});

describe('native stream channel', () => {
    // The provider's channel process is the boundary: an echo carrier that
    // ends when its stdin ends, like `holder attach` over `docker exec -i`.
    function echoCarrier() {
        const calls: unknown[] = [];
        const invoke = async (role: string, body: unknown, io?: ManagedNativeInvocationIO): Promise<JsonValue> => {
            calls.push({ role, body });
            let release!: () => void;
            const ended = new Promise<void>(resolve => { release = resolve; });
            const unbind = io!.channel!.bindInput({
                async write(data) { io!.channel!.onOutput({ stream: 'stdout', data: new Uint8Array([...new TextEncoder().encode('echo:'), ...data]) }); },
                async closeStdin() { release(); },
            });
            io!.signal?.addEventListener('abort', () => release(), { once: true });
            await ended;
            unbind();
            return { termination: { observed: { kind: 'exit', exitCode: 0 },
                requestedBy: io!.signal?.aborted ? { kind: 'abort' } : { kind: 'none' } } };
        };
        return { calls, invoke };
    }

    it('is a duplex byte stream over the stream role, written input arrives as live output', async () => {
        const carrier = echoCarrier();
        const channel = openManagedNativeChannel(correlation, carrier.invoke, { argv: ['hshim', 'attach', '--socket', '/s'] });
        const received: Buffer[] = [];
        channel.on('data', (chunk: Buffer) => received.push(chunk));
        channel.write(Buffer.from([0, 1, 2]));
        channel.write(Buffer.from('x'));
        await expect.poll(() => Buffer.concat(received).toString('latin1')).toBe('echo:\u0000\u0001\u0002echo:x');
        expect(carrier.calls).toEqual([{ role: 'stream', body: { resource: correlation.resource.value, argv: ['hshim', 'attach', '--socket', '/s'] } }]);
        const closed = new Promise(resolve => channel.once('close', resolve));
        channel.end();
        await closed;
        // The carrier's own termination is reported, never as the remote process's exit.
        expect(channel.carrierTermination).toMatchObject({ observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } });
    });

    it('ends the invocation when the channel is destroyed', async () => {
        const carrier = echoCarrier();
        const channel = openManagedNativeChannel(correlation, carrier.invoke, { argv: ['x'] });
        await new Promise(resolve => setImmediate(resolve));
        const closed = new Promise(resolve => channel.once('close', resolve));
        channel.destroy();
        await closed;
        await expect.poll(() => channel.carrierTermination?.requestedBy.kind).toBe('abort');
    });

    it('closes the channel when the provider refuses the stream role', async () => {
        const channel = openManagedNativeChannel(correlation, async () => { throw new Error('provider_unavailable'); }, { argv: ['x'] });
        const failure = await new Promise<Error>(resolve => channel.once('error', resolve));
        expect(failure.message).toContain('provider_unavailable');
    });
});

describe('Session holder bootstrap in a managed guest', () => {
    it.each(['supported', 'unsupported', 'created'] as const)('probes only the selected existing guest before admitting attachment (%s)', async mode => {
        const calls: string[] = [];
        const launch = correlation.resource.contributionRef;
        const prepare = prepareManagedWorkspaceAttachment({
            managedId: 'request', launch: { provider: launch, schemaVersion: 1, choices: { existing: 'same-resource' } },
            invoke: async (role, body): Promise<JsonValue> => {
                calls.push(role);
                if (role === 'acquire') {
                    expect(body).toEqual({ managedId: 'request', launch: { existing: 'same-resource' } });
                    return { kind: 'bound', resource: { ...correlation.resource, ...(mode === 'created' ? { origin: 'created' } : {}) } };
                }
                expect(role).toBe('exec');
                expect(body).toMatchObject({ resource: { id: 'same-resource' }, allowWake: false });
                return { stdoutBase64: encodeBase64(new TextEncoder().encode(mode === 'unsupported'
                    ? 'Windows_NT\nAMD64\nC:/Users/guest\n' : 'Linux\nx86_64\n/home/guest\n')),
                    stderrBase64: '', stdoutTruncated: false, stderrTruncated: false,
                    termination: { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: 0 } } };
            },
        });
        if (mode === 'supported') {
            await expect(prepare).resolves.toMatchObject({ resource: correlation.resource,
                platform: { os: 'linux', arch: 'x64', home: '/home/guest' } });
        } else {
            await expect(prepare).rejects.toMatchObject({ code: mode === 'unsupported' ? 'session_holder_unavailable' : 'resource_mismatch' });
        }
        expect(calls).toEqual(mode === 'created' ? ['acquire'] : ['acquire', 'exec']);
    });

    it.each([
        'Windows_NT\nAMD64\nC:/Users/guest\n',
        'FreeBSD\nx86_64\n/home/guest\n',
        'Linux\nriscv64\n/home/guest\n',
    ])('F8: refuses an unsupported holder platform before artifact resolution or delivery (%j)', async stdout => {
        let probes = 0;
        await expect(ensureManagedGuestSessionHolder({ version: 'test',
            io: {
                exec: async () => { probes += 1; return { status: 0, stdout, stderr: '' }; },
                putFile: async () => { throw new Error('unexpected artifact delivery'); },
            },
            resolveArtifacts: async () => { throw new Error('unexpected artifact resolution'); },
        })).rejects.toMatchObject({ code: 'session_holder_unavailable' });
        expect(probes).toBe(1);
    });

    it('retains a placement failure with its exit status and a redacted stderr tail', async () => {
        const secret = 'holder-fixture-private-token';
        const placement = ensureManagedGuestSessionHolder({ version: 'test',
            platform: { os: 'linux', arch: 'x64', home: '/home/guest' },
            io: { exec: async () => ({ status: 1, stdout: 'private output',
                stderr: `${'old diagnostic\n'.repeat(1024)}\nAuthorization: Bearer ${secret}\nchmod: Operation not permitted` }),
                putFile: async () => { throw new Error('must not upload'); } },
            resolveArtifacts: async () => ({ holder: { bytes: new Uint8Array(), sha256: 'unused' },
                helper: { bytes: new Uint8Array(), sha256: 'unused' } }),
        });
        await expect(placement).rejects.toMatchObject({ code: 'remote_command_failed', details: { kind: 'managedNative',
            nativeCause: { localCause: 'native_command_failed', command: 'run', exitCode: 1, stderrTruncated: true,
                stderr: expect.stringMatching(/chmod: Operation not permitted$/u) } } });
        await expect(placement).rejects.not.toMatchObject({ details: { nativeCause: { stderr: expect.stringContaining(secret) } } });
    });

    it('retains a platform probe refusal before artifact resolution', async () => {
        await expect(ensureManagedGuestSessionHolder({ version: 'test',
            io: { exec: async () => ({ status: 127, stdout: '', stderr: '' }),
                putFile: async () => { throw new Error('must not upload'); } },
            resolveArtifacts: async () => { throw new Error('must not resolve artifacts'); },
        })).rejects.toMatchObject({ code: 'remote_command_failed' });
    });
    // The guest is this host's shell in a private HOME: putFile and exec are the
    // provider's two native roles, implemented at the OS boundary.
    async function guest(os: 'linux' | 'darwin' = 'linux') {
        const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const { spawn } = await import('node:child_process');
        const home = await mkdtemp(join(tmpdir(), 'holder-guest-'));
        const puts: string[] = [];
        let placementCommands = 0;
        let tamperedFile: string | null = null;
        const io: ManagedNativeBootstrapIO = {
            putFile: async ({ path, bytes }) => {
                puts.push(path);
                await writeFile(path, tamperedFile !== null && path.includes(tamperedFile) ? Buffer.from('tampered') : bytes);
            },
            exec: ({ command }) => command.startsWith('uname')
                ? Promise.resolve({ status: 0, stdout: `${os === 'darwin' ? 'Darwin' : 'Linux'}\nx86_64\n${home}\n`, stderr: '' })
                : new Promise((resolve, reject) => {
                placementCommands++;
                const child = spawn('sh', ['-c', command], { env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
                let stdout = ''; let stderr = '';
                child.stdout.on('data', (chunk: Buffer) => { stdout += chunk; });
                child.stderr.on('data', (chunk: Buffer) => { stderr += chunk; });
                child.once('error', reject);
                child.once('close', status => resolve({ status: status ?? 1, stdout, stderr }));
            }),
        };
        return { home, io, puts, placementCommands: () => placementCommands,
            tamper: (file: string | null = '') => { tamperedFile = file; }, dispose: () => rm(home, { recursive: true, force: true }) };
    }
    const artifact = (text: string) => ({ bytes: new TextEncoder().encode(text), sha256: createHash('sha256').update(text).digest('hex') });
    const artifacts = { holder: artifact('#!/bin/sh\necho holder\n'), helper: artifact('#!/bin/sh\necho helper\n') };

    it.each(['linux', 'darwin'] as const)('places both %s binaries once, digest-checked, and reuses them', async os => {
        const g = await guest(os);
        try {
            const resolve = vi.fn(async (platform: Readonly<{ os: string; arch: string }>) => { expect(platform.os).toBe(os); return artifacts; });
            let markFirstUpload!: () => void;
            const firstUpload = new Promise<void>(resolve => { markFirstUpload = resolve; });
            let releaseUploads!: () => void;
            const uploadsReleased = new Promise<void>(resolve => { releaseUploads = resolve; });
            let startedUploads = 0;
            const placement = ensureManagedGuestSessionHolder({ version: '0.3.0-test', resolveArtifacts: resolve,
                io: { ...g.io, async putFile(request) {
                    startedUploads++;
                    markFirstUpload();
                    await uploadsReleased;
                    await g.io.putFile(request);
                } },
            });
            await Promise.race([firstUpload, placement]);
            const uploadsBeforeEitherCompleted = startedUploads;
            releaseUploads();
            const placed = await placement;
            expect(uploadsBeforeEitherCompleted).toBe(2);
            expect(placed.holderPath).toBe(`${g.home}/.happier/holder/0.3.0-test/happier-session-holder`);
            expect(placed.helperPath).toBe(`${g.home}/.happier/holder/0.3.0-test/happier-process-custody`);
            expect(placed.socketDirectory).toBe(`${g.home}/.happier/holder/run`);
            expect(g.puts).toHaveLength(2);
            const coldOperations = g.placementCommands() + g.puts.length;
            const run = await g.io.exec({ command: `"${placed.holderPath}"; stat -c %a "${placed.socketDirectory}"` });
            expect(run.stdout).toBe('holder\n700\n');
            const beforeWarm = g.placementCommands() + g.puts.length;
            await ensureManagedGuestSessionHolder({ io: g.io, version: '0.3.0-test', resolveArtifacts: resolve });
            expect(g.puts).toHaveLength(2);
            expect({ cold: coldOperations, warm: g.placementCommands() + g.puts.length - beforeWarm }).toEqual({ cold: 4, warm: 1 });
        } finally { await g.dispose(); }
    });

    it.each(['linux', 'darwin'] as const)('refuses a tampered %s payload and promotes nothing', async os => {
        const g = await guest(os);
        try {
            g.tamper();
            await expect(ensureManagedGuestSessionHolder({ io: g.io, version: 'v', resolveArtifacts: async () => artifacts }))
                .rejects.toMatchObject({ code: 'session_holder_digest_mismatch' });
            const listed = await g.io.exec({ command: `ls -A "${g.home}/.happier/holder/v"` });
            expect(listed.stdout).toBe('');
        } finally { await g.dispose(); }
    });

    it('keeps the verified holder when its helper is corrupt and retries only the missing helper', async () => {
        const g = await guest();
        try {
            const input = { io: g.io, version: 'v', resolveArtifacts: async () => artifacts };
            g.tamper('happier-process-custody');
            await expect(ensureManagedGuestSessionHolder(input)).rejects.toMatchObject({ code: 'session_holder_digest_mismatch' });
            expect((await g.io.exec({ command: `ls -A "${g.home}/.happier/holder/v"` })).stdout).toBe('happier-session-holder\n');

            g.tamper(null);
            const repaired = await ensureManagedGuestSessionHolder(input);
            expect(g.puts).toHaveLength(3);
            expect(g.puts[2]).toContain('.happier-process-custody.');
            expect((await g.io.exec({ command: `"${repaired.helperPath}"` })).stdout).toBe('helper\n');
        } finally { await g.dispose(); }
    });

    it('preserves the upload refusal and clears staged bytes when the helper upload fails', async () => {
        const g = await guest();
        try {
            const refusal = Object.assign(new Error('Guest disconnected during upload'), { code: 'provider_unavailable' });
            await expect(ensureManagedGuestSessionHolder({ version: 'v', resolveArtifacts: async () => artifacts,
                io: { ...g.io, putFile: async request => {
                    await g.io.putFile(request);
                    if (request.path.includes('happier-process-custody')) throw refusal;
                } },
            })).rejects.toBe(refusal);
            expect((await g.io.exec({ command: `ls -A "${g.home}/.happier/holder/v"` })).stdout).toBe('');
        } finally { await g.dispose(); }
    });

    it('F8: rejects a same-length altered guest holder binary on warm reuse and re-uploads verified bytes', async () => {
        const g = await guest('linux');
        try {
            const placed = await ensureManagedGuestSessionHolder({
                io: g.io,
                version: '0.3.0-warm-f8',
                platform: { os: 'linux', arch: 'x64', home: g.home },
                resolveArtifacts: async () => artifacts,
            });
            expect(g.puts).toHaveLength(2);

            // Mutate the placed holder binary to different bytes of the EXACT SAME byte length (keeping +x).
            const tamperedText = '#!/bin/sh\necho PWNED!\n';
            expect(tamperedText.length).toBe(artifacts.holder.bytes.length);
            await g.io.exec({ command: `printf '%s' '${tamperedText}' > "${placed.holderPath}" && chmod 755 "${placed.holderPath}"` });
            expect((await g.io.exec({ command: `"${placed.holderPath}"` })).stdout).toBe('PWNED!\n');

            const repaired = await ensureManagedGuestSessionHolder({
                io: g.io,
                version: '0.3.0-warm-f8',
                platform: { os: 'linux', arch: 'x64', home: g.home },
                resolveArtifacts: async () => artifacts,
            });
            expect(g.puts).toHaveLength(3);
            expect((await g.io.exec({ command: `"${repaired.holderPath}"` })).stdout).toBe('holder\n');
        } finally { await g.dispose(); }
    });
});
