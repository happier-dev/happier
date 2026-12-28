import { createServer } from 'node:http';
import { once } from 'node:events';
import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';

import { configuration, reloadConfiguration } from '@/configuration';
import { installDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { addServerProfile, setActiveServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { enableAppMachineTelemetryRole, enrollOwnServerAppServices } from './appEnrollment';

it('confirms the enrolled collector role when the daemon profile differs from the Home identity', async () => {
    const originalArgv = process.argv;
    process.argv = [...originalArgv.slice(0, 2), 'daemon', 'start-sync'];
    try {
        const serverId = 'srv_enrolled_app_home';
        const serverHttpBaseUrl = 'https://app-home.test';
        await withConfiguredDaemonTestHome({ prefix: 'happier-app-enrollment-', env: { HAPPIER_SERVER_URL: serverHttpBaseUrl } }, async () => {
            const credentialProfileId = configuration.activeServerId;
            expect(credentialProfileId).not.toEqual(serverId);
            const releaseTransport = installDaemonMachineAdmissionTransport({ serverId: credentialProfileId,
                transport: async () => { throw new Error('Role confirmation must not enqueue a Session input'); } });
            const machineId = 'enrolled-collector';
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'store-requester', tokenEpoch: 1,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
            const machine = { id: machineId, kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
                managedMachineRef: null, storageMode: 'plain', metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                metadata: encodePlainMachineStoredContent({ host: 'collector', platform: 'linux', happyCliVersion: 'dev',
                    homeDir: '/h/collector', happyHomeDir: '/h/collector/.happier',
                    rolesV1: { active: [DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1] } }) };
            const homeReads = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
                expect(new URL(url).origin).toBe(serverHttpBaseUrl);
                const path = new URL(url).pathname;
                if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                if (path === '/v1/features' || path === '/v1/features/authenticated') {
                    return { status: 200, data: { features: {}, capabilities: { serverIdentity: { serverIdentityId: serverId } } } };
                }
                expect(path).toBe(`/v1/machines/${machineId}`);
                expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
                return { status: 200, data: { machine } };
            });
            try {
                await expect(enableAppMachineTelemetryRole({ credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
                    credentialProfileId, serverId, serverHttpBaseUrl, machineId,
                    context: { surface: 'cli', authority: 'present_user' } })).resolves.toBeUndefined();
                expect(homeReads.mock.calls.some(([url]) => new URL(url).pathname === `/v1/machines/${machineId}`)).toBe(true);
            } finally {
                homeReads.mockRestore();
                releaseTransport();
            }
        });
    } finally {
        process.argv = originalArgv;
        reloadConfiguration();
    }
});

it.each([
    { channel: 'stable', version: '0.3.0', folder: 'cli' },
    { channel: 'publicdev', version: '0.3.1-dev.2', folder: 'cli-dev' },
    { channel: 'alpha', version: '0.3.2-alpha.3', folder: 'cli-alpha' },
])('downloads the $channel release its Home names into that line’s own folder', async ({ channel, version, folder }) => {
    const serverId = 'srv_enrolled_app_home';
    const homeUrl = 'https://app-home.test';
    const requestedTags: string[] = [];
    const releases = createServer((request, response) => {
        const path = new URL(request.url!, 'http://releases.test').pathname;
        const tag = path.split('/releases/tags/')[1];
        if (tag) requestedTags.push(tag);
        response.writeHead(tag ? 404 : 200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(tag ? { message: 'Not Found' }
            : ['0.2.9', '0.3.0', '0.3.1-dev.2', '0.3.2-alpha.3'].map(value => ({ tag_name: `cli-v${value}`, draft: false }))));
    }).listen(0, '127.0.0.1');
    await once(releases, 'listening');
    const address = releases.address();
    if (!address || typeof address === 'string') throw new Error('The release server has no port');
    await withConfiguredDaemonTestHome({ prefix: 'happier-app-enrollment-line-', env: { NODE_ENV: 'development',
        HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL: `http://127.0.0.1:${address.port}` } }, async () => {
        await addServerProfile({ name: 'App Home', serverUrl: homeUrl, webappUrl: homeUrl, use: true });
        reloadConfiguration();
        const profile = await setActiveServerProfileHomeConnectionDescriptor({ v: 1, homeServerIdentityId: serverId, canonicalServerUrl: homeUrl,
            revision: 1, endpoints: [{ kind: 'https', url: homeUrl }] });
        const identity = await readOrCreateInstallationIdentity();
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'store-requester', tokenEpoch: 1 })).toString('base64url')}.signature`;
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (`${url.origin}${url.pathname}` !== `${homeUrl}/v1/features`) throw new Error(`Unexpected request ${url.origin}${url.pathname}`);
            return Response.json({ features: {}, capabilities: { guestCli: { source: 'public-release', line: '0.3', channel } } });
        }));
        const admissions = vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => ({ status: 200,
            data: { ok: true, enrollment: body, enrollmentAccountId: 'store-requester' } }));
        const guestCommands: string[] = [];
        try {
            await expect(enrollOwnServerAppServices({
                render: { appEnrollments: [{ serviceName: 'collector', port: 4318, homeDir: '/home/happier', happyHomeDir: '/home/happier/.happier' }] },
                project: { nativeIdsForService: () => ['a'.repeat(64)],
                    authorizeServiceObserver: () => ({ command: '/docker', args: ['compose'], cwd: '/', env: {}, async release() {} }) },
                services: [{ composeService: 'collector' }],
                deployment: { id: 'deployment', environmentId: 'environment', actionOperationId: 'operation' },
                nativeContext: { operation: { operationId: 'operation', kind: 'deployments.deploy' } },
            } as unknown as Parameters<typeof enrollOwnServerAppServices>[0], {
                credentials: { token, encryption: null }, credentialProfileId: profile.id, serverId, serverHttpBaseUrl: homeUrl, machineId: 'controller', identity,
                context: { surface: 'cli', authority: 'present_user' },
                nativeIo: { resolveTool: async () => null, async run(request) {
                    const command = request.args.at(-1) ?? '';
                    guestCommands.push(command);
                    return { exitCode: 0, stdout: command.includes('uname -s') ? 'Linux\nx86_64\n/home/happier\n' : 'managed_guest_cli_absent\n', stderr: '' };
                } },
            })).rejects.toThrow();
            expect([...new Set(requestedTags)]).toEqual([`cli-v${version}`]);
            expect(guestCommands.some(command => command.includes(`/home/happier/.happier/${folder}/current/happier`))).toBe(true);
        } finally {
            admissions.mockRestore();
            vi.unstubAllGlobals();
        }
    }).finally(() => { releases.close(); });
}, 60_000);
