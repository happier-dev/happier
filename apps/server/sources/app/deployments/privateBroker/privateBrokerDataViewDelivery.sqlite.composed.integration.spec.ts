import { randomBytes, randomUUID } from 'node:crypto';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import { createElement } from 'react';

import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { encodeAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import { DatabaseStatementResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { auth } from '@/app/auth/auth';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';
import { ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS } from '@happier-dev/protocol/auth/accountDirectory';
import { AGENT_MODELS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { sealSavedSecretResourceStoredContentV1, SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import {
    BROKER_JOBS_PATH_V1, BROKER_WITHDRAW_ENTRY_PATH_V1, BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1,
    BROKER_BINARY_CONTENT_TYPE_V1, BROKER_ENTRIES_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1,
    createBrokerPressSigningInputV1, deriveBrokerDataViewDeliverySchedulePressOperationIdV1, encodeBrokerBinaryHeaderV1,
    type BrokerDataViewDeliverySchedulePressV1, type BrokerPressV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1,
    BrokerDataViewDeliverySchedulePressAnswerV1Schema, BrokerDataViewDeliverySchedulePressResultV1Schema,
    HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, createBrokerPermissionSigningInputV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { openBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { deriveBrokerScheduledJobOperationIdV1 } from '@happier-dev/protocol/broker/brokerScheduledJobOperationIdV1';
import { WorkflowCheckReadingV1Schema } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { z } from 'zod';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, AccountNoticeArtifactBodyV1Schema, AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { sharedChartCheckConsentPathV1, SharedChartCheckConsentSuccessV1Schema } from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { openSessionDataKeyBundle } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { readPushTapRouteV1 } from '@happier-dev/protocol/push/pushTapRouteDataV1';
import { decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1, BROKER_DATA_VIEW_READING_QUERY_PARAM_V1,
    BrokerDataViewDeliveryReadingAnswerV1Schema, BROKER_DATA_VIEW_RUN_ANSWER_KIND_V1, BrokerDataViewRunResultPayloadV1Schema,
    BrokerDataViewDeliveryResultV1Schema, BrokerDataViewSealedReadingV1Schema, createBrokerDataViewDeliveryOperandContextV1,
    type BrokerDataViewDeliveryOperandV1,
} from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HOSTED_DATA_VIEW_REMOVE_PATH_V1, HOSTED_DATA_VIEW_RESULT_PATH_V1, HostedDataViewReadResultV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { buildHomeViewCheckReachedOccurrenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { HomeViewCheckLocatorV1Schema } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { WorkflowRunReadingsResultV1Schema } from '@happier-dev/protocol/workflows/workflowRunReadingsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { SOCIAL_SCHEDULED_POST_ACTION_V1 } from '@happier-dev/protocol/growth/actionIdsSocialPostsV1';
import { Expo } from 'expo-server-sdk';
import { Pool } from 'pg';
import tweetnacl from 'tweetnacl';
import { it, expect, vi } from 'vitest';

import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { registerHostedDataViewRoutes } from '@/app/api/routes/automations/registerHostedDataViewRoutes';
import { readArtifactForCaller, setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { readArtifactStorageUsageInTx } from '@/app/artifacts/artifactStorageService';
import { invalidateHostedDataView } from '@/app/dataViews/hostedDataViewInvalidationService';
import { claimNextCloudAutomationRun, readHostedDataViewDeliveryForClaim, startCloudAutomationRun } from '@/app/automations/automationCloudClaimService';
import { acquireAccountEncryptionTransitionFenceInTx, applyAccountEncryptionTransitionInTx } from '@/app/encryption/accountEncryptionTransition';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { AutomationSourceSelectorIdV1Schema, serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol';
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1, startHomeViewCheckResponsePathV1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { ASSIGNMENT_FIX_STARTER_KEY_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { createAutomationTrigger } from '@/app/automations/automationCrudService';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { startGrowthWorker } from '@/app/workers/growthWorker';
import { hostedAlertObservationEvent, hostedAlertReadingEvent } from '@/app/dataViews/hostedDataViewAlertRunEvents';
import { HOSTED_DATA_VIEW_LIMITS } from '@/app/dataViews/hostedDataViewEffect';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { KeyTree } from 'privacy-kit';
import { decryptString } from '@/modules/encrypt';
import { readHostedDataViewReport } from '@/app/dataViews/hostedDataViewReport';
import { inTx } from '@/storage/inTx';
import { logger } from '@/utils/logging/log';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { prepareInstalledBrokerEntry, prepareInstalledBrokerWithdrawal, verifyInstalledBrokerWithdrawalReceipt, withInstalledBrokerJobSigningSeed } from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import { prepareInstalledBrokerPermission, signInstalledBrokerPermissionWithdrawal } from '../../../../../ui/sources/sync/ops/actions/actionBrokerSchedulePermission';

import { createBrokerTestDatabase, signBrokerSignerChange } from './privateBroker.testFixture';

const historyRouter = vi.hoisted(() => ({ push: vi.fn<(href: unknown) => void>() }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('../../../../../ui/sources/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: historyRouter }).module;
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('../../../../../ui/sources/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('../../../../../ui/sources/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
import { sealBrokerEntrySecret } from './privateBrokerEntrySecret';
import { BROKER_SESSIONS_PATH } from './privateBrokerSessionContract';
import { BROKER_SOCIAL_MEDIA_PATH } from './privateBrokerSocialMedia';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

const postgresBoundary = vi.hoisted(() => ({ port: 0, calls: 0 }));
// Only the installed App may sign for an Account without encryption.
vi.mock('react-native', async original => {
    const module = await original<typeof import('react-native')>();
    return { ...module, Platform: { ...module.Platform, OS: 'ios' } };
});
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

const encryptedTelegramCase = 'sends encrypted Analytics crossings to one Telegram chat through the signed report job';

it.each([
    [encryptedTelegramCase, 'e2ee', false, false, undefined],
    ['delivers and reopens every point of an hourly chart', 'plain', false, false, undefined],
    ['refuses missing and oversized chart output from the generic report job', 'plain', false, false, undefined],
    ['shortens oversized tables and reports the retained row count in Telegram', 'plain', false, false, undefined],
    ['runs Show the result with a chart and table for a plain Account', 'plain', false, false, undefined],
    ['runs Show the result with a chart and table for an E2EE Account', 'e2ee', false, false, undefined],
    ['runs Show the result with a plain Account and no Channel', 'plain', false, false, undefined],
    ['runs Show the result with an E2EE Account and no Channel', 'e2ee', false, false, undefined],
    ['runs Show the result through App deletion for a plain Account', 'plain', false, false, undefined],
    ['runs Show the result through App deletion for an E2EE Account', 'e2ee', false, false, undefined],
    ['runs reviewed reports and private checks for an E2EE Account', 'e2ee', false, false, undefined],
    ['keeps private and shared notices when the optional Telegram Channel fails', 'plain', false, false, undefined],
    ['investigates the second cold breach only across comparable Home looks', 'plain', false, false, undefined],
    ['runs reviewed reports and private checks for a plain Account', 'plain', false, false, undefined],
    ['refuses cross-Account Analytics without an address (read)', 'e2ee', false, false, undefined],
    ['refuses cross-Account Analytics without an address (digest)', 'e2ee', false, false, undefined],
    ['shows a scheduled Analytics result on a single-Home Broker', 'plain', false, false, undefined],
    ['shows the preceding day in scheduled Analytics result History at midnight UTC', 'plain', false, false, undefined],
    ['shows the preceding day in scheduled Analytics result History at 09:00 UTC on the second day', 'plain', false, false, undefined],
    ['keeps the scheduled Analytics result for retention without a chart', 'plain', false, false, undefined],
    ['keeps the scheduled Analytics result for an unbucketed three-step funnel without a chart', 'plain', false, false, undefined],
    ['refuses a scheduled Analytics result at save on a shared Broker', 'plain', true, false, undefined],
    ['refuses unpinned Analytics on a worker shared by multiple Homes', 'plain', true, false, undefined],
    ['tells a plain Account about a crossing and recovery without a chat', 'plain', false, true, undefined],
    ['tells an E2EE Account about a crossing and recovery without a chat', 'e2ee', false, true, undefined],
    ['tells the shared viewer about the earlier crossing after the private Inbox fills', 'plain', false, true, 'inboxOnly'],
    ['drops plain crossing facts and curve from an owed notice after encryption turns on', 'plain', false, true, 'encryptionSwitch'],
    ['settles a full Inbox when the Channel delivered the alert', 'plain', false, false, 'withChannel'],
    ['pauses a private Home check until tomorrow and resumes with the same approval', 'e2ee', false, true, undefined, true],
    ['opens Home check History for a plain Account', 'plain', false, false, undefined, false, true],
    ['opens Home check History for an E2EE Account', 'e2ee', false, false, undefined, false, true],
    ['ends a saved Broker check when turning on encryption', 'plain', false, false, undefined, false, false, true],
    ['ends a saved Broker check when turning off encryption', 'e2ee', false, false, undefined, false, false, true],
] as const)('%s', async (_title, encryptionMode, storageHomeMismatch, inboxOnly, fullInbox, timedPause = false, historyOnly = false, switchMode = false) => {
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
    let failDatabaseLook = false;
    const listener = createServer(socket => {
        if (failDatabaseLook) {
            socket.destroy();
            return;
        }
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
    const analyticsUrl = `http://clickhouse-${randomUUID()}.test:8123`;
    const artifactStorageBytes = 60_000;
    const home = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, tempDirPrefix: 'broker-data-view-delivery-',
        env: {
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: '1',
            HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: analyticsUrl,
            HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 30, supporter: null, plans: [{
                id: 'pro', name: 'Pro', limits: {
                    sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null,
                    pinnedSessions: 500, artifactStorageBytes, voiceMinutesPerMonth: 60,
                    voiceConcurrentSessions: 2, hostedAnalyticsEventsPerMonth: 3,
                }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
            }], teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [] } }),
            HAPPIER_FEATURE_PLUGINS__ENABLED: '1',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://broker.example.test',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: randomBytes(32).toString('base64url'),
        } });
    try {
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Expected the Home identity');
        const recoverySecret = randomBytes(32);
        const binding = createSignedAccountContentBinding(undefined, tweetnacl.sign.keyPair.fromSeed(recoverySecret));
        const { id: accountId } = await db.account.create({ data: { encryptionMode, plan: 'pro', ...binding } });
        if (encryptionMode === 'e2ee') await enrollE2eeFixtureAccount(accountId, recoverySecret);
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const authority = { homeId, accountId, isCurrent: () => true,
            credentials: { token, secret: encodeBase64(recoverySecret, 'base64url') } };
        const keyId = 'delivery-key';
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId, publicKey, privateKey };
        const wrappingKey = { keyId, publicKey: encodeBase64(publicKey, 'base64url') };
        const brokerId = 'report-broker';
        const outgoing: string[] = [];
        const reportAttempts: FormData[] = [];
        const outgoingAlerts: string[] = [];
        const alertUsedReplacementBot: boolean[] = [];
        const replacementBotToken = '123456789:BBBBBBB_123456789012345678901234';
        const reportUsedReplacementBot: boolean[] = [];
        let telegramCalls = 0;
        let refuseChannel = false;
        const proofLifetimeMs = 55_000;
        const checkNowEnabled = !inboxOnly && fullInbox === undefined && !timedPause && !storageHomeMismatch;
        const restoreCutoff = Date.now();
        const broker = await createPrivateDeploymentBroker({
            databaseUrl: storage.url, brokerId, key, proofLifetimeMs,
            ...(checkNowEnabled ? { restoredAt: restoreCutoff - ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS } : {}),
            submissionTokens: [
                { homeId, token: home.envBase.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN! },
                ...(storageHomeMismatch ? [{ homeId: 'other-home', token: randomBytes(32).toString('base64url') }] : []),
            ],
            analyticsEnv: { HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: analyticsUrl },
            databaseEnv: { HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST: '{"hostnames":["127.0.0.1"],"cidrs":["127.0.0.0/8"]}' },
            resolveProviderAddresses: async () => ['1.1.1.1'],
            fetchProvider: async (target, init) => {
                telegramCalls += 1;
                const method = new URL(String(target)).pathname.split('/').at(-1);
                if (method === 'getMe') return Response.json({ ok: true, result: {
                    id: 123, is_bot: true, first_name: 'Report', username: 'HappierBot',
                } });
                if (method === 'sendDocument') {
                    if (_title === 'delivers and reopens every point of an hourly chart'
                        || _title === 'shortens oversized tables and reports the retained row count in Telegram') {
                        reportAttempts.push(await new Response(init?.body, { headers: init?.headers }).formData());
                    }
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
                    if (_title === encryptedTelegramCase) {
                        alertUsedReplacementBot.push(new URL(String(target)).pathname.includes(replacementBotToken));
                    }
                    if (refuseChannel) {
                        return Response.json({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' },
                            { status: 403 });
                    }
                    return Response.json({ ok: true, result: { message_id: outgoingAlerts.length } });
                }
                throw new Error(`Unexpected Telegram effect ${method}`);
            },
        });
        const api = createAuthenticatedTestApp({ authentication: 'real' });
        registerHomeBrokerRoutes(api);
        registerSavedSecretResourceRoutes(api);
        registerAutomationV3Routes(api);
        artifactsRoutes(api);
        registerWorkflowRunStorageRoutes(api);
        registerHostedDataViewRoutes(api, home.envBase);
        await api.ready();
        const retainedJobs = new Map<string, unknown>();
        const logSpies = (['fatal', 'error', 'warn', 'info', 'debug', 'trace'] as const).map(level => vi.spyOn(logger, level));
        let analyticsPartition: string | undefined;
        let analyticsReads = 0;
        let analyticsUnavailable = false;
        const observedValue = 641927;
        const limit = 753891;
        const hourMs = 3_600_000;
        const utcTime = (instant: number) => new Date(instant).toISOString().slice(11, 16);
        const correctClosedPeriod = inboxOnly && fullInbox === undefined && !timedPause;
        const dayMs = 24 * hourMs;
        const retentionReport = _title.includes('scheduled Analytics result for retention');
        const funnelReport = _title.includes('scheduled Analytics result for an unbucketed three-step funnel');
        const funnelEvents = ['signup', 'checkout_started', 'purchase'];
        const dailyHour = _title.includes('at midnight UTC') ? 0
            : _title.includes('at 09:00 UTC') || retentionReport || funnelReport ? 9 : undefined;
        const dailySchedule = dailyHour === undefined ? undefined
            : { kind: 'cron', scheduleExpr: `0 ${dailyHour} * * *`, everyMs: null, timezone: 'UTC' } as const;
        let requestedAnalyticsRange: { since: number; until: number } | undefined;
        let reportEventAt: number | undefined;
        const analyticsCadence = dailySchedule ? dayMs : correctClosedPeriod ? hourMs / 3 : inboxOnly ? hourMs / 2 : 4 * hourMs;
        let correctedPreviousPeriod = false;
        let relapseBucket: number | undefined;
        const severeLimit = observedValue - 2;
        const severeValue = observedValue - 3;
        let healthyBucket = 0;
        let overrideRuntime = false;
        const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
            const url = new URL(String(target));
            if (url.origin === analyticsUrl) {
                const sql = String(url.searchParams.get('query') ?? init?.body).trim();
                if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
                expect(url.searchParams.get('param_partition')).toBe(analyticsPartition);
                analyticsReads += 1;
                if (analyticsUnavailable) return new Response(null, { status: 503 });
                const since = Number(url.searchParams.get('param_since'));
                const until = Number(url.searchParams.get('param_until'));
                requestedAnalyticsRange = { since, until };
                if (retentionReport) {
                    expect(sql).toContain('WITH actor_days AS');
                    const cohortDay = Math.floor(since / dayMs);
                    return new Response(JSON.stringify({ cohortDay, dayOffset: 0, actors: 3, dau: 3, wau: 3, mau: 3 }));
                }
                if (funnelReport) {
                    expect(sql).toContain('ARRAY JOIN arrayEnumerate(times) AS step');
                    return new Response([7, 4, 2].map((actors, index) => JSON.stringify({
                        bucket: 0, step: index + 1, actors, median: index === 0 ? null : 1,
                        conversionMedian: index === 2 ? 2 : null,
                    })).join('\n'));
                }
                expect(sql).toContain('grouping(bucket)');
                if (reportEventAt !== undefined) {
                    const bucket = reportEventAt;
                    const included = bucket >= since && bucket < until;
                    return new Response([
                        { isTotal: 1, bucket: 0, events: included ? 7 : 0, actors: 0 },
                        ...(included ? [{ isTotal: 0, bucket, events: 7, actors: 0 }] : []),
                    ].map(row => JSON.stringify(row)).join('\n'));
                }
                return new Response([
                    { isTotal: 1, bucket: 0, events: limit * 2, actors: 0 },
                    ...Array.from({ length: 1 + Math.floor((Date.now() - healthyBucket) / hourMs) }, (_, offset) => {
                        const bucket = healthyBucket + offset * hourMs;
                        const low = inboxOnly ? offset === 1 || bucket === relapseBucket || (correctedPreviousPeriod && offset === 0)
                            : (_title === encryptedTelegramCase ? [4, 12, 20] : [4, 9, 17]).includes(offset);
                        const severe = !inboxOnly && _title !== encryptedTelegramCase && (offset === 10 || offset === 20);
                        return { isTotal: 0, bucket, events: low ? observedValue : severe ? severeValue : limit + 1, actors: 0 };
                    }),
                ].map(row => JSON.stringify(row)).join('\n'));
            }
            expect(url.host).toBe('broker.example.test');
            const payload = JSON.parse(String(init?.body));
            if (overrideRuntime && url.pathname === BROKER_JOBS_PATH_V1) {
                payload.runtime = { ...payload.runtime, includeFacts: true };
            }
            const response = await broker.app.inject({ method: 'POST', url: url.pathname + url.search,
                headers: Object.fromEntries(new Headers(init?.headers)), payload });
            if (url.pathname === BROKER_JOBS_PATH_V1) {
                const { occurrence } = JSON.parse(String(init?.body));
                if (occurrence) retainedJobs.set(occurrence.permission.permissionId, response.json());
            }
            return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
        });
        const pushToken = `ExponentPushToken[${randomUUID()}]`;
        let refusePhone = false;
        let failPhone = false;
        let noticeIdsAtFirstPhoneAttempt: string[] | undefined;
        let onPhoneAlert: (() => void) | undefined;
        const push = vi.spyOn(Expo.prototype, 'sendPushNotificationsAsync')
            .mockImplementation(async batch => Promise.all(batch.map(async message => {
                if (readPushTapRouteV1(message.data)?.topic === 'notify_me') {
                    onPhoneAlert?.();
                    if (failPhone) return { status: 'error', message: 'Unavailable', details: { error: 'InvalidCredentials' } } as const;
                    if (refusePhone && message.to === pushToken) {
                        refusePhone = false;
                        noticeIdsAtFirstPhoneAttempt = (await inbox()).map(notice => notice.id);
                        return { status: 'error', message: 'Unavailable', details: { error: 'MessageRateExceeded' } } as const;
                    }
                }
                return { status: 'ok', id: 'ticket' } as const;
            })));
        if (fullInbox !== 'inboxOnly') {
            await db.accountPushToken.create({ data: { accountId, token: pushToken } });
        }
        const noticeKind = deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 });
        const existingNotices = (await db.artifact.findMany({
            where: { accountId, kind: noticeKind }, select: { id: true },
        })).map(({ id }) => id);
        const inbox = (recipient = accountId) => db.artifact.findMany({
            where: { accountId: recipient, kind: noticeKind, id: { notIn: existingNotices } },
        });
        async function fillInboxBudget() {
            const filler = await db.artifact.create({ data: {
                id: randomUUID(), accountId, kind: 'fixture', header: new Uint8Array(), bodyVersion: 1,
                body: new Uint8Array(artifactStorageBytes), dataEncryptionKey: new Uint8Array(),
            } });
            const usage = await inTx(tx => readArtifactStorageUsageInTx(tx, { kind: 'account', accountId }));
            expect(usage.limitBytes).toBe(artifactStorageBytes);
            expect(usage.usedBytes).toBeGreaterThanOrEqual(artifactStorageBytes);
            return () => db.artifact.delete({ where: { id: filler.id } });
        }
        const phoneAlerts = () => push.mock.calls.flatMap(([batch]) => batch).filter(message => message.body);
        async function openNotice(notice: Awaited<ReturnType<typeof inbox>>[number], mode = encryptionMode, recipientAccountId = accountId) {
            const read = await readArtifactForCaller({ actorAccountId: recipientAccountId, artifactId: notice.id });
            if (!read.ok) throw new Error(read.error);
            const bytes = read.artifact;
            if (mode === 'plain') {
                return { header: decodePlainArtifactStoredContent(encodeBase64(bytes.header)),
                    body: decodePlainArtifactStoredContent(encodeBase64(bytes.body)) };
            }
            const dataKey = openEncryptedDataKeyEnvelopeV1({
                envelope: bytes.dataEncryptionKey, purpose: 'account-notice',
                recipient: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret))),
                kem: await loadXWingDraft11(),
            });
            if (!dataKey) throw new Error('Expected the requester to open the Inbox notice');
            const [header, body] = await Promise.all([
                openSessionDataKeyBundle(bytes.header, dataKey), openSessionDataKeyBundle(bytes.body, dataKey),
            ]);
            if (header.status !== 'authenticated' || body.status !== 'authenticated') throw new Error('Could not open the Inbox notice');
            return { header: header.value, body: body.value };
        }
        function readNoticeBody(stored: unknown) {
            if (typeof stored !== 'object' || stored === null || !('body' in stored) || typeof stored.body !== 'string') {
                throw new Error('Expected the Inbox body envelope');
            }
            return AccountNoticeArtifactBodyV1Schema.parse(JSON.parse(stored.body));
        }
        const queries = vi.spyOn(Pool.prototype, 'query');
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const post = (url: string, payload: object) => api.inject({
                method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload,
            });
            const readRunResult = (runId: string) => api.inject({
                method: 'GET', url: HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', runId),
                headers: { authorization: `Bearer ${token}` },
            });
            async function addEntry(purpose: 'data_view_query' | 'telegram_automation_result', secret: string,
                savedSecret = randomUUID(), revision = 1, signer = authority,
            ) {
                const entry = await prepareInstalledBrokerEntry(signer, {
                    brokerId, wrappingKey, entry: { entryId: randomUUID(), entryVersion: 1,
                        authenticationModeId: BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, destination: null, settings: {},
                        ref: { savedSecret, revision, purpose } }, secret,
                });
                if (!entry) throw new Error('Expected the App to seal the saved secret');
                const response = await post(HOME_BROKER_ENTRIES_PATH_V1, entry.enrollment);
                expect(response.statusCode, response.body).toBe(201);
                return { ...entry, savedSecret, purpose };
            }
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
            async function runDue(automationId: string, scheduledFor: number, expectedState: 'succeeded' | 'failed',
                restartAfterNotice = false,
            ) {
                vi.setSystemTime(scheduledFor);
                expect(await runAutomationScheduleWorkerPass({ now: new Date(scheduledFor) }))
                    .toMatchObject({ progressed: true, failed: false });
                let worker = startGrowthWorker({ env: home.envBase });
                const runWhere = { automationId, scheduledAt: new Date(scheduledFor) };
                try {
                    if (restartAfterNotice) {
                        let stopped: Promise<void> | undefined;
                        onPhoneAlert = () => { stopped = worker.stop(); };
                        await vi.waitFor(() => expect(stopped).toBeDefined(), { timeout: HOSTED_DATA_VIEW_LIMITS.queryTimeoutMs });
                        await stopped;
                        onPhoneAlert = undefined;
                        if (encryptionMode === 'plain') {
                            await db.automation.update({ where: { id: automationId }, data: { name: 'Renamed before Inbox retry' } });
                        }
                        const run = await db.automationRun.findFirstOrThrow({ where: runWhere });
                        expect(run.state).toBe('running');
                        const sendsBeforeReplay = outgoingAlerts.slice();
                        expect(sendsBeforeReplay).toHaveLength(1);
                        if (!run.leaseExpiresAt) throw new Error('Expected an unsettled Run lease');
                        vi.setSystemTime(run.leaseExpiresAt.getTime() + 1);
                        worker = startGrowthWorker({ env: home.envBase });
                        await vi.waitFor(async () => {
                            const replayed = await db.automationRun.findFirstOrThrow({ where: runWhere });
                            expect(replayed.state).toBe(expectedState);
                            expect(replayed.attempt).toBeGreaterThan(run.attempt);
                        }, { timeout: HOSTED_DATA_VIEW_LIMITS.queryTimeoutMs + 10_000 });
                        expect(outgoingAlerts).toEqual(sendsBeforeReplay);
                    }
                    return await vi.waitFor(async () => {
                        const run = await db.automationRun.findFirstOrThrow({
                            where: runWhere,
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
            async function readSettledReading(triggerId: string, runId: string) {
                const response = await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, { operation: 'readings', triggerIds: [triggerId] });
                expect(response.statusCode, response.body).toBe(200);
                const history = WorkflowRunReadingsResultV1Schema.parse(response.json());
                const settled = history.readingsByTriggerId[triggerId]?.find(look => look.runId === runId);
                if (!settled || !('reading' in settled)) throw new Error('Expected the settled numeric look');
                return settled.reading;
            }
            async function armDelivery(
                view: { id: string; revision: number },
                automationId: string,
                triggerId: string,
                startsAt: number,
                everyMs: number,
                brokerDelivery: object,
                name = 'Report',
                chart?: ReturnType<typeof encodeAnalyticsViewArtifact>,
                review: boolean | ((artifactId: string) => string | Promise<string>) = false,
                existingArtifact?: { id: string; headerVersion: number; bodyVersion: number; useChartRef?: boolean },
            ) {
                const schedule = dailySchedule ?? { kind: 'interval', everyMs, scheduleExpr: null, timezone: null };
                const viewArtifact = existingArtifact ?? await db.artifact.create({ data: {
                    id: randomUUID(), accountId, bodyVersion: view.revision,
                    ...(chart ? {
                        kind: deriveArtifactStoredKindV1(chart.header), headerVersion: 1,
                        header: decodeBase64(encodePlainArtifactStoredContent(chart.header)),
                        body: decodeBase64(encodePlainArtifactStoredContent({ body: chart.body })),
                        dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                    } : {
                        kind: 'fixture', header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
                    }),
                } });
                const chartRef = chart || existingArtifact?.useChartRef ? {
                    artifactId: viewArtifact.id,
                    revision: { headerVersion: viewArtifact.headerVersion, bodyVersion: viewArtifact.bodyVersion },
                } : undefined;
                const published = await post(HOSTED_DATA_VIEW_PUBLISH_PATH_V1, {
                    id: view.id, viewArtifactId: viewArtifact.id, viewRevision: view.revision, source: { kind: 'broker_delivery' },
                });
                expect(published.statusCode, published.body).toBe(200);
                const stored = await post('/v3/automations', {
                    automationId, name, enabled: true, assignments: [],
                    cloudDataView: { dataViewId: view.id, revision: view.revision },
                    observationOnly: { kind: 'observationOnly', templateVersion: 1,
                        brokerDelivery, ...(review ? { brokerDeliveryReview: typeof review === 'function' ? await review(viewArtifact.id) : 'YQ' } : {}) },
                    triggers: [{ triggerId, intervalStartsAt: startsAt, trigger: {
                        kind: 'schedule', enabled: true, schedule, ...(chartRef ? { chartRef } : {}),
                    } }],
                });
                expect(stored.statusCode, stored.body).toBe(200);
                expect(stored.json()).toMatchObject({ triggers: [{ nextRunAt: startsAt }] });
                return { ...stored.json<{ templateVersion: number; triggers: Array<{ revision: number }> }>(), viewArtifactId: viewArtifact.id };
            }
            if (_title === 'delivers and reopens every point of an hourly chart'
                || _title === 'refuses missing and oversized chart output from the generic report job'
                || _title === 'shortens oversized tables and reports the retained row count in Telegram') {
                const database = await addEntry('data_view_query', target.href);
                const telegram = await addEntry('telegram_automation_result', '123456789:AAAAAAA_123456789012345678901234');
                const everyMs = 15 * 60_000;
                const series = { periodColumn: 'period', measureColumn: 'amount', granularity: 'hour' } as const;

                async function armReport(sql: string, presentation: { series: typeof series } | { reportTable: true },
                    kind: 'read' | 'digest' = 'digest') {
                    const startsAt = (Math.floor(Date.now() / hourMs) + 1) * hourMs;
                    const view = { id: randomUUID(), revision: 1 };
                    const automationId = randomUUID();
                    const triggerId = randomUUID();
                    const permissionId = randomUUID();
                    const schedule = { kind: 'interval', everyMs, scheduleExpr: null, timezone: null } as const;
                    const operand = {
                        view,
                        source: { kind: 'database_query', engine: 'postgresql', entryDigest: database.entryDigest,
                            savedQuery: { rowId: randomUUID(), ownerAccountId: accountId, revision: 1 },
                            definition: { statement: { sql, parameters: [] },
                                connectionRef: { ownerAccountId: accountId, connectionId: randomUUID() }, parameters: [], ...presentation } },
                        delivery: { kind },
                        ...(kind === 'digest' ? { telegram: { entryDigest: telegram.entryDigest, destination: {
                            connection: { v: 1, connectionId: randomUUID(), providerConnectionKey: 'telegram-bot:123',
                                providerConfigVersion: 1, providerConfig: { botUsername: 'HappierBot', canReadAllGroupMessages: false },
                                credentialRef: { service: { pluginId: 'happier.channel.telegram', localId: 'telegram-bot' }, accountId: 'bot:123' } },
                            endpoint: { kind: 'direct', audience: 'direct', id: '456' },
                        } } } : {}),
                    };
                    const input = { sealedOperand: await sealBrokerEntrySecret(key,
                        createBrokerDataViewDeliveryOperandContextV1(permissionId, keyId), operand) };
                    const permission = await prepareInstalledBrokerPermission(authority, {
                        brokerId, wrappingKey, actionId, input, entries: kind === 'digest' ? [database, telegram] : [database],
                        permissionId, startsAt, endsAt: Number.MAX_SAFE_INTEGER,
                        subject: { kind: 'schedule', automationId, triggerId, triggerRevision: 0, schedule },
                    });
                    if (!permission) throw new Error('Expected the App to sign the report permission');
                    const enrolled = await post(HOME_BROKER_PERMISSIONS_PATH_V1, permission.enrollment);
                    expect(enrolled.statusCode, enrolled.body).toBe(201);
                    await armDelivery(view, automationId, triggerId, startsAt, everyMs, { brokerId, permission: permission.ref, input });
                    return { automationId, startsAt, view };
                }

                const limit = HOSTED_DATA_VIEW_LIMITS.outputBytesLimit;
                const start = Date.UTC(2026, 0, 1);
                const hourly = `SELECT to_char(TIMESTAMP '2026-01-01' + n * INTERVAL '1 hour', 'YYYY-MM-DD"T"HH24:MI:SS') AS period,
                    n::double precision AS amount FROM generate_series(0, 719) AS n ORDER BY n`;
                if (_title === 'delivers and reopens every point of an hourly chart') {
                    const { automationId, startsAt, view } = await armReport(hourly, { series });
                    const connections = postgresBoundary.calls;
                    const run = await runDue(automationId, startsAt, 'succeeded');
                    expect(postgresBoundary.calls).toBe(connections + 1);
                    expect(run).toMatchObject({ dataViewResultRowCount: 720, hostedDataViewDeliveryOutcome: 'delivered' });
                    expect(reportAttempts).toHaveLength(1);
                    expect(await (reportAttempts[0]!.get('document') as File).text()).toContain('data:image/');
                    const result = await readRunResult(run.id);
                    expect(result.statusCode, result.body).toBe(200);
                    expect(DatabaseStatementResultV1Schema.parse(result.json().projection).rows.map(row => row.cells[1]))
                        .toEqual(Array.from({ length: 720 }, (_, value) => ({ type: 'float', value })));
                    expect(readHostedDataViewReport({ ...view, accountId, outputBytesLimit: limit }, new Uint8Array(run.dataViewResultCiphertext!))
                        ?.preview.document.root).toMatchObject({
                        kind: 'chart', data: { kind: 'value', value: Array.from({ length: 720 }, (_, y) => ({
                            x: new Date(start + y * hourMs).toISOString(), y, partial: false,
                        })) },
                    });
                } else if (_title === 'refuses missing and oversized chart output from the generic report job') {
                    for (const [sql, errorCode] of [
                        ['SELECT 13 AS renamed_amount', 'data_view_result_unavailable'],
                        [hourly.replace('n::double precision AS amount', "n::double precision AS amount, repeat('x', 90) AS large_cell"),
                            'data_view_output_limit_exceeded'],
                    ]) {
                        const { automationId, startsAt } = await armReport(sql, { series });
                        const run = await runDue(automationId, startsAt, 'failed');
                        expect(run).toMatchObject({ errorCode, dataViewResultCiphertext: null });
                        expect((await readRunResult(run.id)).statusCode).toBe(409);
                    }
                    expect(telegramCalls).toBe(0);
                } else {
                    const sql = "SELECT n, 'row-' || n || repeat('x', 90) AS label FROM generate_series(1, 900) AS n ORDER BY n";
                    for (const kind of ['read', 'digest'] as const) {
                        const { automationId, startsAt, view } = await armReport(sql, { reportTable: true }, kind);
                        const run = await runDue(automationId, startsAt, 'succeeded');
                        const result = await readRunResult(run.id);
                        expect(result.statusCode, result.body).toBe(200);
                        const projection = DatabaseStatementResultV1Schema.parse(result.json().projection);
                        const count = projection.rows.length;
                        expect(count).toBeGreaterThan(100);
                        expect(count).toBeLessThan(900);
                        expect(run.dataViewResultRowCount).toBe(count);
                        expect(projection.completeness).toMatchObject({ complete: false });
                        expect(projection.rows.map(row => row.cells[0])).toEqual(
                            Array.from({ length: count }, (_, i) => ({ type: 'integer', value: String(i + 1) })));
                        if (kind === 'digest') {
                            const label = `Only the first ${count} rows`;
                            expect(reportAttempts).toHaveLength(1);
                            expect(reportAttempts[0]!.get('caption')).toContain(label);
                            expect(await (reportAttempts[0]!.get('document') as File).text()).toContain(label);
                            const report = readHostedDataViewReport({ ...view, accountId, outputBytesLimit: limit },
                                new Uint8Array(run.dataViewResultCiphertext!));
                            expect(report?.preview.document.root).toMatchObject({ kind: 'table', label });
                            expect(Buffer.byteLength(JSON.stringify(report))).toBeLessThanOrEqual(limit);
                        }
                    }
                }
                return;
            }
            if (_title.startsWith('runs Show the result')) {
                const reopensAfterRemoval = _title.includes('through App deletion');
                const comparesReports = _title.includes('with a chart and table');
                const usesAppReader = reopensAfterRemoval || comparesReports;
                const reportSigner = usesAppReader ? { ...authority, encryptionMode } : authority;
                const database = await addEntry('data_view_query', target.href, undefined, undefined, reportSigner);
                const startsAt = (Math.floor(Date.now() / hourMs) + 1) * hourMs;
                async function report(name = 'Report', createView?: (chart: ReturnType<typeof encodeAnalyticsViewArtifact>) => Promise<{ artifactId: string; revision: { headerVersion: number; bodyVersion: number } }>,
                    existingView?: { artifactId: string; revision: { headerVersion: number; bodyVersion: number } }, notBefore = startsAt,
                    databaseReport?: {
                        kind: 'read' | 'digest'; sql: string;
                        series?: { periodColumn: string; measureColumn: string; granularity: 'hour' };
                    },
                ) {
                    const scheduledFor = Math.max(notBefore, (Math.floor(Date.now() / hourMs) + 1) * hourMs);
                    const savedQuery = { rowId: randomUUID(), ownerAccountId: accountId, revision: 1 };
                    const artifact = existingView ?? await createView?.(encodeAnalyticsViewArtifact({
                        title: name, source: { kind: 'database-query', savedQuery },
                        presentation: databaseReport?.series ? { kind: 'chart', series: databaseReport.series } : { kind: 'table' },
                    }));
                    const revision = artifact?.revision.bodyVersion ?? 1;
                    const view = { id: artifact
                        ? deriveWorkflowReplacementId(['hosted-data-view/broker-delivery', accountId, artifact.artifactId, revision])
                        : randomUUID(), revision };
                    const delivery = existingView ? {
                        kind: 'alert', condition: { kind: 'threshold', seasonality: 'none', direction: 'below',
                            threshold: 1, cooldownMs: hourMs,
                            series: { kind: 'result', producer: { blockId: 'readSeries', scope: { kind: 'current' } }, path: [] } },
                    } as const : { kind: databaseReport?.kind ?? 'read' } as const;
                    const telegramEntry = delivery.kind === 'digest'
                        ? await addEntry('telegram_automation_result', '123456789:AAAAAAA_123456789012345678901234',
                            undefined, undefined, reportSigner) : undefined;
                    const automationId = randomUUID();
                    const triggerId = randomUUID();
                    const permissionId = randomUUID();
                    const schedule = { kind: 'interval', everyMs: hourMs, scheduleExpr: null, timezone: null } as const;
                    const answerKey = encryptionMode === 'e2ee' && delivery.kind !== 'digest' ? randomBytes(32) : undefined;
                    const operand = {
                        view,
                        source: { kind: 'database_query', engine: 'postgresql', entryDigest: database.entryDigest,
                            savedQuery,
                            definition: { statement: { sql: databaseReport?.sql ?? 'SELECT 13 AS visitors', parameters: [] },
                                connectionRef: { ownerAccountId: accountId, connectionId: randomUUID() }, parameters: [],
                                ...(databaseReport?.series ? { series: databaseReport.series }
                                    : delivery.kind === 'digest' ? { reportTable: true } : {}) } },
                        delivery,
                        ...(telegramEntry ? { telegram: { entryDigest: telegramEntry.entryDigest, destination: {
                            connection: { v: 1, connectionId: randomUUID(), providerConnectionKey: 'telegram-bot:123',
                                providerConfigVersion: 1, providerConfig: { botUsername: 'HappierBot', canReadAllGroupMessages: false },
                                credentialRef: { service: { pluginId: 'happier.channel.telegram', localId: 'telegram-bot' }, accountId: 'bot:123' } },
                            endpoint: { kind: 'direct', audience: 'direct', id: '456' },
                        } } } : {}),
                        ...(answerKey ? { answerKey: encodeBase64(answerKey, 'base64url') } : {}),
                    };
                    const input = { sealedOperand: await sealBrokerEntrySecret(key,
                        createBrokerDataViewDeliveryOperandContextV1(permissionId, keyId), operand) };
                    const permission = await prepareInstalledBrokerPermission(reportSigner, {
                        brokerId, wrappingKey, actionId, input, entries: telegramEntry ? [database, telegramEntry] : [database],
                        permissionId, startsAt: scheduledFor, endsAt: Number.MAX_SAFE_INTEGER,
                        subject: { kind: 'schedule', automationId, triggerId, triggerRevision: 0, schedule },
                    });
                    if (!permission) throw new Error('Expected the App to sign the report permission');
                    const enrolled = await post(HOME_BROKER_PERMISSIONS_PATH_V1, permission.enrollment);
                    expect(enrolled.statusCode, enrolled.body).toBe(201);
                    const { withdrawalSeed } = permission;
                    if (!withdrawalSeed) throw new Error('Expected the report permission to be withdrawable');
                    const sealReview = usesAppReader ? async (artifactId: string) => {
                        const payload = {
                            automationId, triggerId, artifactId, permission: permission.ref,
                            target: { dataViewId: view.id, revision: view.revision }, delivery,
                            receiptPublicKey: permission.receiptPublicKey, withdrawalSeed,
                            ...(answerKey ? { readingGrants: { [permissionId]: {
                                answerKey: encodeBase64(answerKey, 'base64url'), brokerId, homeId, triggerRevision: 0,
                            } } } : {}),
                        };
                        if (!answerKey) {
                            const signature = await withInstalledBrokerJobSigningSeed(reportSigner, false,
                                async (_home, seed) => encodeBase64(await signAccountMlDsa65(new TextEncoder().encode(
                                    createCanonicalJsonSigningInput({ domain: 'happier.data-view-delivery.review.v1', payload })), seed, randomBytes), 'base64url'));
                            if (!signature) throw new Error('Expected the App to have its plaintext Broker signer');
                            return JSON.stringify({ t: 'plain', v: payload, signature });
                        }
                        return JSON.stringify({
                            t: 'encrypted',
                            c: sealAccountScopedBlobCiphertext({
                                kind: 'plugin_collection_private_payload',
                                material: { type: 'legacy', secret: recoverySecret, contentRoot: deriveAccountContentRootV2(recoverySecret) },
                                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                                randomBytes, payload,
                            }),
                        });
                    } : false;
                    const armed = await armDelivery(view, automationId, triggerId, scheduledFor, hourMs,
                        { brokerId, permission: permission.ref, input }, name, undefined, sealReview, artifact && { id: artifact.artifactId, ...artifact.revision, useChartRef: !!existingView });
                    return { armed, artifact, scheduledFor, automationId, triggerId, permissionId, permissionRef: permission.ref, view, answerKey };
                }
                if (usesAppReader) {
                    const { captureLazyActionAccountContext } = await import('../../../../../ui/sources/sync/ops/actions/actionAccountContext');
                    const { createArtifactActionsClient } = await import('../../../../../ui/sources/components/artifacts/artifactActionsClient');
                    const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } =
                        await import('../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness');
                    const homes = createHomeGovernanceHarness();
                    installHomeGovernanceBoundaries(homes);
                    const { loadSyncSingletonForTests } = await import('../../../../../ui/sources/dev/testkit/harness/syncSingletonLoader');
                    await loadSyncSingletonForTests();
                    const { storage: appStorage } = await import('../../../../../ui/sources/sync/domains/state/storageStore');
                    const { getActiveServerSnapshot } = await import('../../../../../ui/sources/sync/domains/server/serverRuntime');
                    const { publishAppliedActiveServerSnapshot } = await import('../../../../../ui/sources/sync/runtime/orchestration/appliedActiveServerRuntime');
                    const { addSealingAccountHomeForTests } = await import('../../../../../ui/sources/dev/testkit/harness/accountResourceRecipient');
                    const { captureActiveServerAccountScopeLifetime } = await import('../../../../../ui/sources/sync/domains/scope/activeServerAccountScope');
                    const { openHostedDataViewRunResult } = await import('../../../../../ui/sources/sync/domains/workflows/hostedDataViewDeliveryBroker');
                    const { accountTriggerRemoval } = await import('../../../../../ui/sources/components/workflows/triggers/accountTriggerRows');
                    const { listWorkflowTriggerSets, removeWorkflowTrigger } = await import('../../../../../ui/sources/sync/domains/workflows/workflowTriggerActions');
                    const { createFrontDoorActionExecute } = await import('../../../../../ui/sources/sync/ops/actions/frontDoorRuntimeActionExecutor');
                    const { HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1 } = await import('@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1');
                    const { primeServerFeaturesSnapshot } = await import('../../../../../ui/sources/sync/api/capabilities/serverFeaturesClient');
                    const { createRootLayoutFeaturesResponse } = await import('../../../../../ui/sources/dev/testkit/fixtures/featureFixtures');
                    const config = await import('../../../../../ui/sources/sync/runtime/appConfig');
                    const installedBroker = vi.spyOn(config, 'loadAppConfig');
                    const previousStorage = appStorage.getState();
                    const previousServer = getActiveServerSnapshot();

                    async function app(name: string, mode = encryptionMode) {
                        const appToken = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
                        const serverUrl = `https://${name}.test`;
                        const sealingCredentials = { ...authority.credentials, token: appToken };
                        const options = { name, serverUrl, hostedEscrowEnabled: false, serverIdentityId: homeId, accountId };
                        const serverId = mode === 'e2ee' ? (await addSealingAccountHomeForTests(homes, {
                            ...options, credentials: sealingCredentials,
                        })).serverId : await homes.addHome({ ...options, credentials: { token: appToken } });
                        await homes.setActionPolicy(serverId, ['artifact.create', 'artifact.get', 'artifact.delete',
                            'workflow.trigger.list', 'workflow.trigger.remove', HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1], 'ui', 'allowed');
                        appStorage.getState().activateProfileScope({ serverId, accountId });
                        appStorage.setState({ settings: { ...appStorage.getState().settings, experiments: true,
                            featureToggles: { automations: true } } });
                        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
                        const accountLifetime = captureActiveServerAccountScopeLifetime();
                        if (!accountLifetime) throw new Error('Expected the App to have an active Account');
                        const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } },
                            capabilities: { serverIdentity: { serverIdentityId: homeId } } });
                        homes.answer(serverId, '/v1/features', { body: features });
                        homes.answer(serverId, '/v1/features/authenticated', { body: features });
                        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
                        installedBroker.mockReturnValue({ happierCloudBrokerPin: {
                            v: 1, brokerId, homeId, homeOrigin: serverUrl, wrappingKey, proofLifetimeMs,
                            callbackUrl: 'https://broker.example.test/v1/broker/oauth/callback',
                            appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
                        } });
                        const relayHome = (path: string) => homes.answer(serverId, path, {
                            select: async (_payload, { url, init }) => {
                                const { pathname, search } = new URL(url);
                                const reply = await api.inject({
                                    method: init?.method === 'POST' || init?.method === 'DELETE' ? init.method : 'GET',
                                    url: pathname + search, headers: Object.fromEntries(new Headers(init?.headers)),
                                    ...(typeof init?.body === 'string' ? { payload: init.body } : {}),
                                });
                                return { status: reply.statusCode, body: reply.body ? reply.json() : null };
                            },
                        });
                        for (const path of ['POST /v3/automations/query', 'POST /v1/artifacts', HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1]) {
                            relayHome(path);
                        }
                        const execute = createFrontDoorActionExecute();
                        const scope = { serverId, accountId };
                        const artifacts = createArtifactActionsClient(scope, execute);
                        return { accountLifetime, relayHome, execute, artifacts,
                            async createView(chart: ReturnType<typeof encodeAnalyticsViewArtifact>) {
                                // These Views already exist when the deletion journey begins.
                                const artifactId = randomUUID();
                                const kind = deriveArtifactStoredKindV1(chart.header);
                                const bodyEnvelope = { body: chart.body };
                                const content = encryptionMode === 'plain' ? {
                                    header: encodePlainArtifactStoredContent(chart.header),
                                    body: encodePlainArtifactStoredContent(bodyEnvelope),
                                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                                } : await (async () => {
                                    const { ArtifactEncryption } = await import('../../../../../ui/sources/sync/encryption/artifactEncryption');
                                    const { sealArtifactHeader } = await import('../../../../../ui/sources/sync/domains/artifacts/artifactSealedHeader');
                                    const account = await captureLazyActionAccountContext(serverId, undefined, undefined, scope);
                                    try {
                                        const { encryption } = await account.resolveAccountEncryption();
                                        if (!encryption) throw new Error('Expected the App to have the Account content key');
                                        const dataKey = ArtifactEncryption.generateDataEncryptionKey();
                                        const codec = new ArtifactEncryption(dataKey);
                                        return {
                                            header: await sealArtifactHeader(codec, artifactId, chart.header, { ownerAccountId: accountId }),
                                            body: await codec.encryptBody(bodyEnvelope),
                                            dataEncryptionKey: encodeBase64(await encryption.sealOwnResourceDataKey(dataKey,
                                                { custody: 'content-root', purpose: 'artifact' }), 'base64'),
                                        };
                                    } finally {
                                        account.dispose();
                                    }
                                })();
                                await db.artifact.create({ data: { id: artifactId, accountId, kind, headerVersion: 1, bodyVersion: 1,
                                    header: decodeBase64(content.header), body: decodeBase64(content.body),
                                    dataEncryptionKey: decodeBase64(content.dataEncryptionKey) } });
                                relayHome(`/v1/artifacts/${artifactId}`);
                                return { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } };
                            },
                            context: { surface: 'ui', serverId, expectedAccountId: accountId } as const };
                    }

                    async function openReport(device: Awaited<ReturnType<typeof app>>, runId: string) {
                        device.relayHome(HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', runId));
                        const response = await device.execute(HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1, { runId }, device.context);
                        if (!response.ok) return response;
                        const result = HostedDataViewReadResultV1Schema.parse(response.result);
                        return result.ok && 'sealedProjection' in result
                            ? await openHostedDataViewRunResult(result, device) : result;
                    }

                    async function brokerPermission(id: string) {
                        return (await storage.database.query(
                            "SELECT withdrawn, envelope IS NOT NULL AS live FROM broker_credential_binding WHERE target->'permission'->>'permissionId' = $1", [id],
                        )).rows;
                    }

                    async function deleteView(device: Awaited<ReturnType<typeof app>>, artifact: NonNullable<Awaited<ReturnType<typeof report>>['artifact']>) {
                        const { artifactId, revision } = artifact;
                        device.relayHome(`/v1/artifacts/${artifactId}`);
                        device.relayHome(`/v1/artifacts/${artifactId}/revision/${revision.headerVersion}/${revision.bodyVersion}`);
                        const removed = await device.artifacts.deleteArtifact({ artifactId, expectedRevision: revision }, { confirmed: true });
                        expect(removed, JSON.stringify(removed)).toMatchObject({ ok: true });
                    }

                    const expected = { ok: true, projection: { rows: [{ cells: [{ type: 'integer', value: '13' }] }] } };
                    try {
                        async function settle(armed: Awaited<ReturnType<typeof report>>) {
                            const now = Date.now();
                            try {
                                return await runDue(armed.automationId, armed.scheduledFor, 'succeeded');
                            } finally {
                                vi.setSystemTime(now);
                            }
                        }
                        async function scheduledIds(device: Awaited<ReturnType<typeof app>>) {
                            return (await listWorkflowTriggerSets({ scope: 'account_all' }, device)).map(set => set.automationId);
                        }
                        const first = await app('first-app');
                        if (comparesReports) {
                            const series = { periodColumn: 'period', measureColumn: 'amount', granularity: 'hour' } as const;
                            const hourly = (last: number, extraColumn = '') =>
                                `SELECT to_char(TIMESTAMP '2026-01-01' + n * INTERVAL '1 hour', 'YYYY-MM-DD"T"HH24:MI:SS') AS period,
                                    n::double precision AS amount ${extraColumn} FROM generate_series(1, ${last}) AS n ORDER BY n`;
                            const cases = [
                                { name: 'Kept chart', kind: 'read', sql: hourly(3), series, count: 3, node: 'chart' },
                                { name: 'Kept table', kind: 'read', sql: hourly(3), count: 3 },
                                { name: 'Delivered chart', kind: 'digest', sql: hourly(3), series, count: 3, node: 'chart' },
                                { name: 'Delivered table', kind: 'digest', sql: hourly(3), count: 3, node: 'table' },
                                { name: 'Unmappable chart', kind: 'read', sql: 'SELECT 13 AS amount', series, count: 1 },
                                { name: 'Snapshot exceeds retained budget', kind: 'read', sql: hourly(350, ", repeat('x', 45) AS large_cell"),
                                    series, count: 350 },
                            ] as const;
                            const completed = [];
                            for (const { name, count, ...definition } of cases) {
                                const armed = await report(name, first.createView, undefined, startsAt, definition);
                                const run = await settle(armed);
                                const raw = await readRunResult(run.id);
                                expect(raw.statusCode, raw.body).toBe(200);
                                expect('sealedProjection' in raw.json()).toBe(encryptionMode === 'e2ee' && definition.kind === 'read');
                                completed.push({ run, name, definition, count });
                            }
                            const reader = await app('fresh-report-reader');
                            for (const { run, name, definition, count } of completed) {
                                const result = HostedDataViewReadResultV1Schema.parse(await openReport(reader, run.id));
                                expect(result, name).toMatchObject({ ok: true, sourceKind: 'database_query', rowCount: count });
                                if (!result.ok || !('projection' in result)) throw new Error('Expected the reopened database report');
                                const table = DatabaseStatementResultV1Schema.parse(result.projection);
                                expect(table.rows).toHaveLength(count);
                                expect(table.completeness.complete).toBe(true);
                                if ('node' in definition) {
                                    expect.soft(result, name).toMatchObject({ reportSnapshot: {
                                        preview: { document: { root: { kind: definition.node,
                                            ...(definition.node === 'chart' ? { data: { kind: 'value', value: [1, 2, 3].map(y => ({
                                                x: new Date(Date.UTC(2026, 0, 1, y)).toISOString(), y, partial: false,
                                            })) } } : {}) },
                                        } },
                                    } });
                                } else {
                                    expect.soft(result, name).not.toHaveProperty('reportSnapshot');
                                }
                            }
                            expect(outgoing).toHaveLength(2);
                            return;
                        }
                        const withdrawn = await report('Withdraw placement', first.createView);
                        const withdrawnRun = await settle(withdrawn);
                        const check = await report('Number Check', undefined, withdrawn.artifact!, withdrawn.scheduledFor + 2 * hourMs);

                        const withdrawPlacement = async () => {
                            const removal = await post(homeDomainActionPathForMethod(HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1, 'POST'),
                                { viewArtifactId: withdrawn.artifact!.artifactId });
                            expect(removal.statusCode, removal.body).toBe(200);
                        };
                        await withdrawPlacement();
                        const savedView = await api.inject({
                            url: `/v1/artifacts/${withdrawn.artifact!.artifactId}`, headers: { authorization: `Bearer ${token}` },
                        });
                        expect(savedView.statusCode).toBe(200);
                        expect(await db.dataView.count({ where: { accountId, viewArtifactId: withdrawn.artifact!.artifactId } })).toBe(0);
                        expect(await openReport(first, withdrawnRun.id)).toMatchObject({ ok: false, errorCode: 'data_view_result_unavailable' });
                        expect(await scheduledIds(first)).toEqual(expect.arrayContaining([withdrawn.automationId, check.automationId]));
                        const consent = await post(HOSTED_DATA_VIEW_PUBLISH_PATH_V1, {
                            id: withdrawn.view.id, viewArtifactId: withdrawn.artifact!.artifactId,
                            viewRevision: withdrawn.view.revision, source: { kind: 'broker_delivery' },
                        });
                        expect(consent.statusCode, consent.body).toBe(200);
                        const next = await db.automationTrigger.findUniqueOrThrow({
                            where: { id: withdrawn.triggerId }, select: { nextRunAt: true },
                        });
                        if (!next.nextRunAt) throw new Error('Expected the same schedule to retain its next occurrence');
                        const renewedRun = await settle({ ...withdrawn, scheduledFor: next.nextRunAt.getTime() });
                        expect(await openReport(first, renewedRun.id)).toMatchObject(expected);
                        expect(await scheduledIds(first)).toEqual(expect.arrayContaining([withdrawn.automationId, check.automationId]));
                        await withdrawPlacement();
                        await deleteView(first, withdrawn.artifact!);
                        expect.soft(await scheduledIds(first), 'the withdrawn View has no published association').toEqual(
                            expect.arrayContaining([withdrawn.automationId, check.automationId]));

                        const retired = await report('Retired schedule', first.createView);
                        const retiredRun = await settle(retired);
                        const active = await report('Active schedule', first.createView);
                        const activeRun = await settle(active);
                        const other = await report('Unrelated View', first.createView);
                        const otherRun = await settle(other);
                        expect(await openReport(first, retiredRun.id), 'before schedule deletion').toMatchObject(expected);
                        first.relayHome(`/v3/automations/${retired.automationId}`);
                        const sets = await listWorkflowTriggerSets({ scope: 'account_all' }, first);
                        const scheduled = sets.find(set => set.automationId === retired.automationId);
                        if (!scheduled) throw new Error('Expected the App to list the saved schedule');
                        const removed = await removeWorkflowTrigger(accountTriggerRemoval(scheduled, scheduled.triggers[0]!.id),
                            { accountLifetime: first.accountLifetime, confirmed: true });
                        expect(removed).toMatchObject({ automationId: retired.automationId, deleted: true });
                        expect(await brokerPermission(retired.permissionId)).toEqual([{ withdrawn: true, live: false }]);

                        const storedSchedule = (automationId: string) => db.automation.findUniqueOrThrow({
                            where: { id: automationId }, select: { templateCiphertext: true, deletedAt: true, cloudDataViewId: true },
                        });
                        const retiredSchedule = await storedSchedule(retired.automationId);
                        const retiredDefinition = JSON.parse(retiredSchedule.templateCiphertext);
                        expect(retiredSchedule.deletedAt).not.toBeNull();
                        expect(retiredDefinition.brokerDeliveryReview).toEqual(expect.any(String));
                        expect.soft(retiredDefinition.brokerDelivery).not.toHaveProperty('input');

                        const second = await app('second-app');
                        expect(await scheduledIds(second)).not.toContain(retired.automationId);
                        const exact = await listWorkflowTriggerSets({
                            scope: 'account_inline', automationIds: [retired.automationId],
                        }, second);
                        expect.soft(exact).toEqual([]);
                        expect.soft(await openReport(second, retiredRun.id), 'after schedule deletion').toMatchObject(expected);
                        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
                        const outsiderToken = await createAccountTokenForTests(outsider.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
                        const refused = await api.inject({
                            url: HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', retiredRun.id),
                            headers: { authorization: `Bearer ${outsiderToken}` },
                        });
                        expect(refused.statusCode).toBe(404);

                        await deleteView(second, retired.artifact!);
                        expect(await openReport(second, retiredRun.id)).toMatchObject({ ok: false, errorCode: 'data_view_result_unavailable' });
                        expect(await brokerPermission(retired.permissionId)).toEqual([{ withdrawn: true, live: false }]);
                        expect(await scheduledIds(second)).not.toContain(retired.automationId);

                        expect(await scheduledIds(second)).toContain(active.automationId);
                        expect(await brokerPermission(active.permissionId)).toEqual([{ withdrawn: false, live: true }]);
                        await deleteView(second, active.artifact!);
                        expect(await openReport(second, activeRun.id)).toMatchObject({ ok: false, errorCode: 'data_view_result_unavailable' });
                        expect(await brokerPermission(active.permissionId)).toEqual([{ withdrawn: true, live: false }]);
                        expect(await scheduledIds(second)).not.toContain(active.automationId);

                        for (const automationId of [retired.automationId, active.automationId]) {
                            const schedule = await storedSchedule(automationId);
                            expect(schedule.deletedAt).not.toBeNull();
                            const definition = JSON.parse(schedule.templateCiphertext);
                            expect(definition).not.toHaveProperty('brokerDelivery');
                            expect(definition).not.toHaveProperty('brokerDeliveryReview');
                        }
                        const newHostedId = randomUUID();
                        const newerPublication = await post(HOSTED_DATA_VIEW_PUBLISH_PATH_V1, {
                            id: newHostedId, viewArtifactId: other.artifact!.artifactId,
                            viewRevision: other.view.revision, source: { kind: 'broker_delivery' },
                        });
                        expect(newerPublication.statusCode, newerPublication.body).toBe(200);
                        const reconciled = await api.inject({
                            method: 'PUT', url: `/v3/automations/${other.automationId}`,
                            headers: { authorization: `Bearer ${token}` },
                            payload: { expectedTemplateVersion: other.armed.templateVersion,
                                name: 'Unrelated View', description: null, enabled: true, assignments: [], removedTriggers: [],
                                cloudDataView: { dataViewId: newHostedId, revision: other.view.revision },
                                triggers: [{ kind: 'existing', triggerId: other.triggerId, expectedRevision: other.armed.triggers[0]!.revision }],
                            },
                        });
                        expect(reconciled.statusCode, reconciled.body).toBe(200);
                        expect((await storedSchedule(other.automationId)).cloudDataViewId).toBe(newHostedId);
                        expect.soft(await openReport(second, otherRun.id), 'after changing the current hosted ID').toMatchObject(expected);
                        expect(await brokerPermission(other.permissionId)).toEqual([{ withdrawn: false, live: true }]);
                        expect(await scheduledIds(second)).toContain(other.automationId);

                        if (encryptionMode === 'e2ee') {
                            const definition = JSON.parse((await storedSchedule(other.automationId)).templateCiphertext);
                            await inTx(async tx => {
                                const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'exclusive');
                                if (fence.status !== 'ready') throw new Error(fence.status);
                                expect(await applyAccountEncryptionTransitionInTx(tx, {
                                    accountId, expectedVersion: fence.account.version, toMode: 'plain',
                                    contentKey: { kind: 'preserve' },
                                })).toMatchObject({ mode: 'plain' });
                            });
                            // The App's mode migration can retain a plain history envelope for settled readings.
                            const sealedReview = JSON.stringify({ t: 'plain', v: {
                                automationId: other.automationId, triggerId: other.triggerId,
                                artifactId: other.artifact!.artifactId, permission: other.permissionRef,
                                readingGrants: { [other.permissionId]: {
                                    answerKey: encodeBase64(other.answerKey!, 'base64url'), brokerId, homeId, triggerRevision: 0,
                                } },
                            } });
                            await db.automation.update({ where: { id: other.automationId }, data: {
                                templateCiphertext: JSON.stringify({ ...definition,
                                    brokerDelivery: { brokerId, permission: other.permissionRef }, brokerDeliveryReview: sealedReview,
                                }),
                            } });

                            const url = HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', otherRun.id);
                            const person = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
                            const signedIn = await api.inject({ method: 'GET', url, headers: { authorization: `Bearer ${person}` } });
                            expect(signedIn.statusCode, signedIn.body).toBe(200);
                            expect(signedIn.json()).toMatchObject({ ok: true, review: { sealedReview } });

                            const scoped = await auth.createApiToken({
                                accountId, tokenId: randomUUID(), label: plainPrivateLabel('View result'),
                                grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1] } },
                            });
                            const result = await api.inject({ method: 'GET', url, headers: { authorization: `Bearer ${scoped.token}` } });
                            expect(result.statusCode, result.body).toBe(200);
                            expect(result.json()).toMatchObject({ ok: true, sealedProjection: signedIn.json().sealedProjection });
                            expect.soft(result.json()).not.toHaveProperty('review');
                            const secondOnPlain = await app('view-review-plain', 'plain');
                            expect(await openReport(secondOnPlain, otherRun.id)).toMatchObject(expected);
                        }
                    } finally {
                        installedBroker.mockRestore();
                        homes.reset();
                        appStorage.setState(previousStorage, true);
                        publishAppliedActiveServerSnapshot(previousServer);
                    }
                    return;
                }
                const { armed, automationId, triggerId, permissionId, view, answerKey } = await report();
                const encryptAtRest = vi.spyOn(KeyTree.prototype, 'symmetricEncrypt');
                const run = await runDue(automationId, startsAt, 'succeeded').then(settled => {
                    expect(encryptAtRest.mock.calls.filter(([namespace]) =>
                        Array.isArray(namespace) && namespace.includes(view.id) && namespace.at(-1) === 'result')).toHaveLength(1);
                    return settled;
                }).finally(() => encryptAtRest.mockRestore());
                const result = await readRunResult(run.id);
                expect(result.statusCode, result.body).toBe(200);
                if (encryptionMode === 'plain') {
                    expect(result.json()).toMatchObject({ ok: true, sourceKind: 'database_query', rowCount: 1,
                        projection: { rows: [{ cells: [{ type: 'integer', value: '13' }] }] } });
                } else {
                    const body = result.json();
                    expect(body).toMatchObject({ ok: true, automationId, triggerId, sealedProjection: { permissionId } });
                    expect(body).not.toHaveProperty('projection');
                    expect(body).not.toHaveProperty('rowCount');
                    expect(retainedJobs.get(permissionId)).not.toHaveProperty('result.projection');
                    const operationId = deriveBrokerScheduledJobOperationIdV1({
                        brokerId, homeId, accountId, permissionId, triggerId, triggerRevision: 0, actionId, scheduledFor: startsAt,
                    });
                    expect(openBrokerAnswerV1(answerKey!, operationId, BROKER_DATA_VIEW_RUN_ANSWER_KIND_V1,
                        body.sealedProjection.sealedAnswer, BrokerDataViewRunResultPayloadV1Schema)).toMatchObject({
                        rowCount: 1, projection: { sourceKind: 'database_query',
                            projection: { rows: [{ cells: [{ type: 'integer', value: '13' }] }] } },
                    });
                }
                const unrelated = await db.account.create({ data: { encryptionMode: 'plain' } });
                const unrelatedToken = await createAccountTokenForTests(unrelated.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
                const denied = await api.inject({
                    method: 'GET', url: HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', run.id),
                    headers: { authorization: `Bearer ${unrelatedToken}` },
                });
                expect(denied.statusCode, denied.body).toBe(404);

                const withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
                    brokerId, proofLifetimeMs, wrappingKey, entry: database,
                });
                if (!withdrawal) throw new Error('Expected the App to sign the saved-secret withdrawal');
                const ended = await broker.app.inject({
                    method: 'POST', url: BROKER_WITHDRAW_ENTRY_PATH_V1,
                    headers: { authorization: `Bearer ${home.envBase.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN}` }, payload: withdrawal,
                });
                expect(ended.statusCode, ended.body).toBe(200);
                const connections = postgresBoundary.calls;
                const refused = await runDue(automationId, startsAt + hourMs, 'failed');
                expect(refused.errorCode).toBe('broker_credential_withdrawn');
                expect(postgresBoundary.calls).toBe(connections);
                return;
            }
            if (historyOnly || switchMode) {
                const database = await addEntry('data_view_query', target.href);
                const startsAt = (Math.floor(Date.now() / hourMs) + 1) * hourMs;
                const view = { id: randomUUID(), revision: 1 };
                const privateAutomationId = randomUUID();
                const privateTriggerId = randomUUID();
                const permissionId = randomUUID();
                const schedule = { kind: 'interval', everyMs: hourMs, scheduleExpr: null, timezone: null } as const;
                const operand = {
                    view,
                    source: { kind: 'database_query', engine: 'postgresql', entryDigest: database.entryDigest,
                        savedQuery: { rowId: randomUUID(), ownerAccountId: accountId, revision: 1 },
                        definition: { statement: { sql: `SELECT TIMESTAMPTZ '${new Date(startsAt - hourMs).toISOString()}'
                            + hours * INTERVAL '1 hour' AS period, hours + 20 AS amount FROM generate_series(-12, 2) AS hours`,
                            parameters: [] }, connectionRef: { ownerAccountId: accountId, connectionId: randomUUID() },
                            parameters: [], series: { periodColumn: 'period', measureColumn: 'amount', granularity: 'hour' } } },
                    delivery: { kind: 'alert', condition: { kind: 'threshold', seasonality: 'none', direction: 'below',
                        threshold: 10, cooldownMs: 2 * hourMs,
                        series: { kind: 'result', producer: { blockId: 'readSeries', scope: { kind: 'current' } }, path: [] } } },
                };
                const input = { sealedOperand: await sealBrokerEntrySecret(key,
                    createBrokerDataViewDeliveryOperandContextV1(permissionId, keyId), operand) };
                const permission = await prepareInstalledBrokerPermission(authority, {
                    brokerId, wrappingKey, actionId, input, entries: [database], permissionId,
                    startsAt, endsAt: Number.MAX_SAFE_INTEGER,
                    subject: { kind: 'schedule', automationId: privateAutomationId, triggerId: privateTriggerId,
                        triggerRevision: 0, schedule },
                });
                if (!permission) throw new Error('Expected the App to sign the private check');
                expect((await post(HOME_BROKER_PERMISSIONS_PATH_V1, permission.enrollment)).statusCode).toBe(201);
                const pin = { brokerId, permission: permission.ref, input };
                const enrollment = await armDelivery(view, privateAutomationId, privateTriggerId, startsAt, hourMs, pin);
                const firstLook = await runDue(privateAutomationId, startsAt, 'succeeded');
                if (switchMode) {
                    const nextDue = startsAt + hourMs;
                    vi.setSystemTime(nextDue);
                    await runAutomationScheduleWorkerPass({ now: new Date(nextDue) });
                    const readings = () => db.automationRunEvent.findMany({
                        where: { run: { automationId: privateAutomationId },
                            type: { in: [hostedAlertObservationEvent, hostedAlertReadingEvent] } },
                        orderBy: { id: 'asc' }, select: { id: true },
                    });
                    const oldLooks = await readings();
                    expect(oldLooks).toHaveLength(1);
                    const workerId = 'account-switch';
                    const claim = await claimNextCloudAutomationRun({ workerId });
                    if (claim?.jobKind !== 'data_view_run') throw new Error('Expected the next saved check claim');
                    expect(await startCloudAutomationRun({ runId: claim.runId, attempt: claim.attempt, workerId })).toBe(true);
                    expect(await readHostedDataViewDeliveryForClaim({ claim, workerId })).toMatchObject({ kind: 'broker', pin });
                    const targetMode = encryptionMode === 'plain' ? 'e2ee' : 'plain';
                    await inTx(async tx => {
                        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'exclusive');
                        if (fence.status !== 'ready') throw new Error(fence.status);
                        expect(await applyAccountEncryptionTransitionInTx(tx, {
                            accountId, expectedVersion: fence.account.version, toMode: targetMode,
                            contentKey: { kind: 'preserve' },
                        })).toMatchObject({ mode: targetMode });
                    });

                    const beforeSql = postgresBoundary.calls;
                    expect(await readHostedDataViewDeliveryForClaim({ claim, workerId })).toMatchObject({ kind: 'refused' });
                    expect(await claimNextCloudAutomationRun({ workerId })).toBeNull();
                    expect(await readings()).toEqual(oldLooks);
                    expect(postgresBoundary.calls).toBe(beforeSql);
                    const saved = await db.automation.findUniqueOrThrow({ where: { id: privateAutomationId } });
                    expect(saved.enabled).toBe(false);
                    const trigger = enrollment.triggers[0]!;
                    expect(await db.automationTrigger.findUniqueOrThrow({ where: { id: privateTriggerId } }))
                        .toMatchObject({ enabled: true, nextRunAt: null });
                    const nextStartsAt = nextDue + hourMs;
                    const save = (brokerDelivery: typeof pin) => api.inject({
                        method: 'PUT', url: `/v3/automations/${privateAutomationId}`,
                        headers: { authorization: `Bearer ${token}` },
                        payload: {
                            name: 'Report', description: null, enabled: true, assignments: [], removedTriggers: [],
                            expectedTemplateVersion: saved.templateVersion,
                            cloudDataView: { dataViewId: view.id, revision: view.revision },
                            observationOnly: { kind: 'observationOnly', templateVersion: saved.templateVersion + 1, brokerDelivery },
                            triggers: [{ kind: 'existing', triggerId: privateTriggerId, expectedRevision: trigger.revision, enabled: true,
                                intervalStartsAt: nextStartsAt, trigger: { kind: 'schedule', schedule, advanceRevision: true } }],
                        },
                    });
                    const stale = await save(pin);
                    expect(stale.statusCode, stale.body).toBe(400);
                    expect(stale.body).toContain('data_view_rearm_required');

                    const newPermissionId = randomUUID();
                    const newInput = { sealedOperand: await sealBrokerEntrySecret(key,
                        createBrokerDataViewDeliveryOperandContextV1(newPermissionId, keyId), operand) };
                    const replacement = await prepareInstalledBrokerPermission(authority, {
                        brokerId, wrappingKey, actionId, input: newInput, entries: [database], permissionId: newPermissionId,
                        startsAt: nextStartsAt, endsAt: Number.MAX_SAFE_INTEGER,
                        subject: { kind: 'schedule', automationId: privateAutomationId, triggerId: privateTriggerId,
                            triggerRevision: trigger.revision + 1, schedule },
                    });
                    if (!replacement) throw new Error('Expected a new approval after saving again');
                    const approved = await post(HOME_BROKER_PERMISSIONS_PATH_V1, replacement.enrollment);
                    expect(approved.statusCode, approved.body).toBe(201);
                    const renewed = await save({ brokerId, permission: replacement.ref, input: newInput });
                    expect(renewed.statusCode, renewed.body).toBe(200);
                    await runDue(privateAutomationId, nextStartsAt, 'succeeded');
                    expect(await readings()).toHaveLength(oldLooks.length + 1);
                    return;
                }
                const secondLook = await runDue(privateAutomationId, startsAt + hourMs, 'succeeded');
                failDatabaseLook = true;
                const failedLook = await runDue(privateAutomationId, startsAt + 2 * hourMs, 'failed');
                failDatabaseLook = false;
                expect(failedLook.errorCode).toBe('database_connection_unavailable');
                const looks = [firstLook, secondLook, failedLook];
                const { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } =
                    await import('../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness');
                const homes = createHomeGovernanceHarness();
                installHomeGovernanceBoundaries(homes);
                const { loadSyncSingletonForTests } = await import('../../../../../ui/sources/dev/testkit/harness/syncSingletonLoader');
                const singleton = await loadSyncSingletonForTests();
                const { storage: appStorage } = await import('../../../../../ui/sources/sync/domains/state/storageStore');
                const { getActiveServerSnapshot } = await import('../../../../../ui/sources/sync/domains/server/serverRuntime');
                const { publishAppliedActiveServerSnapshot } = await import('../../../../../ui/sources/sync/runtime/orchestration/appliedActiveServerRuntime');
                const { standardCleanup, renderScreen } = await import('../../../../../ui/sources/dev/testkit');
                const { resetWorkflowLibraryReadsForTests } = await import('../../../../../ui/sources/components/workflows/library/workflowLibraryReads');
                const previousStorage = appStorage.getState();
                const previousServer = getActiveServerSnapshot();
                try {
                    const appToken = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
                    const sealingCredentials = { ...authority.credentials, token: appToken };
                    const credentials = encryptionMode === 'e2ee' ? sealingCredentials : { token: appToken };
                    const options = { name: 'Check History Home', serverUrl: 'http://check-history.test', hostedEscrowEnabled: false,
                        serverIdentityId: homeId, accountId, credentials };
                    const serverId = encryptionMode === 'e2ee'
                        ? (await (await import('../../../../../ui/sources/dev/testkit/harness/accountResourceRecipient'))
                            .addSealingAccountHomeForTests(homes, { ...options, credentials: sealingCredentials })).serverId
                        : await homes.addHome(options);
                    appStorage.getState().activateProfileScope({ serverId, accountId });
                    appStorage.setState({ settings: { ...appStorage.getState().settings, experiments: true,
                        featureToggles: { automations: true } } });
                    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
                    const { createRootLayoutFeaturesResponse } = await import('../../../../../ui/sources/dev/testkit/fixtures/featureFixtures');
                    const { primeServerFeaturesSnapshot } = await import('../../../../../ui/sources/sync/api/capabilities/serverFeaturesClient');
                    const features = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } },
                        capabilities: { serverIdentity: { serverIdentityId: homeId } } });
                    homes.answer(serverId, '/v1/features', { body: features });
                    homes.answer(serverId, '/v1/features/authenticated', { body: features });
                    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
                    const { captureActiveServerAccountScopeLifetime } = await import('../../../../../ui/sources/sync/domains/scope/activeServerAccountScope');
                    const accountLifetime = captureActiveServerAccountScopeLifetime();
                    expect(accountLifetime?.scope).toEqual({ serverId, accountId });
                    const routeReplies = new Array<{ status: number; error?: string }>();
                    for (const path of [WORKFLOW_RUN_STORAGE_HTTP_PATH,
                        ...looks.map(look => `/v3/automations/${privateAutomationId}/runs/${look.id}`)]) {
                        homes.answer(serverId, path, { select: async (_payload, { url, init }) => {
                            const { pathname, search } = new URL(url);
                            const reply = await api.inject({ method: init?.method === 'POST' ? 'POST' : 'GET',
                                url: pathname + search, headers: Object.fromEntries(new Headers(init?.headers)),
                                ...(typeof init?.body === 'string' ? { payload: init.body } : {}) });
                            const body = reply.json<{ error?: string }>();
                            routeReplies.push({ status: reply.statusCode, error: body.error });
                            return { status: reply.statusCode, body };
                        } });
                    }
                    const { WorkflowTriggerRunHistory } = await import('../../../../../ui/sources/components/workflows/triggers/WorkflowTriggerRunHistory');
                    const { readWorkflowRunTarget } = await import('../../../../../ui/sources/sync/domains/workflows/workflowRunRoute');
                    const { getAutomationRunDetail } = await import('../../../../../ui/sources/sync/api/automations/apiAutomations');
                    const readOccurrence = (path: string, init?: RequestInit) =>
                        homes.request(new URL(path, options.serverUrl).href, init);
                    const screen = await renderScreen(createElement(WorkflowTriggerRunHistory, {
                        automationId: privateAutomationId, triggerId: privateTriggerId, accountLifetime,
                    }));
                    for (const look of looks) {
                        const row = `workflow-run-row:${look.id}`;
                        await waitForHomeGovernance(() => expect(screen.findHostByTestId(row), JSON.stringify({
                            text: screen.getTextContent(), routes: homes.requests.map(request => request.path), routeReplies,
                        })).not.toBeNull());
                        await screen.pressByTestIdAsync(row);
                        const openedHref = historyRouter.push.mock.lastCall?.[0];
                        if (typeof openedHref !== 'string') throw new Error('Expected History to open a route');
                        const href = new URL(openedHref, options.serverUrl);
                        expect(href.searchParams.get('serverId')).toBe(serverId);
                        const target = readWorkflowRunTarget({ ...Object.fromEntries(href.searchParams),
                            runId: href.pathname.split('/').at(-1) });
                        if (target?.kind !== 'occurrence') throw new Error('Expected History to open an occurrence');
                        const detail = await getAutomationRunDetail(credentials, target.automationId, target.runId, { serverId, request: readOccurrence });
                        expect(detail).toMatchObject({ id: look.id, automationId: privateAutomationId, state: look.state,
                            hostedDataViewRun: true, errorCode: look.errorCode });
                    }
                    expect(homes.requestsFor(WORKFLOW_RUN_STORAGE_HTTP_PATH).map(request => request.input), JSON.stringify(routeReplies))
                        .not.toContainEqual(expect.objectContaining({ operation: 'get' }));
                    for (const look of looks) {
                        expect(screen.findHostByTestId(`workflow-run-result:${look.id}:retry`)).toBeNull();
                    }
                } finally {
                    await standardCleanup();
                    resetWorkflowLibraryReadsForTests();
                    await homes.reset();
                    singleton.dispose();
                    appStorage.setState(previousStorage, true);
                    publishAppliedActiveServerSnapshot(previousServer);
                    historyRouter.push.mockClear();
                }
                return;
            }
            async function createAnalyticsEnvironment(ownerAccountId: string) {
                const source = await inTx(tx => createProjectSourceInTx(tx, ownerAccountId, {
                    serverId: homeId, requestKey: randomUUID(), name: 'Analytics source', audience: [],
                }));
                if (!source.ok) throw new Error(source.error);
                const artifact = await db.artifact.create({ data: {
                    id: randomUUID(), accountId: ownerAccountId, kind: 'fixture', bodyVersion: 1,
                    header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
                } });
                return db.deploymentEnvironment.create({ data: {
                    contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
                    projectSourceId: source.source.id, createdByAccountId: ownerAccountId,
                    purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', telemetryEventsEnabled: true,
                } });
            }
            const analyticsEnvironment = await createAnalyticsEnvironment(accountId);
            const midnight = new Date(Date.now());
            midnight.setUTCHours(0, 0, 0, 0);
            const analyticsStartsAt = midnight.getTime() + (dailyHour === undefined ? 36 : 24 + dailyHour) * hourMs;
            healthyBucket = dailySchedule ? midnight.getTime() - dayMs : analyticsStartsAt - hourMs;
            const reportAt = dailySchedule ? analyticsStartsAt + dayMs : analyticsStartsAt;
            if (dailySchedule) reportEventAt = reportAt - dayMs + 5 * hourMs;
            analyticsPartition = `hosted:source:${analyticsEnvironment.projectSourceId}:${analyticsEnvironment.id}`;
            const analyticsView = { id: randomUUID(), revision: 1 };
            const analyticsAutomation = randomUUID();
            const analyticsTrigger = AutomationTriggerIdSchema.parse(randomUUID());
            const analyticsSubject = {
                kind: 'schedule', automationId: analyticsAutomation, triggerId: analyticsTrigger, triggerRevision: 0,
                schedule: dailySchedule ?? { kind: 'interval', everyMs: analyticsCadence, scheduleExpr: null, timezone: null },
            } as const;
            const analyticsQuery = { operation: 'trend', input: {
                serverId: homeId, environmentId: analyticsEnvironment.id,
                since: healthyBucket, until: dailySchedule ? healthyBucket + dayMs : analyticsStartsAt, bucketMs: hourMs, event: 'signup',
            } } as const;
            const analyticsRule = {
                kind: 'alert', condition: { kind: 'threshold', seasonality: 'none', direction: 'below', threshold: limit, severeThreshold: severeLimit,
                    cooldownMs: hourMs, ...(correctClosedPeriod && encryptionMode === 'plain' && { notifyOnMissingUpdates: true }),
                    series: { kind: 'result', producer: { blockId: 'readSeries', scope: { kind: 'current' } }, path: [] } },
                ...(encryptionMode === 'plain' ? { includeFacts: true } : {}),
            } as const;
            const analyticsAuthority = { ...authority, encryptionMode };
            async function analyticsApproval(
                environment: typeof analyticsEnvironment,
                details: {
                    replaces?: { permissionId: string; permissionDigest: string };
                    source?: object;
                    signer?: typeof authority;
                    triggerRevision?: number;
                    startsAt?: number;
                    endsAt?: number;
                    view?: { id: string; revision: number };
                    answerKey?: Uint8Array;
                    read?: true;
                    telegram?: Readonly<{
                        entry: Awaited<ReturnType<typeof addEntry>>;
                        destination: NonNullable<BrokerDataViewDeliveryOperandV1['telegram']>['destination'];
                    }>;
                } = {},
            ) {
                const permissionId = randomUUID();
                const address = { projectId: environment.projectSourceId, environmentId: environment.id };
                const { telegram } = details;
                const operand = { view: details.view ?? analyticsView, delivery: details.read ? { kind: 'read' } : analyticsRule,
                    ...(telegram ? { telegram: { entryDigest: telegram.entry.entryDigest, destination: telegram.destination } } : {}),
                    ...(details.answerKey ? { answerKey: encodeBase64(details.answerKey, 'base64url') } : {}),
                    source: details.source ?? {
                    kind: 'analytics_view', ...address,
                    definition: { ...analyticsQuery, input: { ...analyticsQuery.input, environmentId: environment.id }, measure: 'events' },
                } };
                const sealedOperand = await sealBrokerEntrySecret(key, createBrokerDataViewDeliveryOperandContextV1(permissionId, keyId), operand);
                const input = { sealedOperand };
                return { input, approval: await prepareInstalledBrokerPermission(details.signer ?? analyticsAuthority, {
                    brokerId, wrappingKey, actionId, input, entries: telegram ? [telegram.entry] : [], permissionId,
                    privateAnalytics: { address, sealedInput: sealedOperand },
                    startsAt: details.startsAt ?? analyticsStartsAt, endsAt: details.endsAt ?? Number.MAX_SAFE_INTEGER,
                    subject: { ...analyticsSubject, triggerRevision: details.triggerRevision ?? analyticsSubject.triggerRevision },
                    ...(details.replaces ? { replaces: details.replaces, withdrawsPredecessor: true } : {}),
                }) };
            }
            if (_title.startsWith('refuses cross-Account Analytics')) {
                const other = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
                const environment = await createAnalyticsEnvironment(other.id);
                const address = { projectId: environment.projectSourceId, environmentId: environment.id };
                analyticsPartition = `hosted:source:${address.projectId}:${address.environmentId}`;
                const telegram = await addEntry('telegram_automation_result', '123456789:AAAAAAA_123456789012345678901234');
                const kind = _title.endsWith('(digest)') ? 'digest' : 'read';
                async function approvalFor(includeAddress: boolean) {
                    const permissionId = randomUUID();
                    const operand = {
                        view: analyticsView, delivery: { kind },
                        source: { kind: 'analytics_view', ...address, definition: {
                            ...analyticsQuery, input: { ...analyticsQuery.input, environmentId: environment.id }, measure: 'events',
                        } },
                        ...(kind === 'digest' ? { telegram: { entryDigest: telegram.entryDigest, destination: {
                            connection: { v: 1, connectionId: randomUUID(), providerConnectionKey: 'telegram-bot:123',
                                providerConfigVersion: 1, providerConfig: { botUsername: 'HappierBot', canReadAllGroupMessages: false },
                                credentialRef: { service: { pluginId: 'happier.channel.telegram', localId: 'telegram-bot' }, accountId: 'bot:123' } },
                            endpoint: { kind: 'direct', audience: 'direct', id: '456' },
                        } } } : {}),
                    };
                    const sealedOperand = await sealBrokerEntrySecret(key, createBrokerDataViewDeliveryOperandContextV1(permissionId, keyId), operand);
                    const input = { sealedOperand };
                    const approval = await prepareInstalledBrokerPermission(analyticsAuthority, {
                        brokerId, wrappingKey, actionId, input, entries: [telegram], permissionId,
                        ...(includeAddress ? { privateAnalytics: { address, sealedInput: sealedOperand } } : {}),
                        startsAt: analyticsStartsAt, endsAt: Number.MAX_SAFE_INTEGER, subject: analyticsSubject,
                    });
                    if (!approval) throw new Error('Expected the App to sign the scheduled permission');
                    return { input, approval };
                }
                const withAddress = await approvalFor(true);
                const rejected = await post(HOME_BROKER_PERMISSIONS_PATH_V1, withAddress.approval.enrollment);
                expect(rejected.statusCode, rejected.body).toBe(403);
                expect(rejected.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });

                const { input, approval } = await approvalFor(false);
                const registered = await post(HOME_BROKER_PERMISSIONS_PATH_V1, approval.enrollment);
                expect(registered.statusCode, registered.body).toBe(201);
                vi.setSystemTime(analyticsStartsAt);
                const telegramBefore = telegramCalls;
                const result = await post(HOME_BROKER_JOBS_PATH_V1, {
                    occurrence: { v: 1, kind: 'schedule', brokerId, homeId, ownerAccountId: accountId,
                        permission: approval.ref, actionId, scheduledFor: analyticsStartsAt },
                    input,
                });
                expect(result.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                expect(relay.mock.calls.filter(([url]) => new URL(String(url)).origin === analyticsUrl)).toHaveLength(0);
                expect(telegramCalls).toBe(telegramBefore);
                return;
            }
            if (_title.includes('scheduled Analytics result')) {
                const { input, approval } = await analyticsApproval(analyticsEnvironment, {
                    read: true,
                    ...(retentionReport ? { source: {
                        kind: 'analytics_view', projectId: analyticsEnvironment.projectSourceId, environmentId: analyticsEnvironment.id,
                        definition: { operation: 'retention', input: {
                            serverId: homeId, environmentId: analyticsEnvironment.id, since: healthyBucket,
                            until: healthyBucket + dayMs, dayOffsets: [0],
                        } },
                    } } : funnelReport ? { source: {
                        kind: 'analytics_view', projectId: analyticsEnvironment.projectSourceId, environmentId: analyticsEnvironment.id,
                        definition: { operation: 'funnel', measure: 'conversionFromStart', input: {
                            serverId: homeId, environmentId: analyticsEnvironment.id, since: healthyBucket,
                            until: healthyBucket + dayMs, steps: funnelEvents.map((event) => ({ event })),
                        } },
                    } } : {}),
                });
                if (!approval) throw new Error('Expected the App to sign the Analytics report permission');
                const registered = await post(HOME_BROKER_PERMISSIONS_PATH_V1, approval.enrollment);
                if (storageHomeMismatch) {
                    expect(registered.statusCode, registered.body).toBe(403);
                    expect(registered.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                    expect(analyticsReads).toBe(0);
                } else {
                    expect(registered.statusCode, registered.body).toBe(201);
                    await armDelivery(analyticsView, analyticsAutomation, analyticsTrigger, analyticsStartsAt, analyticsCadence, {
                        brokerId, permission: approval.ref, input,
                    });
                    const first = await runDue(analyticsAutomation, analyticsStartsAt, 'succeeded');
                    const run = dailySchedule ? await runDue(analyticsAutomation, reportAt, 'succeeded') : first;
                    const result = await readRunResult(run.id);
                    expect(result.statusCode, result.body).toBe(200);
                    const body = result.json();
                    expect(body).toMatchObject({ ok: true, sourceKind: 'analytics_view' });
                    expect(requestedAnalyticsRange).toEqual({ since: reportAt - (dailySchedule ? dayMs : hourMs), until: reportAt });
                    if (retentionReport) {
                        expect(body).toMatchObject({ rowCount: 1, projection: { cohorts: [{
                            at: Math.floor((reportAt - dayMs) / dayMs) * dayMs, actors: 3,
                            retention: [{ dayOffset: 0, actors: 3, rate: 1 }],
                        }] } });
                        expect(body).not.toHaveProperty('reportSnapshot');
                    } else if (funnelReport) {
                        expect(body).toMatchObject({ rowCount: 3, projection: {
                            steps: funnelEvents.map((event, index) => ({ event, actors: [7, 4, 2][index] })),
                            medianSecondsToConvert: 2,
                        } });
                        expect(body).not.toHaveProperty('reportSnapshot');
                    } else if (dailySchedule) {
                        expect(body).toMatchObject({
                            projection: { totalEvents: 7 },
                            reportSnapshot: {
                                view: analyticsView, asOf: new Date(reportAt).toISOString(),
                                preview: { document: { root: { data: { value: Array.from({ length: 24 }, (_, hour) => ({
                                    x: new Date(reportAt - dayMs + hour * hourMs).toISOString(), y: hour === 5 ? 7 : 0,
                                })) } } } },
                            },
                        });
                    } else {
                        expect(body).toMatchObject({ projection: { totalEvents: limit * 2 }, reportSnapshot: { view: analyticsView } });
                    }
                }
                return;
            }
            if (_title === encryptedTelegramCase) {
                const botToken = '123456789:AAAAAAA_123456789012345678901234';
                const entry = await addEntry('telegram_automation_result', botToken);
                const destination = {
                    connection: { v: 1, connectionId: randomUUID(), providerConnectionKey: 'telegram-bot:123',
                        providerConfigVersion: 1, providerConfig: { botUsername: 'HappierBot', canReadAllGroupMessages: false },
                        credentialRef: { service: { pluginId: 'happier.channel.telegram', localId: 'telegram-bot' }, accountId: 'bot:123' } },
                    endpoint: { kind: 'direct', audience: 'direct', id: '456' },
                } as const;
                const { input, approval } = await analyticsApproval(analyticsEnvironment, { telegram: { entry, destination } });
                if (!approval?.withdrawalSeed) throw new Error('Expected the App to sign the Analytics report with the chosen chat');
                const enrolled = await post(HOME_BROKER_PERMISSIONS_PATH_V1, approval.enrollment);
                expect(enrolled.statusCode, enrolled.body).toBe(201);
                const armed = await armDelivery(analyticsView, analyticsAutomation, analyticsTrigger, analyticsStartsAt, analyticsCadence, {
                    brokerId, permission: approval.ref, input,
                });
                await runDue(analyticsAutomation, analyticsStartsAt, 'succeeded');
                expect(outgoingAlerts).toHaveLength(0);

                const firstCrossing = analyticsStartsAt + analyticsCadence;
                const first = await runDue(analyticsAutomation, firstCrossing, 'succeeded');
                const expectCrossingMessage = (at: number, message: string | undefined) => {
                    const periodEnd = new Date(at).toISOString();
                    expect(message).toContain(String(observedValue));
                    expect(message).toContain(`${periodEnd.slice(0, 10)} ${periodEnd.slice(11, 16)} UTC`);
                };
                expect(await readSettledReading(analyticsTrigger, first.id)).toMatchObject({
                    outcome: 'crossed', period: { from: firstCrossing - hourMs, to: firstCrossing }, told: true,
                });
                expect(outgoingAlerts).toHaveLength(1);
                expect(alertUsedReplacementBot).toEqual([false]);
                expectCrossingMessage(firstCrossing, outgoingAlerts[0]);
                const notices = await inbox();
                expect(notices).toHaveLength(1);
                const notice = await openNotice(notices[0]!);
                expect(notice.header).toMatchObject({ title: 'Your alert was reached', type: 'blocked' });
                expect(JSON.stringify(notice)).not.toContain(String(observedValue));
                expect(phoneAlerts()).toEqual([expect.objectContaining({ to: pushToken, title: 'Happier', body: 'Your alert was reached.' })]);
                expect(JSON.stringify(phoneAlerts())).not.toContain(String(observedValue));

                const replay = await post(HOME_BROKER_JOBS_PATH_V1, {
                    occurrence: { v: 1, kind: 'schedule', brokerId, homeId, ownerAccountId: accountId, permission: approval.ref,
                        actionId, scheduledFor: firstCrossing },
                    input,
                });
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toMatchObject({ ok: true, result: { decision: 'deliver', channel: { kind: 'delivered' } } });
                expect(outgoingAlerts).toHaveLength(1);
                expect(await inbox()).toHaveLength(1);

                const recoveryAt = firstCrossing + analyticsCadence;
                const successor = await changeSavedSecret(entry, botToken, replacementBotToken);
                if (!successor) throw new Error('Expected the replacement token to be saved');
                const revision = armed.triggers[0]!.revision;
                const { input: renewedInput, approval: renewed } = await analyticsApproval(analyticsEnvironment, {
                    telegram: { entry: successor, destination }, replaces: approval.ref, triggerRevision: revision + 1, startsAt: recoveryAt,
                });
                if (!renewed) throw new Error('Expected the App to renew the existing report with the new token');
                const staged = await post(HOME_BROKER_PERMISSIONS_PATH_V1, renewed.enrollment);
                expect(staged.statusCode, staged.body).toBe(201);
                const updated = await api.inject({
                    method: 'PUT', url: `/v3/automations/${analyticsAutomation}`, headers: { authorization: `Bearer ${token}` },
                    payload: {
                        name: 'Analytics check', description: null, enabled: true, assignments: [], removedTriggers: [],
                        expectedTemplateVersion: armed.templateVersion,
                        cloudDataView: { dataViewId: analyticsView.id, revision: analyticsView.revision },
                        observationOnly: { kind: 'observationOnly', templateVersion: armed.templateVersion + 1,
                            brokerDeliveryReview: 'YQ',
                            brokerDelivery: { brokerId, permission: renewed.ref, input: renewedInput } },
                        triggers: [{ kind: 'existing', triggerId: analyticsTrigger, expectedRevision: revision, enabled: true,
                            intervalStartsAt: recoveryAt, trigger: { kind: 'schedule', schedule: analyticsSubject.schedule, advanceRevision: true } }],
                    },
                });
                expect(updated.statusCode, updated.body).toBe(200);
                expect(updated.json()).toMatchObject({ triggers: [{ revision: revision + 1, nextRunAt: recoveryAt }] });
                const withdrawal = await signInstalledBrokerPermissionWithdrawal({ v: 1, brokerId, homeId,
                    ownerAccountId: accountId, ...approval.ref }, approval.withdrawalSeed);
                if (!withdrawal) throw new Error('Expected the App to withdraw the previous review');
                expect((await post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal)).statusCode).toBe(200);

                await runDue(analyticsAutomation, recoveryAt, 'succeeded');
                const nextCrossing = recoveryAt + analyticsCadence;
                const next = await runDue(analyticsAutomation, nextCrossing, 'succeeded');
                expect(await readSettledReading(analyticsTrigger, next.id)).toMatchObject({ outcome: 'crossed', told: true });
                expect(alertUsedReplacementBot).toEqual([false, true, true]);
                expectCrossingMessage(nextCrossing, outgoingAlerts[2]);

                await runDue(analyticsAutomation, nextCrossing + analyticsCadence, 'succeeded');
                const refusedAt = nextCrossing + 2 * analyticsCadence;
                refuseChannel = true;
                const refused = await runDue(analyticsAutomation, refusedAt, 'failed');
                expect(refused.errorCode).toBe('hosted_data_view_alert_not_delivered');
                expect(retainedJobs.get(renewed.ref.permissionId)).toMatchObject({
                    ok: true, result: { decision: 'deliver', channel: { kind: 'failed' } },
                });
                expect(alertUsedReplacementBot).toEqual([false, true, true, true, true]);
                expectCrossingMessage(refusedAt, outgoingAlerts[4]);

                const nextPlannedTime = refusedAt + analyticsCadence;
                const before = { reads: analyticsReads, attempts: outgoingAlerts.length, runs: await db.automationRun.count({ where: { automationId: analyticsAutomation } }) };
                vi.setSystemTime(nextPlannedTime - 1);
                expect(await runAutomationScheduleWorkerPass({ now: new Date() }))
                    .toMatchObject({ progressed: false, failed: false, nextDueAt: new Date(nextPlannedTime) });
                expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
                expect({ reads: analyticsReads, attempts: outgoingAlerts.length, runs: await db.automationRun.count({ where: { automationId: analyticsAutomation } }) })
                    .toEqual(before);
                expect(await db.automationRun.findUnique({ where: { id: refused.id } })).toMatchObject({ state: 'failed', attempt: refused.attempt });
                return;
            }

            const readingAnswerKey = encryptionMode === 'e2ee' && !inboxOnly ? randomBytes(32) : undefined;
            const { input: analyticsInput, approval } = await analyticsApproval(analyticsEnvironment, { answerKey: readingAnswerKey });
            if (!approval) throw new Error('Expected the App to sign an Analytics alert without entries');
            const enrollment = approval.enrollment;
            if (!('privateAnalytics' in enrollment.permission) || !enrollment.permission.privateAnalytics) throw new Error('Missing Analytics approval');
            const otherKey = randomBytes(32);
            const signPermission = async (permission: typeof enrollment.permission) => ({
                permission, signature: encodeBase64(await signAccountMlDsa65(createBrokerPermissionSigningInputV1(permission), otherKey, randomBytes), 'base64url'),
            });
            const wrongSigner = await post(HOME_BROKER_PERMISSIONS_PATH_V1, { ...enrollment, ...await signPermission(enrollment.permission) });
            expect(wrongSigner.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
            const installedAccount = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
            if (!inboxOnly) {
                await db.accountPushToken.create({ data: { accountId: installedAccount.id, token: `ExponentPushToken[${randomUUID()}]` } });
            }
            const otherAnalytics = await analyticsApproval(await createAnalyticsEnvironment(installedAccount.id));
            expect((await post(HOME_BROKER_PERMISSIONS_PATH_V1, otherAnalytics.approval!.enrollment)).statusCode).toBe(403);
            const databaseWithoutEntry = await analyticsApproval(analyticsEnvironment, { source: {
                kind: 'database_query', engine: 'postgresql', savedQuery: { ownerAccountId: accountId, rowId: randomUUID(), revision: 1 },
                definition: {}, entryDigest: 'a'.repeat(64),
            } });
            expect((await post(HOME_BROKER_PERMISSIONS_PATH_V1, databaseWithoutEntry.approval!.enrollment)).statusCode).toBe(403);
            const mixed = { ...enrollment.permission, entries: [{ entryDigest: 'a'.repeat(64) }] };
            expect((await post(HOME_BROKER_PERMISSIONS_PATH_V1, { ...enrollment, ...await signPermission(mixed) })).statusCode).toBe(403);
            const registered = await post(HOME_BROKER_PERMISSIONS_PATH_V1, enrollment);
            if (storageHomeMismatch) {
                expect(registered.statusCode, registered.body).toBe(403);
                expect(analyticsReads).toBe(0);
                return;
            }
            expect(registered.statusCode, registered.body).toBe(201);
            const viewTitle = 'Orders per day';
            const sharedChart = encryptionMode === 'plain' && (fullInbox === undefined || fullInbox === 'inboxOnly')
                ? encodeAnalyticsViewArtifact({
                    title: viewTitle, hostedDataViewId: analyticsView.id,
                    source: { kind: 'product-analytics', query: analyticsQuery },
                    presentation: { kind: 'chart', measure: 'events' },
                }) : undefined;
            const armedAnalytics = await armDelivery(analyticsView, analyticsAutomation, analyticsTrigger, analyticsStartsAt, analyticsCadence, {
                brokerId, permission: approval.ref, input: analyticsInput,
            }, encryptionMode === 'plain' ? viewTitle : 'Automation', sharedChart, encryptionMode === 'plain' && correctClosedPeriod);
            if (sharedChart) {
                await makeShareEligibleForTest(accountId, installedAccount.id);
                const grant = await inTx(tx => setArtifactAccessGrantInTx(tx, {
                    actorAccountId: accountId, artifactId: armedAnalytics.viewArtifactId,
                    principal: { kind: 'account', accountId: installedAccount.id }, accessLevel: 'view',
                }));
                expect(grant).toMatchObject({ ok: true });
                const viewerToken = await createAccountTokenForTests(installedAccount.id, {
                    kind: 'account', authority: 'present_user', signIn: 'new',
                });
                const url = sharedChartCheckConsentPathV1({ automationId: analyticsAutomation, triggerId: analyticsTrigger });
                const asked = await api.inject({
                    method: 'POST', url, headers: { authorization: `Bearer ${viewerToken}` }, payload: { kind: 'ask' },
                });
                expect(asked.statusCode, asked.body).toBe(200);
                const { consent } = SharedChartCheckConsentSuccessV1Schema.parse(asked.json());
                if (consent.kind !== 'viewer' || consent.myConsent?.state !== 'asked') throw new Error('Expected the Chart viewer to ask');
                const accepted = await post(url, { kind: 'answer', decision: 'accept', requestId: consent.myConsent.requestId });
                expect(accepted.statusCode, accepted.body).toBe(200);
                expect(SharedChartCheckConsentSuccessV1Schema.parse(accepted.json()).consent).toEqual({
                    kind: 'owner', recipients: [{ accountId: installedAccount.id, state: 'accepted', requestId: consent.myConsent.requestId }],
                });
            }
            if (checkNowEnabled) {
                const postRestorePressAt = restoreCutoff + 1_000;
                vi.setSystemTime(postRestorePressAt);
                const alternate = await analyticsApproval(analyticsEnvironment, {
                    startsAt: postRestorePressAt, view: { ...analyticsView, revision: analyticsView.revision + 1 },
                });
                const ending = await analyticsApproval(analyticsEnvironment, { endsAt: analyticsStartsAt + 1 });
                if (!alternate.approval?.withdrawalSeed || !ending.approval) throw new Error('Expected the App to sign both refusal fixtures');
                for (const reviewed of [alternate.approval, ending.approval]) {
                    const registeredGrant = await post(HOME_BROKER_PERMISSIONS_PATH_V1, reviewed.enrollment);
                    expect(registeredGrant.statusCode, registeredGrant.body).toBe(201);
                }

                vi.setSystemTime(analyticsStartsAt);
                const answerKey = readingAnswerKey;
                const idempotencyKey = 'the same Agent check after a lost reply';
                const keyScope = { brokerId, homeId, accountId, idempotencyKey };
                const operationId = deriveBrokerDataViewDeliverySchedulePressOperationIdV1(keyScope);
                const request = {
                    v: 1, brokerId, homeId, requester: { accountId, sessionId: randomUUID() }, actionId,
                    operationId, entries: [], issuedAt: analyticsStartsAt, expiresAt: analyticsStartsAt + proofLifetimeMs,
                    inputDigest: computeActionInputApprovalDigestV1(actionId, analyticsInput), schedulePermission: approval.ref,
                } satisfies BrokerDataViewDeliverySchedulePressV1;
                const sign = async (value: BrokerPressV1, signer?: Uint8Array) => {
                    const signingInput = createBrokerPressSigningInputV1(value);
                    const signature = signer ? await signAccountMlDsa65(signingInput, signer, randomBytes)
                        : await withInstalledBrokerJobSigningSeed(analyticsAuthority, false,
                            async (_home, seed) => signAccountMlDsa65(signingInput, seed, randomBytes));
                    if (!signature) throw new Error('Expected the current App signer');
                    return { request: value, signature: encodeBase64(signature, 'base64url') };
                };
                const signCheck = async (value: BrokerDataViewDeliverySchedulePressV1, input = analyticsInput, signer?: Uint8Array) => ({
                    press: await sign(value, signer), input,
                });
                const headers = { authorization: `Bearer ${home.envBase.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN}` };
                const submit = (payload: object) => broker.app.inject({ method: 'POST', url: BROKER_JOBS_PATH_V1, headers, payload });
                const expectRefusal = (reply: Awaited<ReturnType<typeof submit>>, errorCode: string, status = 403) => {
                    expect(reply.statusCode, reply.body).toBe(status);
                    expect(reply.json()).toMatchObject({ ok: false, errorCode });
                };
                const inboxBefore = (await inbox()).map(notice => notice.id);
                const phonesBefore = phoneAlerts().length;
                const telegramBefore = telegramCalls;
                const readsBefore = analyticsReads;
                const checkNow = await signCheck(request);
                const [first, concurrent] = await Promise.all([submit(checkNow), submit(checkNow)]);
                expect(first.statusCode, first.body).toBe(200);
                expect(concurrent.statusCode, concurrent.body).toBe(200);
                expect(concurrent.json()).toEqual(first.json());
                const replay = await submit(await signCheck({
                    ...request, operationId: deriveBrokerDataViewDeliverySchedulePressOperationIdV1(keyScope),
                    issuedAt: request.issuedAt - 1, expiresAt: request.expiresAt - 1,
                }));
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toEqual(first.json());
                expect(analyticsReads).toBe(readsBefore + 1);

                const result = BrokerDataViewDeliverySchedulePressResultV1Schema.parse(first.json().result);
                const publicReading = { at: analyticsStartsAt, period: { from: healthyBucket, to: analyticsStartsAt }, outcome: 'good' };
                const measuredReading = { ...publicReading, value: limit + 1, limits: [limit, severeLimit] };
                const openAnswer = (sealed: string, answer: Uint8Array, operationId = request.operationId) =>
                    openBrokerAnswerV1(answer, operationId, BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1,
                        sealed, BrokerDataViewDeliverySchedulePressAnswerV1Schema);
                if (answerKey) {
                    const { sealedReading } = result;
                    expect(result.reading).toEqual(publicReading);
                    expect(sealedReading).toMatchObject({ kind: 'manual', permissionId: approval.ref.permissionId,
                        operationId: request.operationId, sealedAnswer: expect.any(String) });
                    if (!sealedReading) throw new Error('Expected the encrypted reading');
                    expect(openAnswer(sealedReading.sealedAnswer, answerKey)).toEqual({ reading: measuredReading });
                    expect(openAnswer(sealedReading.sealedAnswer, randomBytes(32))).toBeNull();
                    expect(openAnswer(sealedReading.sealedAnswer, answerKey, randomUUID())).toBeNull();
                    const keyless = await submit(await signCheck({ ...request, operationId: randomUUID(),
                        schedulePermission: ending.approval.ref, inputDigest: computeActionInputApprovalDigestV1(actionId, ending.input),
                    }, ending.input));
                    expect(keyless.statusCode, keyless.body).toBe(200);
                    expect(keyless.json().result).toEqual({ reading: publicReading });
                } else {
                    expect(result).toEqual({ reading: measuredReading });
                }
                const retained = await storage.database.query('SELECT resource_id, result FROM broker_operation WHERE operation_id = $1', [request.operationId]);
                expect(retained.rows).toEqual([{ resource_id: `permission:${approval.ref.permissionId}`, result: first.json() }]);

                const unavailable = 'broker_operation_unavailable';
                const signerUnavailable = 'broker_signer_unavailable';
                expectRefusal(await submit(await signCheck({ ...request, requester: { accountId, sessionId: null } })), unavailable, 409);
                expectRefusal(await submit(await signCheck({ ...request, schedulePermission: alternate.approval.ref })), unavailable);
                expectRefusal(await submit(await signCheck({ ...request, inputDigest: computeActionInputApprovalDigestV1(actionId, alternate.input) },
                    alternate.input)), unavailable);
                expectRefusal(await submit(await signCheck({ ...request, issuedAt: analyticsStartsAt - proofLifetimeMs, expiresAt: analyticsStartsAt })), unavailable);
                vi.setSystemTime(postRestorePressAt);
                expectRefusal(await submit(await signCheck({
                    ...request, operationId: randomUUID(), issuedAt: restoreCutoff, expiresAt: restoreCutoff + proofLifetimeMs,
                    schedulePermission: alternate.approval.ref,
                    inputDigest: computeActionInputApprovalDigestV1(actionId, alternate.input),
                }, alternate.input)), unavailable);
                vi.setSystemTime(analyticsStartsAt);
                expectRefusal(await submit(await signCheck({ ...request, requester: { accountId: installedAccount.id, sessionId: request.requester.sessionId } })),
                    signerUnavailable);
                expectRefusal(await submit(await signCheck(request, analyticsInput, otherKey)), signerUnavailable);
                const withdrawnCheck = await signCheck({
                    ...request, schedulePermission: alternate.approval.ref,
                    inputDigest: computeActionInputApprovalDigestV1(actionId, alternate.input),
                }, alternate.input);
                expectRefusal(await submit(withdrawnCheck), unavailable, 409);
                const withdrawal = await signInstalledBrokerPermissionWithdrawal({
                    v: 1, homeId, brokerId, ownerAccountId: accountId, ...alternate.approval.ref,
                }, alternate.approval.withdrawalSeed);
                const withdrawnGrant = await post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal);
                expect(withdrawnGrant.statusCode, withdrawnGrant.body).toBe(200);
                expectRefusal(await submit(withdrawnCheck), 'broker_credential_withdrawn');
                vi.setSystemTime(analyticsStartsAt + 1);
                expectRefusal(await submit(await signCheck({
                    ...request, schedulePermission: ending.approval.ref,
                    inputDigest: computeActionInputApprovalDigestV1(actionId, ending.input),
                }, ending.input)), unavailable);
                vi.setSystemTime(analyticsStartsAt);

                const { schedulePermission: _schedulePermission, ...ordinaryRequest } = request;
                expectRefusal(await submit({ ...checkNow, press: await sign(ordinaryRequest) }), unavailable);
                const ordinaryJob = async (ordinaryActionId: BrokerPressV1['actionId'], input: object) => ({
                    press: await sign({
                        ...ordinaryRequest, actionId: ordinaryActionId,
                        inputDigest: computeActionInputApprovalDigestV1(ordinaryActionId, input),
                    }), input,
                });
                expectRefusal(await submit(await ordinaryJob(actionId, analyticsInput)), unavailable);
                expectRefusal(await broker.app.inject({
                    method: 'POST', url: BROKER_SESSIONS_PATH, headers,
                    payload: { kind: 'models', job: await ordinaryJob(AGENT_MODELS_LIST_ACTION_ID_V1, {}) },
                }), unavailable);
                const mediaHeader = encodeBrokerBinaryHeaderV1({ job: await ordinaryJob(SOCIAL_SCHEDULED_POST_ACTION_V1.create, {}), delivery: [null] });
                expectRefusal(await broker.app.inject({
                    method: 'POST', url: BROKER_SOCIAL_MEDIA_PATH,
                    headers: { ...headers, 'content-type': BROKER_BINARY_CONTENT_TYPE_V1 }, payload: Buffer.concat(mediaHeader),
                }), unavailable);
                expect(analyticsReads).toBe(readsBefore + (answerKey ? 2 : 1));

                const failedOperationId = randomUUID();
                analyticsUnavailable = true;
                try {
                    const failed = await submit(await signCheck({ ...request, operationId: failedOperationId }));
                    expectRefusal(failed, 'analytics_store_unavailable', 409);
                    const failureReading = { at: analyticsStartsAt, outcome: 'failed' };
                    const failureDetails = failed.json().details;
                    const fullFailure = { ...failureReading, reason: 'analytics_store_unavailable' };
                    if (answerKey) {
                        expect(failureDetails).toEqual({ reading: failureReading, sealedReading: {
                            kind: 'manual', permissionId: approval.ref.permissionId, operationId: failedOperationId, sealedAnswer: expect.any(String),
                        } });
                        expect(openAnswer(failureDetails.sealedReading.sealedAnswer, answerKey, failedOperationId)).toEqual({ reading: fullFailure });
                    } else {
                        expect(failureDetails).toEqual({ reading: fullFailure });
                    }
                } finally {
                    analyticsUnavailable = false;
                }
                expect(analyticsReads).toBe(readsBefore + (answerKey ? 3 : 2));
                expect(await db.automationRun.count({ where: { automationId: analyticsAutomation } })).toBe(0);
                expect((await inbox()).map(notice => notice.id)).toEqual(inboxBefore);
                expect(phoneAlerts()).toHaveLength(phonesBefore);
                expect(telegramCalls).toBe(telegramBefore);
            }
            if (timedPause) {
                const expectedRevision = armedAnalytics.triggers[0]!.revision;
                const changePause = async (pausedUntil: number | null) => {
                    const reply = await api.inject({
                        method: 'PATCH', url: `/v3/automations/${analyticsAutomation}/triggers`,
                        headers: { authorization: `Bearer ${token}` },
                        payload: { triggerId: analyticsTrigger, expectedRevision, pausedUntil },
                    });
                    expect(reply.statusCode, reply.body).toBe(200);
                    return reply.json<typeof armedAnalytics>().triggers[0]!;
                };
                const assertNoLook = async (now: number) => {
                    vi.setSystemTime(now);
                    expect(await runAutomationScheduleWorkerPass({ now: new Date(now) }))
                        .toMatchObject({ progressed: false, failed: false });
                    expect(await db.automationRun.count({ where: {
                        automationId: analyticsAutomation, scheduledAt: { lte: new Date(now) },
                    } })).toBe(0);
                    expect(analyticsReads).toBe(0);
                };

                vi.setSystemTime(analyticsStartsAt - hourMs);
                // The signed schedule starts at noon UTC. The hold ends at 09:00 the following day.
                const pauseUntil = analyticsStartsAt + 21 * hourMs;
                const firstLook = pauseUntil + analyticsCadence;
                expect(await changePause(pauseUntil)).toMatchObject({
                    enabled: true, revision: expectedRevision, pausedUntil: pauseUntil, nextRunAt: firstLook,
                });
                vi.setSystemTime(analyticsStartsAt - hourMs + 60_000);
                expect(await changePause(null)).toMatchObject({ nextRunAt: analyticsStartsAt });
                await changePause(pauseUntil);
                await assertNoLook(analyticsStartsAt);
                await assertNoLook(pauseUntil - 1);
                await runDue(analyticsAutomation, firstLook, 'succeeded');
                expect(retainedJobs.get(approval.ref.permissionId)).toMatchObject({ ok: true, result: { reading: expect.anything() } });

                const nextLook = firstLook + analyticsCadence;
                const secondPauseUntil = firstLook + 2 * hourMs;
                expect(await changePause(secondPauseUntil)).toMatchObject({ pausedUntil: secondPauseUntil });
                vi.setSystemTime(firstLook + 60_000);
                const resumed = await changePause(null);
                expect(resumed).toMatchObject({ enabled: true, revision: expectedRevision, nextRunAt: nextLook });
                expect(resumed).not.toHaveProperty('pausedUntil');
                retainedJobs.delete(approval.ref.permissionId);
                await runDue(analyticsAutomation, nextLook, 'succeeded');
                expect(retainedJobs.get(approval.ref.permissionId)).toMatchObject({ ok: true, result: { reading: expect.anything() } });
                return;
            }

            await runDue(analyticsAutomation, analyticsStartsAt, 'succeeded');
            expect(await inbox()).toHaveLength(0);
            expect(retainedJobs.get(approval.ref.permissionId)).toMatchObject({ ok: true, result: { decision: 'recovery' } });
            const correctedLooks = [];
            if (inboxOnly) {
                correctedPreviousPeriod = correctClosedPeriod;
                for (const offset of correctClosedPeriod ? [1, 2] : [1]) {
                    const correctedAt = analyticsStartsAt + offset * analyticsCadence;
                    correctedLooks.push(await runDue(analyticsAutomation, correctedAt, 'succeeded'));
                    expect(retainedJobs.get(approval.ref.permissionId)).toMatchObject({ ok: true, result: {
                        decision: 'skip', ...(correctClosedPeriod ? { reading: { outcome: 'crossed' } } : {}),
                    } });
                }
                expect(await inbox()).toHaveLength(0);
            }
            const fellAt = analyticsStartsAt + (inboxOnly ? hourMs : analyticsCadence);
            if (fullInbox === 'encryptionSwitch') {
                const freeBudget = await fillInboxBudget();
                async function readOwedNotices(runId: string) {
                    const event = await db.automationRunEvent.findFirstOrThrow({
                        where: { runId, type: hostedAlertObservationEvent },
                    });
                    const { sealedInboxOwed } = z.object({ sealedInboxOwed: z.string() }).parse(event.payload);
                    return z.object({ notices: z.array(z.unknown()) }).parse(JSON.parse(decryptString(
                        ['storage', 'dataViews', accountId, 'alert-observation', runId], decodeBase64(sealedInboxOwed),
                    ))).notices;
                }
                const refused = await runDue(analyticsAutomation, fellAt, 'failed');
                expect(refused.errorCode).toBe('hosted_data_view_alert_inbox_not_delivered');
                expect(await readOwedNotices(refused.id)).toEqual([expect.objectContaining({
                    originRunId: refused.id, kind: 'deliver', time: fellAt,
                    facts: [expect.objectContaining({ value: observedValue, limit })],
                    metricCurve: expect.anything(),
                })]);
                expect(await inbox()).toHaveLength(0);
                expect(phoneAlerts()).toHaveLength(0);

                // Exercise notice publication after the switch. Account migration is covered separately.
                await db.account.update({ where: { id: accountId }, data: { encryptionMode: 'e2ee', encryptionModeUpdatedAt: new Date() } });
                await enrollE2eeFixtureAccount(accountId, recoverySecret);
                const stillOwed = await runDue(analyticsAutomation, fellAt + analyticsCadence, 'failed');
                expect(stillOwed.errorCode).toBe('hosted_data_view_alert_inbox_not_delivered');
                await freeBudget();
                await runDue(analyticsAutomation, fellAt + hourMs, 'succeeded');
                const opened = await Promise.all((await inbox()).map(notice => openNotice(notice, 'e2ee')));
                const crossing = opened.map(notice => ({ header: notice.header, body: readNoticeBody(notice.body) }))
                    .filter(notice => notice.body.type === 'blocked');
                expect(crossing).toHaveLength(1);
                expect(crossing[0]!.header).toMatchObject({ title: 'Your alert was reached' });
                expect(crossing[0]!.body).not.toHaveProperty('body');
                expect(crossing[0]!.body).not.toHaveProperty('metricCurve');
                expect(phoneAlerts().filter(message => message.body === 'Your alert was reached.')).toEqual([
                    expect.objectContaining({ to: pushToken, title: 'Happier' }),
                ]);
                expect(JSON.stringify(phoneAlerts())).not.toContain(String(observedValue));
                expect(await readOwedNotices(stillOwed.id)).toEqual([{ originRunId: refused.id, kind: 'deliver', time: fellAt }]);
                expect(await readSettledReading(analyticsTrigger, refused.id)).toEqual({
                    at: fellAt, period: expect.anything(), outcome: 'crossed', told: true,
                });
                expect(await readSettledReading(analyticsTrigger, stillOwed.id)).toHaveProperty('told', false);
                return;
            }
            if (fullInbox === 'inboxOnly') {
                const freeBudget = await fillInboxBudget();
                const sharedBefore = (await inbox(installedAccount.id)).map(notice => notice.id);
                const refused = await runDue(analyticsAutomation, fellAt, 'failed');
                expect(refused.errorCode).toBe('hosted_data_view_alert_inbox_not_delivered');
                expect(await readSettledReading(analyticsTrigger, refused.id)).toHaveProperty('told', false);
                expect(await inbox()).toHaveLength(0);
                expect((await inbox(installedAccount.id)).map(notice => notice.id)).toEqual(sharedBefore);
                await freeBudget();
                const retried = await runDue(analyticsAutomation, fellAt + analyticsCadence, 'succeeded');
                expect(retried.errorCode).toBeNull();
                expect(retainedJobs.get(approval.ref.permissionId)).toMatchObject({ ok: true, result: { decision: 'skip' } });
                const notices = await inbox();
                expect(notices).toHaveLength(1);
                const written = await openNotice(notices[0]!);
                const { body, metricCurve } = readNoticeBody(written.body);
                expect(await readSettledReading(analyticsTrigger, refused.id)).toHaveProperty('told', {
                    title: AccountNoticeArtifactHeaderV1Schema.parse(written.header).title, body, curve: metricCurve,
                });
                expect(await readSettledReading(analyticsTrigger, retried.id)).toHaveProperty('told', false);
                const shared = (await inbox(installedAccount.id)).filter(notice => !sharedBefore.includes(notice.id));
                expect(shared).toHaveLength(1);
                const sourceReadsAtDelivery = analyticsReads;
                const opened = await openNotice(shared[0]!, 'plain', installedAccount.id);
                const sharedNotice = readNoticeBody(opened.body);
                expect(sharedNotice).toMatchObject({
                    source: { topic: 'shared_chart_check', event: 'noticed', occurredAtMs: fellAt,
                        chartRef: { artifactId: armedAnalytics.viewArtifactId } },
                    metricCurve: { limit: { value: limit, side: 'below' } },
                });
                expect(sharedNotice.source).toEqual({ kind: 'host', topic: 'shared_chart_check', event: 'noticed',
                    occurredAtMs: fellAt, chartRef: { artifactId: armedAnalytics.viewArtifactId } });
                expect(sharedNotice).not.toHaveProperty('body');
                const sharedHeader = AccountNoticeArtifactHeaderV1Schema.parse(opened.header);
                expect(sharedHeader).toMatchObject({ title: 'shared_chart_check', source: sharedNotice.source });
                expect(sharedHeader).not.toHaveProperty('body');
                const curve = sharedNotice.metricCurve!;
                expect(curve.points[curve.pointIndex]).toEqual({
                    value: observedValue, periodStart: fellAt - hourMs, periodEnd: fellAt,
                });
                expect(analyticsReads).toBe(sourceReadsAtDelivery);
                await runDue(analyticsAutomation, fellAt + hourMs, 'succeeded');
                expect(retainedJobs.get(approval.ref.permissionId)).toMatchObject({
                    ok: true, result: { decision: 'deliverRecovery', observation: { lastDeliveredAt: expect.any(Number) } },
                });
                expect(phoneAlerts()).toHaveLength(0);
                expect(telegramCalls).toBe(0);
                return;
            }
            const otherPushToken = encryptionMode === 'plain' && !inboxOnly && fullInbox === undefined
                ? `ExponentPushToken[${randomUUID()}]` : undefined;
            if (otherPushToken) {
                await db.accountPushToken.create({ data: { accountId, token: otherPushToken } });
                refusePhone = true;
            }
            const sourceReadsBeforeCrossing = analyticsReads;
            const jobsBeforeCrossing = relay.mock.calls.filter(([url]) => new URL(String(url)).pathname === BROKER_JOBS_PATH_V1).length;
            const analyticsRun = await runDue(analyticsAutomation, fellAt, 'succeeded');
            expect(analyticsReads).toBe(sourceReadsBeforeCrossing + 1);
            expect(relay.mock.calls.filter(([url]) => new URL(String(url)).pathname === BROKER_JOBS_PATH_V1)).toHaveLength(jobsBeforeCrossing + 1);
            const fall = retainedJobs.get(approval.ref.permissionId);
            const storedReading = z.object({
                reading: WorkflowCheckReadingV1Schema,
                sealedReading: z.optional(BrokerDataViewSealedReadingV1Schema),
            }).parse((await db.automationRunEvent.findFirstOrThrow({
                where: { runId: analyticsRun.id, type: hostedAlertObservationEvent },
            })).payload);
            const crossingReading = {
                at: fellAt, period: { from: fellAt - hourMs, to: fellAt }, outcome: 'crossed',
            };
            expect(storedReading.reading).toMatchObject(encryptionMode === 'plain'
                ? { ...crossingReading, value: observedValue, limits: [limit, severeLimit] } : crossingReading);
            if (encryptionMode === 'e2ee') {
                const replay = await fetch(`https://broker.example.test${BROKER_JOBS_PATH_V1}?${BROKER_DATA_VIEW_READING_QUERY_PARAM_V1}=plain`, {
                    method: 'POST', headers: { authorization: `Bearer ${home.envBase.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN}` },
                    body: JSON.stringify({ occurrence: { v: 1, homeId, brokerId, kind: 'schedule', ownerAccountId: accountId,
                        permission: approval.ref, actionId, scheduledFor: fellAt }, input: analyticsInput }),
                });
                expect(replay.status).toBe(200);
                const result = BrokerDataViewDeliveryResultV1Schema.parse((await replay.json()).result);
                expect('decision' in result && result.reading).toEqual(crossingReading);
            }
            if (readingAnswerKey) {
                expect(storedReading.sealedReading).toMatchObject({
                    kind: 'scheduled', permissionId: approval.ref.permissionId, plannedAt: fellAt,
                });
                const binding = {
                    homeId, brokerId, accountId, permissionId: approval.ref.permissionId, triggerId: analyticsTrigger,
                    triggerRevision: analyticsSubject.triggerRevision, actionId, scheduledFor: fellAt,
                };
                const openAnswer = (operationId: string) => openBrokerAnswerV1(
                    readingAnswerKey, operationId, BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1,
                    storedReading.sealedReading!.sealedAnswer, BrokerDataViewDeliveryReadingAnswerV1Schema,
                );
                expect(openAnswer(deriveBrokerScheduledJobOperationIdV1(binding))).toEqual({
                    reading: { ...crossingReading, value: observedValue, limits: [limit, severeLimit] },
                });
                expect(openAnswer(deriveBrokerScheduledJobOperationIdV1({ ...binding, scheduledFor: fellAt + hourMs }))).toBeNull();
            } else {
                expect(storedReading.sealedReading).toBeUndefined();
            }

            expect(analyticsRun.dataViewResultCiphertext).toBeNull();
            expect((await readRunResult(analyticsRun.id)).statusCode).toBe(409);
            const notices = await inbox();
            expect(notices).toHaveLength(1);
            if (!sharedChart) expect(await inbox(installedAccount.id)).toHaveLength(0);
            const opened = await openNotice(notices[0]!);
            const dataView = { artifactId: armedAnalytics.viewArtifactId, revision: analyticsView.revision };
            async function expectPhoneOpensNotice(data: unknown, notice: ReturnType<typeof readNoticeBody>, crossing: number) {
                const { parseNotificationTap } = await import('../../../../../ui/sources/activity/notifications/notificationRouting');
                const profiles = await import('../../../../../ui/sources/sync/domains/server/serverProfiles');
                const profile = await profiles.upsertServerProfile({ serverUrl: 'https://number-check-home.example.test', name: 'Check Home' });
                try {
                    await profiles.setServerProfileIdentityForUrl(profile.serverUrl, homeId);
                    const actionIdentifier = 'expo.modules.notifications.actions.DEFAULT';
                    const tap = parseNotificationTap({ defaultActionIdentifier: actionIdentifier,
                        response: { actionIdentifier, notification: { request: { content: { data } } } } });
                    expect(tap?.command).toMatchObject({ kind: 'openNotice', serverId: profile.id, accountId });
                    if (tap?.command.kind !== 'openNotice') throw new Error('Expected the phone to open the Check');
                    if (notice.source.kind !== 'host' || notice.source.topic !== 'notify_me' || !notice.source.check) {
                        throw new Error('Expected the Inbox notice to identify its Check');
                    }
                    const route = new URL(tap.command.route, profile.serverUrl);
                    const { metricCurve } = notice;
                    expect(route.pathname).toBe('/monitoring/check');
                    expect(Object.fromEntries(route.searchParams)).toEqual({
                        automation: notice.source.check.automationId, trigger: notice.source.check.triggerId, serverId: profile.id,
                        crossing: String(metricCurve?.points[metricCurve.pointIndex]?.periodEnd ?? crossing),
                    });
                } finally {
                    await profiles.removeServerProfile(profile.id);
                }
            }
            const source = { kind: 'host', topic: 'notify_me', open: { kind: 'data_view', ...dataView },
                check: { automationId: analyticsAutomation, triggerId: analyticsTrigger } };
            const crossingTitle = 'Orders per day is below 753,891';
            const crossingBody = `641927 at ${utcTime(fellAt)} UTC. You wanted to know below 753,891.`;
            const recoveryTitle = 'Orders per day is back to normal';
            const crossingPush = encryptionMode === 'plain'
                ? { to: pushToken, title: crossingTitle, body: crossingBody }
                : { to: pushToken, title: 'Happier', body: 'Your alert was reached.' };
            expect(opened.header).toMatchObject({
                source, type: 'blocked', title: encryptionMode === 'plain' ? crossingTitle : 'Your alert was reached',
            });
            expect(readNoticeBody(opened.body)).toMatchObject({
                source, type: 'blocked', ...(encryptionMode === 'plain' ? { body: crossingBody } : {}),
            });
            if (inboxOnly) {
                const historyResponse = await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                    operation: 'readings', triggerIds: [analyticsTrigger, randomUUID()],
                });
                expect(historyResponse.statusCode, historyResponse.body).toBe(200);
                const history = WorkflowRunReadingsResultV1Schema.parse(historyResponse.json());
                expect(Object.keys(history.readingsByTriggerId)).toEqual([analyticsTrigger]);
                const looks = history.readingsByTriggerId[analyticsTrigger]!;
                expect(looks).toHaveLength(4);
                const writtenBody = readNoticeBody(opened.body);
                expect(looks[0]).toEqual({ runId: analyticsRun.id, reading: {
                    at: fellAt, period: { from: fellAt - hourMs, to: fellAt }, outcome: 'crossed',
                    ...(encryptionMode === 'plain' ? { value: observedValue, limits: [limit, severeLimit] } : {}),
                    told: encryptionMode === 'plain' ? {
                        title: crossingTitle, body: writtenBody.body, curve: writtenBody.metricCurve,
                    } : true,
                } });
                for (const [index, run] of correctedLooks.entries()) {
                    expect(looks[2 - index]).toMatchObject({ runId: run.id, reading: {
                        period: { from: healthyBucket, to: analyticsStartsAt }, outcome: 'crossed', told: false,
                    } });
                }
                expect(looks.filter(look => 'reading' in look && look.reading.told)).toHaveLength(1);
                expect(await db.automationRun.count({ where: { accountId, triggerId: analyticsTrigger,
                    hostedDataViewDeliveryOutcome: 'delivered' } })).toBe(notices.length);
                expect(fall).toMatchObject({
                    ok: true,
                    result: { decision: 'deliver', observation: { lastObservedPeriodTo: fellAt } },
                });
                await runDue(analyticsAutomation, fellAt + analyticsCadence, 'succeeded');
                expect(retainedJobs.get(approval.ref.permissionId)).toMatchObject({ ok: true, result: { decision: 'skip' } });
                expect(await inbox()).toHaveLength(1);
                expect(phoneAlerts()).toEqual([expect.objectContaining(crossingPush)]);

                await runDue(analyticsAutomation, fellAt + 2 * analyticsCadence, 'succeeded');
                expect(retainedJobs.get(approval.ref.permissionId)).toMatchObject({ ok: true, result: { decision: 'skip' } });
                const recoveredAt = fellAt + hourMs;
                const recoveryText = `Back to ${limit + 1} at ${utcTime(recoveredAt)} UTC.`;
                failPhone = encryptionMode === 'e2ee';
                const recoveredRun = await runDue(analyticsAutomation, recoveredAt, 'succeeded');
                if (failPhone) {
                    expect(recoveredRun.errorCode).toBe('hosted_data_view_alert_phone_not_delivered');
                    expect(await readSettledReading(analyticsTrigger, recoveredRun.id)).toHaveProperty('told', true);
                    failPhone = false;
                }
                const recoveryResult = retainedJobs.get(approval.ref.permissionId);
                expect(recoveryResult).toMatchObject({ ok: true, result: { decision: 'deliverRecovery' } });
                const recoveredNotices = (await inbox()).filter(notice => notice.id !== notices[0]!.id);
                expect(recoveredNotices).toHaveLength(1);
                const recoveredNotice = await openNotice(recoveredNotices[0]!);
                expect(recoveredNotice.header).toMatchObject({
                    source, type: 'update', title: encryptionMode === 'plain' ? recoveryTitle : 'Your alert is back to normal',
                });
                const recoveryBody = readNoticeBody(recoveredNotice.body);
                expect(recoveryBody).toMatchObject({ source, type: 'update' });
                if (encryptionMode === 'plain') {
                    const curve = recoveryBody.metricCurve;
                    expect(curve?.limit).toEqual({ value: limit, side: 'below' });
                    expect(curve?.points[curve.pointIndex]).toEqual({
                        value: limit + 1, periodStart: fellAt, periodEnd: recoveredAt,
                    });
                } else {
                    expect(recoveryResult).not.toHaveProperty('result.metricCurve');
                    expect(recoveryBody).not.toHaveProperty('metricCurve');
                }
                expect(phoneAlerts()).toEqual([
                    expect.objectContaining(crossingPush),
                    expect.objectContaining(encryptionMode === 'plain'
                        ? { to: pushToken, title: recoveryTitle, body: recoveryText }
                        : { to: pushToken, title: 'Happier', body: 'Your alert is back to normal.' }),
                ]);
                expect(readPushTapRouteV1(phoneAlerts()[1]?.data)).toEqual({
                    topic: 'notify_me', data: { topic: 'notify_me', homeServerIdentityId: homeId, accountId, dataView,
                        numberCheck: source.check, crossing: recoveredAt },
                });
                if (encryptionMode === 'plain') {
                    expect(recoveredNotice.body).toMatchObject({ body: expect.stringContaining(recoveryText) });
                    expect(recoveredNotice.body).not.toMatchObject({ body: expect.stringContaining('You wanted to know') });
                } else {
                    expect(recoveryResult).not.toHaveProperty('result.facts');
                    for (const artifact of [recoveryResult, recoveredRun, recoveredNotice, phoneAlerts(), logSpies.flatMap(spy => spy.mock.calls)]) {
                        const content = JSON.stringify(artifact);
                        for (const secret of [viewTitle, limit, limit + 1]) expect(content).not.toContain(String(secret));
                    }
                }
                await runDue(analyticsAutomation, recoveredAt + analyticsCadence, 'succeeded');
                expect(retainedJobs.get(approval.ref.permissionId)).toMatchObject({ ok: true, result: { decision: 'skip' } });
                expect(await inbox()).toHaveLength(2);
                expect(phoneAlerts()).toHaveLength(2);
                // The old alert still opens its own crossing after a later reading has told.
                await expectPhoneOpensNotice(phoneAlerts()[0]?.data, readNoticeBody(opened.body), storedReading.reading.period!.to);
                await expectPhoneOpensNotice(phoneAlerts()[1]?.data, recoveryBody, recoveredAt);
                expect(telegramCalls).toBe(0);
                if (sharedChart) {
                    const sharedNotices = [];
                    for (const notice of await inbox(installedAccount.id)) {
                        const opened = await openNotice(notice, 'plain', installedAccount.id);
                        const body = readNoticeBody(opened.body);
                        if (body.source.kind !== 'host' || (body.source.topic !== 'notify_me' && body.source.topic !== 'shared_chart_check')) continue;
                        expect(body.source).toMatchObject({ kind: 'host', topic: 'shared_chart_check' });
                        const header = AccountNoticeArtifactHeaderV1Schema.parse(opened.header);
                        expect(header).toMatchObject({ title: 'shared_chart_check', source: body.source });
                        expect(header).not.toHaveProperty('body');
                        for (const privateFact of [viewTitle, observedValue, limit, severeLimit, limit + 1]) {
                            expect(header.title).not.toContain(String(privateFact));
                            expect(header.excerpt ?? '').not.toContain(String(privateFact));
                        }
                        const { metricCurve, ...noticeBody } = body;
                        sharedNotices.push({ ...noticeBody, markedPoint: metricCurve?.points[metricCurve.pointIndex] });
                    }
                    const notice = (event: 'noticed' | 'recovered', occurredAtMs: number, value: number) => ({
                        v: 1, type: 'update', resolved: false,
                        source: { kind: 'host', topic: 'shared_chart_check', event,
                            chartRef: { artifactId: armedAnalytics.viewArtifactId }, occurredAtMs },
                        markedPoint: { value, periodStart: occurredAtMs - hourMs, periodEnd: occurredAtMs },
                    });
                    expect(sharedNotices).toHaveLength(2);
                    expect(sharedNotices).toEqual(expect.arrayContaining([
                        notice('noticed', fellAt, observedValue), notice('recovered', recoveredAt, limit + 1),
                    ]));
                }
                const lapseInvestigation = encryptionMode === 'plain' ? await linkInvestigation({
                    automationId: analyticsAutomation, triggerId: analyticsTrigger,
                    viewId: armedAnalytics.viewArtifactId, viewRevision: analyticsView.revision,
                }) : undefined;
                const priorNotices = (await inbox()).map(({ id }) => id);
                const firstRefusal = recoveredAt + 2 * analyticsCadence;
                const secondRefusal = firstRefusal + analyticsCadence;
                analyticsUnavailable = true;
                for (const due of [firstRefusal, secondRefusal]) {
                    const run = await runDue(analyticsAutomation, due, 'failed');
                    expect(run.errorCode).toBe('analytics_store_unavailable');
                    expect(retainedJobs.get(approval.ref.permissionId)).toMatchObject({ ok: false });
                    if (due === firstRefusal) {
                        expect(retainedJobs.get(approval.ref.permissionId)).toHaveProperty(
                            'details.alertAvailability.observation.unavailableSince', firstRefusal,
                        );
                    }
                    expect(retainedJobs.get(approval.ref.permissionId)).not.toHaveProperty('result.investigation.at');
                    if (lapseInvestigation) expect(await investigationPeriods(lapseInvestigation)).toEqual([]);
                    expect(await readSettledReading(analyticsTrigger, run.id)).toMatchObject({ at: due, outcome: 'failed' });
                }
                analyticsUnavailable = false;
                const lapse = (await inbox()).filter(({ id }) => !priorNotices.includes(id));
                expect(lapse).toHaveLength(encryptionMode === 'plain' ? 1 : 0);
                if (lapse[0]) {
                    expect((await openNotice(lapse[0])).header).toMatchObject({ title: expect.stringContaining('stopped updating') });
                }
                const resumed = secondRefusal + analyticsCadence;
                const normal = await runDue(analyticsAutomation, resumed, 'succeeded');
                expect(await readSettledReading(analyticsTrigger, normal.id)).toMatchObject({ outcome: 'good', told: false });
                await runDue(analyticsAutomation, resumed + analyticsCadence, 'succeeded');
                await runDue(analyticsAutomation, resumed + 2 * analyticsCadence, 'succeeded');
                relapseBucket = resumed + 2 * analyticsCadence;
                await runDue(analyticsAutomation, resumed + 3 * analyticsCadence, 'succeeded');
                await runDue(analyticsAutomation, resumed + 4 * analyticsCadence, 'succeeded');
                const relapse = await runDue(analyticsAutomation, relapseBucket + hourMs, 'succeeded');
                expect(await readSettledReading(analyticsTrigger, relapse.id)).toMatchObject({ outcome: 'crossed' });
                expect(await inbox()).toHaveLength(priorNotices.length + lapse.length + 1);
                if (lapseInvestigation) {
                    const crossingPeriod = relapseBucket + hourMs;
                    expect(retainedJobs.get(approval.ref.permissionId)).toHaveProperty('result.investigation.at', crossingPeriod);
                    expect(await investigationPeriods(lapseInvestigation)).toEqual([crossingPeriod]);
                }
                return;
            }
            const crossingAttempts = phoneAlerts().filter(message => message.to === pushToken);
            expect(crossingAttempts).toHaveLength(otherPushToken ? 2 : 1);
            expect(crossingAttempts[0]).toMatchObject(crossingPush);
            expect(readPushTapRouteV1(crossingAttempts[0]?.data)).toEqual({
                topic: 'notify_me', data: { topic: 'notify_me', homeServerIdentityId: homeId, accountId, dataView,
                    numberCheck: source.check, crossing: fellAt },
            });
            if (otherPushToken) {
                expect(noticeIdsAtFirstPhoneAttempt).toEqual([notices[0]!.id]);
                expect(crossingAttempts[1]).toEqual(crossingAttempts[0]);
                expect(phoneAlerts().filter(message => message.to === otherPushToken)).toHaveLength(1);
                await db.accountPushToken.deleteMany({ where: { accountId, token: otherPushToken } });
            }
            expect(analyticsRun.errorCode).toBeNull();
            expect(fall).toMatchObject({ ok: true, result: { decision: 'deliver', observation: { lastDeliveredAt: null } } });
            if (encryptionMode === 'plain') {
                expect(fall).toMatchObject({ result: { facts: [{ value: observedValue, limit, direction: 'below', periodEnd: fellAt }] } });
            } else {
                const logs = logSpies.flatMap(spy => spy.mock.calls);
                for (const artifact of [fall, analyticsRun, logs, opened.header, opened.body, phoneAlerts()]) {
                    const content = JSON.stringify(artifact);
                    expect(content).not.toContain(String(observedValue));
                    expect(content).not.toContain(String(limit));
                    expect(content).not.toContain(viewTitle);
                }
                overrideRuntime = true;
                const changed = await fetch('https://broker.example.test/v1/private/broker/jobs', {
                    method: 'POST', headers: { authorization: `Bearer ${home.envBase.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN}` },
                    body: JSON.stringify({ occurrence: { v: 1, homeId, brokerId, kind: 'schedule', ownerAccountId: accountId,
                        permission: approval.ref, actionId, scheduledFor: fellAt }, input: analyticsInput }),
                });
                overrideRuntime = false;
                expect(changed.status).toBe(403);
                const body = await changed.text();
                expect(body).not.toContain(String(observedValue));
                expect(body).not.toContain(String(limit));
            }
            await runDue(analyticsAutomation, fellAt + analyticsCadence, 'succeeded');
            const recovery = retainedJobs.get(approval.ref.permissionId);
            expect(recovery).toMatchObject({ ok: true, result: { decision: 'deliverRecovery' } });
            const analyticsDeliveredAt = BrokerDataViewDeliveryResultV1Schema.parse((recovery as { result: unknown }).result)
                .observation?.lastDeliveredAt;
            expect(analyticsDeliveredAt).toBeGreaterThanOrEqual(fellAt);
            expect(analyticsDeliveredAt).toBeLessThan(fellAt + analyticsCadence);
            const beforeBatchNotices = (await inbox()).map(notice => notice.id);
            expect(beforeBatchNotices).toHaveLength(2);
            const previousSharedNotices = (await inbox(installedAccount.id)).map(notice => notice.id);
            const delayedLook = analyticsStartsAt + 3 * analyticsCadence;
            await runDue(analyticsAutomation, delayedLook, 'succeeded');
            if (sharedChart) {
                const written = (await inbox(installedAccount.id)).filter(notice => !previousSharedNotices.includes(notice.id));
                expect(written).toHaveLength(1);
                const received = await openNotice(written[0]!, 'plain', installedAccount.id);
                expect(readNoticeBody(received.body).source).toEqual({
                    kind: 'host', topic: 'shared_chart_check', event: 'noticed',
                    chartRef: { artifactId: armedAnalytics.viewArtifactId }, occurredAtMs: delayedLook - 3 * hourMs,
                });
            }
            const batch = retainedJobs.get(approval.ref.permissionId);
            expect(batch).toMatchObject({ ok: true, result: { decision: 'deliver', observation: {
                conditionFingerprint: expect.any(String), lastObservedPeriodTo: delayedLook, signal: 'recovered', lastDeliveredAt: expect.any(Number),
            } } });
            const batchNotices = (await inbox()).filter(notice => !beforeBatchNotices.includes(notice.id));
            expect(batchNotices).toHaveLength(1);
            const batchNotice = await openNotice(batchNotices[0]!);
            expect(batchNotice.header).not.toHaveProperty('metricCurve');
            expect(batchNotices[0]).not.toHaveProperty('metricCurve');
            expect(JSON.stringify(phoneAlerts().at(-1))).not.toContain('metricCurve');
            const batchCrossing = delayedLook - 3 * hourMs;
            expect(batch).toHaveProperty('result.crossings', [batchCrossing]);
            expect(readPushTapRouteV1(phoneAlerts().at(-1)?.data)).toMatchObject({
                topic: 'notify_me', data: { crossing: batchCrossing },
            });
            if (encryptionMode === 'plain') {
                expect(batch).toHaveProperty('result.facts', expect.arrayContaining([
                    expect.objectContaining({ value: severeValue, secondLimit: severeLimit, periodEnd: batchCrossing + hourMs }),
                ]));
                const { body, metricCurve } = readNoticeBody(batchNotice.body);
                expect(metricCurve?.limit).toEqual({ value: limit, side: 'below' });
                expect(metricCurve?.points[metricCurve.pointIndex]).toEqual({
                    value: observedValue, periodStart: batchCrossing - hourMs, periodEnd: batchCrossing,
                });
                expect(batchNotice.header).toMatchObject({ title: crossingTitle, source });
                expect(body).toContain(String(severeValue));
                expect(body).not.toContain(String(limit + 1));
                expect(phoneAlerts().at(-1)).toMatchObject({ to: pushToken, title: crossingTitle, body });
            } else {
                expect(batch).not.toHaveProperty('result.facts');
                expect(batch).not.toHaveProperty('result.metricCurve');
                expect(readNoticeBody(batchNotice.body)).not.toHaveProperty('metricCurve');
                expect(batchNotice.header).toMatchObject({ title: 'Your alert was reached', source });
                expect(phoneAlerts().at(-1)).toMatchObject({ to: pushToken, title: 'Happier', body: 'Your alert was reached.' });
                for (const secret of [observedValue, limit, limit + 1, severeValue, severeLimit, viewTitle]) {
                    expect(JSON.stringify(batchNotice)).not.toContain(String(secret));
                }
            }
            const followingLook = delayedLook + analyticsCadence;
            await runDue(analyticsAutomation, followingLook, 'succeeded');
            const following = retainedJobs.get(approval.ref.permissionId);
            expect(following).toMatchObject({ ok: true, result: { decision: 'recovery',
                observation: { lastObservedPeriodTo: followingLook, signal: 'recovered' } } });
            expect(following).not.toHaveProperty('result.facts');
            expect(await inbox()).toHaveLength(3);
            const manualReads = checkNowEnabled ? (readingAnswerKey ? 3 : 2) : 0;
            expect(analyticsReads).toBe(5 + manualReads);

            const stillBelowAt = followingLook + analyticsCadence;
            const priorNoticeIds = (await inbox()).map(notice => notice.id);
            await runDue(analyticsAutomation, stillBelowAt, 'succeeded');
            const stillBelowNotices = (await inbox()).filter(notice => !priorNoticeIds.includes(notice.id));
            expect(stillBelowNotices).toHaveLength(1);
            const stillBelowNotice = await openNotice(stillBelowNotices[0]!);
            if (encryptionMode === 'plain') {
                const body = `641924 at ${utcTime(stillBelowAt)} UTC. You wanted to know below 753,891. It's also below 641,925. Also 641927 at 05:00 UTC.`;
                expect(stillBelowNotice.header).toMatchObject({ title: crossingTitle, source });
                expect(stillBelowNotice.body).toMatchObject({ body: expect.stringContaining(body) });
                expect(phoneAlerts().at(-1)).toMatchObject({ to: pushToken, title: crossingTitle, body });
            } else {
                expect(stillBelowNotice.header).toMatchObject({ title: 'Your alert was reached', source });
                expect(phoneAlerts().at(-1)).toMatchObject({ to: pushToken, title: 'Happier', body: 'Your alert was reached.' });
            }
            expect(telegramCalls).toBe(0);
            const rotatedAuthority = { ...authority, credentials: { token, secret: encodeBase64(randomBytes(32), 'base64url') } };
            const nextAnalyticsRevision = armedAnalytics.triggers[0]!.revision + 1;
            const replacementAnswerKey = readingAnswerKey && randomBytes(32);
            const originalDueAt = stillBelowAt + analyticsCadence;
            const { approval: rotatedApproval } = await analyticsApproval(analyticsEnvironment, {
                answerKey: replacementAnswerKey,
                replaces: approval.ref, signer: rotatedAuthority, triggerRevision: nextAnalyticsRevision, startsAt: originalDueAt,
            });
            if (!rotatedApproval || !('privateAnalytics' in rotatedApproval.enrollment.permission) || !rotatedApproval.enrollment.permission.privateAnalytics) {
                throw new Error('Expected the rotated Account key to sign the Analytics replacement');
            }
            expect(rotatedApproval.enrollment.permission.privateAnalytics.signingPublicKey)
                .not.toBe(enrollment.permission.privateAnalytics.signingPublicKey);
            const refusedReplacement = await post(HOME_BROKER_PERMISSIONS_PATH_V1, rotatedApproval.enrollment);
            expect(refusedReplacement.statusCode, refusedReplacement.body).toBe(403);
            expect(refusedReplacement.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
            retainedJobs.delete(approval.ref.permissionId);
            await runDue(analyticsAutomation, originalDueAt, 'succeeded');
            expect(retainedJobs.get(approval.ref.permissionId)).toMatchObject({ ok: true });

            const change = await withInstalledBrokerJobSigningSeed(analyticsAuthority, false, (_homeId, seed) => signBrokerSignerChange({
                brokerId, homeId, accountId, issuedAt: Date.now(),
                signingPublicKey: enrollment.permission.privateAnalytics.signingPublicKey,
                nextSigningPublicKey: rotatedApproval.enrollment.permission.privateAnalytics.signingPublicKey,
            }, async bytes => encodeBase64(await signAccountMlDsa65(bytes, seed, randomBytes), 'base64url')));
            if (!change) throw new Error('Expected the former Account key to sign the change');
            const moved = await broker.app.inject({ method: 'POST', url: BROKER_ENTRIES_PATH_V1, payload: change,
                headers: { authorization: `Bearer ${home.envBase.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN}` } });
            expect.soft(moved.statusCode, `The service accepts the change: ${moved.body}`).toBe(200);

            const nextStartsAt = originalDueAt + analyticsCadence;
            const { input: replacementInput, approval: replacement } = await analyticsApproval(analyticsEnvironment, {
                answerKey: replacementAnswerKey, signer: rotatedAuthority,
                replaces: approval.ref, triggerRevision: nextAnalyticsRevision, startsAt: nextStartsAt,
            });
            if (!replacement || !('privateAnalytics' in replacement.enrollment.permission) || !replacement.enrollment.permission.privateAnalytics) {
                throw new Error('Expected the next Account key to sign the Analytics replacement');
            }
            expect(replacement.enrollment.permission.privateAnalytics.signingPublicKey)
                .not.toBe(enrollment.permission.privateAnalytics.signingPublicKey);
            const staged = await post(HOME_BROKER_PERMISSIONS_PATH_V1, replacement.enrollment);
            expect(staged.statusCode, staged.body).toBe(201);
            const editedAnalytics = await api.inject({
                method: 'PUT', url: `/v3/automations/${analyticsAutomation}`, headers: { authorization: `Bearer ${token}` },
                payload: {
                    name: 'Analytics check', description: null, enabled: true, assignments: [], removedTriggers: [],
                    expectedTemplateVersion: armedAnalytics.templateVersion,
                    cloudDataView: { dataViewId: analyticsView.id, revision: analyticsView.revision },
                    observationOnly: { kind: 'observationOnly', templateVersion: armedAnalytics.templateVersion + 1,
                        brokerDeliveryReview: 'YQ',
                        brokerDelivery: { brokerId, permission: replacement.ref, input: replacementInput } },
                    triggers: [{ kind: 'existing', triggerId: analyticsTrigger, expectedRevision: nextAnalyticsRevision - 1, enabled: true,
                        intervalStartsAt: nextStartsAt, trigger: { kind: 'schedule', schedule: analyticsSubject.schedule, advanceRevision: true } }],
                },
            });
            expect(editedAnalytics.statusCode, editedAnalytics.body).toBe(200);
            expect(editedAnalytics.json()).toMatchObject({ triggers: [{ revision: nextAnalyticsRevision, nextRunAt: nextStartsAt }] });
            if (replacementAnswerKey) {
                const replacementRun = await runDue(analyticsAutomation, nextStartsAt, 'succeeded');
                const latest = z.object({
                    sealedReading: BrokerDataViewSealedReadingV1Schema,
                }).parse((await db.automationRunEvent.findFirstOrThrow({
                    where: { runId: replacementRun.id, type: hostedAlertObservationEvent },
                })).payload).sealedReading;
                expect(latest).toMatchObject({
                    kind: 'scheduled', permissionId: replacement.ref.permissionId, plannedAt: nextStartsAt,
                });
                const old = z.object({
                    sealedReading: BrokerDataViewSealedReadingV1Schema,
                }).parse((await db.automationRunEvent.findFirstOrThrow({
                    where: { runId: analyticsRun.id, type: hostedAlertObservationEvent },
                })).payload).sealedReading;
                expect(old).toEqual(storedReading.sealedReading);
                const replacementOccurrence = (permissionId: string, triggerRevision: number) => deriveBrokerScheduledJobOperationIdV1({
                    homeId, brokerId, accountId, permissionId, triggerId: analyticsTrigger, triggerRevision, actionId,
                    scheduledFor: nextStartsAt,
                });
                const openNext = (operationId: string) => openBrokerAnswerV1(
                    replacementAnswerKey, operationId, BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1,
                    latest.sealedAnswer, BrokerDataViewDeliveryReadingAnswerV1Schema,
                );
                expect(openNext(replacementOccurrence(replacement.ref.permissionId, nextAnalyticsRevision))).toMatchObject({
                    reading: { at: nextStartsAt, value: expect.any(Number), limits: [limit, severeLimit] },
                });
                expect(openNext(replacementOccurrence(approval.ref.permissionId, analyticsSubject.triggerRevision))).toBeNull();
            }
            for (const reviewed of [approval, replacement]) {
                if (!reviewed.withdrawalSeed) throw new Error('Expected the review to retain its withdrawal seed');
                const signedEnd = await signInstalledBrokerPermissionWithdrawal({
                    v: 1, homeId, brokerId, ownerAccountId: accountId, ...reviewed.ref,
                }, reviewed.withdrawalSeed);
                if (!signedEnd) throw new Error('Expected to sign the Analytics withdrawal');
                const stopped = await post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, signedEnd);
                expect(stopped.statusCode, stopped.body).toBe(200);
            }
            if (encryptionMode === 'plain') {
                const viewRevision = analyticsView.revision + 1;
                expect(await invalidateHostedDataView({
                    hostedDataViewId: analyticsView.id, requesterAccountId: accountId, viewRevision,
                })).toEqual({ ok: true, status: 'invalidated' });
                await db.artifact.update({
                    where: { id: armedAnalytics.viewArtifactId }, data: { bodyVersion: viewRevision },
                });
                const republished = await post(HOSTED_DATA_VIEW_PUBLISH_PATH_V1, {
                    id: analyticsView.id,
                    viewArtifactId: armedAnalytics.viewArtifactId,
                    viewRevision,
                    expectedRevision: analyticsView.revision,
                    source: { kind: 'broker_delivery' },
                });
                expect(republished.statusCode, republished.body).toBe(200);
                expect(republished.json()).toMatchObject({ id: analyticsView.id, revision: analyticsView.revision + 1 });
                const readsBeforeReopen = analyticsReads;
                expect(await openNotice(batchNotices[0]!)).toEqual(batchNotice);
                expect(analyticsReads).toBe(readsBeforeReopen);
            }
            for (const spy of logSpies) spy.mockRestore();

            const telegramToken = '123456789:AAAAAAA_123456789012345678901234';
            const database = await addEntry('data_view_query', target.href);
            const telegram = await addEntry('telegram_automation_result', telegramToken);
            const everyMs = 15 * 60_000;
            const baseTime = Date.now();
            const credentialReads = () => queries.mock.calls.filter(([statement]) => typeof statement === 'string'
                && statement.includes('pin.entry_digest = ANY')).length;
            const encryptedReportChanges = [
                { pinCount: 2, change: 'withdraw_bot' },
                { pinCount: 20, change: 'replace_database' },
                { pinCount: 2, change: 'replace_bot' },
                { pinCount: 2, change: 'withdraw_permission' },
            ] as const;
            for (const { pinCount, change } of encryptionMode === 'e2ee' ? encryptedReportChanges : []) {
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
                            CASE WHEN hours IN (0, 1) THEN 13 ELSE 2 END AS amount FROM generate_series(-100, 3) AS hours`,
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
                createBrokerDataViewDeliveryOperandContextV1(permissionId, keyId), {
                    ...alertOperand, delivery: { ...alertOperand.delivery, ...(encryptionMode === 'plain' ? { includeFacts: true } : {}) },
                }) };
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
            const checkFirstBad = encryptionMode === 'plain' && !inboxOnly && !fullInbox && !historyOnly && !switchMode;
            const shareFailedChannel = _title === 'keeps private and shared notices when the optional Telegram Channel fails';
            const alertChart = shareFailedChannel ? encodeAnalyticsViewArtifact({
                title: 'Orders', hostedDataViewId: alertOperand.view.id,
                source: { kind: 'product-analytics', query: analyticsQuery },
                presentation: { kind: 'chart', measure: 'events' },
            }) : undefined;
            const armedAlert = await armDelivery(alertOperand.view, alertAutomationId, alertTriggerId, startsAt, hour, {
                brokerId, permission: alertPermission.ref, input: alertInput,
            }, undefined, alertChart, checkFirstBad);
            const firstBadInvestigationId = checkFirstBad ? await linkInvestigation({
                automationId: alertAutomationId, triggerId: alertTriggerId,
                viewId: armedAlert.viewArtifactId, viewRevision: alertOperand.view.revision,
            }) : undefined;

            async function linkInvestigation(source: { automationId: string; triggerId: string; viewId: string; viewRevision: number }) {
                const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2(
                    createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: '/repo', prompt: 'Investigate the check' }),
                );
                if (recipe.kind !== 'available') throw new Error('Expected the investigation Workflow recipe');
                const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}' } });
                const investigation = await db.automation.create({ data: {
                    accountId, name: 'Investigate the check', templateVersion: 1, templateCiphertext: recipe.serialized,
                    workflowDefinitionId: formatWorkflowDefinitionRefV1({ kind: 'builtin', id: ASSIGNMENT_FIX_STARTER_KEY_V1 }),
                    assignments: { create: { machineId: machine.id, enabled: true } },
                } });
                await createAutomationTrigger({
                    accountId, authentication: { authenticationAuthority: 'present_user' }, automationId: investigation.id, triggerId: randomUUID(),
                    trigger: { kind: 'pluginEvent', enabled: true, eventRef: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1,
                        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(randomUUID()), sourceContractVersion: 1,
                        observationTransport: { kind: 'checkpointedPull' },
                        homeViewCheck: source,
                    },
                });
                return investigation.id;
            }
            async function investigationPeriods(investigationId: string | undefined) {
                if (!investigationId) throw new Error('Expected a linked investigation Workflow');
                const runs = await db.automationRun.findMany({ where: { automationId: investigationId },
                    orderBy: { causeOccurredAt: 'asc' }, select: { causeOccurredAt: true } });
                return runs.map(run => run.causeOccurredAt?.getTime());
            }

            if (_title === 'investigates the second cold breach only across comparable Home looks') {
                const cases = [
                    { readings: [[0, 44], [1, 42]], lookOffsets: [0, 1], consecutiveReadings: 2, toldAt: [1], investigationAt: 1 },
                    { readings: [[0, 44]], lookOffsets: [0], consecutiveReadings: 1, toldAt: [0] },
                    { readings: [[0, 44], [2, 42]], lookOffsets: [0, 1, 2], consecutiveReadings: 2, toldAt: [2] },
                    { readings: [[0, 60], [1, 44], [2, 42]], lookOffsets: [0, 1, 2], consecutiveReadings: 2, toldAt: [2], investigationAt: 2 },
                ] as const;
                for (const [index, fixture] of cases.entries()) {
                    const initialDue = startsAt + (index + 1) * 4 * hour;
                    const first = new Date(initialDue - hour).toISOString();
                    const readings = fixture.readings.map(([offset, value]) => `(${offset}, ${value})`).join(', ');
                    const check = {
                        ...alertOperand,
                        view: { ...alertOperand.view, id: randomUUID() },
                        source: { ...alertOperand.source, definition: { ...alertOperand.source.definition, statement: {
                            ...alertOperand.source.definition.statement,
                            sql: `SELECT TIMESTAMPTZ '${first}' + hours * INTERVAL '1 hour' AS period,
                                amount FROM (VALUES ${readings}) AS numbers(hours, amount) ORDER BY period`,
                        } } },
                        delivery: { ...alertOperand.delivery, includeFacts: true, condition: {
                            ...alertOperand.delivery.condition, direction: 'below', threshold: 50,
                            consecutiveReadings: fixture.consecutiveReadings,
                        } },
                    };
                    const id = randomUUID();
                    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
                    const checkPermissionId = randomUUID();
                    const input = { sealedOperand: await sealBrokerEntrySecret(key,
                        createBrokerDataViewDeliveryOperandContextV1(checkPermissionId, keyId), check) };
                    const signed = await prepareInstalledBrokerPermission(authority, {
                        brokerId, wrappingKey, actionId, input, entries: [database, telegram], permissionId: checkPermissionId,
                        startsAt: initialDue, endsAt: Number.MAX_SAFE_INTEGER,
                        subject: { kind: 'schedule', automationId: id, triggerId, triggerRevision: 0,
                            schedule: { kind: 'interval', everyMs: hour, scheduleExpr: null, timezone: null } },
                    });
                    if (!signed) throw new Error('Expected the App to sign the number check');
                    const enrolled = await post(HOME_BROKER_PERMISSIONS_PATH_V1, signed.enrollment);
                    expect(enrolled.statusCode, enrolled.body).toBe(201);
                    const armed = await armDelivery(check.view, id, triggerId, initialDue, hour,
                        { brokerId, permission: signed.ref, input }, undefined, undefined, true);
                    const followUpId = await linkInvestigation({ automationId: id, triggerId,
                        viewId: armed.viewArtifactId, viewRevision: check.view.revision });
                    const toldAt: number[] = [];
                    for (const offset of fixture.lookOffsets) {
                        const run = await runDue(id, initialDue + offset * hour, 'succeeded');
                        if ((await readSettledReading(triggerId, run.id))?.told) toldAt.push(offset);
                    }
                    expect(toldAt).toEqual(fixture.toldAt);
                    const runs = await db.automationRun.findMany({ where: { automationId: followUpId },
                        select: { triggerEvidenceEnvelope: true } });
                    if ('investigationAt' in fixture) {
                        const due = initialDue + fixture.investigationAt * hour;
                        expect(runs.map(run => JSON.parse(run.triggerEvidenceEnvelope!))).toMatchObject([{ t: 'plain', v: {
                            homeViewCheck: { evidence: { t: 'plain', v: {
                                value: 42, limit: 50, period: { from: due - hour, to: due },
                            } } },
                        } }]);
                    } else {
                        expect(runs).toEqual([]);
                    }
                    await db.automation.update({ where: { id }, data: { enabled: false } });
                }
                return;
            }

            async function alertOccurrence(scheduledFor: number, restartAfterNotice = false) {
                const sqlBefore = postgresBoundary.calls;
                const run = await runDue(alertAutomationId, scheduledFor, refuseChannel ? 'failed' : 'succeeded', restartAfterNotice);
                if (refuseChannel) expect(run.errorCode).toBe('hosted_data_view_alert_not_delivered');
                const openedResult = await readRunResult(run.id);
                if (encryptionMode === 'plain' && !refuseChannel) {
                    expect(openedResult.statusCode, openedResult.body).toBe(200);
                    expect(openedResult.json()).toMatchObject({
                        ok: true, sourceKind: 'database_query', viewId: alertOperand.view.id, rowCount: expect.any(Number),
                        projection: { columns: expect.arrayContaining([expect.objectContaining({ name: 'amount' })]),
                            rows: expect.arrayContaining([expect.objectContaining({ cells: expect.any(Array) })]) },
                    });
                } else {
                    expect(openedResult.statusCode, openedResult.body).toBe(409);
                    expect(openedResult.json()).toMatchObject({ ok: false, code: 'data_view_result_unavailable' });
                    expect(run.dataViewResultCiphertext).toBeNull();
                    expect(run.dataViewResultRowCount).toBeNull();
                }
                expect(postgresBoundary.calls).toBe(sqlBefore + 1);
                const response = retainedJobs.get(permissionId);
                if (encryptionMode === 'e2ee') expect(response).not.toHaveProperty('result.runProjection');
                expect(response).toMatchObject({ ok: true, result: expect.any(Object) });
                if (typeof response !== 'object' || !response || !('result' in response)) {
                    throw new Error('Expected the retained alert result');
                }
                return { ...BrokerDataViewDeliveryResultV1Schema.parse(response.result), runId: run.id };
            }
            if (fullInbox === 'withChannel') {
                const freeBudget = await fillInboxBudget();
                const inboxBefore = (await inbox()).map(notice => notice.id).sort();
                const phoneBefore = phoneAlerts().length;
                const delivered = await runDue(alertAutomationId, startsAt, 'succeeded');
                expect(delivered.errorCode).toBe('hosted_data_view_alert_inbox_not_delivered');
                expect(await readSettledReading(alertTriggerId, delivered.id)).toHaveProperty('told', false);
                expect((await inbox()).map(notice => notice.id).sort()).toEqual(inboxBefore);
                expect(phoneAlerts()).toHaveLength(phoneBefore);
                expect(outgoingAlerts).toHaveLength(1);
                await freeBudget();
                await runDue(alertAutomationId, startsAt + hour, 'succeeded');
                expect(retainedJobs.get(permissionId)).toMatchObject({ ok: true, result: { decision: 'cooldown',
                    observation: { lastDeliveredAt: expect.any(Number) },
                } });
                expect(outgoingAlerts).toHaveLength(1);
                expect(await inbox()).toHaveLength(inboxBefore.length + 1);
                return;
            }
            if (shareFailedChannel) {
                await makeShareEligibleForTest(accountId, installedAccount.id);
                expect(await inTx(tx => setArtifactAccessGrantInTx(tx, {
                    actorAccountId: accountId, artifactId: armedAlert.viewArtifactId,
                    principal: { kind: 'account', accountId: installedAccount.id }, accessLevel: 'view',
                }))).toMatchObject({ ok: true });
                const viewerToken = await createAccountTokenForTests(installedAccount.id, {
                    kind: 'account', authority: 'present_user', signIn: 'new',
                });
                const url = sharedChartCheckConsentPathV1({ automationId: alertAutomationId, triggerId: alertTriggerId });
                const response = await api.inject({
                    method: 'POST', url, headers: { authorization: `Bearer ${viewerToken}` }, payload: { kind: 'ask' },
                });
                expect(response.statusCode, response.body).toBe(200);
                const { consent } = SharedChartCheckConsentSuccessV1Schema.parse(response.json());
                if (consent.kind !== 'viewer' || !consent.myConsent) throw new Error('Expected the Chart viewer to ask');
                expect((await post(url, { kind: 'answer', decision: 'accept', requestId: consent.myConsent.requestId })).statusCode).toBe(200);
                const before = (await inbox(installedAccount.id)).map(notice => notice.id);
                const privateBefore = (await inbox()).length;
                refuseChannel = true;
                const delivered = await runDue(alertAutomationId, startsAt, 'failed');
                expect(delivered.errorCode).toBe('hosted_data_view_alert_not_delivered');
                expect(await inbox()).toHaveLength(privateBefore + 1);
                const shared = (await inbox(installedAccount.id)).filter(notice => !before.includes(notice.id));
                expect(shared).toHaveLength(1);
                expect(readNoticeBody((await openNotice(shared[0]!, 'plain', installedAccount.id)).body).source)
                    .toMatchObject({ topic: 'shared_chart_check', event: 'noticed', occurredAtMs: startsAt });
                await runDue(alertAutomationId, startsAt + hour, 'succeeded');
                expect(outgoingAlerts).toHaveLength(1);
                return;
            }
            const phoneBeforeTelegram = phoneAlerts().length;
            const inboxBeforeDatabaseAlert = await inbox();
            refuseChannel = encryptionMode === 'e2ee';
            const triggered = await alertOccurrence(startsAt, true);
            refuseChannel = false;
            expect(triggered).toMatchObject({ decision: 'deliver', observation: {
                signal: 'active', lastObservedPeriodTo: startsAt,
            } });
            expect(outgoingAlerts).toHaveLength(1);
            expect(outgoingAlerts[0]).toBe(`13 at ${utcTime(startsAt)} UTC. You wanted to know above 10.`);
            const noticesBeforeRecovery = await inbox();
            expect(noticesBeforeRecovery).toHaveLength(inboxBeforeDatabaseAlert.length + 1);
            if (firstBadInvestigationId) expect(await investigationPeriods(firstBadInvestigationId)).toEqual([]);
            const replayedReading = await readSettledReading(alertTriggerId, triggered.runId);
            const replayedNotice = noticesBeforeRecovery.find(notice => !inboxBeforeDatabaseAlert.some(before => before.id === notice.id));
            if (!replayedNotice) throw new Error('Expected the Inbox notice retained across the retry');
            const written = await openNotice(replayedNotice);
            const writtenBody = readNoticeBody(written.body);
            expect(replayedReading).toHaveProperty('told', encryptionMode === 'e2ee' ? true : {
                title: AccountNoticeArtifactHeaderV1Schema.parse(written.header).title,
                body: writtenBody.body,
                ...(writtenBody.metricCurve && { curve: writtenBody.metricCurve }),
            });
            expect(phoneAlerts()).toHaveLength(phoneBeforeTelegram + 1);
            const cooled = await alertOccurrence(startsAt + hour);
            expect(cooled).toMatchObject({ decision: 'cooldown', observation: {
                signal: 'active', lastObservedPeriodTo: startsAt + hour, lastDeliveredAt: expect.any(Number),
            } });
            expect(outgoingAlerts).toHaveLength(1);
            refuseChannel = encryptionMode === 'e2ee';
            const recoveryPhone = refuseChannel ? `ExponentPushToken[${randomUUID()}]` : undefined;
            if (recoveryPhone) {
                await db.accountPushToken.create({ data: { accountId, token: recoveryPhone } });
                refusePhone = true;
                noticeIdsAtFirstPhoneAttempt = undefined;
            }
            const phonesBeforeRecovery = phoneAlerts().length;
            const recovered = await alertOccurrence(startsAt + 2 * hour);
            if (refuseChannel) {
                expect(recovered.channel).toEqual({ kind: 'failed', code: 'hosted_data_view_alert_not_delivered' });
            } else {
                expect(recovered.channel?.kind).toBe('delivered');
            }
            refuseChannel = false;
            expect(recovered).toMatchObject({ decision: 'deliverRecovery', observation: {
                signal: 'recovered', lastObservedPeriodTo: startsAt + 2 * hour, lastDeliveredAt: cooled.observation?.lastDeliveredAt,
            } });
            expect(outgoingAlerts).toHaveLength(2);
            const recoveryText = `Back to 2 at ${utcTime(startsAt + 2 * hour)} UTC.`;
            expect(outgoingAlerts[1]).toBe(recoveryText);
            const recoveryNotices = (await inbox()).filter(notice => !noticesBeforeRecovery.some(before => before.id === notice.id));
            expect(recoveryNotices).toHaveLength(1);
            const recoveredNotice = await openNotice(recoveryNotices[0]!);
            const recoveryBody = readNoticeBody(recoveredNotice.body);
            expect(recoveryBody).toMatchObject({ type: 'update' });
            const recoveryAttempts = phoneAlerts().slice(phonesBeforeRecovery);
            const firstPhone = recoveryAttempts.filter(message => message.to === pushToken);
            expect(firstPhone).toHaveLength(recoveryPhone ? 2 : 1);
            if (recoveryPhone) {
                const expectedNoticeIds = [...noticesBeforeRecovery, ...recoveryNotices].map(({ id }) => id).sort();
                expect(noticeIdsAtFirstPhoneAttempt?.sort()).toEqual(expectedNoticeIds);
                expect(recoveryAttempts.filter(message => message.to === recoveryPhone)).toHaveLength(1);
                expect(firstPhone[1]).toEqual(firstPhone[0]);
                await db.accountPushToken.deleteMany({ where: { accountId, token: recoveryPhone } });
            }
            if (encryptionMode === 'plain') {
                expect(recoveryBody.body).toBe(recoveryText);
                expect(recovered.metricCurve?.points[recovered.metricCurve.pointIndex]?.value).toBe(2);
                expect(recoveryBody.metricCurve).toEqual(recovered.metricCurve);
                expect(phoneAlerts().at(-1)).toMatchObject({ to: pushToken, body: recoveryText });
            } else {
                expect(recovered).not.toHaveProperty('facts');
                expect(recoveryBody).not.toHaveProperty('metricCurve');
                expect(firstPhone.at(-1)).toMatchObject({ to: pushToken, title: 'Happier', body: 'Your alert is back to normal.' });
            }

            vi.setSystemTime(baseTime);
            const privatePermissionId = randomUUID();
            const privateAutomationId = randomUUID();
            const privateTriggerId = randomUUID();
            const privatePeriod = new Date(startsAt).toISOString();
            const privateSource = { ...alertOperand.source, definition: { ...alertOperand.source.definition,
                statement: { ...alertOperand.source.definition.statement,
                    sql: alertOperand.source.definition.statement.sql.replace(firstPeriod, privatePeriod)
                        .replace('hours IN (0, 1) THEN 13 ELSE 2', 'hours IN (0, 1, 3, 4, 6, 8, 9, 11) THEN 2 ELSE 13')
                        .replace('generate_series(-100, 3)', 'generate_series(-100, 13)') } } };
            const privateOperand = { view: { id: randomUUID(), revision: 1 },
                source: privateSource, delivery: { ...alertOperand.delivery,
                    ...(encryptionMode === 'plain' ? { includeFacts: true } : {}),
                    condition: { ...alertOperand.delivery.condition, direction: 'below' as const, consecutiveReadings: 1 } } };
            const privateInput = { sealedOperand: await sealBrokerEntrySecret(key,
                createBrokerDataViewDeliveryOperandContextV1(privatePermissionId, keyId), privateOperand) };
            const privatePermission = await prepareInstalledBrokerPermission(authority, {
                brokerId, wrappingKey, actionId, input: privateInput, entries: [database], permissionId: privatePermissionId,
                startsAt, endsAt: Number.MAX_SAFE_INTEGER,
                subject: { kind: 'schedule', automationId: privateAutomationId, triggerId: privateTriggerId, triggerRevision: 0,
                    schedule: { kind: 'interval', everyMs: hour, scheduleExpr: null, timezone: null } },
            });
            if (!privatePermission) throw new Error('Expected the App to sign the private alert');
            expect((await post(HOME_BROKER_PERMISSIONS_PATH_V1, privatePermission.enrollment)).statusCode).toBe(201);
            const privateSchedule = { kind: 'interval', everyMs: hour, scheduleExpr: null, timezone: null } as const;
            const privatePin = { brokerId, permission: privatePermission.ref, input: privateInput };
            const name = encryptionMode === 'plain' ? 'My activity check' : 'Automation';
            const armedPrivate = await armDelivery(privateOperand.view, privateAutomationId, privateTriggerId, startsAt, hour, privatePin, name);
            const privateStored = await db.automation.findUniqueOrThrow({ where: { id: privateAutomationId } });
            expect(privateStored.name).toBe(name);
            expect(JSON.parse(privateStored.templateCiphertext)).toEqual({
                kind: 'observationOnly', templateVersion: 1, brokerDelivery: privatePin,
            });
            if (encryptionMode === 'e2ee') {
                const readableAutomationId = randomUUID();
                const readableRule = await post('/v3/automations', {
                    automationId: readableAutomationId, name: 'Private alert', enabled: true, assignments: [],
                    cloudDataView: { dataViewId: privateOperand.view.id, revision: privateOperand.view.revision },
                    observationOnly: { kind: 'observationOnly', templateVersion: 1,
                        hostedDataViewAlert: { condition: privateOperand.delivery.condition } },
                    triggers: [{ triggerId: randomUUID(), intervalStartsAt: startsAt,
                        trigger: { kind: 'schedule', enabled: true, schedule: privateSchedule } }],
                });
                expect(readableRule.statusCode).toBeGreaterThanOrEqual(400);
                expect(await db.automation.findUnique({ where: { id: readableAutomationId } })).toBeNull();
            }
            const priorSends = telegramCalls;
            const healthy = await runDue(privateAutomationId, startsAt, 'succeeded');
            const readings = [{ run: healthy, reply: retainedJobs.get(privatePermissionId), due: startsAt, value: 13, outcome: 'good', told: false }];
            expect(retainedJobs.get(privatePermissionId)).toMatchObject({ ok: true, result: { decision: 'recovery',
                observation: { signal: 'recovered', lastDeliveredAt: null, lastObservedPeriodTo: startsAt } } });
            let privateDeliveredAt: number | null | undefined;
            for (const [offset, decision, signal, consecutiveFailures] of [
                [1, 'deliver', 'active', 1], [2, 'cooldown', 'active', 2], [3, 'deliverRecovery', 'recovered', 0],
            ] as const) {
                const due = startsAt + offset * hour;
                const run = await runDue(privateAutomationId, due, 'succeeded');
                expect(run.dataViewResultCiphertext).toBeNull();
                expect(run.dataViewResultRowCount).toBeNull();
                const reply = retainedJobs.get(privatePermissionId);
                if (decision === 'cooldown') {
                    privateDeliveredAt = BrokerDataViewDeliveryResultV1Schema.parse((reply as { result: unknown }).result)
                        .observation?.lastDeliveredAt;
                    expect(privateDeliveredAt).toBeGreaterThanOrEqual(due - hour);
                    expect(privateDeliveredAt).toBeLessThan(due);
                }
                const metricCurve = encryptionMode === 'plain' && decision !== 'cooldown' ? {
                    limit: { value: 10, side: 'below' },
                    pointIndex: 11,
                    points: Array.from({ length: 12 }, (_, index) => {
                        const periodEnd = due - (11 - index) * hour;
                        const periodStart = periodEnd - hour;
                        const value = periodStart === startsAt || periodStart === startsAt + hour ? 2 : 13;
                        return { periodStart, periodEnd, value };
                    }),
                } : undefined;
                readings.push({ run, reply, due, value: decision === 'deliverRecovery' ? 13 : 2,
                    outcome: decision === 'deliverRecovery' ? 'good' : 'crossed', told: decision !== 'cooldown' });
                expect(reply).toEqual({ ok: true, result: {
                    reading: expect.anything(),
                    decision, observation: { signal, consecutiveFailures, lastObservedPeriodTo: due, lastDeliveredAt: decision === 'deliver' ? null : privateDeliveredAt,
                        conditionFingerprint: expect.any(String) },
                    ...(decision === 'deliver' ? { crossings: [due],
                        ...(encryptionMode === 'plain' ? { investigation: { at: due, evidence: { t: 'plain', v: {
                            period: { from: due - hour, to: due }, value: 2, limit: 10, chart: metricCurve,
                        } } } } : {}) } : {}),
                    ...(decision === 'deliver' && encryptionMode === 'plain'
                        ? { facts: [{ value: 2, limit: 10, direction: 'below', periodStart: due - hour, periodEnd: due }] }
                        : {}),
                    ...(decision === 'deliverRecovery' && encryptionMode === 'plain'
                        ? { facts: [{ value: 13, periodStart: due - hour, periodEnd: due }] }
                        : {}),
                    ...(metricCurve ? { metricCurve } : {}),
                } });
            }

            const fellAgainAt = startsAt + 4 * hour;
            const beforeFellAgain = (await inbox()).length;
            await runDue(privateAutomationId, fellAgainAt, 'succeeded');
            const crossing = BrokerDataViewDeliveryResultV1Schema.parse(
                (retainedJobs.get(privatePermissionId) as { result: unknown }).result,
            );
            expect(crossing.decision).toBe('deliver');
            expect((await inbox()).length).toBe(beforeFellAgain + 1);
            const prior = crossing.observation;
            expect(prior).toMatchObject({ signal: 'active', lastObservedPeriodTo: fellAgainAt });

            const withdraw = async (permission: typeof privatePermission) => {
                if (!permission.withdrawalSeed) throw new Error('Expected the review to retain its withdrawal seed');
                const withdrawal = await signInstalledBrokerPermissionWithdrawal({ v: 1, brokerId, homeId,
                    ownerAccountId: accountId, ...permission.ref }, permission.withdrawalSeed);
                if (!withdrawal) throw new Error('Expected the App to sign withdrawal');
                expect((await post(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal)).statusCode).toBe(200);
            };

            async function renew(
                previous: typeof privatePermission, current: typeof armedPrivate, due: number,
                operand: typeof privateOperand, schedule: typeof privateSchedule,
            ) {
                const permissionId = randomUUID();
                const revision = current.triggers[0]!.revision;
                const input = { sealedOperand: await sealBrokerEntrySecret(key,
                    createBrokerDataViewDeliveryOperandContextV1(permissionId, keyId), operand) };
                const permission = await prepareInstalledBrokerPermission(authority, {
                    brokerId, wrappingKey, actionId, input, entries: [database], permissionId,
                    startsAt: due, endsAt: Number.MAX_SAFE_INTEGER,
                    subject: { kind: 'schedule', automationId: privateAutomationId, triggerId: privateTriggerId,
                        triggerRevision: revision + 1, schedule },
                    replaces: previous.ref, withdrawsPredecessor: true,
                });
                if (!permission) throw new Error('Expected the App to sign the check');
                expect((await post(HOME_BROKER_PERMISSIONS_PATH_V1, permission.enrollment)).statusCode).toBe(201);
                const edited = await api.inject({
                    method: 'PUT', url: `/v3/automations/${privateAutomationId}`, headers: { authorization: `Bearer ${token}` },
                    payload: {
                        name: encryptionMode === 'plain' ? 'Updated activity check' : name,
                        description: null, enabled: true, assignments: [], removedTriggers: [],
                        expectedTemplateVersion: current.templateVersion,
                        cloudDataView: { dataViewId: operand.view.id, revision: operand.view.revision },
                        observationOnly: { kind: 'observationOnly', templateVersion: current.templateVersion + 1,
                            brokerDeliveryReview: 'YQ', brokerDelivery: { brokerId, permission: permission.ref, input } },
                        triggers: [{ kind: 'existing', triggerId: privateTriggerId, expectedRevision: revision, enabled: true,
                            intervalStartsAt: due, trigger: { kind: 'schedule', schedule, advanceRevision: true } }],
                    },
                });
                expect(edited.statusCode, edited.body).toBe(200);
                expect(edited.json()).toMatchObject({ triggers: [{ revision: revision + 1, nextRunAt: due, schedule }] });
                return { permission, input, saved: edited.json<typeof armedPrivate>() };
            }

            const stillLowAt = fellAgainAt + hour;
            const editedSchedule = { ...privateSchedule, everyMs: 2 * hour };
            const renewed = await renew(privatePermission, armedPrivate, stillLowAt, {
                ...privateOperand,
                delivery: { ...privateOperand.delivery,
                    condition: { ...privateOperand.delivery.condition, notifyOnMissingUpdates: true } },
            }, editedSchedule);
            const submitPrivate = (permission: typeof privatePermission.ref, input: typeof privateInput, scheduledFor: number,
                ownerAccountId = accountId) => post(HOME_BROKER_JOBS_PATH_V1, {
                occurrence: { v: 1, kind: 'schedule', brokerId, homeId, ownerAccountId, permission, actionId, scheduledFor }, input,
            });
            vi.setSystemTime(stillLowAt);
            const sqlBeforeRefusal = postgresBoundary.calls;
            expect((await submitPrivate(renewed.permission.ref, privateInput, stillLowAt)).json()).toMatchObject({ ok: false });
            expect((await submitPrivate(renewed.permission.ref, renewed.input, stillLowAt, randomUUID())).json()).toMatchObject({ ok: false });
            const foreignView = { sealedOperand: await sealBrokerEntrySecret(key,
                createBrokerDataViewDeliveryOperandContextV1(renewed.permission.ref.permissionId, keyId),
                { ...privateOperand, view: { ...privateOperand.view, revision: 2 } }) };
            expect((await submitPrivate(renewed.permission.ref, foreignView, stillLowAt)).json()).toMatchObject({ ok: false });
            expect(postgresBoundary.calls).toBe(sqlBeforeRefusal);
            await withdraw(privatePermission);

            const beforeStillLow = (await inbox()).length;
            await runDue(privateAutomationId, stillLowAt, 'succeeded');
            const stillLow = retainedJobs.get(renewed.permission.ref.permissionId);
            expect(stillLow).toMatchObject({ ok: true, result: { decision: 'cooldown',
                observation: { signal: 'active', lastObservedPeriodTo: stillLowAt, consecutiveFailures: 2 } } });
            expect((await inbox()).length).toBe(beforeStillLow);
            expect((await submitPrivate(privatePermission.ref, privateInput, stillLowAt)).json())
                .toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
            await runAutomationScheduleWorkerPass({ now: new Date(stillLowAt) });
            expect(await db.automationRun.count({ where: { automationId: privateAutomationId, scheduledAt: new Date(stillLowAt) } })).toBe(1);

            const paused = await api.inject({
                method: 'PUT', url: `/v3/automations/${privateAutomationId}`, headers: { authorization: `Bearer ${token}` },
                payload: {
                    name: renewed.saved.name, description: null, enabled: true, assignments: [], removedTriggers: [],
                    expectedTemplateVersion: renewed.saved.templateVersion,
                    triggers: [{ kind: 'existing', triggerId: privateTriggerId, expectedRevision: renewed.saved.triggers[0]!.revision, enabled: false }],
                },
            });
            expect(paused.statusCode, paused.body).toBe(200);
            expect(paused.json()).toMatchObject({ triggers: [{ enabled: false, nextRunAt: null }] });
            const resumedAt = stillLowAt + 2 * editedSchedule.everyMs;
            vi.setSystemTime(resumedAt);
            await runAutomationScheduleWorkerPass({ now: new Date(resumedAt) });
            expect(await db.automationRun.count({ where: { automationId: privateAutomationId, scheduledAt: new Date(resumedAt) } })).toBe(0);
            const resumed = await renew(renewed.permission, paused.json<typeof armedPrivate>(), resumedAt, privateOperand, privateSchedule);
            await withdraw(renewed.permission);
            expect((await submitPrivate(renewed.permission.ref, renewed.input, resumedAt)).json())
                .toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
            const investigationId = encryptionMode === 'plain' ? await linkInvestigation({
                automationId: privateAutomationId, triggerId: privateTriggerId,
                viewId: armedPrivate.viewArtifactId, viewRevision: privateOperand.view.revision,
            }) : undefined;
            if (investigationId) await db.automationAssignment.updateMany({
                where: { automationId: investigationId }, data: { enabled: false },
            });
            await runDue(privateAutomationId, resumedAt, 'succeeded');
            expect(retainedJobs.get(resumed.permission.ref.permissionId)).toMatchObject({ ok: true, result: { decision: 'deliver',
                reading: expect.anything(),
                observation: { signal: 'active', lastObservedPeriodTo: resumedAt, consecutiveFailures: 1,
                    conditionFingerprint: prior?.conditionFingerprint, lastDeliveredAt: expect.any(Number) } } });
            expect((await inbox()).length).toBe(beforeStillLow + 1);

            const catchUpPeriods = [resumedAt - 2 * hour, resumedAt];
            expect(retainedJobs.get(resumed.permission.ref.permissionId)).toHaveProperty('result.crossings', catchUpPeriods);
            if (encryptionMode === 'plain') {
                expect(retainedJobs.get(resumed.permission.ref.permissionId)).toHaveProperty('result.facts', expect.arrayContaining([
                    expect.objectContaining({ value: 2, periodEnd: catchUpPeriods[0] }),
                    expect.objectContaining({ value: 2, periodEnd: catchUpPeriods[1] }),
                ]));
                expect(await investigationPeriods(investigationId)).toEqual([]);
            } else {
                const privateCatchUp = retainedJobs.get(resumed.permission.ref.permissionId);
                expect(privateCatchUp).not.toHaveProperty('result.metricCurve');
                expect(privateCatchUp).not.toHaveProperty('result.facts');
            }
            const sqlAfterOriginal = postgresBoundary.calls;
            const retainedReplay = await submitPrivate(resumed.permission.ref, resumed.input, resumedAt);
            expect(retainedReplay.statusCode, retainedReplay.body).toBe(200);
            expect(retainedReplay.json()).toMatchObject({ ok: true, result: { decision: 'deliver' } });
            expect(retainedReplay.json()).toHaveProperty('result.reading', {
                at: resumedAt, period: { from: resumedAt - hour, to: resumedAt }, outcome: 'crossed',
                ...(encryptionMode === 'plain' ? { value: 2, limits: [10] } : {}),
            });
            if (encryptionMode === 'plain') {
                const encryptedReplay = await broker.app.inject({
                    method: 'POST', url: BROKER_JOBS_PATH_V1 + '?checkReading=e2ee',
                    headers: { authorization: `Bearer ${home.envBase.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN}` },
                    payload: { occurrence: { v: 1, kind: 'schedule', brokerId, homeId, ownerAccountId: accountId,
                        permission: resumed.permission.ref, actionId, scheduledFor: resumedAt }, input: resumed.input },
                });
                expect(encryptedReplay.statusCode, encryptedReplay.body).toBe(200);
                expect(encryptedReplay.json()).toHaveProperty('result.reading', {
                    at: resumedAt, period: { from: resumedAt - hour, to: resumedAt }, outcome: 'crossed',
                });
                expect(encryptedReplay.json()).not.toHaveProperty('result.facts');
                expect(encryptedReplay.json()).not.toHaveProperty('result.metricCurve');
            }
            expect(postgresBoundary.calls).toBe(sqlAfterOriginal);

            await runDue(privateAutomationId, resumedAt + hour, 'succeeded');
            const recoveredAt = resumedAt + 4 * hour;
            const latestApproval = await renew(resumed.permission, resumed.saved, recoveredAt, privateOperand, privateSchedule);
            await withdraw(resumed.permission);
            const inboxBeforeCatchUpRecovery = (await inbox()).map(({ id }) => id);
            const phonesBeforeCatchUpRecovery = phoneAlerts().length;
            await runDue(privateAutomationId, recoveredAt, 'succeeded');
            const recoveredCrossing = recoveredAt - hour;
            const catchUp = retainedJobs.get(latestApproval.permission.ref.permissionId);
            expect(catchUp).toHaveProperty('result.crossings', [recoveredCrossing]);
            expect(catchUp).toHaveProperty('result.reading', expect.objectContaining({ outcome: 'good', period: { from: recoveredCrossing, to: recoveredAt } }));
            expect(phoneAlerts().slice(phonesBeforeCatchUpRecovery)).toHaveLength(1);
            expect(readPushTapRouteV1(phoneAlerts().at(-1)?.data)).toMatchObject({
                topic: 'notify_me', data: { crossing: recoveredCrossing },
            });
            const writtenNotices = (await inbox()).filter(({ id }) => !inboxBeforeCatchUpRecovery.includes(id));
            expect(writtenNotices).toHaveLength(1);
            const newNotice = readNoticeBody((await openNotice(writtenNotices[0]!)).body);
            if (encryptionMode === 'plain') {
                expect(newNotice.metricCurve?.points[newNotice.metricCurve.pointIndex]).toMatchObject({ periodEnd: recoveredCrossing, value: 2 });
                expect(catchUp).toHaveProperty('result.facts', expect.arrayContaining([
                    expect.objectContaining({ periodEnd: recoveredCrossing, value: 2 }),
                ]));
                expect(catchUp).toHaveProperty('result.facts', expect.not.arrayContaining([
                    expect.objectContaining({ periodEnd: recoveredAt }),
                ]));
                expect(await investigationPeriods(investigationId)).toEqual([]);
            } else {
                expect(catchUp).not.toHaveProperty('result.facts');
                expect(catchUp).not.toHaveProperty('result.metricCurve');
                expect(newNotice).not.toHaveProperty('metricCurve');
            }
            const changedAt = recoveredAt + hour;
            const changed = await renew(latestApproval.permission, latestApproval.saved, changedAt,
                { ...privateOperand, delivery: { ...privateOperand.delivery,
                    condition: { ...privateOperand.delivery.condition, threshold: 14 } } }, privateSchedule);
            await withdraw(latestApproval.permission);
            await runDue(privateAutomationId, changedAt, 'succeeded');
            const changedResult = retainedJobs.get(changed.permission.ref.permissionId);
            expect(changedResult).toMatchObject({ ok: true, result: { decision: 'deliver',
                observation: { signal: 'active', lastObservedPeriodTo: changedAt, consecutiveFailures: 1, lastDeliveredAt: null } } });
            expect(BrokerDataViewDeliveryResultV1Schema.parse((changedResult as { result: unknown }).result)
                .observation?.conditionFingerprint).not.toBe(prior?.conditionFingerprint);
            expect(telegramCalls).toBe(priorSends);

            if (encryptionMode === 'plain') {
                if (!investigationId || !firstBadInvestigationId) throw new Error('Expected two linked checks');
                const companionTrigger = await db.automationTrigger.findFirstOrThrow({
                    where: { automationId: investigationId, kind: 'pluginEvent' },
                });
                const source = HomeViewCheckLocatorV1Schema.parse({ automationId: privateAutomationId, triggerId: privateTriggerId,
                    viewId: armedPrivate.viewArtifactId, viewRevision: privateOperand.view.revision });
                const keyAt = (at: number) => buildHomeViewCheckReachedOccurrenceV1({
                    source, at, triggerId: companionTrigger.id, sourceSelectorId: companionTrigger.sourceSelectorId ?? '',
                }).occurrenceKey;
                const occurrenceKey = keyAt(resumedAt);
                await db.automationAssignment.updateMany({ where: { automationId: investigationId }, data: { enabled: true } });
                const readCount = postgresBoundary.calls;
                const startResponse = () => api.inject({ method: 'POST',
                    url: startHomeViewCheckResponsePathV1({ automationId: investigationId, triggerId: companionTrigger.id }),
                    headers: { authorization: `Bearer ${token}` },
                    payload: { at: resumedAt, occurrenceKey },
                });
                const response = await startResponse();
                expect(response.statusCode, response.body).toBe(200);
                const admitted = await db.automationRun.findFirstOrThrow({
                    where: { automationId: investigationId, causeOccurredAt: new Date(resumedAt) },
                    select: { id: true, occurrenceKey: true, triggerEvidenceEnvelope: true },
                });
                expect(JSON.parse(admitted.triggerEvidenceEnvelope!)).toMatchObject({ t: 'plain', v: {
                    homeViewCheck: { at: resumedAt, evidence: { t: 'plain', v: {
                        period: { from: resumedAt - hour, to: resumedAt }, value: 2, limit: 10,
                        chart: { points: expect.arrayContaining([{ periodStart: resumedAt - hour, periodEnd: resumedAt, value: 2 }]) },
                    } } },
                } });
                expect(response.json()).toEqual({ kind: 'run', runId: admitted.id });
                expect((await startResponse()).json()).toEqual(response.json());
                expect(postgresBoundary.calls).toBe(readCount);
                expect(admitted.occurrenceKey).toBe(occurrenceKey);
                const listOccurrence = async (automationId: string, occurrenceKey: string, deviceToken: string) => {
                    const response = await api.inject({
                        method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                        headers: { authorization: `Bearer ${deviceToken}` },
                        payload: { operation: 'list', request: { automationId, occurrenceKey, projection: 'membership', limit: 1 }, pageByteLimit: 16000 },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json().runs;
                };
                expect(await listOccurrence(investigationId, keyAt(resumedAt - 2 * hour), token)).toEqual([]);
                expect(await listOccurrence(investigationId, occurrenceKey, token)).toMatchObject([{ id: admitted.id }]);
                const secondDevice = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
                expect(await listOccurrence(investigationId, occurrenceKey, secondDevice)).toMatchObject([{ id: admitted.id }]);
                expect(await listOccurrence(firstBadInvestigationId, occurrenceKey, token)).toEqual([]);
            }

            const failedDue = changedAt + privateSchedule.everyMs;
            failDatabaseLook = true;
            const failedLook = await runDue(privateAutomationId, failedDue, 'failed');
            failDatabaseLook = false;
            const failedReply = retainedJobs.get(changed.permission.ref.permissionId);
            expect(failedLook.errorCode).toBe('database_connection_unavailable');

            const readEvents = (runId: string) => db.automationRunEvent.findMany({
                where: { runId, type: { in: ['hosted_data_view_alert_observation', 'hosted_data_view_alert_reading'] } },
                select: { type: true, payload: true },
            });
            for (const { run, reply, due, value, outcome, told } of readings) {
                const expected = { at: due, period: { from: due - hour, to: due }, outcome,
                    ...(encryptionMode === 'plain' ? { value, limits: [10] } : {}) };
                expect.soft(reply).toHaveProperty('result.reading', expected);
                expect.soft(await readEvents(run.id)).toEqual([
                    { type: 'hosted_data_view_alert_observation', payload: { sealed: expect.any(String), reading: {
                        ...expected, told: told && encryptionMode === 'plain' ? expect.objectContaining({ title: expect.any(String) }) : told,
                    } } },
                ]);
            }
            const failedReading = { at: failedDue, outcome: 'failed',
                ...(encryptionMode === 'plain' ? { reason: 'database_connection_unavailable' } : {}) };
            expect.soft(failedReply).toHaveProperty('details.reading', failedReading);
            expect.soft(await readEvents(failedLook.id)).toEqual([
                { type: 'hosted_data_view_alert_observation', payload: { sealed: expect.any(String), reading: { ...failedReading, told: false } } },
            ]);
        } finally {
            vi.useRealTimers();
            for (const spy of logSpies) spy.mockRestore();
            push.mockRestore();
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
