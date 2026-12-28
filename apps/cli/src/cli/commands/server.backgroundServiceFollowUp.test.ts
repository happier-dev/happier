import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HappierService } from '@happier-dev/cli-common/happierRuntime';
import { reloadConfiguration } from '@/configuration';
import type { DaemonServiceListEntry } from '@/daemon/service/cli';
import { writeCredentialsTokenOnly } from '@/persistence';
import { addServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';

const { resolveInstalledDaemonServiceInventoryMock } = vi.hoisted(() => ({
    resolveInstalledDaemonServiceInventoryMock: vi.fn<
        (...args: unknown[]) => Promise<readonly DaemonServiceListEntry[]>
    >(async () => []),
}));

vi.mock('@/daemon/ownership/daemonServiceInventory', () => ({
    resolveInstalledDaemonServiceInventoryForCurrentRelay: (...args: unknown[]) =>
        resolveInstalledDaemonServiceInventoryMock(...args),
}));

import {
    printServiceInstallHintAfterStandaloneAuthentication,
    resolveInstalledDefaultFollowingDaemonServiceModes,
    runDefaultFollowingBackgroundServiceRestartFollowUp,
    runDefaultFollowingBackgroundServiceServerChangeFollowUp,
    completeServerSelectionMutation,
    runServerSelectionBackgroundServiceFollowUp,
} from './backgroundServiceFollowUp';

function createServiceInventoryEntry(overrides: Partial<HappierService> = {}): HappierService {
    return {
        id: 'svc-default',
        serviceType: 'daemon',
        verification: 'verified',
        installed: true,
        running: true,
        scope: 'user',
        ring: null,
        instanceId: null,
        definitionPath: '/tmp/happier-daemon.default.service',
        executablePath: '/tmp/happier',
        platform: 'linux',
        backend: 'systemd-user',
        label: 'happier-daemon.default',
        targetMode: 'default-following',
        ...overrides,
    };
}

function createDaemonServiceListEntry(overrides: Partial<DaemonServiceListEntry> = {}): DaemonServiceListEntry {
    return {
        serverId: 'default',
        name: 'Default background service',
        verification: 'verified' as const, installed: true,
        path: '/tmp/happier-daemon.default.service',
        platform: 'linux',
        releaseChannel: 'stable',
        label: 'happier-daemon.default',
        targetMode: 'default-following',
        ...overrides,
    };
}

describe('server background service follow-up helpers', () => {
    it('ignores unverified service candidates in both inventory projections', () => {
        expect(resolveInstalledDefaultFollowingDaemonServiceModes([
            createServiceInventoryEntry({ verification: 'candidate', scope: 'system' }),
            createDaemonServiceListEntry({ verification: 'candidate', mode: 'system' }),
            createDaemonServiceListEntry({ verification: 'verified', mode: 'user' }),
        ])).toEqual(['user']);
    });

    // The selected Home is a real HTTP server that only this computer's own address for it reaches.
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account-123',
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL',
        'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_TOKEN', 'HAPPIER_PUBLIC_RELEASE_CHANNEL']);
    let homeDir = '';
    let profileStatus = 200;
    let profileReads: Array<string | undefined> = [];
    const home = createServer((request, response) => {
        response.setHeader('content-type', 'application/json');
        if (!request.url?.startsWith('/v1/account/profile')) return void response.writeHead(404).end('{}');
        profileReads.push(request.headers.authorization);
        response.writeHead(profileStatus).end(JSON.stringify(profileStatus === 200 ? { id: 'account-123' } : { error: 'invalid_token' }));
    });

    beforeEach(async () => {
        homeDir = await createTempDir('happier-server-change-');
        profileStatus = 200;
        profileReads = [];
        env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
            HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined, HAPPIER_TOKEN: undefined,
            HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' });
        reloadConfiguration();
        await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
        await addServerProfile({ name: 'B', serverUrl: 'https://b.example.test', webappUrl: 'https://b.example.test',
            localServerUrl: `http://127.0.0.1:${(home.address() as AddressInfo).port}`, use: true });
        reloadConfiguration();
        await writeCredentialsTokenOnly({ token });
    });

    afterEach(async () => {
        home.closeAllConnections();
        await new Promise(resolve => home.close(resolve));
        env.restore();
        reloadConfiguration();
        await removeTempDir(homeDir);
        resolveInstalledDaemonServiceInventoryMock.mockReset();
        resolveInstalledDaemonServiceInventoryMock.mockResolvedValue([]);
    });

    it('supports an explicit mutation-only mode while guided setup owns reconciliation', async () => {
        await completeServerSelectionMutation({
            mode: 'mutation-only',
            interactive: true,
            targetServerUrl: 'https://relay.example.test',
        });

        expect(resolveInstalledDaemonServiceInventoryMock).not.toHaveBeenCalled();
    });

    it('restarts a default-following background service when only the local address reaches the signed-in Home', async () => {
        const promptInput = vi.fn(async () => 'y');
        const runCliAction = vi.fn(async () => undefined);

        await runDefaultFollowingBackgroundServiceServerChangeFollowUp({
            interactive: true,
            promptInput,
            runCliAction,
            targetServerUrl: 'https://b.example.test',
            authState: 'logged_in',
            log: vi.fn(),
            services: [createDaemonServiceListEntry()],
        });

        expect(promptInput).toHaveBeenCalledWith(
            'Restart the background service so it now follows https://b.example.test? [Y/n]: ',
        );
        expect(promptInput).toHaveBeenCalledTimes(1);
        expect(profileReads).toEqual([`Bearer ${token}`]);
        expect(runCliAction).toHaveBeenCalledWith(['service', 'restart']);
    });

    it('never asks the default service to follow a relay that has its own pinned service', async () => {
        const promptInput = vi.fn(async () => 'y');
        const runCliAction = vi.fn(async () => undefined);
        const output: string[] = [];

        await runDefaultFollowingBackgroundServiceServerChangeFollowUp({
            interactive: true,
            promptInput,
            runCliAction,
            targetServerUrl: 'https://home.example.test',
            authState: 'logged_out',
            log: (message) => output.push(message),
            services: [createDaemonServiceListEntry()],
            pinnedServices: [createDaemonServiceListEntry({ serverId: 'home', label: 'happier-daemon.home', targetMode: 'pinned' })],
        });

        // No authentication for the new relay: the default service will not connect to it.
        expect(promptInput).toHaveBeenCalledTimes(1);
        expect(promptInput).toHaveBeenCalledWith(
            'Restart the default background service so it stops serving the relay you left? [Y/n]: ',
        );
        expect(profileReads).toEqual([]);
        expect(runCliAction).toHaveBeenCalledWith(['service', 'restart']);
        expect(output.join('\n')).toContain('happier-daemon.home');
    });

    it('logs auth + restart guidance when authentication is declined', async () => {
        const output: string[] = [];

        await runDefaultFollowingBackgroundServiceServerChangeFollowUp({
            interactive: true,
            promptInput: async () => 'n',
            runCliAction: vi.fn(async () => undefined),
            targetServerUrl: 'https://b.example.test',
            authState: 'logged_out',
            log: (message) => output.push(message),
            services: [createDaemonServiceListEntry()],
        });

        expect(output.join('\n')).toContain('Background service was not restarted');
        expect(output.join('\n')).toContain('happier auth login');
        expect(output.join('\n')).toContain('happier service restart');
    });

    it('prompts for authentication when the profile probe returns an auth failure through the shared carrier shape', async () => {
        profileStatus = 403;

        const promptInput = vi.fn(async (prompt: string) => prompt.includes('Authenticate Happier') ? 'n' : 'y');
        const output: string[] = [];

        await runDefaultFollowingBackgroundServiceServerChangeFollowUp({
            interactive: true,
            promptInput,
            runCliAction: vi.fn(async () => undefined),
            targetServerUrl: 'https://b.example.test',
            authState: 'logged_in',
            log: (message) => output.push(message),
            services: [createDaemonServiceListEntry()],
        });

        expect(promptInput).toHaveBeenCalledWith('Authenticate Happier against https://b.example.test now? [Y/n]: ');
        expect(output.join('\n')).toContain('happier auth login');
    });

    it('logs manual restart guidance in non-interactive mode', async () => {
        const output: string[] = [];

        await runDefaultFollowingBackgroundServiceServerChangeFollowUp({
            interactive: false,
            promptInput: async () => '',
            runCliAction: vi.fn(async () => undefined),
            targetServerUrl: 'https://b.example.test',
            authState: 'logged_in',
            log: (message) => output.push(message),
            services: [createDaemonServiceListEntry()],
        });

        expect(output.join('\n')).toContain('happier service restart');
        expect(output.join('\n')).toContain('https://b.example.test');
    });

    it('renders system-mode restart commands for system inventory entries', async () => {
        const output: string[] = [];
        const services: HappierService[] = [
            createServiceInventoryEntry({
                backend: 'systemd-system',
                scope: 'system',
                definitionPath: '/etc/systemd/system/happier-daemon.default.service',
            }),
        ];

        await runDefaultFollowingBackgroundServiceServerChangeFollowUp({
            interactive: false,
            promptInput: async () => '',
            runCliAction: vi.fn(async () => undefined),
            targetServerUrl: 'https://b.example.test',
            authState: 'logged_in',
            log: (message) => output.push(message),
            services: [createDaemonServiceListEntry({
                path: '/etc/systemd/system/happier-daemon.default.service',
            })],
        });

        expect(resolveInstalledDefaultFollowingDaemonServiceModes(services)).toEqual(['system']);
        expect(output.join('\n')).toContain('happier service restart --mode system');
    });

    it('prefers explicit daemon service list entry mode over path heuristics', async () => {
        const output: string[] = [];

        await runDefaultFollowingBackgroundServiceServerChangeFollowUp({
            interactive: false,
            promptInput: async () => '',
            runCliAction: vi.fn(async () => undefined),
            targetServerUrl: 'https://b.example.test',
            authState: 'logged_in',
            log: (message) => output.push(message),
            services: [createDaemonServiceListEntry({
                mode: 'system',
                path: '/tmp/happier-daemon.default.service',
            })],
        });

        expect(resolveInstalledDefaultFollowingDaemonServiceModes([
            createDaemonServiceListEntry({
                mode: 'system',
                path: '/tmp/happier-daemon.default.service',
            }),
        ])).toEqual(['system']);
        expect(output.join('\n')).toContain('happier service restart --mode system');
    });

    it('fails closed with repair guidance when duplicate user and system default-following services exist', async () => {
        const output: string[] = [];
        const runCliAction = vi.fn(async () => undefined);

        await runDefaultFollowingBackgroundServiceServerChangeFollowUp({
            interactive: true,
            promptInput: async () => 'y',
            runCliAction,
            targetServerUrl: 'https://b.example.test',
            authState: 'logged_in',
            log: (message) => output.push(message),
            services: [
                createDaemonServiceListEntry({ path: '/tmp/happier-daemon.default.service' }),
                createDaemonServiceListEntry({ path: '/etc/systemd/system/happier-daemon.default.service' }),
            ],
        });

        expect(runCliAction).not.toHaveBeenCalled();
        expect(output.join('\n')).toContain('Multiple default-following background services are installed');
        expect(output.join('\n')).toContain('sudo happier service repair --yes');
    });

    it('requires repair guidance when a default-following service is missing Happier home metadata', async () => {
        const output: string[] = [];
        const runCliAction = vi.fn(async () => undefined);

        await runDefaultFollowingBackgroundServiceServerChangeFollowUp({
            interactive: false,
            promptInput: async () => '',
            runCliAction,
            targetServerUrl: 'https://b.example.test',
            authState: 'logged_in',
            log: (message) => output.push(message),
            services: [
                createDaemonServiceListEntry({
                    releaseChannel: 'preview',
                    happierHomeDir: null,
                }),
            ],
        });

        expect(runCliAction).not.toHaveBeenCalled();
        expect(output.join('\n')).toContain('missing Happier home metadata');
        expect(output.join('\n')).toContain('happier service repair --yes');
    });

    it('prompts to authenticate when stored credentials are no longer accepted by the target server', async () => {
        profileStatus = 401;

        const promptInput = vi.fn(async () => 'y');
        const runCliAction = vi.fn(async () => undefined);
        const output: string[] = [];

        await runDefaultFollowingBackgroundServiceServerChangeFollowUp({
            interactive: true,
            promptInput,
            runCliAction,
            targetServerUrl: 'https://b.example.test',
            authState: 'logged_in',
            log: (message) => output.push(message),
            services: [createDaemonServiceListEntry()],
        });

        expect(promptInput).toHaveBeenNthCalledWith(
            1,
            'Authenticate Happier against https://b.example.test now? [Y/n]: ',
        );
        expect(promptInput).toHaveBeenNthCalledWith(
            2,
            'Restart the background service so it now follows https://b.example.test? [Y/n]: ',
        );
        expect(runCliAction).toHaveBeenCalledWith(['auth', 'login']);
        expect(runCliAction).toHaveBeenCalledWith(['service', 'restart']);
        expect(output.join('\n')).not.toContain('not authenticated yet');
    });

    it('trusts an explicit logged_out auth state instead of probing stored credentials again', async () => {
        const promptInput = vi.fn(async () => 'y');
        const runCliAction = vi.fn(async () => undefined);

        await runDefaultFollowingBackgroundServiceServerChangeFollowUp({
            interactive: true,
            promptInput,
            runCliAction,
            targetServerUrl: 'https://b.example.test',
            authState: 'logged_out',
            log: vi.fn(),
            services: [createDaemonServiceListEntry()],
        });

        expect(profileReads).toEqual([]);
        expect(promptInput).toHaveBeenNthCalledWith(
            1,
            'Authenticate Happier against https://b.example.test now? [Y/n]: ',
        );
        expect(promptInput).toHaveBeenNthCalledWith(
            2,
            'Restart the background service so it now follows https://b.example.test? [Y/n]: ',
        );
        expect(runCliAction).toHaveBeenCalledWith(['auth', 'login']);
        expect(runCliAction).toHaveBeenCalledWith(['service', 'restart']);
    });

    it('warns instead of failing when restart follow-up execution fails after the primary action already applied', async () => {
        const output: string[] = [];

        await expect(runDefaultFollowingBackgroundServiceRestartFollowUp({
            interactive: true,
            promptInput: async () => 'y',
            runCliAction: async () => {
                throw new Error('restart failed');
            },
            subject: 'https://b.example.test',
            modes: ['user'],
            log: (message) => output.push(message),
        })).resolves.toBe(false);

        expect(output.join('\n')).toContain('Background service follow-up failed');
        expect(output.join('\n')).toContain('happier service restart');
    });

    it('names the background-service step after a standalone sign-in only when no service serves the relay', async () => {
        const withoutService: string[] = [];
        const withService: string[] = [];

        await printServiceInstallHintAfterStandaloneAuthentication({
            services: [],
            log: (line) => withoutService.push(line),
        });
        await printServiceInstallHintAfterStandaloneAuthentication({
            services: [createDaemonServiceListEntry()],
            log: (line) => withService.push(line),
        });

        expect(withoutService.join('\n')).toContain('happier service install');
        expect(withService).toEqual([]);
    });

    it('names the command an alpha program is installed as in the background-service step', async () => {
        const release = createEnvKeyScope(['HAPPIER_PUBLIC_RELEASE_CHANNEL']);
        const output: string[] = [];
        release.patch({ HAPPIER_PUBLIC_RELEASE_CHANNEL: 'alpha' });
        try {
            await printServiceInstallHintAfterStandaloneAuthentication({ services: [], log: (line) => output.push(line) });
        } finally {
            release.restore();
        }

        expect(output.at(-1)).toBe('  halpha service install');
    });
});
