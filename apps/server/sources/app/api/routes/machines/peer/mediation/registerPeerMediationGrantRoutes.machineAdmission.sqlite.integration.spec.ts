import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { auth } from '@/app/auth/auth';
import { FEATURE_ENV_KEYS } from '@/app/features/catalog/featureEnvSchema';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRouteTestBuilder } from '../../../../testkit/routeTestBuilder';
import { registerPeerMediationGrantRoutes } from './registerPeerMediationGrantRoutes';

describe('Peer grant current Machine admission (real SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-peer-machine-admission-', initAuth: true });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it.each(['direct-v1', 'iroh-v2', 'tcp-relay', 'voice-relay', 'live-stream'] as const)(
        'requires current Machine reach before issuing a %s grant', async flow => {
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            const machineToken = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
            const signInId = (await auth.verifyToken(machineToken))?.signIn?.id;
            if (!signInId) throw new Error('Missing test Machine sign-in');
            const [caller, peer] = await Promise.all(['a', 'b'].map(endpoint => db.machine.create({ data: {
                id: randomUUID(), accountId: account.id, active: true, installationId: randomUUID(),
                ...(endpoint === 'a' ? { signInId, driveReach: { kind: 'own_machine' } } : {}),
                metadata: encodePlainMachineStoredContent({ host: `peer-${endpoint}` }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: endpoint.repeat(64) } },
            } })));
            if (!caller || !peer) throw new Error('Missing peer Machines');
            const app = createAuthenticatedTestApp({ authentication: 'real' });
            const signing = tweetnacl.sign.keyPair();
            registerPeerMediationGrantRoutes(app, {
                env: {
                    [FEATURE_ENV_KEYS.machinesTransferDirectPeerEnabled]: 'true',
                    [FEATURE_ENV_KEYS.machinesTunnelDirectPeerEnabled]: 'true',
                    [FEATURE_ENV_KEYS.machinesTunnelServerRoutedEnabled]: 'true',
                    [FEATURE_ENV_KEYS.machinesTunnelAllowedPorts]: '3000',
                    [FEATURE_ENV_KEYS.machinesLiveStreamServerRoutedEnabled]: 'true',
                    [FEATURE_ENV_KEYS.machinesLiveStreamServerRoutedMaxBitrateBps]: '64000',
                    [FEATURE_ENV_KEYS.machinesLiveStreamServerRoutedMaxFramesPerSecond]: '12',
                    [FEATURE_ENV_KEYS.machinesLiveStreamServerRoutedMaxFrameBytes]: '32000',
                    [FEATURE_ENV_KEYS.machinesLiveStreamServerRoutedMaxDurationMs]: '60000',
                    [FEATURE_ENV_KEYS.machinesLiveStreamServerRoutedMaxTotalBytes]: '128000',
                    [FEATURE_ENV_KEYS.machinesLiveStreamServerRoutedMaxConcurrentStreamsPerAccount]: '2',
                    [FEATURE_ENV_KEYS.machinesLiveStreamServerRoutedMaxConcurrentStreamsPerSocket]: '1',
                    [FEATURE_ENV_KEYS.machinesLiveStreamServerRoutedMaxConcurrentStreamsPerMachine]: '1',
                    [FEATURE_ENV_KEYS.peerMediationRouteGrantSigningKeyId]: 'machine-reach',
                    [FEATURE_ENV_KEYS.peerMediationRouteGrantSigningPrivateKey]: Buffer.from(signing.secretKey).toString('base64url'),
                },
                // The socket adapter is external to this HTTP admission test.
                verifyViewerSocketOwnership: async ({ accountId, socketId }) => accountId === account.id && socketId === 'peer-relay',
            });
            const relay = { v: 2, machineId: peer.id, routeKind: 'server_relay', relaySocketId: 'peer-relay',
                destination: { host: '127.0.0.1', port: 3000 }, ttlMs: 60_000 };
            const tunnel = { kind: 'tcp_tunnel', tunnelId: randomUUID(), allowedPorts: [3000] };
            const requests = {
                'direct-v1': { machineId: peer.id, flowKind: 'bounded_transfer', routeKind: 'loopback_direct',
                    endpointFingerprint: 'loopback', ttlMs: 60_000,
                    scope: { kind: 'bounded_transfer', mode: 'single', transferId: randomUUID(), maxBytes: 1024 } },
                'iroh-v2': { v: 2, kind: 'ephemeral_ed25519', ephemeralPublicKeyBase64Url: Buffer.alloc(32, 3).toString('base64url'),
                    machineId: caller.id, flowKind: 'tcp_tunnel', routeKind: 'iroh_peer', endpointFingerprint: 'a'.repeat(64),
                    ttlMs: 60_000, scope: tunnel, iroh: { operationKind: 'tcp_tunnel',
                        initiator: { kind: 'machine', machineId: peer.id, endpointId: 'b'.repeat(64) },
                        target: { machineId: caller.id, endpointId: 'a'.repeat(64) } } },
                'tcp-relay': { ...relay, flowKind: 'tcp_tunnel', scope: tunnel },
                'voice-relay': { ...relay, flowKind: 'voice_media', scope: { kind: 'voice_media',
                    tunnelId: `voice-media:${peer.id}:request`, applicationKind: 'speech_transcription',
                    applicationAttemptId: 'request', applicationAuthorityDigest: `sha256:${'ab'.repeat(32)}`,
                    maxIdleMs: 30_000, maxDurationMs: 60_000, maxTotalBytes: 64_000 } },
                'live-stream': { machineId: caller.id, targetMachineId: peer.id, flowKind: 'live_stream',
                    routeKind: 'server_relay', ttlMs: 60_000,
                    scope: { kind: 'live_stream', streamId: 'peer-stream', streamFamily: 'screen' } },
            };
            const mint = async (token: string) => {
                const response = await app.inject({ method: 'POST', url: '/v1/machines/peer/mediation/route-grants',
                    headers: { authorization: `Bearer ${token}` }, payload: requests[flow] });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            try {
                expect(await mint(machineToken)).toEqual({ ok: false, reasonCode: 'machine_reach_denied', receipt: 'peer.route_grant.rejected' });
                const person = await auth.createToken(account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
                expect(await mint(person)).toMatchObject({ ok: true });
                await db.machine.update({ where: { id: caller.id }, data: { driveReach: { kind: 'any' } } });
                expect(await mint(machineToken)).toMatchObject({ ok: true });

                await db.machine.update({ where: { id: caller.id }, data: { accessClass: 'restricted' } });
                expect(await mint(machineToken)).toMatchObject({ ok: false, reasonCode: 'machine_reach_denied' });
                await db.machine.update({ where: { id: peer.id }, data: { accessClass: 'restricted' } });
                expect(await mint(machineToken)).toMatchObject({ ok: true });
                const installedBearer = await auth.createToken(account.id, {
                    restrictedMachine: { v: 1, homeId: await getOrCreateServerIdentityId(),
                        machineId: caller.id, installationId: caller.installationId! },
                }, { kind: 'restricted_machine', authority: 'account_automation', signIn: { existing: signInId } });
                const refused = await app.inject({ method: 'POST', url: '/v1/machines/peer/mediation/route-grants',
                    headers: { authorization: `Bearer ${installedBearer}` }, payload: requests[flow] });
                expect(refused.statusCode, refused.body).toBe(403);
                expect(refused.json()).toEqual({ error: 'present_user_required' });
            } finally {
                await app.close();
            }
        },
    );

    it.each(['account', 'team'] as const)('issues export TCP grants as the real %s requester and refuses access loss on either Machine', async (sharing) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machines = await Promise.all(['a', 'b'].map(endpoint => db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, active: true, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'export-host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/peer', happyHomeDir: '/home/peer/.happier' }),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: {
                irohMachineEndpoint: { protocolVersions: [1], endpointId: endpoint.repeat(64) },
            },
        } })));
        const source = machines[0]!;
        const target = machines[1]!;
        const team = await db.team.create({ data: { name: 'Export users' } });
        const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: actor.id, role: 'member' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: guest.id, role: 'guest' } });
        if (sharing === 'team') await db.machineGrant.createMany({ data: machines.map(machine => ({ principalKind: 'team',
            machineId: machine.id, teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id,
        })) });
        else await db.machineGrant.createMany({ data: machines.map(machine => ({ principalKind: 'account',
            machineId: machine.id, accountId: actor.id, accessLevel: 'view', createdByAccountId: owner.id,
        })) });
        const key = tweetnacl.sign.keyPair();
        const route = createRouteTestBuilder({ method: 'POST', path: '/v1/machines/peer/mediation/route-grants',
            registerRoutes: app => registerPeerMediationGrantRoutes(app, { env: {
                HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: 'export-admission',
                HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY: Buffer.from(key.secretKey).toString('base64url'),
            } }),
        });
        const body = { v: 2, kind: 'ephemeral_ed25519', ephemeralPublicKeyBase64Url: Buffer.from(new Uint8Array(32).fill(11)).toString('base64url'),
            machineId: target.id, flowKind: 'tcp_tunnel', routeKind: 'iroh_peer', endpointFingerprint: 'b'.repeat(64), ttlMs: 60_000,
            iroh: { operationKind: 'tcp_tunnel', initiator: { kind: 'machine', machineId: source.id, endpointId: 'a'.repeat(64) },
                target: { machineId: target.id, endpointId: 'b'.repeat(64) } },
            scope: { kind: 'tcp_tunnel', tunnelId: randomUUID(), allowedPorts: [5432], serviceExport: {
                commitment: `sha256:${'a'.repeat(64)}`,
            } } };
        const issue = async (userId: string) => (await route.invoke({ userId, body })).response;
        expect(await issue(actor.id)).toMatchObject({ ok: true, grant: { payload: { accountId: actor.id, machineId: target.id } } });
        expect(await issue(outsider.id)).toMatchObject({ ok: false, reasonCode: 'access_denied' });
        // docs/teams.md Guest: only direct Account or explicit Group grants authorize a guest.
        expect(await issue(guest.id)).toMatchObject({ ok: false, reasonCode: 'access_denied' });
        await db.machineGrant.createMany({ data: machines.map(machine => ({ principalKind: 'account',
            machineId: machine.id, accountId: guest.id, accessLevel: 'view', createdByAccountId: owner.id,
        })) });
        expect(await issue(guest.id)).toMatchObject({ ok: true, grant: { payload: { accountId: guest.id } } });
        // Access to A alone cannot authorize a target B export.
        if (sharing === 'team') {
            await db.machineGrant.deleteMany({ where: { principalKind: 'team', machineId: target.id, teamId: team.id } });
            expect(await issue(actor.id)).toMatchObject({ ok: false, reasonCode: 'access_denied' });
            await db.machineGrant.create({ data: { principalKind: 'team', machineId: target.id, teamId: team.id,
                accessLevel: 'view', createdByAccountId: owner.id } });
        } else {
            await db.machineGrant.deleteMany({ where: { principalKind: 'account', machineId: target.id, accountId: actor.id } });
            expect(await issue(actor.id)).toMatchObject({ ok: false, reasonCode: 'access_denied' });
            await db.machineGrant.create({ data: { principalKind: 'account', machineId: target.id, accountId: actor.id,
                accessLevel: 'view', createdByAccountId: owner.id } });
        }
        expect(await issue(actor.id)).toMatchObject({ ok: true, grant: { payload: { accountId: actor.id } } });
        if (sharing === 'team') await db.teamMembership.delete({ where: { id: member.id } });
        else await db.machineGrant.deleteMany({ where: { principalKind: 'account', machineId: source.id, accountId: actor.id } });
        expect(await issue(actor.id)).toMatchObject({ ok: false, reasonCode: 'access_denied' });
        expect(await db.machine.findUnique({ where: { id: target.id } })).toEqual(target);
        const { serviceExport: _export, ...genericScope } = body.scope;
        expect((await route.invoke({ userId: guest.id, body: { ...body, scope: genericScope } })).response)
            .toMatchObject({ ok: false, reasonCode: 'route_unavailable' });
    });

    it.each(['machine_rpc', 'bounded_transfer'] as const)('keeps an admitted shared %s target server-required and rejects the next request after revoke', async (flowKind) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, metadata: encodePlainMachineStoredContent({
                host: 'peer-host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/peer', happyHomeDir: '/home/peer/.happier',
            }),
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            active: true, installationId: randomUUID(),
        } });
        await db.machineGrant.create({ data: { principalKind: 'account',
            machineId: machine.id, accountId: actor.id, accessLevel: 'view', createdByAccountId: owner.id,
        } });
        const key = tweetnacl.sign.keyPair();
        const route = createRouteTestBuilder({
            method: 'POST', path: '/v1/machines/peer/mediation/route-grants',
            registerRoutes: (app) => registerPeerMediationGrantRoutes(app, { env: {
                HAPPIER_FEATURE_MACHINES_RPC_DIRECT_PEER__ENABLED: 'true',
                HAPPIER_FEATURE_MACHINES_TRANSFER_DIRECT_PEER__ENABLED: 'true',
                HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID: 'peer-admission',
                HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY: Buffer.from(key.secretKey).toString('base64url'),
            } }),
        });
        const request = {
            userId: actor.id,
            body: { machineId: machine.id, flowKind, routeKind: 'loopback_direct',
                endpointFingerprint: 'current-endpoint', ttlMs: 60_000,
                scope: flowKind === 'machine_rpc'
                    ? { kind: 'machine_rpc', rpcScopeId: randomUUID(), allowedMethods: ['daemon.memory.status'], maxIdleMs: 1000 }
                    : { kind: 'bounded_transfer', mode: 'single', transferId: randomUUID(), maxBytes: 1024 } },
        };
        expect((await route.invoke(request)).response).toMatchObject({ ok: false,
            reasonCode: flowKind === 'machine_rpc' ? 'machine_rpc_method_server_required' : 'route_unavailable' });
        await db.machineGrant.deleteMany({ where: { principalKind: 'account', machineId: machine.id, accountId: actor.id } });
        expect((await route.invoke(request)).response).toMatchObject({ ok: false, reasonCode: 'access_denied' });
    });
});
