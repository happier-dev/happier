import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { routeGrantKeyFixture } from '@/app/machines/peer/mediation/routeGrantKey.testkit';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { PROVIDER_BROKER_ROUTE_AUDIENCE_V1, ProviderBrokerModelRouteGrantPayloadV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';

import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { setEligibleMachineAccessGrantInTx as setMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { signProviderBrokerRouteGrantV1, verifyProviderBrokerRouteGrantSignatureV1 } from '@/app/machines/peer/mediation/signProviderBrokerRouteGrantV1';
import { authorizeTeamCredentialProviderModelCatalog, openTeamCredentialProviderBroker } from './providerBrokerAdmission';
import { writeSessionTeamCredentialBindingsInTx } from './sessionBinding';
import { createPlannedSessionTeamCredentialFixture, TEST_AUTHENTICATION } from './sessionBinding.testkit';
import { resolveTeamCredentialBrokerJobFingerprint, resolveTeamCredentialBrokerPlacementFingerprint } from './brokerPlacementResolver';
import { openAccountConnectionProviderBroker } from '@/app/providers/providerBrokerAdmission';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import { revokeMachineInTx } from '@/app/machines/machineMutations';

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== 'postgres')('Granted broker initiator (PostgreSQL)', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable PostgreSQL DB-contract harness');
        }
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => { await shutdownDbClient(); });

    it('replaces only the cutover Session witness set and validates before deleting on PostgreSQL', async () => {
        vi.stubEnv('HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED', '1');
        const fixture = await createPlannedSessionTeamCredentialFixture('personal_allowed');
        const session = await db.session.create({ data: { accountId: fixture.creator.id, tag: randomUUID(), metadata: '{}' } });
        const other = await db.session.create({ data: { accountId: fixture.creator.id, tag: randomUUID(), metadata: '{}' } });
        const intent = { v: 1, slot: { kind: 'provider_model' }, resourceId: fixture.resource.id,
            expectedResourceRevision: fixture.resource.revision, deliveryMode: 'brokered' } as const;
        try {
            for (const sessionId of [session.id, other.id]) {
                await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
                    sessionId, accountId: fixture.creator.id, authentication: TEST_AUTHENTICATION, intents: [intent],
                }))).resolves.toEqual({ ok: true });
            }
            const replace = (intents: unknown) => inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
                sessionId: session.id, accountId: fixture.creator.id, authentication: TEST_AUTHENTICATION,
                replaceExisting: true, intents,
            }));
            expect(await replace([{ ...intent, expectedResourceRevision: fixture.resource.revision + 1 }])).toMatchObject({ ok: false });
            await expect(db.sessionTeamCredentialBinding.count({ where: { sessionId: session.id } })).resolves.toBe(1);
            await expect(replace([])).resolves.toEqual({ ok: true });
            await expect(db.sessionTeamCredentialBinding.count({ where: { sessionId: session.id } })).resolves.toBe(0);
            await expect(db.sessionTeamCredentialBinding.count({ where: { sessionId: other.id } })).resolves.toBe(1);
        } finally {
            await db.session.deleteMany({ where: { id: { in: [session.id, other.id] } } });
            await db.team.delete({ where: { id: fixture.team.id } });
            await db.machine.delete({ where: { id: fixture.broker.id } });
            await db.account.deleteMany({ where: { id: { in: [fixture.creator.id, fixture.custodian.id] } } });
            vi.unstubAllEnvs();
        }
    });

    it('authorizes the foreign endpoint through current Use admission, never opens across a withdrawal, and preserves admitted work after grant revocation', async () => {
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const resourceCustodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: `Granted broker ${randomUUID()}` } });
        try {
            const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: requester.id, role: 'member' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: resourceCustodian.id, role: 'owner' } });
            const worker = await db.machine.create({ data: {
                id: randomUUID(), accountId: custodian.id, installationId: randomUUID(), active: true,
                metadata: encodePlainMachineStoredContent({ host: 'worker', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: '1'.repeat(64) } },
                operationProtocolCapabilitiesRevision: 1,
            } });
            const broker = await db.machine.create({ data: {
                id: randomUUID(), accountId: resourceCustodian.id, metadata: '{}', active: true,
                operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] },
                    irohMachineEndpoint: { protocolVersions: [1], endpointId: '2'.repeat(64) } },
                operationProtocolCapabilitiesRevision: 1,
            } });
            await expect(inTx(tx => setMachineAccessGrantInTx(tx, {
                actorAccountId: custodian.id, machineId: worker.id,
                principal: { kind: 'account', accountId: requester.id }, level: 'view',
            }))).resolves.toMatchObject({ kind: 'saved', readiness: 'ready' });
            const session = await db.session.create({ data: { accountId: requester.id, tag: randomUUID(), metadata: '{}', active: true } });
            await expect(inTx(tx => createSessionMachineAccessKeyInTx(tx, {
                accountId: requester.id, machineId: worker.id, sessionId: session.id, data: '{}',
            }))).resolves.toMatchObject({ ok: true, created: true });
            const resource = await db.teamCredentialResource.create({ data: {
                teamId: team.id, custodianAccountId: resourceCustodian.id, displayName: 'Granted broker', enabled: true,
                disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed', brokerMachineId: broker.id,
                sourceBindingJson: JSON.stringify({ v: 1, kind: 'provider_connection', connectionId: 'pg-connection',
                    connectionSecurityFingerprint: 'connection-security:v1:pg-connection', credentialSlotId: 'apiKey' }),
                memberGrants: { create: { teamMembershipId: member.id, deliveryMode: 'brokered' } },
            } });
            await expect(inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
                accountId: requester.id, sessionId: session.id,
                intents: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
                    expectedResourceRevision: resource.revision, deliveryMode: 'brokered', teamId: team.id }],
                authentication: { env: process.env, authority: 'present_user', authenticationEvidence: [], tokenEpoch: requester.tokenEpoch },
            }))).resolves.toEqual({ ok: true });
            const signing = routeGrantKeyFixture(new Uint8Array(32).fill(41));
            const authority = signProviderBrokerRouteGrantV1({ signingKey: { keyId: 'pg-home', secretKey: signing.secretKey }, payload: ProviderBrokerModelRouteGrantPayloadV1Schema.parse({
                v: 1, grantId: randomUUID(), aud: PROVIDER_BROKER_ROUTE_AUDIENCE_V1, issuedAt: 1, expiresAt: 10_000,
                teamId: team.id, resourceId: resource.id, sourceRevision: 'source-revision-1',
                brokerPlacementFingerprint: resolveTeamCredentialBrokerJobFingerprint(
                    resolveTeamCredentialBrokerPlacementFingerprint(resource), resource.revision), initiatorTokenEpoch: requester.tokenEpoch,
                initiator: { accountId: requester.id, machineId: worker.id, endpointId: '1'.repeat(64) },
                target: { custodianAccountId: resourceCustodian.id, machineId: broker.id, endpointId: '2'.repeat(64) },
                consumer: { kind: 'session', sessionId: session.id },
                application: { agentTargetKey: 'agent:happier.agent.codex/codex',
                    implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
                    endpointTemplateId: 'openai-responses', protocol: 'openai-responses' },
            }) });
            const read = () => authorizeTeamCredentialProviderModelCatalog({
                authenticatedBrokerAccountId: resourceCustodian.id, authority, expectedResourceRevision: resource.revision,
                verifyAuthority: candidate => verifyProviderBrokerRouteGrantSignatureV1({ authority: candidate, nowMs: 1,
                    trustRoots: [{ keyId: 'pg-home', publicKey: Buffer.from(signing.publicKey).toString('base64url'), expiresAt: null }] }),
            });
            expect(await read()).toEqual({ ok: true });
            const hub = await db.machine.create({ data: {
                id: randomUUID(), accountId: requester.id, metadata: '{}', active: true,
                operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1, 2] },
                    irohMachineEndpoint: { protocolVersions: [1], endpointId: '3'.repeat(64) } },
                operationProtocolCapabilitiesRevision: 1,
            } });
            const teamOpenInput = {
                actorAccountId: requester.id,
                authentication: { env: process.env, authority: 'present_user' as const,
                    authenticationEvidence: [], tokenEpoch: requester.tokenEpoch },
                request: { v: 1 as const, resourceId: resource.id, expectedResourceRevision: resource.revision,
                    modelId: 'model-1', sourceRevision: 'source-revision-1', initiatorMachineId: worker.id,
                    consumer: { kind: 'session' as const, sessionId: session.id }, application: authority.payload.application },
                nowMs: 1, grantId: randomUUID(), signingKey: { keyId: 'pg-home', secretKey: signing.secretKey },
                verifyRefreshAuthority: (candidate: typeof authority) => verifyProviderBrokerRouteGrantSignatureV1({
                    authority: candidate, nowMs: 1, trustRoots: [{ keyId: 'pg-home',
                        publicKey: Buffer.from(signing.publicKey).toString('base64url'), expiresAt: null }] }),
                readCurrentPresence: async () => ({
                    initiatorPresence: { state: 'partial' as const, machineIds: new Set([worker.id]) },
                    brokerPresence: { state: 'partial' as const, machineIds: new Set([broker.id]) },
                }),
                readProviderProjection: async () => ({
                    status: 'success', agentTargetKey: authority.payload.application.agentTargetKey,
                    groups: [{ connectionId: 'pg-connection', providerName: 'CLIProxyAPI', connectionName: 'Work',
                        connectionRole: 'named', connectionDisplayNameMode: 'custom', connectionRevision: 1,
                        sourceAuthority: { provider: { identity: authority.payload.application.implementationIdentity, definitionRevision: 1 },
                            connectionSecurityFingerprint: 'connection-security:v1:pg-connection' },
                        sourceRevision: 'source-revision-1', modelLoadAction: 'available', modelLoadPreflightPolicy: null,
                        authorization: { authorized: true }, manualModelPolicy: 'allowed', supportsFreeformModelIds: false,
                        suppressedConnectedServiceIds: [], rows: [{
                            ref: { agentTargetKey: authority.payload.application.agentTargetKey,
                                providerConnectionId: 'pg-connection', modelId: 'model-1' },
                            descriptor: { id: 'model-1', name: 'model-1' }, application: authority.payload.application,
                            sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
                            compatibility: { result: { status: 'verified', selectedProtocol: 'openai-responses',
                                evidence: { sourceUrls: ['https://example.com/provider'], verifiedAt: '2026-09-10' } },
                                compatibilityFingerprint: 'compatibility:v1:current', confirmed: false },
                            endpointHealth: 'not_checked', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
                        }] }],
                }),
            };
            const personalOpenInput = {
                homeId: 'pg-home', actorAccountId: requester.id, tokenEpoch: requester.tokenEpoch, nowMs: 1, grantId: randomUUID(),
                signingKey: { keyId: 'pg-home', secretKey: signing.secretKey },
                verifyRefreshAuthority: () => false,
                readCurrentPresence: async () => ({
                    initiatorPresence: { state: 'partial' as const, machineIds: new Set([worker.id]) },
                    targetPresence: { state: 'partial' as const, machineIds: new Set([hub.id]) },
                }),
                resolveExecutionRunCurrentness: async () => ({ ok: true as const, parentSessionId: null, occurrenceId: 'pg-run-occurrence' }),
                request: { v: 2 as const, initiatorMachineId: worker.id, targetMachineId: hub.id,
                    consumer: { kind: 'session' as const, sessionId: session.id }, application: authority.payload.application,
                    source: { kind: 'account_connection' as const, connectionId: ProviderConnectionIdSchema.parse('pg-personal'),
                        expectedConnectionSecurityFingerprint: 'connection-security:v1:pg-personal',
                        expectedManagedRuntimeBindingFingerprint: 'managed-runtime-binding:v1:pg-personal' } },
            };
            // Earlier steps of an open take FOR KEY SHARE, which a withdrawal may pass. The last step takes the
            // serializing lock on every Account involved and checks access again, so the two can't cross there.
            const originalTransaction = db.$transaction;
            const observeSerializingLock = (observer: Readonly<{ before?: () => void; after?: () => Promise<void> }>) =>
                new Proxy(originalTransaction, { apply(target, receiver, args) {
                    const callback: unknown = args[0];
                    if (typeof callback !== 'function') return Reflect.apply(target, receiver, args);
                    const observed = new Proxy(callback, { apply(fn, context, callbackArgs) {
                        const client = new Proxy(callbackArgs[0], { get(native, property) {
                            if (property !== '$queryRawUnsafe') return Reflect.get(native, property, native);
                            return async (...queryArgs: unknown[]) => {
                                const query = queryArgs[0];
                                const serializing = typeof query === 'string' && query.includes('FROM "Account"')
                                    && query.includes('FOR NO KEY UPDATE');
                                if (serializing) observer.before?.();
                                const rows: unknown = await Reflect.apply(native.$queryRawUnsafe, native, queryArgs);
                                if (serializing) await observer.after?.();
                                return rows;
                            };
                        } });
                        return Reflect.apply(fn, context, [client, ...callbackArgs.slice(1)]);
                    } });
                    return Reflect.apply(target, receiver, [observed, ...args.slice(1)]);
                } });
            for (const open of [
                () => openTeamCredentialProviderBroker(teamOpenInput),
                () => openAccountConnectionProviderBroker(personalOpenInput),
            ]) {
                // The open is first: a withdrawal by the computer's owner has to wait until the open is done.
                let withdrawalsHeldBack = 0;
                db.$transaction = observeSerializingLock({ after: async () => {
                    await expect(db.$queryRawUnsafe(
                        'SELECT "id" FROM "Account" WHERE "id" = $1 FOR NO KEY UPDATE NOWAIT', custodian.id,
                    )).rejects.toMatchObject({ code: 'P2010', meta: { driverAdapterError: { cause: { originalCode: '55P03' } } } });
                    withdrawalsHeldBack += 1;
                } });
                try {
                    expect(await open()).toMatchObject({ ok: true });
                } finally {
                    db.$transaction = originalTransaction;
                }
                expect(withdrawalsHeldBack).toBe(1);

                // The withdrawal is first: the open waits for it at its last step, then sees it and is refused.
                const held = Promise.withResolvers<void>();
                const release = Promise.withResolvers<void>();
                const waiting = Promise.withResolvers<void>();
                db.$transaction = observeSerializingLock({ after: async () => { held.resolve(); await release.promise; } });
                const withdrawal = inTx(tx => revokeMachineInTx(tx, { accountId: custodian.id, machineId: worker.id }));
                let opened: ReturnType<typeof open> | undefined;
                try {
                    await Promise.race([held.promise, withdrawal.then(() => { throw new Error('The withdrawal finished without the lock'); })]);
                    db.$transaction = observeSerializingLock({ before: waiting.resolve });
                    opened = open();
                    await Promise.race([waiting.promise, opened.then(() => { throw new Error('The open finished before its last step'); })]);
                    release.resolve();
                    expect(await withdrawal).toMatchObject({ ok: true });
                    const refused = await opened;
                    expect(refused).toMatchObject({ ok: false });
                    expect(refused).not.toHaveProperty('authority');
                } finally {
                    release.resolve();
                    db.$transaction = originalTransaction;
                    await Promise.allSettled([withdrawal, ...(opened ? [opened] : [])]);
                    await db.machine.update({ where: { id: worker.id }, data: { revokedAt: null } });
                    await inTx(tx => createSessionMachineAccessKeyInTx(tx, {
                        accountId: requester.id, machineId: worker.id, sessionId: session.id, data: '{}',
                    }));
                }
            }
            await inTx(tx => removeMachineAccessGrantInTx(tx, {
                actorAccountId: custodian.id, machineId: worker.id,
                principal: { kind: 'account', accountId: requester.id },
            }));
            expect(await read()).toEqual({ ok: true });
            expect(await openTeamCredentialProviderBroker(teamOpenInput)).toMatchObject({ ok: false });
        } finally {
            await db.team.delete({ where: { id: team.id } });
            await db.accessKey.deleteMany({ where: { accountId: requester.id } });
            await db.session.deleteMany({ where: { accountId: requester.id } });
            await db.machine.deleteMany({ where: { accountId: { in: [requester.id, custodian.id, resourceCustodian.id] } } });
            await db.account.deleteMany({ where: { id: { in: [requester.id, custodian.id, resourceCustodian.id] } } });
        }
    });
});
