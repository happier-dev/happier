import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';

import { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { sealSavedSecretResourceStoredContentV1, SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { BROKER_JOBS_PATH_V1, BROKER_WITHDRAW_ENTRY_PATH_V1, BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { BrokerDataViewDeliveryResultV1Schema, createBrokerDataViewDeliveryOperandContextV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { HOSTED_DATA_VIEW_PUBLISH_PATH_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { Pool } from 'pg';
import tweetnacl from 'tweetnacl';
import { it, expect, vi } from 'vitest';

import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { registerHostedDataViewRoutes } from '@/app/api/routes/automations/registerHostedDataViewRoutes';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { startGrowthWorker } from '@/app/workers/growthWorker';
import { HOSTED_DATA_VIEW_LIMITS } from '@/app/dataViews/hostedDataViewEffect';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { prepareInstalledBrokerEntry, prepareInstalledBrokerWithdrawal, verifyInstalledBrokerWithdrawalReceipt } from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import { prepareInstalledBrokerPermission, signInstalledBrokerPermissionWithdrawal } from '../../../../../ui/sources/sync/ops/actions/actionBrokerSchedulePermission';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { sealBrokerEntrySecret } from './privateBrokerEntrySecret';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

const postgresBoundary = vi.hoisted(() => ({ port: 0, calls: 0 }));
vi.mock('node:net', async importOriginal => {
    const actual = await importOriginal<typeof import('node:net')>();
    return { ...actual, createConnection: ((...args: [import('node:net').NetConnectOpts]) => {
        const [options] = args;
        if (typeof options === 'object' && 'port' in options && options.host === '127.0.0.1' && options.port === 5432
            && postgresBoundary.port > 0) {
            postgresBoundary.calls += 1;
            return actual.createConnection({ ...options, port: postgresBoundary.port });
        }
        return actual.createConnection(...args);
    }) };
});

it('signs the reviewed report once, sends each due attachment once, and refuses changed or withdrawn work with a constant credential read', async () => {
    const { createConnection } = await vi.importActual<typeof import('node:net')>('node:net');
    const storage = await createBrokerTestDatabase();
    const provider = await createBrokerTestDatabase();
    const cert = await createEphemeralTlsServerFixture();
    const certificates = getCACertificates('default');
    setDefaultCACertificates([...certificates, await readFile(cert.caCertificatePath, 'utf8')]);
    const { secureContext } = cert;
    const setup = new Pool({ connectionString: provider.url });
    try {
        await setup.query('CREATE ROLE replacement LOGIN');
    } finally {
        await setup.end();
    }
    const upstream = new URL(provider.url);
    const target = new URL(upstream);
    target.port = '5432';
    target.searchParams.delete('sslmode');
    // Terminate PostgreSQL's SSLRequest at the test boundary and forward to a real SQL engine.
    const listener = createServer(socket => {
        socket.once('data', request => {
            if (request.length !== 8 || request.readUInt32BE(4) !== 80877103) {
                socket.destroy();
                return;
            }
            socket.write('S');
            const encrypted = new TLSSocket(socket, { isServer: true, secureContext });
            const postgres = createConnection({ host: upstream.hostname, port: Number(upstream.port) });
            encrypted.on('error', () => postgres.destroy());
            postgres.on('error', () => encrypted.destroy());
            encrypted.on('close', () => postgres.destroy());
            postgres.on('close', () => encrypted.destroy());
            encrypted.pipe(postgres).pipe(encrypted);
        });
    });
    await new Promise<void>((ready, reject) => {
        listener.once('error', reject);
        listener.listen(0, '127.0.0.1', ready);
    });
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Expected the PostgreSQL fixture listener');
    postgresBoundary.port = address.port;
    postgresBoundary.calls = 0;
    const home = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, tempDirPrefix: 'broker-data-view-delivery-',
        env: {
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            HAPPIER_FEATURE_PLUGINS__ENABLED: '1',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://broker.example.test',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: randomBytes(32).toString('base64url'),
        } });
    try {
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Expected the Home identity');
        const recovery = randomBytes(32);
        const binding = createSignedAccountContentBinding(undefined, tweetnacl.sign.keyPair.fromSeed(recovery));
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'e2ee', ...binding } });
        await enrollE2eeFixtureAccount(accountId, recovery);
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const authority = { homeId, accountId, isCurrent: () => true,
            credentials: { token, secret: encodeBase64(recovery, 'base64url') } };
        const keyId = 'delivery-key';
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId, publicKey, privateKey };
        const wrappingKey = { keyId, publicKey: encodeBase64(publicKey, 'base64url') };
        const brokerId = 'report-broker';
        const outgoing: string[] = [];
        const outgoingAlerts: string[] = [];
        const replacementBotToken = '123456789:BBBBBBB_123456789012345678901234';
        const reportUsedReplacementBot: boolean[] = [];
        let telegramCalls = 0;
        const proofLifetimeMs = 55_000;
        const broker = await createPrivateDeploymentBroker({
            databaseUrl: storage.url, brokerId, key, proofLifetimeMs,
            submissionTokens: [{ homeId, token: home.envBase.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN! }],
            databaseEnv: { HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST: '{"hostnames":["127.0.0.1"],"cidrs":["127.0.0.0/8"]}' },
            resolveProviderAddresses: async () => ['1.1.1.1'],
            fetchProvider: async (target, init) => {
                telegramCalls += 1;
                const method = new URL(String(target)).pathname.split('/').at(-1);
                if (method === 'getMe') return Response.json({ ok: true, result: {
                    id: 123, is_bot: true, first_name: 'Report', username: 'HappierBot',
                } });
                if (method === 'sendDocument') {
                    const body = await new Response(init?.body).text();
                    expect(body).toMatch(/name="chat_id"\r?\n\r?\n456/);
                    expect(body).toContain('name="document"; filename="');
                    outgoing.push(body);
                    reportUsedReplacementBot.push(new URL(String(target)).pathname.includes(replacementBotToken));
                    return Response.json({ ok: true, result: { message_id: outgoing.length } });
                }
                if (method === 'sendMessage') {
                    const body = await new Response(init?.body).json();
                    expect(String(body.chat_id)).toBe('456');
                    expect(typeof body.text).toBe('string');
                    outgoingAlerts.push(body.text);
                    return Response.json({ ok: true, result: { message_id: outgoingAlerts.length } });
                }
                throw new Error(`Unexpected Telegram effect ${method}`);
            },
        });
        const api = createAuthenticatedTestApp({ authentication: 'real' });
        registerHomeBrokerRoutes(api);
        registerSavedSecretResourceRoutes(api);
        registerAutomationV3Routes(api);
        registerHostedDataViewRoutes(api, home.envBase);
        await api.ready();
        const retainedJobs = new Map<string, unknown>();
        const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
            const url = new URL(String(target));
            expect(url.host).toBe('broker.example.test');
            const response = await broker.app.inject({ method: 'POST', url: url.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
            if (url.pathname === BROKER_JOBS_PATH_V1) {
                const { occurrence } = JSON.parse(String(init?.body));
                if (occurrence) retainedJobs.set(occurrence.permission.permissionId, response.json());
            }
            return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
        });
        const queries = vi.spyOn(Pool.prototype, 'query');
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const post = (url: string, payload: object) => api.inject({
                method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload,
            });
            async function addEntry(purpose: 'data_view_query' | 'telegram_automation_result', secret: string,
                savedSecret = randomUUID(), revision = 1,
            ) {
                const entry = await prepareInstalledBrokerEntry(authority, {
                    brokerId, wrappingKey, entry: { entryId: randomUUID(), entryVersion: 1,
                        authenticationModeId: BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, destination: null, settings: {},
                        ref: { savedSecret, revision, purpose } }, secret,
                });
                if (!entry) throw new Error('Expected the App to seal the saved secret');
                const response = await post(HOME_BROKER_ENTRIES_PATH_V1, entry.enrollment);
                expect(response.statusCode, response.body).toBe(201);
                return { ...entry, savedSecret, purpose };
            }
            const telegramToken = '123456789:AAAAAAA_123456789012345678901234';
            const incumbent = await addEntry('data_view_query', target.href, randomUUID(), 3);
            const otherSecret = await addEntry('data_view_query', target.href, randomUUID(), 4);
            const lowerRevision = await addEntry('data_view_query', target.href, incumbent.savedSecret, 2);
            for (const successor of [otherSecret, lowerRevision]) {
                const withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
                    brokerId, proofLifetimeMs, wrappingKey, entry: incumbent, replacementEntryDigest: successor.entryDigest,
                });
                if (!withdrawal) throw new Error('Expected the App to sign the saved-secret withdrawal');
                const refused = await broker.app.inject({
                    method: 'POST', url: BROKER_WITHDRAW_ENTRY_PATH_V1,
                    headers: { authorization: `Bearer ${home.envBase.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN}` }, payload: withdrawal,
                });
                expect(refused.statusCode, refused.body).toBe(409);
                expect(refused.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                expect((await storage.database.query(
                    'SELECT withdrawn, envelope IS NOT NULL AS live, replaced_by_digest FROM broker_credential_binding WHERE entry_digest = $1',
                    [incumbent.entryDigest],
                )).rows).toEqual([{ withdrawn: false, live: true, replaced_by_digest: null }]);
            }

            const database = await addEntry('data_view_query', target.href);
            const telegram = await addEntry('telegram_automation_result', telegramToken);

            async function changeSavedSecret(entry: Awaited<ReturnType<typeof addEntry>>, currentValue: string, nextValue?: string) {
                const resourceId = entry.savedSecret;
                const resourceDataKey = randomBytes(32);
                const secret = { v: 1 as const, name: 'Report credential', kind: 'token' as const };
                const seal = (value: string, brokerEntry?: Pick<typeof entry, 'signedEntry' | 'entryDigest'>) =>
                    sealSavedSecretResourceStoredContentV1({
                        resourceId, mode: 'e2ee', resourceDataKey, randomBytes,
                        content: { ...secret, value, ...(brokerEntry ? { brokerEntry: {
                            signedEntry: brokerEntry.signedEntry, entryDigest: brokerEntry.entryDigest,
                        } } : {}) },
                    });
                await db.savedSecretResource.create({ data: {
                    id: resourceId, ownerAccountId: accountId, displayName: '', kind: secret.kind, encryptionMode: 'e2ee', revision: 1,
                    storedContent: encodeSensitiveContentForAtRestStorage({
                        contentMode: 'e2ee', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                        content: seal(currentValue, entry), contentSchema: SavedSecretResourceStoredContentV1Schema,
                    }),
                } });
                const successor = nextValue === undefined ? undefined : await addEntry(entry.purpose, nextValue, resourceId, 2);
                const withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
                    brokerId, proofLifetimeMs, wrappingKey, entry, replacementEntryDigest: successor?.entryDigest,
                });
                if (!withdrawal) throw new Error('Expected the App to sign the saved-secret withdrawal');
                const updatePath = SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'];
                const mutation = { resourceId, expectedRevision: 1, kind: secret.kind, brokerWithdrawal: withdrawal };
                if (successor) {
                    const before = relay.mock.calls.length;
                    const mistaken = await post(updatePath, { ...mutation, storedContent: seal(currentValue) });
                    expect(mistaken.statusCode, mistaken.body).toBe(403);
                    expect(mistaken.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                    expect(relay.mock.calls).toHaveLength(before);
                }
                const ended = await post(updatePath, {
                    ...mutation, storedContent: seal(nextValue ?? currentValue, successor),
                });
                expect(ended.statusCode, ended.body).toBe(200);
                expect(ended.json()).toMatchObject({ resourceId, revision: 2 });
                expect(await verifyInstalledBrokerWithdrawalReceipt(authority, withdrawal,
                    ended.json().brokerWithdrawalReceipt)).toBe(true);
                return successor;
            }
            const actionId = HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1;
            async function runDue(automationId: string, scheduledFor: number, expectedState: 'succeeded' | 'failed') {
                vi.setSystemTime(scheduledFor);
                expect(await runAutomationScheduleWorkerPass({ now: new Date(scheduledFor) }))
                    .toMatchObject({ progressed: true, failed: false });
                const worker = startGrowthWorker({ env: home.envBase });
                try {
                    return await vi.waitFor(async () => {
                        const run = await db.automationRun.findFirstOrThrow({
                            where: { automationId, scheduledAt: new Date(scheduledFor) },
                        });
                        expect(run.state, JSON.stringify({
                            due: scheduledFor, errorCode: run.errorCode, brokerReplies: retainedJobs.size,
                            sqlConnections: postgresBoundary.calls, telegramCalls,
                        })).toBe(expectedState);
                        return run;
                    }, { timeout: HOSTED_DATA_VIEW_LIMITS.queryTimeoutMs + 10_000 });
                } finally {
                    await worker.stop();
                }
            }
            async function armDelivery(
                view: { id: string; revision: number },
                automationId: string,
                triggerId: string,
                startsAt: number,
                everyMs: number,
                brokerDelivery: object,
            ) {
                const schedule = { kind: 'interval', everyMs, scheduleExpr: null, timezone: null };
                const viewArtifact = await db.artifact.create({ data: {
                    id: randomUUID(), accountId, kind: 'fixture', bodyVersion: view.revision,
                    header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
                } });
                const published = await post(HOSTED_DATA_VIEW_PUBLISH_PATH_V1, {
                    id: view.id, viewArtifactId: viewArtifact.id, viewRevision: view.revision, source: { kind: 'broker_delivery' },
                });
                expect(published.statusCode, published.body).toBe(200);
                const stored = await post('/v3/automations', {
                    automationId, name: 'Report', enabled: true, assignments: [],
                    cloudDataView: { dataViewId: view.id, revision: view.revision },
                    observationOnly: { kind: 'observationOnly', templateVersion: 1,
                        brokerDelivery },
                    triggers: [{ triggerId, intervalStartsAt: startsAt, trigger: { kind: 'schedule', enabled: true, schedule } }],
                });
                expect(stored.statusCode, stored.body).toBe(200);
                expect(stored.json()).toMatchObject({ triggers: [{ nextRunAt: startsAt }] });
                return stored.json<{ templateVersion: number; triggers: Array<{ revision: number }> }>();
            }
            const everyMs = 15 * 60_000;
            const baseTime = Date.now();
            const credentialReads = () => queries.mock.calls.filter(([statement]) => typeof statement === 'string'
                && statement.includes('pin.entry_digest = ANY')).length;
            for (const { pinCount, change } of [
                { pinCount: 2, change: 'withdraw_bot' },
                { pinCount: 20, change: 'replace_database' },
                { pinCount: 2, change: 'replace_bot' },
                { pinCount: 2, change: 'withdraw_permission' },
            ] as const) {
                vi.setSystemTime(baseTime);
                const reportDatabase = change === 'replace_database' ? await addEntry('data_view_query', target.href) : database;
                const reportTelegram = change === 'withdraw_bot' || change === 'replace_bot'
                    ? await addEntry('telegram_automation_result', telegramToken) : telegram;
                const entries = [reportDatabase, reportTelegram];
                for (let entry = 2; entry < pinCount; entry += 1) {
                    entries.push(await addEntry('data_view_query', target.href));
                }
                const permissionId = randomUUID();
                const startsAt = baseTime + everyMs;
                const view = { id: randomUUID(), revision: 1 };
                const automationId = randomUUID();
                const triggerId = randomUUID();
                const schedule = { kind: 'interval' as const, everyMs, scheduleExpr: null, timezone: null };
                const operand = {
                    view,
                    source: { kind: 'database_query', engine: 'postgresql',
                        savedQuery: { rowId: randomUUID(), ownerAccountId: accountId, revision: 1 },
                        definition: { statement: { sql: 'SELECT 13 AS visitors', parameters: [] },
                            connectionRef: { ownerAccountId: accountId, connectionId: randomUUID() },
                            parameters: [], reportTable: true },
                        entryDigest: reportDatabase.entryDigest },
                    telegram: { entryDigest: reportTelegram.entryDigest, destination: {
                        connection: { v: 1, connectionId: randomUUID(), providerConnectionKey: 'telegram-bot:123',
                            providerConfigVersion: 1, providerConfig: { botUsername: 'HappierBot', canReadAllGroupMessages: false },
                            credentialRef: { service: { pluginId: 'happier.channel.telegram', localId: 'telegram-bot' }, accountId: 'bot:123' } },
                        endpoint: { kind: 'direct', audience: 'direct', id: '456' },
                    } },
                    delivery: { kind: 'digest' },
                };
                async function seal(value: unknown) {
                    return { sealedOperand: await sealBrokerEntrySecret(key, createBrokerDataViewDeliveryOperandContextV1(permissionId, keyId), value) };
                }
                const input = await seal(operand);
                const prepared = await prepareInstalledBrokerPermission(authority, {
                    brokerId, wrappingKey, actionId, input, entries, permissionId, startsAt, endsAt: Number.MAX_SAFE_INTEGER,
                    subject: { kind: 'schedule', automationId, triggerId, triggerRevision: 0, schedule },
                });
                if (!prepared?.withdrawalSeed) throw new Error('Expected the App to sign the reviewed recurring report');
                const enrolled = await post(HOME_BROKER_PERMISSIONS_PATH_V1, prepared.enrollment);
                expect(enrolled.statusCode, enrolled.body).toBe(201);
                const armed = await armDelivery(view, automationId, triggerId, startsAt, everyMs, {
                    brokerId, permission: prepared.ref, input,
                });
                let current = armed;
                let deliveryPin = { brokerId, permission: prepared.ref, input };
                async function reconcileDelivery(enabled: boolean, replacement?: { pin: typeof deliveryPin }) {
                    const response = await api.inject({
                        method: 'PUT', url: `/v3/automations/${automationId}`, headers: { authorization: `Bearer ${token}` },
                        payload: {
                            name: 'Report', description: null, enabled, assignments: [], removedTriggers: [],
                            cloudDataView: { dataViewId: view.id, revision: view.revision },
                            expectedTemplateVersion: current.templateVersion,
                            observationOnly: { kind: 'observationOnly', templateVersion: current.templateVersion + 1,
                                brokerDelivery: replacement?.pin ?? deliveryPin },
                            triggers: [{ kind: 'existing', triggerId, expectedRevision: current.triggers[0]!.revision, enabled,
                                ...(replacement ? { trigger: { kind: 'schedule', schedule, advanceRevision: true } } : {}) }],
                        },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    current = response.json();
                    if (replacement) deliveryPin = replacement.pin;
                    return response.json();
                }
                const occurrence = (scheduledFor: number, jobInput = input) => post(HOME_BROKER_JOBS_PATH_V1, {
                    occurrence: { v: 1, kind: 'schedule', brokerId, homeId, ownerAccountId: accountId, permission: prepared.ref, actionId, scheduledFor },
                    input: jobInput,
                });
                const before = { reads: credentialReads(), sql: postgresBoundary.calls, sends: outgoing.length };
                expect((await occurrence(startsAt)).json()).toMatchObject({ ok: false });
                vi.setSystemTime(startsAt);
                const changedSql = { ...operand, source: { ...operand.source,
                    definition: { ...operand.source.definition, statement: { sql: 'SELECT 99 AS visitors', parameters: [] } } } };
                const changedChat = { ...operand, telegram: { ...operand.telegram, destination: {
                    ...operand.telegram.destination, endpoint: { kind: 'direct', audience: 'direct', id: '999' },
                } } };
                for (const change of [changedSql, changedChat]) {
                    expect((await occurrence(startsAt, await seal(change))).json()).toMatchObject({ ok: false });
                }
                expect({ reads: credentialReads(), sql: postgresBoundary.calls, sends: outgoing.length }).toEqual(before);
                const firstRun = await runDue(automationId, startsAt, 'succeeded');
                expect(firstRun.dataViewResultRowCount).toBe(1);
                const first = retainedJobs.get(permissionId);
                expect(first).toMatchObject({ ok: true, result: { rowCount: 1, deliveryOutcome: 'delivered',
                    projection: { sourceKind: 'database_query', reportSnapshot: { projection: 'displayed' } } } });
                expect(credentialReads() - before.reads).toBe(1);
                expect((await occurrence(startsAt)).json()).toEqual(first);
                expect(postgresBoundary.calls - before.sql).toBe(1);
                expect(outgoing.length - before.sends).toBe(1);
                await runDue(automationId, startsAt + everyMs, 'succeeded');
                expect(outgoing.length - before.sends).toBe(2);
                if (change !== 'withdraw_permission') {
                    const replacement = new URL(target.href);
                    replacement.username = 'replacement';
                    const successor = change === 'replace_database'
                        ? await changeSavedSecret(reportDatabase, target.href, replacement.href)
                        : await changeSavedSecret(reportTelegram, telegramToken, change === 'replace_bot' ? replacementBotToken : undefined);
                    const beforeRefusal = { reads: credentialReads(), sql: postgresBoundary.calls, telegram: telegramCalls };
                    const refused = await runDue(automationId, startsAt + 2 * everyMs, 'failed');
                    expect.soft(refused.errorCode).toBe(change === 'withdraw_bot' ? 'broker_credential_withdrawn' : 'broker_credential_replaced');
                    expect({ reads: credentialReads(), sql: postgresBoundary.calls, telegram: telegramCalls })
                        .toEqual({ ...beforeRefusal, reads: beforeRefusal.reads + 1 });
                    expect((await occurrence(startsAt)).json()).toEqual(first);
                    expect(postgresBoundary.calls).toBe(beforeRefusal.sql);
                    expect(telegramCalls).toBe(beforeRefusal.telegram);

                    if (successor) {
                        // Re-review the existing enabled schedule with the exact replacement pin and the same due phase.
                        const nextPermissionId = randomUUID();
                        const nextOperand = change === 'replace_database'
                            ? { ...operand, source: { ...operand.source, entryDigest: successor.entryDigest } }
                            : { ...operand, telegram: { ...operand.telegram, entryDigest: successor.entryDigest } };
                        const nextInput = { sealedOperand: await sealBrokerEntrySecret(
                            key, createBrokerDataViewDeliveryOperandContextV1(nextPermissionId, keyId), nextOperand,
                        ) };
                        const nextDue = startsAt + 3 * everyMs;
                        const expectedRevision = armed.triggers[0]!.revision;
                        const next = await prepareInstalledBrokerPermission(authority, {
                            brokerId, wrappingKey, actionId, input: nextInput, permissionId: nextPermissionId,
                            entries: entries.map(entry => entry.entryDigest === (change === 'replace_database'
                                ? reportDatabase.entryDigest : reportTelegram.entryDigest) ? successor : entry),
                            startsAt: nextDue, endsAt: Number.MAX_SAFE_INTEGER,
                            replaces: prepared.ref, withdrawsPredecessor: true,
                            subject: { kind: 'schedule', automationId, triggerId, triggerRevision: expectedRevision + 1, schedule },
                        });
                        if (!next) throw new Error('Expected the App to review the replacement');
                        const staged = await post(HOME_BROKER_PERMISSIONS_PATH_V1, next.enrollment);
                        expect(staged.statusCode, staged.body).toBe(201);
                        const revised = await reconcileDelivery(true, {
                            pin: { brokerId, permission: next.ref, input: nextInput },
                        });
                        expect(revised).toMatchObject({ triggers: [{ nextRunAt: nextDue, revision: expectedRevision + 1 }] });
                        const withdrawal = await signInstalledBrokerPermissionWithdrawal({ v: 1, brokerId, homeId,
                            ownerAccountId: accountId, ...prepared.ref }, prepared.withdrawalSeed);
                        if (!withdrawal) throw new Error('Expected the App to withdraw the previous review');
                        expect((await post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal)).statusCode).toBe(200);
                        const beforeRenewed = { sql: postgresBoundary.calls, sends: outgoing.length };
                        expect((await runDue(automationId, nextDue, 'succeeded')).dataViewResultRowCount).toBe(1);
                        expect(postgresBoundary.calls).toBe(beforeRenewed.sql + 1);
                        expect(outgoing).toHaveLength(beforeRenewed.sends + 1);
                        expect(reportUsedReplacementBot.at(-1)).toBe(change === 'replace_bot');
                    }
                    await reconcileDelivery(false);
                    continue;
                }
                const withdrawal = await signInstalledBrokerPermissionWithdrawal({ v: 1, brokerId, homeId,
                    ownerAccountId: accountId, ...prepared.ref }, prepared.withdrawalSeed);
                if (!withdrawal) throw new Error('Expected the app to sign withdrawal');
                expect((await post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal)).statusCode).toBe(200);
                expect((await runDue(automationId, startsAt + 2 * everyMs, 'failed')).errorCode)
                    .toBe('broker_credential_withdrawn');
                expect(outgoing.length - before.sends).toBe(2);
                await reconcileDelivery(false);
            }
            // The provider observes consecutive threshold breaches and a recovery. Only the typed prior observation crosses occurrences.
            vi.setSystemTime(baseTime);
            const hour = 3_600_000;
            const startsAt = (Math.floor(baseTime / hour) + 1) * hour;
            const firstPeriod = new Date(startsAt - hour).toISOString();
            const permissionId = randomUUID();
            const alertOperand = {
                view: { id: randomUUID(), revision: 1 },
                source: { kind: 'database_query', engine: 'postgresql',
                    savedQuery: { rowId: randomUUID(), ownerAccountId: accountId, revision: 1 },
                    definition: { statement: { sql: `SELECT TIMESTAMPTZ '${firstPeriod}' + hours * INTERVAL '1 hour' AS period,
                            CASE WHEN hours IN (0, 1) THEN 13 ELSE 2 END AS amount FROM generate_series(-100, 2) AS hours`,
                        parameters: [] }, connectionRef: { ownerAccountId: accountId, connectionId: randomUUID() },
                        parameters: [], series: { periodColumn: 'period', measureColumn: 'amount', granularity: 'hour' } },
                    entryDigest: database.entryDigest },
                telegram: { entryDigest: telegram.entryDigest, destination: {
                    connection: { v: 1, connectionId: randomUUID(), providerConnectionKey: 'telegram-bot:123',
                        providerConfigVersion: 1, providerConfig: { botUsername: 'HappierBot', canReadAllGroupMessages: false },
                        credentialRef: { service: { pluginId: 'happier.channel.telegram', localId: 'telegram-bot' }, accountId: 'bot:123' } },
                    endpoint: { kind: 'direct', audience: 'direct', id: '456' },
                } },
                delivery: { kind: 'alert', condition: { kind: 'threshold', seasonality: 'none', direction: 'above', threshold: 10,
                    cooldownMs: 2 * hour, series: { kind: 'result', producer: { blockId: 'readSeries', scope: { kind: 'current' } }, path: [] } } },
            };
            const alertInput = { sealedOperand: await sealBrokerEntrySecret(key,
                createBrokerDataViewDeliveryOperandContextV1(permissionId, keyId), alertOperand) };
            const alertAutomationId = randomUUID();
            const alertTriggerId = randomUUID();
            const alertPermission = await prepareInstalledBrokerPermission(authority, {
                brokerId, wrappingKey, actionId, input: alertInput, entries: [database, telegram], permissionId, startsAt,
                endsAt: Number.MAX_SAFE_INTEGER,
                subject: { kind: 'schedule', automationId: alertAutomationId, triggerId: alertTriggerId, triggerRevision: 0,
                    schedule: { kind: 'interval', everyMs: hour, scheduleExpr: null, timezone: null } },
            });
            if (!alertPermission) throw new Error('Expected the App to sign the threshold alert');
            const enrolledAlert = await post(HOME_BROKER_PERMISSIONS_PATH_V1, alertPermission.enrollment);
            expect(enrolledAlert.statusCode, enrolledAlert.body).toBe(201);
            await armDelivery(alertOperand.view, alertAutomationId, alertTriggerId, startsAt, hour, {
                brokerId, permission: alertPermission.ref, input: alertInput,
            });
            async function alertOccurrence(scheduledFor: number) {
                await runDue(alertAutomationId, scheduledFor, 'succeeded');
                const response = retainedJobs.get(permissionId);
                expect(response).toMatchObject({ ok: true, result: expect.any(Object) });
                if (typeof response !== 'object' || !response || !('result' in response)) {
                    throw new Error('Expected the retained alert result');
                }
                return BrokerDataViewDeliveryResultV1Schema.parse(response.result);
            }
            const triggered = await alertOccurrence(startsAt);
            expect(triggered).toMatchObject({ deliveryOutcome: 'delivered', observation: {
                signal: 'active', lastObservedPeriodTo: startsAt, lastDeliveredAt: expect.any(Number),
            } });
            const deliveredAt = triggered.observation?.lastDeliveredAt;
            expect(deliveredAt).toBeGreaterThanOrEqual(startsAt);
            expect(deliveredAt).toBeLessThan(startsAt + hour);
            expect(outgoingAlerts).toHaveLength(1);
            expect(outgoingAlerts[0]).toContain('13');
            const cooled = await alertOccurrence(startsAt + hour);
            expect(cooled).toMatchObject({ deliveryOutcome: 'cooldown', observation: {
                signal: 'active', lastObservedPeriodTo: startsAt + hour, lastDeliveredAt: deliveredAt,
            } });
            expect(outgoingAlerts).toHaveLength(1);
            const recovered = await alertOccurrence(startsAt + 2 * hour);
            expect(recovered).toMatchObject({ deliveryOutcome: 'delivered', observation: {
                signal: 'recovered', lastObservedPeriodTo: startsAt + 2 * hour, lastDeliveredAt: deliveredAt,
            } });
            expect(outgoingAlerts).toHaveLength(2);
            expect(outgoingAlerts[1]).toContain('Back to normal');
        } finally {
            vi.useRealTimers();
            queries.mockRestore();
            relay.mockRestore();
            await api.close();
            await broker.close();
        }
    } finally {
        postgresBoundary.port = 0;
        setDefaultCACertificates(certificates);
        await home.close();
        await new Promise<void>((done, reject) => listener.close(error => error ? reject(error) : done()));
        await cert.cleanup();
        await provider.close();
        await storage.close();
    }
}, 120_000);
