import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { recordDriverStatements } from '@/testkit/driverStatements';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { verifyProviderBrokerRouteGrantSignatureV1 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { openTeamCredentialProviderBroker } from './providerBrokerAdmission';
import { writeSessionTeamCredentialBindingsInTx } from './sessionBinding';
import { setTeamCredentialAudienceInTx } from './resourceAudience';

const statements = vi.hoisted(() => [] as string[]);

vi.mock('@/storage/prismaClientConstruction', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/storage/prismaClientConstruction')>();
    return {
        ...actual,
        createDefaultPrismaClient: (...[url, provider, options]: Parameters<typeof actual.createDefaultPrismaClient>) =>
            actual.createDefaultPrismaClient(url, provider, {
                ...options,
                onDriverStatement: recordDriverStatements(({ query }) => statements.push(query)),
            }),
    };
});

function readsFrom(table: string): string[] {
    return statements.filter(sql => new RegExp(`^\\s*SELECT\\b[\\s\\S]*\\bFROM\\s+"(?:public"\\.)?"?${table}"`, 'i').test(sql));
}

const APPLICATION = {
    agentTargetKey: 'agent:happier.agent.codex/codex',
    implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
    endpointTemplateId: 'openai-responses',
    protocol: 'openai-responses' as const,
};

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Provider broker refresh fast-path and revalidation costs (PostgreSQL)', () => {
    let requesterId: string;
    let custodianId: string;
    let teamId: string;
    let workerId: string;
    let brokerId: string;
    let sessionId: string;
    let resourceId: string;
    let requesterTokenEpoch: number;

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable PostgreSQL DB-contract harness');
        }
        vi.stubEnv('HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED', '1');
        initDbPostgres();
        await db.$connect();
        const [requester, custodian, team] = await Promise.all([
            db.account.create({ data: { encryptionMode: 'plain' } }),
            db.account.create({ data: { encryptionMode: 'plain' } }),
            db.team.create({ data: { name: `Broker Refresh Cost ${randomUUID()}` } }),
        ]);
        requesterId = requester.id;
        custodianId = custodian.id;
        requesterTokenEpoch = requester.tokenEpoch;
        teamId = team.id;

        const member = await db.teamMembership.create({ data: { teamId, accountId: requesterId, role: 'member' } });
        await db.teamMembership.create({ data: { teamId, accountId: custodianId, role: 'owner' } });

        workerId = randomUUID();
        brokerId = randomUUID();
        await db.machine.create({
            data: {
                id: workerId,
                accountId: requesterId,
                installationId: randomUUID(),
                active: true,
                metadata: encodePlainMachineStoredContent({
                    host: 'worker', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/test', happyHomeDir: '/home/test/.happier',
                }),
                dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: '1'.repeat(64) } },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        await db.machine.create({
            data: {
                id: brokerId,
                accountId: custodianId,
                metadata: '{}',
                active: true,
                operationProtocolCapabilities: {
                    providerBrokerIngress: { protocolVersions: [1] },
                    irohMachineEndpoint: { protocolVersions: [1], endpointId: '2'.repeat(64) },
                },
                operationProtocolCapabilitiesRevision: 1,
            },
        });

        sessionId = (await db.session.create({
            data: { accountId: requesterId, tag: randomUUID(), metadata: '{}', active: true },
        })).id;
        await expect(inTx(tx => createSessionMachineAccessKeyInTx(tx, {
            accountId: requesterId, machineId: workerId, sessionId, data: '{}',
        }))).resolves.toMatchObject({ ok: true, created: true });

        const resource = await db.teamCredentialResource.create({
            data: {
                teamId,
                custodianAccountId: custodianId,
                displayName: 'Refresh Cost Resource',
                enabled: true,
                disclosureCeiling: 'brokered_only',
                sessionUsePolicy: 'personal_allowed',
                brokerMachineId: brokerId,
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: 'provider_connection',
                    connectionId: 'pg-refresh-conn',
                    connectionSecurityFingerprint: 'connection-security:v1:pg-refresh-conn',
                    credentialSlotId: 'apiKey',
                }),
                memberGrants: { create: { teamMembershipId: member.id, deliveryMode: 'brokered' } },
            },
        });
        resourceId = resource.id;

        await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
            accountId: requesterId,
            sessionId,
            intents: [{
                v: 1,
                slot: { kind: 'provider_model' },
                resourceId,
                expectedResourceRevision: resource.revision,
                deliveryMode: 'brokered',
                teamId,
            }],
            authentication: {
                env: process.env,
                authority: 'present_user',
                authenticationEvidence: [],
                tokenEpoch: requesterTokenEpoch,
            },
        }))).resolves.toEqual({ ok: true });
    });

    afterAll(async () => {
        try {
            if (sessionId) await db.session.deleteMany({ where: { id: sessionId } }).catch(() => {});
            if (teamId) await db.team.delete({ where: { id: teamId } }).catch(() => {});
            await db.machine.deleteMany({ where: { id: { in: [workerId, brokerId].filter(Boolean) } } }).catch(() => {});
            await db.account.deleteMany({ where: { id: { in: [requesterId, custodianId].filter(Boolean) } } }).catch(() => {});
        } finally {
            vi.unstubAllEnvs();
            await shutdownDbClient();
        }
    });

    it('serves an unchanged refresh fast-path in one read-only SQL statement and preserves d1de73d84c3 revalidation when revision moves', async () => {
        const signing = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(43));
        const signingKey = { keyId: 'pg-refresh-home', secretKey: signing.secretKey };
        const verifyRefreshAuthority = (candidate: Parameters<typeof verifyProviderBrokerRouteGrantSignatureV1>[0]['authority']) =>
            verifyProviderBrokerRouteGrantSignatureV1({
                authority: candidate,
                nowMs: 1_000,
                signingCapability: {
                    keyId: 'pg-refresh-home',
                    publicKey: Buffer.from(signing.publicKey).toString('base64url'),
                    expiresAt: null,
                },
            });

        const open = (request: Parameters<typeof openTeamCredentialProviderBroker>[0]['request']) =>
            openTeamCredentialProviderBroker({
                actorAccountId: requesterId,
                authentication: {
                    env: process.env,
                    authority: 'present_user',
                    authenticationEvidence: [],
                    tokenEpoch: requesterTokenEpoch,
                },
                request,
                nowMs: 1_000,
                grantId: randomUUID(),
                signingKey,
                verifyRefreshAuthority,
                readCurrentPresence: async () => ({
                    initiatorPresence: { state: 'known', machineIds: new Set([workerId]) },
                    brokerPresence: { state: 'known', machineIds: new Set([brokerId]) },
                }),
                readProviderProjection: async () => ({
                    status: 'success',
                    agentTargetKey: APPLICATION.agentTargetKey,
                    groups: [{
                        connectionId: 'pg-refresh-conn',
                        providerName: 'CLIProxyAPI',
                        connectionName: 'Work',
                        connectionRole: 'named',
                        connectionDisplayNameMode: 'custom',
                        connectionRevision: 1,
                        sourceAuthority: {
                            provider: { identity: APPLICATION.implementationIdentity, definitionRevision: 1 },
                            connectionSecurityFingerprint: 'connection-security:v1:pg-refresh-conn',
                        },
                        sourceRevision: 'source-revision-1',
                        modelLoadAction: 'available',
                        modelLoadPreflightPolicy: null,
                        authorization: { authorized: true },
                        manualModelPolicy: 'allowed',
                        supportsFreeformModelIds: false,
                        suppressedConnectedServiceIds: [],
                        rows: [{
                            ref: {
                                agentTargetKey: APPLICATION.agentTargetKey,
                                providerConnectionId: 'pg-refresh-conn',
                                modelId: 'model-1',
                            },
                            descriptor: { id: 'model-1', name: 'model-1' },
                            application: APPLICATION,
                            sources: { manual: false, static: true, probe: false },
                            confidence: 'verified_static',
                            compatibility: {
                                result: {
                                    status: 'verified',
                                    selectedProtocol: 'openai-responses',
                                    evidence: { sourceUrls: ['https://example.com/provider'], verifiedAt: '2026-09-10' },
                                },
                                compatibilityFingerprint: 'compatibility:v1:current',
                                confirmed: false,
                            },
                            endpointHealth: 'not_checked',
                            catalog: { stale: false },
                            loadState: 'unknown',
                            visibility: 'visible',
                        }],
                    }],
                }),
            });

        const baseRequest = {
            v: 1 as const,
            resourceId,
            expectedResourceRevision: 0,
            modelId: 'model-1',
            sourceRevision: 'source-revision-1',
            initiatorMachineId: workerId,
            consumer: { kind: 'session' as const, sessionId },
            application: APPLICATION,
        };

        const first = await open(baseRequest);
        expect(first.ok).toBe(true);
        if (!first.ok) throw new Error(`Expected initial open: ${first.reasonCode}`);

        // 1) Unchanged refresh fast-path: must run in 1 read-only SQL statement (no write tx, no separate Machine query).
        statements.length = 0;
        const renewed = await open({ ...baseRequest, refreshAuthority: first.authority });
        expect(renewed.ok).toBe(true);
        if (!renewed.ok) throw new Error(`Expected fast-path refresh: ${renewed.reasonCode}`);
        expect(renewed.target.endpointId).toBe('2'.repeat(64));
        expect(statements.length, `refresh fast-path statements: ${statements.join(' | ')}`).toBe(1);

        // 2) d1de73d84c3 revalidation: advance resource revision while keeping requester entitled.
        await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
            actorAccountId: custodianId,
            input: {
                resourceId,
                expectedRevision: 0,
                allMembersAllowedRoutes: ['brokered'],
                groupGrants: [],
                memberGrants: [],
            },
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
        }))).resolves.toMatchObject({ ok: true });

        statements.length = 0;
        const revalidated = await open({ ...baseRequest, refreshAuthority: renewed.authority });
        expect(revalidated.ok).toBe(true);
        if (!revalidated.ok) throw new Error(`Expected revalidated refresh: ${revalidated.reasonCode}`);
        expect(revalidated.authority.payload.brokerPlacementFingerprint).not.toBe(renewed.authority.payload.brokerPlacementFingerprint);
        // No redundant post-binding TeamCredentialResource SELECT in authorizeTeamCredentialProviderBrokerOpenDurableInTx.
        expect(readsFrom('TeamCredentialResource').length, `revalidation TeamCredentialResource SELECTs: ${readsFrom('TeamCredentialResource').length}`).toBeLessThanOrEqual(3);

        // 3) d1de73d84c3 refusal: remove requester's grant -> must refuse with access_removed.
        await expect(inTx(tx => setTeamCredentialAudienceInTx(tx, {
            actorAccountId: custodianId,
            input: {
                resourceId,
                expectedRevision: 1,
                allMembersAllowedRoutes: null,
                groupGrants: [],
                memberGrants: [],
            },
            authentication: { authenticationAuthority: 'present_user', authenticationEvidence: [] },
        }))).resolves.toMatchObject({ ok: true });

        const refused = await open({ ...baseRequest, refreshAuthority: revalidated.authority });
        expect(refused).toMatchObject({ ok: false, reasonCode: 'access_removed' });
    });
});
