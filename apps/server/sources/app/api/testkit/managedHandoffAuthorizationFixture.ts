import { vi } from 'vitest';
import {
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
} from '@happier-dev/protocol/actions/externalActionApi';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';

import { auth } from '@/app/auth/auth';
import { installedSessionExternalActionStorage as storage } from './installedSessionExternalActionStorage';
import type { ManagedHandoffSignedRead } from './managedHandoffAuthorizationFixture.d.mts';
import { createAuthenticatedTestApp } from './sqliteFastify';

const destination = { machineId: 'managed-guest', installationId: 'guest-installation' };

vi.mock('../../../storage/db', async importOriginal => {
    const { installedSessionExternalActionStorage } = await import('./installedSessionExternalActionStorage');
    const db = installedSessionExternalActionStorage.db;
    const readMachine = async (input: Parameters<typeof db.machine.findUnique>[0]) => {
        if (input.where.id !== destination.machineId) return db.machine.findUnique(input);
        const source = await db.machine.findUnique({ where: { id: installedSessionExternalActionStorage.state.machineId } });
        return source && { ...source, id: destination.machineId, installationId: destination.installationId };
    };
    const machine = {
        ...db.machine,
        findUnique: readMachine,
        findFirst: readMachine,
        findMany: async (input: Parameters<typeof db.machine.findMany>[0]) => {
            const rows = await db.machine.findMany(input);
            if (!input.where.id.in.includes(destination.machineId)) return rows;
            const guest = await readMachine({ where: { id: destination.machineId } });
            return guest ? [...rows, guest] : rows;
        },
    };
    return { ...await importOriginal<typeof import('../../../storage/db')>(), db: { ...db, machine } };
});

/** Run a composed handoff against the real Home issuer and HTTP authentication. */
export const withManagedHandoffAuthorizationServerFixture:
    typeof import('./managedHandoffAuthorizationFixture.d.mts').withManagedHandoffAuthorizationServerFixture = async (
        { actionId, requestId, installationMlDsa65PublicKey, createSessionRecord },
        run,
    ) => {
    storage.state.publicKey = installationMlDsa65PublicKey;
    await auth.init();
    const { accountId, homeId, machineId, installationId, sessionId } = storage.state;
    const target = { kind: 'machine' as const, machineId };
    const token = await auth.createToken(accountId, undefined, {
        signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
    });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    app.decorate('resolveCurrentSessionMachine', async () => machineId);
    const signedReads: ManagedHandoffSignedRead[] = [];
    const managedId = 'retained-guest';
    app.get<{ Params: { id: string } }>('/v1/machines/:id', {
        preHandler: app.authenticate,
        onSend: async (request, reply, payload) => {
            if (request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]) {
                const response = typeof payload === 'string' ? JSON.parse(payload) : null;
                signedReads.push({
                    machineId: request.params.id,
                    effect: request.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER],
                    status: reply.statusCode,
                    refusal: response?.authorizationRefusal ?? null,
                });
            }
            return payload;
        },
    }, async (request, reply) => {
        const id = request.params.id;
        if (id !== machineId && id !== destination.machineId) return reply.code(404).send();
        return { machine: { id, kind: 'persistent', active: true,
            installationId: id === machineId ? installationId : destination.installationId,
            revokedAt: null, replacedByMachineId: null,
            managedMachineRef: id === destination.machineId ? { homeId, managedId } : null,
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, storageMode: 'plain',
            metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 } };
    });
    app.get('/v1/account/encryption/currentness', { preHandler: app.authenticate }, async () => ({
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
        updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    }));
    app.get('/v2/sessions/:id', { preHandler: app.authenticate }, async () => ({
        session: createSessionRecord({ sessionId, machineId }),
    }));
    const features = { features: {}, capabilities: {
        encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' },
    } };
    app.get('/v1/features', async () => features);
    app.get('/v1/features/authenticated', { preHandler: app.authenticate }, async () => features);
    try {
        const serverHttpBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
        const envelope = await auth.mintExternalActionExecutionAuthorization({
            accountId, actionId, serverIdentityId: homeId, machineId, target, requestId,
            authentication: { kind: 'account', tokenEpoch: storage.account.tokenEpoch },
            requestEnvelopeDigest: 'a'.repeat(43),
            handoffAdmission: { sessionId, sourceMachineId: machineId, sourceInstallationId: installationId,
                targetMachineId: destination.machineId, targetInstallationId: destination.installationId },
        });
        await run({ accountId, homeId, machineId, installationId, sessionId, target, destination, managedId,
            envelope, token, serverHttpBaseUrl, signedReads });
    } finally {
        await app.close();
    }
};
