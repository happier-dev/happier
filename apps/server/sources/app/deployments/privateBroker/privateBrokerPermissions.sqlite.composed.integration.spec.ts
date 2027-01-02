import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { z } from 'zod/mini';

import { renderPrismaCompatibleSqliteDatabaseUrl } from '@happier-dev/cli-common/firstPartyRuntime/server';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social';
import { activateAccount } from '@happier-dev/plugins-social/happier-plugin-ui/social-account';
import { scheduledPosts } from '@happier-dev/plugins-social/scheduled-posts';
import { PluginError } from '@happier-dev/plugin-sdk';
import { SOCIAL_SCHEDULED_POST_ACTION_V1, type ActionExecutionOptions, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { WORKFLOW_TRIGGER_LIST_ACTION_ID, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { SocialScheduledPostActionInputSchemasV1 } from '@happier-dev/protocol/growth/socialScheduledPostActionsV1';
import { WorkflowTriggerRunNowRequestV1Schema, WorkflowTriggerUpdateRequestV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import {
    BROKER_BINARY_CONTENT_TYPE_V1, BROKER_JOBS_PATH_V1, BrokerJobSuccessV1Schema, encodeBrokerBinaryHeaderV1, HOME_BROKER_ENTRIES_PATH_V1,
    HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_SOCIAL_MEDIA_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1,
    createBrokerPermissionWithdrawalReceiptSigningInputV1,
    BrokerPermissionWithdrawalReceiptV1Schema, type BrokerScheduledPermissionSubjectV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS } from '@happier-dev/protocol/auth/accountDirectory';
import { readBrokerOAuthAppReturnV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { deriveAccountMlDsa65PublicKey, verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { registerGrowthMediaDeliveryRoute } from '@/app/api/routes/growthMediaDelivery';
import { createGrowthMediaDelivery, type AdmittedGrowthMedia } from '@/app/growth/growthMediaDelivery';
import { claimNextCloudAutomationRun } from '@/app/automations/automationCloudClaimService';
import { reconcileStoppedCloudSocialPublication } from '@/app/automations/automationCloudGrowthUsage';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { startGrowthWorker } from '@/app/workers/growthWorker';
import { subscribeHomeWorkerWake } from '@/app/workers/homeWorkerWake';
import { createHostedGrowthStore, repairScheduledSocialPostReceiptInTx } from '@/app/growth/growthStore';
import { inTx } from '@/storage/inTx';
import type { BrokerPressV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { executeBrokerScheduledSocialIfPinned } from '@/app/workers/hostedScheduledSocialExecution';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db, initDbSqlite, shutdownDbClient } from '@/storage/db';
import { formatUtcUsagePeriod } from '@/app/plans/hostedUsageBucket';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createDesktopSecureStorageBoundary } from '../../../../../ui/sources/dev/testkit/mocks/desktopSecureStorage';
import { prepareInstalledBrokerOAuthEntry, prepareInstalledBrokerPress, prepareInstalledBrokerWithdrawal } from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import {
    prepareInstalledBrokerPermission, signInstalledBrokerPermissionWithdrawal, verifyInstalledBrokerPermissionWithdrawal,
} from '../../../../../ui/sources/sync/ops/actions/actionBrokerSchedulePermission';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { BROKER_SOCIAL_MEDIA_PATH, encodeBrokerSocialMediaRequest } from './privateBrokerSocialMedia';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { submitPrivateBrokerRequestWithStatus } from './submitPrivateBrokerOperation';

const encode = (value: Uint8Array) => encodeBase64(value, 'base64url');

it.each(['e2ee', 'plain'] as const)('publishes the due signed post once and refuses the replaced permission (%s)', async encryptionMode => {
    const submitToken = encode(randomBytes(32));
    const origin = 'https://broker.example.test';
    let historyWritesToReject = 0;
    let rejectedHistoryWrites = 0;
    const onSqliteStatementAttempt = (sql: string) => {
        if (historyWritesToReject && sql.includes('UPDATE') && sql.includes('UserKVStore')) {
            historyWritesToReject--;
            rejectedHistoryWrites++;
            throw new Error('injected_social_history_write_failure');
        }
    };
    const home = await createLightSqliteHarness({
        onSqliteStatementAttempt,
        initAuth: true, initEncrypt: true, tempDirPrefix: 'broker-permission-',
        env: {
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1),
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: origin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
        },
    });
    const native = await import('react-native');
    if (!('Platform' in native) || !native.Platform || typeof native.Platform !== 'object') {
        throw new Error('Expected the App test platform boundary');
    }
    const { Platform } = native;
    const platformDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS');
    if (encryptionMode === 'plain') {
        Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
        vi.stubGlobal('location', new URL('http://tauri.localhost/'));
        vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
    }
    try {
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Expected the Home identity');
        const brokerId = 'private-broker';
        const keyId = 'broker-schedule-key';
        const proofLifetimeMs = 55_000;
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId, publicKey, privateKey };
        const secret = randomBytes(32);
        const pqSigningPublicKey = encryptionMode === 'e2ee'
            ? Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret))) : undefined;
        const { id: accountId } = await db.account.create({ data: { encryptionMode, pqSigningPublicKey, plan: 'pro',
            ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : {}) } });
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Social schedule fixture' });
        if (recipe.workflow.t !== 'plain') throw new Error('Expected a plain Workflow fixture');
        const templateCiphertext = JSON.stringify(encryptionMode === 'e2ee' ? {
            ...recipe,
            workflow: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                kind: 'automation_template_payload', material: { type: 'legacy', secret },
                payload: recipe.workflow.v, randomBytes,
            }) },
        } : recipe);
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
        const authority = { homeId, accountId, encryptionMode, isCurrent: () => true,
            credentials: { token, ...(encryptionMode === 'e2ee' ? { secret: encode(secret) } : {}) } };
        const callbackUrl = new URL('/v1/broker/oauth/callback', origin).href;
        const appCallbackUrl = 'https://app.example.test/oauth/connected-account/callback';

        const brokerDb = await createBrokerTestDatabase();
        try {
            const homeApi = createAuthenticatedTestApp({ authentication: 'real' });
            const mediaApi = createAuthenticatedTestApp({ authentication: 'real' });
            const sends: unknown[] = [];
            const providerMediaReads: Buffer[] = [];
            const uploads: unknown[] = [];
            let providerStatus: 429 | 500 | undefined;
            let rejectContinuationPart = false;
            let xProfileId = 'fixture-user';
            let holdPostNow: (() => Promise<void>) | undefined;
            let lostManualReply: { operationId: string; receipt: unknown } | undefined;
            let holdDueMember: { text: string; send: () => Promise<Response> } | undefined;
            let observeStoppedGroup: ((answer: Promise<Response>, signal?: AbortSignal | null) => Promise<Response>) | undefined;
            let blockNext: (() => Promise<Response>) | undefined;
            let disconnectHome: (() => void) | undefined;
            const disconnectedSettlement = Promise.withResolvers<unknown>();
            const broker = await createPrivateDeploymentBroker({
                databaseUrl: brokerDb.url, key, brokerId, proofLifetimeMs,
                submissionTokens: [{ homeId, token: submitToken }],
                growthMediaEnv: {
                    HAPPIER_GROWTH_MEDIA_MAX_STORED_BYTES: '1048576', HAPPIER_GROWTH_MEDIA_MAX_PLAINTEXT_BYTES: '1048576',
                    HAPPIER_GROWTH_MEDIA_CONCURRENT_BODIES: '1', HAPPIER_GROWTH_MEDIA_REQUESTS_PER_GRANT: '1',
                },
                resolveProviderAddresses: async () => ['1.1.1.1'], oauthCallbackUrl: callbackUrl, oauthAppCallbackUrl: appCallbackUrl,
                fetchProvider: async (target, init) => {
                    const url = String(target);
                    const providerUrl = new URL(url);
                    if (providerUrl.hostname === 'graph.threads.net') {
                        const path = providerUrl.pathname;
                        if (path.endsWith('/access_token')) {
                            return Response.json({ access_token: 'fixture-threads-token', expires_in: 3600 });
                        }
                        if (path.endsWith('/me')) return Response.json({ id: 'fixture-user', username: 'broker-test' });
                        if (path.endsWith('/threads_publishing_limit')) return Response.json({ data: [] });
                        if (path.endsWith('/threads')) {
                            const body = init?.body;
                            const form = new URLSearchParams(body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body));
                            const offered = new URL(form.get('image_url')!);
                            expect(offered.origin).toBe('https://home-media.example');
                            const image = await mediaApi.inject({ method: 'GET', url: offered.pathname + offered.search });
                            expect(image.statusCode, image.body).toBe(200);
                            providerMediaReads.push(image.rawPayload);
                            return Response.json({ id: 'threads-container' });
                        }
                        if (path.endsWith('/threads-container')) return Response.json({ status: 'FINISHED' });
                        if (path.endsWith('/threads_publish')) return Response.json({ id: 'threads-post' });
                        if (path.endsWith('/threads-post')) return Response.json({ permalink: 'https://www.threads.net/t/threads-post' });
                        throw new Error('Unexpected Threads endpoint');
                    }
                    if (url.endsWith('/oauth2/token')) return Response.json({
                        access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_in: 3600,
                    });
                    if (url.endsWith('/users/me')) return Response.json({ data: {
                        id: xProfileId, username: 'broker-test', name: 'Broker Test',
                    } });
                    const body = init?.body;
                    const sent = JSON.parse(body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body));
                    if (url.endsWith('/media/upload')) {
                        uploads.push(sent);
                        return Response.json({ data: { id: 'media-id' } });
                    }
                    expect(url).toMatch(/tweets$/);
                    if (holdPostNow && (sent.text === 'Held Post now' || sent.text === 'Held B through the edits')) await holdPostNow();
                    sends.push(sent);
                    if (disconnectHome && sent.text === 'Second target in flight') disconnectHome();
                    if (blockNext && sent.text === 'Second target in flight') return blockNext();
                    if (holdDueMember && sent.text === holdDueMember.text) return holdDueMember.send();
                    if (rejectContinuationPart && sent.text === 'Unsent reply') return Response.json({}, { status: 429 });
                    if (providerStatus) return Response.json({}, { status: providerStatus });
                    return Response.json({ data: { id: 'published-post' } }, { status: 201 });
                },
            });
            broker.app.addHook('onRequest', (request, reply, done) => {
                if (request.headers['x-test-home-disconnect']) disconnectHome = () => { reply.raw.emit('close'); };
                done();
            });
            broker.app.addHook('onSend', (request, _reply, payload, done) => {
                if (request.headers['x-test-home-disconnect']) disconnectedSettlement.resolve(JSON.parse(String(payload)));
                done();
            });
            let scheduledBroker = broker;
            const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
                const url = new URL(String(target));
                expect(url.origin).toBe(origin);
                const payload = init?.body instanceof ReadableStream
                    ? Buffer.from(await new Response(init.body).arrayBuffer()) : String(init?.body);
                const response = scheduledBroker.app.inject({
                    method: 'POST', url: url.pathname, headers: Object.fromEntries(new Headers(init?.headers)),
                    payload,
                }).then(result => new Response(result.body, { status: result.statusCode }));
                const lost = lostManualReply;
                if (lost && url.pathname === BROKER_JOBS_PATH_V1 && String(payload).includes(lost.operationId)) {
                    const settled = await response;
                    expect(settled.status).toBe(200);
                    lost.receipt = await settled.json();
                    throw new TypeError('Fixture lost the Home reply before the History write');
                }
                return observeStoppedGroup && holdDueMember && String(payload).includes(holdDueMember.text)
                    ? observeStoppedGroup(response, init?.signal) : response;
            });
            try {
                registerHomeBrokerRoutes(homeApi);
                registerAutomationV3Routes(homeApi);
                const fromHome = (url: string, payload: object) => homeApi.inject({
                    method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload,
                });
                const entries = new Map<string, Parameters<typeof prepareInstalledBrokerPermission>[1]['entries'][number]>();
                async function connect(account: string, replaces?: string, provider: 'x' | 'threads' = 'x') {
                    const selected = await prepareInstalledBrokerOAuthEntry(authority, {
                        brokerId, callbackUrl, appCallbackUrl,
                        authorizeOrigin: provider === 'x' ? 'https://x.com' : 'https://www.threads.net',
                        wrappingKey: { keyId, publicKey: encode(publicKey) },
                        entry: {
                            entryId: randomUUID(), entryVersion: 1,
                            ref: { service: { pluginId: SOCIAL_PLUGIN_ID, localId: provider }, accountId: account },
                            authenticationModeId: 'oauth', destination: null, settings: { clientId: 'fixture-client' },
                            ...(replaces === undefined ? {} : { replaces }),
                        },
                        configurationValues: { clientSecret: 'fixture-secret' },
                    });
                    if (!selected) throw new Error('Expected the installed owner to sign the OAuth entry');
                    try {
                        const started = await fromHome(HOME_BROKER_ENTRIES_PATH_V1, selected.enrollment);
                        expect(started.statusCode, started.body).toBe(201);
                        const authorize = await selected.openUrl(started.json());
                        if (!authorize) throw new Error('Expected an authenticated authorization URL');
                        const state = new URL(authorize).searchParams.get('state');
                        if (!state) throw new Error('Expected the App OAuth state');
                        const callback = new URL(callbackUrl);
                        callback.searchParams.set('state', state);
                        callback.searchParams.set('code', 'fixture-code');
                        const returned = await broker.app.inject({ method: 'GET', url: callback.pathname + callback.search });
                        expect(returned.statusCode, returned.body).toBe(303);
                        const completion = readBrokerOAuthAppReturnV1(String(returned.headers.location), appCallbackUrl);
                        if (!completion) throw new Error('Expected the Broker OAuth return proof');
                        const activated = await fromHome(HOME_BROKER_ENTRIES_PATH_V1, {
                            ...selected.signedEntry, returnValue: completion.returnValue,
                        });
                        expect(activated.statusCode, activated.body).toBe(201);
                        const keptCompletion = await selected.readCompletion(activated.json());
                        expect(keptCompletion).toMatchObject({ accountId: provider === 'x' ? xProfileId : 'fixture-user' });
                        if (!keptCompletion) throw new Error('Expected the App to verify completion');
                        const { entryDigest, signedEntry } = selected;
                        const entry = { v: 1 as const, entryDigest, signedEntry, completion: keptCompletion };
                        entries.set(entryDigest, entry);
                        return entry;
                    } finally {
                        selected.close();
                    }
                }
                const first = await connect('connected-x');
                const second = await connect('connected-x-two');
                const third = await connect('connected-x-three');
                const firstEntry = first.entryDigest;
                const secondEntry = second.entryDigest;

                const actionId = formatQualifiedPluginActionId({ pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.publish });
                const input = { parts: [{ text: 'Approved post' }] };
                const issuedAt = Date.now() - 100;
                const scheduledFor = issuedAt + 50;
                const scope = { v: 1 as const, homeId, brokerId };
                const subject = {
                    kind: 'schedule', requester: { accountId, sessionId: null },
                    automationId: randomUUID(), triggerId: AutomationTriggerIdSchema.parse(randomUUID()), triggerRevision: 0,
                    schedule: { kind: 'once', scheduledAt: scheduledFor },
                };
                type PublishInput = { parts: { text: string }[] } | { targets: { entryDigest: string; destination: { accountId: string; service: { pluginId: string; localId: string } }; parts: { text: string; media?: { sha256: string; size: number; type: string; name: string }[] }[] }[] };
                async function enrollment({
                    replaces, signedAt = issuedAt, automationId = subject.automationId, triggerId = subject.triggerId, draft = input, entryDigests = [firstEntry],
                    slot = scheduledFor, triggerRevision = 0, withdrawsPredecessor = Boolean(replaces), schedule = { kind: 'once', scheduledAt: slot },
                }: { replaces?: { permissionId: string; permissionDigest: string }; signedAt?: number; automationId?: string; triggerId?: string;
                    draft?: PublishInput; entryDigests?: string[]; slot?: number; triggerRevision?: number; withdrawsPredecessor?: boolean;
                    schedule?: BrokerScheduledPermissionSubjectV1['schedule'] } = {}) {
                    const clock = vi.spyOn(Date, 'now').mockReturnValue(signedAt);
                    try {
                        const signed = await prepareInstalledBrokerPermission(authority, {
                            brokerId, wrappingKey: { keyId, publicKey: encode(publicKey) },
                            entries: entryDigests.map(digest => {
                                const entry = entries.get(digest);
                                if (!entry) throw new Error('Expected the App to have selected an activated entry');
                                return entry;
                            }),
                            subject: { ...subject, kind: 'schedule', automationId,
                                triggerId: AutomationTriggerIdSchema.parse(triggerId), triggerRevision, schedule },
                            actionId, input: draft, replaces, ...(withdrawsPredecessor ? { withdrawsPredecessor: true } : {}), endsAt: issuedAt + proofLifetimeMs * 3,
                        });
                        if (!signed) throw new Error('Expected the installed owner to sign the permission');
                        const { permission } = signed.enrollment;
                        if (!('endsAt' in permission) || !signed.withdrawalSeed) throw new Error('Expected the schedule permission and withdrawal seed');
                        return { body: { ...signed.enrollment, permission }, ref: signed.ref,
                            withdrawalSeed: signed.withdrawalSeed, receiptPublicKey: signed.receiptPublicKey };
                    } finally {
                        clock.mockRestore();
                    }
                }
                const recurring = await enrollment({
                    schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null },
                });
                const recurringRefusal = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, recurring.body);
                expect.soft(recurringRefusal.statusCode, recurringRefusal.body).toBe(403);
                expect.soft(recurringRefusal.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });

                const brokerNow = Date.now();
                const futureSlot = brokerNow + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS + 10_000;
                const ahead = await enrollment({ signedAt: brokerNow + 2_000, slot: futureSlot });
                const outsideSkew = await enrollment({ signedAt: brokerNow + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS + 1, slot: futureSlot });
                const brokerClock = vi.spyOn(Date, 'now').mockReturnValue(brokerNow);
                try {
                    const accepted = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, ahead.body);
                    expect.soft(accepted.statusCode, accepted.body).toBe(201);
                    const refused = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, outsideSkew.body);
                    expect(refused.statusCode, refused.body).toBe(403);
                } finally {
                    brokerClock.mockRestore();
                }

                const original = await enrollment();
                const enrolled = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, original.body);
                expect(enrolled.statusCode, enrolled.body).toBe(201);
                expect(enrolled.json()).toMatchObject(original.ref);
                const actual = await prepareInstalledBrokerPermission(authority, {
                    brokerId, wrappingKey: { keyId, publicKey: encode(publicKey) }, entries: [first],
                    subject: { ...subject, kind: 'schedule', schedule: { kind: 'once', scheduledAt: issuedAt + proofLifetimeMs } },
                    actionId, input, replaces: original.ref, withdrawsPredecessor: true, endsAt: issuedAt + proofLifetimeMs * 3,
                });
                if (!actual) throw new Error('Expected the installed owner to sign the replacement');
                const replacement = { body: actual.enrollment, ref: actual.ref };
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, replacement.body)).statusCode).toBe(201);
                const { permission: replacementPermission } = actual.enrollment;
                if (!('endsAt' in replacementPermission)) throw new Error('Expected the schedule permission');
                const replacedSchedule = replacementPermission.subject.schedule;
                if (replacedSchedule.kind !== 'once') throw new Error('Expected a one-time publication');
                const replacementSlot = replacedSchedule.scheduledAt;

                const dueJob = (permission: typeof original.ref, body: PublishInput = input,
                    slot = permission === replacement.ref ? replacementSlot : scheduledFor) => ({
                    occurrence: { ...scope, kind: 'schedule', ownerAccountId: accountId, permission, actionId, scheduledFor: slot }, input: body,
                });
                const due = (permission: typeof original.ref, body?: PublishInput, slot?: number, target = broker) => target.app.inject({
                    method: 'POST', url: BROKER_JOBS_PATH_V1, headers: { authorization: `Bearer ${submitToken}` },
                    payload: dueJob(permission, body, slot),
                });
                expect((await fromHome(HOME_BROKER_JOBS_PATH_V1, dueJob(replacement.ref))).statusCode).toBe(403);
                const retireOriginal = await signInstalledBrokerPermissionWithdrawal(
                    { ...scope, ...original.ref, ownerAccountId: accountId }, original.withdrawalSeed,
                );
                if (!retireOriginal) throw new Error('Expected the predecessor withdrawal to be signed');
                expect((await fromHome(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, retireOriginal)).statusCode).toBe(200);
                expect((await fromHome(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, retireOriginal)).statusCode).toBe(200);
                expect((await due(original.ref)).statusCode).toBe(403);
                expect((await due(replacement.ref, { parts: [{ text: 'Changed' }] })).statusCode).toBe(403);
                expect((await due(replacement.ref, input, scheduledFor - 1)).statusCode).toBe(403);
                expect((await fromHome(HOME_BROKER_JOBS_PATH_V1, { input })).statusCode).toBe(403);
                const beforeDue = vi.spyOn(Date, 'now').mockReturnValue(replacementSlot - 1);
                try {
                    const early = await due(replacement.ref);
                    expect(early.statusCode, early.body).toBe(403);
                    expect(early.json()).toMatchObject({ ok: false, errorCode: 'not_due' });
                } finally {
                    beforeDue.mockRestore();
                }
                expect(sends).toEqual([]);

                const beforePublication = await brokerDb.database.dumpDataDir('none', true);
                const dueClock = vi.spyOn(Date, 'now').mockReturnValue(replacementSlot);
                let published;
                try {
                    published = await due(replacement.ref);
                } finally {
                    dueClock.mockRestore();
                }
                expect(published.statusCode, published.body).toBe(200);
                expect(published.json()).toMatchObject({ ok: true });
                const replayClock = vi.spyOn(Date, 'now').mockReturnValue(replacementSlot);
                try {
                    expect((await due(replacement.ref)).json()).toEqual(published.json());
                } finally {
                    replayClock.mockRestore();
                }
                expect(sends).toEqual([expect.objectContaining({ text: 'Approved post' })]);

                const automaticOriginal = await enrollment({ triggerId: randomUUID() });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, automaticOriginal.body)).statusCode).toBe(201);
                const automaticSuccessor = await enrollment({
                    replaces: automaticOriginal.ref, triggerId: automaticOriginal.body.permission.subject.triggerId, withdrawsPredecessor: false,
                });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, automaticSuccessor.body)).statusCode).toBe(201);
                const retired = await due(automaticOriginal.ref);
                expect(retired.statusCode, 'unmarked enrollment automatically withdraws the predecessor').toBe(403);
                expect(retired.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });

                const independent = await enrollment({ triggerId: randomUUID() });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, independent.body)).statusCode).toBe(201);
                const stale = await enrollment({ signedAt: issuedAt - proofLifetimeMs - 1 });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, stale.body)).statusCode).toBe(403);
                const clock = vi.spyOn(Date, 'now').mockReturnValue(issuedAt + proofLifetimeMs + 1);
                try {
                    expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, original.body)).statusCode).toBe(200);
                } finally {
                    clock.mockRestore();
                }
                expect((await due(original.ref)).statusCode).toBe(403);

                if (!actual.withdrawalSeed) throw new Error('Expected the schedule switch-off key');
                const withdrawal = await signInstalledBrokerPermissionWithdrawal(
                    { ...scope, ...replacement.ref, ownerAccountId: accountId }, actual.withdrawalSeed,
                );
                if (!withdrawal) throw new Error('Expected the schedule switch-off key to sign the withdrawal');
                const ended = await fromHome(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal);
                expect(ended.statusCode, ended.body).toBe(200);
                const { receiptSignature, ...receipt } = BrokerPermissionWithdrawalReceiptV1Schema.parse(ended.json());
                expect(receipt).toEqual({ ...scope, ...replacement.ref, state: 'withdrawn' });
                const repeated = await fromHome(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal);
                expect(repeated.statusCode, repeated.body).toBe(200);
                expect(repeated.json()).toEqual(ended.json());
                const verification = { ...scope, ...replacement.ref, receiptPublicKey: actual.receiptPublicKey };
                expect(await verifyInstalledBrokerPermissionWithdrawal(verification, ended.json())).toBe(true);
                expect(await verifyInstalledBrokerPermissionWithdrawal({ ...verification, ...original.ref }, ended.json())).toBe(false);
                expect(await verifyAccountMlDsa65(
                    createBrokerPermissionWithdrawalReceiptSigningInputV1(receipt), decodeBase64(receiptSignature, 'base64url'),
                    decodeBase64(replacement.body.permission.receiptPublicKey, 'base64url'),
                )).toBe(true);
                expect((await due(replacement.ref)).statusCode).toBe(403);

                const restoredDb = await createBrokerTestDatabase(beforePublication);
                try {
                    const restoredAt = replacementSlot + 1;
                    const restored = await createPrivateDeploymentBroker({
                        databaseUrl: restoredDb.url, key, brokerId, proofLifetimeMs, restoredAt,
                        submissionTokens: [{ homeId, token: submitToken }],
                        fetchProvider: async () => { throw new Error('The previous schedule must not reach the provider'); },
                    });
                    try {
                        const restoreClock = vi.spyOn(Date, 'now')
                            .mockReturnValue(restoredAt + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS + 1);
                        try {
                            const refused = await due(replacement.ref, input, replacementSlot, restored);
                            expect(refused.statusCode, refused.body).toBe(403);
                            expect(refused.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                        } finally {
                            restoreClock.mockRestore();
                        }
                    } finally {
                        await restored.close();
                    }
                } finally {
                    await restoredDb.close();
                }

                providerStatus = 429;
                expect((await due(independent.ref)).json()).toMatchObject({ ok: false, errorCode: 'rate_limited' });
                providerStatus = undefined;
                const recovered = await due(independent.ref);
                expect(recovered.statusCode, recovered.body).toBe(200);
                expect((await due(independent.ref)).json()).toEqual(recovered.json());
                expect(sends).toHaveLength(3);

                const ambiguous = await enrollment({ triggerId: randomUUID() });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, ambiguous.body)).statusCode).toBe(201);
                providerStatus = 500;
                const unknown = await due(ambiguous.ref);
                expect(unknown.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_outcome_uncertain' });
                providerStatus = undefined;
                expect((await due(ambiguous.ref)).json()).toEqual(unknown.json());
                expect(sends).toHaveLength(4);
                providerStatus = undefined;
                const service = { pluginId: SOCIAL_PLUGIN_ID, localId: 'x' };
                const groupedInput = { targets: [
                    { entryDigest: secondEntry, destination: { service, accountId: 'connected-x-two' }, parts: [{ text: 'Second account first' }] },
                    { entryDigest: firstEntry, destination: { service, accountId: 'connected-x' }, parts: [{ text: 'First account second' }] },
                ] };
                const grouped = await enrollment({ draft: groupedInput, entryDigests: [firstEntry, secondEntry] });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, grouped.body)).statusCode).toBe(201);
                const groupResult = await due(grouped.ref, groupedInput);
                expect(groupResult.statusCode, groupResult.body).toBe(200);
                expect(groupResult.json()).toMatchObject({ ok: true, result: { targets: [
                    { entryDigest: secondEntry, outcome: { status: 'published' } },
                    { entryDigest: firstEntry, outcome: { status: 'published' } },
                ] } });
                expect((await due(grouped.ref, groupedInput)).json()).toEqual(groupResult.json());
                expect(sends.slice(4)).toEqual([
                    expect.objectContaining({ text: 'Second account first' }),
                    expect.objectContaining({ text: 'First account second' }),
                ]);
                const replacementAfterSend = await enrollment({ replaces: grouped.ref, draft: groupedInput,
                    entryDigests: [firstEntry, secondEntry] });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, replacementAfterSend.body)).statusCode).toBe(201);
                expect((await due(grouped.ref, groupedInput)).json()).toEqual(groupResult.json());
                expect(sends).toHaveLength(6);
                const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
                const changed = Buffer.from(bytes);
                changed[changed.length - 1] = 2;
                const mediaInput = { targets: [{ ...groupedInput.targets[1]!, parts: [{
                    text: 'Photo', media: [{ sha256: createHash('sha256').update(bytes).digest('hex'),
                        size: bytes.length, type: 'image/png', name: 'photo.png' }],
                }] }] };
                const mediaPermission = await enrollment({ draft: mediaInput });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, mediaPermission.body)).statusCode).toBe(201);
                const metadata = Buffer.from(JSON.stringify({ job: {
                    occurrence: { ...scope, kind: 'schedule', ownerAccountId: accountId, permission: mediaPermission.ref, actionId, scheduledFor },
                    input: mediaInput,
                }, delivery: [null] }));
                const prefix = Buffer.alloc(4);
                prefix.writeUInt32BE(metadata.length);
                const sendMedia = (body: Buffer) => broker.app.inject({
                    method: 'POST', url: '/v1/private/broker/social/media', headers: {
                        authorization: `Bearer ${submitToken}`, 'content-type': 'application/octet-stream',
                    }, payload: Buffer.concat([prefix, metadata, body]),
                });
                const altered = await sendMedia(changed);
                expect(altered.statusCode, altered.body).toBe(403);
                expect(altered.json()).toMatchObject({ ok: false, errorCode: 'media_changed' });
                expect(sends).toHaveLength(6);

                expect(uploads).toEqual([]);

                const crashInput = { targets: [
                    { ...groupedInput.targets[0]!, parts: [{ text: 'First target complete' }] },
                    { ...groupedInput.targets[1]!, parts: [{ text: 'Second target in flight' }] },
                    { entryDigest: third.entryDigest, destination: { service, accountId: 'connected-x-three' }, parts: [{ text: 'Third target untouched' }] },
                ] };
                const crash = await enrollment({ draft: crashInput, entryDigests: [firstEntry, secondEntry, third.entryDigest] });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, crash.body)).statusCode).toBe(201);
                const entered = Promise.withResolvers<void>();
                const release = Promise.withResolvers<Response>();
                blockNext = () => {
                    entered.resolve();
                    return release.promise;
                };
                const inFlight = due(crash.ref, crashInput);
                try {
                    await Promise.race([entered.promise, inFlight.then(result => { throw new Error(result.body); })]);
                    expect(sends.slice(6)).toEqual([
                        expect.objectContaining({ text: 'First target complete' }),
                        expect.objectContaining({ text: 'Second target in flight' }),
                    ]);
                    const storageAtCutoff = await createBrokerTestDatabase(await brokerDb.database.dumpDataDir('none', true));
                    try {
                        const reopened = await createPrivateDeploymentBroker({
                            databaseUrl: storageAtCutoff.url, key, brokerId, proofLifetimeMs,
                            submissionTokens: [{ homeId, token: submitToken }],
                            resolveProviderAddresses: async () => ['1.1.1.1'],
                            fetchProvider: async () => { throw new Error('Replayed publication must not contact the provider'); },
                        });
                        try {
                            const replayed = await reopened.app.inject({
                                method: 'POST', url: BROKER_JOBS_PATH_V1,
                                headers: { authorization: `Bearer ${submitToken}` },
                                payload: { occurrence: { ...scope, kind: 'schedule', ownerAccountId: accountId,
                                    permission: crash.ref, actionId, scheduledFor }, input: crashInput },
                            });
                            expect(replayed.statusCode, replayed.body).toBe(200);
                            const replayedResult = replayed.json();
                            expect(replayedResult).toMatchObject({ ok: true, result: { targets: [
                                { entryDigest: secondEntry, outcome: { status: 'published', publishedAt: expect.any(Number) } },
                                { entryDigest: firstEntry, outcome: { status: 'outcome_unknown', posts: [] } },
                            ] } });
                            expect.soft(replayedResult.result.targets[1].outcome).not.toHaveProperty('publishedAt');
                        } finally {
                            await reopened.close();
                        }
                    } finally {
                        await storageAtCutoff.close();
                    }
                } finally {
                    release.resolve(Response.json({ data: { id: 'completed-post' } }, { status: 201 }));
                    await inFlight;
                    blockNext = undefined;
                }

                const disconnect = await enrollment({ draft: crashInput, entryDigests: [firstEntry, secondEntry, third.entryDigest] });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, disconnect.body)).statusCode).toBe(201);
                const beforeDisconnect = sends.length;
                const resumeDetached = Promise.withResolvers<Response>();
                const providerReceipt = () => Response.json({ data: { id: 'completed-post' } }, { status: 201 });
                blockNext = () => resumeDetached.promise;
                try {
                    const disconnectedRequest = broker.app.inject({
                        method: 'POST', url: BROKER_JOBS_PATH_V1,
                        headers: { authorization: `Bearer ${submitToken}`, 'x-test-home-disconnect': 'yes' },
                        payload: { occurrence: { ...scope, kind: 'schedule', ownerAccountId: accountId,
                            permission: disconnect.ref, actionId, scheduledFor }, input: crashInput },
                    });
                    await expect(disconnectedRequest).rejects.toThrow('response destroyed before completion');
                    const duringSend = due(disconnect.ref, crashInput);
                    // Give the replay a chance to read the partial row before the provider releases the held receipt.
                    const releaseTimer = setTimeout(() => resumeDetached.resolve(providerReceipt()), 500);
                    const [completed, retried] = await Promise.all([disconnectedSettlement.promise, duringSend]).finally(() => {
                        clearTimeout(releaseTimer);
                    });
                    expect.soft(retried.json()).toEqual(completed);
                    expect.soft(completed).toMatchObject({ ok: true, result: { targets: [
                        { outcome: { status: 'published' } },
                        { outcome: { status: 'published' } },
                        { outcome: { status: 'published' } },
                    ] } });
                    expect.soft(sends.length - beforeDisconnect).toBe(3);
                    expect.soft((await due(disconnect.ref, crashInput)).json()).toEqual(completed);
                    expect.soft(sends.length - beforeDisconnect).toBe(3);
                } finally {
                    resumeDetached.resolve(providerReceipt());
                    disconnectHome = undefined;
                    blockNext = undefined;
                }

                const retryableGroup = await enrollment({ draft: groupedInput, entryDigests: [firstEntry, secondEntry] });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, retryableGroup.body)).statusCode).toBe(201);
                providerStatus = 429;
                const beforeRetry = sends.length;
                expect((await due(retryableGroup.ref, groupedInput)).json()).toMatchObject({ ok: false, errorCode: 'rate_limited' });
                providerStatus = undefined;
                const retriedGroup = await due(retryableGroup.ref, groupedInput);
                expect(retriedGroup.statusCode, retriedGroup.body).toBe(200);
                expect(retriedGroup.json()).toMatchObject({ ok: true, result: { targets: [
                    { entryDigest: secondEntry, outcome: { status: 'published' } },
                    { entryDigest: firstEntry, outcome: { status: 'published' } },
                ] } });
                expect((await due(retryableGroup.ref, groupedInput)).json()).toEqual(retriedGroup.json());
                expect(sends).toHaveLength(beforeRetry + 4);

                const validMedia = await sendMedia(bytes);
                expect(validMedia.statusCode, validMedia.body).toBe(200);
                expect(uploads).toEqual([expect.objectContaining({ media: bytes.toString('base64') })]);
                expect(sends.at(-1)).toMatchObject({ text: 'Photo', media: { media_ids: ['media-id'] } });

                const measuredTargets = [...groupedInput.targets];
                for (let index = measuredTargets.length; index < 20; index += 1) {
                    const accountId = `measured-x-${index}`;
                    const entry = await connect(accountId);
                    measuredTargets.push({ entryDigest: entry.entryDigest, destination: { accountId, service },
                        parts: [{ text: `Measured publication ${index}` }] });
                }
                for (const size of [2, 20]) {
                    const targets = measuredTargets.slice(0, size);
                    const body = { targets };
                    const measured = await enrollment({ draft: body, entryDigests: targets.map(target => target.entryDigest) });
                    expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, measured.body)).statusCode).toBe(201);
                    const before = sends.length;
                    transport.mockClear();
                    const queries = vi.spyOn(Pool.prototype, 'query');
                    try {
                        const result = await submitPrivateBrokerRequestWithStatus(BROKER_JOBS_PATH_V1,
                            dueJob(measured.ref, body), BrokerJobSuccessV1Schema, new AbortController().signal);
                        expect(result.status, JSON.stringify(result.body)).toBe(200);
                        expect(result.body).toMatchObject({ ok: true, result: { targets: expect.any(Array) } });
                        expect(BrokerJobSuccessV1Schema.parse(result.body).result).toMatchObject({
                            targets: Array.from({ length: size }, () => expect.objectContaining({ outcome: { status: 'published',
                                publishedAt: expect.any(Number), posts: expect.any(Array) } })),
                        });
                        expect(sends.length - before).toBe(size);
                        expect(transport).toHaveBeenCalledTimes(1);
                        const statements = queries.mock.calls.flatMap(([query]) => typeof query === 'string' ? [query] : []);
                        expect(statements.filter(query => query.includes("target->>'kind' = 'permission'"))).toHaveLength(1);
                        expect(statements.filter(query => query.includes('INSERT INTO broker_operation'))).toHaveLength(1);
                        const setReads = statements.filter(query => /\bentry_digest = ANY\(/.test(query));
                        expect(setReads).toHaveLength(1);
                        expect(setReads[0]).toContain('INSERT INTO broker_operation');
                        expect(statements.filter(query => /\bentry_digest = \$1\b/.test(query))).toHaveLength(0);
                    } finally {
                        queries.mockRestore();
                    }
                }

                const continuationInput = { targets: [{
                    ...groupedInput.targets[0]!, parts: [{ text: 'Original thread' }, { text: 'Unsent reply' }],
                }] };
                const thread = await enrollment({ draft: continuationInput, entryDigests: [secondEntry] });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, thread.body)).statusCode).toBe(201);
                rejectContinuationPart = true;
                const partial = await due(thread.ref, continuationInput);
                rejectContinuationPart = false;
                expect(partial.statusCode, partial.body).toBe(200);
                expect(partial.json().result.targets[0].outcome.status).toBe('partial');
                const continuation = await prepareInstalledBrokerPress(authority, {
                    actionId, brokerId, entries: [second], proofLifetimeMs,
                    input: { ...continuationInput, continuationOperationId: partial.json().result.operationId },
                });
                if (!continuation) throw new Error('Expected the App to sign the continuation');
                const sendsBeforeContinuation = sends.length;
                const firstPublishedAt = partial.json().result.targets[0].outcome.publishedAt;
                expect(firstPublishedAt).toEqual(expect.any(Number));
                const continuationClock = vi.spyOn(Date, 'now').mockReturnValue(Math.max(Date.now(), firstPublishedAt + 1_000));
                let continued;
                try {
                    continued = await fromHome(HOME_BROKER_JOBS_PATH_V1, continuation);
                } finally {
                    continuationClock.mockRestore();
                }
                expect(continued.statusCode, continued.body).toBe(200);
                expect(continued.json().result.targets[0].outcome).toMatchObject({
                    status: 'published', publishedAt: firstPublishedAt, posts: [{ id: 'published-post' }, { id: 'published-post' }],
                });
                expect(sends.slice(sendsBeforeContinuation)).toEqual([
                    expect.objectContaining({ text: 'Unsent reply' }),
                ]);

                const interrupted = await enrollment({ draft: crashInput, entryDigests: [firstEntry, secondEntry, third.entryDigest] });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, interrupted.body)).statusCode).toBe(201);
                const beforeProgressFailure = sends.length;
                await brokerDb.database.exec(`
                    CREATE FUNCTION refuse_second_publication_record() RETURNS trigger LANGUAGE plpgsql AS $$
                    BEGIN
                        IF OLD.result #>> '{progress,result,targets,1,outcome,status}' = 'outcome_unknown'
                            AND NEW.result #>> '{progress,result,targets,1,outcome,status}' = 'published' THEN
                            RAISE EXCEPTION 'Injected failure writing the second provider receipt';
                        END IF;
                        RETURN NEW;
                    END $$;
                    CREATE TRIGGER refuse_second_publication_record BEFORE UPDATE OF result ON broker_operation
                        FOR EACH ROW EXECUTE FUNCTION refuse_second_publication_record();
                `);
                try {
                    const interruptedResult = await due(interrupted.ref, crashInput);
                    expect(interruptedResult.statusCode, interruptedResult.body).toBe(200);
                    expect(interruptedResult.json()).toMatchObject({ ok: true, result: { targets: [
                        { outcome: { status: 'published' } },
                        { outcome: { status: 'outcome_unknown' } },
                    ] } });
                    expect((await due(interrupted.ref, crashInput)).json()).toEqual(interruptedResult.json());
                    expect(sends.slice(beforeProgressFailure)).toEqual([
                        expect.objectContaining({ text: 'First target complete' }),
                        expect.objectContaining({ text: 'Second target in flight' }),
                    ]);
                } finally {
                    await brokerDb.database.exec('DROP TRIGGER refuse_second_publication_record ON broker_operation; DROP FUNCTION refuse_second_publication_record()');
                }

                const beforeStop = sends.length;
                const stopOriginal = await enrollment({ draft: crashInput, entryDigests: [firstEntry, secondEntry, third.entryDigest] });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, stopOriginal.body)).statusCode).toBe(201);
                const remaining = { targets: crashInput.targets.slice(1) };
                const stopSuccessor = await enrollment({
                    draft: remaining, entryDigests: [firstEntry, third.entryDigest], replaces: stopOriginal.ref,
                });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, stopSuccessor.body)).statusCode).toBe(201);
                const stopWithdrawal = await signInstalledBrokerPermissionWithdrawal(
                    { ...scope, ...stopOriginal.ref, ownerAccountId: accountId }, stopOriginal.withdrawalSeed,
                );
                if (!stopWithdrawal) throw new Error('Expected the schedule switch-off key to sign the withdrawal');
                await fromHome(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, stopWithdrawal);
                const recoveredReceipt = await fromHome(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, stopWithdrawal);
                expect(recoveredReceipt.statusCode, recoveredReceipt.body).toBe(200);
                expect(await verifyInstalledBrokerPermissionWithdrawal({
                    ...scope, ...stopOriginal.ref, receiptPublicKey: stopOriginal.receiptPublicKey,
                }, recoveredReceipt.json())).toBe(true);
                expect((await due(stopOriginal.ref, crashInput)).json()).toMatchObject({
                    ok: false, errorCode: 'broker_credential_withdrawn',
                });
                const afterStop = await due(stopSuccessor.ref, remaining);
                expect(afterStop.statusCode, afterStop.body).toBe(200);
                expect(afterStop.json()).toMatchObject({ ok: true, result: { targets: [
                    { outcome: { status: 'published' } }, { outcome: { status: 'published' } },
                ] } });
                expect((await due(stopSuccessor.ref, remaining)).json()).toEqual(afterStop.json());
                expect(sends.slice(beforeStop)).toEqual([
                    expect.objectContaining({ text: 'Second target in flight' }),
                    expect.objectContaining({ text: 'Third target untouched' }),
                ]);

                const threads = await connect('connected-threads', undefined, 'threads');
                const publicMediaDraft = { targets: [{
                    entryDigest: threads.entryDigest,
                    destination: { service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'threads' }, accountId: 'connected-threads' },
                    parts: mediaInput.targets[0]!.parts,
                }] };
                const publicMediaPermission = await enrollment({ draft: publicMediaDraft, entryDigests: [threads.entryDigest] });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, publicMediaPermission.body)).statusCode).toBe(201);
                const sha256 = createHash('sha256').update(bytes).digest('hex');
                const grants = new Map<string, AdmittedGrowthMedia>();
                const delivery = createGrowthMediaDelivery({
                    origin: 'https://home-media.example',
                    limits: { maxStoredBytes: bytes.length, maxPlaintextBytes: bytes.length, concurrentBodies: 1, requestsPerGrant: 1 },
                    async storeGrant({ digest, media }) { grants.set(digest, media); return true; },
                    async consume(digest) {
                        const media = grants.get(digest);
                        if (!media) return { status: 404 };
                        grants.delete(digest);
                        return { status: 200, media };
                    },
                    async open() { return { plaintext: bytes }; },
                });
                registerGrowthMediaDeliveryRoute(mediaApi, delivery);
                const offered = await delivery.issue({
                    sha256, mime: 'image/png', sizeBytes: bytes.length, storedSizeBytes: bytes.length,
                    binding: {
                        requesterAccountId: accountId, ownerAccountId: accountId, teamId: null, occurrenceId: 'occurrence',
                        jobId: 'job', attempt: 1, artifactId: 'photo', revision: 1, blobId: 'body', recipientKeyId: null, provider: 'threads',
                    },
                });
                if (!offered) throw new Error('Expected the Home media ingress to issue a delivery address');
                const encoded = encodeBrokerSocialMediaRequest({
                    occurrence: { ...scope, kind: 'schedule', ownerAccountId: accountId,
                        permission: publicMediaPermission.ref, actionId, scheduledFor },
                    input: publicMediaDraft,
                }, [{ deliveryUrl: offered.url }]);
                const frames: Uint8Array[] = [];
                for await (const frame of encoded) frames.push(frame);
                const publishedMedia = await broker.app.inject({
                    method: 'POST', url: BROKER_SOCIAL_MEDIA_PATH,
                    headers: { authorization: `Bearer ${submitToken}`, 'content-type': 'application/octet-stream' },
                    payload: Buffer.concat(frames),
                });
                expect(publishedMedia.statusCode, publishedMedia.body).toBe(200);
                expect(publishedMedia.json()).toMatchObject({ ok: true, result: { targets: [{
                    entryDigest: threads.entryDigest, outcome: { status: 'published', posts: [{ id: 'threads-post' }] },
                }] } });
                expect(providerMediaReads).toEqual([bytes]);

                const immediateMedia = await prepareInstalledBrokerPress(authority, {
                    actionId, brokerId, entries: [first], proofLifetimeMs, input: mediaInput,
                });
                if (!immediateMedia) throw new Error('Expected the App to sign the immediate media input');
                const sendImmediateMedia = (body: Buffer) => homeApi.inject({
                    method: 'POST', url: HOME_BROKER_SOCIAL_MEDIA_PATH_V1,
                    headers: { authorization: `Bearer ${token}`, 'content-type': BROKER_BINARY_CONTENT_TYPE_V1 },
                    payload: Buffer.concat([...encodeBrokerBinaryHeaderV1({
                        job: { press: immediateMedia.press, input: mediaInput }, delivery: [null],
                    }), body]),
                });
                const beforeImmediateMedia = sends.length;
                const uploadsBeforeImmediate = uploads.length;
                const wrongImmediateBytes = await sendImmediateMedia(changed);
                expect(wrongImmediateBytes.statusCode, wrongImmediateBytes.body).toBe(403);
                expect(wrongImmediateBytes.json()).toMatchObject({ ok: false, errorCode: 'media_changed' });
                expect(sends).toHaveLength(beforeImmediateMedia);
                expect(uploads).toHaveLength(uploadsBeforeImmediate);
                const immediateWithPhoto = await sendImmediateMedia(bytes);
                expect(immediateWithPhoto.statusCode, immediateWithPhoto.body).toBe(200);
                expect(immediateWithPhoto.json()).toMatchObject({ ok: true, result: { targets: [
                    { entryDigest: first.entryDigest, outcome: { status: 'published' } },
                ] } });
                expect(uploads).toHaveLength(uploadsBeforeImmediate + 1);
                expect(sends.slice(beforeImmediateMedia)).toEqual([expect.objectContaining({ text: 'Photo' })]);

                const beforeInterruptedEdit = sends.length;
                const postId = randomUUID();
                const siteId = randomUUID();
                const store = createHostedGrowthStore(accountId);
                expect(await store.createPlacement(siteId, { kind: 'cloud' })).toMatchObject({ ok: true });
                const visibleTarget = { ...groupedInput.targets[1]!, parts: input.parts };
                expect(visibleTarget.entryDigest).toBe(firstEntry);
                const visibleInput = { targets: [visibleTarget] };
                const visibleDraft = await enrollment({ draft: visibleInput });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, visibleDraft.body)).statusCode).toBe(201);
                const row = { id: postId, siteId, automationId: subject.automationId, account: visibleTarget.destination,
                    parts: visibleTarget.parts, scheduledAt: scheduledFor, outcome: null,
                    brokerPublication: { brokerId, permission: visibleDraft.ref, entryDigest: firstEntry } };
                const saved = await store.createScheduledSocialPost(row);
                expect(saved).toMatchObject({ ok: true });
                if (!saved.ok) throw new Error('Expected the Home to keep the original draft');
                const editedParts = [{ text: 'Recovered schedule edit' }];
                const editedInput = { targets: [{ ...visibleTarget, parts: editedParts }] };
                const otherAccount = await enrollment({ draft: visibleInput });
                const otherScope = { homeId, brokerId, accountId: randomUUID() };
                // Materialize the other Account's predecessor at the Broker storage boundary.
                await brokerDb.database.query(`
                    INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key, envelope)
                    SELECT $1, 1, $2::jsonb, $3::jsonb, signing_public_key, envelope
                    FROM broker_credential_binding WHERE resource_id = $4
                `, [`permission:${otherAccount.ref.permissionId}`, JSON.stringify(otherScope),
                    JSON.stringify({ kind: 'permission', permission: otherAccount.body.permission,
                        digest: otherAccount.ref.permissionDigest }), `permission:${visibleDraft.ref.permissionId}`]);

                const unknownPredecessor = await enrollment();
                for (const [label, replaces] of [
                    ['unknown id', unknownPredecessor.ref],
                    ['wrong digest', { ...visibleDraft.ref, permissionDigest: unknownPredecessor.ref.permissionDigest }],
                    ['other scope', otherAccount.ref],
                ] as const) {
                    const attempted = await enrollment({ replaces, draft: editedInput });
                    const refused = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, attempted.body);
                    expect.soft(refused.statusCode, label).toBe(403);
                    expect.soft(refused.json(), label).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                    const persisted = await brokerDb.database.query(`
                        SELECT resource_id FROM broker_credential_binding WHERE resource_id = $1
                    `, [`permission:${attempted.ref.permissionId}`]);
                    expect.soft(persisted.rows, label).toEqual([]);
                }
                const retained = await store.readScheduledSocialPost(postId);
                expect(retained?.value).toMatchObject({
                    parts: visibleTarget.parts, outcome: null, brokerPublication: { permission: visibleDraft.ref },
                });
                const enrolledButUnsaved = await enrollment({ replaces: visibleDraft.ref, draft: editedInput });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, enrolledButUnsaved.body)).statusCode).toBe(201);
                const revisedDraft = (permission: typeof visibleDraft.ref) => ({
                    ...row, parts: editedParts, brokerPublication: { ...row.brokerPublication, permission },
                });
                // A stale authoring revision loses the Home write while both approvals are enrolled.
                expect(await store.putAuthoringScheduledSocialPost(revisedDraft(enrolledButUnsaved.ref), saved.revision + 1))
                    .toEqual({ ok: false, error: 'plugin_collection_conflict' });
                const signal = new AbortController().signal;
                const runHome = async () => executeBrokerScheduledSocialIfPinned({
                    claim: { runId: randomUUID(), attempt: 1, leaseExpiresAt: new Date(scheduledFor + proofLifetimeMs),
                        requesterAccountId: accountId, automationId: subject.automationId, jobKind: 'social_publish',
                        siteId, scheduledPostId: postId, teamId: null, mediaHandoffs: [], occurrenceKey: randomUUID(),
                        causeScheduledFor: scheduledFor },
                    postIds: [postId], posts: await store.readScheduledSocialPosts([postId], { siteId, teamId: null }),
                    env: process.env, signal, occurrenceSignal: signal,
                    issueGrowthMediaDeliveryGrant: async () => null, acquireMediaBody: async () => null,
                    retainReceipt: async () => { throw new Error('Expected normal Home History settlement'); },
                });
                const homeBeforePublication = join(home.baseDir, 'home-before-publication.sqlite');
                const homeSnapshotSource = new DatabaseSync(home.dbPath);
                try {
                    homeSnapshotSource.prepare('VACUUM INTO ?').run(homeBeforePublication);
                } finally {
                    homeSnapshotSource.close();
                }
                const brokerBeforePublication = await brokerDb.database.dumpDataDir('none', true);
                expect(await runHome(), 'original schedule after a rejected edit').toMatchObject([{ status: 'published' }]);
                const originalHistory = await store.readScheduledSocialPost(postId);
                expect(originalHistory?.value.outcome).toMatchObject({ status: 'published' });
                expect((await due(enrolledButUnsaved.ref, editedInput)).json()).toMatchObject({ ok: false });
                expect(await store.readScheduledSocialPost(postId)).toEqual(originalHistory);
                const stopVisible = await signInstalledBrokerPermissionWithdrawal(
                    { ...scope, ...visibleDraft.ref, ownerAccountId: accountId }, visibleDraft.withdrawalSeed,
                );
                if (!stopVisible) throw new Error('Expected the App to authorize withdrawal');
                const withdrawn = await fromHome(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, stopVisible);
                expect(withdrawn.statusCode, withdrawn.body).toBe(200);
                expect(await verifyInstalledBrokerPermissionWithdrawal({
                    ...scope, ...visibleDraft.ref, receiptPublicKey: visibleDraft.receiptPublicKey,
                }, withdrawn.json())).toBe(true);
                const previousDatabaseUrl = process.env.DATABASE_URL;
                if (!previousDatabaseUrl) throw new Error('Expected the Home database URL');
                const openHomeSnapshot = async (name: string) => {
                    const path = join(home.baseDir, name);
                    await copyFile(homeBeforePublication, path);
                    await shutdownDbClient();
                    process.env.DATABASE_URL = renderPrismaCompatibleSqliteDatabaseUrl({ dbPath: path, platform: process.platform });
                    await initDbSqlite();
                    expect((await store.readScheduledSocialPost(postId))?.value.outcome).toBeNull();
                };
                try {
                    await openHomeSnapshot('home-only-restore.sqlite');
                    expect(await runHome()).toMatchObject([{ status: 'published' }]);

                    await openHomeSnapshot('both-restored.sqlite');
                    const restoredAt = Date.now();
                    const restoredDb = await createBrokerTestDatabase(brokerBeforePublication);
                    try {
                        scheduledBroker = await createPrivateDeploymentBroker({
                            databaseUrl: restoredDb.url, key, brokerId, proofLifetimeMs, restoredAt,
                            submissionTokens: [{ homeId, token: submitToken }],
                            fetchProvider: async () => { throw new Error('A closed schedule reached the provider'); },
                        });
                        try {
                            const restoreClock = vi.spyOn(Date, 'now')
                                .mockReturnValue(restoredAt + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS + 1);
                            try {
                                await expect(runHome()).rejects.toMatchObject({ code: 'broker_operation_unavailable' });
                            } finally {
                                restoreClock.mockRestore();
                            }
                        } finally {
                            await scheduledBroker.close();
                        }
                    } finally {
                        scheduledBroker = broker;
                        await restoredDb.close();
                    }
                } finally {
                    await shutdownDbClient();
                    process.env.DATABASE_URL = previousDatabaseUrl;
                    await initDbSqlite({ onSqliteStatementAttempt });
                }
                expect(sends.slice(beforeInterruptedEdit)).toEqual([expect.objectContaining({ text: visibleTarget.parts[0]!.text })]);

                if (encryptionMode === 'plain') {
                    const beforeCancellation = sends.length;
                    const now = Date.now();
                    const slot = now + 10_000;
                    const targets = crashInput.targets.map((target, index) => ({
                        ...target, parts: [{ text: 'Stop one grouped post ' + index }],
                    }));
                    const postIds = targets.map(() => randomUUID());
                    const [stoppedId, ...survivorIds] = postIds;
                    const rule = await db.automation.create({ data: {
                        accountId, name: 'Stop one grouped post', templateCiphertext, templateVersion: 1,
                        cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: stoppedId!,
                        cloudGrowthTarget: { additionalScheduledPostIds: survivorIds },
                        triggers: { create: { enabled: true, kind: 'schedule', scheduleKind: 'once',
                            scheduledAt: new Date(slot), nextRunAt: new Date(slot) } },
                    }, include: { triggers: true } });
                    const trigger = rule.triggers[0]!;
                    const original = await enrollment({
                        draft: { targets }, entryDigests: targets.map(target => target.entryDigest), slot,
                        automationId: rule.id, triggerId: trigger.id, signedAt: now,
                    });
                    expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, original.body)).statusCode).toBe(201);
                    const stop = { t: 'plain' as const, v: {} };
                    for (const [index, target] of targets.entries()) {
                        expect(await store.createScheduledSocialPost({
                            ...row, id: postIds[index]!, automationId: rule.id, account: target.destination, parts: target.parts,
                            scheduledAt: slot, brokerPublication: { brokerId, permission: original.ref, stop, entryDigest: target.entryDigest },
                        })).toMatchObject({ ok: true });
                    }

                    let withdrawn = false;
                    let updateError: string | undefined;
                    let successorId: string | undefined;
                    const cloudSocialSchedule: NonNullable<ActionsService['cloudSocialSchedule']> = {
                        async review({ targets: reviewed, replaces, triggerRevision }) {
                            const remaining = reviewed.map(({ account, parts }) => {
                                const target = targets.find(target => target.destination.accountId === account.accountId);
                                if (!target) throw new Error('Expected the reviewed group member');
                                expect(parts).toEqual(target.parts);
                                return target;
                            });
                            const entryDigests = remaining.map(target => target.entryDigest);
                            const replacement = await enrollment({
                                draft: { targets: remaining }, entryDigests, slot, automationId: rule.id, triggerId: trigger.id,
                                signedAt: now, replaces, triggerRevision,
                            });
                            const enrolled = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, replacement.body);
                            expect(enrolled.statusCode, enrolled.body).toBe(201);
                            successorId = replacement.ref.permissionId;
                            return { brokerId, permission: replacement.ref, stop, entryDigests };
                        },
                        async withdraw({ permission }) {
                            expect(permission).toEqual(original.ref);
                            const withdrawal = await signInstalledBrokerPermissionWithdrawal(
                                { ...scope, ...permission, ownerAccountId: accountId }, original.withdrawalSeed,
                            );
                            if (!withdrawal) throw new Error('Expected the schedule switch-off key to sign the withdrawal');
                            const response = await fromHome(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal);
                            expect(response.statusCode, response.body).toBe(200);
                            expect(await verifyInstalledBrokerPermissionWithdrawal({
                                ...scope, ...permission, receiptPublicKey: original.receiptPublicKey,
                            }, response.json())).toBe(true);
                            withdrawn = true;
                        },
                    };
                    const execute = async (action: string, raw: unknown, options?: ActionExecutionOptions) => {
                        if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.get) {
                            const { scheduledPostId } = SocialScheduledPostActionInputSchemasV1[SOCIAL_SCHEDULED_POST_ACTION_V1.get].parse(raw);
                            const post = await store.readScheduledSocialPost(scheduledPostId);
                            options?.cloudSocialPost?.opened?.(post);
                            return post ? { found: true, revision: post.revision } : { found: false };
                        }
                        if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.put) {
                            const { expectedRevision } = SocialScheduledPostActionInputSchemasV1[SOCIAL_SCHEDULED_POST_ACTION_V1.put].parse(raw);
                            const value = scheduledPosts.schema.parse(options?.cloudSocialPost?.value);
                            const result = await store.putAuthoringScheduledSocialPost(value, expectedRevision);
                            if (!result.ok) throw new PluginError({ code: result.error });
                            return { scheduledPostId: value.id, revision: result.revision };
                        }
                        if (action === WORKFLOW_TRIGGER_LIST_ACTION_ID) return { sets: [{
                            automationId: rule.id, revision: rule.templateVersion, enabled: rule.enabled,
                            triggers: [{ id: trigger.id, revision: trigger.revision, enabled: trigger.enabled, kind: 'schedule',
                                schedule: { kind: 'once', scheduledAt: slot } }],
                            context: { inputs: { targets: targets.map((target, index) => ({
                                scheduledPostId: postIds[index], account: target.destination,
                            })) } },
                        }] };
                        if (action === WORKFLOW_TRIGGER_UPDATE_ACTION_ID) {
                            expect(withdrawn).toBe(true);
                            const { expectedRevision, patch, triggerId } = WorkflowTriggerUpdateRequestV1Schema.parse(raw);
                            const response = await homeApi.inject({
                                method: 'PUT', url: `/v3/automations/${rule.id}`, headers: { authorization: `Bearer ${token}` },
                                payload: { expectedTemplateVersion: expectedRevision, name: rule.name, description: rule.description,
                                    enabled: patch.enabled,
                                    assignments: [], cloudGrowth: patch.cloudGrowth, removedTriggers: [],
                                    triggers: [{ kind: 'existing', triggerId, expectedRevision: trigger.revision + 1,
                                        enabled: true, trigger: patch.trigger }],
                                },
                            });
                            expect(response.statusCode, response.body).toBe(409);
                            updateError = response.json().error;
                            expect(updateError).toBe('automation_trigger_revision_conflict');
                            throw new PluginError({ code: updateError! });
                        }
                        throw new Error('Unexpected Social Action ' + action);
                    };
                    type StopAction = (input: { scheduledPostId: string }, context: unknown) => Promise<unknown>;
                    const handlers = new Map<string, StopAction>();
                    activateAccount({ actions: { register(id: string, handler: StopAction) {
                        handlers.set(id, handler);
                    } } } as Parameters<typeof activateAccount>[0], { artifactId: 'social-account', exportName: 'activateAccount' });
                    const cancel = handlers.get(SOCIAL_ACTIONS.scheduledCancel);
                    if (!cancel) throw new Error('Expected the real Account Stop action');
                    const stopped = await cancel({ scheduledPostId: stoppedId! }, {
                        requesterAccount: { accountId }, signal,
                        services: { actions: { execute, cloudSocialSchedule },
                            storage: { account: { collection: () => ({ get: async () => null }) } } },
                    }).catch(error => error);
                    expect(updateError).toBe('automation_trigger_revision_conflict');
                    expect(stopped).toMatchObject({ cancelled: true, automationError: { code: updateError } });
                    const cancelled = await store.readScheduledSocialPost(stoppedId!);
                    expect(cancelled?.value.outcome).toMatchObject({ status: 'cancelled' });
                    const stagedRevision = trigger.revision + 1;
                    expect(cancelled?.value.approvedDrafts?.find(draft => draft.triggerRevision === stagedRevision)?.outcome)
                        .toMatchObject({ status: 'cancelled' });
                    for (const id of survivorIds) {
                        const survivor = await store.readScheduledSocialPost(id);
                        expect(survivor?.value.approvedDrafts?.find(draft => draft.triggerRevision === stagedRevision)?.brokerPublication)
                            .toMatchObject({ permission: { permissionId: successorId } });
                    }
                    const brokerCalls = transport.mock.calls.length;

                    vi.useFakeTimers({ toFake: ['Date'] });
                    vi.setSystemTime(new Date(slot + 1));
                    const worker = startGrowthWorker();
                    try {
                        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({
                            failed: false, progressed: true,
                        });
                        const dueRun = await db.automationRun.findFirstOrThrow({ where: { automationId: rule.id, causeKind: 'trigger' } });
                        expect(dueRun).toMatchObject({ causeTriggerRevision: trigger.revision,
                            cloudScheduledPostId: stoppedId, cloudGrowthTarget: { additionalScheduledPostIds: survivorIds } });
                        await vi.waitFor(async () => {
                            const settled = await db.automationRun.findUniqueOrThrow({ where: { id: dueRun.id } });
                            expect(settled.finishedAt, settled.errorCode ?? settled.state).not.toBeNull();
                        }, { timeout: 15_000 });
                        await runAutomationScheduleWorkerPass({ now: new Date() });
                        const settled = await db.automationRun.findUniqueOrThrow({ where: { id: dueRun.id } });
                        const submitted = transport.mock.calls.slice(brokerCalls).flatMap(([request, init]) => {
                            if (new URL(String(request)).pathname !== BROKER_JOBS_PATH_V1 || typeof init?.body !== 'string') return [];
                            const permissionId = JSON.parse(init.body).occurrence?.permission?.permissionId;
                            return [permissionId === original.ref.permissionId ? 'predecessor' : permissionId === successorId ? 'successor' : 'different'];
                        });
                        expect(sends.slice(beforeCancellation), [settled.errorCode ?? settled.state, ...submitted].join(', ')).toEqual(targets.slice(1).map(target =>
                            expect.objectContaining({ text: target.parts[0]!.text })));
                        expect((await store.readScheduledSocialPost(stoppedId!))?.value.outcome).toMatchObject({ status: 'cancelled' });
                        for (const survivorId of survivorIds) {
                            expect((await store.readScheduledSocialPost(survivorId))?.value.outcome).toMatchObject({ status: 'published' });
                        }
                    } finally {
                        await worker.stop();
                        vi.useRealTimers();
                    }
                }

                if (encryptionMode === 'plain') {
                    const firstSend = sends.length;
                    const threadPostId = randomUUID();
                    const beforeDue = Date.now();
                    const slot = beforeDue + 10_000;
                    const parts = [{ text: 'Thread opener' }, { text: 'Unsent reply' }];
                    const draft = { targets: [{ ...visibleTarget, parts }] };
                    const rule = await db.automation.create({ data: {
                        accountId, name: 'Cloud Social', templateCiphertext: 'opaque-social-definition', templateVersion: 1,
                        cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: threadPostId,
                        triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                            scheduledAt: new Date(slot), nextRunAt: new Date(slot) } },
                    }, include: { triggers: true } });
                    const signed = await enrollment({ draft, slot, signedAt: beforeDue,
                        automationId: rule.id, triggerId: rule.triggers[0]!.id });
                    const enrolled = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, signed.body);
                    expect(enrolled.statusCode, enrolled.body).toBe(201);
                    expect(await store.createScheduledSocialPost({
                        ...row, id: threadPostId, automationId: rule.id, parts, scheduledAt: slot,
                        brokerPublication: { ...row.brokerPublication, permission: signed.ref },
                    })).toMatchObject({ ok: true });
                    const press = await prepareInstalledBrokerPress(authority, {
                        actionId, brokerId, entries: [first], proofLifetimeMs, input: draft,
                    });
                    if (!press) throw new Error('Expected the App to sign Post now');

                    // Establish the earlier receipt through Home and Broker execution.
                    rejectContinuationPart = true;
                    try {
                        expect(await executeBrokerScheduledSocialIfPinned({
                            claim: { runId: randomUUID(), attempt: 1, leaseExpiresAt: new Date(slot),
                                requesterAccountId: accountId, automationId: rule.id, jobKind: 'social_publish',
                                siteId, scheduledPostId: threadPostId, teamId: null, mediaHandoffs: [], occurrenceKey: randomUUID(),
                                causeScheduledFor: slot, manual: true, socialBrokerPress: press.press },
                            postIds: [threadPostId], posts: await store.readScheduledSocialPosts([threadPostId], { siteId, teamId: null }),
                            env: process.env, signal, occurrenceSignal: signal,
                            issueGrowthMediaDeliveryGrant: async () => null, acquireMediaBody: async () => null,
                            retainReceipt: async () => { throw new Error('Expected normal Home History settlement'); },
                        })).toMatchObject([{ status: 'partial', posts: [{ id: 'published-post' }] }]);
                    } finally {
                        rejectContinuationPart = false;
                    }
                    const partialHistory = await store.readScheduledSocialPost(threadPostId);
                    expect(partialHistory?.value.outcome).toMatchObject({ status: 'partial', posts: [{ id: 'published-post' }] });
                    const usage = () => db.hostedUsageBucket.findMany({ where: { ownerId: accountId, metric: 'growth_social_jobs' },
                        select: { reserved: true, settled: true } });
                    const usageBeforeDue = await usage();

                    vi.useFakeTimers({ toFake: ['Date'] });
                    vi.setSystemTime(new Date(slot + 1));
                    const worker = startGrowthWorker();
                    try {
                        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({
                            failed: false, progressed: true,
                        });
                        const dueRun = await db.automationRun.findFirstOrThrow({
                            where: { automationId: rule.id, causeKind: 'trigger' },
                        });
                        await vi.waitFor(async () => {
                            const settled = await db.automationRun.findUniqueOrThrow({ where: { id: dueRun.id } });
                            expect(settled.finishedAt, settled.errorCode ?? settled.state).not.toBeNull();
                        }, { timeout: 15_000 });
                        expect.soft(sends.slice(firstSend)).toEqual(parts.map(({ text }) => expect.objectContaining({ text })));
                        expect.soft(await store.readScheduledSocialPost(threadPostId)).toEqual(partialHistory);
                        expect.soft(await usage()).toEqual(usageBeforeDue);
                        expect(await db.automationRun.findUniqueOrThrow({ where: { id: dueRun.id } }))
                            .toMatchObject({ state: 'outcome_uncertain', errorCode: 'social_partial' });
                    } finally {
                        await worker.stop();
                        vi.useRealTimers();
                    }
                }

                // Keep a manual admission in flight while the due worker admits the same saved post.
                const selectedPressModes = [
                    'published', 'partial', 'outcome_unknown', 'published-then-moved',
                    'partial-then-moved', 'partial-then-moved-reversed',
                    'history-lost-then-moved', 'held-through-two-moves', 'history-lost-then-reconnected-and-moved',
                ] as const;
                for (const pressMode of encryptionMode === 'plain'
                    ? ['single', 'group', ...selectedPressModes] as const
                    : [...selectedPressModes, 'continuation-partial', 'continuation-unknown'] as const) {
                    const groupedPress = pressMode !== 'single';
                    const selected = groupedPress && pressMode !== 'group';
                    const beforeSend = sends.length;
                    const continuedStatus = pressMode === 'continuation-partial' ? 'partial'
                        : pressMode === 'continuation-unknown' ? 'outcome_unknown' : 'published';
                    const continueAfterMove = pressMode === 'partial-then-moved' || pressMode === 'partial-then-moved-reversed'
                        || continuedStatus !== 'published';
                    const partial = pressMode === 'partial' || continueAfterMove;
                    const reverse = pressMode === 'partial-then-moved-reversed';
                    const heldAcrossEdits = pressMode === 'held-through-two-moves';
                    const reconnectBeforeMove = pressMode === 'history-lost-then-reconnected-and-moved';
                    const lostHistory = heldAcrossEdits || reconnectBeforeMove || pressMode === 'history-lost-then-moved';
                    let reconnectedEntryDigest: string | undefined;
                    const targets = groupedPress ? [
                        groupedInput.targets[0]!, { ...groupedInput.targets[1]!, parts: partial
                            ? [{ text: 'Thread opener' }, { text: 'Unsent reply' }]
                            : heldAcrossEdits ? [{ text: 'Held B through the edits' }] : groupedInput.targets[1]!.parts },
                    ] : [{ ...visibleTarget, parts: [{ text: 'Held Post now' }] }];
                    const draft = { targets };
                    const postIds = targets.map(() => randomUUID());
                    const now = Date.now();
                    const slot = now + 10_000;
                    let dueSlot = slot;
                    const rule = await db.automation.create({ data: {
                        accountId, name: 'Cloud Social', templateCiphertext, templateVersion: 1,
                        cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: postIds[reverse ? 1 : 0]!,
                        ...(groupedPress ? { cloudGrowthTarget: { additionalScheduledPostIds: [postIds[reverse ? 0 : 1]!] } } : {}),
                        triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                            scheduledAt: new Date(slot), nextRunAt: new Date(slot) } },
                    }, include: { triggers: true } });
                    const entryDigests = targets.map(target => target.entryDigest);
                    const signed = await enrollment({ draft, slot, signedAt: now,
                        automationId: rule.id, triggerId: rule.triggers[0]!.id, entryDigests });
                    const authoringStop = { t: 'plain' as const, v: {} };
                    const enrolled = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, signed.body);
                    expect(enrolled.statusCode, enrolled.body).toBe(201);
                    for (const [index, target] of targets.entries()) {
                        expect(await store.createScheduledSocialPost({
                            ...row, id: postIds[index]!, automationId: rule.id, account: target.destination,
                            parts: target.parts, scheduledAt: slot,
                            brokerPublication: { brokerId, permission: signed.ref, entryDigest: target.entryDigest,
                                ...(continueAfterMove ? { stop: authoringStop } : {}) },
                        })).toMatchObject({ ok: true, revision: 1 });
                    }
                    const pressTargets = selected ? targets.slice(1) : targets;
                    const press = await prepareInstalledBrokerPress(authority, {
                        actionId, brokerId, entries: pressTargets.map(target => entries.get(target.entryDigest)!), proofLifetimeMs,
                        input: { targets: pressTargets }, schedulePermission: signed.ref,
                    });
                    if (!press) throw new Error('Expected the App to sign the saved publication');
                    const url = `/v3/automations/${rule.id}`;
                    const headers = { authorization: `Bearer ${token}` };
                    const runNow = () => homeApi.inject({
                        method: 'POST', url: `${url}/run-now`, headers,
                        payload: { socialBrokerPress: press.press, ...(selected ? { scheduledSocialPostId: postIds[1] } : groupedPress ? {} : { scheduledSocialPostId: postIds[0] }) },
                    });
                    const usage = async () => (await db.hostedUsageBucket.findMany({
                        where: { ownerId: accountId, metric: 'growth_social_jobs' },
                        select: { reserved: true, settled: true },
                    })).reduce((totals, bucket) => ({
                        reserved: totals.reserved + Number(bucket.reserved),
                        settled: totals.settled + Number(bucket.settled),
                    }), { reserved: 0, settled: 0 });
                    const usageBefore = await usage();
                    const admitted = await runNow();
                    expect(admitted.statusCode, admitted.body).toBe(200);
                    expect(admitted.body).not.toContain(press.press.signature);
                    const runId = admitted.json().run.id;
                    const release = Promise.withResolvers<void>();
                    let held = false;
                    holdPostNow = () => { held = true; return release.promise; };
                    vi.useFakeTimers({ toFake: ['Date'] });
                    vi.setSystemTime(new Date(now));
                    const lost: typeof lostManualReply = lostHistory
                        ? { operationId: press.press.request.operationId, receipt: null } : undefined;
                    lostManualReply = lost;
                    let worker = startGrowthWorker();
                    const admitDueRun = async () => {
                        vi.setSystemTime(new Date(dueSlot + 1));
                        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({
                            failed: false, progressed: true,
                        });
                        return (await db.automationRun.findFirstOrThrow({
                            where: { automationId: rule.id, causeKind: 'trigger' },
                        })).id;
                    };
                    let predecessor = signed;
                    let currentRule = rule;
                    const waitForManual = () => vi.waitFor(async () => {
                        const finished = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
                        expect(finished.finishedAt, finished.errorCode ?? finished.state).not.toBeNull();
                    }, { timeout: 10_000 });
                    const moveSchedule = async (afterEnrollment?: () => Promise<void>) => {
                        const previousSlot = dueSlot;
                        dueSlot += 15_000;
                        const trigger = currentRule.triggers[0]!;
                        const movingTargets = (lostHistory ? targets : targets.slice(0, 1)).map((target, index) =>
                            index === 1 && reconnectedEntryDigest ? { ...target, entryDigest: reconnectedEntryDigest } : target);
                        const nextRevision = trigger.revision + 1;
                        const successor = await enrollment({
                            replaces: predecessor.ref, draft: { targets: movingTargets },
                            entryDigests: movingTargets.map(target => target.entryDigest),
                            slot: dueSlot, signedAt: now, automationId: rule.id, triggerId: trigger.id,
                            triggerRevision: nextRevision,
                        });
                        const reviewed = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, successor.body);
                        expect(reviewed.statusCode, reviewed.body).toBe(201);
                        await afterEnrollment?.();
                        for (const [index, target] of movingTargets.entries()) {
                            const open = await store.readScheduledSocialPost(postIds[index]!);
                            if (!open) throw new Error('Expected the open group member');
                            expect(await store.putAuthoringScheduledSocialPost({
                                ...open.value,
                                approvedDrafts: [{
                                    triggerRevision: trigger.revision, parts: open.value.parts, scheduledAt: previousSlot,
                                    brokerPublication: { brokerId, permission: predecessor.ref, entryDigest: targets[index]!.entryDigest },
                                }, {
                                    triggerRevision: nextRevision, parts: open.value.parts, scheduledAt: dueSlot,
                                    brokerPublication: { brokerId, permission: successor.ref, entryDigest: target.entryDigest },
                                }],
                            }, open.revision)).toMatchObject({ ok: true });
                        }
                        const moved = await homeApi.inject({
                            method: 'PUT', url, headers,
                            payload: {
                                expectedTemplateVersion: currentRule.templateVersion, name: rule.name, description: rule.description,
                                enabled: true, assignments: [], removedTriggers: [],
                                cloudGrowth: { siteId, teamId: null, jobKind: 'social_publish', scheduledPostId: postIds[0]!,
                                    ...(lostHistory ? { additionalScheduledPostIds: postIds.slice(1) } : {}) },
                                triggers: [{ kind: 'existing', triggerId: trigger.id, expectedRevision: trigger.revision, enabled: true,
                                    trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: dueSlot }, advanceRevision: true } }],
                            },
                        });
                        expect(moved.statusCode, moved.body).toBe(200);
                        const withdrawal = await signInstalledBrokerPermissionWithdrawal(
                            { ...scope, ...predecessor.ref, ownerAccountId: accountId }, predecessor.withdrawalSeed,
                        );
                        if (!withdrawal) throw new Error('Expected the predecessor permission withdrawal');
                        expect((await fromHome(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal)).statusCode).toBe(200);
                        predecessor = successor;
                        currentRule = await db.automation.findUniqueOrThrow({ where: { id: rule.id }, include: { triggers: true } });
                    };
                    let dueId: string | undefined;
                    try {
                        if (pressMode === 'outcome_unknown') providerStatus = 500;
                        if (partial) rejectContinuationPart = true;
                        if (!groupedPress) {
                            await vi.waitFor(() => expect(held).toBe(true), { timeout: 10_000 });
                            expect(sends).toHaveLength(beforeSend);
                            dueId = await admitDueRun();
                            expect((await runNow()).json()).toMatchObject({ run: { id: runId } });
                            expect(await claimNextCloudAutomationRun({ workerId: 'competing-due-worker' })).toBeNull();
                            expect(await db.automationRun.findUniqueOrThrow({ where: { id: dueId } }))
                                .toMatchObject({ state: 'queued', attempt: 0 });
                            release.resolve();
                        }
                        if (heldAcrossEdits) {
                            await vi.waitFor(() => expect(held).toBe(true), { timeout: 10_000 });
                            await moveSchedule(async () => {
                                expect(sends).toHaveLength(beforeSend);
                                expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId } }))
                                    .toMatchObject({ finishedAt: null });
                                release.resolve();
                                await waitForManual();
                            });
                            await moveSchedule();
                        }
                        await waitForManual();
                        expect(await db.automationRun.findUniqueOrThrow({ where: { id: runId } }))
                            .toMatchObject({ state: lostHistory || partial || pressMode === 'outcome_unknown' ? 'outcome_uncertain' : 'succeeded',
                                triggerEvidenceEnvelope: null });
                        providerStatus = undefined;
                        rejectContinuationPart = false;
                        const earlyHistory = selected ? await store.readScheduledSocialPost(postIds[1]!) : null;
                        if (pressMode === 'history-lost-then-moved') {
                            expect(earlyHistory?.value.outcome).toBeNull();
                            const retryPress = await prepareInstalledBrokerPress(authority, {
                                actionId, brokerId, entries: pressTargets.map(target => entries.get(target.entryDigest)!),
                                proofLifetimeMs, input: { targets: pressTargets }, schedulePermission: signed.ref,
                            });
                            if (!retryPress) throw new Error('Expected the App to sign the same scheduled post again');
                            expect(retryPress.press.request.operationId).not.toBe(press.press.request.operationId);
                            const retried = await homeApi.inject({
                                method: 'POST', url: url + '/run-now', headers,
                                payload: { socialBrokerPress: retryPress.press, scheduledSocialPostId: postIds[1] },
                            });
                            expect(retried.statusCode, retried.body).toBe(200);
                            expect(retried.json().run.id).not.toBe(runId);
                            await vi.waitFor(async () => {
                                const finished = await db.automationRun.findUniqueOrThrow({ where: { id: retried.json().run.id } });
                                expect(finished.finishedAt, finished.errorCode ?? finished.state).not.toBeNull();
                            }, { timeout: 10_000 });
                            expect(sends.slice(beforeSend)).toEqual([
                                expect.objectContaining({ text: targets[1]!.parts[0]!.text }),
                            ]);
                            expect(await store.readScheduledSocialPost(postIds[1]!)).toEqual(earlyHistory);
                        }
                        if (reconnectBeforeMove) {
                            const target = targets[1]!;
                            const reconnected = await connect(target.destination.accountId, target.entryDigest);
                            expect(reconnected.entryDigest).not.toBe(target.entryDigest);
                            reconnectedEntryDigest = reconnected.entryDigest;
                        }
                        if (pressMode === 'published-then-moved' || (lostHistory && !heldAcrossEdits)) {
                            await moveSchedule();
                        }
                        if (lost) {
                            expect(lost.receipt).toMatchObject({ ok: true, result: { targets: [
                                { entryDigest: entryDigests[1], outcome: { status: 'published' } },
                            ] } });
                            expect(earlyHistory?.value.outcome).toBeNull();
                        }
                        if (dueSlot !== slot) {
                            vi.setSystemTime(new Date(slot + 1));
                            await runAutomationScheduleWorkerPass({ now: new Date() });
                            expect(await db.automationRun.count({ where: { automationId: rule.id, causeKind: 'trigger' } })).toBe(0);
                        }
                        if (continueAfterMove) {
                            const firstOutcome = earlyHistory?.value.outcome;
                            expect(firstOutcome).toMatchObject({ status: 'partial', publishedAt: expect.any(Number) });
                            type SocialAction = (input: unknown, context: unknown) => Promise<unknown>;
                            const handlers = new Map<string, SocialAction>();
                            activateAccount({ actions: { register(id: string, handler: SocialAction) {
                                handlers.set(id, handler);
                            } } } as Parameters<typeof activateAccount>[0], { artifactId: 'social-account', exportName: 'activateAccount' });
                            const continuePost = handlers.get(SOCIAL_ACTIONS.publish);
                            const movePost = handlers.get(SOCIAL_ACTIONS.scheduledUpdate);
                            if (!continuePost || !movePost) throw new Error('Expected the Account publication and edit Actions');
                            let continuationPress: BrokerPressV1 | undefined;
                            const cloudSocialSchedule: NonNullable<ActionsService['cloudSocialSchedule']> = {
                                async preparePress({ account, entryDigest, permission, parts, continuationOperationId }) {
                                    expect(continuationOperationId).toBe(press.press.request.operationId);
                                    const entry = entries.get(entryDigest);
                                    if (!entry) throw new Error('Expected the connected profile');
                                    const signedPress = await prepareInstalledBrokerPress(authority, {
                                        actionId, brokerId, entries: [entry], proofLifetimeMs,
                                        input: { targets: [{ destination: account, entryDigest, parts }], continuationOperationId },
                                        schedulePermission: permission,
                                    });
                                    if (!signedPress) throw new Error('Expected the App to sign the remainder');
                                    continuationPress = signedPress.press.request;
                                    return signedPress.press;
                                },
                                async review({ targets: reviewed, replaces, triggerId, triggerRevision, scheduledAt }) {
                                    const [waiting] = targets;
                                    if (!waiting) throw new Error('Expected the waiting post');
                                    expect(reviewed).toEqual([{ account: waiting.destination, parts: waiting.parts }]);
                                    const successor = await enrollment({
                                        draft: { targets: [waiting] }, entryDigests: [waiting.entryDigest],
                                        slot: scheduledAt, signedAt: now, automationId: rule.id, triggerId,
                                        replaces, triggerRevision,
                                    });
                                    const reviewedByBroker = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, successor.body);
                                    expect(reviewedByBroker.statusCode, reviewedByBroker.body).toBe(201);
                                    return { brokerId, permission: successor.ref, entryDigests: [waiting.entryDigest], stop: authoringStop };
                                },
                                async withdraw({ permission }) {
                                    expect(permission).toEqual(signed.ref);
                                    const withdrawal = await signInstalledBrokerPermissionWithdrawal(
                                        { ...scope, ...permission, ownerAccountId: accountId }, signed.withdrawalSeed);
                                    if (!withdrawal) throw new Error('Expected a signed permission withdrawal');
                                    const result = await fromHome(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal);
                                    expect(result.statusCode, result.body).toBe(200);
                                },
                            };
                            const execute = async (action: string, raw: unknown, options?: ActionExecutionOptions) => {
                                if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.get) {
                                    const { scheduledPostId } = SocialScheduledPostActionInputSchemasV1[SOCIAL_SCHEDULED_POST_ACTION_V1.get].parse(raw);
                                    const post = await store.readScheduledSocialPost(scheduledPostId);
                                    options?.cloudSocialPost?.opened?.(post);
                                    return { found: post !== null };
                                }
                                if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.put) {
                                    const { expectedRevision } = SocialScheduledPostActionInputSchemasV1[SOCIAL_SCHEDULED_POST_ACTION_V1.put].parse(raw);
                                    const value = scheduledPosts.schema.parse(options?.cloudSocialPost?.value);
                                    const result = await store.putAuthoringScheduledSocialPost(value, expectedRevision);
                                    if (!result.ok) throw new PluginError({ code: result.error });
                                    return { scheduledPostId: value.id, revision: result.revision };
                                }
                                const trigger = currentRule.triggers[0]!;
                                if (action === WORKFLOW_TRIGGER_LIST_ACTION_ID) return { sets: [{
                                    automationId: currentRule.id, revision: currentRule.templateVersion, enabled: currentRule.enabled,
                                    triggers: [{ id: trigger.id, revision: trigger.revision, enabled: trigger.enabled, kind: 'schedule',
                                        schedule: { kind: 'once', scheduledAt: trigger.scheduledAt?.getTime() } }],
                                    context: { inputs: { targets: (reverse ? [1, 0] : [0, 1]).map(index => ({
                                        scheduledPostId: postIds[index], account: targets[index]!.destination,
                                    })) } },
                                }] };
                                if (action === WORKFLOW_TRIGGER_UPDATE_ACTION_ID) {
                                    const { expectedRevision, patch, triggerId } = WorkflowTriggerUpdateRequestV1Schema.parse(raw);
                                    expect(patch.cloudGrowth).toMatchObject({ scheduledPostId: postIds[0] });
                                    expect(patch.cloudGrowth?.additionalScheduledPostIds).toBeUndefined();
                                    const moved = await homeApi.inject({
                                        method: 'PUT', url, headers,
                                        payload: { expectedTemplateVersion: expectedRevision, name: rule.name, description: rule.description,
                                            enabled: patch.enabled, assignments: [], cloudGrowth: patch.cloudGrowth, removedTriggers: [],
                                            triggers: [{ kind: 'existing', triggerId, expectedRevision: trigger.revision,
                                                enabled: true, trigger: patch.trigger }],
                                        },
                                    });
                                    expect(moved.statusCode, moved.body).toBe(200);
                                    currentRule = await db.automation.findUniqueOrThrow({ where: { id: rule.id }, include: { triggers: true } });
                                    return { triggerRevision: currentRule.triggers[0]!.revision };
                                }
                                if (action === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID) {
                                    const request = WorkflowTriggerRunNowRequestV1Schema.parse(raw);
                                    const { idempotencyKey, scheduledSocialPostId, scheduledSocialDraftRevision } = request;
                                    expect(request.automationId).toBe(rule.id);
                                    if (!idempotencyKey) throw new Error('Expected the publication press id');
                                    const continued = await homeApi.inject({
                                        method: 'POST', url: url + '/run-now', headers: { ...headers, 'idempotency-key': idempotencyKey },
                                        payload: { socialBrokerPress: await options?.cloudSocialPost?.pressSchedule?.(),
                                            scheduledSocialPostId, scheduledSocialDraftRevision },
                                    });
                                    expect(continued.statusCode, continued.body).toBe(200);
                                    return continued.json();
                                }
                                throw new Error('Unexpected Social Action ' + action);
                            };
                            const context = (account: typeof targets[number]['destination']) => ({
                                signal, invokedAtMs: Date.now(), surface: 'ui', requesterAccount: { accountId },
                                services: { actions: { execute, cloudSocialSchedule },
                                    connectedAccounts: { getBinding: async () => ({ account }) },
                                    storage: { account: { collection: () => ({ get: async () => null }) } } },
                            });
                            dueSlot += 15_000;
                            await movePost({ scheduledPostId: postIds[0]!, scheduledAt: dueSlot }, context(targets[0]!.destination));
                            vi.setSystemTime(new Date(slot + 1));
                            await runAutomationScheduleWorkerPass({ now: new Date() });
                            expect(await db.automationRun.count({ where: { automationId: rule.id, causeKind: 'trigger' } })).toBe(0);
                            vi.setSystemTime(new Date(slot + 1_000));
                            const reclaim = (reverse && encryptionMode === 'e2ee') || continuedStatus === 'outcome_unknown';
                            const rejectedBefore = rejectedHistoryWrites;
                            const rejectedCount = reclaim ? 2 : reverse || continuedStatus === 'partial' ? 1 : 0;
                            historyWritesToReject = rejectedCount;
                            if (continuedStatus === 'partial') rejectContinuationPart = true;
                            if (continuedStatus === 'outcome_unknown') providerStatus = 500;
                            const remainder = { scheduledPostId: postIds[1]!, startIndex: 1, parts: [{ text: 'Unsent reply' }] };
                            const { runId: continuedRunId } = await continuePost(
                                remainder, context(targets[1]!.destination)) as { runId: string };
                            const repair = { id: remainder.scheduledPostId, automationId: rule.id, siteId, teamId: null, triggerRevision: null };
                            if (reclaim) {
                                await vi.waitFor(async () => {
                                    expect(rejectedHistoryWrites - rejectedBefore).toBe(rejectedCount);
                                    expect(await db.automationRunEvent.findFirst({ where: {
                                        runId: continuedRunId, type: 'social_publication_receipt',
                                    } })).not.toBeNull();
                                }, { timeout: 10_000 });
                                await worker.stop();
                                expect((await store.readScheduledSocialPost(remainder.scheduledPostId))?.value.outcome).toEqual(firstOutcome);
                                if (!continuationPress) throw new Error('Expected the continued publication press');
                                const unrelatedPress = { ...continuationPress, inputDigest: press.press.request.inputDigest };
                                const unrelatedOutcome = { status: 'published', brokerOperationId: unrelatedPress.operationId };
                                expect(await inTx(tx => repairScheduledSocialPostReceiptInTx(tx, accountId,
                                    { ...repair, outcome: unrelatedOutcome, press: unrelatedPress }))).toBe(false);
                                await db.automationRun.update({ where: { id: continuedRunId }, data: { leaseExpiresAt: new Date(0) } });
                                expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
                                worker = startGrowthWorker();
                            }
                            await vi.waitFor(async () => {
                                expect(rejectedHistoryWrites - rejectedBefore).toBe(rejectedCount);
                                const run = await db.automationRun.findUniqueOrThrow({ where: { id: continuedRunId } });
                                expect(run).toMatchObject({
                                    state: continuedStatus === 'published' ? 'succeeded' : 'outcome_uncertain',
                                    errorCode: continuedStatus === 'partial' ? 'social_partial'
                                        : continuedStatus === 'outcome_unknown' ? 'social_outcome_unknown' : null,
                                });
                            }, { timeout: 10_000 });
                            providerStatus = undefined;
                            rejectContinuationPart = false;
                            const continued = await store.readScheduledSocialPost(remainder.scheduledPostId);
                            expect(continued?.value.outcome).toMatchObject({
                                status: continuedStatus, brokerOperationId: continuationPress?.operationId,
                                posts: continuedStatus === 'published' ? [expect.any(Object), expect.any(Object)]
                                    : [expect.objectContaining({ id: 'published-post' })],
                                publishedAt: firstOutcome && typeof firstOutcome === 'object' && !Array.isArray(firstOutcome)
                                    ? firstOutcome.publishedAt : undefined,
                            });
                            expect(await inTx(tx => repairScheduledSocialPostReceiptInTx(tx, accountId,
                                { ...repair, outcome: firstOutcome, press: press.press.request }))).toBe(false);
                            if (continuedStatus !== 'partial') {
                                await expect(continuePost(remainder, context(targets[1]!.destination))).rejects.toMatchObject({ code: 'already_settled' });
                            }
                            expect(await store.readScheduledSocialPost(remainder.scheduledPostId)).toEqual(continued);
                        }
                        const queries = lostHistory ? vi.spyOn(Pool.prototype, 'query') : undefined;
                        try {
                            const scheduledRunId = dueId ?? await admitDueRun();
                            await vi.waitFor(async () => {
                                expect(await db.automationRun.findUniqueOrThrow({ where: { id: scheduledRunId } }))
                                    .toMatchObject({ finishedAt: expect.any(Date) });
                            }, { timeout: 10_000 });
                            if (!selected) {
                                expect(await db.automationRun.findUniqueOrThrow({ where: { id: scheduledRunId } }))
                                    .toMatchObject({ state: 'succeeded', attempt: groupedPress ? 1 : 0 });
                            }
                            if (queries) {
                                const statements = queries.mock.calls.flatMap(([query]) => typeof query === 'string' ? [query] : []);
                                expect(statements.filter(query => query.includes('WITH RECURSIVE staged_predecessors'))).toHaveLength(1);
                            }
                        } finally {
                            queries?.mockRestore();
                        }
                        if (lostHistory) {
                            expect((await store.readScheduledSocialPost(postIds[1]!))?.value.account).toEqual(targets[1]!.destination);
                            expect.soft(sends.slice(beforeSend), pressMode).toEqual(
                                [targets[1]!, targets[0]!].map(target => expect.objectContaining({ text: target.parts[0]!.text })));
                            expect((await store.readScheduledSocialPost(postIds[0]!))?.value.outcome).toMatchObject({ status: 'published' });
                            continue;
                        }
                        if (continueAfterMove) {
                            expect(sends.slice(beforeSend)).toEqual([
                                { text: 'Thread opener' }, { text: 'Unsent reply' },
                                { text: 'Unsent reply', reply: { in_reply_to_tweet_id: 'published-post' } },
                                { text: targets[0]!.parts[0]!.text },
                            ].map(payload => expect.objectContaining(payload)));
                            expect((await store.readScheduledSocialPost(postIds[0]!))?.value.outcome).toMatchObject({ status: 'published' });
                            expect((await store.readScheduledSocialPost(postIds[1]!))?.value.outcome).toMatchObject({ status: continuedStatus });
                            continue;
                        }
                        if (selected) {
                            expect(earlyHistory?.value.outcome).toMatchObject({ status: pressMode === 'published-then-moved' ? 'published' : pressMode });
                            expect(sends.slice(beforeSend), 'early B then due A').toEqual(
                                [...targets[1]!.parts, ...targets[0]!.parts].map(({ text }) => expect.objectContaining({ text })));
                            expect(await store.readScheduledSocialPost(postIds[1]!)).toEqual(earlyHistory);
                            expect((await store.readScheduledSocialPost(postIds[0]!))?.value.outcome).toMatchObject({ status: 'published' });
                            expect(await usage()).toEqual({ reserved: usageBefore.reserved, settled: usageBefore.settled + 2 });
                            continue;
                        }
                        expect((await runNow()).json()).toMatchObject({ run: { id: runId } });
                        expect(sends.slice(beforeSend)).toEqual(targets.map(target =>
                            expect.objectContaining({ text: target.parts[0]!.text })));
                        const history = await Promise.all(postIds.map(id => store.readScheduledSocialPost(id)));
                        for (const receipt of history) expect(receipt).toMatchObject({
                            revision: 2, value: { outcome: { status: 'published', brokerOperationId: press.press.request.operationId } },
                        });
                        expect(await usage()).toEqual({ reserved: usageBefore.reserved, settled: usageBefore.settled + targets.length });
                        for (const path of [`${url}/runs`, `${url}/runs/${runId}`]) {
                            const answer = await homeApi.inject({ method: 'GET', url: path, headers });
                            expect(answer.statusCode, answer.body).toBe(200);
                            expect(answer.body).not.toContain(press.press.signature);
                        }
                    } finally {
                        release.resolve();
                        holdPostNow = undefined;
                        lostManualReply = undefined;
                        await worker.stop();
                        vi.useRealTimers();
                    }
                }

                for (const stopCase of ['published', 'held-member-published', 'unknown', 'earlier-manual'] as const) {
                    const earlierManual = stopCase === 'earlier-manual';
                    const heldMemberPublishes = stopCase === 'held-member-published';
                    const groupPublishes = stopCase === 'published' || heldMemberPublishes;
                    const targets = (earlierManual ? [first, second] : [first, second, third]).map((entry, index) => {
                        const { ref: destination } = entry.signedEntry.entry;
                        if (!('service' in destination)) throw new Error('Expected a Social account entry');
                        return { destination, entryDigest: entry.entryDigest, parts: [{ text: `Stop fixture ${'ABC'[index]}` }] };
                    });
                    const postIds = targets.map(() => randomUUID());
                    const now = Date.now();
                    const slot = now + 10_000;
                    const period = formatUtcUsagePeriod(new Date(slot + 1));
                    const readUsage = () => db.hostedUsageBucket.findUnique({
                        where: { ownerKind_ownerId_period_metric: { ownerKind: 'account', ownerId: accountId, period,
                            metric: 'growth_social_jobs' } },
                        select: { reserved: true, settled: true },
                    });
                    const rule = await db.automation.create({ data: {
                        accountId, name: 'Stop during due Social group', templateCiphertext, templateVersion: 1,
                        cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: postIds[0]!,
                        cloudGrowthTarget: { additionalScheduledPostIds: postIds.slice(1) },
                        triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                            scheduledAt: new Date(slot), nextRunAt: new Date(slot) } },
                    }, include: { triggers: true } });
                    const draft = { targets };
                    const signed = await enrollment({ draft, slot, signedAt: now,
                        automationId: rule.id, triggerId: rule.triggers[0]!.id, entryDigests: targets.map(target => target.entryDigest) });
                    const enrolled = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, signed.body);
                    expect(enrolled.statusCode, enrolled.body).toBe(201);
                    for (const [index, target] of targets.entries()) {
                        expect(await store.createScheduledSocialPost({
                            ...row, id: postIds[index]!, automationId: rule.id, account: target.destination,
                            parts: target.parts, scheduledAt: slot,
                            brokerPublication: { brokerId, permission: signed.ref, entryDigest: target.entryDigest },
                        })).toMatchObject({ ok: true, revision: 1 });
                    }
                    const releaseMember = Promise.withResolvers<void>();
                    const deliverReply = Promise.withResolvers<void>();
                    const beginMember = Promise.withResolvers<void>();
                    const brokerAnswer = Promise.withResolvers<Response>();
                    vi.useFakeTimers({ toFake: ['Date'] });
                    vi.setSystemTime(new Date(now));
                    const worker = startGrowthWorker();
                    const stopWake = Promise.withResolvers<string>();
                    const unsubscribe = subscribeHomeWorkerWake('growth', runId => {
                        if (runId) stopWake.resolve(runId);
                    }, false);
                    try {
                        let manualHistory: Awaited<ReturnType<typeof store.readScheduledSocialPost>> | undefined;
                        if (earlierManual) {
                            const press = await prepareInstalledBrokerPress(authority, {
                                actionId, brokerId, entries: [second], proofLifetimeMs,
                                input: { targets: targets.slice(1) }, schedulePermission: signed.ref,
                            });
                            if (!press) throw new Error('Expected the App to sign Post now');
                            const admitted = await fromHome(`/v3/automations/${rule.id}/run-now`, {
                                socialBrokerPress: press.press, scheduledSocialPostId: postIds[1],
                            });
                            expect(admitted.statusCode, admitted.body).toBe(200);
                            await vi.waitFor(async () => {
                                expect(await db.automationRun.findUniqueOrThrow({ where: { id: admitted.json().run.id } }))
                                    .toMatchObject({ state: 'succeeded' });
                            }, { timeout: 10_000 });
                            manualHistory = await store.readScheduledSocialPost(postIds[1]!);
                            expect(manualHistory?.value.outcome).toMatchObject({ status: 'published' });
                        }
                        const beforeSend = sends.length;
                        const before = await readUsage();
                        const settledBefore = before?.settled ?? 0;
                        expect(before?.reserved ?? 0).toBe(0);
                        const heldIndex = earlierManual ? 0 : 1;
                        holdDueMember = {
                            text: targets[heldIndex]!.parts[0]!.text,
                            send: async () => {
                                beginMember.resolve();
                                await releaseMember.promise;
                                return heldMemberPublishes
                                    ? Response.json({ data: { id: 'published-post' } }, { status: 201 })
                                    : Response.json({}, { status: earlierManual ? 403 : 500 });
                            },
                        };
                        if (heldMemberPublishes || stopCase === 'unknown') providerStatus = 500;
                        observeStoppedGroup = async answer => {
                            const response = await answer;
                            brokerAnswer.resolve(response.clone());
                            await deliverReply.promise;
                            return response;
                        };
                        vi.setSystemTime(new Date(slot + 1));
                        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
                        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: rule.id, causeKind: 'trigger' } });
                        await beginMember.promise;
                        expect(sends.slice(beforeSend)).toEqual(targets.slice(0, heldIndex + 1)
                            .map(target => expect.objectContaining(target.parts[0]!)));
                        expect(await readUsage()).toEqual({ reserved: 1, settled: settledBefore });
                        const stopUrl = `/v3/automations/runs/${run.id}/cancel`;
                        const stopped = await fromHome(stopUrl, {});
                        expect(stopped.statusCode, stopped.body).toBe(200);
                        expect(await stopWake.promise).toBe(run.id);
                        expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ state: 'outcome_uncertain' });
                        expect(await readUsage()).toEqual({ reserved: 0, settled: settledBefore });
                        expect(await claimNextCloudAutomationRun({ workerId: 'stopped-due-worker' })).toBeNull();

                        releaseMember.resolve();
                        const answer = await brokerAnswer.promise;
                        expect(answer.status).toBe(200);
                        const { result } = BrokerJobSuccessV1Schema.parse(await answer.json());
                        const receipt = z.object({
                            operationId: z.string(),
                            targets: z.array(z.union([
                                z.object({ outcome: z.looseObject({ status: z.string() }) }),
                                z.object({ retained: z.string() }),
                            ])),
                        }).parse(result);
                        const stored = await brokerDb.database.query('SELECT result FROM broker_operation WHERE operation_id = $1', [receipt.operationId]);
                        expect(stored.rows).toEqual([{ result: { ok: true, result } }]);
                        const siblingStatus = stopCase === 'published' ? 'published' : 'outcome_unknown';
                        const heldStatus = heldMemberPublishes ? 'published' : 'outcome_unknown';
                        const expectedTargets = earlierManual ? [
                            { outcome: { status: 'failed' } }, { retained: 'published' },
                        ] : [siblingStatus, heldStatus, siblingStatus].map(status => ({ outcome: { status } }));
                        expect(receipt.targets).toMatchObject(expectedTargets);
                        // Replay the original due job through the Broker. Its stored answer must produce no more sends.
                        expect((await due(signed.ref, draft, slot)).json()).toEqual({ ok: true, result });
                        expect(sends.slice(beforeSend)).toEqual((earlierManual ? targets.slice(0, 1) : targets)
                            .map(target => expect.objectContaining(target.parts[0]!)));

                        // Receive the reply after the original billing period even though the Broker executed during it.
                        const month = new Date(slot + 1);
                        vi.setSystemTime(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1));
                        deliverReply.resolve();
                        await vi.waitFor(async () => {
                            const reopened = await Promise.all(postIds.map(id => store.readScheduledSocialPost(id)));
                            expect(reopened.map(post => post?.value.outcome)).toEqual(receipt.targets.map(target => 'retained' in target ? manualHistory?.value.outcome
                                : { ...target.outcome, brokerOperationId: receipt.operationId }));
                        }, { timeout: 5000 });
                        await worker.stop();
                        const terminal = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                        expect(terminal.state).toBe('outcome_uncertain');
                        const settledUsage = { reserved: 0, settled: settledBefore + (groupPublishes ? 1 : 0) };
                        expect(await readUsage(), stopCase).toEqual(settledUsage);
                        expect((await fromHome(stopUrl, {})).statusCode).toBe(404);
                        if (!terminal.claimedByWorkerId) throw new Error('Expected the stopped worker attempt');
                        await reconcileStoppedCloudSocialPublication({
                            runId: run.id, accountId, workerId: terminal.claimedByWorkerId, attempt: terminal.attempt,
                        }, groupPublishes);
                        expect(await readUsage(), `replayed ${stopCase}`).toEqual(settledUsage);
                    } finally {
                        releaseMember.resolve();
                        deliverReply.resolve();
                        unsubscribe();
                        await worker.stop();
                        observeStoppedGroup = undefined;
                        holdDueMember = undefined;
                        providerStatus = undefined;
                        vi.useRealTimers();
                    }
                }

                const reconnectInput = { targets: [{ ...groupedInput.targets[0]!, parts: [{ text: 'Waiting through reconnect' }] }] };
                const waiting = await enrollment({ draft: reconnectInput, entryDigests: [secondEntry] });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, waiting.body)).statusCode).toBe(201);
                const connected = await connect('connected-x-two', secondEntry);
                expect(connected.entryDigest).not.toBe(secondEntry);
                const beforeReconnectDue = sends.length;
                const afterReconnect = await due(waiting.ref, reconnectInput);
                expect.soft(afterReconnect.statusCode, afterReconnect.body).toBe(200);
                expect.soft(afterReconnect.json()).toMatchObject({ ok: true, result: {
                    targets: [{ entryDigest: secondEntry, outcome: { status: 'published' } }],
                } });
                expect.soft((await due(waiting.ref, reconnectInput)).json()).toEqual(afterReconnect.json());
                expect.soft(sends.slice(beforeReconnectDue)).toEqual([
                    expect.objectContaining({ text: 'Waiting through reconnect' }),
                ]);

                const denied = await enrollment({ draft: groupedInput, entryDigests: [firstEntry, secondEntry] });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, denied.body)).statusCode).toBe(201);
                const withdrawSecond = await prepareInstalledBrokerWithdrawal(authority, {
                    entry: first, brokerId, proofLifetimeMs,
                    wrappingKey: { keyId, publicKey: encode(publicKey) },
                });
                if (!withdrawSecond) throw new Error('Expected the installed owner to sign the withdrawal');
                const entryWithdrawal = await fromHome(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawSecond);
                expect(entryWithdrawal.statusCode, entryWithdrawal.body).toBeLessThan(300);
                const sendCount = sends.length;
                const refused = await due(denied.ref, groupedInput);
                expect(refused.statusCode, refused.body).toBe(403);
                expect(refused.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                expect(sends).toHaveLength(sendCount);

                const publishedSibling = { entryDigest: third.entryDigest, destination: third.signedEntry.entry.ref,
                    parts: [{ text: 'Already published sibling' }] };
                const newProfileDraft = { targets: [
                    { ...reconnectInput.targets[0]!, entryDigest: connected.entryDigest }, publishedSibling,
                ] };
                const scheduledWithOldProfile = await enrollment({
                    draft: newProfileDraft, entryDigests: [connected.entryDigest, third.entryDigest],
                });
                expect((await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, scheduledWithOldProfile.body)).statusCode).toBe(201);
                const replacedPostId = randomUUID();
                expect(await store.createScheduledSocialPost({
                    ...row, id: replacedPostId, account: reconnectInput.targets[0]!.destination,
                    parts: reconnectInput.targets[0]!.parts,
                    brokerPublication: { brokerId, permission: scheduledWithOldProfile.ref, entryDigest: connected.entryDigest },
                })).toMatchObject({ ok: true });
                const publishedSiblingId = randomUUID();
                expect(await store.createScheduledSocialPost({
                    ...row, id: publishedSiblingId, account: publishedSibling.destination, parts: publishedSibling.parts,
                    brokerPublication: { brokerId, permission: scheduledWithOldProfile.ref, entryDigest: third.entryDigest },
                })).toMatchObject({ ok: true });
                const pressSibling = await prepareInstalledBrokerPress(authority, {
                    actionId, brokerId, entries: [third], proofLifetimeMs,
                    input: { targets: [publishedSibling] }, schedulePermission: scheduledWithOldProfile.ref,
                });
                if (!pressSibling) throw new Error('Expected the App to sign the selected sibling');
                const runPinned = async (ids: string[], socialBrokerPress?: typeof pressSibling.press) =>
                    executeBrokerScheduledSocialIfPinned({
                        claim: { runId: randomUUID(), attempt: 1, leaseExpiresAt: new Date(scheduledFor + proofLifetimeMs),
                            requesterAccountId: accountId, automationId: subject.automationId, jobKind: 'social_publish',
                            siteId, scheduledPostId: ids[0]!, teamId: null, mediaHandoffs: [], occurrenceKey: randomUUID(),
                            causeScheduledFor: scheduledFor, ...(socialBrokerPress ? { manual: true, socialBrokerPress } : {}) },
                        postIds: ids, posts: await store.readScheduledSocialPosts(ids, { siteId, teamId: null }),
                        env: process.env, signal, occurrenceSignal: signal,
                        issueGrowthMediaDeliveryGrant: async () => null, acquireMediaBody: async () => null,
                        retainReceipt: async () => { throw new Error('Expected normal Home History settlement'); },
                    });
                expect(await runPinned([publishedSiblingId], pressSibling.press)).toMatchObject([{ status: 'published' }]);
                const siblingHistory = await store.readScheduledSocialPost(publishedSiblingId);
                expect(siblingHistory?.value.outcome).toMatchObject({ status: 'published', brokerOperationId: expect.any(String) });
                const replacementProfile = await (async () => {
                    xProfileId = 'different-provider-user';
                    try {
                        return await connect('connected-x-two', connected.entryDigest);
                    } finally {
                        xProfileId = 'fixture-user';
                    }
                })();
                const beforeReplacedDue = sends.length;
                await expect(runPinned([replacedPostId, publishedSiblingId])).resolves
                    .toMatchObject([{ status: 'failed', code: 'broker_credential_replaced' }, { status: 'failed' }]);
                expect((await store.readScheduledSocialPost(replacedPostId))?.value.outcome)
                    .toMatchObject({ status: 'failed', code: 'broker_credential_replaced' });
                expect(await store.readScheduledSocialPost(publishedSiblingId)).toEqual(siblingHistory);
                expect(sends).toHaveLength(beforeReplacedDue);
                expect(replacementProfile.entryDigest).not.toBe(connected.entryDigest);
                const renewed = await enrollment({
                    replaces: scheduledWithOldProfile.ref, triggerRevision: 1, slot: scheduledFor + 15_000,
                    entryDigests: [replacementProfile.entryDigest],
                    draft: { targets: [{ ...reconnectInput.targets[0]!, entryDigest: replacementProfile.entryDigest }] },
                });
                expect(renewed.body.permission.entries).toEqual([{ entryDigest: replacementProfile.entryDigest }]);
                const acceptedRenewal = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, renewed.body);
                expect(acceptedRenewal.statusCode, acceptedRenewal.body).toBe(201);
            } finally {
                transport.mockRestore();
                await mediaApi.close();
                await homeApi.close();
                await broker.close();
            }
        } finally {
            await brokerDb.close();
        }
    } finally {
        vi.unstubAllGlobals();
        if (platformDescriptor) Object.defineProperty(Platform, 'OS', platformDescriptor);
        await home.close();
    }
}, 120_000);
