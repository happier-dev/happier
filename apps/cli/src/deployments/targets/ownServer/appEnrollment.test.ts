import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';

import { configuration, reloadConfiguration } from '@/configuration';
import { installDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { enableAppMachineTelemetryRole } from './appEnrollment';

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
