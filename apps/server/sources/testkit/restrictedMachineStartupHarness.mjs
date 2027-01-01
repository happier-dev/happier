import { randomUUID } from 'node:crypto';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { startSocket } from '@/app/api/socket';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { stopLocalMachinePresenceTimeout } from '@/app/presence/timeout';
import { db } from '@/storage/db';

import { createLightSqliteHarness } from './lightSqliteHarness.ts';

async function startRestrictedMachineHome(homeId) {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'restricted-machine-startup-',
        initAuth: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
    });
    try {
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        featuresRoutes(app);
        machinesRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerSessionListingRoutes(app);
        const closeSocket = startSocket(app);
        async function closeApp() {
            try {
                await closeSocket();
                await stopLocalMachinePresenceTimeout();
            } finally {
                await app.close();
            }
        }
        try {
            const origin = await app.listen({ port: 0, host: '127.0.0.1' });
            return {
                origin,
                async createSignIn(installationId) {
                    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'e2ee' } });
                    const signIn = await db.accountSignIn.create({ data: { accountId, kind: 'terminal' } });
                    const scope = { v: 1, homeId, machineId: randomUUID(), installationId };
                    const token = await auth.createToken(accountId, { restrictedMachine: scope }, {
                        signIn: { existing: signIn.id }, kind: 'restricted_machine', authority: 'account_automation',
                    });
                    return { accountId, token, scope, signInId: signIn.id };
                },
                async publishMachine(input) {
                    const { binding, signInId, envelope, metadata, daemonState } = input;
                    await db.machine.create({ data: {
                        id: binding.machineId, accountId: binding.accountId, signInId, accessClass: 'restricted',
                        installationId: binding.installationId,
                        installationMlDsa65PublicKey: Uint8Array.from(decodeBase64(binding.installationMlDsa65Pk, 'base64url')),
                        installationXWingPublicKey: Uint8Array.from(decodeBase64(binding.installationXWingPk, 'base64url')),
                        installationBinding: binding, installationDataEncryptionKey: Uint8Array.from(envelope),
                        metadata, metadataVersion: 1, daemonState, daemonStateVersion: 1,
                    } });
                    const sibling = await db.machine.create({ data: {
                        id: randomUUID(), accountId: binding.accountId, metadata: 'encrypted',
                    } });
                    return sibling.id;
                },
                async publishPlacedSession({ sessionId, binding, envelope, metadata, agentState, placementMachineId, publisherGeneration = 1n }) {
                    const { accountId, machineId, installationId } = binding;
                    await db.session.create({ data: {
                        id: sessionId, accountId, tag: sessionId,
                        encryptionMode: 'e2ee', metadataLayoutVersion: 0,
                        metadata, metadataVersion: 7, agentState, agentStateVersion: 3, seq: 42, publisherGeneration,
                        runtimeMachineTarget: {
                            accountId, sessionId, homeId, machineId: placementMachineId ?? machineId, installationId,
                        },
                    } });
                    if (envelope) {
                        await db.accessKey.create({ data: {
                            accountId, sessionId, machineId, data: 'test-account-grant',
                            machineEnvelope: Uint8Array.from(envelope),
                        } });
                    }
                },
                async close() {
                    try { await closeApp(); } finally { await harness.close(); }
                },
            };
        } catch (error) {
            await closeApp();
            throw error;
        }
    } catch (error) {
        await harness.close();
        throw error;
    }
}

export async function withRestrictedMachineStartupHome(homeId, run) {
    const home = await startRestrictedMachineHome(homeId);
    try { return await run(home); } finally { await home.close(); }
}
