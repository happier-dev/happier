import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

import { HOME_BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';

import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

it('preserves the Run refusal through Home jobs for a cancelled or ended rental', async () => {
    const homeId = `srv_${'c'.repeat(32)}`;
    const home = await createLightSqliteHarness({ tempDirPrefix: 'broker-rental-refresh-', initAuth: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId } });
    const api = createAuthenticatedTestApp({ authentication: 'real' });
    try {
        registerHomeBrokerRoutes(api);
        const account = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const signIn = await db.accountSignIn.create({ data: { accountId: account.id, kind: 'terminal', method: 'approval' } });
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}',
            kind: 'persistent', accessClass: 'restricted', installationId, signInId: signIn.id } });
        const runId = randomUUID();
        const managedId = randomUUID();
        const now = new Date();
        await db.automationRun.create({ data: { id: runId, accountId: account.id, originKind: 'direct', causeKind: null, state: 'running',
            scheduledAt: now, dueAt: now, claimedByMachineId: machineId, leaseExpiresAt: new Date(now.getTime() + 60_000),
            workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: 'opaque', workflowCheckpointEnvelope: 'opaque',
            workflowInvocations: { create: { sequence: 0n, memberOrdinal: 0n, lifecycle: 'cancel_requested', contentEnvelope: 'opaque' } },
        } });
        const { auth } = await import('@/app/auth/auth');
        const token = await auth.createToken(account.id, { restrictedMachine: { v: 1, homeId, machineId, installationId,
            managedEnrollment: { requestId: runId, managedId } } },
        { kind: 'restricted_machine', authority: 'account_automation', signIn: { existing: signIn.id } });
        const digest = randomBytes(32).toString('base64url');
        const request = (bearer = token, target = runId) => api.inject({
            method: 'POST', url: HOME_BROKER_JOBS_PATH_V1, headers: { authorization: `Bearer ${bearer}` },
            payload: { publisher: 'fixture', delivery: { v: 1, homeId, brokerId: 'rental-broker', accountId: account.id,
                entryDigest: digest, permission: { permissionId: randomUUID(), permissionDigest: digest },
                operationId: randomUUID(), run: { runId: target, managedId } } },
        });
        const cancelled = await request();
        expect(cancelled.statusCode, cancelled.body).toBe(403);
        expect(cancelled.json()).toMatchObject({ ok: false, errorCode: 'run_not_found' });

        const otherRun = await request(token, randomUUID());
        expect(otherRun.statusCode, otherRun.body).toBe(403);
        expect(otherRun.json()).toMatchObject({ ok: false, errorCode: 'broker_machine_credential_permission_denied' });

        await db.automationRun.update({ where: { id: runId }, data: { state: 'succeeded' } });
        const ended = await request();
        expect(ended.statusCode, ended.body).toBe(403);
        expect(ended.json()).toMatchObject({ ok: false, errorCode: 'run_not_found' });
        const interactive = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const noRentalAuthority = await request(interactive);
        expect(noRentalAuthority.statusCode, noRentalAuthority.body).toBe(403);
        expect(noRentalAuthority.json()).toMatchObject({ ok: false, errorCode: 'broker_machine_credential_permission_denied' });
    } finally {
        try {
            await api.close();
        } finally {
            await home.close();
        }
    }
});
