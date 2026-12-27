import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CurrentMachineReachableServerUrlCandidateDeps } from '@/server/reachability/currentMachineReachableServerUrlCandidates';

import { reloadConfiguration } from '../../configuration';
import { readStoredCredentials, writeStoredCredentialsForServerId } from '../../persistence';
import { createEnvKeyScope } from '../../testkit/env/envScope';
import { createTempDir, removeTempDir } from '../../testkit/fs/tempDir';
import { captureConsoleLogAndMuteStdout, captureStdout } from '../../testkit/logger/captureOutput';
import {
    addServerProfile,
    adoptServerProfileHomeConnectionDescriptor,
    getActiveServerProfile,
    listServerProfiles,
} from '../../server/serverProfiles';
import { commandRegistry } from '../commandRegistry';

type ReachableCandidate = Readonly<{
    url: string;
    source: string;
    label: string;
    detail: string | null;
    verified: boolean;
}>;

let mockedPreparedPayloadRoot = '';
let mockedRelayUrl = 'http://127.0.0.1:3005';
let mockedCandidates: readonly ReachableCandidate[] = [];
let mockedInteractive = false;
let defaultRouteTable = '';
let networkInterfacesFixture: Record<string, Array<{ address: string; family: 'IPv4'; internal: false }>> | undefined;

vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return {
        ...actual,
        readFile: (...args: Parameters<typeof actual.readFile>) =>
            args[0] === '/proc/net/route' ? Promise.resolve(defaultRouteTable) : actual.readFile(...args),
    };
});

vi.mock('node:os', async importOriginal => {
    const actual = await importOriginal<typeof import('node:os')>();
    return { ...actual, default: { ...actual, networkInterfaces: () => networkInterfacesFixture ?? actual.networkInterfaces() } };
});
let collectCandidatesCalls = 0;
let promptAnswers: string[] = [];
let promptedQuestions: string[] = [];

vi.mock('@happier-dev/cli-common/firstPartyRuntime', async (importOriginal) => {
    const actual = await importOriginal<any>();
    return {
        ...actual,
        prepareFirstPartyComponentPayloadFromGitHubRelease: async () => ({
            componentId: 'happier-server',
            channel: 'preview',
            versionId: 'preview-release-0.2.1',
            payloadRoot: mockedPreparedPayloadRoot,
            source: null,
            cleanup: async () => undefined,
        }),
    };
});

vi.mock('@happier-dev/cli-common/relayHost', async (importOriginal) => {
    const actual = await importOriginal<any>();
    return {
        ...actual,
        createRelayHostEngine: () => ({
            readStatus: async () => ({
                installed: true,
                version: 'preview-release-0.2.1',
                service: { active: true, enabled: true },
                baseUrl: mockedRelayUrl,
                healthy: true,
            }),
            installOrUpdate: async () => ({ relayUrl: mockedRelayUrl, mode: 'user' }),
            control: async () => undefined,
        }),
    };
});

vi.mock('@/server/reachability/currentMachineReachableServerUrlCandidates', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/server/reachability/currentMachineReachableServerUrlCandidates')>();
    return {
        ...actual,
        collectCurrentMachineReachableServerUrlCandidates: async (
            params: Parameters<typeof actual.collectCurrentMachineReachableServerUrlCandidates>[0],
        ) => {
            collectCandidatesCalls += 1;
            if (!networkInterfacesFixture) return mockedCandidates;
            const deps: CurrentMachineReachableServerUrlCandidateDeps = {
                getNetworkInterfaces: () => networkInterfacesFixture ?? {},
                resolveTailscaleServeUrl: async () => null,
                resolveTailscaleIps: async () => [],
                canConnectToTcpEndpoint: async () => true,
            };
            return await actual.collectCurrentMachineReachableServerUrlCandidates(params, deps);
        },
    };
});

vi.mock('@/terminal/prompts/promptInput', async (importOriginal) => {
    const actual = await importOriginal<any>();
    return {
        ...actual,
        isInteractiveTerminal: () => mockedInteractive,
        promptInput: async (question: string) => {
            promptedQuestions.push(question);
            return promptAnswers.shift() ?? '';
        },
    };
});

const LAN_CANDIDATE: ReachableCandidate = {
    url: 'http://192.168.1.20:3005',
    source: 'lan',
    label: 'LAN (en0)',
    detail: 'en0',
    verified: true,
};

const TAILSCALE_SERVE_CANDIDATE: ReachableCandidate = {
    url: 'https://box.tail1234.ts.net',
    source: 'tailscale-serve',
    label: 'Tailscale Serve (HTTPS)',
    detail: null,
    verified: true,
};

async function runInstall(extraArgs: readonly string[] = []): Promise<string[]> {
    const output = captureConsoleLogAndMuteStdout();
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
        const args = ['relay', 'host', 'install', ...extraArgs];
        await commandRegistry.relay({
            args,
            rawArgv: ['node', 'hprev', ...args],
            terminalRuntime: null,
        });
        expect(process.exitCode ?? 0).toBe(0);
        return [...output.logs];
    } finally {
        output.restore();
        process.exitCode = prevExitCode;
    }
}

describe('happier relay host install reachable relay URL selection', () => {
    let home = '';
    let preparedPayloadRoot = '';
    let envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);

    beforeEach(async () => {
        mockedRelayUrl = 'http://127.0.0.1:3005';
        mockedCandidates = [];
        mockedInteractive = false;
        defaultRouteTable = '';
        networkInterfacesFixture = undefined;
        collectCandidatesCalls = 0;
        promptAnswers = [];
        promptedQuestions = [];
        envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
        home = await createTempDir('happier-relay-reachable-home-');
        preparedPayloadRoot = await createTempDir('happier-relay-reachable-prepared-');
        writeFileSync(join(preparedPayloadRoot, 'happier-server'), '#!/usr/bin/env bash\nexit 0\n', 'utf8');
        chmodSync(join(preparedPayloadRoot, 'happier-server'), 0o755);
        mockedPreparedPayloadRoot = preparedPayloadRoot;
        envScope.patch({ HAPPIER_HOME_DIR: home });
        reloadConfiguration();
    });

    afterEach(async () => {
        vi.unstubAllGlobals();
        envScope.restore();
        reloadConfiguration();
        await removeTempDir(home);
        await removeTempDir(preparedPayloadRoot);
    });

    it('binds the relay profile to a reachable address instead of the loopback bind URL', { timeout: 120_000 }, async () => {
        mockedCandidates = [LAN_CANDIDATE];

        const logs = await runInstall();

        const active = await getActiveServerProfile();
        expect(active.serverUrl).toBe('http://192.168.1.20:3005');
        expect(active.localServerUrl).toBe('http://127.0.0.1:3005');
        expect(logs.join('\n')).toContain('http://192.168.1.20:3005');
        expect(promptedQuestions).toEqual([]);
        // The download and install are steps, so a long install never looks like a hang.
        expect(logs.join('\n')).toContain('- [✓] Downloading relay');
        expect(logs.join('\n')).toContain('- [✓] Home installed');
    });

    it.each([
        { route: 'en0', expected: LAN_CANDIDATE.url },
        { route: null, expected: 'http://127.0.0.1:3005' },
    ])('resolves two dialable LAN addresses with default interface $route', async ({ route, expected }) => {
        const bridgeUrl = 'http://172.17.0.1:3005';
        networkInterfacesFixture = {
            docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
            en0: [{ address: '192.168.1.20', family: 'IPv4', internal: false }],
        };
        if (route) {
            defaultRouteTable = [
                'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask',
                `${route}\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000`,
            ].join('\n');
        }

        const output = (await runInstall(['--expose'])).join('\n');

        const active = await getActiveServerProfile();
        expect(active.serverUrl).toBe(expected);
        expect(active.localServerUrl ?? active.serverUrl).toBe(mockedRelayUrl);
        expect(output).toContain(bridgeUrl);
        expect(output).toContain(LAN_CANDIDATE.url);
        if (route) expect(output).toContain(`Using ${expected}`);
        else expect(output).not.toContain('Using http://');
    });

    const savedHomeIdentity = 'srv_original_home';
    const fixtureSignIn = 'test-fixture-sign-in';

    async function installAndSaveHomeSignIn() {
        mockedCandidates = [TAILSCALE_SERVE_CANDIDATE];
        await runInstall();

        const installed = await getActiveServerProfile();
        expect(installed).toMatchObject({
            serverUrl: TAILSCALE_SERVE_CANDIDATE.url,
            localServerUrl: mockedRelayUrl,
        });
        await adoptServerProfileHomeConnectionDescriptor({
            expectedProfileId: installed.id,
            descriptor: {
                v: 1,
                homeServerIdentityId: savedHomeIdentity,
                canonicalServerUrl: installed.serverUrl,
                revision: 1,
                endpoints: [{ kind: 'https', url: installed.serverUrl }],
            },
            observation: 'exact',
        });
        await writeStoredCredentialsForServerId(installed.id, { token: fixtureSignIn, encryption: null });
        expect((await readStoredCredentials())?.token === fixtureSignIn).toBe(true);
        return installed;
    }

    function answerHomeIdentity(homeIdentity: string | null) {
        let receivedAuthorization = false;
        vi.stubGlobal('fetch', (async (input, init) => {
            if (String(input) !== `${mockedRelayUrl}/v1/features`) {
                return new Response(null, { status: 404 });
            }
            receivedAuthorization ||= new Headers(init?.headers).has('authorization');
            if (homeIdentity === null) throw new TypeError('Fixture Home is unreachable');
            return Response.json({
                features: {},
                capabilities: { serverIdentity: { serverIdentityId: homeIdentity } },
            });
        }) satisfies typeof fetch);
        return () => receivedAuthorization;
    }

    it.each([
        { scenario: 'the same Home answers', homeIdentity: savedHomeIdentity },
        { scenario: 'the saved Home cannot be reached', homeIdentity: null },
    ])('keeps the saved entry and sign-in on reinstall when $scenario', async ({ homeIdentity }) => {
        const original = await installAndSaveHomeSignIn();
        const savedIds = (await listServerProfiles()).map(profile => profile.id).sort();
        answerHomeIdentity(homeIdentity);

        await runInstall();

        expect((await getActiveServerProfile()).id).toBe(original.id);
        expect((await listServerProfiles()).map(profile => profile.id).sort()).toEqual(savedIds);
        expect((await readStoredCredentials())?.token === fixtureSignIn).toBe(true);
    });

    it('selects a separate signed-out entry when a different Home answers at the same address', async () => {
        const original = await installAndSaveHomeSignIn();
        const receivedAuthorization = answerHomeIdentity('srv_replacement_home');

        await runInstall();

        const replacement = await getActiveServerProfile();
        expect(replacement.id).not.toBe(original.id);
        expect(replacement.serverUrl).toBe(original.serverUrl);
        expect(replacement.localServerUrl).toBe(original.localServerUrl);
        expect(receivedAuthorization()).toBe(false);
        expect(await readStoredCredentials()).toBeNull();
        expect((await readStoredCredentials({ serverId: original.id }))?.token === fixtureSignIn).toBe(true);
    });

    it('reuses the installed Home entry while preserving a different active Home', async () => {
        const original = await installAndSaveHomeSignIn();
        const chosen = await addServerProfile({
            name: 'Chosen Home',
            serverUrl: 'https://chosen.example.test',
            webappUrl: 'https://chosen.example.test',
            use: true,
        });
        reloadConfiguration();
        const savedIds = (await listServerProfiles()).map(profile => profile.id).sort();
        answerHomeIdentity(savedHomeIdentity);

        await runInstall(['--preserve-active-server']);

        expect((await getActiveServerProfile()).id).toBe(chosen.id);
        expect((await listServerProfiles()).map(profile => profile.id).sort()).toEqual(savedIds);
        expect((await readStoredCredentials({ serverId: original.id }))?.token === fixtureSignIn).toBe(true);
    });

    it('says the relay is this-computer-only when nothing else can reach it', { timeout: 120_000 }, async () => {
        mockedCandidates = [];

        const logs = await runInstall();

        const active = await getActiveServerProfile();
        expect(active.serverUrl).toBe('http://127.0.0.1:3005');
        expect(logs.join('\n')).toContain('This will work only on this same machine.');
        expect(promptedQuestions).toEqual([]);
    });

    it('saves an address typed by hand when none was found', { timeout: 120_000 }, async () => {
        mockedInteractive = true;
        promptAnswers = ['https://home.example.test'];

        await runInstall();

        const active = await getActiveServerProfile();
        expect(active.serverUrl).toBe('https://home.example.test');
        expect(active.localServerUrl).toBe('http://127.0.0.1:3005');
    });

    it.each(['', 'not an address'])('stays on this computer when none was found and the answer is "%s"', { timeout: 120_000 }, async (answer) => {
        mockedInteractive = true;
        promptAnswers = [answer];

        const logs = await runInstall();

        const active = await getActiveServerProfile();
        expect(promptedQuestions).toHaveLength(1);
        expect(active.serverUrl).toBe('http://127.0.0.1:3005');
        expect(logs.join('\n')).toContain('This will work only on this same machine.');
        expect(logs.join('\n').includes('Not a usable Home address: not an address')).toBe(answer !== '');
    });

    it('uses the address the user picked at the prompt', { timeout: 120_000 }, async () => {
        mockedInteractive = true;
        mockedCandidates = [TAILSCALE_SERVE_CANDIDATE, LAN_CANDIDATE];
        promptAnswers = ['2'];

        await runInstall();

        const active = await getActiveServerProfile();
        expect(promptedQuestions.length).toBeGreaterThan(0);
        expect(active.serverUrl).toBe('http://192.168.1.20:3005');
        expect(active.localServerUrl).toBe('http://127.0.0.1:3005');
    });

    it('keeps an already-reachable bind address when nobody can be asked', { timeout: 120_000 }, async () => {
        mockedRelayUrl = 'http://192.168.1.20:3005';
        mockedCandidates = [TAILSCALE_SERVE_CANDIDATE, LAN_CANDIDATE];

        await runInstall(['--host', '192.168.1.20']);

        const active = await getActiveServerProfile();
        expect(active.serverUrl).toBe('http://192.168.1.20:3005');
        expect(active.localServerUrl).toBeFalsy();
        expect(promptedQuestions).toEqual([]);
    });

    it('leaves --json installs alone, including the one the SSH installer drives', { timeout: 120_000 }, async () => {
        mockedCandidates = [LAN_CANDIDATE];

        const stdout = captureStdout();
        const prevExitCode = process.exitCode;
        process.exitCode = undefined;
        let text = '';
        try {
            const args = ['relay', 'host', 'install', '--json'];
            await commandRegistry.relay({
                args,
                rawArgv: ['node', 'hprev', ...args],
                terminalRuntime: null,
            });
            text = stdout.text();
            expect(process.exitCode).toBe(0);
        } finally {
            stdout.restore();
            process.exitCode = prevExitCode;
        }

        expect(JSON.parse(text.trim())).toEqual({
            v: 1,
            ok: true,
            kind: 'relay_host_install',
            data: { relayUrl: 'http://127.0.0.1:3005', mode: 'user' },
        });
        expect(collectCandidatesCalls).toBe(0);

        const active = await getActiveServerProfile();
        expect(active.serverUrl).toBe('http://127.0.0.1:3005');

        // `server current` reports the installed local relay profile, not the cloud default.
        const currentOutput = captureConsoleLogAndMuteStdout();
        const currentPrevExitCode = process.exitCode;
        process.exitCode = undefined;
        try {
            await commandRegistry.server({
                args: ['server', 'current', '--json'],
                rawArgv: ['node', 'hprev', 'server', 'current', '--json'],
                terminalRuntime: null,
            });
            const current = JSON.parse(currentOutput.logs.join('\n').trim());
            expect(current.ok).toBe(true);
            expect(current.kind).toBe('server_current');
            expect(current.data?.active?.serverUrl).toBe('http://127.0.0.1:3005');
            expect(current.data?.active?.id).not.toBe('cloud');
            expect(process.exitCode).toBe(0);
        } finally {
            currentOutput.restore();
            process.exitCode = currentPrevExitCode;
        }
    });
});
