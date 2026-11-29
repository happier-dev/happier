import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ManagedControllerSubmitOutputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readSessionTeamCredentialNativeSelectionInTx } from '@/app/teams/credentials/nativeDeliveryRead';
import { stampSessionTeamCredentialNativeDeliveryInTx, writeSessionTeamCredentialBindingsInTx } from '@/app/teams/credentials/sessionBinding';
import { createNativeSessionTeamCredentialFixture, TEST_AUTHENTICATION } from '@/app/teams/credentials/sessionBinding.testkit';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';

import { resolveMachineSetup } from './machineSetup';
import { storeOpaquePresetLaunch } from './managedRows';
import { registerManagedMachineRoutes } from './managedRoutes';
import { readMachinePresetRecipientCensus } from './machinePresetService';

const homeId = `srv_${'a'.repeat(32)}`;
const extensionHeaders = { 'x-happier-managed-credential-claim-census': '1' };

describe('managed Home qualification cost', () => {
    let close: () => Promise<void>;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', homeId);
        if (process.env.PG_CLUSTER_CONF_ROOT) {
            if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
                throw new Error('Expected the disposable pg_virtualenv database');
            }
            initDbPostgres();
            close = shutdownDbClient;
            await db.$connect();
        } else {
            const harness = await createLightSqliteHarness({ tempDirPrefix: 'managed-home-qualification-',
                initAuth: false, initEncrypt: false });
            close = () => harness.close();
        }
    }, 120_000);

    afterAll(async () => {
        try { await close?.(); }
        finally { vi.unstubAllEnvs(); }
    });

    it('qualifies the exact signed credential claim with one binding-cohort read', async () => {
        const f = await createNativeSessionTeamCredentialFixture();
        const prepare = async (sessionId: string) => {
            const written = await inTx(tx => writeSessionTeamCredentialBindingsInTx(tx, {
                sessionId, accountId: f.creator.id, intents: [f.intent], authentication: TEST_AUTHENTICATION,
            }));
            expect(written).toEqual({ ok: true });
            const prepared = await inTx(tx => stampSessionTeamCredentialNativeDeliveryInTx(tx, {
                sessionId, accountId: f.creator.id, response: f.sourceResponse, authentication: TEST_AUTHENTICATION,
            }));
            if (!prepared.ok) throw new Error(prepared.code);
            return prepared.binding.safeFacet;
        };
        const facet = await prepare(f.session.id);
        const sibling = await db.session.create({ data: { accountId: f.creator.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await prepare(sibling.id);
        const controller = { machineId: f.controller.id, installationId: f.controller.installationId! };
        const target = { homeId, managedId: f.row.id, expectedIntentRevision: f.row.intentRevision, controller };
        const input = { homeId, managedId: f.row.id, sessionId: f.session.id, bindingKey: facet.bindingKey,
            expectedResourceRevision: f.credential.revision, expectedSourceRevision: facet.sourceRevision,
            expectedProviderTicket: facet.providerTicket };
        const actionId = 'machines.managed.credentials.install';
        let signedRequestId = randomUUID();
        const makeBinding = () => ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-root', binding: {
            serverIdentityId: homeId, accountId: f.creator.id, custodianAccountId: f.custodian.id,
            authentication: { kind: 'account', tokenEpoch: f.creator.tokenEpoch }, accountEncryptionMode: 'plain',
            ...controller, actionId, requestId: signedRequestId, target: { kind: 'machine', machineId: controller.machineId },
            requestEnvelopeDigest: 'a'.repeat(43), managedAdmission: { actionId, input },
        } }).binding;
        const app = createAuthenticatedTestApp();
        // The fixture replaces the signed HTTP verifier. The signed ingress itself has a separate composed suite.
        app.addHook('preHandler', async (request: FastifyRequest) => {
            request.externalActionExecutionAuthorized = true;
            request.externalActionExecutionMachineId = controller.machineId;
            request.externalActionExecutionCustodianAccountId = f.custodian.id;
            request.externalActionExecutionRequestId = signedRequestId;
            request.externalActionEffectActionId = actionId;
            request.externalActionExecutionAuthorizationBinding = makeBinding();
        });
        registerManagedMachineRoutes(app);
        await app.ready();
        const call = (path: 'context' | 'report', payload: object, accountId = f.creator.id, negotiate = true) =>
            app.inject({ method: 'POST', url: `/v1/machines/managed/controller/${path}`, payload,
                headers: { 'x-test-user-id': accountId, ...(negotiate ? extensionHeaders : {}) } });
        const submitBody = { ...target, requestId: f.row.admittedActionRequestId, credentialDelivery: { request: input, phase: 'submitted' } };
        const submission = () => inTx(tx => readSessionTeamCredentialNativeSelectionInTx(tx, { sessionId: f.session.id }));
        try {
            const wrongActor = await call('report', submitBody, f.stranger.id);
            expect(wrongActor.statusCode, wrongActor.body).toBe(409);
            expect(wrongActor.json()).not.toHaveProperty('qualifiedContext');
            const wrongHome = await call('report', { ...submitBody, homeId: `srv_${'b'.repeat(32)}` });
            expect(wrongHome.statusCode, wrongHome.body).toBe(403);
            const stale = await call('report', { ...submitBody, expectedIntentRevision: target.expectedIntentRevision + 1 });
            expect(stale.json()).toMatchObject({ code: 'intent_changed' });
            expect((await submission())).toMatchObject({ ok: true, binding: { installation: 'prepared' } });
            expect((await submission())).not.toHaveProperty('binding.submission');

            // A retained sibling from another Account makes the full census private.
            // The exact target itself remains valid, so checking only it would claim.
            await db.session.update({ where: { id: sibling.id }, data: { accountId: f.stranger.id } });
            const refused = await call('report', submitBody);
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toEqual({ code: 'credential_unavailable' });
            expect((await submission())).not.toHaveProperty('binding.submission');
            await db.session.update({ where: { id: sibling.id }, data: { accountId: f.creator.id } });

            const contextBody = { ...target, includeNativeCredentialBindings: true };
            let cohorts = 0;
            const stop = observePrismaRequests(db, { before: ({ model, action }) => {
                if (model === 'SessionTeamCredentialBinding' && action === 'findMany') cohorts++;
            } });
            try {
                const correlation = await call('context', contextBody);
                expect(correlation.statusCode, correlation.body).toBe(200);
                const submitted = await call('report', submitBody);
                expect(submitted.statusCode, submitted.body).toBe(200);
                if (!submitted.json().qualifiedContext) expect((await call('context', contextBody, f.creator.id, false)).statusCode).toBe(200);
                expect(cohorts).toBe(1);
                expect(correlation.json()).toEqual({ requestId: submitBody.requestId });
                expect(submitted.json()).toMatchObject({ submitted: true, qualifiedContext: {
                    requestId: submitBody.requestId, nativeCredentialBindings: [{ safeFacet: facet }],
                    nativeCredentialDesiredBindingKeys: [facet.bindingKey],
                } });
            } finally { stop(); }
            expect(await submission()).toMatchObject({ ok: true, binding: { submission: { requestId: signedRequestId } } });
            const replay = (await call('report', submitBody)).json();
            expect(replay).toMatchObject({ submitted: false });
            expect(replay).not.toHaveProperty('qualifiedContext');
            const completion = await call('report', { ...submitBody, credentialDelivery: {
                request: input, result: { kind: 'refused', code: 'provider_unavailable' },
            } }, f.creator.id, false);
            expect(completion.statusCode, completion.body).toBe(200);
            signedRequestId = randomUUID();
            const legacy = await call('report', submitBody, f.creator.id, false);
            expect(legacy.statusCode, legacy.body).toBe(200);
            expect(ManagedControllerSubmitOutputV1Schema.parse(legacy.json()).submitted).toBe(true);
        } finally { await app.close(); }
    });

    it('resolves ordered opaque Setup sources through one Preset set read and zero history aggregates', async () => {
        const actor = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Setup source Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: actor.id, role: 'owner' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: actor.id,
            metadata: '{}', installationId: randomUUID(), active: true } });
        const ids = Array.from({ length: 4 }, () => randomUUID());
        const owners = [{ kind: 'account', accountId: actor.id }, { kind: 'team', teamId: team.id }] as const;
        const censuses = await Promise.all(owners.map(owner => readMachinePresetRecipientCensus({
            accountId: actor.id, input: { homeId, owner },
        })));
        const sealed = ids.map((presetId, index) => {
            const census = censuses[index === 0 ? 0 : 1];
            if (census?.kind !== 'ready') throw new Error('Expected E2EE fixture recipient census');
            return sealManagedMachinePresetContentV1({ presetId, mode: 'e2ee',
            content: { v: 1, name: 'Private source', setup: { scripts: [{ body: 'echo opaque' }] } },
                recipientCensus: census.recipients, randomBytes: tweetnacl.randomBytes });
        });
        await db.managedMachinePreset.createMany({ data: ids.map((id, index) => ({
            id, homeId, name: '', ...(index === 0 ? { custodianAccountId: actor.id } : { teamId: team.id }),
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: sealed[index]!.content,
                recipients: [...sealed[index]!.recipients] }),
        })) });
        const selections = ids.map(presetId => ({ kind: 'accountPresetOpaque' as const, presetId, presetRevision: 0,
            contentEncryptionMode: 'e2ee' as const }));
        const resolve = (sources = [...selections].reverse()) => resolveMachineSetup({ actorAccountId: actor.id,
            custodianAccountId: actor.id, input: { homeId, machineId: machine.id, sources: [...sources, { kind: 'direct', setup: {} }] } });
        const reads: string[] = [];
        const stop = observePrismaRequests(db, { before: ({ model, action }) => {
            if (model === 'ManagedMachinePreset' || model === 'ManagedMachine' && action === 'groupBy') reads.push(`${model}.${action}`);
        } });
        try {
            const result = await resolve();
            expect(result).toMatchObject({ sources: [
                ...[...ids].reverse().map(presetId => ({ kind: 'accountPresetOpaque', presetId,
                    presetContent: { content: { t: 'encrypted' }, recipientEnvelope: expect.any(Object) } })),
                { kind: 'direct', setup: {} },
            ] });
            expect(reads).toEqual(['ManagedMachinePreset.findMany']);
        } finally { stop(); }
        await db.managedMachinePreset.update({ where: { id: ids[0] }, data: { custodianAccountId: outsider.id } });
        await db.team.update({ where: { id: team.id }, data: { archivedAt: new Date() } });
        await expect(resolve([selections[0]!, selections[1]!])).rejects.toMatchObject({ code: 'preset_not_found' });
        await expect(resolve([selections[1]!, selections[0]!])).rejects.toMatchObject({ code: 'preset_archived' });
        await expect(resolve([{ ...selections[1]!, presetRevision: 1 }, selections[0]!])).rejects.toMatchObject({ code: 'request_conflict' });
    });

    it('keeps all Setup sources across the portable SQL bind boundary', async () => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: actor.id,
            metadata: '{}', installationId: randomUUID(), active: true } });
        const ids = Array.from({ length: 1000 }, () => randomUUID());
        const launch = storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
            content: { t: 'plain', v: { v: 1, name: 'Setup source', setup: { scripts: [{ body: 'echo ready' }] } } } });
        await db.managedMachinePreset.createMany({ data: ids.map(id => ({
            id, homeId, name: '', custodianAccountId: actor.id, launch,
        })) });
        const reads: string[] = [];
        const stop = observePrismaRequests(db, { before: ({ model, action }) => {
            if (model === 'ManagedMachinePreset' || model === 'ManagedMachine' && action === 'groupBy') reads.push(`${model}.${action}`);
        } });
        try {
            const result = await resolveMachineSetup({ actorAccountId: actor.id, custodianAccountId: actor.id,
                input: { homeId, machineId: machine.id, sources: [...ids.map(presetId => ({
                    kind: 'accountPresetOpaque' as const, presetId, presetRevision: 0, contentEncryptionMode: 'plain' as const,
                })), { kind: 'direct', setup: {} }] } });
            expect('sources' in result && result.sources.flatMap(source =>
                source.kind === 'accountPresetOpaque' ? [source.presetId] : [])).toEqual(ids);
            expect(reads).toEqual(['ManagedMachinePreset.findMany', 'ManagedMachinePreset.findMany']);
        } finally { stop(); }
    });
});
