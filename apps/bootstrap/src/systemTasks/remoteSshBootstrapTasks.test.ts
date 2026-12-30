import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createOpenSshRemoteCliTransport } from '@happier-dev/cli-common/systemTasks';
import { installRemoteCli } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { describe, expect, it, vi } from 'vitest';

import {
    approveLocalRemoteAuthRequestDefault,
    createRemoteEnrollmentExecutorDefault,
    resolveRemoteSshHostTrustDefault,
    runRemoteBootstrapCommandDefault,
} from './remoteSshBootstrapTasks.js';

const SCANNED_HOST_KEY = 'example.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const DIFFERENT_HOST_KEY = 'example.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';

function createFakeSsh(scenario: Readonly<{
    keyscan?: string;
    outputs?: readonly Readonly<{ status?: number; stdout?: string; stderr?: string; signal?: 'SIGTERM' }>[];
}>): Readonly<{
    binDir: string;
    cleanup: () => void;
    readInvocations: () => string[][];
}> {
    const rootDir = mkdtempSync(join(tmpdir(), 'hsetup-fake-ssh-'));
    const binDir = join(rootDir, 'bin');
    const sshPath = join(binDir, 'ssh');
    const scpPath = join(binDir, 'scp');
    const statePath = join(rootDir, 'scenario.json');
    const logPath = join(rootDir, 'invocations.log');

    writeFileSync(
        statePath,
        JSON.stringify({
            outputs: scenario.outputs ?? [],
        }),
        'utf8',
    );
    mkdirSync(binDir, { recursive: true });
    writeFileSync(logPath, '', 'utf8');
    writeFileSync(
        sshPath,
        `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');

const statePath = process.env.HAPPIER_FAKE_SSH_STATE_PATH;
const logPath = process.env.HAPPIER_FAKE_SSH_LOG_PATH;
const argv = process.argv.slice(2);
appendFileSync(logPath, JSON.stringify(argv) + '\\n');

const state = JSON.parse(readFileSync(statePath, 'utf8'));
const outputs = Array.isArray(state.outputs) ? state.outputs : [];
const next = outputs.length > 0 ? outputs.shift() : { status: 0, stdout: '', stderr: '' };
state.outputs = outputs;
writeFileSync(statePath, JSON.stringify(state), 'utf8');

if (next.stdout) process.stdout.write(String(next.stdout));
if (next.stderr) process.stderr.write(String(next.stderr));
if (next.signal) {
    process.stdout.write('', () => process.kill(process.pid, next.signal));
} else {
process.exit(Number(next.status ?? 0));
}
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
    const keyscanPath = join(binDir, 'ssh-keyscan');
    writeFileSync(keyscanPath, `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
appendFileSync(process.env.HAPPIER_FAKE_SSH_LOG_PATH, JSON.stringify(['ssh-keyscan', ...process.argv.slice(2)]) + '\\n');
process.stdout.write(${JSON.stringify(scenario.keyscan ?? '')});
`);
    chmodSync(keyscanPath, 0o755);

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
    const previousStatePath = process.env.HAPPIER_FAKE_SSH_STATE_PATH;
    const previousLogPath = process.env.HAPPIER_FAKE_SSH_LOG_PATH;
    process.env.PATH = `${binDir}:${previousPath ?? ''}`;
    process.env.HAPPIER_FAKE_SSH_STATE_PATH = join(binDir, '..', 'scenario.json');
    process.env.HAPPIER_FAKE_SSH_LOG_PATH = join(binDir, '..', 'invocations.log');
    return run().finally(() => {
        if (previousPath === undefined) {
            delete process.env.PATH;
        } else {
            process.env.PATH = previousPath;
        }
        if (previousStatePath === undefined) {
            delete process.env.HAPPIER_FAKE_SSH_STATE_PATH;
        } else {
            process.env.HAPPIER_FAKE_SSH_STATE_PATH = previousStatePath;
        }
        if (previousLogPath === undefined) {
            delete process.env.HAPPIER_FAKE_SSH_LOG_PATH;
        } else {
            process.env.HAPPIER_FAKE_SSH_LOG_PATH = previousLogPath;
        }
    });
}

type ParsedRemoteSshBootstrapParams = Parameters<typeof runRemoteBootstrapCommandDefault>[0]['parsed'];

function createParsedRemoteBootstrapParams(channel: ParsedRemoteSshBootstrapParams['channel'] = 'stable'): ParsedRemoteSshBootstrapParams {
    return {
        ssh: {
            target: 'dev@example.test',
            auth: 'agent',
        },
        relay: {
            relayUrl: 'https://relay.example.test',
        },
        channel,
    };
}

describe('resolveRemoteSshHostTrustDefault', () => {
    it.each([
        { config: false, requestedPort: undefined, scanPort: 2201 },
        { config: true, requestedPort: 2222, scanPort: 2222 },
    ])('scans the effective hostname and port with selected config=$config', async ({ config, requestedPort, scanPort }) => {
        const tempDir = mkdtempSync(join(tmpdir(), 'hsetup-trust-alias-'));
        const knownHostsPath = join(tempDir, 'known_hosts');
        const sshConfigFile = config ? join(tempDir, 'selected ssh config') : undefined;
        if (sshConfigFile) writeFileSync(sshConfigFile, 'Host home-alias\n HostName example.test\n Port 2201\n');
        const scannedKey = SCANNED_HOST_KEY.replace('example.test', `[example.test]:${scanPort}`);
        const fakeSsh = createFakeSsh({
            outputs: [{ stdout: 'hostname example.test\nport 2201\n' }],
            keyscan: `${scannedKey}\n`,
        });
        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                const resolution = await resolveRemoteSshHostTrustDefault({
                    ssh: { target: 'dev@home-alias', auth: 'agent', knownHostsPath, sshConfigFile, port: requestedPort },
                    knownHostsMode: 'app',
                });
                expect(fakeSsh.readInvocations()).toEqual([
                    ['-G', ...(sshConfigFile ? ['-F', sshConfigFile, '-p', '2222'] : []), '--', 'dev@home-alias'],
                    ['ssh-keyscan', '-T', '5', '-p', String(scanPort), '-t', 'ed25519', 'example.test'],
                ]);
                if (resolution.status !== 'prompt') throw new Error('Expected an SSH trust prompt.');
                expect(resolution.promptData).toMatchObject({ host: `[example.test]:${scanPort}` });
                await resolution.accept();
                expect(readFileSync(knownHostsPath, 'utf8').trim()).toBe(scannedKey);
            });
        } finally {
            fakeSsh.cleanup();
            rmSync(tempDir, { recursive: true, force: true });
        }
    });
    it('prompts to replace a mismatched persisted host key instead of trusting the host implicitly', async () => {
        const tempDir = mkdtempSync(join(tmpdir(), 'hsetup-known-hosts-'));
        const knownHostsPath = join(tempDir, 'known_hosts');
        const fakeKeyscan = createFakeSsh({
            outputs: [{ stdout: 'hostname example.test\nport 22\n' }],
            keyscan: `${SCANNED_HOST_KEY}\n`,
        });

        writeFileSync(knownHostsPath, `${DIFFERENT_HOST_KEY}\n`, 'utf8');

        try {
            await withPatchedPath(fakeKeyscan.binDir, async () => {
                const resolution = await resolveRemoteSshHostTrustDefault({
                    ssh: {
                        target: 'dev@example.test',
                        auth: 'agent',
                        knownHostsPath,
                    },
                    knownHostsMode: 'app',
                });

                expect(resolution.status).toBe('prompt');
                if (resolution.status !== 'prompt') {
                    throw new Error('Expected an SSH trust prompt.');
                }
                expect(resolution.promptKind).toBe('ssh.replaceHostKey');
                expect(resolution.promptData).toEqual({
                    host: 'example.test',
                    keyType: 'ssh-ed25519',
                    fingerprint: expect.stringMatching(/^SHA256:/),
                    existingFingerprint: expect.stringMatching(/^SHA256:/),
                });

                await resolution.accept();

                expect(readFileSync(knownHostsPath, 'utf8').trim()).toBe(SCANNED_HOST_KEY);
            });
        } finally {
            fakeKeyscan.cleanup();
            rmSync(tempDir, { recursive: true, force: true });
        }
    });

    it('says that a computer which gives no host key cannot be reached', async () => {
        const fakeKeyscan = createFakeSsh({ outputs: [{ stdout: 'hostname example.test\nport 22\n' }], keyscan: '' });
        try {
            await withPatchedPath(fakeKeyscan.binDir, async () => {
                await expect(resolveRemoteSshHostTrustDefault({
                    ssh: { target: 'dev@example.test', auth: 'agent' }, knownHostsMode: 'app',
                })).rejects.toMatchObject({ code: 'native_ssh_host_key_unavailable' });
            });
        } finally {
            fakeKeyscan.cleanup();
        }
    });

    it('fails closed when an explicit trusted host key does not match the fresh scan result', async () => {
        const fakeKeyscan = createFakeSsh({
            outputs: [{ stdout: 'hostname example.test\nport 22\n' }],
            keyscan: `${SCANNED_HOST_KEY}\n`,
        });

        try {
            await withPatchedPath(fakeKeyscan.binDir, async () => {
                await expect(resolveRemoteSshHostTrustDefault({
                    ssh: {
                        target: 'dev@example.test',
                        auth: 'agent',
                        trustedHostKey: DIFFERENT_HOST_KEY,
                    },
                    knownHostsMode: 'app',
                })).rejects.toThrow(/trusted host key/i);
            });
        } finally {
            fakeKeyscan.cleanup();
        }
    });
});

describe('shared remote CLI installer', () => {
    it('rejects cancelled setup before the real installer probes the remote host', async () => {
        const controller = new AbortController();
        controller.abort();
        let remoteProbes = 0;
        await expect(installRemoteCli({ channel: 'stable', signal: controller.signal,
            transport: createOpenSshRemoteCliTransport({ channel: 'stable', ssh: createParsedRemoteBootstrapParams().ssh,
                auth: { mode: 'agent' }, knownHostsMode: 'system', signal: controller.signal,
                // Only the remote OS boundary is substituted; the installer remains real.
                exec: async () => { remoteProbes++; return { status: 0, stdout: '', stderr: '' }; },
            }),
        })).rejects.toMatchObject({ name: 'AbortError' });
        expect(remoteProbes).toBe(0);
    });
});

describe('approveLocalRemoteAuthRequestDefault', () => {
    it('uses the selected release-ring local happier runner instead of depending on PATH resolution', async () => {
        const runLocalHappierJsonCommand = vi.fn(async (params: Readonly<{ args: readonly string[]; releaseRing?: string; stdinText?: string }>) => {
            expect(params.releaseRing).toBe('preview');
            expect(params.args).toEqual([
                'auth',
                'approve',
                '--public-key',
                'public-key-123',
                '--json',
                '--request-json-stdin',
                '--home-target-from-request-json',
            ]);
            expect(JSON.parse(String(params.stdinText))).toEqual({
                publicKey: 'public-key-123',
                pairing: { secretB64Url: 'pairing-secret', createdAtMs: 1, expiresAtMs: 2 },
                supportsTokenOnly: true,
                homeTarget: {
                    kind: 'https_url',
                    url: 'https://relay.example.test',
                },
            });
            return { success: true };
        });

        await approveLocalRemoteAuthRequestDefault({
            publicKey: 'public-key-123',
            pairing: { secretB64Url: 'pairing-secret', createdAtMs: 1, expiresAtMs: 2 },
            supportsTokenOnly: true,
            parsed: createParsedRemoteBootstrapParams('preview'),
        }, {
            runLocalHappierJsonCommand,
        });

        expect(runLocalHappierJsonCommand).toHaveBeenCalledTimes(1);
    });

    it('does not pass legacy --public-server-url when a public relay URL is supplied', async () => {
        const runLocalHappierJsonCommand = vi.fn(async (params: Readonly<{ args: readonly string[] }>) => {
            expect(params.args.join(' ')).not.toContain('--public-server-url=');
            expect(params.args).toEqual([
                'auth',
                'approve',
                '--public-key',
                'public-key-123',
                '--json',
                '--request-json-stdin',
                '--home-target-from-request-json',
            ]);
            expect(JSON.parse(String((params as { stdinText?: string }).stdinText))).toEqual({
                publicKey: 'public-key-123',
                homeTarget: {
                    kind: 'https_url',
                    url: 'https://public-relay.example.test',
                    localUrl: 'https://relay.example.test',
                    webappUrl: 'https://relay.example.test',
                },
            });
            return { success: true };
        });

        await approveLocalRemoteAuthRequestDefault({
            publicKey: 'public-key-123',
            parsed: {
                ...createParsedRemoteBootstrapParams(),
                relay: {
                    relayUrl: 'https://relay.example.test',
                    publicRelayUrl: 'https://public-relay.example.test',
                },
            },
        }, {
            runLocalHappierJsonCommand,
        });

        expect(runLocalHappierJsonCommand).toHaveBeenCalledTimes(1);
    });
});

describe('runRemoteBootstrapCommandDefault', () => {
    it('continues server selection after the clean-host CLI exits 1 with its signed-out envelope', async () => {
        const fakeSsh = createFakeSsh({ outputs: [
            { status: 1, stdout: `${JSON.stringify({ v: 1, ok: false, kind: 'auth_status', error: { code: 'not_authenticated' } })}\n` },
            { status: 0, stdout: `${JSON.stringify({ v: 1, ok: true, kind: 'server_set', data: { active: { id: 'remote-home' } } })}\n` },
        ] });
        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                const request = { parsed: createParsedRemoteBootstrapParams(), auth: { mode: 'agent' as const }, knownHostsMode: 'system' as const };
                expect(await runRemoteBootstrapCommandDefault({ ...request, label: 'auth.status' }))
                    .toEqual({ ok: true, data: { authenticated: false } });
                expect(await runRemoteBootstrapCommandDefault({ ...request, label: 'server.configure' }))
                    .toEqual({ ok: true, data: { active: { id: 'remote-home' } } });
            });
            expect(fakeSsh.readInvocations().map((args) => args.at(-1))).toEqual([
                expect.stringContaining('auth status --json'), expect.stringContaining('server set'),
            ]);
        } finally { fakeSsh.cleanup(); }
    });

    it('preserves the typed auth status refusal without displaying the guest diagnostic', async () => {
        const guestDiagnostic = 'private guest credential validation detail';
        const fakeSsh = createFakeSsh({ outputs: [{
            status: 1,
            stdout: JSON.stringify({
                v: 1,
                ok: false,
                kind: 'auth_status',
                error: { code: 'auth_status_unavailable', message: guestDiagnostic },
            }),
            stderr: guestDiagnostic,
        }] });
        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                const result = await runRemoteBootstrapCommandDefault({
                    label: 'auth.status',
                    parsed: createParsedRemoteBootstrapParams(),
                    auth: { mode: 'agent' },
                    knownHostsMode: 'system',
                }).catch((error: unknown) => error);
                expect(result).toMatchObject({ code: 'auth_status_unavailable' });
                expect(result).toHaveProperty('message', expect.not.stringContaining(guestDiagnostic));
            });
        } finally { fakeSsh.cleanup(); }
    });

    it.each([
        { name: 'transport failure with a signed-out envelope', status: 255, value: { v: 1, ok: false, kind: 'auth_status', error: { code: 'not_authenticated' } } },
        { name: 'signal termination with a signed-out envelope', signal: 'SIGTERM' as const, value: { v: 1, ok: false, kind: 'auth_status', error: { code: 'not_authenticated' } } },
        { name: 'unavailable auth at exit 0', status: 0, value: { v: 1, ok: false, kind: 'auth_status', error: { code: 'auth_status_unavailable' } } },
        { name: 'missing envelope', status: 0, value: { authenticated: false } },
        { name: 'missing version', status: 0, value: { ok: false, kind: 'auth_status', error: { code: 'not_authenticated' } } },
        { name: 'malformed success', status: 0, value: { v: 1, ok: true, kind: 'auth_status', data: {} } },
        { name: 'success payload despite failed process', status: 1, value: { v: 1, ok: true, kind: 'auth_status', data: { authenticated: true } } },
        { name: 'signed-out response to server selection', status: 1, label: 'server.configure' as const, value: { v: 1, ok: false, kind: 'auth_status', error: { code: 'not_authenticated' } } },
    ])('fails closed for $name before server selection', async ({ status, value, ...scenario }) => {
        const fakeSsh = createFakeSsh({ outputs: [{ status, stdout: `${JSON.stringify(value)}\n`, ...scenario }] });
        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                const result = await runRemoteBootstrapCommandDefault({
                    label: scenario.label ?? 'auth.status', parsed: createParsedRemoteBootstrapParams(), auth: { mode: 'agent' }, knownHostsMode: 'system',
                }).catch((error: unknown) => error);
                expect(result instanceof Error || (result as { ok?: boolean }).ok === false).toBe(true);
            });
            expect(fakeSsh.readInvocations()).toHaveLength(1);
        } finally { fakeSsh.cleanup(); }
    });

    it('uses the channel-specific managed CLI path instead of a hardcoded bin shim path', async () => {
        const fakeSsh = createFakeSsh({
            outputs: [
                {
                    status: 0,
                    stdout: `${JSON.stringify({ v: 1, ok: true, kind: 'auth_status', data: { authenticated: false } })}\n`,
                },
            ],
        });

        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await runRemoteBootstrapCommandDefault({
                    label: 'auth.status',
                    parsed: createParsedRemoteBootstrapParams('preview'),
                    auth: { mode: 'agent' },
                    knownHostsMode: 'system',
                });
            });

            const remoteCommand = fakeSsh.readInvocations().at(-1)?.at(-1) ?? '';
            expect(remoteCommand).toContain('.happier/cli-preview/current/happier');
            expect(remoteCommand).toContain('auth status --json');
            expect(remoteCommand).not.toContain('$HOME/.happier/bin/happier');
        } finally {
            fakeSsh.cleanup();
        }
    });

    it('does not pass legacy --public-server-url when configuring the remote server profile', async () => {
        const fakeSsh = createFakeSsh({
            outputs: [
                {
                    status: 0,
                    stdout: `${JSON.stringify({ platform: 'linux', arch: 'x86_64' })}\n`,
                },
                {
                    status: 0,
                    stdout: '\n',
                },
                {
                    status: 0,
                    stdout: `${JSON.stringify({ ok: true, data: { ok: true } })}\n`,
                },
            ],
        });

        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await runRemoteBootstrapCommandDefault({
                    label: 'server.configure',
                    parsed: {
                        ...createParsedRemoteBootstrapParams(),
                        relay: {
                            relayUrl: 'https://relay.example.test',
                            publicRelayUrl: 'https://public-relay.example.test',
                        },
                    },
                    auth: { mode: 'agent' },
                    knownHostsMode: 'system',
                });
            });

            const remoteCommand = fakeSsh.readInvocations().at(-1)?.at(-1) ?? '';
            expect(remoteCommand).toContain(' server set ');
            expect(remoteCommand).toContain('--server-url');
            expect(remoteCommand).toContain('https://public-relay.example.test');
            expect(remoteCommand).toContain('--local-server-url');
            expect(remoteCommand).toContain('https://relay.example.test');
            expect(remoteCommand).not.toContain('--public-server-url=');
        } finally {
            fakeSsh.cleanup();
        }
    });

    it('passes data.localServerUrl as --local-server-url when configuring the remote server profile after installing a relay runtime', async () => {
        const fakeSsh = createFakeSsh({
            outputs: [
                {
                    status: 0,
                    stdout: `${JSON.stringify({ platform: 'linux', arch: 'x86_64' })}\n`,
                },
                {
                    status: 0,
                    stdout: '\n',
                },
                {
                    status: 0,
                    stdout: `${JSON.stringify({ ok: true, data: { ok: true } })}\n`,
                },
            ],
        });

        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await runRemoteBootstrapCommandDefault({
                    label: 'server.configure',
                    parsed: createParsedRemoteBootstrapParams(),
                    auth: { mode: 'agent' },
                    knownHostsMode: 'system',
                    data: {
                        localServerUrl: 'http://127.0.0.1:3005',
                    },
                });
            });

            const remoteCommand = fakeSsh.readInvocations().at(-1)?.at(-1) ?? '';
            expect(remoteCommand).toContain('--server-url');
            expect(remoteCommand).toContain('https://relay.example.test');
            expect(remoteCommand).toContain('--local-server-url');
            expect(remoteCommand).toContain('http://127.0.0.1:3005');
        } finally {
            fakeSsh.cleanup();
        }
    });

    it('runs remote enrollment through the hidden single-process command', async () => {
        const fakeSsh = createFakeSsh({
            outputs: [
                {
                    status: 0,
                    stdout: `${JSON.stringify({ platform: 'linux', arch: 'x86_64' })}\n`,
                },
                {
                    status: 0,
                    stdout: '\n',
                },
                {
                    status: 0,
                    stdout: `${JSON.stringify({ kind: 'remote_home_enrollment_result' })}\n`,
                },
            ],
        });

        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                const executor = createRemoteEnrollmentExecutorDefault({
                    parsed: createParsedRemoteBootstrapParams(),
                    auth: { mode: 'agent' },
                    knownHostsMode: 'system',
                });
                await executor.runHappierText(
                    ['auth', 'enroll-remote', '--json-lines', '--home-target-stdin'],
                    { input: JSON.stringify({ kind: 'https_url', url: 'https://relay.example.test' }) },
                );
            });

            const remoteCommand = fakeSsh.readInvocations().at(-1)?.at(-1) ?? '';
            expect(remoteCommand).toContain('auth');
            expect(remoteCommand).toContain('enroll-remote');
            expect(remoteCommand).toContain('--home-target-stdin');
            expect(remoteCommand).not.toMatch(/auth (?:request|wait)|--persist/u);
        } finally {
            fakeSsh.cleanup();
        }
    });
});
