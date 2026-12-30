import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { removeHappierTempDirAsync } from '@happier-dev/plugin-sdk/fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MachineProvisionerNativeExecResultV1Schema, MachineProvisionerObservationV1Schema, MachineProvisionerOptionsResultV1Schema, projectMachineProvisionerSelectionV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { MANAGED_NATIVE_GUEST_PLATFORM_COMMAND } from '@happier-dev/plugin-sdk/machine-provisioners/ssh';
import { ManagedMachineControllerError, prepareManagedWorkspaceAttachment } from '@happier-dev/cli-common/machines/managed';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { resolveManagedMachineRuntimeV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { PluginError, type PluginApi, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import type { ActionHandler } from '@happier-dev/plugin-sdk/actions';
import type { PluginExecSpawnRequest, PluginProcessHandle, PluginProcessOutput, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { acquire, binding, options, PLUGIN } from './manifest.js';
import { putSshFile, runSshExec, streamSsh } from './transport.js';

const { failDirectoryRemoval } = vi.hoisted(() => ({ failDirectoryRemoval: new Set<string>() }));
vi.mock('node:fs/promises', async (importOriginal) => {
    const fs = await importOriginal<typeof import('node:fs/promises')>();
    return { ...fs, async rm(path: Parameters<typeof fs.rm>[0], options?: Parameters<typeof fs.rm>[1]) {
        if (typeof path === 'string' && failDirectoryRemoval.delete(path)) {
            throw Object.assign(new Error('simulated directory removal failure'), { code: 'EACCES' });
        }
        return fs.rm(path, options);
    } };
});

const sshCleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const dispose of sshCleanup.splice(0)) await dispose();
});

describe('F6 SSH attachment', () => {
    it.each([
        { os: 'Linux', outcome: 'returns the selected SSH guest and its home' },
        { os: 'Windows_NT', outcome: 'returns typed unsupported platform instead of action_failed' },
    ])('$outcome ($os)', async ({ os }) => {
        expect(parsePluginManifest(PLUGIN.manifest)).toMatchObject({ ok: true });
        const handlers = new Map<string, ActionHandler>();
        await PLUGIN.activate({ actions: { register(id: string, handler: ActionHandler) {
            handlers.set(id, handler);
            return { dispose() {} };
        } } } as unknown as PluginApi);
        const signal = new AbortController().signal;
        let probes = 0;
        const context = { signal, services: {
            machineProvisioners: { async materializeBootstrapCredential() {
                const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, target: 'guest@outside-ssh', port: 22,
                    authMode: 'password', knownHostsPath: '/qa/known_hosts', credential: 'fixture credential' }));
                return { kind: 'bytes', bytes, async dispose() { bytes.fill(0); } };
            } },
            exec: { systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', toolId: 'ssh' } }) },
                async run(request: PluginExecSpawnRequest) {
                    probes++;
                    expect(request.args).toContain('guest@outside-ssh');
                    expect(request.args?.at(-1)).toMatch(/echo %OS%.*uname -s/u);
                    return {
                        termination: { observed: { kind: 'exit', exitCode: os === 'Linux' ? 0 : 1 }, requestedBy: { kind: 'none' } },
                        stdout: Buffer.from(os === 'Linux' ? '%OS%\nLinux\nx86_64\n/home/guest\n' : 'Windows_NT\r\n'),
                        stderr: Buffer.alloc(0), stdoutTruncated: false, stderrTruncated: false,
                    };
                },
            },
        } } as unknown as PluginInvocationContext;
        const selection = projectMachineProvisionerSelectionV1({
            launchSchema: binding.launchSchema, options: MachineProvisionerOptionsResultV1Schema.parse(options({ remoteHostId: 'outside-ssh' })),
            selection: { image: 'outside-ssh' },
        });
        expect(selection).toMatchObject({ kind: 'ready', launch: { remoteHostId: 'outside-ssh' } });
        if (selection.kind !== 'ready') throw new Error('Selection did not validate');
        const result = prepareManagedWorkspaceAttachment({ managedId: 'managed', launch: {
            provider: { pluginId: 'happier.machine.ssh', localId: 'ssh' }, schemaVersion: 1,
            choices: selection.launch,
        }, invoke: async (role, body) => {
            if (role === 'acquire') return acquire(body);
            expect(role).toBe('exec');
            expect(body).toMatchObject({ resource: { remoteHostId: 'outside-ssh' }, allowWake: false });
            return MachineProvisionerNativeExecResultV1Schema.parse(await handlers.get('exec')!(body, context));
        } });
        if (os === 'Linux') {
            await expect(result).resolves.toMatchObject({
                resource: { value: { remoteHostId: 'outside-ssh' } },
                platform: { os: 'linux', home: '/home/guest' },
            });
        } else {
            const actionResult = result.catch((error: unknown) => {
                if (!(error instanceof ManagedMachineControllerError)) throw error;
                return error.toActionFailure(MANAGED_ACQUIRE_ACTION_ID_V1);
            });
            await expect(actionResult).resolves.toMatchObject({ errorCode: 'session_holder_unavailable',
                error: 'This guest platform does not support a Session holder.' });
        }
        expect(probes).toBe(1);
    });
});

it.each([false, true])('confirms the binary upload with staging removal failure = %s', async failCleanup => {
    const credential = 'fixture password';
    const bytes = new Uint8Array([0, 128, 255]);
    const signal = new AbortController().signal;
    const context = { signal, services: {
        machineProvisioners: { async materializeBootstrapCredential() {
            const envelope = new TextEncoder().encode(JSON.stringify({ v: 1, target: 'guest@outside-ssh',
                authMode: 'password', knownHostsPath: '/qa/known_hosts', credential }));
            return { kind: 'bytes', bytes: envelope, async dispose() { envelope.fill(0); } };
        } },
        exec: { systemTools: { resolve: async ({ toolId }: { toolId: string }) => ({ executable: { kind: 'systemTool', toolId } }) },
            async run(request: PluginExecSpawnRequest) {
                expect(request.executable).toEqual({ kind: 'systemTool', toolId: 'scp' });
                const localPath = request.args?.at(-2);
                expect(localPath).toBeTruthy();
                if (!localPath) throw new Error('Missing upload file');
                expect(await readFile(localPath)).toEqual(Buffer.from(bytes));
                if (process.platform !== 'win32') expect((await stat(localPath)).mode & 0o777).toBe(0o640);
                expect(request.args?.at(-1)).toBe('guest@outside-ssh:/guest/upload');
                expect(request.args?.join(' ')).not.toContain(credential);
                expect(request.env).toEqual({
                    HAPPIER_SSH_PASSWORD: credential, SSH_ASKPASS: expect.any(String), SSH_ASKPASS_REQUIRE: 'force', DISPLAY: expect.any(String),
                });
                if (failCleanup) {
                    const directory = dirname(localPath);
                    sshCleanup.push(() => removeHappierTempDirAsync(directory));
                    failDirectoryRemoval.add(directory);
                }
                return { termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } } };
            },
        },
    } } as unknown as PluginInvocationContext;
    const stderr = vi.spyOn(process.stderr, 'write');
    try {
        await expect(putSshFile({ resource: { remoteHostId: 'fixture' }, guestPath: '/guest/upload',
            bytesBase64: Buffer.from(bytes).toString('base64'), mode: 0o640 }, context)).resolves.toEqual({ kind: 'confirmed' });
        if (failCleanup) expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/cleanup failed.*EACCES/i));
    } finally { stderr.mockRestore(); }
});

it.each([
    { stderr: 'guest@outside-ssh: Permission denied (password).', code: 'ssh_password_authentication_failed' },
    { stderr: 'Host key verification failed.', code: 'ssh_host_key_unverified' },
    { stderr: 'scp: dest open "/private/remote": Permission denied', code: 'provider_unavailable' },
])('settles a fresh SCP failure as $code without sending native stderr', async ({ stderr, code }) => {
    const handlers = new Map<string, ActionHandler>();
    await PLUGIN.activate({ actions: { register(id: string, handler: ActionHandler) {
        handlers.set(id, handler);
        return { dispose() {} };
    } } } as unknown as PluginApi);
    const context = { signal: new AbortController().signal, services: {
        machineProvisioners: { async materializeBootstrapCredential() {
            const bytes = Buffer.from(JSON.stringify({ v: 1, target: 'guest@outside-ssh', authMode: 'password',
                knownHostsPath: '/qa/known_hosts', credential: 'fixture password' }));
            return { kind: 'bytes', bytes, async dispose() { bytes.fill(0); } };
        } },
        exec: { systemTools: { resolve: async ({ toolId }: { toolId: string }) => ({ executable: { kind: 'systemTool', toolId } }) },
            async run(request: PluginExecSpawnRequest) {
                const scp = (request.executable as { toolId: string }).toolId === 'scp';
                return { termination: { observed: { kind: 'exit', exitCode: scp ? 1 : 0 }, requestedBy: { kind: 'none' } },
                    stdout: Buffer.alloc(0), stderr: Buffer.from(scp ? `${stderr}\nscp: private server detail` : ''),
                    stdoutTruncated: false, stderrTruncated: false };
            },
        },
    } } as unknown as PluginInvocationContext;
    const resource = { remoteHostId: 'outside-ssh' };
    expect(await handlers.get('inspect')!({ resource }, context)).toMatchObject({ availability: 'present' });
    const upload = handlers.get('put-file')!({ resource, guestPath: '/guest/upload', bytesBase64: 'AA==' }, context);
    if (code === 'provider_unavailable') await expect(upload).resolves.toEqual({ kind: 'unknown', code });
    else {
        const error: unknown = await upload.catch((failure: unknown) => failure);
        expect(error).toMatchObject({ name: 'PluginError', code });
        if (!(error instanceof Error)) throw new Error('Expected the projected sign-in failure');
        expect(error.message).not.toContain(stderr);
        expect(JSON.stringify(error)).not.toContain('private server detail');
    }
});

it.each(['process', 'identity', 'lease'] as const)('preserves SSH sign-in refusal after %s cleanup fails', async failure => {
    const bytes = Buffer.from(JSON.stringify({ v: 1, target: 'guest@outside-ssh', port: 22,
        authMode: 'keyfile', knownHostsPath: '/qa/known_hosts', credential: 'fixture key' }));
    let identityFile: string | undefined;
    const termination = { observed: { kind: 'exit', exitCode: 255 }, requestedBy: { kind: 'none' } } as const;
    const context = {
        signal: new AbortController().signal,
        services: {
            machineProvisioners: { async materializeBootstrapCredential() {
                return { kind: 'bytes', bytes, async dispose() {
                    bytes.fill(0);
                    if (failure === 'lease') throw new Error('simulated lease disposal failure');
                } };
            } },
            exec: {
                systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', toolId: 'ssh-client' } }) },
                async spawn(request: PluginExecSpawnRequest) {
                    identityFile = request.args?.[request.args.indexOf('-i') + 1];
                    if (!identityFile) throw new Error('Missing fixture identity file');
                    const directory = dirname(identityFile);
                    sshCleanup.push(() => removeHappierTempDirAsync(directory));
                    if (failure === 'identity') failDirectoryRemoval.add(directory);
                    return {
                        async waitForExit() { return termination; },
                        async wait() { return { termination, stderr: Buffer.from('guest@outside-ssh: Permission denied (publickey).'),
                            stderrTruncated: false, stdout: Buffer.alloc(0), stdoutTruncated: false }; },
                        async dispose() {
                            if (failure === 'process') throw new Error('simulated process disposal failure');
                        },
                    };
                },
            },
        },
    } as unknown as PluginInvocationContext;
    const stderr = vi.spyOn(process.stderr, 'write');
    try {
        await expect(streamSsh({ resource: { remoteHostId: 'fixture' }, argv: ['true'] }, context))
            .rejects.toMatchObject({ code: 'native_ssh_key_authentication_failed' });
        expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/cleanup failed/i));
        expect(bytes.every(byte => byte === 0)).toBe(true);
        if (failure !== 'identity') await expect(stat(identityFile!)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { stderr.mockRestore(); }
});

describe('SSH inspect and exec stderr contracts', () => {
    async function registerHandlers() {
        const handlers = new Map<string, ActionHandler>();
        await PLUGIN.activate({ actions: { register(id: string, handler: ActionHandler) {
            handlers.set(id, handler);
            return { dispose() {} };
        } } } as unknown as PluginApi);
        return handlers;
    }

    it('probes SSH reachability in inspect and reports present/running so native runtime is ready', async () => {
        const inspectAction = PLUGIN.manifest.contributes.actions?.find(action => action.id === 'inspect');
        expect(inspectAction?.hostAccess).toEqual(['ssh-process']);
        const handlers = await registerHandlers();
        let seenRequest: PluginExecSpawnRequest | undefined;
        const context = {
            invokedAtMs: 1_795_863_780_000,
            signal: new AbortController().signal,
            services: {
                machineProvisioners: { async materializeBootstrapCredential() {
                    const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, target: 'guest@outside-ssh', port: 37022,
                        authMode: 'keyfile', knownHostsPath: '/qa/known_hosts', credential: 'PRIVATE-KEY' }));
                    return { kind: 'bytes', bytes, async dispose() { bytes.fill(0); } };
                } },
                exec: {
                    systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', toolId: 'ssh-client' } }) },
                    async run(request: PluginExecSpawnRequest) {
                        seenRequest = request;
                        return {
                            termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
                            stdout: Buffer.from('ok\n'), stderr: Buffer.alloc(0), stdoutTruncated: false, stderrTruncated: false,
                        };
                    },
                },
            },
        } as unknown as PluginInvocationContext;
        const observation = MachineProvisionerObservationV1Schema.parse(
            await handlers.get('inspect')!({ resource: { remoteHostId: 'outside-ssh' } }, context),
        );
        expect(observation).toEqual({
            observedAt: 1_795_863_780_000,
            availability: 'present',
            power: 'running',
            storage: 'unknown',
            billing: binding.billing,
        });
        expect(seenRequest?.args).toContain('guest@outside-ssh');
        expect(seenRequest?.timeoutMs).toBe(15_000);
        const machine = ManagedMachineV1Schema.parse({
            id: 'attachment_ssh_fixture',
            homeId: 'srv_home',
            custodianAccountId: 'owner',
            launch: { provider: { pluginId: 'happier.machine.ssh', localId: 'ssh' }, schemaVersion: 1, name: 'SSH', choices: { remoteHostId: 'outside-ssh' } },
            controller: { machineId: 'ctrl-1', installationId: 'inst-1' },
            allocation: 'bound',
            creationState: 'active',
            resource: { contributionRef: { pluginId: 'happier.machine.ssh', localId: 'ssh' }, schemaVersion: 1, value: { remoteHostId: 'outside-ssh' } },
            desired: 'start',
            desiredWhen: 'now',
            intentRevision: 0,
            retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: false,
            observation,
        });
        expect(resolveManagedMachineRuntimeV1(machine, null)).toMatchObject({ available: true, ready: true });
    });

    it('reports unavailable/unknown in inspect when SSH probe fails and rethrows PluginError refusals', async () => {
        const handlers = await registerHandlers();
        const makeContext = (run: () => Promise<unknown>) => ({
            invokedAtMs: 1_795_863_780_001,
            signal: new AbortController().signal,
            services: {
                machineProvisioners: { async materializeBootstrapCredential() {
                    const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, target: 'guest@offline-ssh', port: 22,
                        authMode: 'password', knownHostsPath: '/qa/known_hosts', credential: 'pw' }));
                    return { kind: 'bytes', bytes, async dispose() { bytes.fill(0); } };
                } },
                exec: {
                    systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', toolId: 'ssh-client' } }) },
                    run,
                },
            },
        }) as unknown as PluginInvocationContext;

        const failedExit = MachineProvisionerObservationV1Schema.parse(await handlers.get('inspect')!({ resource: { remoteHostId: 'offline-ssh' } }, makeContext(async () => ({
            termination: { observed: { kind: 'exit', exitCode: 255 }, requestedBy: { kind: 'none' } },
            stdout: Buffer.alloc(0), stderr: Buffer.from('Connection refused\n'), stdoutTruncated: false, stderrTruncated: false,
        }))));
        expect(failedExit).toEqual({
            observedAt: 1_795_863_780_001,
            availability: 'unavailable',
            power: 'unknown',
            billing: binding.billing,
            reason: 'provider_unavailable',
        });

        for (const [stderr, code] of [
            ['guest@offline-ssh: Permission denied (publickey,password).\n', 'ssh_password_authentication_failed'],
            ['WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.\n', 'ssh_host_key_changed'],
            ['Host key verification failed.\n', 'ssh_host_key_unverified'],
        ]) {
            await expect(handlers.get('inspect')!({ resource: { remoteHostId: 'offline-ssh' } }, makeContext(async () => ({
                termination: { observed: { kind: 'exit', exitCode: 255 }, requestedBy: { kind: 'none' } },
                stdout: Buffer.alloc(0), stderr: Buffer.from(stderr), stdoutTruncated: false, stderrTruncated: false,
            })))).rejects.toMatchObject({ code });
        }

        const timedOut = MachineProvisionerObservationV1Schema.parse(await handlers.get('inspect')!({ resource: { remoteHostId: 'offline-ssh' } }, makeContext(async () => ({
            termination: { observed: { kind: 'signal', signal: 'SIGKILL' }, requestedBy: { kind: 'timeout' } },
            stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), stdoutTruncated: false, stderrTruncated: false,
        }))));
        expect(timedOut).toEqual({
            observedAt: 1_795_863_780_001,
            availability: 'unavailable',
            power: 'unknown',
            billing: binding.billing,
            reason: 'provider_unavailable',
        });

        await expect(handlers.get('inspect')!({ resource: { remoteHostId: 'offline-ssh' } }, makeContext(async () => {
            throw new PluginError({ code: 'credential_unavailable' });
        }))).rejects.toMatchObject({ code: 'credential_unavailable' });
    });

    it('forwards stderr bytes and stderrTruncated from runSshExec', async () => {
        const stderrBytes = Buffer.from([0x46, 0x41, 0x49, 0x4c, 0x00, 0xff, 0x0a]);
        const context = {
            signal: new AbortController().signal,
            services: {
                machineProvisioners: { async materializeBootstrapCredential() {
                    const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, target: 'guest@outside-ssh', port: 22,
                        authMode: 'password', knownHostsPath: '/qa/known_hosts', credential: 'pw' }));
                    return { kind: 'bytes', bytes, async dispose() { bytes.fill(0); } };
                } },
                exec: {
                    systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', toolId: 'ssh-client' } }) },
                    async run() {
                        return {
                            termination: { observed: { kind: 'exit', exitCode: 3 }, requestedBy: { kind: 'none' } },
                            stdout: Buffer.from('STDOUT_OK\n'),
                            stderr: stderrBytes,
                            stdoutTruncated: false,
                            stderrTruncated: true,
                        };
                    },
                },
            },
        } as unknown as PluginInvocationContext;
        const result = MachineProvisionerNativeExecResultV1Schema.parse(
            await runSshExec({ resource: { remoteHostId: 'outside-ssh' }, argv: ['sh', '-c', 'echo STDOUT_OK; exit 3'], allowWake: false }, context),
        );
        if (!('stderrBase64' in result)) throw new Error('Expected exec output payload');
        expect(Buffer.from(result.stdoutBase64, 'base64').toString('utf8')).toBe('STDOUT_OK\n');
        expect(Buffer.from(result.stderrBase64, 'base64')).toEqual(stderrBytes);
        expect(result.stderrTruncated).toBe(true);
    });

    it('throws typed cancelled on user abort in runSshExec while returning raw results on timeout and network drop', async () => {
        const makeExecContext = (controller: AbortController, run: () => Promise<unknown>) => ({
            signal: controller.signal,
            services: {
                machineProvisioners: { async materializeBootstrapCredential() {
                    const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, target: 'guest@outside-ssh', port: 22,
                        authMode: 'password', knownHostsPath: '/qa/known_hosts', credential: 'pw' }));
                    return { kind: 'bytes', bytes, async dispose() { bytes.fill(0); } };
                } },
                exec: {
                    systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', toolId: 'ssh-client' } }) },
                    run,
                },
            },
        }) as unknown as PluginInvocationContext;

        const abortController = new AbortController();
        await expect(runSshExec(
            { resource: { remoteHostId: 'outside-ssh' }, argv: ['sleep', '60'], allowWake: false },
            makeExecContext(abortController, async () => {
                abortController.abort();
                return {
                    termination: { observed: { kind: 'signal', signal: 'SIGTERM' }, requestedBy: { kind: 'abort' } },
                    stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), stdoutTruncated: false, stderrTruncated: false,
                };
            }),
        )).rejects.toMatchObject({ code: 'cancelled' });

        const timeoutResult = MachineProvisionerNativeExecResultV1Schema.parse(await runSshExec(
            { resource: { remoteHostId: 'outside-ssh' }, argv: ['sleep', '60'], allowWake: false, timeoutMs: 500 },
            makeExecContext(new AbortController(), async () => ({
                termination: { observed: { kind: 'signal', signal: 'SIGKILL' }, requestedBy: { kind: 'timeout' } },
                stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), stdoutTruncated: false, stderrTruncated: false,
            })),
        ));
        expect(timeoutResult).toMatchObject({ termination: { requestedBy: { kind: 'timeout' } } });

        const networkDropResult = MachineProvisionerNativeExecResultV1Schema.parse(await runSshExec(
            { resource: { remoteHostId: 'outside-ssh' }, argv: ['sleep', '60'], allowWake: false },
            makeExecContext(new AbortController(), async () => ({
                termination: { observed: { kind: 'exit', exitCode: 255 }, requestedBy: { kind: 'none' } },
                stdout: Buffer.alloc(0), stderr: Buffer.from('Connection closed by remote host\n'),
                stdoutTruncated: false, stderrTruncated: false,
            })),
        ));
        expect(networkDropResult).toMatchObject({
            termination: { observed: { kind: 'exit', exitCode: 255 }, requestedBy: { kind: 'none' } },
        });
    });

    it('wraps non-probing runSshExec via exec.spawn EOF supervisor without sudo, kills remote grandchildren on abort, and keeps probing direct', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'ssh-cancel-'));
        sshCleanup.push(() => rm(dir, { recursive: true, force: true }));
        const runRequests: PluginExecSpawnRequest[] = [];
        const spawnRequests: PluginExecSpawnRequest[] = [];
        const makeSpawnContext = (controller: AbortController, opts?: Readonly<{
            networkDropExit?: number;
            stderrTruncated?: boolean;
            sshDiagnostic?: string;
            authMode?: 'password' | 'keyfile';
        }>) => ({
            signal: controller.signal,
            services: {
                machineProvisioners: { async materializeBootstrapCredential() {
                    const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, target: 'guest@OUTSIDE-SSH', port: 22,
                        authMode: opts?.authMode ?? 'password', knownHostsPath: '/qa/known_hosts', credential: 'pw' }));
                    return { kind: 'bytes', bytes, async dispose() { bytes.fill(0); } };
                } },
                exec: {
                    systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', toolId: 'ssh-client' } }) },
                    async run(request: PluginExecSpawnRequest) {
                        runRequests.push(request);
                        return {
                            termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
                            stdout: Buffer.from('%OS%\nLinux\nx86_64\n/home/guest\n'),
                            stderr: Buffer.alloc(0), stdoutTruncated: false, stderrTruncated: false,
                        };
                    },
                    async spawn(request: PluginExecSpawnRequest, spawnOptions?: Readonly<{ signal?: AbortSignal }>) {
                        spawnRequests.push(request);
                        if (opts?.networkDropExit !== undefined) {
                            const dropped: PluginProcessResult = {
                                stdout: Buffer.alloc(0),
                                stderr: Buffer.from(opts.sshDiagnostic ?? 'Connection closed by remote host\n'),
                                stdoutTruncated: false,
                                stderrTruncated: false,
                                termination: { observed: { kind: 'exit', exitCode: opts.networkDropExit }, requestedBy: { kind: 'none' } },
                            };
                            return {
                                write: async () => {},
                                closeStdin: async () => {},
                                waitForExit: async () => dropped.termination,
                                wait: async () => dropped,
                                onOutput: () => ({ [Symbol.dispose]() {} }),
                                dispose: async () => {},
                            } as unknown as PluginProcessHandle;
                        }
                        const remoteCmd = request.args?.at(-1) ?? '';
                        // Models OpenSSH `-T`: closing local ssh closes remote stdin without sending SIGTERM to remote children.
                        const child = spawn('sh', ['-c', `exec ${remoteCmd}`], {
                            stdio: ['pipe', 'pipe', 'pipe'],
                            detached: true,
                        });
                        const listeners = new Set<(chunk: PluginProcessOutput) => void>();
                        let sequence = 0;
                        const stdout: Buffer[] = [];
                        const stderr: Buffer[] = [];
                        let aborted = false;
                        child.stdout.on('data', (data: Buffer) => {
                            stdout.push(data);
                            for (const listener of listeners) listener({ sequence: ++sequence, stream: 'stdout', data });
                        });
                        child.stderr.on('data', (data: Buffer) => {
                            stderr.push(data);
                            for (const listener of listeners) listener({ sequence: ++sequence, stream: 'stderr', data });
                        });
                        const onAbort = () => { aborted = true; child.stdin.end(); };
                        spawnOptions?.signal?.addEventListener('abort', onAbort, { once: true });
                        const exited = new Promise<PluginProcessResult['termination']>(resolve => child.once('exit', (code, signal) => resolve({
                            observed: signal ? { kind: 'signal', signal } : { kind: 'exit', exitCode: code ?? 255 },
                            requestedBy: aborted ? { kind: 'abort' } : { kind: 'none' },
                        })));
                        const completed = new Promise<PluginProcessResult>((resolve, reject) => {
                            child.once('error', reject);
                            child.once('close', (code, signal) => {
                                spawnOptions?.signal?.removeEventListener('abort', onAbort);
                                resolve({
                                    stdout: Buffer.concat(stdout),
                                    stderr: Buffer.concat(stderr),
                                    stdoutTruncated: false,
                                    stderrTruncated: opts?.stderrTruncated ?? false,
                                    termination: {
                                        observed: signal ? { kind: 'signal', signal } : { kind: 'exit', exitCode: code ?? 255 },
                                        requestedBy: aborted ? { kind: 'abort' } : { kind: 'none' },
                                    },
                                });
                            });
                        });
                        if (spawnOptions?.signal?.aborted) onAbort();
                        child.stdin.on('error', () => {});
                        return {
                            write: async (data: Uint8Array) => { child.stdin.write(data); },
                            closeStdin: async () => { child.stdin.end(); },
                            waitForExit: () => exited,
                            wait: () => completed,
                            onOutput: (listener: (chunk: PluginProcessOutput) => void) => {
                                listeners.add(listener);
                                return { [Symbol.dispose]() { listeners.delete(listener); } };
                            },
                            dispose: async () => { if (child.exitCode === null && child.signalCode === null) child.stdin.end(); },
                        } as unknown as PluginProcessHandle;
                    },
                },
            },
        }) as unknown as PluginInvocationContext;

        // 1. Probing stays direct (uses exec.run, never exec.spawn, preserving Windows %OS% probe).
        const probeResult = MachineProvisionerNativeExecResultV1Schema.parse(await runSshExec(
            { resource: { remoteHostId: 'outside-ssh' }, argv: ['sh', '-c', MANAGED_NATIVE_GUEST_PLATFORM_COMMAND], allowWake: false },
            makeSpawnContext(new AbortController()),
        ));
        expect(runRequests).toHaveLength(1);
        expect(spawnRequests).toHaveLength(0);
        expect(runRequests[0]?.args?.at(-1)).toMatch(/^echo %OS% && /u);
        if (!('stdoutBase64' in probeResult)) throw new Error('Expected probe output');
        expect(Buffer.from(probeResult.stdoutBase64, 'base64').toString('utf8')).toContain('Linux');

        // 2. Non-probing runs via exec.spawn wrapped in EOF supervisor (without sudo fallback) and preserves binary I/O + stderrTruncated + exit code.
        const binaryInput = Buffer.from([0x00, 0x7f, 0xff, 0x0a]);
        const normalResult = MachineProvisionerNativeExecResultV1Schema.parse(await runSshExec(
            { resource: { remoteHostId: 'outside-ssh' }, argv: ['sh', '-c', 'cat; printf "ERR_LINE" >&2; exit 23'], inputBase64: binaryInput.toString('base64'), allowWake: false },
            makeSpawnContext(new AbortController(), { stderrTruncated: true }),
        ));
        expect(spawnRequests).toHaveLength(1);
        expect(spawnRequests[0]?.args?.at(-1)).toContain('stop_group');
        expect(spawnRequests[0]?.args?.at(-1)).toContain('decode_b64()');
        expect(spawnRequests[0]?.args?.at(-1)).not.toContain('sudo -n -- /bin/kill');
        if (!('stdoutBase64' in normalResult)) throw new Error('Expected exec output');
        expect(normalResult.termination).toEqual({ observed: { kind: 'exit', exitCode: 23 }, requestedBy: { kind: 'none' } });
        expect(Buffer.from(normalResult.stdoutBase64, 'base64')).toEqual(binaryInput);
        expect(Buffer.from(normalResult.stderrBase64, 'base64').toString('utf8')).toBe('ERR_LINE');
        expect(normalResult.stderrTruncated).toBe(true);

        // 3. Aborting kills remote grandchild process group with zero orphans and settles typed cancelled.
        const abortController = new AbortController();
        const pidFile = join(dir, 'ssh-grandchild.pid');
        const running = runSshExec(
            { resource: { remoteHostId: 'outside-ssh' }, argv: ['sh', '-s'], inputBase64: Buffer.from(`(sleep 30 & echo $! > '${pidFile}'; wait)\n`).toString('base64'), allowWake: false },
            makeSpawnContext(abortController),
        );
        let grandchildPid = 0;
        await expect.poll(async () => {
            const raw = await readFile(pidFile, 'utf8').catch(() => '');
            grandchildPid = Number.parseInt(raw.trim(), 10);
            return Number.isInteger(grandchildPid) && grandchildPid > 0;
        }, { timeout: 5_000 }).toBe(true);
        sshCleanup.push(async () => { try { process.kill(grandchildPid, 'SIGKILL'); } catch {} });
        abortController.abort();
        await expect(running).rejects.toMatchObject({ code: 'cancelled', message: 'SSH command execution was cancelled' });
        await expect.poll(() => {
            try { process.kill(grandchildPid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
        }, { timeout: 5_000 }).toBe(false);

        // 4. Timeout maps to requestedBy: timeout (NOT cancelled) and network drop returns raw exit 255 (NOT cancelled).
        const timeoutResult = MachineProvisionerNativeExecResultV1Schema.parse(await runSshExec(
            { resource: { remoteHostId: 'outside-ssh' }, argv: ['sh', '-c', 'sleep 30'], timeoutMs: 150, allowWake: false },
            makeSpawnContext(new AbortController()),
        ));
        expect(timeoutResult.termination.requestedBy).toEqual({ kind: 'timeout' });

        const dropResult = MachineProvisionerNativeExecResultV1Schema.parse(await runSshExec(
            { resource: { remoteHostId: 'outside-ssh' }, argv: ['sleep', '30'], allowWake: false },
            makeSpawnContext(new AbortController(), { networkDropExit: 255 }),
        ));
        expect(dropResult.termination).toEqual({ observed: { kind: 'exit', exitCode: 255 }, requestedBy: { kind: 'none' } });

        const workspaceStream = { resource: { remoteHostId: 'outside-ssh' }, argv: ['happier-session-holder', 'connect'] };
        for (const [authMode, sshDiagnostic, code, message] of [
            ['password', 'guest@outside-ssh: Permission denied (publickey,password).', 'ssh_password_authentication_failed', 'The SSH password was rejected.'],
            ['keyfile', 'guest@outside-ssh: Permission denied (publickey,password).', 'native_ssh_key_authentication_failed', 'The SSH key was rejected.'],
            ['password', 'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.', 'ssh_host_key_changed', 'The SSH host key could not be verified.'],
        ] as const) {
            await expect(streamSsh(workspaceStream, makeSpawnContext(new AbortController(), { networkDropExit: 255, sshDiagnostic, authMode })))
                .rejects.toMatchObject({ code, message });
            await expect(runSshExec({ ...workspaceStream, allowWake: false },
                makeSpawnContext(new AbortController(), { networkDropExit: 255, sshDiagnostic, authMode })))
                .rejects.toMatchObject({ code, message });
        }
        await expect(streamSsh(workspaceStream, makeSpawnContext(new AbortController(), { networkDropExit: 255 })))
            .resolves.toEqual({ termination: dropResult.termination });
        await expect(streamSsh({ ...workspaceStream, argv: ['true'] }, makeSpawnContext(new AbortController())))
            .resolves.toMatchObject({ termination: { observed: { kind: 'exit', exitCode: 0 } } });
    });
});
