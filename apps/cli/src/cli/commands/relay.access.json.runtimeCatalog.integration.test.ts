import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createBuiltinRelayAccessSelection as selection } from '@happier-dev/cli-common/relayAccess';

import { reloadConfiguration } from '@/configuration';
import { commandRegistry } from '@/cli/commandRegistry';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';
import { addServerProfile, getActiveServerProfile } from '@/server/serverProfiles';
// `commandRegistry.relay` is a lazy handler loader (`commandRegistry.ts:95`), so
// the first dispatch transforms and evaluates the whole relay command graph.
// Paying that inside a case's 30 s test budget is what timed the first cases out
// on a loaded host — and a timed-out case keeps running, writing its output into
// the next case's console capture. Evaluating the graph here takes it off every
// case's budget; `commandRegistry` still owns dispatch.
import './relay';

function createFakeSsh(scenario: Readonly<{
    outputs?: readonly Readonly<{ status?: number; stdout?: string; stderr?: string }>[];
    /** Runs each remote command in a real shell whose home is this folder. */
    remoteHome?: string;
    expectedPassword?: string;
}>): Readonly<{
    binDir: string;
    cleanup: () => void;
    readInvocations: () => string[][];
    readEnvSnapshots: () => ReadonlyArray<Readonly<Record<string, string | null>>>;
}> {
    const rootDir = mkdtempSync(join(tmpdir(), 'happier-relay-access-fake-ssh-'));
    const binDir = join(rootDir, 'bin');
    const sshPath = join(binDir, 'ssh');
    const statePath = join(rootDir, 'scenario.json');
    const logPath = join(rootDir, 'invocations.log');

    writeFileSync(statePath, JSON.stringify({ outputs: scenario.outputs ?? [] }), 'utf8');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(logPath, '', 'utf8');
    writeFileSync(
        sshPath,
        `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');

const statePath = process.env.HAPPIER_FAKE_SSH_STATE_PATH;
const logPath = process.env.HAPPIER_FAKE_SSH_LOG_PATH;
const argv = process.argv.slice(2);
// Asking for the settings of a host reaches no other computer. Scenarios with their own settings file answer it themselves.
if (argv[0] === '-G' && !argv.includes('-F')) {
  process.stdout.write('hostname ' + argv.at(-1).split('@').at(-1) + '\\nport ' + (argv.includes('-p') ? argv[argv.indexOf('-p') + 1] : '22') + '\\n');
  process.exit(0);
}
const recordEnv = process.env.HAPPIER_FAKE_SSH_RECORD_ENV === '1';
appendFileSync(logPath, JSON.stringify({
  argv,
  env: recordEnv ? {
    HAPPIER_SSH_PASSWORD: process.env.HAPPIER_SSH_PASSWORD ?? null,
    SSH_ASKPASS: process.env.SSH_ASKPASS ?? null,
    SSH_ASKPASS_REQUIRE: process.env.SSH_ASKPASS_REQUIRE ?? null,
    DISPLAY: process.env.DISPLAY ?? null,
  } : null,
}) + '\\n');

const expectedPassword = ${JSON.stringify(scenario.expectedPassword ?? null)};
if (expectedPassword !== null) {
  if (process.env.HAPPIER_SSH_PASSWORD !== expectedPassword) {
    process.stderr.write('missing or mismatched HAPPIER_SSH_PASSWORD\\n');
    process.exit(42);
  }
  if (process.env.SSH_ASKPASS_REQUIRE !== 'force') {
    process.stderr.write('missing SSH_ASKPASS_REQUIRE\\n');
    process.exit(43);
  }
  if (!process.env.SSH_ASKPASS) {
    process.stderr.write('missing SSH_ASKPASS\\n');
    process.exit(44);
  }
  // Exercise the real askpass contract; its private directory name is not an API.
  const askpass = require('node:child_process').spawnSync(process.env.SSH_ASKPASS, [], { encoding: 'utf8' });
  if (askpass.status !== 0 || askpass.stdout !== expectedPassword + '\\n') {
    process.stderr.write('askpass did not return the expected password\\n');
    process.exit(45);
  }
}

const remoteHome = ${JSON.stringify(scenario.remoteHome ?? null)};
if (remoteHome !== null) {
  // ssh joins the words after the host. A login shell would put this computer's own programs before the stand-ins.
  const command = argv.slice(argv.indexOf('dev@example.test') + 1).join(' ').replace(/^bash -lc /, 'bash -c ');
  const ran = require('node:child_process').spawnSync('sh', ['-c', command], { encoding: 'utf8', env: { ...process.env, HOME: remoteHome } });
  process.stdout.write(ran.stdout);
  process.stderr.write(ran.stderr);
  process.exit(ran.status ?? 1);
}

const state = JSON.parse(readFileSync(statePath, 'utf8'));
const outputs = Array.isArray(state.outputs) ? state.outputs : [];
const next = outputs.length > 0 ? outputs.shift() : { status: 0, stdout: '', stderr: '' };
state.outputs = outputs;
writeFileSync(statePath, JSON.stringify(state), 'utf8');

if (next.stdout) process.stdout.write(String(next.stdout));
if (next.stderr) process.stderr.write(String(next.stderr));
process.exit(Number(next.status ?? 0));
`,
        'utf8',
    );
    chmodSync(sshPath, 0o755);

    return {
        binDir,
        cleanup() {
            rmSync(rootDir, { recursive: true, force: true });
        },
        readInvocations() {
            const raw = readFileSync(logPath, 'utf8').trim();
            return raw
                ? raw.split('\n').map((line) => {
                    const parsed = JSON.parse(line) as { argv?: string[] };
                    return Array.isArray(parsed.argv) ? parsed.argv : [];
                })
                : [];
        },
	        readEnvSnapshots() {
	            const raw = readFileSync(logPath, 'utf8').trim();
	            return raw
	                ? raw.split('\n').map((line) => {
	                    const parsed = JSON.parse(line) as { env?: Readonly<Record<string, string | null>> };
	                    return parsed.env ?? {};
	                })
	                : [];
	        },
	    };
	}

function createFakeTailscale(scenario: Readonly<{
    statusJson?: unknown;
    serveStatusText?: string;
    serveFailure?: Readonly<{ stdout?: string; stderr?: string }>;
}>): Readonly<{
    binDir: string;
    cleanup: () => void;
    readInvocations: () => string[][];
}> {
    const rootDir = mkdtempSync(join(tmpdir(), 'happier-relay-access-fake-tailscale-'));
    const binDir = join(rootDir, 'bin');
    const tailscalePath = join(binDir, 'tailscale');
    const logPath = join(rootDir, 'invocations.log');

    mkdirSync(binDir, { recursive: true });
    writeFileSync(logPath, '', 'utf8');
    writeFileSync(
        tailscalePath,
        `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');

const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(argv) + '\\n');

if (argv[0] === 'status' && argv[1] === '--json') {
  process.stdout.write(${JSON.stringify(JSON.stringify(scenario.statusJson ?? {}))} + '\\n');
  process.exit(0);
}

if (argv[0] === 'serve' && argv[1] === 'status') {
  process.stdout.write(${JSON.stringify(String(scenario.serveStatusText ?? ''))});
  process.exit(0);
}

if (argv.at(-1) === 'off') process.exit(0);

if (argv[0] === 'serve' && argv.includes('--bg')) {
  const failure = ${JSON.stringify(scenario.serveFailure ?? null)};
  if (failure?.stdout) process.stdout.write(failure.stdout);
  if (failure?.stderr) process.stderr.write(failure.stderr);
  process.exit(failure ? 1 : 0);
}

process.stderr.write('unsupported tailscale invocation: ' + argv.join(' ') + '\\n');
process.exit(2);
`,
        'utf8',
    );
    chmodSync(tailscalePath, 0o755);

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
    const [sshBinDir = binDir] = binDir.split(':');
    process.env.HAPPIER_FAKE_SSH_STATE_PATH = join(sshBinDir, '..', 'scenario.json');
    process.env.HAPPIER_FAKE_SSH_LOG_PATH = join(sshBinDir, '..', 'invocations.log');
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

describe('happier relay access --json', () => {
    let home = '';
    let envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);

    beforeEach(async () => {
        envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
        home = await createTempDir('happier-relay-access-');
        envScope.patch({
            HAPPIER_HOME_DIR: home,
        });
        reloadConfiguration();
    });

    afterEach(async () => {
        envScope.restore();
        reloadConfiguration();
        if (home) {
            await removeTempDir(home);
        }
        process.exitCode = undefined;
    });

    it('reads and removes only alpha relay access beside a stable installation', async () => {
        const scope = createEnvKeyScope(['HOME', 'USERPROFILE', 'HAPPIER_HOME_DIR', 'HAPPIER_STACK_CLI_HOME_DIR', 'HAPPIER_PUBLIC_RELEASE_CHANNEL']);
        const { setHappyHomeReleaseRing } = await import('@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel');
        const previous = setHappyHomeReleaseRing('alpha');
        const stablePath = join(home, '.happier', 'relay', 'access', 'local.json');
        const alphaPath = join(home, '.happier-alpha', 'relay', 'access', 'local.json');
        const stableRecord = JSON.stringify(selection('lan', { url: 'https://stable.example.test' }));
        const output = captureConsoleLogAndMuteStdout();
        try {
            scope.patch({
                HOME: home, USERPROFILE: home, HAPPIER_HOME_DIR: undefined, HAPPIER_STACK_CLI_HOME_DIR: undefined,
                HAPPIER_PUBLIC_RELEASE_CHANNEL: 'alpha',
            });
            reloadConfiguration();
            mkdirSync(join(stablePath, '..'), { recursive: true });
            mkdirSync(join(alphaPath, '..'), { recursive: true });
            writeFileSync(stablePath, stableRecord, 'utf8');
            writeFileSync(alphaPath, JSON.stringify(selection('localOnly')), 'utf8');

            const status = ['relay', 'access', 'status', '--json'];
            await commandRegistry.relay({ args: status, rawArgv: ['node', 'happier', ...status], terminalRuntime: null });
            expect.soft(JSON.parse(output.logs.join('\n').trim())).toMatchObject({
                ok: true, data: { configured: true, providerId: 'localOnly' },
            });

            const disable = ['relay', 'access', 'disable', '--json'];
            await commandRegistry.relay({ args: disable, rawArgv: ['node', 'happier', ...disable], terminalRuntime: null });
            expect.soft(existsSync(alphaPath)).toBe(false);
            expect(existsSync(stablePath) && readFileSync(stablePath, 'utf8')).toBe(stableRecord);
        } finally {
            setHappyHomeReleaseRing(previous);
            output.restore();
            scope.restore();
            reloadConfiguration();
        }
    });

    it('reports disabled status when no relay access config is present', async () => {
        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await commandRegistry.relay({
                args: ['relay', 'access', 'status', '--json'],
                rawArgv: ['node', 'happier', 'relay', 'access', 'status', '--json'],
                terminalRuntime: null,
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);
            expect(parsed.kind).toBe('relay_access_status');
            expect(parsed.data?.configured).toBe(false);
            expect(parsed.data?.providerId).toBe(null);
            expect(parsed.data?.state).toBe('disabled');
            expect(parsed.data?.shareUrl).toBe(null);
            expect(process.exitCode).toBe(0);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
        }
    });

    it('configures the LAN access provider and persists it under ~/.happier/relay/access/local.json', async () => {
        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await commandRegistry.relay({
                args: ['relay', 'access', 'configure', '--provider', 'lan', '--url', 'https://relay.lan.example.test', '--json'],
                rawArgv: ['node', 'happier', 'relay', 'access', 'configure', '--provider', 'lan', '--url', 'https://relay.lan.example.test', '--json'],
                terminalRuntime: null,
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);
            expect(parsed.kind).toBe('relay_access_configure');
            expect(parsed.data?.configured).toBe(true);
            expect(parsed.data?.providerId).toBe('lan');
            expect(parsed.data?.state).toBe('enabled');
            expect(parsed.data?.shareUrl).toBe('https://relay.lan.example.test');
            expect(parsed.data?.config).toEqual(selection('lan', { url: 'https://relay.lan.example.test' }));

            const persistedPath = join(home, 'relay', 'access', 'local.json');
            const persisted = JSON.parse(readFileSync(persistedPath, 'utf8'));
            expect(persisted).toEqual(selection('lan', { url: 'https://relay.lan.example.test' }));
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
        }
    });

    it.skipIf(process.platform === 'win32')('enforces 0600 permissions on the persisted local relay access config file (even when it already exists)', async () => {
        const configDir = join(home, 'relay', 'access');
        mkdirSync(configDir, { recursive: true, mode: 0o700 });
        const configPath = join(configDir, 'local.json');
        writeFileSync(configPath, JSON.stringify(selection('lan', { url: 'https://old.lan.test' })), 'utf8');
        chmodSync(configPath, 0o644);

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await commandRegistry.relay({
                args: ['relay', 'access', 'configure', '--provider', 'lan', '--url', 'https://relay.lan.test', '--json'],
                rawArgv: ['node', 'happier', 'relay', 'access', 'configure', '--provider', 'lan', '--url', 'https://relay.lan.test', '--json'],
                terminalRuntime: null,
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);
            const mode = statSync(configPath).mode & 0o777;
            expect(mode).toBe(0o600);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
        }
    });

    it('accepts --yes for relay access configure and persists localOnly config', async () => {
        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await commandRegistry.relay({
                args: ['relay', 'access', 'configure', '--provider', 'localOnly', '--yes', '--json'],
                rawArgv: ['node', 'happier', 'relay', 'access', 'configure', '--provider', 'localOnly', '--yes', '--json'],
                terminalRuntime: null,
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);
            expect(parsed.kind).toBe('relay_access_configure');
            expect(parsed.data?.configured).toBe(true);
            expect(parsed.data?.providerId).toBe('localOnly');
            expect(parsed.data?.state).toBe('disabled');
            expect(parsed.data?.shareUrl).toBe(null);
            expect(parsed.data?.config).toEqual(selection('localOnly'));

            const persistedPath = join(home, 'relay', 'access', 'local.json');
            const persisted = JSON.parse(readFileSync(persistedPath, 'utf8'));
            expect(persisted).toEqual(selection('localOnly'));
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
        }
    });

    it('keeps provider share URLs out of canonical Home profile authority', async () => {
        await addServerProfile({
            name: 'selfhost',
            serverUrl: 'https://old-relay.example.test',
            localServerUrl: 'http://127.0.0.1:3005',
            webappUrl: 'https://old-app.example.test',
            use: true,
        });

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await commandRegistry.relay({
                args: ['relay', 'access', 'configure', '--provider', 'lan', '--url', 'https://relay.lan.example.test', '--json'],
                rawArgv: ['node', 'happier', 'relay', 'access', 'configure', '--provider', 'lan', '--url', 'https://relay.lan.example.test', '--json'],
                terminalRuntime: null,
            });

            const active = await getActiveServerProfile();
            expect(active.serverUrl).toBe('https://old-relay.example.test');
            expect(active.localServerUrl).toBe('http://127.0.0.1:3005');

            await commandRegistry.relay({
                args: ['relay', 'access', 'disable', '--json'],
                rawArgv: ['node', 'happier', 'relay', 'access', 'disable', '--json'],
                terminalRuntime: null,
            });
            const afterDisable = await getActiveServerProfile();
            expect(afterDisable.serverUrl).toBe('https://old-relay.example.test');
            expect(afterDisable.localServerUrl).toBe('http://127.0.0.1:3005');
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
        }
    });

    it.each([
        ['a LAN config', selection('lan', { url: 'https://relay.lan.example.test' }), ['relay', 'access', 'disable', '--json']],
        ['--yes', selection('localOnly'), ['relay', 'access', 'disable', '--yes', '--json']],
    ])('disables relay access by removing the persisted config file (%s)', async (_case, persistedConfig, args) => {
        const persistedPath = join(home, 'relay', 'access', 'local.json');
        mkdirSync(join(home, 'relay', 'access'), { recursive: true });
        writeFileSync(persistedPath, JSON.stringify(persistedConfig), 'utf8');

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await commandRegistry.relay({
                args,
                rawArgv: ['node', 'happier', ...args],
                terminalRuntime: null,
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);
            expect(parsed.kind).toBe('relay_access_disable');
            expect(parsed.data?.configured).toBe(false);
            expect(parsed.data?.state).toBe('disabled');
            expect(process.exitCode).toBe(0);

            expect(() => readFileSync(persistedPath, 'utf8')).toThrow();
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
        }
    });

    it('does not overwrite an active relay profile changed after access was configured', async () => {
        await addServerProfile({
            name: 'selfhost',
            serverUrl: 'https://user-selected.example.test',
            localServerUrl: 'http://127.0.0.1:3005',
            webappUrl: 'https://user-selected.example.test',
            use: true,
        });
        const persistedPath = join(home, 'relay', 'access', 'local.json');
        mkdirSync(join(home, 'relay', 'access'), { recursive: true });
        writeFileSync(persistedPath, JSON.stringify(selection('lan', { url: 'https://old-provider.example.test' })), 'utf8');

        const output = captureConsoleLogAndMuteStdout();
        try {
            await commandRegistry.relay({
                args: ['relay', 'access', 'disable', '--json'],
                rawArgv: ['node', 'happier', 'relay', 'access', 'disable', '--json'],
                terminalRuntime: null,
            });

            const active = await getActiveServerProfile();
            expect(active.serverUrl).toBe('https://user-selected.example.test');
            expect(active.localServerUrl).toBe('http://127.0.0.1:3005');
        } finally {
            output.restore();
        }
    });

    it('returns invalid_arguments for unknown relay access providers', async () => {
        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await commandRegistry.relay({
                args: ['relay', 'access', 'configure', '--provider', 'not-a-provider', '--json'],
                rawArgv: ['node', 'happier', 'relay', 'access', 'configure', '--provider', 'not-a-provider', '--json'],
                terminalRuntime: null,
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(false);
            expect(parsed.error?.code).toBe('invalid_arguments');
            expect(process.exitCode).toBe(1);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
        }
    });

    it('configures tailscaleServe locally and reports needs_auth when the tailscale client is not logged in', async () => {
        const fakeTailscale = createFakeTailscale({
            statusJson: {
                BackendState: 'NeedsLogin',
                AuthURL: 'https://login.tailscale.com/a/example',
                Self: {},
                CurrentTailnet: {},
                TailscaleIPs: [],
            },
        });

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await withPatchedPath(fakeTailscale.binDir, async () => {
                await commandRegistry.relay({
                    args: ['relay', 'access', 'configure', '--provider', 'tailscaleServe', '--upstream-url', 'http://127.0.0.1:3005', '--json'],
                    rawArgv: ['node', 'happier', 'relay', 'access', 'configure', '--provider', 'tailscaleServe', '--upstream-url', 'http://127.0.0.1:3005', '--json'],
                    terminalRuntime: null,
                });
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);
            expect(parsed.kind).toBe('relay_access_configure');
            expect(parsed.data?.providerId).toBe('tailscaleServe');
            expect(parsed.data?.state).toBe('needs_auth');
            expect(parsed.data?.shareUrl).toBe(null);

            const invocations = fakeTailscale.readInvocations();
            expect(invocations).toEqual([
                ['serve', 'status'],
                ['serve', '--bg', 'http://127.0.0.1:3005'],
                ['serve', 'status'],
                ['status', '--json'],
            ]);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
            fakeTailscale.cleanup();
        }
    });

    it('infers the upstream url from the active local relay profile when none is passed explicitly', async () => {
        await addServerProfile({
            name: 'selfhost',
            serverUrl: 'https://stack.example.test',
            localServerUrl: 'http://127.0.0.1:3005',
            webappUrl: 'https://app.example.test',
            use: true,
        });

        const fakeTailscale = createFakeTailscale({
            statusJson: {
                BackendState: 'NeedsLogin',
                AuthURL: 'https://login.tailscale.com/a/example',
                Self: {},
                CurrentTailnet: {},
                TailscaleIPs: [],
            },
        });

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await withPatchedPath(fakeTailscale.binDir, async () => {
                await commandRegistry.relay({
                    args: ['relay', 'access', 'configure', '--provider', 'tailscaleServe', '--json'],
                    rawArgv: ['node', 'happier', 'relay', 'access', 'configure', '--provider', 'tailscaleServe', '--json'],
                    terminalRuntime: null,
                });
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);
            expect(parsed.kind).toBe('relay_access_configure');
            expect(parsed.data?.providerId).toBe('tailscaleServe');
            expect(parsed.data?.state).toBe('needs_auth');
            expect(parsed.data?.shareUrl).toBe(null);

            const invocations = fakeTailscale.readInvocations();
            expect(invocations).toEqual([
                ['serve', 'status'],
                ['serve', '--bg', 'http://127.0.0.1:3005'],
                ['serve', 'status'],
                ['status', '--json'],
            ]);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
            fakeTailscale.cleanup();
        }
    });

    it('requires an explicit SSH upstream instead of borrowing the local Home profile', async () => {
        await addServerProfile({ name: 'local-home', serverUrl: 'http://127.0.0.1:3005', webappUrl: 'https://app.example.test', use: true });
        const fakeSsh = createFakeSsh({});
        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            const args = ['relay', 'access', 'configure', '--ssh', 'dev@example.test', '--provider', 'tailscaleServe', '--json'];
            await withPatchedPath(fakeSsh.binDir, () => commandRegistry.relay({
                args, rawArgv: ['node', 'happier', ...args], terminalRuntime: null,
            }));
            expect(JSON.parse(output.logs.join('\n').trim())).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
            expect(fakeSsh.readInvocations()).toEqual([]);
            expect(await getActiveServerProfile()).toMatchObject({ serverUrl: 'http://127.0.0.1:3005' });
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
            fakeSsh.cleanup();
        }
    });

    it('uses an active loopback server URL as the relay-access upstream', async () => {
        const relayEnvScope = createEnvKeyScope([
            'HAPPIER_SERVER_URL',
            'HAPPIER_LOCAL_SERVER_URL',
            'HAPPIER_PUBLIC_SERVER_URL',
            'HAPPIER_ACTIVE_SERVER_ID',
            'HAPPIER_WEBAPP_URL',
        ]);
        relayEnvScope.patch({
            HAPPIER_SERVER_URL: undefined,
            HAPPIER_LOCAL_SERVER_URL: undefined,
            HAPPIER_PUBLIC_SERVER_URL: undefined,
            HAPPIER_ACTIVE_SERVER_ID: undefined,
            HAPPIER_WEBAPP_URL: undefined,
        });
        const now = Date.now();
        writeFileSync(join(home, 'settings.json'), JSON.stringify({
            schemaVersion: 6,
            onboardingCompleted: true,
            activeServerId: 'selfhost',
            servers: {
                selfhost: {
                    id: 'selfhost',
                    name: 'selfhost',
                    serverUrl: 'http://127.0.0.1:3005',
                    webappUrl: 'http://127.0.0.1:3005',
                    createdAt: now,
                    updatedAt: now,
                    lastUsedAt: now,
                },
            },
        }), 'utf8');
        reloadConfiguration();

        const fakeTailscale = createFakeTailscale({
            statusJson: {
                BackendState: 'NeedsLogin',
                AuthURL: 'https://login.tailscale.com/a/example',
                Self: {},
                CurrentTailnet: {},
                TailscaleIPs: [],
            },
        });

        const output = captureConsoleLogAndMuteStdout();
        try {
            await withPatchedPath(fakeTailscale.binDir, async () => {
                await commandRegistry.relay({
                    args: ['relay', 'access', 'configure', '--provider', 'tailscaleServe', '--json'],
                    rawArgv: ['node', 'happier', 'relay', 'access', 'configure', '--provider', 'tailscaleServe', '--json'],
                    terminalRuntime: null,
                });
            });

            expect(JSON.parse(output.logs.join('\n').trim())).toMatchObject({
                ok: true, kind: 'relay_access_configure',
                data: { providerId: 'tailscaleServe', state: 'needs_auth', shareUrl: null },
            });
            expect(fakeTailscale.readInvocations()).toContainEqual([
                'serve',
                '--bg',
                'http://127.0.0.1:3005',
            ]);
        } finally {
            output.restore();
            fakeTailscale.cleanup();
            relayEnvScope.restore();
            reloadConfiguration();
        }
    });

    it('rejects raw credential flags without leaking them or persisting relay configuration', async () => {
        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await commandRegistry.relay({
                args: [
                    'relay',
                    'access',
                    'configure',
                    '--provider',
                    'cloudflareNamed',
                    '--hostname',
                    'relay.example.test',
                    '--token',
                    'super-secret-token',
                    '--upstream-url',
                    'http://127.0.0.1:3005',
                    '--json',
                ],
                rawArgv: [
                    'node',
                    'happier',
                    'relay',
                    'access',
                    'configure',
                    '--provider',
                    'cloudflareNamed',
                    '--hostname',
                    'relay.example.test',
                    '--token',
                    'super-secret-token',
                    '--upstream-url',
                    'http://127.0.0.1:3005',
                    '--json',
                ],
                terminalRuntime: null,
            });

            const text = output.logs.join('\n').trim();
            expect(text).not.toContain('super-secret-token');
            const parsed = JSON.parse(text);
            expect(parsed.ok).toBe(false);
            expect(parsed.error?.code).toBe('invalid_arguments');
            expect(() => readFileSync(join(home, 'relay', 'access', 'local.json'), 'utf8')).toThrow();
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
        }
    });

    it('persists exact Connected Account references through descriptor JSON configuration without claiming a live tunnel', async () => {
        const credentialRefs = [{ purpose: 'tunnel.manage', credentialRef: { kind: 'connectedAccount', account: {
            service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'account-a',
        } } }];
        const config = { hostname: 'relay.example.test' };
        const args = ['relay', 'access', 'configure', '--provider', 'cloudflareNamed', '--config', JSON.stringify(config),
            '--credential-refs', JSON.stringify(credentialRefs), '--upstream-url', 'http://127.0.0.1:3005', '--json'];
        const output = captureConsoleLogAndMuteStdout();
        try {
            await commandRegistry.relay({ args, rawArgv: ['node', 'happier', ...args], terminalRuntime: null });
            expect(JSON.parse(output.logs.join('\n').trim())).toMatchObject({ ok: true, data: {
                configured: true, providerId: 'cloudflareNamed', state: 'unknown', shareUrl: null,
                config: { provider: { kind: 'builtin', id: 'cloudflareNamed' }, config, credentialRefs },
            } });
            expect(JSON.parse(readFileSync(join(home, 'relay', 'access', 'local.json'), 'utf8')))
                .toEqual({ provider: { kind: 'builtin', id: 'cloudflareNamed' }, config, credentialRefs,
                    route: { hostname: '127.0.0.1', httpsPort: 443, path: '/', upstream: 'http://127.0.0.1:3005' } });
        } finally { output.restore(); }
    });

    it('refuses build-denied provider configuration before persistence or native execution', async () => {
        const policy = createEnvKeyScope(['HAPPIER_BUILD_FEATURES_DENY']);
        policy.patch({ HAPPIER_BUILD_FEATURES_DENY: 'setup.relayAccess.allowTailscale' });
        const output = captureConsoleLogAndMuteStdout();
        try {
            const args = ['relay', 'access', 'configure', '--provider', 'tailscaleServe', '--upstream-url', 'http://127.0.0.1:3005', '--json'];
            await commandRegistry.relay({ args, rawArgv: ['node', 'happier', ...args], terminalRuntime: null });
            expect(JSON.parse(output.logs.join('\n').trim())).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
            expect(() => readFileSync(join(home, 'relay', 'access', 'local.json'), 'utf8')).toThrow();
        } finally { output.restore(); policy.restore(); }
    });

    it('rejects a newline-separated hostname value', async () => {
        const hostname = 'relay.example.test\ninvalid';
        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            const args = [
                'relay',
                'access',
                'configure',
                '--provider',
                'cloudflareNamed',
                '--hostname',
                hostname,
                '--upstream-url',
                'http://127.0.0.1:3005',
                '--json',
            ];
            await commandRegistry.relay({
                args,
                rawArgv: ['node', 'happier', ...args],
                terminalRuntime: null,
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(false);
            expect(parsed.error?.code).toBe('invalid_arguments');
            expect(process.exitCode).toBe(1);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
        }
    });

    describe.skipIf(process.platform === 'win32').each(['local', 'ssh'] as const)('disable on a %s computer', (transport) => {
        const route = { ownerId: 'srv_01234567890123456789012345678901', hostname: 'machine.tailnet.ts.net', httpsPort: 8443, path: '/', upstream: 'http://127.0.0.1:3005' };
        const funnel = selection('tailscaleFunnel');
        it.each([
            { name: 'turns off a public address saved with its route', saved: { ...funnel, route }, off: ['funnel', '--https=8443', '--set-path=/', 'off'] },
            { name: 'leaves an address saved without its route to the person', saved: funnel, off: null, code: 'tailscale_root_slot_conflict' },
            { name: 'says so and keeps a saved setting it cannot read', saved: { ...funnel, newerField: true }, off: null, code: 'relay_access_record_unreadable' },
        ])('$name', async ({ saved, off, code }) => {
            const remoteHome = await createTempDir('happier-relay-access-disable-');
            const configPath = transport === 'ssh' ? join(remoteHome, '.happier', 'relay', 'access', 'local.json') : join(home, 'relay', 'access', 'local.json');
            mkdirSync(join(configPath, '..'), { recursive: true });
            writeFileSync(configPath, JSON.stringify(saved), 'utf8');
            const fakeSsh = createFakeSsh({ remoteHome });
            const tailscale = createFakeTailscale({
                serveStatusText: ['', ':8443'].map(port => `https://machine.tailnet.ts.net${port} (Funnel on)\n|-- / proxy http://127.0.0.1:3005\n`).join('\n'),
            });
            const output = captureConsoleLogAndMuteStdout();
            const prevExitCode = process.exitCode;
            process.exitCode = undefined;
            try {
                const args = ['relay', 'access', 'disable', ...(transport === 'ssh' ? ['--ssh', 'dev@example.test'] : []), '--json'];
                await withPatchedPath(`${fakeSsh.binDir}:${tailscale.binDir}`, async () => {
                    await commandRegistry.relay({ args, rawArgv: ['node', 'happier', ...args], terminalRuntime: null });
                });

                const parsed = JSON.parse(output.logs.join('\n').trim());
                const turnedOff = tailscale.readInvocations().filter((argv) => argv.at(-1) === 'off');
                if (off) {
                    expect(parsed).toMatchObject({ ok: true, kind: 'relay_access_disable' });
                    expect(turnedOff).toEqual([off]);
                    expect(existsSync(configPath)).toBe(false);
                } else {
                    expect(parsed).toMatchObject({ ok: false, error: { code } });
                    expect(turnedOff).toEqual([]);
                    expect(readFileSync(configPath, 'utf8')).toBe(JSON.stringify(saved));
                }
            } finally {
                output.restore();
                process.exitCode = prevExitCode;
                tailscale.cleanup();
                fakeSsh.cleanup();
                await removeTempDir(remoteHome);
            }
        });
    });

    it('refuses another method while the saved public address is still open', async () => {
        const configPath = join(home, 'relay', 'access', 'local.json');
        const saved = JSON.stringify(selection('tailscaleFunnel'));
        mkdirSync(join(configPath, '..'), { recursive: true });
        writeFileSync(configPath, saved, 'utf8');
        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            const args = ['relay', 'access', 'configure', '--provider', 'lan', '--url', 'https://new.lan.test', '--json'];
            await commandRegistry.relay({ args, rawArgv: ['node', 'happier', ...args], terminalRuntime: null });
            expect(JSON.parse(output.logs.join('\n').trim())).toMatchObject({ ok: false, error: { code: 'provider_conflict' } });
            expect(process.exitCode).toBeGreaterThan(0);
            expect(readFileSync(configPath, 'utf8')).toBe(saved);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
        }
    });

    it.skipIf(process.platform === 'win32').each(['json', 'text', 'failure'] as const)(
        'reports the remote Tailscale Serve outcome in %s', async (format) => {
            const remoteHome = await createTempDir('happier-relay-access-approval-');
            const approvalUrl = 'https://login.tailscale.com/f/serve?node=example';
            const fakeSsh = createFakeSsh({ remoteHome });
            const tailscale = createFakeTailscale({
                statusJson: { BackendState: 'Running', Self: { DNSName: 'machine.tailnet.ts.net.' } },
                serveFailure: format === 'failure' ? { stderr: 'Serve command failed' } : { stdout: `${approvalUrl}\n` },
            });
            const output = captureConsoleLogAndMuteStdout();
            const previousExitCode = process.exitCode;
            try {
                const args = ['relay', 'access', 'configure', '--ssh', 'dev@example.test',
                    '--provider', 'tailscaleServe', '--upstream-url', 'http://127.0.0.1:3005',
                    ...(format === 'text' ? [] : ['--json'])];
                await withPatchedPath(`${fakeSsh.binDir}:${tailscale.binDir}`, async () => {
                    await commandRegistry.relay({ args, rawArgv: ['node', 'happier', ...args], terminalRuntime: null });
                });
                const printed = output.logs.join('\n').trim();
                expect(tailscale.readInvocations().some(argv => argv.includes('--bg'))).toBe(true);
                if (format === 'text') {
                    expect(printed).toContain(approvalUrl);
                } else if (format === 'json') {
                    expect(JSON.parse(printed)).toMatchObject({ ok: true, data: {
                        state: 'needs_auth', details: { approvalUrl },
                    } });
                } else {
                    expect(JSON.parse(printed)).toMatchObject({ ok: true, data: {
                        state: 'error', details: { code: 'provider_command_failed' },
                    } });
                    expect(printed).not.toContain(approvalUrl);
                }
            } finally {
                output.restore();
                process.exitCode = previousExitCode;
                tailscale.cleanup();
                fakeSsh.cleanup();
                await removeTempDir(remoteHome);
            }
        },
    );

    it.skipIf(process.platform === 'win32').each(['local', 'ssh'] as const)('refuses private access on a public address and keeps the saved setting (%s)', async (transport) => {
        const remoteHome = await createTempDir('happier-relay-access-public-');
        const configPath = transport === 'ssh' ? join(remoteHome, '.happier', 'relay', 'access', 'local.json') : join(home, 'relay', 'access', 'local.json');
        const saved = { ...selection('tailscaleServe'), route: { ownerId: 'srv_01234567890123456789012345678901', hostname: 'machine.tailnet.ts.net',
            httpsPort: 443, path: '/', upstream: 'http://127.0.0.1:3005' } };
        mkdirSync(join(configPath, '..'), { recursive: true });
        writeFileSync(configPath, JSON.stringify(saved), 'utf8');
        const fakeSsh = createFakeSsh({ remoteHome });
        const tailscale = createFakeTailscale({ statusJson: { BackendState: 'Running', Self: { DNSName: 'machine.tailnet.ts.net.' } },
            serveStatusText: 'https://machine.tailnet.ts.net (Funnel on)\n|-- / proxy http://127.0.0.1:3005\n' });
        const prevExitCode = process.exitCode;
        const run = async (...command: string[]) => {
            const output = captureConsoleLogAndMuteStdout();
            process.exitCode = undefined;
            try {
                const args = ['relay', 'access', ...command, ...(transport === 'ssh' ? ['--ssh', 'dev@example.test'] : []), '--json'];
                await withPatchedPath(`${fakeSsh.binDir}:${tailscale.binDir}`, async () => {
                    await commandRegistry.relay({ args, rawArgv: ['node', 'happier', ...args], terminalRuntime: null });
                });
                return JSON.parse(output.logs.join('\n').trim());
            } finally {
                output.restore();
                process.exitCode = prevExitCode;
            }
        };
        try {
            expect(await run('configure', '--provider', 'tailscaleServe', '--upstream-url', 'http://127.0.0.1:3005'))
                .toMatchObject({ ok: false, error: { code: 'tailscale_funnel_open' } });
            expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual(saved);
            expect(await run('status')).toMatchObject({ ok: true, data: { state: 'error', shareUrl: null,
                details: { code: 'tailscale_funnel_open', shareUrl: 'https://machine.tailnet.ts.net' } } });
            expect(tailscale.readInvocations().filter(argv => !argv.includes('status'))).toEqual([]);
        } finally {
            tailscale.cleanup();
            fakeSsh.cleanup();
            await removeTempDir(remoteHome);
        }
    });

    it.skipIf(process.platform === 'win32').each([
        { name: 'saves the choice on the remote computer', failsWhileWriting: false },
        { name: 'keeps the previous remote choice when writing fails after opening the file', failsWhileWriting: true },
    ])('$name', async ({ failsWhileWriting }) => {
        const remoteHome = await createTempDir('happier-relay-access-remote-');
        const configDir = join(remoteHome, '.happier', 'relay', 'access');
        const configPath = join(configDir, 'local.json');
        const before = `${JSON.stringify(selection('lan', { url: 'https://old.lan.test' }))}\n`;
        mkdirSync(configDir, { recursive: true });
        writeFileSync(configPath, before, 'utf8');
        const fakeSsh = createFakeSsh({ remoteHome });
        const tailscale = createFakeTailscale({
            statusJson: { BackendState: 'Running', Self: { DNSName: 'machine.tailnet.ts.net.' } },
        });
        if (failsWhileWriting) {
            // The shell has opened the output before cat writes any bytes.
            writeFileSync(join(fakeSsh.binDir, 'cat'), [
                '#!/bin/sh',
                'if [ "$#" -gt 0 ]; then exec /bin/cat "$@"; fi',
                "printf '%s' '{\"partial\":'",
                'printf "%s\\n" "fixture write failure" >&2',
                'exit 74',
                '',
            ].join('\n'), { mode: 0o755 });
        }
        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            const providerArgs = failsWhileWriting
                ? ['--provider', 'tailscaleServe', '--upstream-url', 'http://127.0.0.1:3005']
                : ['--provider', 'lan', '--url', 'https://new.lan.test'];
            const args = ['relay', 'access', 'configure', '--ssh', 'dev@example.test', ...providerArgs, '--json'];
            await withPatchedPath([fakeSsh.binDir, tailscale.binDir].join(':'), async () => {
                await commandRegistry.relay({ args, rawArgv: ['node', 'happier', ...args], terminalRuntime: null });
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            if (!failsWhileWriting) {
                expect(parsed.ok).toBe(true);
                expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual(selection('lan', { url: 'https://new.lan.test' }));
                expect(statSync(configPath).mode & 0o777).toBe(0o600);
            } else {
                expect(parsed).toMatchObject({ ok: false, error: { message: expect.stringContaining('fixture write failure') } });
                expect(tailscale.readInvocations().filter((argv) => !argv.includes('status'))).toEqual([]);
                expect(process.exitCode).toBeGreaterThan(0);
                expect(readFileSync(configPath, 'utf8')).toBe(before);
            }
            expect(readdirSync(configDir)).toEqual(['local.json']);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
            tailscale.cleanup();
            fakeSsh.cleanup();
            await removeTempDir(remoteHome);
        }
    });

    it.skipIf(process.platform === 'win32')('configures, reads and disables Relay access in the remote alpha Home', async () => {
        const remoteHome = await createTempDir('happier-relay-access-alpha-remote-');
        const stablePath = join(remoteHome, '.happier', 'relay', 'access', 'local.json');
        const stableSelection = selection('lan', { url: 'https://stable.lan.test' });
        mkdirSync(join(stablePath, '..'), { recursive: true });
        writeFileSync(stablePath, JSON.stringify(stableSelection), 'utf8');
        const fakeSsh = createFakeSsh({ remoteHome });
        const scope = createEnvKeyScope(['HAPPIER_PUBLIC_RELEASE_CHANNEL']);
        const previousExitCode = process.exitCode;
        const run = async (...command: string[]) => {
            const output = captureConsoleLogAndMuteStdout();
            try {
                const args = ['relay', 'access', ...command, '--ssh', 'dev@example.test', '--json'];
                await commandRegistry.relay({ args, rawArgv: ['node', 'halpha', ...args], terminalRuntime: null });
                return JSON.parse(output.logs.join('\n').trim());
            } finally {
                output.restore();
            }
        };
        try {
            scope.patch({ HAPPIER_PUBLIC_RELEASE_CHANNEL: 'alpha' });
            await withPatchedPath(fakeSsh.binDir, async () => {
                expect(await run('status')).toMatchObject({ ok: true, data: { configured: false } });
                expect(await run('configure', '--provider', 'lan', '--url', 'https://alpha.lan.test'))
                    .toMatchObject({ ok: true });
                expect(await run('status'))
                    .toMatchObject({ ok: true, data: { configured: true, shareUrl: 'https://alpha.lan.test' } });
                expect(await run('disable')).toMatchObject({ ok: true });
                expect(await run('status')).toMatchObject({ ok: true, data: { configured: false } });
            });
            expect(JSON.parse(readFileSync(stablePath, 'utf8'))).toEqual(stableSelection);
        } finally {
            scope.restore();
            process.exitCode = previousExitCode;
            fakeSsh.cleanup();
            await removeTempDir(remoteHome);
        }
    });

    it('supports reading relay access config over ssh', async () => {
        const fakeSsh = createFakeSsh({
            outputs: [
                { status: 0, stdout: `${JSON.stringify(selection('lan', { url: 'https://relay.remote.lan.test' }))}\n` },
            ],
        });

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await commandRegistry.relay({
                    args: ['relay', 'access', 'status', '--ssh', 'dev@example.test', '--json'],
                    rawArgv: ['node', 'happier', 'relay', 'access', 'status', '--ssh', 'dev@example.test', '--json'],
                    terminalRuntime: null,
                });
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);
            expect(parsed.kind).toBe('relay_access_status');
            expect(parsed.data?.configured).toBe(true);
            expect(parsed.data?.providerId).toBe('lan');
            expect(parsed.data?.state).toBe('enabled');
            expect(parsed.data?.shareUrl).toBe('https://relay.remote.lan.test');

            const invocations = fakeSsh.readInvocations();
            expect(invocations.length).toBe(1);
            expect(invocations[0]?.includes('dev@example.test')).toBe(true);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
            fakeSsh.cleanup();
        }
    });

    it('trusts the SSH host key (app-managed known_hosts) before reading relay access config when --known-hosts-path and --yes are provided', async () => {
        const fakeSsh = createFakeSsh({
            outputs: [
                { status: 0, stdout: `${JSON.stringify(selection('lan', { url: 'https://relay.remote.lan.test' }))}\n` },
            ],
        });

        const knownHostsRoot = mkdtempSync(join(tmpdir(), 'happier-relay-access-known-hosts-'));
        const knownHostsPath = join(knownHostsRoot, 'known_hosts');

        const keyscanPath = join(fakeSsh.binDir, 'ssh-keyscan');
        writeFileSync(
            keyscanPath,
            '#!/usr/bin/env bash\nset -eu\necho \"example.test ssh-ed25519 AAAANEW\"\n',
            'utf8',
        );
        chmodSync(keyscanPath, 0o755);

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await commandRegistry.relay({
                    args: [
                        'relay',
                        'access',
                        'status',
                        '--ssh',
                        'dev@example.test',
                        '--known-hosts-path',
                        knownHostsPath,
                        '--yes',
                        '--json',
                    ],
                    rawArgv: [
                        'node',
                        'happier',
                        'relay',
                        'access',
                        'status',
                        '--ssh',
                        'dev@example.test',
                        '--known-hosts-path',
                        knownHostsPath,
                        '--yes',
                        '--json',
                    ],
                    terminalRuntime: null,
                });
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);

            expect(readFileSync(knownHostsPath, 'utf8')).toContain('example.test ssh-ed25519 AAAANEW');
            const invocations = fakeSsh.readInvocations();
            expect(invocations[0]?.join(' ')).toContain(`UserKnownHostsFile=${knownHostsPath}`);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
            fakeSsh.cleanup();
            rmSync(knownHostsRoot, { recursive: true, force: true });
        }
    });

    it('refuses a changed SSH host key under --yes and runs no remote command', async () => {
        const fakeSsh = createFakeSsh({
            outputs: [
                { status: 0, stdout: `${JSON.stringify(selection('lan', { url: 'https://relay.remote.lan.test' }))}\n` },
            ],
        });

        const knownHostsRoot = mkdtempSync(join(tmpdir(), 'happier-relay-access-known-hosts-'));
        const knownHostsPath = join(knownHostsRoot, 'known_hosts');
        writeFileSync(knownHostsPath, 'example.test ssh-ed25519 AAAAPINNED\n', 'utf8');

        const keyscanPath = join(fakeSsh.binDir, 'ssh-keyscan');
        writeFileSync(
            keyscanPath,
            '#!/usr/bin/env bash\nset -eu\necho \"example.test ssh-ed25519 AAAAROGUE\"\n',
            'utf8',
        );
        chmodSync(keyscanPath, 0o755);

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await commandRegistry.relay({
                    args: [
                        'relay',
                        'access',
                        'status',
                        '--ssh',
                        'dev@example.test',
                        '--known-hosts-path',
                        knownHostsPath,
                        '--yes',
                        '--json',
                    ],
                    rawArgv: [
                        'node',
                        'happier',
                        'relay',
                        'access',
                        'status',
                        '--ssh',
                        'dev@example.test',
                        '--known-hosts-path',
                        knownHostsPath,
                        '--yes',
                        '--json',
                    ],
                    terminalRuntime: null,
                }).catch(() => undefined);
            });

            // `--yes` is accept-new, never accept-changed: the pinned line survives
            // and no command reaches the host whose key changed.
            const persisted = readFileSync(knownHostsPath, 'utf8');
            expect(persisted).toContain('AAAAPINNED');
            expect(persisted).not.toContain('AAAAROGUE');
            expect(fakeSsh.readInvocations()).toHaveLength(0);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
            fakeSsh.cleanup();
            rmSync(knownHostsRoot, { recursive: true, force: true });
        }
    });

    it('supports --ssh-config-file when reading relay access config over ssh', async () => {
        const fakeSsh = createFakeSsh({
            outputs: [
                { status: 0, stdout: `${JSON.stringify(selection('lan', { url: 'https://relay.remote.lan.test' }))}\n` },
            ],
        });

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await commandRegistry.relay({
                    args: ['relay', 'access', 'status', '--ssh', 'dev@example.test', '--ssh-config-file', '/tmp/ssh.config', '--json'],
                    rawArgv: ['node', 'happier', 'relay', 'access', 'status', '--ssh', 'dev@example.test', '--ssh-config-file', '/tmp/ssh.config', '--json'],
                    terminalRuntime: null,
                });
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);

            const invocations = fakeSsh.readInvocations();
            expect(invocations.length).toBe(1);
            const args = invocations[0] ?? [];
            expect(args.includes('-F')).toBe(true);
            expect(args.includes('/tmp/ssh.config')).toBe(true);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
            fakeSsh.cleanup();
        }
    });

    it('supports --ssh-config-file when scanning host keys for relay access status over ssh', async () => {
        const fakeSsh = createFakeSsh({
            outputs: [
                { status: 0, stdout: 'hostname 127.0.0.1\nport 53621\n' },
                { status: 0, stdout: `${JSON.stringify(selection('lan', { url: 'https://relay.remote.lan.test' }))}\n` },
            ],
        });

        const knownHostsRoot = mkdtempSync(join(tmpdir(), 'happier-relay-access-known-hosts-'));
        const knownHostsPath = join(knownHostsRoot, 'known_hosts');

        const keyscanPath = join(fakeSsh.binDir, 'ssh-keyscan');
        writeFileSync(
            keyscanPath,
            `#!/usr/bin/env bash
set -eu
if [[ "$*" != *"-p 53621"* ]]; then
  echo "missing expected port flag" >&2
  exit 1
fi
if [[ "$*" != *"127.0.0.1"* ]]; then
  echo "missing expected host" >&2
  exit 1
fi
if [[ "$*" == *"lima-alias"* ]]; then
  echo "unexpected alias host in keyscan args" >&2
  exit 1
fi
echo "[127.0.0.1]:53621 ssh-ed25519 AAAATESTKEY"
`,
            'utf8',
        );
        chmodSync(keyscanPath, 0o755);

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await commandRegistry.relay({
                    args: [
                        'relay',
                        'access',
                        'status',
                        '--ssh',
                        'dev@lima-alias',
                        '--ssh-config-file',
                        '/tmp/ssh.config',
                        '--known-hosts-path',
                        knownHostsPath,
                        '--yes',
                        '--json',
                    ],
                    rawArgv: [
                        'node',
                        'happier',
                        'relay',
                        'access',
                        'status',
                        '--ssh',
                        'dev@lima-alias',
                        '--ssh-config-file',
                        '/tmp/ssh.config',
                        '--known-hosts-path',
                        knownHostsPath,
                        '--yes',
                        '--json',
                    ],
                    terminalRuntime: null,
                });
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);
            expect(parsed.kind).toBe('relay_access_status');
            expect(parsed.data?.configured).toBe(true);
            expect(parsed.data?.providerId).toBe('lan');
            expect(parsed.data?.shareUrl).toBe('https://relay.remote.lan.test');

            const invocations = fakeSsh.readInvocations().map((args) => args.join(' '));
            expect(invocations.some((invocation) => invocation.includes('-G'))).toBe(true);
            expect(invocations.some((invocation) => invocation.includes('-F /tmp/ssh.config'))).toBe(true);
            expect(process.exitCode).toBe(0);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
            fakeSsh.cleanup();
            rmSync(knownHostsRoot, { recursive: true, force: true });
        }
    });

    it('supports --ssh-port when reading relay access config over ssh', async () => {
        const fakeSsh = createFakeSsh({
            outputs: [
                { status: 0, stdout: `${JSON.stringify(selection('lan', { url: 'https://relay.remote.lan.test' }))}\n` },
            ],
        });

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await commandRegistry.relay({
                    args: ['relay', 'access', 'status', '--ssh', 'dev@example.test', '--ssh-port', '2222', '--json'],
                    rawArgv: ['node', 'happier', 'relay', 'access', 'status', '--ssh', 'dev@example.test', '--ssh-port', '2222', '--json'],
                    terminalRuntime: null,
                });
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);

            const invocations = fakeSsh.readInvocations();
            expect(invocations.length).toBe(1);
            const argv = invocations[0] ?? [];
            expect(argv.includes('-p')).toBe(true);
            expect(argv.includes('2222')).toBe(true);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
            fakeSsh.cleanup();
        }
    });

    it.skipIf(process.platform === 'win32')('supports configuring relay access over ssh', async () => {
        const remoteHome = await createTempDir('happier-relay-access-stable-remote-');
        const fakeSsh = createFakeSsh({ remoteHome });

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await commandRegistry.relay({
                    args: [
                        'relay',
                        'access',
                        'configure',
                        '--ssh',
                        'dev@example.test',
                        '--provider',
                        'lan',
                        '--url',
                        'https://relay.remote.lan.test',
                        '--json',
                    ],
                    rawArgv: [
                        'node',
                        'happier',
                        'relay',
                        'access',
                        'configure',
                        '--ssh',
                        'dev@example.test',
                        '--provider',
                        'lan',
                        '--url',
                        'https://relay.remote.lan.test',
                        '--json',
                    ],
                    terminalRuntime: null,
                });
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);
            expect(parsed.kind).toBe('relay_access_configure');
            expect(parsed.data?.providerId).toBe('lan');
            expect(parsed.data?.state).toBe('enabled');
            expect(parsed.data?.shareUrl).toBe('https://relay.remote.lan.test');

            const config = readFileSync(join(remoteHome, '.happier', 'relay', 'access', 'local.json'), 'utf8');
            expect(JSON.parse(config)).toEqual(selection('lan', { url: 'https://relay.remote.lan.test' }));
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
            fakeSsh.cleanup();
            await removeTempDir(remoteHome);
        }
    });

    it('does not forward local tailscale bin overrides into ssh relay access status', async () => {
        const fakeSsh = createFakeSsh({
            outputs: [
                { status: 0, stdout: `${JSON.stringify(selection('tailscaleServe'))}\n` },
                { status: 0, stdout: '/usr/bin/tailscale\n' },
                {
                    status: 0,
                    stdout: `${JSON.stringify({
                        BackendState: 'NeedsLogin',
                        AuthURL: 'https://login.tailscale.com/a/example',
                        Self: {},
                        CurrentTailnet: {},
                        TailscaleIPs: [],
                    })}\n`,
                },
            ],
        });

        const envScope = createEnvKeyScope(['HAPPIER_STACK_TAILSCALE_BIN']);
        envScope.patch({ HAPPIER_STACK_TAILSCALE_BIN: '/Applications/Tailscale.app/Contents/MacOS/tailscale' });

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await commandRegistry.relay({
                    args: ['relay', 'access', 'status', '--ssh', 'dev@example.test', '--json'],
                    rawArgv: ['node', 'happier', 'relay', 'access', 'status', '--ssh', 'dev@example.test', '--json'],
                    terminalRuntime: null,
                });
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);
            expect(parsed.kind).toBe('relay_access_status');
            expect(parsed.data?.providerId).toBe('tailscaleServe');
            expect(parsed.data?.state).toBe('needs_auth');

            const invocations = fakeSsh.readInvocations().map((argv) => argv.join(' '));
            expect(invocations.some((invocation) => invocation.includes('command -v'))).toBe(true);
            expect(invocations.some((invocation) => invocation.includes('tailscale'))).toBe(true);
            expect(invocations.some((invocation) => invocation.includes('/Applications/Tailscale.app/Contents/MacOS'))).toBe(false);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
            envScope.restore();
            fakeSsh.cleanup();
        }
    });

    it('supports password auth over ssh without leaking the password into argv', async () => {
        const fakeSsh = createFakeSsh({
            expectedPassword: 'super-secret',
            outputs: [
                { status: 0, stdout: `${JSON.stringify(selection('lan', { url: 'https://relay.remote.lan.test' }))}\n` },
            ],
        });

        const previousPassword = process.env.HAPPIER_SSH_PASSWORD;
        process.env.HAPPIER_SSH_PASSWORD = 'super-secret';

        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await withPatchedPath(fakeSsh.binDir, async () => {
                await commandRegistry.relay({
                    args: [
                        'relay',
                        'access',
                        'status',
                        '--ssh',
                        'dev@example.test',
                        '--ssh-auth',
                        'password',
                        '--json',
                    ],
                    rawArgv: [
                        'node',
                        'happier',
                        'relay',
                        'access',
                        'status',
                        '--ssh',
                        'dev@example.test',
                        '--ssh-auth',
                        'password',
                        '--json',
                    ],
                    terminalRuntime: null,
                });
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(true);
            expect(parsed.kind).toBe('relay_access_status');
            expect(parsed.data?.configured).toBe(true);
            expect(parsed.data?.providerId).toBe('lan');
            expect(parsed.data?.state).toBe('enabled');
            expect(parsed.data?.shareUrl).toBe('https://relay.remote.lan.test');
            expect(output.logs.join('\n')).not.toContain('super-secret');

            const invocations = fakeSsh.readInvocations();
            expect(invocations.length).toBe(1);
            const args = invocations[0] ?? [];
            expect(args).toContain('dev@example.test');
            expect(args.join(' ')).toContain('BatchMode=no');
            expect(args.join(' ')).not.toContain('super-secret');
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
            fakeSsh.cleanup();
            if (previousPassword === undefined) {
                delete process.env.HAPPIER_SSH_PASSWORD;
            } else {
                process.env.HAPPIER_SSH_PASSWORD = previousPassword;
            }
        }
    });

    it('rejects unknown configure arguments', async () => {
        const output = captureConsoleLogAndMuteStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await commandRegistry.relay({
                args: [
                    'relay',
                    'access',
                    'configure',
                    '--provider',
                    'lan',
                    '--url',
                    'https://relay.remote.lan.test',
                    '--unexpected',
                    'value',
                    '--json',
                ],
                rawArgv: [
                    'node',
                    'happier',
                    'relay',
                    'access',
                    'configure',
                    '--provider',
                    'lan',
                    '--url',
                    'https://relay.remote.lan.test',
                    '--unexpected',
                    'value',
                    '--json',
                ],
                terminalRuntime: null,
            });

            const parsed = JSON.parse(output.logs.join('\n').trim());
            expect(parsed.ok).toBe(false);
            expect(parsed.error?.code).toBe('invalid_arguments');
            expect(process.exitCode).toBe(1);
        } finally {
            output.restore();
            process.exitCode = prevExitCode;
        }
    });
});
