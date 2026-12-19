import { expect, it } from 'vitest';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { PROFILE_PROVIDER_CONVERSION_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';

import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { createRunDirs } from '../../src/testkit/runDir';

it('starts a Session on the first ordinary Start for a fresh Account', async () => {
    const purposePath = `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`;
    const fixture = await startFinJourneyFixture({
        testDir: createRunDirs({ runLabel: 'first-start-settings' }).testDir('home'),
        requestObservation: {
            // Let the background migration race a delayed catalog publication at the HTTP boundary.
            delayRequestMs: request => request.method === 'POST' && request.path === purposePath ? 6_000 : 0,
        },
    });
    try {
        const account = await fixture.createAccount('fresh', { enrollPqRecovery: true });
        const readSettingsVersion = async () => {
            const response = await fetch(new URL('/v2/account/settings', fixture.server.baseUrl), {
                headers: { authorization: `Bearer ${account.auth.token}` },
            });
            expect(response.status).toBe(200);
            return AccountSettingsV2GetResponseSchema.parse(await response.json()).version;
        };
        const machine = await fixture.enrollDaemon(account, { recoverMachineContentRoot: true });
        expect(await readSettingsVersion()).toBe(0);
        const { status, data } = await daemonControlPostJson<{
            sessionId?: string;
            errorDetail?: { code?: string; failureCause?: { connectedServicesDefault?: { catalogReason?: string } } };
        }>({
            port: machine.daemon.state.httpPort,
            controlToken: machine.daemon.state.controlToken,
            path: '/spawn-session',
            body: {
                directory: machine.workspaceDir,
                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                terminal: { mode: 'plain' },
            },
        });
        const settingsVersion = await readSettingsVersion();
        const writes = fixture.requestProxy!.count(
            request => request.method === 'POST' && request.path === PROFILE_PROVIDER_CONVERSION_ROUTE_V1,
        );
        expect({
            status,
            hasSession: Boolean(data.sessionId),
            code: data.errorDetail?.code,
            catalogReason: data.errorDetail?.failureCause?.connectedServicesDefault?.catalogReason,
            settingsVersion,
            providerConversionWrites: writes,
        }).toEqual({ status: 200, hasSession: true, settingsVersion: 0, providerConversionWrites: 0 });
    } finally {
        await fixture.stop();
    }
}, 0);
