import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RelayHostEngine } from '@happier-dev/cli-common/systemTasks';
import { installVersionedPayload, resolveInstalledFirstPartyComponentPaths } from '@happier-dev/cli-common/firstPartyRuntime';

const { preparePayloadMock, createRelayHostEngineMock, createLocalPersonalHomeHostMock, personalHomeSystemTaskOperationsStub } = vi.hoisted(() => {
    const personalHomeSystemTaskOperationsStub = { inspect: vi.fn(async () => ({ purpose: 'personal-home' })) };
    return {
        preparePayloadMock: vi.fn(),
        createRelayHostEngineMock: vi.fn(),
        personalHomeSystemTaskOperationsStub,
        createLocalPersonalHomeHostMock: vi.fn((_target: Readonly<{
            engine: unknown;
            homeDir?: string;
            channel: string;
            mode: string;
        }>) => ({
            releaseRing: 'preview' as const,
            createOperations: vi.fn(async () => ({})),
            createSystemTaskOperations: vi.fn(async () => personalHomeSystemTaskOperationsStub),
            createRelocationDestinationOwner: vi.fn(async () => ({})),
        })),
    };
});

// The release download is the network boundary. Its owning module is mocked, because the acquisition owner imports it directly.
vi.mock('../../../../packages/cli-common/src/firstPartyRuntime/prepareFirstPartyComponentPayloadFromGitHubRelease.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/cli-common/firstPartyRuntime')>();
    return {
        ...actual,
        prepareFirstPartyComponentPayloadFromGitHubRelease: preparePayloadMock,
        resolveFirstPartyComponentRelease: async () => { throw new Error('Release lookup is offline in bootstrap tests'); },
    };
});

vi.mock('@happier-dev/cli-common/relayHost', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/cli-common/relayHost')>();
    return { ...actual, createLocalPersonalHomeHost: createLocalPersonalHomeHostMock };
});

vi.mock('@happier-dev/cli-common/systemTasks', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/cli-common/systemTasks')>();
    return {
        ...actual,
        createRelayHostEngine: (...args: unknown[]) => {
            createRelayHostEngineMock(...args);
            return actual.createRelayHostEngine(...(args as Parameters<typeof actual.createRelayHostEngine>));
        },
    };
});

import {
    createBootstrapPersonalHomeSystemTaskOperations,
    installOrUpdateRelayRuntimeDefault,
    readRelayRuntimeStatusDefault,
} from './relayRuntimeTasks.js';

import { runRemoteBootstrapCommandDefault } from './remoteSshBootstrapTasks.js';
import { runRemoteRelayRuntimeCommandDefault, testRemoteSshConnectionDefault } from './remoteSshManageHostTasks.js';

afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
});

describe('Personal Home operation composition', () => {
    it('builds Personal Home task operations from the shared local composition owner with the bootstrap engine', async () => {
        const readStatus = vi.fn<RelayHostEngine['readStatus']>(async () => ({
            installed: true,
            version: 'happier-server-v9',
            service: { active: true, enabled: true },
            baseUrl: 'http://127.0.0.1:43123',
            healthy: true,
            purpose: { kind: 'personal-home' as const, canonicalServerUrl: 'http://127.0.0.1:43123' },
        }));
        const engine: RelayHostEngine = {
            readStatus,
            readLocalStatuses: vi.fn<RelayHostEngine['readLocalStatuses']>(async requests => Promise.all(requests.map(request => readStatus(request)))),
            installOrUpdate: vi.fn(async () => ({ relayUrl: 'http://127.0.0.1:43123', mode: 'user' as const })),
            control: vi.fn(async () => undefined),
        };

        const operations = await createBootstrapPersonalHomeSystemTaskOperations({
            engine,
            homeDir: '/tmp/home',
            channel: 'preview',
            mode: 'system',
        });

        expect(operations).toBe(personalHomeSystemTaskOperationsStub);
        expect(createLocalPersonalHomeHostMock).toHaveBeenCalledTimes(1);
        // hsetup contributes only its host boundaries; every Personal Home dependency
        // and policy is decided by the shared composition owner in cli-common.
        expect(createLocalPersonalHomeHostMock).toHaveBeenCalledWith({
            engine,
            homeDir: '/tmp/home',
            channel: 'preview',
            mode: 'system',
        });
    });

    it('falls back to the bootstrap relay host engine when the caller supplies none', async () => {
        await createBootstrapPersonalHomeSystemTaskOperations({ channel: 'stable', mode: 'user' });

        expect(createRelayHostEngineMock).toHaveBeenCalledTimes(1);
        const target = createLocalPersonalHomeHostMock.mock.calls[0]?.[0];
        expect(target).toMatchObject({ channel: 'stable', mode: 'user' });
        expect(target?.engine).toBeTruthy();
        expect(target?.homeDir).toBeUndefined();
    });
});

function createFakeSsh(): Readonly<{
    binDir: string;
    cleanup: () => void;
    readInvocations: () => string[][];
}> {
    const rootDir = mkdtempSync(join(tmpdir(), 'hsetup-relay-fake-ssh-'));
    const binDir = join(rootDir, 'bin');
    const sshPath = join(binDir, 'ssh');
    const scpPath = join(binDir, 'scp');
    const logPath = join(rootDir, 'invocations.log');

    mkdirSync(binDir, { recursive: true });
    writeFileSync(logPath, '', 'utf8');
    writeFileSync(
        sshPath,
        `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');

const logPath = process.env.HAPPIER_FAKE_SSH_LOG_PATH;
const argv = process.argv.slice(2);
appendFileSync(logPath, JSON.stringify(argv) + '\\n');
const expectedHostKey = process.env.HAPPIER_FAKE_SSH_HOST_KEY;
if (expectedHostKey) {
    const knownHosts = argv.find((arg) => arg.startsWith('UserKnownHostsFile='))?.slice('UserKnownHostsFile='.length);
    if (!knownHosts || readFileSync(knownHosts, 'utf8').trim() !== expectedHostKey) {
        process.stderr.write('Host key verification failed.\\n');
        process.exit(255);
    }
}
const remoteCommand = String(argv.at(-1) ?? '');
const next = (() => {
    if (remoteCommand.includes('uname -s') && remoteCommand.includes('uname -m')) {
        return { status: 0, stdout: '{"platform":"linux","arch":"x86_64"}\\n', stderr: '' };
    }
    if (remoteCommand.includes('previous_target=') && remoteCommand.includes('version_path')) {
        return { status: 0, stdout: 'current=1.2.3\\nprevious=\\nversion=1.2.3\\n', stderr: '' };
    }
    if (remoteCommand.includes('printf') && remoteCommand.includes('$HOME')) {
        return { status: 0, stdout: '/home/test\\n', stderr: '' };
    }
    if (remoteCommand.includes('relay host install')) {
        return { status: 0, stdout: '{"ok":true,"kind":"relay_host_install","data":{"relayUrl":"http://127.0.0.1:3005","mode":"user"}}\\n', stderr: '' };
    }
    if (remoteCommand.includes('--property=LoadState,ActiveState')) {
        return { status: 0, stdout: 'LoadState=not-found\\nActiveState=inactive\\n', stderr: '' };
    }
    if (remoteCommand.includes('--property=UnitFileState,ActiveState,SubState')) {
        return { status: 0, stdout: 'UnitFileState=disabled\\nActiveState=inactive\\nSubState=dead\\n', stderr: '' };
    }
    if (remoteCommand.includes('self-host-state.json')) {
        return { status: 0, stdout: '\\n', stderr: '' };
    }
    if (remoteCommand.includes('server.env')) {
        return { status: 0, stdout: '\\n', stderr: '' };
    }
    if (remoteCommand.includes(' relay host install ')) {
        return { status: 0, stdout: '{"ok":true,"kind":"relay_host_install","data":{"relayUrl":"http://127.0.0.1:3005","mode":"user"}}\\n', stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
})();

if (next.stdout) process.stdout.write(String(next.stdout));
if (next.stderr) process.stderr.write(String(next.stderr));
process.exit(Number(next.status ?? 0));
`,
        'utf8',
    );
    chmodSync(sshPath, 0o755);
    writeFileSync(
        scpPath,
        `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');

const logPath = process.env.HAPPIER_FAKE_SSH_LOG_PATH;
appendFileSync(logPath, JSON.stringify(['scp', ...process.argv.slice(2)]) + '\\n');
process.exit(0);
`,
        'utf8',
    );
    chmodSync(scpPath, 0o755);

    return {
        binDir,
        cleanup() {
            rmSync(rootDir, { recursive: true, force: true });
        },
        readInvocations() {
            const raw = readFileSync(logPath, 'utf8').trim();
            return raw ? raw.split('\n').map((line) => JSON.parse(line) as string[]) : [];
        },
    };
}

function withPatchedPath<T>(binDir: string, run: () => Promise<T>): Promise<T> {
    const previousPath = process.env.PATH;
    const previousLogPath = process.env.HAPPIER_FAKE_SSH_LOG_PATH;
    process.env.PATH = `${binDir}:${previousPath ?? ''}`;
    process.env.HAPPIER_FAKE_SSH_LOG_PATH = join(binDir, '..', 'invocations.log');
    return run().finally(() => {
        if (previousPath === undefined) {
            delete process.env.PATH;
        } else {
            process.env.PATH = previousPath;
        }
        if (previousLogPath === undefined) {
            delete process.env.HAPPIER_FAKE_SSH_LOG_PATH;
        } else {
            process.env.HAPPIER_FAKE_SSH_LOG_PATH = previousLogPath;
        }
    });
}

describe('installOrUpdateRelayRuntimeDefault', () => {
    it('checks a policy-only Home restart against the local state even when payload acquisition is unavailable', async () => {
        const root = mkdtempSync(join(tmpdir(), 'hsetup-relay-closure-'));
        const previousCwd = process.cwd();
        try {
            vi.stubEnv('HOME', join(root, 'home'));
            vi.stubEnv('USERPROFILE', join(root, 'home'));
            vi.stubEnv('HAPPIER_HOME_DIR', join(root, 'happier'));
            vi.stubEnv('HAPPIER_BOOTSTRAP_SELF_HOST_SERVER_PATH', undefined);
            vi.stubEnv('PATH', '');
            process.chdir(root);
            preparePayloadMock.mockRejectedValueOnce(new Error('Payload acquisition is offline'));
            const canonicalServerUrl = 'http://127.0.0.1:43123';

            await expect(installOrUpdateRelayRuntimeDefault({
                target: { kind: 'local' },
                channel: 'stable',
                mode: 'user',
                purpose: { kind: 'personal-home', canonicalServerUrl },
                expectedPersonalHomeState: { installed: true, canonicalServerUrl, dataPresent: true },
                env: { AUTH_ANONYMOUS_SIGNUP_ENABLED: '0' },
            }, { runLocalServiceCommands: false, skipLocalHealthCheck: true })).rejects.toMatchObject({
                code: 'personal_home_bootstrap_interrupted',
            });
            expect(preparePayloadMock).not.toHaveBeenCalled();
        } finally {
            preparePayloadMock.mockReset();
            process.chdir(previousCwd);
            rmSync(root, { recursive: true, force: true });
        }
    });

    it.each([false, true])('records the selected local server version (external override: %s)', async (external) => {
        const root = mkdtempSync(join(tmpdir(), 'hsetup-relay-selection-'));
        const osHome = join(root, 'home');
        const previousCwd = process.cwd();
        try {
            vi.stubEnv('HOME', osHome);
            vi.stubEnv('USERPROFILE', osHome);
            vi.stubEnv('HAPPIER_HOME_DIR', join(root, 'happier'));
            vi.stubEnv('PATH', '');
            process.chdir(root);
            const component = { componentId: 'happier-server' as const, processEnv: process.env };
            const layout = resolveInstalledFirstPartyComponentPaths(component);
            const relativeBinary = relative(layout.currentPath, layout.binaryPath);
            const payloadRoot = join(root, 'payload');
            const incumbent = join(payloadRoot, relativeBinary);
            const unrelated = join(layout.versionsDir, '2.0.0', relativeBinary);
            const externalCommand = join(root, 'external', basename(relativeBinary));
            for (const [file, contents] of [[incumbent, 'incumbent'], [externalCommand, 'external']]) {
                mkdirSync(dirname(file), { recursive: true });
                writeFileSync(file, `#!/bin/sh\n# ${contents}\nexit 0\n`, { mode: 0o755 });
            }
            await installVersionedPayload({ ...component, versionId: '1.0.0', payloadRoot });
            mkdirSync(dirname(unrelated), { recursive: true });
            writeFileSync(unrelated, 'unrelated', { mode: 0o755 });
            vi.stubEnv('HAPPIER_BOOTSTRAP_SELF_HOST_SERVER_PATH', external ? externalCommand : undefined);

            await installOrUpdateRelayRuntimeDefault({
                target: { kind: 'local' }, channel: 'stable', mode: 'user',
            }, { runLocalServiceCommands: false, skipLocalHealthCheck: true });

            const installRoot = join(osHome, '.happier', 'self-host');
            const state = JSON.parse(readFileSync(join(installRoot, 'self-host-state.json'), 'utf8'));
            expect(readFileSync(join(installRoot, 'bin', basename(relativeBinary)), 'utf8'))
                .toContain(external ? '# external' : '# incumbent');
            expect(state.version ?? null).toBe(external ? null : '1.0.0');
        } finally {
            process.chdir(previousCwd);
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('installs the local relay runtime without requiring `hstack self-host install`', async () => {
        const rootDir = mkdtempSync(join(tmpdir(), 'hsetup-local-relay-runtime-install-'));
        const happyHomeDir = join(rootDir, '.happier-home');
        const fakeOsHomeDir = join(rootDir, '.home');
        const payloadRoot = join(rootDir, 'payload');
        const previousHomeDir = process.env.HAPPIER_HOME_DIR;
        const previousPath = process.env.PATH;
        const previousCwd = process.cwd();
        const previousHome = process.env.HOME;
        const previousUserProfile = process.env.USERPROFILE;

        try {
            mkdirSync(payloadRoot, { recursive: true });
            writeFileSync(
                join(payloadRoot, 'happier-server'),
                '#!/bin/sh\nexit 0\n',
                'utf8',
            );
            chmodSync(join(payloadRoot, 'happier-server'), 0o755);

            preparePayloadMock.mockImplementation(async ({ componentId }) => {
                if (componentId === 'hstack') {
                    throw new Error('unexpected hstack acquisition');
                }
                return {
                    versionId: '1.2.3',
                    payloadRoot,
                    cleanup: async () => {},
                };
            });

            process.env.HAPPIER_HOME_DIR = happyHomeDir;
            process.env.HOME = fakeOsHomeDir;
            process.env.USERPROFILE = fakeOsHomeDir;
            process.env.PATH = '';
            process.chdir(rootDir);

            await expect(installOrUpdateRelayRuntimeDefault({
                target: {
                    kind: 'local',
                },
                channel: 'stable',
                mode: 'user',
            }, {
                runLocalServiceCommands: false,
                skipLocalHealthCheck: true,
            })).resolves.toMatchObject({
                relayUrl: 'http://127.0.0.1:3005',
                mode: 'user',
            });

            expect(preparePayloadMock).toHaveBeenCalledWith(expect.objectContaining({
                componentId: 'happier-server',
            }));
            expect(createRelayHostEngineMock).toHaveBeenCalled();

            const installRoot = join(fakeOsHomeDir, '.happier', 'self-host');
            expect(readFileSync(join(installRoot, 'self-host-state.json'), 'utf8')).toContain('"version"');
            expect(readFileSync(join(installRoot, 'config', 'server.env'), 'utf8')).toContain('PORT=3005');
        } finally {
            if (previousHomeDir === undefined) {
                delete process.env.HAPPIER_HOME_DIR;
            } else {
                process.env.HAPPIER_HOME_DIR = previousHomeDir;
            }
            if (previousHome === undefined) {
                delete process.env.HOME;
            } else {
                process.env.HOME = previousHome;
            }
            if (previousUserProfile === undefined) {
                delete process.env.USERPROFILE;
            } else {
                process.env.USERPROFILE = previousUserProfile;
            }
            if (previousPath === undefined) {
                delete process.env.PATH;
            } else {
                process.env.PATH = previousPath;
            }
            process.chdir(previousCwd);
            rmSync(rootDir, { recursive: true, force: true });
        }
    });

});

describe('installOrUpdateRelayRuntimeDefault', () => {
    it.each(['stable', 'dev', 'alpha'] as const)('runs the installed %s CLI for the remote relay install', async channel => {
        const fakeSsh = createFakeSsh();
        const controller = new AbortController();
        const installRemoteFirstPartyComponent = vi.fn(async ({ componentId }: Readonly<{
            componentId: 'happier-cli' | 'happier-server';
        }>) => ({
            binaryPath: componentId === 'happier-cli'
                ? (channel === 'alpha' ? '$HOME/.happier-alpha/cli-alpha/current/happier' : '$HOME/.happier/cli/current/happier')
                : '$HOME/.happier/server/current/happier-server',
            versionId: '1.2.3',
            source: 'https://example.test/payload.tgz',
        }));

        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await installOrUpdateRelayRuntimeDefault({
                    target: {
                        kind: 'ssh',
                        ssh: {
                            target: 'dev@example.test',
                            auth: 'agent',
                        },
                    },
                    channel,
                    mode: 'user',
                    signal: controller.signal,
                }, {}, {
                    installRemoteFirstPartyComponent,
                });
            });

            expect(installRemoteFirstPartyComponent).toHaveBeenCalledWith(expect.objectContaining({
                signal: controller.signal,
            }));
            const remoteCommands = fakeSsh.readInvocations().map((args) => args.join(' ')).join('\n');
            expect(remoteCommands).toContain(channel === 'alpha' ? '.happier-alpha/cli-alpha/current/happier' : '.happier/cli/current/happier');
            expect(remoteCommands).toContain(channel);
        } finally {
            fakeSsh.cleanup();
        }
    }, 15_000);

    it('does not delegate remote relay runtime installs to `hstack self-host install`', async () => {
        const fakeSsh = createFakeSsh();

        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await expect(installOrUpdateRelayRuntimeDefault({
                    target: {
                        kind: 'ssh',
                        ssh: {
                            target: 'dev@example.test',
                            auth: 'agent',
                        },
                    },
                    channel: 'stable',
                    mode: 'user',
                }, {}, {
                    installRemoteFirstPartyComponent: async ({ componentId }) => {
                        switch (componentId) {
                            case 'happier-cli':
                                return {
                                    binaryPath: '$HOME/.happier/cli/current/happier',
                                    versionId: '1.2.3',
                                    source: 'https://example.test/payload.tgz',
                                };
                            case 'happier-server':
                                return {
                                    binaryPath: '$HOME/.happier/server/current/happier-server',
                                    versionId: '1.2.3',
                                    source: 'https://example.test/payload.tgz',
                                };
                            default: {
                                const exhaustive: never = componentId;
                                throw new Error(`unexpected component id: ${String(exhaustive)}`);
                            }
                        }
                    },
                })).resolves.toMatchObject({
                    relayUrl: 'http://127.0.0.1:3005',
                    mode: 'user',
                });
            });

            const remoteCommands = fakeSsh.readInvocations().map((args) => args.join(' ')).join('\n');
            expect(remoteCommands).not.toContain('hstack');
            expect(remoteCommands).toMatch(/"\$HOME"\/\S*\.happier\/cli\/current\/happier\S* relay host install/u);
        } finally {
            fakeSsh.cleanup();
        }
    }, 15_000);
});

describe('SSH trust for remote Relay operations', () => {
    const hostKey = 'example.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

    it.each(['default app', 'explicit app', 'system'] as const)('uses the %s trust file for connection, status, and control', async (trust) => {
        const fakeSsh = createFakeSsh();
        const home = join(fakeSsh.binDir, '..', 'home');
        const appPath = join(home, 'ssh', 'known_hosts');
        const explicitPath = join(home, 'chosen_known_hosts');
        vi.stubEnv('HAPPIER_HOME_DIR', home);
        const params = {
            ssh: { target: 'dev@example.test', auth: 'agent' as const, ...(trust === 'default app' ? {} : { knownHostsPath: explicitPath }) },
            auth: { mode: 'agent' as const },
            knownHostsMode: trust === 'system' ? 'system' as const : 'app' as const,
            channel: 'stable' as const,
            mode: 'user' as const,
        };
        try {
            if (trust !== 'system') {
                mkdirSync(join(home, 'ssh'), { recursive: true });
                writeFileSync(trust === 'default app' ? appPath : explicitPath, hostKey + '\n');
                vi.stubEnv('HAPPIER_FAKE_SSH_HOST_KEY', hostKey);
            }
            await withPatchedPath(fakeSsh.binDir, async () => {
                await testRemoteSshConnectionDefault(params);
                await expect(runRemoteRelayRuntimeCommandDefault({ ...params, action: 'status' })).resolves.toMatchObject({
                    installed: false,
                });
                await runRemoteRelayRuntimeCommandDefault({ ...params, action: 'stop' });
            });
            const invocations = fakeSsh.readInvocations();
            expect(invocations.some((args) => args.at(-1)?.includes('systemctl --user stop'))).toBe(true);
            const expected = trust === 'system' ? [] : [`UserKnownHostsFile=${trust === 'default app' ? appPath : explicitPath}`];
            for (const args of invocations) {
                expect(args.filter((arg) => arg.startsWith('UserKnownHostsFile='))).toEqual(expected);
            }
        } finally {
            fakeSsh.cleanup();
        }
    });

    it('uses the default app trust file during bootstrap install and relocation runtime preparation', async () => {
        const fakeSsh = createFakeSsh();
        const home = join(fakeSsh.binDir, '..', 'home');
        const payloadRoot = join(home, 'payload');
        mkdirSync(payloadRoot, { recursive: true });
        writeFileSync(join(payloadRoot, 'happier'), '', { mode: 0o755 });
        vi.stubEnv('HAPPIER_HOME_DIR', home);
        preparePayloadMock.mockResolvedValue({ versionId: '1.2.3', payloadRoot, source: null, cleanup: async () => {} });
        const sshConfigFile = join(home, 'selected ssh config');
        writeFileSync(sshConfigFile, 'Host home-alias\n HostName example.test\n');
        const ssh = { target: 'dev@home-alias', auth: 'agent' as const, sshConfigFile };
        const auth = { mode: 'agent' as const };
        const knownHostsMode = 'app' as const;
        try {
            mkdirSync(join(home, 'ssh'), { recursive: true });
            writeFileSync(join(home, 'ssh', 'known_hosts'), hostKey + '\n');
            vi.stubEnv('HAPPIER_FAKE_SSH_HOST_KEY', hostKey);
            await withPatchedPath(fakeSsh.binDir, async () => {
                await expect(runRemoteBootstrapCommandDefault({
                    label: 'relay.runtime.install',
                    parsed: { ssh, channel: 'stable', relay: { relayUrl: 'https://relay.example.test' } },
                    auth,
                    knownHostsMode,
                })).resolves.toMatchObject({ ok: true });
                await expect(runRemoteRelayRuntimeCommandDefault({
                    ssh, auth, knownHostsMode, channel: 'stable', mode: 'user', action: 'installOrUpdate',
                    purpose: { kind: 'personal-home', canonicalServerUrl: 'https://home.example.test:3005' },
                })).resolves.toMatchObject({ relayUrl: 'http://127.0.0.1:3005' });
            });
            const installCommands = fakeSsh.readInvocations().filter((args) => args.at(-1)?.includes('relay host install'));
            expect(installCommands).toHaveLength(2);
            expect(installCommands[1]?.at(-1)).toContain('HAPPIER_CANONICAL_SERVER_URL');
            const uploadCommands = fakeSsh.readInvocations().filter((args) => args[0] === 'scp');
            expect(uploadCommands.length).toBeGreaterThan(0);
            for (const args of uploadCommands) {
                expect(args.slice(args.indexOf('-F'), args.indexOf('-F') + 2)).toEqual(['-F', sshConfigFile]);
                expect(args).toContain('-r');
                expect(args.at(-1)).toMatch(/^dev@home-alias:\.happier\//u);
            }
            for (const args of fakeSsh.readInvocations()) {
                expect(args).toContain(`UserKnownHostsFile=${join(home, 'ssh', 'known_hosts')}`);
            }
        } finally {
            preparePayloadMock.mockReset();
            fakeSsh.cleanup();
        }
    }, 15_000);
});

describe('readRelayRuntimeStatusDefault', () => {
    it('does not delegate remote relay runtime status reads to `hstack self-host status`', async () => {
        const fakeSsh = createFakeSsh();

        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await readRelayRuntimeStatusDefault({
                    target: {
                        kind: 'ssh',
                        ssh: {
                            target: 'dev@example.test',
                            auth: 'agent',
                        },
                    },
                    channel: 'preview',
                    mode: 'user',
                });
            });

            const remoteCommands = fakeSsh.readInvocations().map((args) => args.join(' ')).join('\n');
            expect(remoteCommands).not.toContain('hstack self-host status');
            expect(remoteCommands).not.toContain("'$HOME/");
        } finally {
            fakeSsh.cleanup();
        }
    });
});
