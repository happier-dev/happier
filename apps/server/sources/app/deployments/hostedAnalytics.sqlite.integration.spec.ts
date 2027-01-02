import { auth } from '@/app/auth/auth';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { buildApiTokenDeploymentVersionAnswerGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { hostedAnalyticsInFlightPrefix, hostedAnalyticsPartition, hostedAnalyticsQuiescencePrefix } from './hostedAnalyticsPartitionReads';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { z } from 'zod';
import cors from '@fastify/cors';
import { io as connectSocket } from 'socket.io-client';
import tweetnacl from 'tweetnacl';
import { request as httpRequest } from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DeploymentEnvironmentListHttpResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { ArtifactHttpLockedListItemV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import {
    HOSTED_ANALYTICS_CHANGED_EVENT_V1, HOSTED_ANALYTICS_WATCH_EVENT_V1,
    HostedAnalyticsExportResultV1Schema, HostedAnalyticsQueryInputV1Schema, HostedAnalyticsQueryResultV1Schema,
} from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { buildAccountStoredContentCompatibilitySocketAuthV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import {
  computeDeploymentTransitionRequestDigestV1,
  DEPLOYMENT_VERSION_ASK_ACTION_ID_V1,
  DEPLOYMENT_VERSION_LIST_ACTION_ID_V1,
  DEPLOYMENT_VERSION_PAUSE_ACTION_ID_V1,
  DEPLOYMENT_VERSION_START_ACTION_ID_V1,
  type DeploymentTransitionInputV1,
} from '@happier-dev/protocol';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { decideDeploymentVersionV1, DeploymentVersionHostedCountedPlanV1Schema, DeploymentVersionListResultV1Schema, DeploymentVersionServingV1Schema, DeploymentVersionStoredStepsV1Schema, DeploymentVersionTestV1Schema, DeploymentVersionWriteResultV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { PAGE_EVENT_MISSING_ANALYTICS_NAME_V1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { prepareDeploymentPageFiles } from '@happier-dev/protocol/deployments/deploymentPageFilesV1';
import type { ProjectSourcesCreateInputV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { db } from '@/storage/db';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { DeploymentContentV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptContentV1';
import { initFilesLocalFromEnv, loadFiles } from '@/storage/blob/files';
import { projectDeploymentVersionReadRow } from '../../../../ui/sources/components/projects/deployments/versions/deploymentVersionReadRow';
import { ANALYTICS_INGEST_LIMITS_V1 as limits } from '@happier-dev/plugins-telemetry/analytics';
import { inTx } from '@/storage/inTx';
import { createProjectSourceInTx, deleteProjectSourceInTx, updateProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { captureSqliteTransactionModes, observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { registerHostedAnalyticsRoutes } from '@/app/api/routes/deployments/hostedAnalyticsRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { startSocket } from '@/app/api/socket';
import { registerTeamMemberRoutes } from '@/app/teams/memberships/registerTeamMemberRoutes';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';

import { createHostedAnalyticsService, finishPendingHostedAnalyticsEnvironmentErasures } from './hostedAnalyticsService';
import { createDeploymentAcceptedExecution, deploymentAcceptedExecutionColumns } from './deploymentAcceptedExecution';
import { deleteDeploymentEnvironmentInTx } from './deploymentDispositionService';
import { createHostedDeploymentStoredContentInTx } from './deploymentStoredContent';

import { createCaptureSqliteWalFixture } from '../../../../../packages/plugins/telemetry/src/testing/sqlite';
import { createSqliteAnalyticsStore, analyticsDatabaseDefinition } from '../../../../../packages/plugins/telemetry/src/analytics/sqliteStore';

const nativeFetch = globalThis.fetch;

const sqliteCollector = vi.hoisted(() => ({ current: undefined as typeof import('@happier-dev/plugins-telemetry/analytics').createClickHouseAnalyticsStore | undefined }));
vi.mock('@happier-dev/plugins-telemetry/analytics', async importOriginal => {
    const actual = await importOriginal<typeof import('@happier-dev/plugins-telemetry/analytics')>();
    return { ...actual, createClickHouseAnalyticsStore: (options: Parameters<typeof actual.createClickHouseAnalyticsStore>[0]) =>
        (sqliteCollector.current ?? actual.createClickHouseAnalyticsStore)(options) };
});

// Exercise the real alert policy and payload while replacing the external Expo boundary.
type ExpoTestMessage = { to: string; body?: string; data?: Record<string, unknown> };
const sendCountedNoticePush = vi.hoisted(() => vi.fn(async (messages: ExpoTestMessage[]) => messages.map(() => ({ status: 'ok' }))));
vi.mock('expo-server-sdk', () => ({ Expo: class {
    static isExpoPushToken() { return true; }
    chunkPushNotifications(messages: ExpoTestMessage[]) { return [messages]; }
    async sendPushNotificationsAsync(messages: ExpoTestMessage[]) { return await sendCountedNoticePush(messages); }
} }));

const serverId = `srv_${'a'.repeat(32)}`;
const endpoint = '/v1/hosted/analytics/events';
const origin = 'https://analytics.example.test';
const actorId = 'same-visitor';
const env = {
    HAPPIER_SERVER_IDENTITY_ID: serverId,
    HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: 'http://clickhouse.test:8123',
    HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST: '1',
    HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_EVENTS_PER_SECOND: '1',
    HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 30, supporter: null, plans: [{
        id: 'pro', name: 'Pro', limits: {
            sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null,
            pinnedSessions: 500, artifactStorageBytes: 60_000, voiceMinutesPerMonth: 60,
            voiceConcurrentSessions: 2, hostedAnalyticsEventsPerMonth: 3,
        }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
    }], teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [] } }),
};

async function fixture(verified = true, existingOwnerId?: string, audience: ProjectSourcesCreateInputV1['audience'] = []) {
    const owner = existingOwnerId
        ? await db.account.findUniqueOrThrow({ where: { id: existingOwnerId } })
        : await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
    const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
        serverId, requestKey: randomUUID(), name: 'Hosted analytics', audience,
    }));
    if (!source.ok) throw new Error(source.error);
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
    const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
        kind: DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
    const reference = { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
    const key = `pub_${randomUUID()}`;
    const environment = await db.deploymentEnvironment.create({ data: {
        ...reference, projectSourceId: source.source.id, createdByAccountId: owner.id, controllerMachineId: machine.id,
        purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', telemetryEventsEnabled: true,
        analyticsPublicKeyHash: createHash('sha256').update(key).digest('hex'),
    } });
    if (verified) {
        const link = await db.deploymentTargetLink.create({ data: { ...reference, environmentId: environment.id,
            role: 'runtime', sourceKind: 'plugin', pluginId: 'fixture', contributionLocalId: 'fixture',
            targetKind: 'service', state: 'configured', createdByAccountId: owner.id } });
        const domainId = randomUUID();
        await db.deploymentDomain.create({ data: { ...reference, id: domainId, environmentId: environment.id,
            targetLinkId: link.id, state: 'active', createdByAccountId: owner.id, capturedPlacements: {
                kind: 'provider', analyticsOrigin: origin, content: reference, environmentContent: reference,
                targetLinkContent: reference, installationPublicKey: 'fixture-key', placement: {
                    serverId, accountId: owner.id, environmentId: environment.id, targetLinkId: link.id, domainId,
                    controller: { machineId: machine.id, installationId: 'fixture-installation' },
                    actionOperationId: 'fixture-operation', requestId: 'fixture-request',
                },
            } } });
    }
    return { key, ownerId: owner.id, sourceId: source.source.id, environmentId: environment.id,
        token: await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' }) };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
type Row = { partition: string; id: string; actor_id: string; name: string; at: number; version_context?: string; insertedAtNs?: number };
async function prepareAnalyticsMove(f: Fixture, accountId: string, teamId: string) {
    // Prepare the successor's Environment custody before invoking the ordinary Source Move.
    const content = await inTx(tx => createHostedDeploymentStoredContentInTx(tx, accountId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, {
        name: 'Retained analytics', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' }, bindings: [],
    }, 'Retained analytics'));
    const machine = await db.machine.create({ data: {
        id: randomUUID(), accountId: accountId, installationId: randomUUID(),
        installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
        metadata: encodePlainMachineStoredContent({ host: 'Retained analytics', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/retainer', happyHomeDir: '/home/retainer/.happier' }),
        dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
    } });
    await db.artifactGrant.create({ data: { artifactId: content.contentArtifactId, principalKind: 'team',
        teamId: teamId, accessLevel: 'admin', createdByAccountId: accountId } });
    await db.machineGrant.create({ data: { machineId: machine.id, principalKind: 'team',
        teamId: teamId, accessLevel: 'admin', createdByAccountId: accountId } });
    await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: {
        ...content, createdByAccountId: accountId, controllerMachineId: machine.id, referencedSavedSecretRevisions: [],
    } });
}

describe('Hosted analytics HTTP with SQLite admissions and a ClickHouse HTTP boundary', () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    let rows: Map<string, Row>;
    let writes: Row[][];
    let failInsert: boolean;
    let rejectInsertAfter: number | undefined;
    let insertExceptionCode: string;
    let quiescenceQueries: number;
    let processLookups: string[][];
    let loseInsertResponse: boolean;
    let queryLogUnavailable: boolean;
    let failClear: boolean;
    let onClear: ((signal: AbortSignal) => Response) | undefined;
    let terminalInsertIds: Set<string>;
    let clickhouseNowSeconds: number;
    let clickhouseInsertOrder: number;
    let runningInsertIds: Set<string>;
    let lastInsertId: string;
    let onReadExisting: (() => Promise<void>) | undefined;
    let ttlSql: string[];
    let insightsReads: string[][];
    let onInsert: (() => Promise<void>) | undefined;
    let onInsertStored: (() => Promise<void>) | undefined;
    let onAnalyticsRead: ((signal: AbortSignal, request: URL) => Promise<Response>) | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-analytics-', initAuth: true, initEncrypt: true, initFiles: false,
            env: { HAPPIER_SQL_TELEMETRY: '1' } });
    });
    beforeEach(() => {
        harness.resetEnv(env);
        rows = new Map();
        writes = [];
        failInsert = false;
        rejectInsertAfter = undefined;
        insertExceptionCode = '469';
        quiescenceQueries = 0;
        processLookups = [];
        loseInsertResponse = false;
        queryLogUnavailable = false;
        failClear = false;
        onClear = undefined;
        terminalInsertIds = new Set();
        clickhouseNowSeconds = Math.floor(Date.now() / 1000);
        clickhouseInsertOrder = 0;
        runningInsertIds = new Set();
        lastInsertId = '';
        onReadExisting = undefined;
        ttlSql = [];
        insightsReads = [];
        onInsert = undefined;
        onInsertStored = undefined;
        onAnalyticsRead = undefined;
        function parseClickHouseStringArrayParam(raw: string | null): string[] {
            const text = (raw ?? '[]').trim();
            if (!text.startsWith('[') || !text.endsWith(']')) {
                throw new Error(`CANNOT_PARSE_QUOTED_STRING: expected ClickHouse Array(String), got ${text}`);
            }
            const items: string[] = [];
            let index = 1;
            const end = text.length - 1;
            while (index < end) {
                if (text[index] !== "'") {
                    throw new Error(`CANNOT_PARSE_QUOTED_STRING: expected single-quoted ClickHouse string at ${index} in ${text}`);
                }
                index += 1;
                let value = '';
                while (index < end && text[index] !== "'") {
                    if (text[index] === '\\') {
                        index += 1;
                        const escaped = text[index];
                        if (escaped === undefined) throw new Error(`CANNOT_PARSE_QUOTED_STRING: dangling escape in ${text}`);
                        value += escaped === 'n' ? '\n'
                            : escaped === 't' ? '\t'
                            : escaped === 'r' ? '\r'
                            : escaped === '0' ? '\0'
                            : escaped;
                    } else {
                        value += text[index];
                    }
                    index += 1;
                }
                if (text[index] !== "'") throw new Error(`CANNOT_PARSE_QUOTED_STRING: unterminated string in ${text}`);
                items.push(value);
                index += 1;
                if (index < end) {
                    if (text[index] !== ',') throw new Error(`CANNOT_PARSE_QUOTED_STRING: expected comma at ${index} in ${text}`);
                    index += 1;
                }
            }
            return items;
        }
        // Stub only ClickHouse's HTTP boundary. Its SQL, parameters and multipart rows are produced by the real store.
        vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
            const sql = String(input.searchParams.get('query') ?? init.body).trim();
            const partition = input.searchParams.get('param_partition');
            if (sql.startsWith('SELECT toString(toUnixTimestamp64Nano(now64(9))) AS beforeNs')) {
                return new Response(JSON.stringify({ beforeNs: String(++clickhouseInsertOrder) }));
            }
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE') && !sql.includes('DELETE WHERE')) {
                if (sql.startsWith('ALTER TABLE') && sql.includes('MODIFY TTL')) ttlSql.push(sql);
                return new Response();
            }
            if (sql.startsWith('INSERT INTO')) {
                expect(input.searchParams.get('max_execution_time')).toBe('30');
                const insertedAtNs = ++clickhouseInsertOrder;
                lastInsertId = input.searchParams.get('query_id') ?? '';
                expect(lastInsertId).toMatch(/^[a-f0-9-]{36}$/u);
                expect(init.signal).toBeDefined();
                await onInsert?.();
                if (failInsert) return new Response('', { status: 503 });
                if (sql.includes('throwIf(toUnixTimestamp(nowInBlock()) >= {writeBefore:UInt32})')
                    && clickhouseNowSeconds >= Number(input.searchParams.get('param_writeBefore'))) {
                    return new Response('', { status: 500 });
                }
                const incoming = (init.body as FormData).get('incoming') as Blob;
                const submitted: Row[] = (await incoming.text()).split('\n').map(line => JSON.parse(line));
                const batch = submitted.slice(0, rejectInsertAfter ?? submitted.length);
                writes.push(batch);
                for (const row of batch) {
                    expect(row.partition).toBe(partition);
                    const key = JSON.stringify([row.partition, row.id]);
                    if (!rows.has(key)) rows.set(key, { ...row, insertedAtNs });
                }
                await onInsertStored?.();
                if (loseInsertResponse) throw new Error('connection lost after ClickHouse stored the batch');
                if (rejectInsertAfter !== undefined) {
                    // ClickHouse 25.8 may report written_rows even for a rejected block.
                    return new Response(`Code: ${insertExceptionCode}. DB::Exception:`, { status: 500, headers: {
                        'X-ClickHouse-Exception-Code': insertExceptionCode, 'X-ClickHouse-Query-Id': lastInsertId,
                        'X-ClickHouse-Summary': JSON.stringify({ written_rows: String(submitted.length) }),
                    } });
                }
                return new Response('', { headers: { 'X-ClickHouse-Summary': JSON.stringify({ written_rows: batch.length }) } });
            }
            if (sql.includes('FROM system.query_log')) {
                quiescenceQueries++;
                if (queryLogUnavailable) return new Response('Unknown table system.query_log', { status: 404 });
                const queryIds = parseClickHouseStringArrayParam(input.searchParams.get('param_queryIds'));
                return new Response(queryIds.filter(id => terminalInsertIds.has(id))
                    .map(id => JSON.stringify({ query_id: id })).join('\n'));
            }
            if (sql.includes('FROM system.processes')) {
                quiescenceQueries++;
                const queryIds = parseClickHouseStringArrayParam(input.searchParams.get('param_queryIds'));
                processLookups.push(queryIds);
                return new Response(JSON.stringify({
                    observedAt: clickhouseNowSeconds, runningIds: queryIds.filter(id => runningInsertIds.has(id)),
                }));
            }
            if (sql.includes('GROUP BY partition')) {
                expect(sql).toContain('FINAL');
                const partitions = parseClickHouseStringArrayParam(input.searchParams.get('param_partitions'));
                insightsReads.push(partitions);
                if (onAnalyticsRead && init.signal) return onAnalyticsRead(init.signal, input);
                const since = Number(input.searchParams.get('param_since'));
                const until = Number(input.searchParams.get('param_until'));
                const pageview = /countIf\(name = '([^']+)'\) AS pageviews/u.exec(sql)?.[1];
                expect(pageview).toBe('$pageview');
                return new Response(partitions.flatMap(partition => {
                    const live = [...rows.values()].filter(row => row.partition === partition && row.at >= since && row.at < until);
                    if (live.length === 0) return [];
                    return [JSON.stringify({ partition, events: live.length, pageviews: live.filter(row => row.name === pageview).length })];
                }).join('\n'));
            }
            expect(sql).toContain('partition = {partition:String}');
            expect(partition).toMatch(/^hosted:/u);
            const beforeNs = input.searchParams.get('param_beforeNs');
            const selected = [...rows.entries()].filter(([, row]) => row.partition === partition
                && (beforeNs === null || (row.insertedAtNs ?? 0) < Number(beforeNs)));
            const actor = input.searchParams.get('param_actorId');
            type TestContext = { kind: string; testId?: string; visitorId?: string; anonymous?: boolean };
            const testContexts = (row: Row) => (JSON.parse(row.version_context || '[]') as TestContext[])
                .filter(context => context.kind === 'test');
            const identity = (context: TestContext) => JSON.stringify([context.testId, context.visitorId]);
            const actorLinks = () => new Set(selected.flatMap(([, row]) =>
                row.actor_id === actor ? testContexts(row).map(identity) : []));
            const hasAnonymousLink = (row: Row, matches: (id: string) => boolean) => testContexts(row).some(context =>
                (row.actor_id === '' || (sql.includes("JSONExtractBool(ctx, 'anonymous')") && context.anonymous === true))
                && matches(identity(context)));
            if (sql.startsWith('SELECT DISTINCT toJSONString(')) {
                return new Response([...actorLinks()].map(identity => JSON.stringify({ identity })).join('\n'));
            }
            const erases = (row: Row) => {
                if (sql.includes('IN {ids:Array(String)}, JSONExtractArrayRaw(version_context))')) {
                    const ids = parseClickHouseStringArrayParam(input.searchParams.get('param_ids'));
                    return hasAnonymousLink(row, id => ids.includes(id));
                }
                return actor === null || row.actor_id === actor;
            };
            if (sql.includes('SELECT DISTINCT id FROM analytics_events')) {
                const field = new URLSearchParams({ param_ids: input.searchParams.get('param_ids') ?? '' }).toString();
                if (field.length > 128 * 1024) return new Response('', { status: 413 });
                const ids = new Set(parseClickHouseStringArrayParam(input.searchParams.get('param_ids')));
                const linked = sql.includes('arrayExists(') ? actorLinks() : new Set<string>();
                const existing = selected.filter(([, row]) => ids.has(row.id)
                    && (erases(row) || hasAnonymousLink(row, id => linked.has(id))))
                    .map(([, row]) => JSON.stringify({ id: row.id }));
                await onReadExisting?.();
                return new Response(existing.join('\n'));
            }
            if (sql.includes('DELETE WHERE')) {
                if (failClear) return new Response('', { status: 503 });
                if (onClear && init.signal) return onClear(init.signal);
                for (const [key, row] of selected) if (erases(row)) rows.delete(key);
                return new Response();
            }
            if (onAnalyticsRead && init.signal && input.searchParams.get('readonly') === '2') {
                return onAnalyticsRead(init.signal, input);
            }
            if (/SELECT \* FROM (?:grouped|comparison_rows) ORDER BY at, version/.test(sql)) return new Response();
            if (sql.includes('SELECT assignedVersion AS version, COUNT(*) AS assigned') && sql.includes('COUNT(reached0)')) {
                return new Response();
            }
            if (sql.includes('windowFunnel(')) {
                expect(input.searchParams.get('param_step0_event')).toBe('pageview');
                expect(input.searchParams.get('param_step1_event')).toBe('purchase');
                if (input.searchParams.has('param_bucketMs')) {
                    expect(sql).toContain('AS conversionFromStart');
                    return new Response(JSON.stringify({ at: 7_200_000, conversionFromStart: 0 }));
                }
                return new Response(JSON.stringify({ bucket: 0, step: 1, actors: selected.length, median: null }));
            }
            if (sql.includes('AS curEvents')) {
                const since = Number(input.searchParams.get('param_currentSince'));
                const current = selected.filter(([, row]) => row.at >= since).length;
                return new Response(JSON.stringify({ isTotal: 1, bucket: 0, curEvents: current, curActors: 0,
                    prevEvents: selected.length - current, prevActors: 0, curPvEvents: 0, curPvActors: 0, prevPvEvents: 0, prevPvActors: 0 }));
            }
            if (sql.includes('AS effectiveNextAt')) {
                const at = Number(input.searchParams.get('param_currentSince'));
                return new Response(selected.length ? JSON.stringify({ period: 'current', at, visits: 1, bounces: 1 }) : '');
            }
            if (sql.includes('grouping(bucket)')) {
                expect(sql).toContain('FINAL');
                return new Response(JSON.stringify({ isTotal: 1, bucket: 0, events: selected.length, actors: 0 }));
            }
            if (sql.includes('GROUP BY bucket, family, purpose')) {
                expect(input.searchParams.get('param_event')).toBe('$bot_visit');
                return new Response(JSON.stringify({ at: 0, family: 'gptbot', purpose: 'training', count: 2 }));
            }
            if (sql.includes('quantileExactInclusive')) {
                expect(input.searchParams.get('param_filter0')).toBe('/pricing');
                const deploymentId = sql.includes('CAST(NULL AS Nullable(String)) AS deploymentId') ? null : 'blue';
                const device = input.searchParams.get('param_filter1');
                if (device) expect(sql).toContain('device = {filter1:String}');
                const stats = device === 'mobile' ? { p75: 3800, samples: 1 }
                    : device === 'desktop' ? { p75: 400, samples: 1 } : { p75: 55, samples: 4 };
                return new Response(JSON.stringify({ at: 0, metric: 'LCP', path: '/pricing', deploymentId, ...stats }));
            }
            if (sql.includes('GROUP BY channel')) {
                return new Response(JSON.stringify({ channel: 'social_referrals', entries: 2 }));
            }
            if (sql.includes('AS previousAt') && sql.includes('AS bounces')) {
                const at = Number(input.searchParams.get('param_windowStart'));
                return new Response(selected.length ? JSON.stringify({ at, visits: 1, bounces: 1 }) : '');
            }
            if (sql.includes('GROUP BY key ORDER BY events DESC, key')) return new Response('');
            if (sql.includes('AS event_at')) {
                return new Response(selected.map(([, row]) => JSON.stringify({
                    id: row.id, event_at: 0, name: row.name, path: null, referrer: null, actorId: row.actor_id,
                    serviceName: null, serviceVersion: null, utm_source: null, utm_medium: null, utm_campaign: null,
                    device: null, browser: null, os: null, encodedProperties: {},
                })).join('\n'));
            }
            if (sql.includes('SELECT toUnixTimestamp64Milli(analytics_events.at)')) {
                return new Response(selected.length ? JSON.stringify({ at: 1 }) : '');
            }
            if (sql.includes('count()')) return new Response(JSON.stringify({ deleted: selected.filter(([, row]) => erases(row)).length }));
            throw new Error('Unexpected ClickHouse query in test');
        });
    });
    afterEach(async () => {
        await app?.close();
        await db.automationRun.deleteMany({ where: { cloudJobKind: 'deployment_version_effect' } });
        await db.automation.deleteMany({ where: { cloudJobKind: 'deployment_version_effect' } });
        vi.unstubAllGlobals();
    });
    afterAll(async () => { await harness?.close(); });

    async function start() {
        app = createAuthenticatedTestApp({ authentication: 'real' });
        await app.register(cors, { origin: '*' });
        return registerHostedAnalyticsRoutes(app);
    }
    function ingest(f: Fixture, headers: Record<string, string> = {}, events: readonly Readonly<{ name: string; actorId: string; id?: string; at?: number; path?: string; referrer?: string; properties?: Record<string, unknown>; versionContext?: readonly object[] }>[] = [{ name: 'purchase', actorId }]) {
        return app.inject({ method: 'POST', url: `${endpoint}?key=${f.key}`, headers, payload: { events } });
    }
    function query(f: Fixture, target = f, operation = 'trend') {
        return app.inject({ method: 'POST', url: '/v1/hosted/analytics/query', headers: { authorization: `Bearer ${f.token}` },
            payload: { operation, input: { serverId, environmentId: target.environmentId,
                ...(operation === 'deleteActor' ? { actorId } : { since: 0, until: Date.now() + 10_000, bucketMs: 60_000 }) } } });
    }
    function usage(f: Fixture) {
        return db.hostedUsageBucket.findFirst({ where: { ownerKind: 'account', ownerId: f.ownerId, metric: 'analytics_events' } });
    }

    it('slices one long-ID submission, admits nothing on a late lookup failure, and bills it once', async () => {
        const config = JSON.parse(env.HAPPIER_PLANS__CONFIG);
        config.plans[0].limits.hostedAnalyticsEventsPerMonth = 20;
        vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify(config));
        await start();
        const f = await fixture();
        const events = Array.from({ length: 10 }, (_, index) =>
            ({ name: 'purchase', actorId, id: `${index}${'x'.repeat(13_999)}` }));
        let lookups = 0;
        onReadExisting = async () => {
            if (++lookups === 2) throw new Error('Second membership query unavailable');
        };
        const unavailable = await ingest(f, { origin }, events);
        expect(unavailable.statusCode, unavailable.body).toBe(503);
        expect(lookups).toBe(2);
        expect(rows.size).toBe(0);
        expect((await usage(f))?.settled ?? 0).toBe(0);
        onReadExisting = undefined;

        const inserted = await ingest(f, { origin }, events);
        expect(inserted.statusCode, inserted.body).toBe(200);
        expect(inserted.json()).toMatchObject({ accepted: 10 });
        const replay = await ingest(f, { origin }, events);
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toMatchObject({ accepted: 0 });
        expect(rows.size).toBe(10);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 10 });
    });

    it('attributes a late counted-test refusal to the receipt month and retains its occurrence overlap', async () => {
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        vi.useFakeTimers({ toFake: ['Date'] });
        const midnight = Date.UTC(2026, 11, 1);
        vi.setSystemTime(midnight - 180_000);
        clickhouseNowSeconds = Math.floor(Date.now() / 1000);
        try {
            await start();
            await registerDeploymentRoutes(app);
            const f = await fixture();
            const key = 'late-refusal';
            const route = `/v1/deployments/environments/${f.environmentId}/versions`;
            const write = (operation: string, input: object) => app.inject({
                method: 'POST', url: `${route}/${operation}`, headers: { authorization: `Bearer ${f.token}` },
                payload: { serverId, environmentId: f.environmentId, key, ...input },
            });
            const saved = await write('save', { expectedRevision: null, serving: {
                versions: ['a', 'b'].map(id => ({ id, value: { kind: 'text', text: id } })),
                originalVersionId: 'a', rules: [{ id: 'rollout', kind: 'everyone', versionId: 'a', off: true }],
                allowedOrigins: [],
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            const started = await write('start', { expectedRevision: 1, ruleId: 'rollout',
                shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
                newVisitorsUntilMs: midnight - 90_000, resultOnMs: midnight - 30_000,
                counted: { kind: 'hosted', decision: 'manual', comparison: {
                    versions: ['a', 'b'].map(version => ({ version, share: 5000, needed: 50 })),
                    goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 60_000,
                        step: { event: 'purchase' } },
                    furtherGoals: [], limits: [],
                } },
            });
            expect(started.statusCode, started.body).toBe(200);
            const answer = await app.inject({ method: 'POST', url: `${route}/answer`,
                payload: { path: '/', consent: 'allowed', visitorId: 'late-refusal-visitor', pins: [] } });
            expect(answer.statusCode, answer.body).toBe(200);
            const { testId, versionId, visitorId, allocationRevision } = answer.json().versions[0].assignment;
            const at = midnight - 100_000;
            const refusedAt = midnight + 1000;
            vi.setSystemTime(refusedAt);
            clickhouseNowSeconds = Math.floor(Date.now() / 1000);
            const filled = await ingest(f, { origin }, ['first', 'second', 'third'].map(id => ({ id, name: 'purchase', actorId })));
            expect(filled.statusCode, filled.body).toBe(200);
            const send = (id: string) => ingest(f, { origin }, [{ id, at, name: 'purchase', actorId,
                versionContext: [{ kind: 'test', testId, round: started.json().round, version: versionId, visitorId, allocationRevision }],
            }]);
            const late = await send('late');
            expect(late.statusCode, late.body).toBe(429);
            expect(late.json()).toMatchObject({ code: 'hosted_analytics_events_limit' });
            vi.setSystemTime(refusedAt + 1000);
            clickhouseNowSeconds = Math.floor(Date.now() / 1000);
            const later = await send('later');
            expect(later.statusCode, later.body).toBe(429);
            expect(later.json()).toMatchObject({ code: 'hosted_analytics_events_limit' });
            expect(await usage(f)).toMatchObject({ period: '2026-12', reserved: 0, settled: 3 });
            const { countedPlan } = await db.deploymentVersion.findUniqueOrThrow({
                where: { environmentId_key: { environmentId: f.environmentId, key } },
            });
            expect(countedPlan).toMatchObject({ comparison: { gaps: [{ reason: 'monthly-allowance', since: at, refusedAt }] } });
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['restore', 'restore Off', 'uncertain', 'automatic', 'automatic guarded with one failed display', 'gap', 'allowance refused', 'allowance available', 'allowance refused without visitor',
        'allowance refused for third version', 'allowance refused for another flag', 'stale', 'stop', 'turn off', 'delete', 'encrypt', 'guard at final share',
        'encrypted automatic guard', 'encrypted filtered guard', 'guard with its own event gap',
        'guard with measured zeroes', 'guard with a different event gap', 'moved by hand'] as const)('settles a %s rollout through Home and the SQLite collector', async scenario => {
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        const config = JSON.parse(env.HAPPIER_PLANS__CONFIG);
        const refusesAllowance = scenario.startsWith('allowance refused');
        const checksAllowance = refusesAllowance || scenario === 'allowance available';
        config.plans[0].limits.hostedAnalyticsEventsPerMonth = checksAllowance ? 3 : 3000;
        vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify(config));
        const encryptedAutomatic = scenario === 'encrypted automatic guard';
        const encryptedFiltered = scenario === 'encrypted filtered guard';
        const keys = encryptedAutomatic || encryptedFiltered ? tweetnacl.box.keyPair() : null;
        const encryptedOwner = keys ? await db.account.create({ data: {
            encryptionMode: 'e2ee', plan: 'pro', ...createSignedAccountContentBinding(keys.publicKey),
        } }) : null;
        const f = await fixture(scenario !== 'delete', encryptedOwner?.id);
        if (encryptedAutomatic) vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST', '300');
        const captureHeaders: Record<string, string> = encryptedAutomatic ? {} : { origin };
        const other = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
        const otherToken = await createAccountTokenForTests(other.id, { kind: 'account', authority: 'present_user' });
        const saver = scenario === 'restore' || scenario === 'moved by hand' ? other.id : f.ownerId;
        if (saver !== f.ownerId) {
            vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
            const team = await db.team.create({ data: { name: 'Guarded rollout team', paidSeats: 2, memberships: { create: [
                { accountId: f.ownerId, role: 'owner', status: 'active' },
                { accountId: other.id, role: 'admin', status: 'active' },
            ] } } });
            await prepareAnalyticsMove(f, f.ownerId, team.id);
            await db.projectSource.update({ where: { id: f.sourceId }, data: { owner: { kind: 'team', teamId: team.id } } });
        }
        let afterRead: (() => Promise<void>) | undefined;
        const collector = await useSqliteCollector(() => afterRead?.());
        const queries = vi.spyOn(collector.db, 'query');
        const startAt = Date.now();
        const hour = 60 * 60_000;
        const key = 'guarded-checkout';
        const rollout = (percent: number, versionId = 'new') => ({ id: 'rollout', kind: 'share', off: false, percent, versionId });
        const originalRule = scenario === 'restore Off' ? { ...rollout(30, 'old'), off: true } : rollout(30, 'old');
        const base = `/v1/deployments/environments/${f.environmentId}/versions`;
        const write = (leaf: string, input: object, bearer = f.token, flagKey = key) => app.inject({ method: 'POST', url: `${base}/${leaf}`,
            headers: { authorization: `Bearer ${bearer}` }, payload: { serverId, environmentId: f.environmentId, key: flagKey, ...input } });
        const list = async (includeStepGuards: boolean, flagKey = key) => {
            const response = await app.inject({ method: 'POST', url: '/v1/deployments/versions/list', headers: { authorization: `Bearer ${f.token}` },
                payload: { serverId, projectSourceId: f.sourceId, includeSteps: true, ...(includeStepGuards ? { includeStepGuards: true } : {}) } });
            expect(response.statusCode, response.body).toBe(200);
            for (const item of DeploymentVersionListResultV1Schema.parse(response.json()).items) {
                if (item.mayChange && item.key === flagKey) return item;
            }
            return undefined;
        };
        const workerId = `rollout-${scenario}`;
        const { runAutomationScheduleWorkerPass } = await import('../automations/automationScheduleWorker');
        const { claimNextCloudAutomationRun, startCloudAutomationRun } = await import('../automations/automationCloudClaimService');
        const { createHostedDeploymentVersionCloser } = await import('./deploymentVersionCloseService');
        const runAt = async (at: number) => {
            vi.setSystemTime(at);
            expect((await runAutomationScheduleWorkerPass({ now: new Date() })).failed).toBe(false);
            const claim = await claimNextCloudAutomationRun({ workerId });
            if (!claim) return undefined;
            if (claim.jobKind !== 'deployment_version_effect') throw new Error('Expected the deployment version effect');
            expect(claim).toMatchObject({ requesterAccountId: saver, target: { environmentId: f.environmentId, intent: { kind: 'step' } } });
            expect(await startCloudAutomationRun({ runId: claim.runId, attempt: claim.attempt, workerId })).toBe(true);
            await createHostedDeploymentVersionCloser(process.env)(claim, { workerId, signal: new AbortController().signal });
            return claim;
        };
        const counts = async () => Promise.all([
            db.deploymentVersionHistory.count({ where: { version: { key, environmentId: f.environmentId } } }),
            db.artifact.count({ where: { accountId: saver, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }) } }),
        ]);
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(startAt);
            await start();
            await registerDeploymentRoutes(app);
            artifactsRoutes(app);
            let saverToken = f.token;
            if (saver !== f.ownerId) {
                const { registerAccountSignInRoutes } = await import('../api/routes/auth/registerAccountSignInRoutes');
                const { registerSessionCreateOrLoadRoute } = await import('../api/routes/session/registerSessionCreateOrLoadRoute');
                const { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, AccountSignInForOtherComputerOutputSchema } =
                    await import('@happier-dev/protocol/auth/accountSignIns');
                const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
                const { buildSessionMetadataEnvelopeFields } =
                    await import('../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields');
                registerAccountSignInRoutes(app);
                registerSessionCreateOrLoadRoute(app);
                const { controllerMachineId } = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environmentId } });
                if (!controllerMachineId) throw new Error('Expected the installed controller Machine');
                const signIn = await app.inject({ method: 'POST', url: ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1,
                    headers: { authorization: `Bearer ${otherToken}` }, payload: { machineId: controllerMachineId } });
                expect(signIn.statusCode, signIn.body).toBe(200);
                saverToken = AccountSignInForOtherComputerOutputSchema.parse(signIn.json()).token;
                const { ownerMetadataValue: _localMetadata, ...metadata } = buildSessionMetadataEnvelopeFields({
                    credentials: { token: saverToken, encryption: null },
                    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
                    accountEncryptionMode: 'plain', storedContentMode: 'plain', metadata: { machineId: controllerMachineId }, agentState: null,
                });
                const born = await app.inject({ method: 'POST', url: '/v1/sessions',
                    headers: { authorization: `Bearer ${saverToken}`, ...currentAccountStoredContentCompatibilityHeaders },
                    payload: { tag: randomUUID(), ...metadata, encryptionMode: 'plain', dataEncryptionKey: null } });
                expect(born.statusCode, born.body).toBe(200);
                expect(await db.session.findUnique({ where: { id: born.json().session.id }, select: { accountId: true } }))
                    .toEqual({ accountId: saver });
            }
            const initialFlag = { expectedRevision: null, serving: {
                versions: ['old', 'new'].map(id => ({ id, value: scenario === 'gap' && id === 'new' ? { kind: 'branch', name: id } : { kind: 'text', text: id } })),
                originalVersionId: 'old', rules: [originalRule], allowedOrigins: [],
            } };
            const created = await write('save', initialFlag);
            expect(created.statusCode, created.body).toBe(200);
            const guardGap = scenario === 'guard with its own event gap' || scenario === 'guard with measured zeroes'
                || scenario === 'guard with a different event gap';
            const automaticGuarded = scenario === 'automatic guarded with one failed display' || encryptedAutomatic || guardGap;
            const automatic = scenario === 'automatic' || scenario === 'moved by hand' || scenario === 'gap' || automaticGuarded || checksAllowance;
            const percents = scenario === 'guard at final share' ? [10] : encryptedAutomatic ? [10, 50] : [10, 50, 100];
            const goalEvent = guardGap ? 'purchase' : encryptedAutomatic || encryptedFiltered ? 'order_confirmed' : 'failed';
            const guard = { permittedWorsening: 0, measure: { id: 'errors',
                direction: guardGap || encryptedAutomatic || encryptedFiltered ? 'higher' : 'lower',
                unit: 'share', kind: 'rate', step: { event: goalEvent }, windowMs: hour } };
            const filteredGuard = { ...guard, measure: { ...guard.measure,
                step: { ...guard.measure.step, propertyFilter: { key: 'plan', value: 'private-plan-segment' } } } };
            const plan = { expectedRevision: 1, rules: [rollout(10)], steps: { ruleId: 'rollout', versionId: 'new', percents,
                ...(automatic ? { advance: 'automatic', dueAtMs: startAt + hour } : {}),
                ...(!automatic || automaticGuarded ? { guards: [encryptedFiltered ? filteredGuard : guard] } : {}),
            } };
            const outsider = saver === other.id ? await createAccountTokenForTests((await db.account.create({ data: { encryptionMode: 'plain' } })).id,
                { kind: 'account', authority: 'present_user' }) : otherToken;
            const denied = await write('set-audience', plan, outsider);
            expect(denied.statusCode, denied.body).toBe(403);
            const { DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1 } =
                await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
            const action = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1,
                { serverId, environmentId: f.environmentId, key, ...plan });
            const saved = await app.inject({ method: 'POST', url: action.path, payload: action.body as object,
                headers: { authorization: `Bearer ${saverToken}` } });
            if (encryptedFiltered) {
                expect(saved.statusCode, saved.body).toBe(400);
                expect(saved.json()).toEqual({ ok: false, error: 'counted_filter_requires_plaintext' });
                expect(await list(true)).toMatchObject({ revision: 1, serving: { rules: [originalRule] } });
                expect((await list(true))?.steps).toBeUndefined();
                expect(await runAt(startAt + hour)).toBeUndefined();
                return;
            }
            expect(saved.statusCode, saved.body).toBe(200);
            expect((await list(false))?.steps).toEqual({ ruleId: 'rollout', versionId: 'new', percents,
                advance: 'manual', activeIndex: 0, restore: { kind: originalRule.off ? 'off' : 'share', versionId: 'old', percent: 30 }, hold: null });
            const readRevision = saved.json().revision;
            if (scenario === 'stop' || scenario === 'turn off') {
                const stopped = await write(scenario === 'stop' ? 'stop' : 'turn-off', { expectedRevision: readRevision });
                expect(stopped.statusCode, stopped.body).toBe(200);
                expect((await list(true))?.steps).toBeUndefined();
                expect(await runAt(startAt + hour)).toBeUndefined();
                return;
            }
            if (scenario === 'moved by hand') {
                const move = async (direction: 'back' | 'on', expectedRevision: number) => {
                    const moved = await write('move-step', { expectedRevision, direction });
                    expect(moved.statusCode, moved.body).toBe(200);
                    const row = await db.deploymentVersion.findFirstOrThrow({ where: { key, environmentId: f.environmentId } });
                    return DeploymentVersionStoredStepsV1Schema.parse(row.steps);
                };
                // Whoever goes on has it looked after from then on, as with a new audience.
                expect(await move('on', readRevision)).toMatchObject({ requesterAccountId: f.ownerId, look: { nextLookAtMs: startAt + hour } });
                // Gone back by hand, it stays there until somebody goes on again.
                expect((await move('back', readRevision + 1)).look).toBeUndefined();
                expect(await runAt(startAt + hour)).toBeUndefined();
                vi.setSystemTime(startAt + 3 * hour);
                expect((await move('on', readRevision + 2)).dueAtMs).toBe(startAt + 27 * hour);
                expect(await runAt(startAt + 3 * hour + 1_000)).toBeUndefined();
                expect((await list(true))?.serving?.rules).toEqual([rollout(50)]);
                return;
            }
            if (scenario === 'delete' || scenario === 'encrypt') {
                expect((await list(true))?.steps?.nextLookAtMs).toBe(startAt + hour);
                if (scenario === 'delete') {
                    const environment = await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: { controllerMachineId: null } });
                    expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, f.ownerId, {
                        serverId, environmentId: f.environmentId, expectedRevision: environment.revision,
                        requestKey: randomUUID(), teardownDeploymentIds: [],
                    }))).toMatchObject({ ok: true });
                } else {
                    const filteredKey = 'filtered-checkout';
                    const seeded = await write('save', initialFlag, f.token, filteredKey);
                    expect(seeded.statusCode, seeded.body).toBe(200);
                    const armed = await write('set-audience', { ...plan, steps: { ...plan.steps, guards: [filteredGuard] } }, f.token, filteredKey);
                    expect(armed.statusCode, armed.body).toBe(200);
                    expect((await list(true, filteredKey))?.steps).toMatchObject({ guards: [filteredGuard], nextLookAtMs: startAt + hour });
                    const account = await db.account.findUniqueOrThrow({ where: { id: f.ownerId } });
                    const { applyAccountEncryptionTransitionInTx } = await import('../encryption/accountEncryptionTransition');
                    const { verifyAccountContentKeyBindingForAccountPublicKey } = await import('../encryption/accountContentKeyAdmission');
                    const { publicKey, contentPublicKey, contentPublicKeySig } = createSignedAccountContentBinding();
                    const binding = verifyAccountContentKeyBindingForAccountPublicKey({
                        accountPublicKeyHex: publicKey, contentPublicKey, contentPublicKeySignature: contentPublicKeySig,
                    });
                    if (!binding) throw new Error('Expected the new Account content key to verify');
                    expect(await inTx(tx => applyAccountEncryptionTransitionInTx(tx, {
                        accountId: f.ownerId, expectedVersion: account.seq, toMode: 'e2ee', accountPublicKeyHex: publicKey,
                        contentKey: { kind: 'migration_replace', binding },
                    }))).toMatchObject({ mode: 'e2ee' });
                    expect((await list(true, filteredKey))?.steps).toBeUndefined();
                    expect((await list(true))?.steps?.nextLookAtMs).toBe(startAt + hour);
                    expect(await runAt(startAt + hour)).toMatchObject({ target: { key } });
                    expect(await runAt(startAt + hour)).toBeUndefined();
                    return;
                }
                expect(await runAt(startAt + hour)).toBeUndefined();
                return;
            }
            if (scenario === 'restore' || scenario === 'gap') {
                const { recordHostedVersionEvidenceGapInTx } = await import('./deploymentVersionService');
                await inTx(tx => recordHostedVersionEvidenceGapInTx(tx, f.environmentId, { reason: 'rollback', since: startAt + 2 },
                    // A live release that was built without the new version.
                    scenario === 'gap' ? [{ key, versionId: 'new', contained: false }] : undefined));
            }
            // Send real display and goal events with the same visitor IDs under their actual flag publication.
            vi.setSystemTime(startAt + 1_000);
            const events = (version: string, total: number, goals: number, revision: number = readRevision) => Array.from({ length: total }, (_, index) => {
                const visitorId = `${revision}-${version}-${index}`;
                const context = { kind: 'flag', key, revision, version, visitorId };
                const missingEvent = version === 'new' && index >= goals && guardGap && scenario !== 'guard with measured zeroes'
                    ? scenario === 'guard with its own event gap' ? goalEvent : 'subscribe' : undefined;
                return [{ id: `${visitorId}-shown`, name: '$version', actorId: visitorId, versionContext: [{ ...context, outcome: 'shown' }] },
                    ...(index < goals ? [{ id: `${visitorId}-goal`, name: goalEvent, actorId: visitorId, versionContext: [{ ...context, outcome: 'assigned' }] }] : []),
                    ...(missingEvent ? [{ id: `${visitorId}-missing`, name: PAGE_EVENT_MISSING_ANALYTICS_NAME_V1, actorId: visitorId,
                        properties: { ruleId: `${missingEvent}-button`, event: missingEvent, path: '/' }, versionContext: [{ ...context, outcome: 'assigned' }] }] : [])];
            }).flat();
            const failedDisplay = { id: 'new-undisplayed', name: '$version', actorId: 'new-undisplayed',
                versionContext: [{ kind: 'flag', key, revision: readRevision, version: 'new',
                    visitorId: 'new-undisplayed', outcome: 'couldnt_show' }] };
            const batch = guardGap ? [...events('old', 100, 80), ...events('new', 80, 5)]
                : encryptedAutomatic ? [...events('old', 100, 0), ...events('new', 80, 64)]
                : automaticGuarded ? [...events('old', 100, 80), ...events('new', 80, 0), failedDisplay]
                : [...events('old', automatic ? 1 : 1310, automatic ? 0 : 6),
                    ...events('new', automatic ? 1 : scenario === 'uncertain' ? 3 : 14, automatic || scenario === 'uncertain' ? 0 : 5)];
            for (let offset = 0; offset < batch.length; offset += limits.batchEvents) {
                const events = batch.slice(offset, offset + limits.batchEvents);
                const received = await ingest(f, captureHeaders, events);
                expect(received.statusCode, received.body).toBe(200);
                expect(received.json().accepted).toBe(events.length);
            }
            if (checksAllowance) {
                if (refusesAllowance) {
                    const filler = await ingest(f, captureHeaders, [{ id: 'background', name: 'purchase', actorId }]);
                    expect(filler.statusCode, filler.body).toBe(200);
                    expect(filler.json()).toMatchObject({ accepted: 1 });
                }
                const lastDisplay = await ingest(f, captureHeaders, [{
                    id: 'last-display', name: '$version', actorId: 'last-visitor',
                    versionContext: [{
                        kind: 'flag', key, revision: readRevision,
                        version: scenario === 'allowance refused for third version' ? 'third' : 'new',
                        ...(scenario === 'allowance refused without visitor' ? {} : {
                            visitorId: 'last-visitor',
                            outcome: scenario === 'allowance refused for another flag' ? 'assigned' : 'shown',
                        }),
                    }, ...(scenario === 'allowance refused for another flag' ? [{
                        kind: 'flag', key: 'other-flag', revision: readRevision, version: 'new',
                        visitorId: 'last-visitor', outcome: 'shown',
                    }] : [])],
                }]);
                if (refusesAllowance) {
                    expect(lastDisplay.statusCode, lastDisplay.body).toBe(429);
                    expect(lastDisplay.json()).toMatchObject({ code: 'hosted_analytics_events_limit', current: 3, limit: 3 });
                } else {
                    expect(lastDisplay.statusCode, lastDisplay.body).toBe(200);
                    expect(lastDisplay.json()).toMatchObject({ accepted: 1 });
                }
            }
            if (scenario === 'restore') {
                const running = await write('start', { expectedRevision: readRevision, ruleId: 'rollout',
                    shares: [{ versionId: 'old', percent: 90 }, { versionId: 'new', percent: 10 }],
                    newVisitorsUntilMs: null, resultOnMs: null });
                expect(running.statusCode, running.body).toBe(200);
                expect((await list(true))?.serving?.test?.state).toBe('running');
            }
            const before = await counts();
            if (scenario === 'stale') afterRead = async () => {
                afterRead = undefined;
                const manual = await write('set-audience', { expectedRevision: readRevision, rules: [rollout(20)] });
                expect(manual.statusCode, manual.body).toBe(200);
            };
            expect(await runAt(startAt + hour - 1)).toBeUndefined();
            queries.mockClear();
            const claim = await runAt(startAt + hour);
            expect(claim).toBeDefined();
            expect(queries.mock.calls.filter(([statement]) => statement.trimStart().startsWith('WITH scoped AS')).length).toBe(1);
            const flag = await list(true);
            const written = await counts();
            if (guardGap) {
                const ownGap = scenario === 'guard with its own event gap';
                expect.soft(flag?.steps).toMatchObject({ hold: ownGap ? 'uncertain' : 'restored',
                    nextLookAtMs: ownGap ? startAt + 2 * hour : null, guards: [{ last: {
                        judgment: ownGap ? 'uncertain' : 'worse', original: { value: 80 / 100, people: 100 },
                        challenger: ownGap ? { value: 1, people: 5 } : { value: 5 / 80, people: 80 },
                    } }] });
                expect(flag?.serving?.rules).toEqual([ownGap ? rollout(10) : originalRule]);
                expect(written).toEqual(ownGap ? before : [before[0]! + 1, before[1]! + 1]);
            } else if (scenario === 'restore' || scenario === 'restore Off' || scenario === 'guard at final share') {
                expect(flag?.serving?.rules).toEqual([originalRule]);
                if (scenario === 'restore') expect(flag?.serving?.test?.state).toBe('stopped');
                expect(flag?.steps).toMatchObject({ hold: 'restored', nextLookAtMs: null, guards: [{ last: {
                    judgment: 'worse', original: { value: 6 / 1310, people: 1310 }, challenger: { value: 5 / 14, people: 14 },
                } }] });
                expect(written).toEqual([before[0]! + 1, before[1]! + 1]);
                const notices = await db.artifact.findMany({
                    where: { accountId: saver, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }) },
                    select: { id: true },
                });
                const noticeHeaders = await Promise.all(notices.map(async ({ id }) => {
                    const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`,
                        headers: { authorization: `Bearer ${saver === other.id ? otherToken : f.token}` } });
                    expect(response.statusCode, response.body).toBe(200);
                    return AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(response.json().header));
                }));
                expect(noticeHeaders).toEqual([expect.objectContaining({
                    title: 'A step went back because a number got worse',
                    source: { kind: 'host', topic: 'deployment_version_result', warning: 'stepGuardRestored' },
                })]);
                const history = await app.inject({ method: 'POST', url: `${base}/history`,
                    headers: { authorization: `Bearer ${f.token}` }, payload: { serverId, key, includeStepGuards: true } });
                expect(history.statusCode, history.body).toBe(200);
                expect(history.json().items[0]).toMatchObject({ stepKind: 'stepGuardRestored', guardReading: {
                    measure: { id: 'errors' }, original: { value: 6 / 1310, people: 1310 }, challenger: { value: 5 / 14, people: 14 },
                } });
            } else if (scenario === 'uncertain') {
                expect(flag?.serving?.rules).toEqual([rollout(10)]);
                expect(flag?.steps).toMatchObject({ hold: 'uncertain', nextLookAtMs: startAt + 2 * hour,
                    guards: [{ last: { judgment: 'uncertain', challenger: { value: 0, people: 3 } } }] });
                expect(written).toEqual(before);
            } else if (scenario === 'gap' || scenario === 'allowance refused') {
                expect(flag?.steps).toMatchObject({ hold: 'evidence_gap', nextLookAtMs: startAt + 2 * hour });
                expect(flag?.serving?.rules).toEqual([rollout(10)]);
                expect(written).toEqual(before);
            } else if (checksAllowance) {
                expect(flag?.serving?.rules).toEqual([rollout(50)]);
                expect(flag?.steps).toMatchObject({ hold: null, activeIndex: 1 });
                expect(written).toEqual([before[0]! + 1, before[1]]);
            } else if (automaticGuarded) {
                expect(flag?.serving?.rules).toEqual([rollout(50)]);
                expect(flag?.steps).toMatchObject({ advance: 'automatic', nextLookAtMs: startAt + 2 * hour,
                    guards: [{ last: null }], hold: null });
                expect(flag?.steps?.dueAtMs).toBe(encryptedAutomatic ? undefined : startAt + 2 * hour);
                expect(written).toEqual([before[0]! + 1, before[1]]);
                if (encryptedAutomatic) {
                    if (!keys || !flag) throw new Error('Expected the encrypted owner and advanced flag');
                    vi.setSystemTime(startAt + hour + 1_000);
                    const worse = [...events('old', 100, 80, flag.revision), ...events('new', 80, 0, flag.revision)];
                    for (let offset = 0; offset < worse.length; offset += limits.batchEvents) {
                        const batch = worse.slice(offset, offset + limits.batchEvents);
                        const received = await ingest(f, captureHeaders, batch);
                        expect(received.statusCode, received.body).toBe(200);
                        expect(received.json().accepted).toBe(batch.length);
                    }
                    const restored = await runAt(startAt + 2 * hour);
                    if (!restored) throw new Error('Expected the guard check after advancing');
                    const reopened = await list(true);
                    expect(reopened).toMatchObject({ serving: { rules: [rollout(10)] }, steps: {
                        hold: 'restored', nextLookAtMs: null, guards: [{ last: {
                            judgment: 'worse', original: { value: 0.8, people: 100 }, challenger: { value: 0, people: 80 },
                        } }],
                    } });
                    const history = await app.inject({ method: 'POST', url: `${base}/history`,
                        headers: { authorization: `Bearer ${f.token}` }, payload: { serverId, key, includeStepGuards: true } });
                    expect(history.statusCode, history.body).toBe(200);
                    expect(history.json().items[0]).toMatchObject({ stepKind: 'stepGuardRestored', guardReading: {
                        judgment: 'worse', original: { people: 100 }, challenger: { people: 80 },
                    } });
                    const notices = await db.artifact.findMany({
                        where: { accountId: saver, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }) },
                        select: { id: true },
                    });
                    expect(notices).toHaveLength(1);
                    const notice = await app.inject({ method: 'GET', url: `/v1/artifacts/${notices[0]!.id}`,
                        headers: { authorization: `Bearer ${f.token}`, ...currentAccountStoredContentCompatibilityHeaders } });
                    expect(notice.statusCode, notice.body).toBe(200);
                    const stored = notice.json<{ header: string; dataEncryptionKey: string }>();
                    const dataKey = openEncryptedDataKeyEnvelopeV1({
                        envelope: decodeBase64(stored.dataEncryptionKey), recipientSecretKeyOrSeed: keys.secretKey,
                    });
                    if (!dataKey) throw new Error('Expected the notice key to open for its recipient');
                    const header = await openSessionDataKeyBundleV0(decodeBase64(stored.header), dataKey);
                    expect(header).toMatchObject({ status: 'authenticated', value: {
                        title: 'A step went back because a number got worse',
                        source: { kind: 'host', topic: 'deployment_version_result', warning: 'stepGuardRestored' },
                    } });
                    const settled = await counts();
                    expect(settled).toEqual([written[0]! + 1, written[1]! + 1]);
                    await createHostedDeploymentVersionCloser(process.env)(restored, { workerId, signal: new AbortController().signal });
                    expect(await runAt(startAt + 3 * hour)).toBeUndefined();
                    expect(await list(true)).toEqual(reopened);
                    expect(await counts()).toEqual(settled);
                    return;
                }
            } else if (scenario === 'automatic') {
                expect(flag?.serving?.rules).toEqual([rollout(50)]);
                expect(flag?.steps).toMatchObject({ advance: 'automatic', dueAtMs: startAt + 2 * hour });
                expect(written).toEqual([before[0]! + 1, before[1]]);
                vi.setSystemTime(startAt + hour + 1_000);
                const withoutDisplay = await ingest(f, { origin }, [{ id: 'answered-without-display', actorId: 'new-next',
                    name: 'failed', versionContext: [{ kind: 'flag', key, revision: flag?.revision, version: 'new',
                        visitorId: 'new-next', outcome: 'assigned' }] }]);
                expect(withoutDisplay.statusCode, withoutDisplay.body).toBe(200);
                expect(withoutDisplay.json().accepted).toBe(1);
                expect(await runAt(startAt + 2 * hour)).toBeDefined();
                expect((await list(true))?.steps).toMatchObject({ hold: 'no_reading', activeIndex: 1 });
                vi.setSystemTime(startAt + 2 * hour + 1_000);
                const second = ['old', 'new'].map(version => ({ id: `${version}-next-display`, actorId: `${version}-next`,
                    name: '$version', versionContext: [{ kind: 'flag', key, revision: flag?.revision, version,
                        visitorId: `${version}-next`, outcome: 'shown' }] }));
                const received = await ingest(f, { origin }, second);
                expect(received.statusCode, received.body).toBe(200);
                expect(received.json().accepted).toBe(2);
                expect(await runAt(startAt + 3 * hour)).toBeDefined();
                expect((await list(true))?.serving?.rules).toEqual([rollout(100)]);
                expect((await list(true))?.steps).toMatchObject({ activeIndex: 2, hold: null });
                expect(await runAt(startAt + 4 * hour)).toBeUndefined();
                return;
            } else {
                expect(flag?.serving?.rules).toEqual([rollout(20)]);
                expect(written).toEqual([before[0]! + 1, before[1]]);
            }
            const storedBeforeReplay = await db.deploymentVersion.findFirstOrThrow({ where: { key, environmentId: f.environmentId } });
            await createHostedDeploymentVersionCloser(process.env)(claim!, { workerId, signal: new AbortController().signal });
            expect(await db.deploymentVersion.findFirstOrThrow({ where: { key, environmentId: f.environmentId } })).toEqual(storedBeforeReplay);
            expect(await counts()).toEqual(written);
        } finally {
            vi.useRealTimers();
        }
    });

    it('sends each requested counted-test warning once and stops looking after Stop', async () => {
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        const f = await fixture(false);
        const second = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
        const team = await db.team.create({ data: { name: 'Test subscribers', paidSeats: 2, memberships: { create: [
            { accountId: f.ownerId, role: 'owner', status: 'active' },
            { accountId: second.id, role: 'admin', status: 'active' },
        ] } } });
        await prepareAnalyticsMove(f, f.ownerId, team.id);
        await db.projectSource.update({ where: { id: f.sourceId }, data: { owner: { kind: 'team', teamId: team.id } } });
        const bearerFor = (accountId: string) => createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
        const otherToken = await bearerFor(second.id);
        await start();
        await registerDeploymentRoutes(app);
        artifactsRoutes(app);
        const key = 'counted-warnings';
        const base = `/v1/deployments/environments/${f.environmentId}/versions`;
        const write = (leaf: string, input: object, bearer = f.token) => app.inject({ method: 'POST', url: `${base}/${leaf}`,
            headers: { authorization: `Bearer ${bearer}` }, payload: { serverId, environmentId: f.environmentId, key, ...input } });
        const day = 86_400_000;
        const now = Date.now();
        const startedAt = now + 2 * day;
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(now);
            const saved = await write('save', { expectedRevision: null, serving: {
                versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } },
                    { id: 'b', value: { kind: 'text', text: 'Alternative' } }],
                originalVersionId: 'a', rules: [{ id: 'rollout', kind: 'everyone', versionId: 'a', off: true }],
                allowedOrigins: [],
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            const started = await write('start', { expectedRevision: 1, ruleId: 'rollout',
                shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
                startsAtMs: startedAt, newVisitorsUntilMs: startedAt + 14 * day, resultOnMs: startedAt + 15 * day,
                counted: { kind: 'hosted', decision: 'manual', comparison: {
                    versions: [{ version: 'a', share: 5000, needed: 1000 }, { version: 'b', share: 5000, needed: 1000 }],
                    goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 60_000, step: { event: 'purchase' } },
                    furtherGoals: [], limits: [{ measure: { id: 'limit:0', kind: 'rate', unit: 'rate', direction: 'lower',
                        windowMs: 60_000, step: { event: 'error' } }, permittedWorsening: 0.1 }],
                } },
            });
            expect(started.statusCode, started.body).toBe(200);
            const version = await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: {
                environmentId: f.environmentId, key,
            } }, select: { serving: true } });
            const testId = DeploymentVersionServingV1Schema.parse(version.serving).test!.id;
            const preference = (bearer: string, choices?: { answer: boolean; worse: boolean; few: boolean }) =>
                write('notice-preferences', { testId, ...(choices === undefined ? {} : { choices }) }, bearer);
            const absent = await preference(f.token);
            expect(absent.statusCode, absent.body).toBe(200);
            expect(absent.json()).toEqual({ ok: true, choices: null });
            const first = { answer: true, worse: true, few: true };
            const other = { answer: false, worse: false, few: true };
            expect((await preference(f.token, first)).json()).toEqual({ ok: true, choices: first });
            expect((await preference(otherToken, other)).json()).toEqual({ ok: true, choices: other });
            expect((await preference(f.token)).json()).toEqual({ ok: true, choices: first });
            expect((await preference(otherToken)).json()).toEqual({ ok: true, choices: other });

            const { runAutomationScheduleWorkerPass } = await import('../automations/automationScheduleWorker');
            const { claimNextCloudAutomationRun, startCloudAutomationRun } = await import('../automations/automationCloudClaimService');
            const { createHostedDeploymentVersionCloser } = await import('./deploymentVersionCloseService');
            const workerId = 'counted-notice-worker';
            const check = async (afterDays: number) => {
                vi.setSystemTime(startedAt + afterDays * day + 12 * 60 * 60_000);
                clickhouseNowSeconds = Math.floor(Date.now() / 1000);
                const pass = await runAutomationScheduleWorkerPass({ now: new Date() });
                expect(pass.failed).toBe(false);
                const claim = await claimNextCloudAutomationRun({ workerId });
                if (!claim) return false;
                if (claim.jobKind !== 'deployment_version_effect') throw new Error('Expected the counted test occurrence');
                expect(await startCloudAutomationRun({ runId: claim.runId, attempt: claim.attempt, workerId })).toBe(true);
                await createHostedDeploymentVersionCloser(process.env)(claim, { workerId, signal: new AbortController().signal });
                return true;
            };
            const notices = async (accountId: string) => {
                const rows = await db.artifact.findMany({
                    where: { accountId, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }) },
                    select: { id: true }, orderBy: { createdAt: 'asc' },
                });
                const bearer = await bearerFor(accountId);
                return await Promise.all(rows.map(async ({ id }) => {
                    const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`,
                        headers: { authorization: `Bearer ${bearer}` } });
                    expect(response.statusCode, response.body).toBe(200);
                    return decodePlainArtifactStoredContent(response.json().header);
                }));
            };
            expect(await check(-1)).toBe(false);
            expect(await check(2)).toBe(true);
            expect(await notices(f.ownerId)).toEqual([]);
            const comparisonRows = ['a', 'b'].map(version => ({
                version, at: startedAt + 2 * day, assigned: 25, displayed: 25, couldntShow: 0, waiting: 0,
                n0: 25, sum0: 8, sq0: 8, missing0: 0, n1: 25,
                sum1: version === 'b' ? 25 : 0, sq1: version === 'b' ? 25 : 0, missing1: 0,
            }));
            onAnalyticsRead = async () => new Response(comparisonRows.map(row => JSON.stringify(row)).join('\n'));
            expect(await check(3)).toBe(true);
            const warning = { source: { kind: 'host', topic: 'deployment_version_result', warning: 'worse' },
                page: { page: 'deployment_version_result', versionKey: key, testId, round: 1 } };
            expect(await notices(f.ownerId)).toMatchObject([warning]);
            expect(await notices(second.id)).toEqual([]);
            expect(await check(4)).toBe(true);
            expect(await notices(f.ownerId)).toMatchObject([warning]);
            expect(await check(6)).toBe(true);
            expect(await notices(f.ownerId)).toMatchObject([warning]);

            await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: second.id } } });
            expect((await preference(await bearerFor(second.id))).statusCode).toBe(403);
            expect(await check(7)).toBe(true);
            expect(await notices(f.ownerId)).toMatchObject([warning,
                { ...warning, source: { ...warning.source, warning: 'few' } }]);
            expect(await notices(second.id)).toEqual([]);
            const stopped = await write('stop', { expectedRevision: 2 }, await bearerFor(f.ownerId));
            expect(stopped.statusCode, stopped.body).toBe(200);
            expect(await check(8)).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    async function countedNoticeJourney(key: string) {
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        const f = await fixture(false);
        const base = `/v1/deployments/environments/${f.environmentId}/versions`;
        const headers = async () => ({ authorization: `Bearer ${await createAccountTokenForTests(f.ownerId,
            { kind: 'account', authority: 'present_user' })}` });
        const write = async (leaf: string, input: object) => {
            const response = await app.inject({ method: 'POST', url: `${base}/${leaf}`, headers: await headers(),
                payload: { serverId, environmentId: f.environmentId, key, ...input } });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        await write('save', { expectedRevision: null, serving: {
            versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } },
                { id: 'b', value: { kind: 'text', text: 'Alternative' } }],
            originalVersionId: 'a', rules: [{ id: 'rollout', kind: 'everyone', versionId: 'a', off: true }],
            allowedOrigins: [],
        } });
        const day = 86_400_000;
        const row = () => db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: {
            environmentId: f.environmentId, key,
        } } });
        const read = async () => DeploymentVersionServingV1Schema.parse((await row()).serving).test!;
        const begin = async (expectedRevision: number, decision: 'manual' | 'automatic', needed: number) => {
            const now = Date.now();
            await write('start', { expectedRevision, ruleId: 'rollout',
                shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
                newVisitorsUntilMs: now + 8 * day, resultOnMs: now + 9 * day,
                counted: { kind: 'hosted', decision, comparison: {
                    versions: [{ version: 'a', share: 5000, needed }, { version: 'b', share: 5000, needed }],
                    goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 60_000, step: { event: 'purchase' } },
                    furtherGoals: [], limits: [{ measure: { id: 'limit:0', kind: 'rate', unit: 'rate', direction: 'lower',
                        windowMs: 60_000, step: { event: 'error' } }, permittedWorsening: 0.1 }],
                } },
            });
            return await read();
        };
        const { runAutomationScheduleWorkerPass } = await import('../automations/automationScheduleWorker');
        const { claimNextCloudAutomationRun, startCloudAutomationRun } = await import('../automations/automationCloudClaimService');
        const { createHostedDeploymentVersionCloser } = await import('./deploymentVersionCloseService');
        const workerId = 'counted-notice-second-round-worker';
        const look = async (at: number, counts: 'worse' | 'winner' | 'empty') => {
            vi.setSystemTime(at);
            clickhouseNowSeconds = Math.floor(at / 1000);
            const test = await read();
            const groups = counts === 'empty' ? [] : ['a', 'b'].map(version => {
                const converted = counts === 'winner' && version === 'b' ? 25 : 0;
                const errors = counts === 'worse' && version === 'b' ? 25 : 0;
                return { version, at: test.startedAtMs + 1, assigned: 25, displayed: 25, couldntShow: 0, waiting: 0,
                    n0: 25, sum0: converted, sq0: converted, missing0: 0, n1: 25, sum1: errors, sq1: errors, missing1: 0 };
            });
            onAnalyticsRead = async () => new Response(groups.map(group => JSON.stringify(group)).join('\n'));
            expect((await runAutomationScheduleWorkerPass({ now: new Date() })).failed).toBe(false);
            let ran = false;
            for (let claim = await claimNextCloudAutomationRun({ workerId }); claim; claim = await claimNextCloudAutomationRun({ workerId })) {
                if (claim.jobKind !== 'deployment_version_effect') throw new Error('Expected the counted test occurrence');
                expect(await startCloudAutomationRun({ runId: claim.runId, attempt: claim.attempt, workerId })).toBe(true);
                await createHostedDeploymentVersionCloser(process.env)(claim, { workerId, signal: new AbortController().signal });
                ran = true;
            }
            return ran;
        };
        const inbox = async () => {
            const rows = await db.artifact.findMany({
                where: { accountId: f.ownerId, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }) },
                select: { id: true }, orderBy: { createdAt: 'asc' },
            });
            const auth = await headers();
            return await Promise.all(rows.map(async ({ id }) => {
                const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: auth });
                expect(response.statusCode, response.body).toBe(200);
                return { id, ...AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(response.json().header)) };
            }));
        };
        return { f, begin, read, row, look, inbox, day, write };
    }

    it('repairs counted notices: watches the next round with the same choices', async () => {
        await start();
        await registerDeploymentRoutes(app);
        artifactsRoutes(app);
        const flow = await countedNoticeJourney('notices-next-round');
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const first = await flow.begin(1, 'manual', 1000);
            const choices = { answer: false, worse: true, few: false };
            await flow.write('notice-preferences', { testId: first.id, choices });
            expect(await flow.look(first.startedAtMs + 3 * flow.day, 'worse')).toBe(true);
            expect(await flow.look(first.resultOnMs!, 'worse')).toBe(true);
            expect(await flow.read()).toMatchObject({ state: 'finished', round: 1 });
            const firstReading = (await flow.row()).countedResults;
            expect(firstReading).toMatchObject([{ result: { testId: first.id, round: 1 } }]);
            const second = await flow.begin(3, 'manual', 1000);
            expect(second).toMatchObject({ id: first.id, round: 2, state: 'running' });
            expect((await flow.row()).countedResults).toEqual(firstReading);
            expect(await flow.write('notice-preferences', { testId: second.id })).toEqual({ ok: true, choices });
            expect(await flow.look(second.startedAtMs + 3 * flow.day, 'worse')).toBe(true);
            expect(await flow.inbox()).toMatchObject([1, 2].map(round => ({
                source: { topic: 'deployment_version_result', warning: 'worse' }, page: { testId: first.id, round },
            })));
        } finally {
            vi.useRealTimers();
        }
    });

    it('repairs counted notices: asks for a decision only when the close asks', async () => {
        await start();
        await registerDeploymentRoutes(app);
        artifactsRoutes(app);
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const observed = [];
            for (const [decision, counts] of [['manual', 'empty'], ['automatic', 'empty'], ['automatic', 'winner']] as const) {
                const flow = await countedNoticeJourney(`notices-${decision}-${counts}`);
                const test = await flow.begin(1, decision, 12);
                await flow.write('notice-preferences', { testId: test.id, choices: { answer: true, worse: false, few: false } });
                expect(await flow.look(test.resultOnMs!, counts)).toBe(true);
                observed.push({ result: (await flow.row()).countedResults, notices: await flow.inbox() });
            }
            expect(observed).toMatchObject([
                { result: [{ choice: { kind: 'ask' } }], notices: [{ type: 'decision' }] },
                { result: [{ choice: { kind: 'record' } }], notices: [{ type: 'update' }] },
                { result: [{ choice: { kind: 'keep', versionId: 'b' } }], notices: [{ type: 'update' }] },
            ]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('repairs counted notices: uses the same specific text in Inbox and on the phone', async () => {
        vi.stubEnv('HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED', 'true');
        await start();
        await registerDeploymentRoutes(app);
        artifactsRoutes(app);
        const flow = await countedNoticeJourney('notices-phone-text');
        const token = `ExponentPushToken[${randomUUID()}]`;
        await db.accountPushToken.create({ data: { accountId: flow.f.ownerId, token } });
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const test = await flow.begin(1, 'manual', 1000);
            await flow.write('notice-preferences', { testId: test.id, choices: { answer: true, worse: true, few: true } });
            expect(await flow.look(test.startedAtMs + 3 * flow.day, 'worse')).toBe(true);
            expect(await flow.look(test.startedAtMs + 7 * flow.day, 'worse')).toBe(true);
            expect(await flow.look(test.resultOnMs!, 'worse')).toBe(true);
            const inbox = await flow.inbox();
            const titles = ['Something gets worse in your A/B test', 'Too few people come to your A/B test',
                'The result of your A/B test is there'];
            const messages = () => sendCountedNoticePush.mock.calls.flatMap(([batch]) => batch)
                .filter(message => message.to === token && message.data?.topic === 'account_notice');
            await vi.waitFor(() => expect(messages()).toHaveLength(3));
            expect(inbox.map(notice => notice.title)).toEqual(titles);
            expect(messages()).toEqual(expect.arrayContaining(inbox.map((notice, index) => expect.objectContaining({
                body: titles[index], data: expect.objectContaining({ artifactId: notice.id }),
            }))));
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps Team tests readable and allows manual Stop and Keep when the starter is erased', async () => {
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        const f = await fixture(false);
        const successor = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
        const team = await db.team.create({ data: { name: 'Team versions', paidSeats: 2, memberships: { create: [
            { accountId: f.ownerId, role: 'admin', status: 'active' },
            { accountId: successor.id, role: 'owner', status: 'active' },
        ] } } });
        await prepareAnalyticsMove(f, successor.id, team.id);
        await db.projectSource.update({ where: { id: f.sourceId }, data: { owner: { kind: 'team', teamId: team.id } } });
        const token = await createAccountTokenForTests(successor.id, { kind: 'account', authority: 'present_user' });
        await start();
        await registerDeploymentRoutes(app);
        const base = `/v1/deployments/environments/${f.environmentId}/versions`;
        const write = (actorToken: string, key: string, leaf: string, input: object) =>
            app.inject({ method: 'POST', url: `${base}/${leaf}`, headers: { authorization: `Bearer ${actorToken}` },
                payload: { serverId, environmentId: f.environmentId, key, ...input } });
        const list = () => app.inject({ method: 'POST', url: '/v1/deployments/versions/list',
            headers: { authorization: `Bearer ${token}` }, payload: { serverId, projectSourceId: f.sourceId } });
        const keys = ['manual-stop', 'manual-keep'];
        const serving = {
            versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } },
                { id: 'b', value: { kind: 'text', text: 'Alternative' } }],
            originalVersionId: 'a', rules: [{ id: 'rollout', kind: 'everyone', versionId: 'a', off: true }],
            allowedOrigins: [],
        };
        const newVisitorsUntilMs = Date.now() + 60_000;
        const resultOnMs = newVisitorsUntilMs + 60_000;
        for (const key of keys) {
            const saved = await write(f.token, key, 'save', { expectedRevision: null, serving });
            expect(saved.statusCode, saved.body).toBe(200);
            const started = await write(f.token, key, 'start', { expectedRevision: 1, ruleId: 'rollout',
                shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
                newVisitorsUntilMs, resultOnMs, counted: { kind: 'hosted', decision: 'manual', comparison: {
                    versions: [{ version: 'a', share: 5000, needed: 50 }, { version: 'b', share: 5000, needed: 50 }],
                    goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 60_000,
                        step: { event: 'purchase' } },
                    furtherGoals: [], limits: [],
                } },
            });
            expect(started.statusCode, started.body).toBe(200);
        }
        const edits = [
            { ...serving, versions: [serving.versions[0], { id: 'b', value: { kind: 'text', text: 'Changed' } }] },
            { ...serving, rules: [{ ...serving.rules[0], off: false }] },
        ];
        for (const changed of edits) {
            const locked = await write(token, keys[0]!, 'save', { expectedRevision: 2, serving: changed });
            expect(locked.json()).toMatchObject({ ok: false, error: 'deployment_conflict', details: { reason: 'deployment_version_test_running' } });
        }
        const before = await list();
        expect(before.statusCode, before.body).toBe(200);
        expect(before.json().items).toHaveLength(2);
        expect(await db.automation.count({ where: { accountId: f.ownerId, cloudJobKind: 'deployment_version_effect' } })).toBe(2);

        expect(await deleteAccountForErasure({ accountId: f.ownerId }))
            .toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.automation.count({ where: { accountId: f.ownerId } })).toBe(0);
        const { runAutomationScheduleWorkerPass } = await import('../automations/automationScheduleWorker');
        expect(await runAutomationScheduleWorkerPass({ now: new Date(resultOnMs) }))
            .toMatchObject({ progressed: false, failed: false });
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(resultOnMs);
            const answer = await app.inject({ method: 'POST', url: `${base}/answer`,
                payload: { path: '/', consent: 'allowed', visitorId: 'after-result', pins: [] } });
            expect(answer.statusCode, answer.body).toBe(200);
            expect(answer.json().versions).toEqual(expect.arrayContaining(keys.map(key =>
                expect.objectContaining({ key, versionId: 'a' }))));
            const open = await list();
            expect(open.statusCode, open.body).toBe(200);
            const stop = await write(token, 'manual-stop', 'stop', { expectedRevision: 2 });
            expect(stop.statusCode, stop.body).toBe(200);
            const keep = await write(token, 'manual-keep', 'keep', { expectedRevision: 2, versionId: 'b' });
            expect(keep.statusCode, keep.body).toBe(200);
            const after = await list();
            expect(after.statusCode, after.body).toBe(200);
            expect(after.json().items).toEqual(expect.arrayContaining([
                expect.objectContaining({ key: 'manual-stop', revision: 3, serving: expect.objectContaining({
                    test: expect.objectContaining({ state: 'stopped' }),
                    rules: [expect.objectContaining({ versionId: 'a', off: true })],
                }) }),
                expect.objectContaining({ key: 'manual-keep', revision: 3, serving: expect.objectContaining({
                    test: expect.objectContaining({ state: 'kept' }),
                    rules: [expect.objectContaining({ versionId: 'b', off: false })],
                }) }),
            ]));
            expect(open.json().items).toEqual(expect.arrayContaining(keys.map(key =>
                expect.objectContaining({ key, revision: 2, countedCloseUnavailable: true }))));
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['keep between rounds', 'stop between rounds', 'keep after outer expiry', 'start before the scheduled reading runs'] as const)(
        'replays a split across Home restart, keeps pins between rounds and refuses a superseded Stop, then %s', async finalAction => {
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        const f = await fixture(true);
        const outsider = await fixture(true);
        const reopen = async () => {
            await start();
            await registerDeploymentRoutes(app);
        };
        await reopen();
        const key = 'between-rounds';
        const base = `/v1/deployments/environments/${f.environmentId}/versions`;
        const write = (leaf: string, input: object, bearer = f.token) => app.inject({ method: 'POST', url: `${base}/${leaf}`,
            headers: { authorization: `Bearer ${bearer}` }, payload: { serverId, environmentId: f.environmentId, key, ...input } });
        const read = () => db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: { environmentId: f.environmentId, key } } });
        const history = () => write('history', {});
        const answer = async (visitorId: string, pins: readonly object[] = []) => {
            const response = await app.inject({ method: 'POST', url: `${base}/answer`,
                payload: { path: '/', consent: 'allowed', visitorId, pins } });
            expect(response.statusCode, response.body).toBe(200);
            return response.json().versions[0];
        };
        const begunAt = Date.now();
        const endsAtMs = begunAt + 500;
        const request = { expectedRevision: 1, ruleId: 'everyone', endsAtMs,
            newVisitorsUntilMs: begunAt + 100, resultOnMs: begunAt + 200,
            shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
            counted: { kind: 'hosted', decision: 'manual', comparison: {
                versions: [{ version: 'a', share: 5000, needed: 50 }, { version: 'b', share: 5000, needed: 50 }],
                goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 100, step: { event: 'purchase' } },
                furtherGoals: [], limits: [],
            } },
        };
        const { runAutomationScheduleWorkerPass } = await import('../automations/automationScheduleWorker');
        const { startGrowthWorker } = await import('../workers/growthWorker');
        const closeRound = async (revision: number) => {
            expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
            const worker = startGrowthWorker();
            try {
                await expect.poll(async () => (await read()).revision, { timeout: 5000 }).toBe(revision);
            } finally {
                await worker.stop();
            }
        };
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(begunAt);
            const saved = await write('save', { expectedRevision: null, serving: {
                versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } },
                    { id: 'b', value: { kind: 'text', text: 'Alternative' } }],
                originalVersionId: 'a', rules: [{ id: 'everyone', kind: 'everyone', off: true, versionId: 'a' }],
                allowedOrigins: [],
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            expect((await write('start', { ...request, resultOnMs: null })).statusCode).toBe(400);
            expect((await write('start', { ...request, endsAtMs: request.resultOnMs - 1 })).statusCode).toBe(400);
            const started = await write('start', request);
            expect(started.statusCode, started.body).toBe(200);
            const split = started.json();
            expect(split).toMatchObject({ testId: expect.any(String), round: 1, allocationRevision: 2, revision: 2 });
            const beforeReplay = (await history()).json();
            const scheduledCloses = () => db.automation.count({ where: { accountId: f.ownerId, cloudJobKind: 'deployment_version_effect' } });
            const beforeJobs = await scheduledCloses();
            expect((await write('start', request)).json()).toEqual(split);
            let pin: { visitorId: string; versionId: string; untilMs: number } | undefined;
            let returningVisitorId = '';
            for (let index = 0; index < 32; index++) {
                const visitorId = `returning-${index}`;
                const candidate = (await answer(visitorId)).assignment;
                if (candidate?.versionId === 'b') {
                    returningVisitorId = visitorId;
                    pin = candidate;
                    break;
                }
            }
            expect(pin).toMatchObject({ versionId: 'b', untilMs: endsAtMs });
            if (!pin) throw new Error('Expected to enroll a visitor in the alternate version');

            vi.setSystemTime(request.newVisitorsUntilMs);
            expect(await answer('new')).toMatchObject({ versionId: 'a' });
            await app.close();
            await reopen();
            expect((await write('start', request)).json()).toEqual(split);
            expect((await write('start', request, outsider.token)).statusCode).toBe(403);
            expect((await write('start', { ...request, endsAtMs: endsAtMs + 1 })).statusCode).toBe(409);
            const longerEnrollment = { ...request, expectedRevision: 2, newVisitorsUntilMs: begunAt + 150 };
            expect((await write('start', longerEnrollment)).statusCode).toBe(400);
            expect((await write('start', { ...longerEnrollment, counted: undefined,
                shares: [{ versionId: 'a', percent: 60 }, { versionId: 'b', percent: 40 }],
            })).statusCode).toBe(400);
            expect((await write('start', { ...request, expectedRevision: 2, endsAtMs: undefined,
                resultOnMs: endsAtMs + 1 })).statusCode).toBe(400);
            expect((await history()).json()).toEqual(beforeReplay);
            expect(await scheduledCloses()).toBe(beforeJobs);

            vi.setSystemTime(request.resultOnMs);
            expect(await answer(returningVisitorId, [pin])).toMatchObject({ versionId: 'b', retainedPin: pin });
            onAnalyticsRead = async () => new Response('');
            const closePending = finalAction === 'start before the scheduled reading runs';
            if (!closePending) await closeRound(3);
            if (!closePending) expect((await read()).countedResults).toMatchObject([{ result: { round: 1 } }]);
            expect(await answer(returningVisitorId, [pin])).toMatchObject({ versionId: 'b', retainedPin: pin });
            expect(await answer('new')).toMatchObject({ versionId: 'a' });
            const firstReadingRevision = closePending ? 2 : 3;
            expect((await write('pause', { expectedRevision: firstReadingRevision, enrollmentPaused: true })).statusCode).toBe(400);

            const nextRequest = { ...request, expectedRevision: firstReadingRevision,
                newVisitorsUntilMs: begunAt + 300, resultOnMs: begunAt + 400 };
            if (closePending) {
                const waitingCloses = () => db.automationTrigger.count({ where: {
                    automation: { accountId: f.ownerId, cloudJobKind: 'deployment_version_effect' },
                    enabled: true, nextRunAt: { not: null },
                } });
                expect(await waitingCloses()).toBe(1);
                const invalid = await write('start', { ...nextRequest, counted: { ...request.counted,
                    comparison: { ...request.counted.comparison, goal: { ...request.counted.comparison.goal, id: 'wrong-goal' } },
                } });
                expect(invalid.statusCode, invalid.body).toBe(400);
                expect(await waitingCloses()).toBe(1);
                expect((await read()).revision).toBe(firstReadingRevision);
            }
            const next = await write('start', nextRequest);
            expect(next.statusCode, next.body).toBe(200);
            const secondAllocation = firstReadingRevision + 1;
            expect(next.json()).toMatchObject({ testId: split.testId, round: 2, allocationRevision: secondAllocation, revision: secondAllocation });
            expect((await read()).countedResults).toMatchObject([{ result: { round: 1 } }]);
            const second = (await answer(returningVisitorId, [pin])).assignment;
            expect(second).toMatchObject({ allocationRevision: secondAllocation, untilMs: endsAtMs });
            const staleStop = await write('stop', { expectedRevision: secondAllocation, allocationRevision: 2 });
            expect(staleStop.statusCode, staleStop.body).toBe(409);
            expect(staleStop.json()).toMatchObject({ details: { reason: 'deployment_version_allocation_changed' } });
            expect((await write('start', request)).statusCode).toBe(409);
            expect((await read()).revision).toBe(secondAllocation);

            vi.setSystemTime(endsAtMs - 1);
            expect(await answer(returningVisitorId, [second])).toMatchObject({ versionId: second.versionId, retainedPin: second });
            if (finalAction === 'keep after outer expiry' || closePending) {
                vi.setSystemTime(endsAtMs);
                expect(await answer(returningVisitorId, [second])).toMatchObject({ versionId: 'a' });
            }
            const closedRevision = secondAllocation + 1;
            await closeRound(closedRevision);
            expect((await read()).countedResults).toMatchObject([{ result: { round: 1 } }, { result: { round: 2 } }]);
            if (finalAction === 'stop between rounds') {
                const stopInput = { expectedRevision: secondAllocation, allocationRevision: secondAllocation };
                const stopped = await write('stop', stopInput);
                expect(stopped.statusCode, stopped.body).toBe(200);
                expect(stopped.json()).toMatchObject({ revision: closedRevision + 1 });
                expect(await answer(returningVisitorId, [second])).toMatchObject({ versionId: 'a' });
                const stoppedRow = await read();
                const stoppedHistory = (await history()).json();
                const publications = () => db.accountChange.findMany({ where: { accountId: f.ownerId }, orderBy: { cursor: 'asc' } });
                const stoppedPublications = await publications();
                expect(stoppedPublications.length).toBeGreaterThan(0);
                await app.close();
                await reopen();
                vi.setSystemTime(endsAtMs + 1);
                const replay = await write('stop', stopInput);
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toEqual(stopped.json());
                expect((await write('stop', stopInput, outsider.token)).statusCode).toBe(403);
                expect((await write('stop', { expectedRevision: secondAllocation })).statusCode).toBe(409);
                expect(await read()).toEqual(stoppedRow);
                expect((await history()).json()).toEqual(stoppedHistory);
                expect(await publications()).toEqual(stoppedPublications);
            } else {
                const kept = await write('keep', { expectedRevision: closedRevision, versionId: 'b' });
                expect(kept.statusCode, kept.body).toBe(200);
                expect(await answer('new')).toMatchObject({ versionId: 'b' });
                const stopKept = await write('stop', { expectedRevision: secondAllocation, allocationRevision: secondAllocation });
                expect(stopKept.statusCode, stopKept.body).toBe(400);
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('saves counted operands only for rounds without a property filter', async () => {
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        const f = await fixture(true);
        await start();
        await registerDeploymentRoutes(app);
        const headers = { authorization: `Bearer ${f.token}` };
        const base = `/v1/deployments/environments/${f.environmentId}/versions`;
        const write = (key: string, operation: string, input: object) => app.inject({ method: 'POST',
            url: `${base}/${operation}`, headers, payload: { serverId, environmentId: f.environmentId, key, ...input } });
        const { runAutomationScheduleWorkerPass } = await import('../automations/automationScheduleWorker');
        const { claimNextCloudAutomationRun, startCloudAutomationRun } = await import('../automations/automationCloudClaimService');
        const { createHostedDeploymentVersionCloser } = await import('./deploymentVersionCloseService');
        const privateValue = 'private-plan-segment';
        const now = Date.now();
        const goal = { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 60_000,
            step: { event: 'purchase' } };
        const versions = [{ version: 'a', share: 5000, needed: 50 }, { version: 'b', share: 5000, needed: 50 }];
        onAnalyticsRead = async () => new Response('');
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            for (const [index, filtered] of [true, false].entries()) {
                const key = filtered ? 'filtered-round' : 'unfiltered-round';
                const startedAt = now + index * 180_000;
                const newVisitorsUntilMs = startedAt + 60_000;
                const resultOnMs = startedAt + 120_000;
                vi.setSystemTime(startedAt);
                const saved = await write(key, 'save', { expectedRevision: null, serving: {
                    versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } },
                        { id: 'b', value: { kind: 'text', text: 'Alternative' } }],
                    originalVersionId: 'a', rules: [{ id: 'rollout', kind: 'everyone', versionId: 'a', off: true }],
                    allowedOrigins: [],
                } });
                expect(saved.statusCode, saved.body).toBe(200);
                const limits = [{ permittedWorsening: 0.1, measure: {
                    ...goal, id: 'limit:0', direction: 'lower', step: { event: 'error',
                        ...(filtered ? { propertyFilter: { key: 'plan', value: privateValue } } : {}) },
                } }];
                const started = await write(key, 'start', { expectedRevision: 1, ruleId: 'rollout',
                    shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
                    newVisitorsUntilMs, resultOnMs,
                    counted: { kind: 'hosted', decision: 'manual', comparison: { versions, goal, furtherGoals: [], limits } },
                });
                expect(started.statusCode, started.body).toBe(200);
                if (filtered) {
                    const active = await db.deploymentVersion.findUniqueOrThrow({ where: {
                        environmentId_key: { environmentId: f.environmentId, key },
                    }, select: { countedPlan: true } });
                    expect(active.countedPlan).toMatchObject({ comparison: { limits } });
                }

                vi.setSystemTime(resultOnMs);
                expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ progressed: true, failed: false });
                const close = await claimNextCloudAutomationRun({ workerId: key });
                if (close?.jobKind !== 'deployment_version_effect') throw new Error('Expected the counted round close');
                expect(await startCloudAutomationRun({ workerId: key, runId: close.runId, attempt: close.attempt })).toBe(true);
                await createHostedDeploymentVersionCloser(process.env)(close, { workerId: key, signal: new AbortController().signal });
                const stored = await db.deploymentVersion.findUniqueOrThrow({ where: {
                    environmentId_key: { environmentId: f.environmentId, key },
                }, select: { countedPlan: true, countedResults: true } });
                expect(stored.countedPlan).toBeNull();
                expect(stored.countedResults).toMatchObject([{ mainGoal: goal, choice: { kind: 'ask' } }]);
                if (filtered) {
                    expect(stored.countedResults).toEqual([expect.not.objectContaining({ operands: expect.anything() })]);
                    expect(JSON.stringify(stored.countedResults)).not.toContain(privateValue);
                } else {
                    expect(stored.countedResults).toMatchObject([{ operands: {
                        goal, versions, limits, round: 1, allocationRevision: 2,
                        enrollmentStartsAt: startedAt, enrollmentEndsAt: newVisitorsUntilMs, evidenceEndsAt: resultOnMs,
                    } }]);
                }
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['counted', 'uncounted'] as const)('starts serving a %s test on the chosen day', async mode => {
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        const f = await fixture(true);
        await start();
        await registerDeploymentRoutes(app);
        const headers = { authorization: `Bearer ${f.token}` };
        const key = 'scheduled-pricing';
        const base = `/v1/deployments/environments/${f.environmentId}/versions`;
        const write = (leaf: string, input: object) => app.inject({ method: 'POST', url: `${base}/${leaf}`,
            headers, payload: { serverId, environmentId: f.environmentId, key, ...input } });
        const saved = await write('save', { expectedRevision: null, serving: {
            versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } },
                { id: 'b', value: { kind: 'text', text: 'Alternative' } }],
            originalVersionId: 'a', rules: [{ id: 'rollout', kind: 'everyone', versionId: 'b', off: false }],
            allowedOrigins: [],
        } });
        expect(saved.statusCode, saved.body).toBe(200);
        const now = Date.now();
        const startsAtMs = now + 86_400_000;
        const newVisitorsUntilMs = startsAtMs + 60_000;
        const resultOnMs = newVisitorsUntilMs + 60_000;
        const shares = [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }];
        const operands = { ruleId: 'rollout', shares, newVisitorsUntilMs, resultOnMs };
        const counted = mode === 'counted' ? { counted: { kind: 'hosted', decision: 'manual', comparison: {
            versions: [{ version: 'b', share: 5000, needed: 50 }, { version: 'a', share: 5000, needed: 50 }],
            goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 60_000, step: { event: 'purchase' } },
            furtherGoals: [], limits: [],
        } } } : {};
        const request = { ...operands, ...counted, expectedRevision: 1 };
        const where = { environmentId_key: { environmentId: f.environmentId, key } };
        const stored = () => db.deploymentVersion.findUniqueOrThrow({ where });
        const visitorId = 'same-visitor';
        const answer = async () => {
            const response = await app.inject({ method: 'POST', url: `${base}/answer`,
                payload: { path: '/', consent: 'allowed', visitorId, pins: [] } });
            expect(response.statusCode, response.body).toBe(200);
            return response.json().versions[0];
        };
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(now);
            for (const invalid of [now - 1, newVisitorsUntilMs + 1]) {
                const refusal = await write('start', { ...request, startsAtMs: invalid });
                expect(refusal.statusCode, refusal.body).toBe(400);
                expect(refusal.json()).toMatchObject({ ok: false, error: 'deployment_invalid' });
            }
            const started = await write('start', { ...request, startsAtMs });
            expect(started.statusCode, started.body).toBe(200);
            const first = await stored();
            expect(first.serving).toMatchObject({ test: { state: 'running', startedAtMs: startsAtMs, round: 1 } });
            const reweighted = await write('start', { ...operands, expectedRevision: 2,
                shares: [{ versionId: 'a', percent: 60 }, { versionId: 'b', percent: 40 }] });
            expect(reweighted.statusCode, reweighted.body).toBe(200);
            const row = await stored();
            expect(row.serving).toMatchObject({ test: { state: 'running', startedAtMs: startsAtMs, round: 2 } });
            expect(row.countedResults).toBeNull();
            if (mode === 'counted') expect(row.countedPlan).toMatchObject({ comparison: { enrollmentStartsAt: startsAtMs } });
            vi.setSystemTime(startsAtMs - 1);
            const before = await answer();
            expect(before).toMatchObject({ versionId: 'b' });
            expect(before).not.toHaveProperty('assignment');
            vi.setSystemTime(startsAtMs);
            const enrolled = await answer();
            expect(enrolled).toMatchObject({ assignment: { visitorId: expect.any(String), allocationRevision: 3 } });
            expect(enrolled.assignment.visitorId).not.toBe(visitorId);

            const kept = await write('keep', { expectedRevision: 3, versionId: 'b' });
            expect(kept.statusCode, kept.body).toBe(200);
            const nextStart = startsAtMs + 60_000;
            const planned = await write('start', { ...request, expectedRevision: 4, startsAtMs: nextStart,
                newVisitorsUntilMs: nextStart + 60_000, resultOnMs: nextStart + 120_000 });
            expect(planned.statusCode, planned.body).toBe(200);
            const pending = await stored();
            const ended = await write('stop', { expectedRevision: 5 });
            expect(ended.statusCode, ended.body).toBe(200);
            expect(await stored()).toMatchObject({ countedPlan: null, countedResults: pending.countedResults,
                serving: { rules: DeploymentVersionServingV1Schema.parse(pending.serving).rules, test: { state: 'stopped' } } });
        } finally {
            vi.useRealTimers();
        }
    });

    async function useSqliteCollector(afterRead?: () => Promise<void> | undefined) {
        const collector = await createCaptureSqliteWalFixture();
        let store: ReturnType<typeof createSqliteAnalyticsStore> | undefined;
        onTestFinished(async () => {
            sqliteCollector.current = undefined;
            try { await store?.close(); } finally { await collector.dispose(); }
        });
        for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(collector.db);
        const sqlite = createSqliteAnalyticsStore(collector.db, () => {});
        store = sqlite;
        const originalFactory = (await vi.importActual<typeof import('@happier-dev/plugins-telemetry/analytics')>('@happier-dev/plugins-telemetry/analytics')).createClickHouseAnalyticsStore;
        sqliteCollector.current = options => ({ ...originalFactory(options),
            // SQLite commits the insert before returning. Use its own rows as the external store's lookup.
            hasQuiescentInserts: async () => true,
            existingEventIds: async (partition, ids) => new Set((await collector.db.query<{ id: string }>(
                `SELECT id FROM analyticsEvents WHERE partition = ? AND id IN (${ids.map(() => '?').join(', ')})`, [partition, ...ids],
            )).map(row => row.id)),
            ingest: (partition, events) => sqlite.ingest(partition, events),
            queryVersionComparison: async input => {
                const result = await sqlite.queryVersionComparison(input);
                await afterRead?.();
                return result;
            },
        });
        return collector;
    }

    it.each(['finish after a worker restarts', 'stop during the read', 'recover after a failed read', 'stop before the retry', 'stop during the retry', 'refuse unconfigured reader', 'finish with sealed content', 'reject a private measure ID', 'reject a private unit', 'reject a private amount unit', 'count an amount in euros', 'reject a private filter value', 'keep the winner', 'keep the winner for phones in a Group', 'record a missing page event', 'record a rollback gap', 'record repeated rollback gaps', 'record signed activation gaps', 'keep a winner before outer expiry', 'record a winner at outer expiry', 'record a winner after outer expiry', 'save a private draft after claim', 'finish while enrollment is paused', 'reweight with prior visitors', 'read running without private content', 'stop early', 'keep early', 'turn off early', 'stop with store away', 'stop with writes pending', 'stop as enrollment starts'] as const)('closes counted versions: %s', async mode => {
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        const lateWinner = mode === 'record a winner after outer expiry';
        const extendedWinner = mode === 'keep a winner before outer expiry';
        const exactWinner = mode === 'record a winner at outer expiry';
        const signedActivation = mode === 'record signed activation gaps';
        const rollback = mode === 'record a rollback gap' || mode === 'record repeated rollback gaps' || signedActivation;
        const retryClose = mode === 'recover after a failed read' || mode === 'stop before the retry' || mode === 'stop during the retry';
        const missingPageEvent = mode === 'record a missing page event';
        const scopedWinner = mode === 'keep the winner for phones in a Group';
        const autoKeep = scopedWinner || mode === 'keep the winner' || missingPageEvent || extendedWinner || exactWinner || lateWinner || rollback || retryClose;
        const keepsWinner = autoKeep && !missingPageEvent && !lateWinner && !exactWinner && !rollback;
        if (missingPageEvent) await useSqliteCollector();
        const emptyPeriod = mode === 'stop as enrollment starts';
        const early = emptyPeriod || mode === 'read running without private content' || mode === 'stop early' || mode === 'keep early' || mode === 'turn off early'
            || mode === 'stop with store away' || mode === 'stop with writes pending';
        if (autoKeep || mode === 'reweight with prior visitors') {
            const config = JSON.parse(env.HAPPIER_PLANS__CONFIG);
            config.plans[0].limits.hostedAnalyticsEventsPerMonth = 256;
            vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify(config));
        }
        const keys = (mode === 'finish with sealed content' || mode.startsWith('reject a private')) ? tweetnacl.box.keyPair() : null;
        const account = keys ? await db.account.create({ data: {
            encryptionMode: 'e2ee', plan: 'pro', ...createSignedAccountContentBinding(keys.publicKey),
        } }) : null;
        const f = await fixture(true, account?.id);
        if (account) vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST', '10');
        const captureHeaders = account ? {} : { origin };
        await start();
        await registerDeploymentRoutes(app);
        if (mode === 'keep the winner') artifactsRoutes(app);
        const headers = { authorization: `Bearer ${f.token}` };
        const key = 'counted-pricing';
        const base = `/v1/deployments/environments/${f.environmentId}/versions`;
        const write = (leaf: string, input: object) => app.inject({ method: 'POST', url: `${base}/${leaf}`,
            headers, payload: { serverId, environmentId: f.environmentId, key, ...input } });
        const title = 'Private experiment description';
        const pageAddress = 'https://private-not-for-home.example/preview';
        const dataKey = keys ? tweetnacl.randomBytes(32) : null;
        const artifact = keys && dataKey ? await db.artifact.create({ data: {
            id: randomUUID(), accountId: f.ownerId, kind: DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1,
            headerVersion: 1, bodyVersion: 1,
            header: await sealSessionDataKeyBundleV0({
                kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, environmentId: f.environmentId, title,
            }, dataKey),
            body: await sealSessionDataKeyBundleV0({ body: JSON.stringify({ title, sentence: '', choices: [], pageAddress }) }, dataKey),
            dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
                recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes }),
        } }) : null;
        const content = artifact ? { artifactId: artifact.id, headerVersion: artifact.headerVersion,
            bodyVersion: artifact.bodyVersion } : undefined;
        let updatedDraftContent: typeof content;
        const groups = [{ id: 'group-a', name: 'Group A' }];
        const answerToken = scopedWinner ? (await auth.createApiToken({
            accountId: f.ownerId, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(f.ownerId, 'Flag answers'),
            grant: buildApiTokenDeploymentVersionAnswerGrantV1(f.environmentId),
        })).token : undefined;
        const saved = await write('save', { expectedRevision: null, serving: {
            versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } },
                { id: 'b', value: rollback ? { kind: 'branch', name: 'alternative' } : { kind: 'text', text: 'Alternative' } }],
            originalVersionId: 'a', rules: scopedWinner
                ? [{ id: 'rollout', kind: 'group', groupIds: [groups[0]!.id], versionId: 'a', off: false }]
                : [{ id: 'rollout', kind: 'everyone', versionId: 'a', off: true }],
            allowedOrigins: [],
        }, ...(content ? { content } : early ? {} : { draft: { title, sentence: 'Research notes', choices: [] } }) });
        expect(saved.statusCode, saved.body).toBe(200);
        const enrollmentEndsAt = Date.now() + 60_000;
        const evidenceEndsAt = enrollmentEndsAt + 60_000;
        const reweights = mode === 'reweight with prior visitors';
        const visitorsPerVersion = autoKeep ? 12 : reweights ? 5 : 1;
        const startRequest = { expectedRevision: 1, ruleId: 'rollout',
            ...(scopedWinner ? { visitors: { device: 'phones' } } : {}),
            shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
            newVisitorsUntilMs: enrollmentEndsAt, resultOnMs: evidenceEndsAt,
            ...(lateWinner ? { endsAtMs: evidenceEndsAt + 1 } : extendedWinner ? { endsAtMs: evidenceEndsAt + 1 } : exactWinner ? { endsAtMs: evidenceEndsAt } : {}),
            counted: { kind: 'hosted', decision: autoKeep ? 'automatic' : 'manual', comparison: {
                versions: [{ version: 'a', share: 5000, needed: autoKeep ? visitorsPerVersion : 50 }, { version: 'b', share: 5000, needed: autoKeep ? visitorsPerVersion : 50 }],
                goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 60_000,
                    step: { event: 'purchase' } },
                furtherGoals: [], limits: [],
            }, ...(content ? { content } : {}) },
        };
        if (mode === 'count an amount in euros' || mode === 'reject a private amount unit') {
            const euros = mode === 'count an amount in euros';
            const answer = await write('start', { ...startRequest, counted: { ...startRequest.counted, comparison: { ...startRequest.counted.comparison,
                goal: { id: 'goal', kind: 'amount', unit: euros ? 'EUR' : 'A private unit label', direction: 'higher', windowMs: 60_000, step: { event: 'purchase' }, valueProperty: 'total' } } } });
            expect(answer.json()).toMatchObject(euros ? { key, revision: 2 } : { ok: false, error: 'deployment_invalid' });
            const { countedPlan } = await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: { environmentId: f.environmentId, key } } });
            if (euros) expect(countedPlan).toMatchObject({ comparison: { goal: { kind: 'amount', unit: 'EUR', valueProperty: 'total' } } });
            else expect(countedPlan).toBeNull();
            return;
        }
        if (mode.startsWith('reject a private')) {
            const goal = { ...startRequest.counted.comparison.goal, id: 'goal', unit: 'rate' };
            if (mode === 'reject a private measure ID') goal.id = 'My private goal title';
            if (mode === 'reject a private unit') goal.unit = 'A private unit label';
            const typedStep = { ...goal.step, ...(mode === 'reject a private filter value'
                ? { propertyFilter: { key: 'plan', value: 'Private customer name' } } : {}) };
            const refused = await write('start', { ...startRequest, counted: { ...startRequest.counted,
                comparison: { ...startRequest.counted.comparison, goal: { ...goal, step: typedStep } },
            } });
            expect(refused.json()).toMatchObject({ ok: false, error: mode === 'reject a private filter value'
                ? 'counted_filter_requires_plaintext' : 'deployment_invalid' });
            expect(await db.deploymentVersion.findUniqueOrThrow({ where: {
                environmentId_key: { environmentId: f.environmentId, key },
            } })).toMatchObject({ revision: 1, countedPlan: null, countedResults: null });
            expect(await db.automation.count({ where: { accountId: f.ownerId, cloudJobKind: 'deployment_version_effect' } })).toBe(0);
            return;
        }
        const startAction = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_START_ACTION_ID_V1, {
            serverId, environmentId: f.environmentId, key, ...startRequest,
        });
        const started = await app.inject({ method: 'POST', url: startAction.path, headers, payload: startAction.body as object });
        expect(started.statusCode, started.body).toBe(200);

        const asking = mode === 'keep the winner' ? await (async () => {
            const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.projectSource.update({ where: { id: f.sourceId },
                data: { audience: [{ principal: { kind: 'account', accountId }, level: 'view' }] } });
            const { id: environmentId } = await db.deploymentEnvironment.create({ data: {
                projectSourceId: f.sourceId, createdByAccountId: f.ownerId, purpose: 'standard',
                protection: 'nonProduction', deployerMode: 'members', contentHeaderVersion: 0, contentBodyVersion: 0,
            } });
            const sibling = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${environmentId}/versions/save`,
                headers, payload: { serverId, environmentId, key, expectedRevision: null, serving: {
                    versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } }],
                    originalVersionId: 'a', rules: [], allowedOrigins: [],
                } } });
            expect(sibling.statusCode, sibling.body).toBe(200);
            const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
            const request = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_ASK_ACTION_ID_V1, { serverId, environmentId: f.environmentId, key });
            const ask = () => app.inject({ method: 'POST', url: request.path, headers: { authorization: `Bearer ${token}` },
                payload: request.body as object });
            const asked = await ask();
            expect(asked.statusCode, asked.body).toBe(200);
            expect(asked.json()).toEqual({ status: 'asked' });
            return { accountId, environmentId, token, ask };
        })() : null;

        const moved = mode === 'finish after a worker restarts';
        const closeAt = evidenceEndsAt + (moved || reweights ? 30_000 : 0);
        const changesDraft = mode === 'save a private draft after claim';
        const pauses = mode === 'finish while enrollment is paused';
        const runningRevision = pauses ? 7 : moved || changesDraft || reweights ? 3 : 2;
        if (moved) {
            const changeDates = await write('start', { ...startRequest, expectedRevision: 2, resultOnMs: closeAt });
            expect(changeDates.statusCode, changeDates.body).toBe(200);
        }
        const internal = await db.deploymentVersion.findUniqueOrThrow({ where: {
            environmentId_key: { environmentId: f.environmentId, key },
        } });
        for (const privateValue of [title, pageAddress]) {
            expect(JSON.stringify(internal.countedPlan)).not.toContain(privateValue);
            expect(JSON.stringify(internal.serving)).not.toContain(privateValue);
        }
        type Assignment = { testId: string; versionId: string; visitorId: string; allocationRevision: number; untilMs: number };
        const answer = (visitorId: string, pins: readonly Assignment[] = [], member = true, device = 'phones') =>
            app.inject({ method: 'POST', url: `${base}/answer`,
                ...(answerToken && member ? { headers: { authorization: `Bearer ${answerToken}` } } : {}),
                payload: { path: '/', consent: 'allowed', visitorId, pins,
                    ...(scopedWinner ? { facts: { device }, ...(member ? { audience: { groups } } : {}) } : {}) } });
        if (scopedWinner) {
            for (const [member, device] of [[false, 'phones'], [true, 'computers']] as const) {
                const outside = await answer('outside', [], member, device);
                expect(outside.statusCode, outside.body).toBe(200);
                expect(outside.json().versions[0]).toMatchObject({ versionId: 'a' });
                expect(outside.json().versions[0]).not.toHaveProperty('assignment');
            }
        }
        const versions = new Map<string, Assignment[]>([['a', []], ['b', []]]);
        const visitorIds = new Map<string, string>();
        const revisit = (pin: Assignment) => answer(visitorIds.get(pin.visitorId)!, [pin]);
        for (let i = 0; i < 128 && [...versions.values()].some(list => list.length < visitorsPerVersion); i++) {
            const visitorId = `counted-${i}`;
            const read = await answer(visitorId);
            expect(read.statusCode, read.body).toBe(200);
            const assignment = read.json().versions[0].assignment;
            const enrolled = versions.get(assignment.versionId);
            if (enrolled && enrolled.length < visitorsPerVersion) {
                visitorIds.set(assignment.visitorId, visitorId);
                enrolled.push(assignment);
            }
            expect(read.body).not.toContain('Private experiment');
            expect(read.body).not.toContain('purchase');
        }
        expect([...versions.values()].map(list => list.length)).toEqual([visitorsPerVersion, visitorsPerVersion]);
        const enrolledVisitors = [...versions.values()].flat();
        const batch = enrolledVisitors.flatMap(({ testId, versionId, visitorId, allocationRevision }, index) => {
            const context = { kind: 'test', testId, round: 1, version: versionId, visitorId, allocationRevision };
            return [
                { name: '$version', id: visitorId, actorId: visitorId, versionContext: [{ ...context, outcome: 'assigned' }] },
                ...(autoKeep ? [{ name: '$version', id: `shown-${visitorId}`, actorId: visitorId,
                    versionContext: [{ ...context, outcome: 'shown' }] }] : []),
                ...(missingPageEvent && index === 0 ? [{
                    name: PAGE_EVENT_MISSING_ANALYTICS_NAME_V1, id: `missing-${visitorId}`, actorId: visitorId,
                    properties: { ruleId: 'buy-button', event: 'purchase', path: '/' }, versionContext: [context],
                }] : []),
                ...(autoKeep && (versionId === 'b' || (missingPageEvent && index <= 1)) ? [{ name: 'purchase', id: `purchase-${visitorId}`, actorId: visitorId,
                    path: '/thanks', versionContext: [context] }] : []),
            ];
        });
        loseInsertResponse = mode === 'stop with writes pending';
        if (loseInsertResponse) {
            onInsert = async () => {
                runningInsertIds.add(lastInsertId);
                onReadExisting = async () => { throw new Error('connection lost during write verification'); };
            };
        }
        const captured = await app.inject({ method: 'POST', url: `${endpoint}?key=${f.key}`, headers: captureHeaders, payload: { events: batch } });
        expect(captured.statusCode, captured.body).toBe(loseInsertResponse ? 503 : 200);
        if (!missingPageEvent) expect(writes.flat()).toHaveLength(batch.length);
        if (content) {
            const enrolled = enrolledVisitors[0]!;
            const limited = await app.inject({ method: 'POST', url: `${endpoint}?key=${f.key}`, headers: captureHeaders,
                payload: { events: ['late-a', 'late-b'].map(id => ({
                    name: 'purchase', id, actorId: enrolled.visitorId, versionContext: [
                        { kind: 'test', testId: enrolled.testId, round: 1, version: enrolled.versionId,
                            visitorId: enrolled.visitorId, allocationRevision: enrolled.allocationRevision },
                    ],
                })) } });
            expect(limited.statusCode, limited.body).toBe(429);
            expect(writes.flat()).toHaveLength(2);
        }

        const { runAutomationScheduleWorkerPass } = await import('../automations/automationScheduleWorker');
        const { claimNextCloudAutomationRun, startCloudAutomationRun } = await import('../automations/automationCloudClaimService');
        const claim = (workerId: string) => claimNextCloudAutomationRun({ workerId });
        const pass = () => runAutomationScheduleWorkerPass({ now: new Date() });
        const rollbackGaps: Array<{ reason: 'rollback'; since: number; until?: number }> = rollback && !signedActivation
            ? [{ reason: 'rollback' as const, since: enrollmentEndsAt - 4000, until: enrollmentEndsAt - 3000 }]
            : [];
        if (mode === 'record repeated rollback gaps') {
            rollbackGaps.push({ reason: 'rollback', since: enrollmentEndsAt - 2000, until: enrollmentEndsAt - 1000 });
        }
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            if (signedActivation) {
                const installKeys = installationKeyPairFixture();
                const installationId = randomUUID();
                const other = await fixture(false, f.ownerId);
                const sibling = await db.deploymentVersion.create({ data: {
                    environmentId: other.environmentId, key, revision: internal.revision,
                    serving: DeploymentVersionServingV1Schema.parse(internal.serving),
                    countedPlan: internal.countedPlan as NonNullable<typeof internal.countedPlan>,
                } });
                const savedEnvironment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environmentId } });
                const machine = await db.machine.update({ where: { id: savedEnvironment.controllerMachineId! },
                    data: { installationId, installationMlDsa65PublicKey: new Uint8Array(installKeys.publicKey) } });
                const target = await db.deploymentTargetLink.findFirstOrThrow({ where: { environmentId: f.environmentId, role: 'runtime' } });
                await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: { runtimeTargetLinkId: target.id } });
                let linkRevision = target.revision;
                const readGaps = async (id: string) => {
                    const { countedPlan } = await db.deploymentVersion.findUniqueOrThrow({ where: { id }, select: { countedPlan: true } });
                    return DeploymentVersionHostedCountedPlanV1Schema.parse(countedPlan).comparison.gaps;
                };
                const activate = async (visitorVersions?: DeploymentTransitionInputV1['visitorVersions']) => {
                    const receipt = await db.deployment.create({ data: {
                        environmentId: f.environmentId, targetLinkId: target.id, state: 'running', operation: 'deploy',
                        requestKey: randomUUID(), actionOperationId: randomUUID(), requestedByAccountId: f.ownerId,
                        startedAt: new Date(), contentArtifactId: target.contentArtifactId,
                        contentHeaderVersion: target.contentHeaderVersion, contentBodyVersion: target.contentBodyVersion,
                        ...deploymentAcceptedExecutionColumns(createDeploymentAcceptedExecution({ controller: { machineId: machine.id, installationId } })),
                    } });
                    const body: Omit<DeploymentTransitionInputV1, 'proof'> = {
                        serverId, environmentId: f.environmentId, deploymentId: receipt.id, expectedRevision: receipt.revision,
                        actionOperationId: receipt.actionOperationId, machineId: machine.id, installationId,
                        kind: 'settle', state: 'succeeded', expectedTargetLinkRevision: linkRevision,
                        ...(visitorVersions === undefined ? {} : { visitorVersions }),
                    };
                    const proof = signMachineInstallationProof({ payload: { version: 1, machineId: machine.id, installationId,
                        accountId: f.ownerId, deploymentTransition: { serverId, environmentId: f.environmentId, deploymentId: receipt.id,
                            actionOperationId: receipt.actionOperationId, expectedRevision: receipt.revision,
                            requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body) } }, privateKey: installKeys.secretKey });
                    const response = await app.inject({ method: 'POST',
                        url: `/v1/deployments/environments/${f.environmentId}/deployments/${receipt.id}/transitions`,
                        headers, payload: { ...body, proof } });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ ok: true, state: 'succeeded' });
                    expect(await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: target.id } }))
                        .toMatchObject({ activeDeploymentId: receipt.id, revision: ++linkRevision });
                    const active = await db.deployment.findUniqueOrThrow({ where: { id: receipt.id } });
                    return active.settledAt!.getTime();
                };

                await activate();
                expect(await readGaps(internal.id)).toEqual([]);
                await activate([{ key, versionId: 'a', contained: false }]);
                expect(await readGaps(internal.id)).toEqual([]);
                for (let period = 0; period < 2; period++) {
                    const since = await activate([{ key, versionId: 'b', contained: false }]);
                    rollbackGaps.push({ reason: 'rollback', since });
                    expect(await readGaps(internal.id)).toEqual(rollbackGaps);
                    if (period === 0) {
                        await activate();
                        await activate([{ key, versionId: 'b', contained: false }]);
                        expect(await readGaps(internal.id)).toEqual(rollbackGaps);
                    }
                    rollbackGaps[period]!.until = await activate([{ key, versionId: 'b', contained: true }]);
                    expect(await readGaps(internal.id)).toEqual(rollbackGaps);
                }
                expect(await readGaps(sibling.id)).toEqual([]);
            } else if (rollback) {
                const { recordHostedVersionEvidenceGapInTx } = await import('./deploymentVersionService');
                for (const gap of rollbackGaps) {
                    vi.setSystemTime(gap.until!);
                    await inTx(tx => recordHostedVersionEvidenceGapInTx(tx, f.environmentId, gap));
                }
            }
            const earlierB = versions.get('b')![0]!;
            if (early) {
                const list = async (includeCountedDetails = true) => {
                    const bound = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, {
                        serverId, projectSourceId: f.sourceId, ...(includeCountedDetails ? { includeCountedDetails: true } : {}),
                    });
                    const response = await app.inject({ method: 'POST', url: bound.path, headers, payload: bound.body as object });
                    expect(response.statusCode, response.body).toBe(200);
                    return DeploymentVersionListResultV1Schema.parse(response.json()).items.find(row => row.mayChange && row.key === key);
                };
                if (mode === 'read running without private content') {
                    const running = await list();
                    expect(running).toMatchObject({ countedPlan: { decision: 'manual', comparison: {
                        testId: earlierB.testId, round: 1, allocationRevision: 2, goal: startRequest.counted.comparison.goal,
                    } } });
                    if (!running?.mayChange || !running.serving) throw new Error('Expected the readable running row');
                    expect(running.content).toBeNull();
                    expect(projectDeploymentVersionReadRow(running, running.serving, null).environment.test?.reading)
                        .toEqual({ state: 'live', measures: { goal: { kind: 'rate', title: 'purchase' } }, comparison: running.countedPlan?.comparison });
                    expect(await list(false)).not.toHaveProperty('countedPlan');
                    return;
                }
                const running = emptyPeriod ? await list() : undefined;
                const cutoff = running?.mayChange && running.countedPlan
                    ? running.countedPlan.comparison.enrollmentStartsAt : enrollmentEndsAt - 1;
                vi.setSystemTime(cutoff);
                const reads: number[] = [];
                onAnalyticsRead = async (_signal, request) => {
                    reads.push(Number(request.searchParams.get('param_until')));
                    if (mode === 'stop with store away') return new Response('', { status: 503 });
                    return new Response([...versions.keys()].map(version => {
                        const assigned = writes.flat().filter(row => row.at < cutoff
                            && JSON.parse(row.version_context ?? '[]')[0]?.version === version).length;
                        return JSON.stringify({ at: 0, version, assigned, displayed: 0, couldntShow: 0, waiting: 0,
                            n0: assigned, sum0: 0, sq0: 0, missing0: 0 });
                    }).join('\n'));
                };
                const keep = mode === 'keep early';
                const leaf = keep ? 'keep' : mode === 'turn off early' ? 'turn-off' : 'stop';
                const ended = await write(leaf, { expectedRevision: 2, ...(keep ? { versionId: 'b' } : {}) });
                expect(ended.statusCode, ended.body).toBe(200);
                expect(ended.json()).toMatchObject({ revision: 3 });
                const first = await list();
                expect(first).toMatchObject({ serving: { test: { state: keep ? 'kept' : 'stopped' } } });
                expect(first).not.toHaveProperty('countedPlan');
                if (mode === 'stop with store away' || mode === 'stop with writes pending') {
                    expect(first).not.toHaveProperty('countedResults');
                } else {
                    expect(first).toMatchObject({ countedResults: [{ choice: { kind: 'record' },
                        mainGoal: startRequest.counted.comparison.goal,
                        result: { round: 1, allocationRevision: 2, versions: [{ assigned: emptyPeriod ? 0 : 1 }, { assigned: emptyPeriod ? 0 : 1 }] },
                    }] });
                    expect(first?.mayChange && first.countedResults).toHaveLength(1);
                    const round = first?.mayChange && first.countedResults?.[0];
                    expect(round).not.toHaveProperty('interruptedPeriod');
                    if (emptyPeriod) expect(round).not.toHaveProperty('operands');
                    else expect(round).toMatchObject({ operands: { evidenceEndsAt: cutoff } });
                    const legacy = await list(false);
                    expect(legacy?.mayChange && legacy.countedResults?.[0]).not.toHaveProperty('operands');
                }
                expect(reads).toEqual(emptyPeriod || mode === 'stop with writes pending' ? [] : [cutoff]);
                expect((await revisit(earlierB)).json().versions[0])
                    .toMatchObject({ versionId: keep ? 'b' : 'a' });
                vi.setSystemTime(evidenceEndsAt + 1);
                await pass();
                expect(await claim('ended-before-close')).toBeNull();
                const reopened = await list();
                expect(reopened).toMatchObject({ revision: 3, serving: first?.mayChange && first.serving });
                expect(reopened?.mayChange && reopened.countedResults).toEqual(first?.mayChange && first.countedResults);
                return;
            }
            if (reweights) {
                vi.setSystemTime(enrollmentEndsAt - 1);
                const comparisonReads: Array<{ allocationRevision: number; cutoff: number }> = [];
                onAnalyticsRead = async (_signal, request) => {
                    const allocationRevision = Number(request.searchParams.get('param_comparison2'));
                    const cutoff = Number(request.searchParams.get('param_until'));
                    comparisonReads.push({ allocationRevision, cutoff });
                    return new Response([...versions.keys()].map(version => {
                        const assignedRows = writes.flat().filter(row => {
                            const [context] = JSON.parse(row.version_context ?? '[]');
                            return row.at < cutoff && context?.allocationRevision === allocationRevision
                                && context.version === version && context.outcome === 'assigned';
                        });
                        return JSON.stringify({ at: 0, version, assigned: assignedRows.length, displayed: 0,
                            couldntShow: 0, waiting: 0, n0: assignedRows.length, sum0: 0, sq0: 0, missing0: 0 });
                    }).join('\n'));
                };
                const newShares = [{ versionId: 'a', percent: 80 }, { versionId: 'b', percent: 20 }];
                const changed = await write('start', { ...startRequest, expectedRevision: 2, shares: newShares,
                    newVisitorsUntilMs: enrollmentEndsAt + 30_000, resultOnMs: closeAt,
                    counted: { ...startRequest.counted, comparison: { ...startRequest.counted.comparison,
                        versions: startRequest.counted.comparison.versions.map(row => ({ ...row, share: row.version === 'a' ? 8000 : 2000 })),
                    } },
                });
                expect(changed.statusCode, changed.body).toBe(200);
                for (const pin of enrolledVisitors) {
                    const result = (await revisit(pin)).json().versions[0];
                    expect(result).toMatchObject({ versionId: pin.versionId, retainedPin: { allocationRevision: 2, untilMs: closeAt } });
                    expect(result).not.toHaveProperty('assignment');
                }
                const oldServing = DeploymentVersionServingV1Schema.parse(internal.serving);
                const nextTest = { ...oldServing.test!, round: 2, allocationRevision: 3,
                    newVisitorsUntilMs: enrollmentEndsAt + 30_000, resultOnMs: closeAt };
                const withShares = (shares: typeof newShares) => ({
                    key, revision: 3, serving: { ...oldServing, test: { ...nextTest, shares } },
                });
                const eligible = Array.from({ length: 128 }, (_, index) => `fresh-${index}`).find(visitorId => {
                    const visitor = { path: '/', consent: 'allowed' as const, visitorId, pins: [] };
                    return decideDeploymentVersionV1(withShares(startRequest.shares), visitor, Date.now())?.versionId === 'b'
                        && decideDeploymentVersionV1(withShares(newShares), visitor, Date.now())?.versionId === 'a';
                });
                if (!eligible) throw new Error('Expected a new visitor whose decision differs between the share splits');
                const fresh = (await answer(eligible)).json().versions[0];
                expect(fresh).toMatchObject({ versionId: 'a', assignment: { round: 2, allocationRevision: 3 } });
                const { testId, round, allocationRevision, visitorId } = fresh.assignment;
                const newCapture = await app.inject({ method: 'POST', url: `${endpoint}?key=${f.key}`, headers: captureHeaders,
                    payload: { events: [{ name: '$version', id: 'fresh-visitor', actorId: fresh.assignment.visitorId,
                        versionContext: [{ testId, round, allocationRevision, visitorId, version: fresh.versionId, kind: 'test', outcome: 'assigned' }],
                    }] },
                });
                expect(newCapture.statusCode, newCapture.body).toBe(200);
                vi.setSystemTime(evidenceEndsAt);
                expect((await revisit(earlierB)).json().versions[0]).toMatchObject({
                    versionId: 'b', retainedPin: { untilMs: closeAt },
                });
                await pass();
                expect(await claim('superseded-close')).toBeNull();
                vi.setSystemTime(closeAt);
                await pass();
                const final = await claim('replacement-close');
                if (final?.jobKind !== 'deployment_version_effect') throw new Error('Expected the replacement close');
                expect(final.target).toMatchObject({ allocationRevision: 3, intent: { resultOnMs: closeAt } });
                expect(await startCloudAutomationRun({ workerId: 'replacement-close', runId: final.runId, attempt: final.attempt })).toBe(true);
                const { createHostedDeploymentVersionCloser } = await import('./deploymentVersionCloseService');
                await createHostedDeploymentVersionCloser(process.env)(final, { workerId: 'replacement-close', signal: new AbortController().signal });
                expect(await claim('extra-close')).toBeNull();
                const reopened = await app.inject({ method: 'POST', url: '/v1/deployments/versions/list',
                    headers, payload: { serverId, projectSourceId: f.sourceId } });
                expect(reopened.statusCode, reopened.body).toBe(200);
                const item = reopened.json().items.find((value: { key?: string }) => value.key === key);
                expect(item.countedResults).toMatchObject([
                    { choice: { kind: 'record' }, interruptedPeriod: { fromMs: expect.any(Number), toMs: enrollmentEndsAt - 1 },
                        result: { round: 1, allocationRevision: 2,
                        versions: [{ assigned: 5 }, { assigned: 5 }] } },
                    { choice: { kind: 'ask' }, mainGoal: startRequest.counted.comparison.goal, result: { round: 2, allocationRevision: 3,
                        versions: [{ assigned: 1 }, { assigned: 0 }] } },
                ]);
                expect(comparisonReads).toEqual([
                    { allocationRevision: 2, cutoff: enrollmentEndsAt - 1 },
                    { allocationRevision: 3, cutoff: closeAt },
                ]);
                expect((await revisit(earlierB)).json().versions[0])
                    .toMatchObject({ versionId: 'a' });
                return;
            }
            if (pauses) {
                vi.setSystemTime(enrollmentEndsAt - 1);
                const setPause = (expectedRevision: number, enrollmentPaused: boolean) => {
                    const bound = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_PAUSE_ACTION_ID_V1,
                        { serverId, environmentId: f.environmentId, key, expectedRevision, enrollmentPaused });
                    return app.inject({ method: 'POST', url: bound.path, headers, payload: bound.body as object });
                };
                const firstPause = await setPause(2, true);
                expect(firstPause.statusCode, firstPause.body).toBe(200);
                expect(firstPause.json()).toMatchObject({ environmentId: f.environmentId, key, revision: 3 });

                // The same old answer request and pin work across a publication revision change.
                const fresh = async () => {
                    const response = await answer('new-visitor');
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.headers['cache-control']).toBe('private, no-store');
                    return response.json().versions[0];
                };
                const unassigned = await fresh();
                expect(unassigned).toMatchObject({ versionId: 'a', revision: 3 });
                expect(unassigned).not.toHaveProperty('assignment');
                expect((await revisit(earlierB)).json().versions[0])
                    .toMatchObject({ versionId: 'b', revision: 3, assignment: earlierB });
                const stale = await setPause(2, false);
                expect(stale.statusCode, stale.body).toBe(409);

                const resumed = await setPause(3, false);
                expect(resumed.statusCode, resumed.body).toBe(200);
                expect(await fresh()).toHaveProperty('assignment');
                vi.setSystemTime(enrollmentEndsAt);
                const late = await setPause(4, true);
                expect(late.statusCode, late.body).toBe(200);
                const resumedLate = await setPause(5, false);
                expect(resumedLate.statusCode, resumedLate.body).toBe(200);
                expect(await fresh()).not.toHaveProperty('assignment');
                // Leave this test paused through the actual scheduled close.
                const pausedForClose = await setPause(6, true);
                expect(pausedForClose.statusCode, pausedForClose.body).toBe(200);
                const history = await app.inject({ method: 'POST',
                    url: `/v1/deployments/environments/${f.environmentId}/versions/history`, headers, payload: { serverId, key } });
                expect(history.statusCode, history.body).toBe(200);
                expect(history.json().items.slice(0, 5).map((item: { kind: string }) => item.kind))
                    .toEqual(['paused', 'resumed', 'paused', 'resumed', 'paused']);
                const paused = await app.inject({ method: 'POST', url: '/v1/deployments/versions/list',
                    headers, payload: { serverId, projectSourceId: f.sourceId } });
                expect(paused.statusCode, paused.body).toBe(200);
                const { enrollmentPaused: _removed, ...legacyTestShape } = DeploymentVersionTestV1Schema.shape;
                const legacyServing = DeploymentVersionServingV1Schema.extend({
                    test: z.strictObject(legacyTestShape).nullable(),
                });
                expect(legacyServing.safeParse(internal.serving).success).toBe(true);
                const pausedRow = paused.json().items.find((item: { key?: string }) => item.key === key);
                expect(legacyServing.safeParse(pausedRow?.serving).success).toBe(false);
                expect(pausedRow).toEqual(expect.objectContaining({ key, revision: 7,
                    serving: expect.objectContaining({ test: expect.objectContaining({
                        enrollmentPaused: true, newVisitorsUntilMs: enrollmentEndsAt, resultOnMs: evidenceEndsAt,
                        allocationRevision: 2, shares: startRequest.shares,
                    }) }) }));
            }
            vi.setSystemTime(enrollmentEndsAt);
            expect(await pass()).toMatchObject({ failed: false, progressed: false });
            expect(await claim('enrollment')).toBeNull();
            expect((await answer('new-visitor')).json().versions[0]).toMatchObject({ versionId: 'a' });
            expect((await answer('new-visitor')).json().versions[0]).not.toHaveProperty('assignment');
            expect((await revisit(earlierB)).json().versions[0]).toMatchObject({ versionId: 'b' });

            if (moved) {
                vi.setSystemTime(evidenceEndsAt);
                expect(await pass()).toMatchObject({ failed: false, progressed: false });
                expect(await claim('original-date')).toBeNull();
            }
            vi.setSystemTime(closeAt);
            expect(await pass()).toMatchObject({ failed: false, progressed: true });
            const deserted = await claim('counted-before-restart');
            if (deserted?.jobKind !== 'deployment_version_effect') throw new Error('Expected the result-date close');
            expect(deserted.requesterAccountId).toBe(f.ownerId);
            expect(await startCloudAutomationRun({ workerId: 'counted-before-restart', runId: deserted.runId,
                attempt: deserted.attempt })).toBe(true);
            if (changesDraft) {
                const draft = await write('save', { expectedRevision: 2,
                    draft: { title: 'Edited privately', sentence: '', choices: [] } });
                expect(draft.statusCode, draft.body).toBe(200);
                expect(draft.json()).toMatchObject({ revision: runningRevision });
                const reference = await db.deploymentVersion.findUniqueOrThrow({ where: {
                    environmentId_key: { environmentId: f.environmentId, key },
                }, select: { contentArtifactId: true, contentHeaderVersion: true, contentBodyVersion: true } });
                updatedDraftContent = { artifactId: reference.contentArtifactId!, headerVersion: reference.contentHeaderVersion!,
                    bodyVersion: reference.contentBodyVersion! };
            }
            const { createHostedDeploymentVersionCloser } = await import('./deploymentVersionCloseService');
            const runWhere = { id: deserted.runId };
            const versionWhere = { environmentId_key: { environmentId: f.environmentId, key } };
            const readItem = async () => {
                const response = await app.inject({ method: 'POST', url: '/v1/deployments/versions/list',
                    headers, payload: { serverId, projectSourceId: f.sourceId } });
                expect(response.statusCode, response.body).toBe(200);
                const item = DeploymentVersionListResultV1Schema.parse(response.json()).items.find(value => value.mayChange && value.key === key);
                if (!item?.mayChange) throw new Error('Expected the readable counted version');
                return item;
            };
            const readFromStore = async () => {
                if (mode === 'stop during the read' || mode === 'stop during the retry') {
                    const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementationOnce(ms => {
                        expect(ms).toBe(30_000);
                        const controller = new AbortController();
                        setImmediate(() => controller.abort());
                        return controller.signal;
                    });
                    try {
                        const stopped = await write('stop', { expectedRevision: runningRevision });
                        expect(stopped.statusCode, stopped.body).toBe(200);
                        expect(deadline).toHaveBeenCalled();
                    } finally {
                        deadline.mockRestore();
                    }
                }
                const data = writes.flat();
                const context = (row: Row): { version: string; outcome?: string } => JSON.parse(row.version_context!)[0];
                const groups = [...versions.keys()].map(version => {
                    const rows = data.filter(row => context(row).version === version);
                    const assigned = rows.filter(row => context(row).outcome === 'assigned').length;
                    const displayed = autoKeep ? rows.filter(row => context(row).outcome === 'shown').length : assigned;
                    const goals = rows.filter(row => row.name === 'purchase').length;
                    return JSON.stringify({ at: Math.floor(rows[0]!.at / 86_400_000) * 86_400_000, version,
                        assigned, displayed, couldntShow: 0, waiting: 0, n0: assigned, sum0: goals, sq0: goals, missing0: 0 });
                });
                return new Response(groups.join('\n'));
            };
            if (extendedWinner || exactWinner || missingPageEvent) {
                if (!missingPageEvent) onAnalyticsRead = readFromStore;
                await createHostedDeploymentVersionCloser(process.env)(deserted, {
                    workerId: 'counted-before-restart', signal: new AbortController().signal,
                });
            } else {
                if (retryClose || mode === 'refuse unconfigured reader') {
                    onAnalyticsRead = retryClose ? async () => new Response('', { status: 503 }) : readFromStore;
                    if (mode === 'refuse unconfigured reader') vi.stubEnv('HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL', undefined);
                    await createHostedDeploymentVersionCloser(process.env)(deserted, {
                        workerId: 'counted-before-restart', signal: new AbortController().signal,
                    });
                    const run = await db.automationRun.findUniqueOrThrow({ where: runWhere });
                    expect(await db.deploymentVersion.findUniqueOrThrow({ where: versionWhere })).toMatchObject({ countedResults: null });
                    if (!retryClose) {
                        const cause = 'hosted_analytics_not_configured';
                        expect(run).toMatchObject({ state: 'failed', errorCode: cause });
                        expect(await readItem()).toMatchObject({ countedCloseUnavailable: true, countedCloseRefusal: cause });
                        expect(await claim('after-refusal')).toBeNull();
                        return;
                    }
                    expect(run).toMatchObject({ state: 'queued', errorCode: 'analytics_store_unavailable', attempt: deserted.attempt });
                    expect(await readItem()).toMatchObject({ countedClosePending: true, countedCloseRefusal: 'analytics_store_unavailable' });
                    vi.setSystemTime(run.dueAt.getTime() - 1);
                    expect(await claim('before-retry')).toBeNull();
                    if (mode === 'stop before the retry') {
                        const stopped = await write('stop', { expectedRevision: runningRevision });
                        expect(stopped.statusCode, stopped.body).toBe(200);
                    }
                    vi.setSystemTime(run.dueAt);
                } else {
                    vi.setSystemTime(deserted.leaseExpiresAt.getTime() + 1);
                    await pass();
                }
                onAnalyticsRead = readFromStore;
                const { startGrowthWorker } = await import('../workers/growthWorker');
                const restarted = startGrowthWorker();
                try {
                    await expect.poll(() => db.automationRun.findUnique({ where: { id: deserted.runId },
                        select: { state: true, attempt: true, accountId: true } }), { timeout: 5000 }).toEqual({
                        state: 'succeeded', attempt: deserted.attempt + 1, accountId: f.ownerId,
                    });
                } finally {
                    await restarted.stop();
                }
            }
            expect(await claim('counted-after-result')).toBeNull();

            const reopened = await app.inject({ method: 'POST', url: '/v1/deployments/versions/list',
                headers, payload: { serverId, projectSourceId: f.sourceId } });
            expect(reopened.statusCode, reopened.body).toBe(200);
            const item = reopened.json().items.find((value: { key?: string }) => value.key === key);
            expect(item.revision).toBe(runningRevision + 1);
            const expectedContent = content ?? updatedDraftContent;
            if (expectedContent) expect(item.content).toMatchObject(expectedContent);
            expect(reopened.body).not.toContain(title);
            expect(reopened.body).not.toContain(pageAddress);
            if (mode === 'stop during the read' || mode === 'stop before the retry' || mode === 'stop during the retry') {
                expect(item.serving.test.state).toBe('stopped');
                expect(item.countedResults).toBeUndefined();
                const stored = await db.deploymentVersion.findUniqueOrThrow({ where: versionWhere });
                expect(stored.countedResults).toBeNull();
                expect(await db.deploymentVersionHistory.count({ where: { versionId: stored.id, kind: 'kept' } })).toBe(0);
                expect((await revisit(earlierB)).json().versions[0]).toMatchObject({ versionId: 'a' });
            } else {
                expect(item.countedResults).toMatchObject([{ choice: keepsWinner ? { kind: 'keep', versionId: 'b' } : autoKeep ? { kind: 'record' } : { kind: 'ask' }, result: {
                    round: 1, allocationRevision: 2, case: content || rollback || missingPageEvent ? 'missing-evidence' : autoKeep ? 'one-winner' : 'too-few',
                    versions: [{ version: 'a', assigned: visitorsPerVersion }, { version: 'b', assigned: visitorsPerVersion }],
                } }]);
                if (missingPageEvent) {
                    expect(item.countedResults[0].result).toMatchObject({ keepVersion: null,
                        goals: [{ versions: [{ version: 'a', n: visitorsPerVersion - 1, value: 1 / (visitorsPerVersion - 1), range: null }, { version: 'b', value: 1 }] }] });
                }
                if (content) expect(item.countedResults[0].result.gaps).toMatchObject([{ reason: 'monthly-allowance' }]);
                if (rollback) expect(item.countedResults[0].result).toMatchObject({ keepVersion: null, gaps: rollbackGaps });
                const artifacts = { where: { accountId: f.ownerId, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }) }, select: { id: true }, orderBy: { id: 'asc' as const } };
                const notices = await db.artifact.findMany(artifacts);
                expect(notices).toHaveLength(!autoKeep || asking ? 1 : 0);
                if (asking) {
                    const answers = await db.artifact.findMany({
                        where: { accountId: asking.accountId, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }) },
                        select: { id: true },
                    });
                    const updates = await Promise.all(answers.map(async ({ id }) => {
                        const read = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`,
                            headers: { authorization: `Bearer ${asking.token}` } });
                        expect(read.statusCode, read.body).toBe(200);
                        return AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(read.json().header));
                    }));
                    expect(updates).toMatchObject([{
                        type: 'update', source: { kind: 'host', topic: 'deployment_version_answer' },
                        page: { page: 'deployment_version_answer', deciderAccountId: f.ownerId, versionKey: key,
                            environment: { serverId, projectSourceId: f.sourceId, environmentId: asking.environmentId } },
                    }]);
                }
                if (!scopedWinner) {
                    expect(item.serving.rules[0]).toMatchObject(keepsWinner ? { off: false, versionId: 'b' } : { off: true, versionId: 'a' });
                }
                await createHostedDeploymentVersionCloser(process.env)(deserted, {
                    workerId: 'counted-before-restart', signal: new AbortController().signal,
                });
                const again = await app.inject({ method: 'POST', url: '/v1/deployments/versions/list',
                    headers, payload: { serverId, projectSourceId: f.sourceId } });
                expect(again.json()).toEqual(reopened.json());
                if (scopedWinner) {
                    const outside = await answer('outside', [], false);
                    expect(outside.statusCode, outside.body).toBe(200);
                    expect.soft(outside.json().versions[0]).toMatchObject({ versionId: 'a' });
                    expect.soft((await answer('desktop', [], true, 'computers')).json().versions[0]).toMatchObject({ versionId: 'a' });
                }
                if (retryClose) {
                    const stored = await db.deploymentVersion.findUniqueOrThrow({ where: versionWhere });
                    expect(stored.countedResults).toHaveLength(1);
                    expect(stored.countedResults).toMatchObject(item.countedResults);
                    expect(await db.deploymentVersionHistory.count({ where: { versionId: stored.id, kind: 'kept' } })).toBe(1);
                }
                expect(await db.artifact.findMany(artifacts)).toEqual(notices);
                if (asking) {
                    expect(await db.artifact.count({ where: { accountId: asking.accountId,
                        kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }) } })).toBe(1);
                    expect((await asking.ask()).json()).toEqual({ status: 'asked' });
                }
                expect((await revisit(earlierB)).json().versions[0])
                    .toMatchObject({ versionId: keepsWinner ? 'b' : 'a' });
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        {
            operation: 'webVitals',
            selection: { bucketMs: 86_400_000, path: '/pricing', limit: 1 },
            result: { rows: [{ at: 0, metric: 'LCP', path: '/pricing', deploymentId: 'blue', p75: 55, samples: 4 }], hasMore: false },
        },
        {
            operation: 'webVitals',
            selection: { bucketMs: 86_400_000, path: '/pricing', limit: 1, groupBy: 'page' },
            result: { rows: [{ at: 0, metric: 'LCP', path: '/pricing', deploymentId: null, p75: 55, samples: 4 }], hasMore: false },
        },
        ...(['mobile', 'desktop'] as const).map(device => ({
            operation: 'webVitals',
            selection: { bucketMs: 86_400_000, path: '/pricing', limit: 1, groupBy: 'page', device },
            result: { rows: [{ at: 0, metric: 'LCP', path: '/pricing', deploymentId: null,
                p75: device === 'mobile' ? 3800 : 400, samples: 1 }], hasMore: false },
        })),
        {
            operation: 'botTraffic',
            selection: { limit: 1 },
            result: { source: 'script', rows: [{ at: 0, family: 'gptbot', purpose: 'training', count: 2 }], hasMore: false },
        },
        {
            operation: 'referralChannels',
            selection: {},
            result: { rows: [{ channel: 'social_referrals', entries: 2 }] },
        },
    ])('serves $operation ($selection.groupBy) through the admitted hosted query', async ({ operation, selection, result }) => {
        await start();
        const owner = await fixture(false);
        const outsider = await fixture(false);
        expect((await query(owner)).statusCode).toBe(200);
        const read = (caller: Fixture, until: number) => app.inject({
            method: 'POST', url: '/v1/hosted/analytics/query', headers: { authorization: `Bearer ${caller.token}` },
            payload: { operation, input: { serverId, environmentId: owner.environmentId, since: 0, until, ...selection } },
        });
        const response = await read(owner, 86_400_000);
        expect(response.statusCode, response.body).toBe(200);
        expect(HostedAnalyticsQueryResultV1Schema.parse(response.json())).toEqual({ ok: true, result });
        expect(HostedAnalyticsQueryInputV1Schema.safeParse({
            operation, input: { serverId, environmentId: owner.environmentId, since: 0, until: 86_400_000, ...selection },
        }).success).toBe(true);
        expect((await read(outsider, 86_400_000)).statusCode).toBe(404);
        expect((await read(owner, 0)).json()).toMatchObject({ ok: false, code: 'invalid_analytics_query' });
        expect(await usage(owner)).toBeNull();
    });

    it('records only private-free hosted bot pageviews and charges the existing quota', async () => {
        await start();
        const owner = await fixture();
        const headers = { origin, 'user-agent': 'GPTBot/1.0 sample-agent' };
        const direct = await ingest(owner, headers, [{ id: 'direct', name: '$bot_visit', actorId }]);
        expect(direct.statusCode).toBe(400);
        expect(await usage(owner)).toBeNull();

        const visit = { id: 'bot-event', name: '$pageview', actorId, path: '/pricing?private=1',
            referrer: 'https://other.example.test/private', properties: { family: 'injected', count: 99 } };
        const result = await ingest(owner, headers, [visit, { id: 'click', name: 'click', actorId },
            { id: 'vital', name: '$web_vital', actorId, properties: { metric: 'LCP', value: 100 } }]);
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json()).toMatchObject({ accepted: 1 });
        expect(await usage(owner)).toMatchObject({ settled: 1, reserved: 0 });
        expect(writes.flat()).toMatchObject([{ name: '$bot_visit', path: null, referrer: null, actor_id: '',
            properties: { family: '"gptbot"', purpose: '"training"' } }]);
        expect(Object.keys((writes[0]![0]! as Row & { properties: object }).properties)).toEqual(['family', 'purpose']);
        expect(JSON.stringify(writes)).not.toContain(actorId);
        expect(JSON.stringify(writes)).not.toContain('sample-agent');

        expect((await ingest(owner, headers, [visit])).json()).toMatchObject({ accepted: 0 });
        const overflow = await ingest(owner, headers, ['two', 'three', 'four'].map(id => ({ ...visit, id })));
        expect(overflow.statusCode).toBe(429);
        expect(overflow.json()).toMatchObject({ code: 'hosted_analytics_events_limit' });
        expect(await usage(owner)).toMatchObject({ settled: 1, reserved: 0 });
    });

    it('keeps server events from HTTP clients with bot user agents', async () => {
        await start();
        const owner = await fixture();
        const result = await ingest(owner, { 'user-agent': 'example-bot/1.0' });
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json()).toMatchObject({ accepted: 1 });
        expect(writes.flat()).toMatchObject([{ name: 'purchase', actor_id: actorId }]);
    });

    it('serves the Product overview trends and initial breakdowns in one admitted HTTP request', async () => {
        await start();
        const owner = await fixture(false);
        const someoneElse = await fixture(false);
        expect((await ingest(owner)).statusCode).toBe(200);
        const until = Date.now() + 1;
        const readOverview = (viewer: Fixture) => app.inject({
            method: 'POST', url: '/v1/hosted/analytics/query', headers: { authorization: `Bearer ${viewer.token}` },
            payload: { operation: 'overview', input: {
                serverId, environmentId: owner.environmentId, since: until - 3_600_000, until, bucketMs: 60_000, limit: 6,
                includeVisitMetrics: true,
            } },
        });
        const { result: response, readSnapshots, writeTransactions } = await captureSqliteTransactionModes(
            'DeploymentEnvironment', () => readOverview(owner),
        );
        expect(response.statusCode, response.body).toBe(200);
        expect({ readSnapshots, writeTransactions }).toEqual({ readSnapshots: 1, writeTransactions: 0 });
        expect(response.json()).toMatchObject({ ok: true, result: {
            trend: { totalEvents: 1 },
            previous: { buckets: expect.any(Array) },
            pageviews: { buckets: expect.any(Array) },
            visitMetrics: { current: { visits: 1, bounces: 1 }, previous: { visits: 0, bounces: 0 } },
            breakdowns: Object.fromEntries(['browser', 'device', 'event', 'path', 'referrer', 'service'].map(
                name => [name, { rows: [], hasMore: false }],
            )),
        } });
        expect((await readOverview(someoneElse)).statusCode).toBe(404);
    });

    it.each(['Account purge', 'an existing Environment tombstone'] as const)(
        'erases only the retiring Source partition through %s after a delayed admitted insert settles',
        async retirement => {
            await start();
            registerDeploymentRoutes(app);
            const retiring = await fixture(false);
            const neighbor = await fixture(false);
            expect((await ingest(neighbor)).statusCode).toBe(200);
            let inserted!: () => void;
            let release!: () => void;
            const started = new Promise<void>(resolve => { inserted = resolve; });
            const held = new Promise<void>(resolve => { release = resolve; });
            onInsert = async () => { inserted(); await held; };
            const arriving = ingest(retiring);
            await started;
            try {
                // The request is still in transit and absent from ClickHouse's running queries.
                await db.simpleCache.updateMany({
                    where: { key: { startsWith: `hosted-analytics.inflight.v1:source:${retiring.sourceId}:` } },
                    data: { createdAt: new Date(0) },
                });
                if (retirement === 'an existing Environment tombstone') {
                    const environment = await db.deploymentEnvironment.update({
                        where: { id: retiring.environmentId }, data: { controllerMachineId: null },
                    });
                    const removal = await app.inject({
                        method: 'POST', url: `/v1/deployments/environments/${environment.id}/delete`,
                        headers: { authorization: `Bearer ${retiring.token}` },
                        payload: { serverId, environmentId: environment.id, expectedRevision: environment.revision,
                            requestKey: randomUUID(), teardownDeploymentIds: [] },
                    });
                    // The committed deletion answers as committed; its partition clear waits for the admitted insert.
                    expect(removal.statusCode, removal.body).toBe(200);
                    expect(removal.json()).toMatchObject({ ok: true, environmentId: environment.id });
                    await expect(db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environment.id } }))
                        .resolves.toMatchObject({ deletedAt: expect.any(Date) });
                }
                expect(await deleteAccountForErasure({ accountId: retiring.ownerId }))
                    .toMatchObject({ status: 'deleted', unconfirmedExternalSteps: ['hosted_analytics'] });
                await expect(db.account.findUnique({ where: { id: retiring.ownerId } })).resolves.toBeNull();
                await expect(db.deploymentEnvironment.findUnique({ where: { id: retiring.environmentId } })).resolves.toBeNull();
                await expect(db.account.findUnique({ where: { id: neighbor.ownerId } })).resolves.not.toBeNull();
            } finally {
                release();
                await arriving;
            }
            expect((await arriving).statusCode).toBe(200);
            await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
            expect(await db.account.findUnique({ where: { id: retiring.ownerId } })).toBeNull();
            expect([...rows.values()].filter(row => row.partition === `hosted:source:${retiring.sourceId}:${retiring.environmentId}`)).toHaveLength(0);
            expect([...rows.values()].filter(row => row.partition === `hosted:source:${neighbor.sourceId}:${neighbor.environmentId}`)).toHaveLength(1);
        },
    );

    it('recovers Account erasure after a transient failed ClickHouse insert has settled', async () => {
        await start();
        const retiring = await fixture(false);
        failInsert = true;
        expect((await ingest(retiring)).statusCode).toBe(503);
        expect(await deleteAccountForErasure({ accountId: retiring.ownerId }))
            .toMatchObject({ status: 'deleted', unconfirmedExternalSteps: ['hosted_analytics'] });
        expect(await db.account.findUnique({ where: { id: retiring.ownerId } })).toBeNull();
        failInsert = false;
        const writes = await db.simpleCache.findMany({
            where: { key: { startsWith: `hosted-analytics.inflight.v1:source:${retiring.sourceId}:` } },
        });
        expect(writes).toHaveLength(1);
        await db.simpleCache.update({ where: { key: writes[0]!.key }, data: { createdAt: new Date(0) } });
        await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
        expect(await db.simpleCache.findUnique({ where: { key: writes[0]!.key } })).not.toBeNull();
        terminalInsertIds.add(lastInsertId);
        await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
        expect(await db.simpleCache.findUnique({ where: { key: writes[0]!.key } })).toBeNull();
    });

    it('finishes erasure when a failed dispatch never reached ClickHouse', async () => {
        await start();
        const retiring = await fixture(false);
        failInsert = true;
        expect((await ingest(retiring)).statusCode).toBe(503);
        expect(await deleteAccountForErasure({ accountId: retiring.ownerId }))
            .toMatchObject({ status: 'deleted', unconfirmedExternalSteps: ['hosted_analytics'] });
        clickhouseNowSeconds += 61;
        await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
        expect(await db.simpleCache.count({
            where: { key: { startsWith: `hosted-analytics.inflight.v1:source:${retiring.sourceId}:` } },
        })).toBe(0);
    });

    it('can finish erasure after the provider write window closes without allowing a late write', async () => {
        await start();
        const retiring = await fixture(false);
        let started!: () => void;
        let release!: () => void;
        const dispatched = new Promise<void>(resolve => { started = resolve; });
        const inTransit = new Promise<void>(resolve => { release = resolve; });
        onInsert = async () => { started(); await inTransit; };
        const inserting = ingest(retiring);
        await dispatched;
        try {
            clickhouseNowSeconds += 61;
            runningInsertIds.add(lastInsertId);
            expect(await deleteAccountForErasure({ accountId: retiring.ownerId }))
                .toMatchObject({ status: 'deleted', unconfirmedExternalSteps: ['hosted_analytics'] });
            runningInsertIds.delete(lastInsertId);
            await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
            expect(await db.account.findUnique({ where: { id: retiring.ownerId } })).toBeNull();
        } finally {
            release();
            await inserting;
        }
        expect((await inserting).statusCode).toBe(503);
        expect(rows.size).toBe(0);
        expect(await db.simpleCache.count({
            where: { key: { startsWith: `hosted-analytics.inflight.v1:source:${retiring.sourceId}:` } },
        })).toBe(0);
    });

    it.each(['retained-test-salt', ''])('reports unfinished Account analytics erasure without a ClickHouse URL (salt: %j)', async salt => {
        await start();
        const retiring = await fixture(false);
        expect((await ingest(retiring)).statusCode).toBe(200);
        vi.stubEnv('HAPPIER_ANALYTICS_VISITOR_SALT_SECRET', salt);
        vi.stubEnv('HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL', '');
        const marker = () => db.simpleCache.findUnique({
            where: { key: `hosted-analytics.environment-erasure.v1:${retiring.environmentId}` },
        });

        expect(await deleteAccountForErasure({ accountId: retiring.ownerId }))
            .toMatchObject({ status: 'deleted', unconfirmedExternalSteps: ['hosted_analytics'] });
        expect(await db.account.findUnique({ where: { id: retiring.ownerId } })).toBeNull();
        await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
        expect(await marker()).not.toBeNull();
        expect(rows.size).toBe(1);

        vi.stubEnv('HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL', env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL);
        await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
        expect(await marker()).toBeNull();
        expect(rows.size).toBe(0);
    });

    it('leaves nothing pending for Events that a collector computer keeps on a Home without Analytics', async () => {
        await start();
        const collected = await fixture(false);
        const machine = await db.machine.findFirstOrThrow({ where: { accountId: collected.ownerId } });
        const environment = await db.deploymentEnvironment.update({ where: { id: collected.environmentId }, data: {
            controllerMachineId: null, telemetryMachineId: machine.id,
        } });
        vi.stubEnv('HAPPIER_ANALYTICS_VISITOR_SALT_SECRET', '');
        vi.stubEnv('HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL', '');

        expect(await inTx(tx => deleteDeploymentEnvironmentInTx(tx, collected.ownerId, {
            serverId, environmentId: collected.environmentId, expectedRevision: environment.revision,
            requestKey: randomUUID(), teardownDeploymentIds: [],
        }))).toMatchObject({ ok: true });
        expect(await db.simpleCache.findUnique({
            where: { key: `hosted-analytics.environment-erasure.v1:${collected.environmentId}` },
        })).toBeNull();
    });

    it('keeps the committed Environment partition until an aged admitted insert in transit settles', async () => {
        await start();
        registerDeploymentRoutes(app);
        const f = await fixture(false);
        const environment = await db.deploymentEnvironment.update({
            where: { id: f.environmentId }, data: { controllerMachineId: null },
        });
        const payload = {
            serverId, environmentId: f.environmentId, expectedRevision: environment.revision,
            requestKey: randomUUID(), teardownDeploymentIds: [],
        };
        const remove = () => app.inject({ method: 'POST', url: `/v1/deployments/environments/${f.environmentId}/delete`,
            headers: { authorization: `Bearer ${f.token}` }, payload });
        let started!: () => void;
        let release!: () => void;
        const dispatched = new Promise<void>(resolve => { started = resolve; });
        const inTransit = new Promise<void>(resolve => { release = resolve; });
        onInsert = async () => { started(); await inTransit; };
        const inserting = ingest(f);
        await dispatched;
        try {
            await db.simpleCache.updateMany({
                where: { key: { startsWith: `hosted-analytics.inflight.v1:source:${f.sourceId}:` } },
                data: { createdAt: new Date(0) },
            });
            vi.stubEnv('HAPPIER_ANALYTICS_VISITOR_SALT_SECRET', '');
            vi.stubEnv('HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL', '');
            expect((await remove()).statusCode).toBe(200);
            expect((await ingest(f)).statusCode).toBe(401);
            expect(await db.simpleCache.findUnique({
                where: { key: `hosted-analytics.environment-erasure.v1:${f.environmentId}` },
            })).not.toBeNull();
        } finally {
            release();
            await inserting;
        }
        expect((await inserting).statusCode).toBe(200);
        vi.stubEnv('HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL', env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL);
        await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
        expect(rows.size).toBe(0);
    });

    it('does not clear ClickHouse when Environment deletion rolls back', async () => {
        await start();
        const f = await fixture(false);
        expect((await ingest(f)).statusCode).toBe(200);
        await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: { controllerMachineId: null } });
        const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environmentId } });
        await expect(inTx(async tx => {
            const result = await deleteDeploymentEnvironmentInTx(tx, f.ownerId, {
                serverId, environmentId: f.environmentId, expectedRevision: environment.revision,
                requestKey: randomUUID(), teardownDeploymentIds: [],
            });
            expect(result.ok).toBe(true);
            throw new Error('rollback after Environment deletion');
        })).rejects.toThrow('rollback after Environment deletion');
        expect((await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environmentId } })).deletedAt).toBeNull();
        expect([...rows.values()].filter(row => row.partition === `hosted:source:${f.sourceId}:${f.environmentId}`)).toHaveLength(1);
    });

    it('answers a committed Environment deletion while the retention sweep clears only its partition', async () => {
        await start();
        registerDeploymentRoutes(app);
        const removed = await fixture(false);
        const neighbor = await fixture(false, removed.ownerId);
        expect((await ingest(removed)).statusCode).toBe(200);
        expect((await ingest(neighbor)).statusCode).toBe(200);
        await db.deploymentEnvironment.update({ where: { id: removed.environmentId }, data: { controllerMachineId: null } });
        const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: removed.environmentId } });
        const body = {
            serverId, environmentId: removed.environmentId, expectedRevision: environment.revision,
            requestKey: randomUUID(), teardownDeploymentIds: [],
        };
        const sendDelete = () => app.inject({ method: 'POST', url: `/v1/deployments/environments/${removed.environmentId}/delete`,
            headers: { authorization: `Bearer ${removed.token}` }, payload: body });
        failClear = true;
        const pending = await sendDelete();
        expect(pending.statusCode, pending.body).toBe(200);
        expect(pending.json()).toMatchObject({ ok: true, environmentId: removed.environmentId });
        expect((await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: removed.environmentId } })).deletedAt).not.toBeNull();
        expect([...rows.values()].filter(row => row.partition === `hosted:source:${removed.sourceId}:${removed.environmentId}`)).toHaveLength(1);
        vi.stubEnv('HAPPIER_ANALYTICS_VISITOR_SALT_SECRET', '');
        vi.stubEnv('HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL', '');
        await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
        expect(await db.simpleCache.findUnique({
            where: { key: `hosted-analytics.environment-erasure.v1:${removed.environmentId}` },
        })).not.toBeNull();
        vi.stubEnv('HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL', env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL);
        failClear = false;
        let deadline: AbortController;
        const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
            deadline = new AbortController();
            return deadline.signal;
        });
        onClear = signal => new Response(new ReadableStream({
            start(controller) {
                signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
            },
            pull() { deadline.abort(new DOMException('Timed out', 'TimeoutError')); },
        }));
        try {
            const stalled = await sendDelete();
            expect(stalled.statusCode, stalled.body).toBe(200);
            expect(stalled.json()).toMatchObject({ ok: true, environmentId: removed.environmentId });
            expect([...rows.values()].filter(row => row.partition === `hosted:source:${removed.sourceId}:${removed.environmentId}`)).toHaveLength(1);
        } finally {
            timeout.mockRestore();
            onClear = undefined;
        }
        await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
        expect([...rows.values()].filter(row => row.partition === `hosted:source:${removed.sourceId}:${removed.environmentId}`)).toHaveLength(0);
        expect([...rows.values()].filter(row => row.partition === `hosted:source:${neighbor.sourceId}:${neighbor.environmentId}`)).toHaveLength(1);
    });

    it('answers a committed empty-history teardown while the retention sweep clears its partition', async () => {
        await start();
        registerDeploymentRoutes(app);
        const f = await fixture(false);
        expect((await ingest(f)).statusCode).toBe(200);
        const saved = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environmentId } });
        const link = await db.deploymentTargetLink.create({ data: {
            environmentId: f.environmentId, createdByAccountId: f.ownerId,
            contentArtifactId: saved.contentArtifactId, contentHeaderVersion: saved.contentHeaderVersion,
            contentBodyVersion: saved.contentBodyVersion, role: 'runtime', sourceKind: 'plugin',
            pluginId: 'fixture', contributionLocalId: 'fixture', targetKind: 'service', state: 'configured',
        } });
        await db.deploymentEnvironment.update({ where: { id: f.environmentId },
            data: { controllerMachineId: null, runtimeTargetLinkId: link.id } });
        const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environmentId } });
        const body = { serverId, environmentId: f.environmentId, expectedRevision: environment.revision,
            targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: randomUUID(),
            reason: 'manual', removeEnvironment: true, nothingDeployed: true, volumes: [] };
        const send = () => app.inject({ method: 'POST', url: `/v1/deployments/environments/${f.environmentId}/teardown`,
            headers: { authorization: `Bearer ${f.token}` }, payload: body });
        failClear = true;
        const pending = await send();
        expect(pending.statusCode, pending.body).toBe(200);
        expect(pending.json()).toMatchObject({ ok: true, nothingDeployed: true, environmentRemoved: true });
        expect((await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environmentId } })).deletedAt).not.toBeNull();
        expect([...rows.values()].filter(row => row.partition === `hosted:source:${f.sourceId}:${f.environmentId}`)).toHaveLength(1);
        failClear = false;
        await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
        expect([...rows.values()].filter(row => row.partition === `hosted:source:${f.sourceId}:${f.environmentId}`)).toHaveLength(0);
    });

    it('answers a committed controller teardown receipt while the retention sweep clears its partition', async () => {
        await start();
        registerDeploymentRoutes(app);
        const f = await fixture(false);
        expect((await ingest(f)).statusCode).toBe(200);
        const keys = installationKeyPairFixture();
        const saved = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environmentId } });
        const machine = await db.machine.update({ where: { id: saved.controllerMachineId! },
            data: { installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) } });
        const reference = { contentArtifactId: saved.contentArtifactId, contentHeaderVersion: saved.contentHeaderVersion,
            contentBodyVersion: saved.contentBodyVersion };
        const link = await db.deploymentTargetLink.create({ data: { ...reference, environmentId: f.environmentId,
            createdByAccountId: f.ownerId, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'configured',
            machines: { create: [{ machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' }] } } });
        await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: { runtimeTargetLinkId: link.id } });
        // Admission records an empty transfer list when the removed Environment has only its runtime link.
        const receipt = await db.deployment.create({ data: { ...reference, environmentId: f.environmentId, targetLinkId: link.id,
            state: 'running', operation: 'teardown', requestKey: randomUUID(), actionOperationId: randomUUID(),
            requestedByAccountId: f.ownerId, startedAt: new Date(), teardownProof: { removeEnvironment: true, transferredLinkIds: [] },
            ...deploymentAcceptedExecutionColumns(createDeploymentAcceptedExecution({
                controller: { machineId: machine.id, installationId: machine.installationId! } })) } });
        const body: Omit<DeploymentTransitionInputV1, 'proof'> = { serverId, environmentId: f.environmentId,
            deploymentId: receipt.id, expectedRevision: receipt.revision, actionOperationId: receipt.actionOperationId,
            machineId: machine.id, installationId: machine.installationId!, kind: 'settle', state: 'succeeded',
            teardownProof: { targetLinkRevision: link.revision, machines: [{ machineId: machine.id, installationId: machine.installationId! }],
                workloadAbsent: true, retainedProviderResource: false, removeEnvironment: true,
                steps: ['admit', 'settleDeploy', 'removeTarget', 'removeDomain', 'removeRelease', 'withdrawBindings', 'verify'] } };
        const proof = signMachineInstallationProof({ payload: { version: 1, machineId: machine.id, installationId: machine.installationId!,
            accountId: f.ownerId, deploymentTransition: { serverId, environmentId: f.environmentId, deploymentId: receipt.id,
                actionOperationId: receipt.actionOperationId, expectedRevision: receipt.revision,
                requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body) } }, privateKey: keys.secretKey });
        const send = () => app.inject({ method: 'POST',
            url: `/v1/deployments/environments/${f.environmentId}/deployments/${receipt.id}/transitions`,
            headers: { authorization: `Bearer ${f.token}` }, payload: { ...body, proof } });
        failClear = true;
        const committed = await send();
        expect(committed.statusCode, committed.body).toBe(200);
        expect(committed.json()).toMatchObject({ ok: true, state: 'succeeded', environmentRemoved: true });
        expect((await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environmentId } })).deletedAt).not.toBeNull();
        expect([...rows.values()].filter(row => row.partition === `hosted:source:${f.sourceId}:${f.environmentId}`)).toHaveLength(1);
        failClear = false;
        await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
        expect([...rows.values()].filter(row => row.partition === `hosted:source:${f.sourceId}:${f.environmentId}`)).toHaveLength(0);
    });

    it('uses the dedicated visitor salt for Cloud analytics and refuses Cloud ingest without it', async () => {
        await start();
        const f = await fixture();
        const cloud = { ...process.env, HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev',
            HANDY_MASTER_SECRET: 'separate-fake-master', HAPPIER_ANALYTICS_VISITOR_SALT_SECRET: '' };
        const request = { key: f.key, origin, ip: '192.0.2.1', userAgent: 'test-browser',
            body: { events: [{ name: 'pageview' }] }, privacyOptOut: false };
        expect((await createHostedAnalyticsService(cloud).ingestHostedAnalyticsEvents(request)).status).toBe(503);
        const analytics = { ...cloud, HAPPIER_ANALYTICS_VISITOR_SALT_SECRET: 'fake-analytics-salt' };
        for (const master of ['replica-one-master', 'replica-two-master']) {
            const service = createHostedAnalyticsService({ ...analytics, HANDY_MASTER_SECRET: master });
            expect((await service.ingestHostedAnalyticsEvents(request)).status).toBe(200);
        }
        expect(writes).toHaveLength(2);
        expect(writes[0][0].actor_id).toMatch(/^[a-f0-9]{64}$/u);
        expect(writes[0][0].actor_id).toBe(writes[1][0].actor_id);
    });

    it('accepts the first cross-origin batch emitted by the served browser script', async () => {
        await start();
        const environment = await fixture();
        const scriptPath = '/v1/hosted/analytics/script.js';
        const script = await app.inject({ method: 'GET', url: scriptPath });
        expect(script.statusCode).toBe(200);
        const location = new URL('/pricing', origin);
        const window: { happierAnalytics?: { flush(): Promise<void>; dispose(): void } } = {};
        const statuses: number[] = [];
        runInNewContext(script.body, {
            window, location, URL, URLSearchParams, AbortController, AbortSignal, setTimeout, clearTimeout,
            document: Object.assign(new EventTarget(), {
                visibilityState: 'visible',
                currentScript: {
                    src: `https://home.example.test${scriptPath}`,
                    getAttribute: (name: string) => name === 'data-key' ? environment.key : null,
                },
            }),
            fetch: async (target: string, init: RequestInit) => {
                const url = new URL(target);
                const headers = new Headers(init.headers);
                const preflight = await app.inject({ method: 'OPTIONS', url: `${url.pathname}${url.search}`,
                    headers: { origin, 'access-control-request-method': 'POST',
                        'access-control-request-headers': [...headers.keys()].join(', ') } });
                statuses.push(preflight.statusCode);
                if (preflight.statusCode !== 204 || preflight.headers['access-control-allow-origin'] !== origin) {
                    throw new TypeError('Cross-origin preflight refused');
                }
                const batch = await app.inject({ method: 'POST', url: `${url.pathname}${url.search}`,
                    headers: { ...Object.fromEntries(headers), origin }, payload: String(init.body) });
                statuses.push(batch.statusCode);
                return new Response(batch.body, { status: batch.statusCode });
            },
        });
        expect(window.happierAnalytics).toBeDefined();
        try {
            await window.happierAnalytics?.flush();
            expect(statuses).toEqual([204, 200]);
            expect(writes).toEqual([[expect.objectContaining({ name: '$pageview', path: '/pricing' })]]);
        } finally {
            window.happierAnalytics?.dispose();
        }
    });

    async function encryptedBrowserFixture() {
        const keys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: {
            encryptionMode: 'e2ee', plan: 'pro', ...createSignedAccountContentBinding(keys.publicKey),
        } });
        const f = await fixture(true, owner.id);
        const domain = await db.deploymentDomain.findFirstOrThrow({ where: { environmentId: f.environmentId } });
        const dataKey = tweetnacl.randomBytes(32);
        await db.artifact.update({ where: { id: domain.contentArtifactId! }, data: {
            headerVersion: domain.contentHeaderVersion!, bodyVersion: domain.contentBodyVersion!,
            header: await sealSessionDataKeyBundleV0({ kind: DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, title: 'Verified site' }, dataKey),
            body: await sealSessionDataKeyBundleV0({ body: JSON.stringify({ hostname: new URL(origin).hostname }) }, dataKey),
            dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
                recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes }),
        } });
        await db.deploymentDomain.update({ where: { id: domain.id }, data: {
            capturedPlacements: { ...(domain.capturedPlacements as object), publicHttpsVerified: true },
        } });
        return { environment: f, domainId: domain.id };
    }

    const browserServing = {
        versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } },
            { id: 'b', value: { kind: 'text', text: 'Alternative' } }],
        originalVersionId: 'a', rules: [{ id: 'rollout', kind: 'everyone', versionId: 'a', off: true }],
        allowedOrigins: [origin],
    };

    it.each(['plain', 'e2ee'] as const)('publishes and counts a built-in provider address in a %s Environment', async mode => {
        await start();
        await registerDeploymentRoutes(app);
        const keys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { encryptionMode: mode, plan: 'pro',
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(keys.publicKey) : {}) } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.userRelationship.create({ data: { fromUserId: reader.id, toUserId: owner.id, status: 'friend' } });
        const readerToken = await createAccountTokenForTests(reader.id, { kind: 'account', authority: 'present_user' });
        const f = await fixture(false, owner.id, [{ principal: { kind: 'account', accountId: reader.id }, level: 'view' }]);
        const other = await fixture(false, owner.id);
        const builtIn = 'https://storefront.vercel.app';
        const preview = 'https://storefront-pr-42.vercel.app';
        const consumer = { pluginId: 'happier.deploy.vercel', localId: 'deploy' };
        const content = {
            sourceIntent: { kind: 'repository', projectSourceId: f.sourceId, sourceRevision: 1, sha: 'a'.repeat(40) },
            sourceMethod: 'gitIntegration',
            machines: [], images: [], machineResults: [], steps: [], platform: {
                targetLinkRevision: 1,
                credentialPrincipal: { kind: 'account', accountId: owner.id, purpose: { consumer, purpose: 'action-account' },
                    target: { kind: 'account', account: { service: { ...consumer, localId: 'account' }, accountId: 'provider' } } },
                providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                observation: { v: 1, state: 'succeeded', observedAtMs: 2000, builtInUrls: [builtIn], urls: [preview] },
            },
        };
        async function release(target: Fixture, ownServer = false) {
            const dataKey = tweetnacl.randomBytes(32);
            const receipt = DeploymentContentV1Schema.parse({ ...content, platform: { ...content.platform, observation: {
                ...content.platform.observation, builtInUrls: [target === f ? builtIn : 'https://other.vercel.app'],
            } } });
            const ref = mode === 'plain'
                ? await inTx(tx => createHostedDeploymentStoredContentInTx(tx, owner.id, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, receipt, 'Release'))
                : { contentArtifactId: (await db.artifact.create({ data: {
                    id: randomUUID(), accountId: owner.id, kind: DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
                    headerVersion: 1, bodyVersion: 1,
                    header: await sealSessionDataKeyBundleV0({ kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Release' }, dataKey),
                    body: await sealSessionDataKeyBundleV0({ body: JSON.stringify(receipt) }, dataKey),
                    dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
                        recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes }),
                } })).id, contentHeaderVersion: 1, contentBodyVersion: 1 };
            const link = await db.deploymentTargetLink.create({ data: {
                environmentId: target.environmentId, role: 'runtime', state: 'deployed',
                ...(ownServer ? { sourceKind: 'host', targetKind: 'ownServer', hostTargetId: 'own-server' } :
                    { sourceKind: 'plugin', targetKind: 'vercel', pluginId: consumer.pluginId, contributionLocalId: consumer.localId }),
                contentHeaderVersion: 1, contentBodyVersion: 1,
            } });
            const deployment = await db.deployment.create({ data: { ...ref, environmentId: target.environmentId, targetLinkId: link.id,
                state: 'succeeded', operation: 'deploy', requestKey: randomUUID(), actionOperationId: randomUUID(), settledAt: new Date() } });
            await db.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: deployment.id } });
            await db.deploymentEnvironment.update({ where: { id: target.environmentId }, data: { runtimeTargetLinkId: link.id } });
            return deployment;
        }
        const active = await release(f);
        const foreign = await release(other);
        const save = (key: string, deploymentId: string, from = builtIn, token = f.token, expectedRevision: number | null = null) =>
            app.inject({ method: 'POST', url: `/v1/deployments/environments/${f.environmentId}/versions/save`,
                headers: { authorization: `Bearer ${token}` }, payload: { serverId, environmentId: f.environmentId, key, expectedRevision,
                    serving: { ...browserServing, allowedOrigins: [from] }, originDomains: [{ origin: from, deploymentId }] } });
        const refuseOrigin = async (result: Awaited<ReturnType<typeof save>>) => {
            expect.soft(result.statusCode, result.body).toBe(403);
            expect.soft(result.json()).toMatchObject({ details: { reason: 'deployment_version_origin_unverified' } });
        };

        expect.soft((await save('reader', active.id, builtIn, readerToken)).statusCode).toBe(403);
        await refuseOrigin(await save('foreign', foreign.id));
        if (mode === 'plain') {
            await refuseOrigin(await save('preview', active.id, preview));
            expect.soft((await ingest(f, { origin: preview })).statusCode).toBe(403);
        } else {
            for (const address of ['https://service.tailnet.ts.net', 'https://localhost', 'https://127.0.0.1']) {
                await refuseOrigin(await save('private', active.id, address));
            }
            const second = 'https://second.vercel.app';
            await refuseOrigin(await app.inject({
                method: 'POST', url: `/v1/deployments/environments/${f.environmentId}/versions/save`,
                headers: { authorization: `Bearer ${f.token}` }, payload: { serverId, environmentId: f.environmentId,
                    key: 'two-origins', expectedRevision: null, serving: { ...browserServing, allowedOrigins: [builtIn, second] },
                    originDomains: [builtIn, second].map(from => ({ origin: from, deploymentId: active.id })) },
            }));
        }
        if (mode === 'plain') {
            const preflight = () => app.inject({ method: 'OPTIONS', url: `${endpoint}?key=${f.key}`,
                headers: { origin: builtIn, 'access-control-request-method': 'POST' } });
            expect.soft((await preflight()).statusCode).toBe(204);
            const service = createHostedAnalyticsService(process.env);
            const warm = await captureSqlTelemetry(() => service.preflightHostedAnalytics({ key: f.key, origin: builtIn }));
            expect.soft(warm.result.status).toBe(204);
            expect.soft(warm.summary?.ormCount).toBe(2);
        } else {
            expect.soft((await ingest(f, { origin: builtIn })).statusCode).toBe(403);
        }
        const saved = await save('built-in', active.id);
        expect.soft(saved.statusCode, saved.body).toBe(200);
        if (saved.statusCode === 200) expect(DeploymentVersionWriteResultV1Schema.parse(saved.json()).revision).toBe(1);
        const counted = await ingest(f, { origin: builtIn });
        expect.soft(counted.statusCode, counted.body).toBe(200);
        expect.soft(counted.json()).toMatchObject({ accepted: 1 });
        expect.soft(writes).toEqual([[expect.objectContaining({ name: 'purchase', partition: hostedAnalyticsPartition(f.sourceId, f.environmentId) })]]);
        expect.soft((await ingest(f, { origin: 'https://unrelated.example.test' })).statusCode).toBe(403);
        expect.soft((await ingest(other, { origin: builtIn })).statusCode).toBe(403);

        const ownServer = await release(f, true);
        await refuseOrigin(await save('superseded', active.id));
        await refuseOrigin(await save('own-server', ownServer.id));
        if (saved.statusCode === 200) {
            const retained = await save('built-in', active.id, builtIn, f.token, 1);
            expect(retained.statusCode, retained.body).toBe(200);
        }
    });

    it('admits browser events from a published origin only in its encrypted Environment', async () => {
        await start();
        await registerDeploymentRoutes(app);
        const { environment: f, domainId } = await encryptedBrowserFixture();
        const other = await fixture(false, f.ownerId);
        await db.deploymentEnvironment.update({ where: { id: other.environmentId }, data: { projectSourceId: f.sourceId } });

        const preflight = (target: Fixture, from: string) => app.inject({
            method: 'OPTIONS', url: `${endpoint}?key=${target.key}`,
            headers: { origin: from, 'access-control-request-method': 'POST' },
        });
        async function expectRefused(target: Fixture, from: string, code: string) {
            for (const response of [await preflight(target, from), await ingest(target, { origin: from })]) {
                expect(response.statusCode).toBe(403);
                expect(response.headers['access-control-allow-origin']).toBeUndefined();
                expect(response.json()).toMatchObject({ code });
            }
        }
        await expectRefused(f, origin, 'analytics_origins_unverified');

        const path = `/v1/deployments/environments/${f.environmentId}/versions`;
        const key = 'counted-browser';
        const write = (leaf: string, payload: object) => app.inject({
            method: 'POST', url: `${path}/${leaf}`, headers: { authorization: `Bearer ${f.token}` },
            payload: { serverId, environmentId: f.environmentId, key, ...payload },
        });
        const saved = await write('save', { expectedRevision: null, serving: browserServing, originDomains: [{ origin, domainId }] });
        expect(saved.statusCode, saved.body).toBe(200);

        await expectRefused(other, origin, 'analytics_origins_unverified');
        const ready = await preflight(f, origin);
        expect(ready.statusCode, ready.body).toBe(204);
        expect(ready.headers['access-control-allow-origin']).toBe(origin);
        const accepted = await ingest(f, { origin });
        expect(accepted.statusCode, accepted.body).toBe(200);
        expect(accepted.headers['access-control-allow-origin']).toBe(origin);
        expect(writes).toEqual([[expect.objectContaining({ name: 'purchase',
            partition: hostedAnalyticsPartition(f.sourceId, f.environmentId) })]]);
        await expectRefused(f, 'https://other.example.test', 'analytics_origins_unverified');

        const cleared = await write('save', { expectedRevision: 1, serving: { ...browserServing, allowedOrigins: [] } });
        expect(cleared.statusCode, cleared.body).toBe(200);
        await expectRefused(f, origin, 'analytics_origins_unverified');
    });

    it.runIf(!!process.env.HAPPIER_TEST_CHROMIUM_EXECUTABLE)('counts both browsers and a goal on an encrypted Environment', async () => {
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        const config = JSON.parse(env.HAPPIER_PLANS__CONFIG);
        config.plans[0].limits.hostedAnalyticsEventsPerMonth = 256;
        vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify(config));
        const home = 'https://home.example.test';
        vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', home);
        initFilesLocalFromEnv();
        await loadFiles();
        await start();
        await registerDeploymentRoutes(app);
        const { environment: f, domainId } = await encryptedBrowserFixture();
        const key = 'counted-browser';
        const path = `/v1/deployments/environments/${f.environmentId}/versions`;
        const headers = { authorization: `Bearer ${f.token}` };
        const write = (leaf: string, input: object) => app.inject({
            method: 'POST', url: `${path}/${leaf}`, headers,
            payload: { serverId, environmentId: f.environmentId, key, ...input },
        });
        const pageFiles = ['a', 'b'].map(versionId => ({ versionId, draft: {
            revision: {
                v: 1 as const, paths: ['/'],
                edits: [{ id: 'heading', kind: 'text' as const, text: versionId,
                    target: { kind: 'id' as const, id: 'heading', matchCount: 1 } }],
                events: [{ id: 'buy', kind: 'press' as const, name: 'purchase',
                    targets: [{ kind: 'id' as const, id: 'purchase', matchCount: 1 }] }],
            },
            files: [],
        } }));
        const versions = pageFiles.map(({ versionId, draft }) => ({
            id: versionId,
            value: { kind: 'page', address: prepareDeploymentPageFiles({ homeUrl: home, environmentId: f.environmentId, draft }).address },
        }));
        const saved = await write('save', { expectedRevision: null, serving: { ...browserServing, versions },
            pageFiles, originDomains: [{ origin, domainId }] });
        expect(saved.statusCode, saved.body).toBe(200);
        const enrollmentEndsAt = Date.now() + 60_000;
        const resultOnMs = enrollmentEndsAt + 60_000;
        const started = await write('start', { expectedRevision: 1, ruleId: 'rollout',
            shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
            newVisitorsUntilMs: enrollmentEndsAt, resultOnMs,
            counted: { kind: 'hosted', decision: 'manual', comparison: {
                versions: ['a', 'b'].map(version => ({ version, share: 5000, needed: 50 })),
                goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 120_000,
                    step: { event: 'purchase' } },
                furtherGoals: [], limits: [],
            } },
        });
        expect(started.statusCode, started.body).toBe(200);

        const endpointUrl = `${home}${path}/answer`;
        const scriptUrl = `${home}/v1/hosted/analytics/script.js`;
        const visitors = new Map<string, { visitorId: string; testVisitorId: string }>();
        // Pick identities through the real allocator, then give each browser just its own ID.
        for (let i = 0; i < 128 && visitors.size < 2; i++) {
            const visitorId = `browser-${i}`;
            const answer = await app.inject({ method: 'POST', url: `${path}/answer`, headers: { origin },
                payload: { path: '/', consent: 'allowed', visitorId, pins: [] } });
            expect(answer.statusCode, answer.body).toBe(200);
            const assignment = answer.json().versions[0].assignment;
            visitors.set(assignment.versionId, { visitorId, testVisitorId: assignment.visitorId });
        }
        expect([...visitors.keys()].sort()).toEqual(['a', 'b']);

        const { chromium } = await import('playwright');
        const browser = await chromium.launch({ executablePath: process.env.HAPPIER_TEST_CHROMIUM_EXECUTABLE, chromiumSandbox: true });
        let goalPage: import('playwright').Page | undefined;
        try {
            for (const [version, { visitorId }] of visitors) {
                // Use a normal visitor UA because analytics intentionally excludes headless bots.
                const page = await browser.newPage({
                    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36',
                });
                const batches: { status: number; body: string }[] = [];
                await page.route(`${origin}/`, route => route.fulfill({ contentType: 'text/html', body: `
                    <h1 id="heading"></h1><button id="purchase">Buy</button>
                    <script>localStorage.setItem(${JSON.stringify(`happier-versions:${endpointUrl}`)}, JSON.stringify({ visitorId: ${JSON.stringify(visitorId)} }));</script>
                    <script defer src="${scriptUrl}" data-key="${f.key}"
                        data-versions-url="${endpointUrl}" data-versions-consent="allowed"></script>`,
                }));
                await page.route(`${home}/**`, async route => {
                    const request = route.request();
                    const url = new URL(request.url());
                    const method = request.method();
                    if (method !== 'GET' && method !== 'OPTIONS' && method !== 'POST') throw new Error(`Unexpected ${method}`);
                    const response = await app.inject({ method, url: url.pathname + url.search,
                        headers: await request.allHeaders(), payload: request.postData() ?? undefined });
                    if (url.pathname === endpoint) batches.push({ status: response.statusCode, body: response.body });
                    const headers = Object.fromEntries(Object.entries(response.headers)
                        .flatMap(([name, value]) => typeof value === 'string' ? [[name, value]] : []));
                    await route.fulfill({ status: response.statusCode, headers, body: response.rawPayload });
                });
                await page.goto(origin);
                // The visitor bundle only persists a pin after consuming the answer.
                await page.waitForFunction(({ endpointUrl, version }) => {
                    const { localStorage } = globalThis as typeof globalThis & { localStorage: { getItem(key: string): string | null } };
                    return JSON.parse(localStorage.getItem(`happier-versions:${endpointUrl}`) ?? '{}')
                        .pins?.some((pin: { versionId: string }) => pin.versionId === version);
                }, { endpointUrl, version });
                await expect.poll(() => page.locator('#heading').textContent()).toBe(version);
                await page.evaluate(() => (globalThis as typeof globalThis & {
                    happierAnalytics: { flush(): Promise<void> };
                }).happierAnalytics.flush());
                expect(batches, JSON.stringify(batches)).toEqual(expect.arrayContaining([
                    expect.objectContaining({ status: 200, body: expect.stringMatching(/"accepted":[1-9]/u) }),
                ]));
                if (version === 'b') goalPage = page;
            }
            if (!goalPage) throw new Error('Expected the second version in a browser');
            // Let an admitted visitor finish after new enrollment is closed.
            const goalAt = enrollmentEndsAt + 1;
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                vi.setSystemTime(goalAt);
                await goalPage.clock.setFixedTime(goalAt);
                await goalPage.locator('#purchase').click();
                await goalPage.evaluate(() => (globalThis as typeof globalThis & {
                    happierAnalytics: { flush(): Promise<void> };
                }).happierAnalytics.flush());
            } finally {
                vi.useRealTimers();
            }
        } finally {
            await browser.close();
        }

        const stored = [...rows.values()].filter(row => row.partition === hostedAnalyticsPartition(f.sourceId, f.environmentId));
        function context(row: Row): { version?: string; outcome?: string; visitorId?: string;
            testId?: string; round?: number; allocationRevision?: number } {
            return JSON.parse(row.version_context || '[]')[0] ?? {};
        }
        expect(stored.filter(row => row.name === '$version' && context(row).outcome === 'assigned')
            .map(row => context(row).version).sort()).toEqual(['a', 'b']);
        expect(stored.filter(row => row.name === '$version' && context(row).outcome === 'shown')
            .map(row => context(row).version).sort()).toEqual(['a', 'b']);
        const purchases = stored.filter(row => row.name === 'purchase');
        expect(purchases).toHaveLength(1);
        expect(purchases[0]?.at).toBeGreaterThanOrEqual(enrollmentEndsAt);
        expect(context(purchases[0]!)).toMatchObject({ version: 'b', visitorId: visitors.get('b')?.testVisitorId });

        onAnalyticsRead = async (_signal, request) => {
            const partition = request.searchParams.get('param_partition');
            const since = Number(request.searchParams.get('param_since'));
            const until = Number(request.searchParams.get('param_until'));
            const testId = request.searchParams.get('param_comparison0');
            const round = Number(request.searchParams.get('param_comparison1'));
            const allocationRevision = Number(request.searchParams.get('param_comparison2'));
            const events = [...rows.values()].filter(row => {
                const value = context(row);
                return row.partition === partition && row.at >= since && row.at < until
                    && value.testId === testId && value.round === round && value.allocationRevision === allocationRevision;
            });
            return new Response(events.filter(row => row.name === '$version' && context(row).outcome === 'assigned')
                .map(assignment => {
                    const { version, visitorId } = context(assignment);
                    const goal = Number(events.some(row => row.name === 'purchase' && row.at >= assignment.at
                        && context(row).visitorId === visitorId && context(row).version === version));
                    const displayed = Number(events.some(row => row.name === '$version' && row.at >= assignment.at
                        && context(row).outcome === 'shown' && context(row).visitorId === visitorId && context(row).version === version));
                    return JSON.stringify({ at: Math.floor(assignment.at / 86_400_000) * 86_400_000,
                        version, assigned: 1, displayed, couldntShow: 0, waiting: 0,
                        n0: 1, sum0: goal, sq0: goal, missing0: 0 });
                }).join('\n'));
        };
        const { runAutomationScheduleWorkerPass } = await import('../automations/automationScheduleWorker');
        const { claimNextCloudAutomationRun, startCloudAutomationRun } = await import('../automations/automationCloudClaimService');
        const { createHostedDeploymentVersionCloser } = await import('./deploymentVersionCloseService');
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(resultOnMs);
            clickhouseNowSeconds = Math.floor(resultOnMs / 1000);
            expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
            const workerId = 'encrypted-browser-reading';
            const claim = await claimNextCloudAutomationRun({ workerId });
            if (claim?.jobKind !== 'deployment_version_effect') throw new Error('Expected the scheduled result reading');
            expect(await startCloudAutomationRun({ workerId, runId: claim.runId, attempt: claim.attempt })).toBe(true);
            await createHostedDeploymentVersionCloser(process.env)(claim, { workerId, signal: new AbortController().signal });
            expect(await db.automationRun.findUnique({ where: { id: claim.runId },
                select: { state: true, errorCode: true } })).toEqual({ state: 'succeeded', errorCode: null });
            const request = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, {
                serverId, projectSourceId: f.sourceId, includeCountedDetails: true,
            });
            const list = await app.inject({ method: 'POST', url: request.path, headers, payload: request.body as object });
            expect(list.statusCode, list.body).toBe(200);
            const read = DeploymentVersionListResultV1Schema.parse(list.json()).items[0];
            expect(read).toMatchObject({ countedResults: [{ result: { versions: [
                { version: 'a', assigned: 1, displayed: 1 }, { version: 'b', assigned: 1, displayed: 1 },
            ], goals: [{ id: 'goal', versions: [{ version: 'a', n: 1, value: 0 }, { version: 'b', n: 1, value: 1 }] }] } }] });
        } finally {
            vi.useRealTimers();
        }
    });

    it('authenticates public writes and preflight against the exact Environment and verified origin', async () => {
        await start();
        const f = await fixture();
        const unverified = await fixture(false);
        const preflight = (key: string, from: string) => app.inject({ method: 'OPTIONS', url: `${endpoint}?key=${key}`,
            headers: { origin: from, 'access-control-request-method': 'POST' } });
        expect((await preflight(f.key, origin)).statusCode).toBe(204);
        const wrong = await preflight(f.key, 'https://other.example.test');
        expect(wrong.statusCode).toBe(403);
        expect(wrong.headers['access-control-allow-origin']).toBeUndefined();
        expect(wrong.json()).toMatchObject({ code: 'origin_not_allowed' });
        const noOrigins = await ingest(unverified, { origin });
        expect(noOrigins.statusCode).toBe(403);
        expect(noOrigins.json()).toMatchObject({ code: 'analytics_origins_unverified' });
        expect((await ingest({ ...f, key: 'pub_invalid' }, { origin })).statusCode).toBe(401);
        const accepted = await app.inject({ method: 'POST', url: endpoint,
            headers: { origin, authorization: `Bearer ${f.key}` }, payload: { events: [{ name: 'purchase' }] } });
        expect(accepted.statusCode, accepted.body).toBe(200);
        expect(accepted.headers['access-control-allow-origin']).toBe(origin);
    });

    it('isolates reads and deletes across Accounts even for identical actor and event IDs', async () => {
        await start();
        const [a, b] = [await fixture(), await fixture()];
        for (const f of [a, b]) {
            expect((await ingest(f, { origin, 'idempotency-key': 'shared' })).statusCode).toBe(200);
        }
        expect((await query(a)).json()).toMatchObject({ ok: true, result: { totalEvents: 1 } });
        expect((await query(a, b)).statusCode).toBe(404);
        expect((await query(a, b, 'deleteActor')).statusCode).toBe(404);
        expect((await query(a, a, 'deleteActor')).statusCode).toBe(200);
        expect((await query(a)).json()).toMatchObject({ result: { totalEvents: 0 } });
        expect((await query(b)).json()).toMatchObject({ result: { totalEvents: 1 } });
    });

    it.each([
        { operation: 'trend', part: 1 },
        { operation: 'live', part: 1 },
        { operation: 'live', part: 2 },
        { operation: 'live', part: 3 },
        { operation: 'names', part: 1 },
        { operation: 'properties', part: 1 },
        { operation: 'export', part: 1 },
    ])('stops $operation storage query $part when the reader leaves', async ({ operation, part }) => {
        await start();
        const f = await fixture();
        let storageRead: AbortSignal | undefined;
        let release!: () => void;
        const finished = new Promise<void>(resolve => { release = resolve; });
        let reads = 0;
        onAnalyticsRead = async signal => {
            if (++reads === part) {
                storageRead = signal;
                signal.addEventListener('abort', release, { once: true });
                await finished;
            }
            return new Response();
        };
        const address = new URL(await app.listen({ port: 0, host: '127.0.0.1' }));
        const reader = httpRequest({ host: address.hostname, port: address.port, method: 'POST', path: '/v1/hosted/analytics/query',
            headers: { authorization: `Bearer ${f.token}`, 'content-type': 'application/json' } });
        reader.on('error', () => undefined);
        reader.end(JSON.stringify({ operation, input: { serverId, environmentId: f.environmentId,
            ...(operation === 'live' ? {} : { since: 0, until: Date.now() + 10_000 }),
            ...(operation === 'trend' ? { bucketMs: 60_000 } : {}),
            ...(['names', 'properties', 'export'].includes(operation) ? { limit: 10 } : {}),
        } }));
        try {
            await vi.waitFor(() => expect(storageRead).toBeDefined());
            expect(storageRead?.aborted).toBe(false);
            reader.destroy();
            await vi.waitFor(() => expect(storageRead?.aborted).toBe(true));
            expect((await query(f)).json()).toMatchObject({ ok: true, result: { totalEvents: 0 } });
            expect(reads).toBe(part + 1);
        } finally {
            reader.destroy();
            release();
        }
    });

    it('uses the Team bucket and lets a Team reader query without granting deletion', async () => {
        await start();
        const f = await fixture();
        const team = await db.team.create({ data: { name: 'Analytics Team', paidSeats: 1 } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: f.ownerId, role: 'owner', status: 'active' },
            { teamId: team.id, accountId: reader.id, role: 'member', status: 'active' },
        ] });
        await db.projectSource.update({ where: { id: f.sourceId }, data: { owner: { kind: 'team', teamId: team.id } } });
        const token = await createAccountTokenForTests(reader.id, { kind: 'account', authority: 'present_user' });
        expect((await ingest(f, { origin })).statusCode).toBe(200);
        expect((await query({ ...f, token })).json()).toMatchObject({ result: { totalEvents: 1 } });
        expect((await query({ ...f, token }, f, 'deleteActor')).statusCode).toBe(403);
        expect(await usage(f)).toBeNull();
        expect(await db.hostedUsageBucket.findFirst({ where: { ownerKind: 'team', ownerId: team.id, metric: 'analytics_events' } }))
            .toMatchObject({ reserved: 0, settled: 1 });
    });

    it('lets only somebody who manages the Environment erase one person’s events, not a data editor', async () => {
        await start();
        const f = await fixture();
        const team = await db.team.create({ data: { name: 'Analytics Editors', paidSeats: 1 } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: f.ownerId, role: 'owner', status: 'active' },
            { teamId: team.id, accountId: editor.id, role: 'member', status: 'active' },
        ] });
        await db.projectSource.update({ where: { id: f.sourceId }, data: { owner: { kind: 'team', teamId: team.id } } });
        await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: { dataEditorMode: 'members' } });
        const token = await createAccountTokenForTests(editor.id, { kind: 'account', authority: 'present_user' });
        const { loadDeploymentEnvironmentForReadInTx } = await import('./deploymentEnvironmentService');
        const { canEditDeploymentEnvironmentData } = await import('./deploymentAdmission');
        const loaded = await inTx(tx => loadDeploymentEnvironmentForReadInTx(tx, editor.id, serverId, f.environmentId,
            { authenticationAuthority: 'present_user' }));
        expect(loaded.ok && [canEditDeploymentEnvironmentData(loaded.admission, loaded.row), loaded.admission.canManage])
            .toEqual([true, false]);

        expect((await ingest(f, { origin })).statusCode).toBe(200);
        const refused = await query({ ...f, token }, f, 'deleteActor');
        expect(refused.statusCode, refused.body).toBe(403);
        expect(refused.json()).toEqual({ ok: false, code: 'deployment_access_denied' });
        expect(rows.size).toBe(1);
        expect((await query(f, f, 'deleteActor')).json()).toEqual({ ok: true, result: { deleted: 1 } });
        expect(rows.size).toBe(0);
    });

    it('keeps prepaid usage and events with their admitted owner across Source Move, creator departure and erasure', async () => {
        vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST', '10');
        await start();
        registerDeploymentRoutes(app);
        registerTeamMemberRoutes(app);
        const f = await fixture(false);
        const retainer = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
        const team = await db.team.create({ data: { name: 'Retained analytics Team', paidSeats: 1, memberships: { create: [
            { accountId: f.ownerId, role: 'admin', status: 'active' },
            { accountId: retainer.id, role: 'owner', status: 'active' },
        ] } } });
        const retainerToken = await createAccountTokenForTests(retainer.id, { kind: 'account', authority: 'present_user' });

        expect((await ingest(f, { 'idempotency-key': 'before-move' })).statusCode).toBe(200);
        const absent = [{ id: 'prepaid-absent', name: 'purchase_absent', actorId }];
        const eventual = [{ id: 'prepaid-eventual', name: 'purchase_eventual', actorId }];
        failInsert = true;
        expect((await ingest(f, {}, absent)).statusCode).toBe(503);
        terminalInsertIds.add(lastInsertId);
        expect((await ingest(f, {}, eventual)).statusCode).toBe(503);
        terminalInsertIds.add(lastInsertId);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 3 });
        failInsert = false;

        await prepareAnalyticsMove(f, retainer.id, team.id);
        const { revision } = await db.projectSource.findUniqueOrThrow({ where: { id: f.sourceId }, select: { revision: true } });
        const owner = { kind: 'team', teamId: team.id };
        const moved = await inTx(tx => updateProjectSourceInTx(tx, f.ownerId, {
            serverId, sourceId: f.sourceId, expectedRevision: revision, patch: { owner },
        }));
        if (!moved.ok) throw new Error(moved.error);
        expect(moved.source.owner).toEqual(owner);

        expect((await ingest(f, { 'idempotency-key': 'after-move' }, [{ name: 'signup', actorId }])).statusCode).toBe(200);
        const teamUsage = () => db.hostedUsageBucket.findFirst({ where: {
            ownerKind: 'team', ownerId: team.id, metric: 'analytics_events',
        } });
        expect(await teamUsage()).toMatchObject({ reserved: 0, settled: 1 });
        failInsert = true;
        onInsert = async () => { terminalInsertIds.add(lastInsertId); };
        const refused = await ingest(f, {}, absent);
        expect(refused.statusCode, refused.body).toBe(503);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 2 });
        expect(await teamUsage()).toMatchObject({ reserved: 0, settled: 1 });

        failInsert = false;
        onInsert = undefined;
        const replay = await ingest(f, {}, eventual);
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toMatchObject({ ok: true, accepted: 1 });
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 2 });
        expect(await teamUsage()).toMatchObject({ reserved: 0, settled: 1 });

        const retained = { ...f, token: retainerToken };
        expect((await query(retained)).json()).toMatchObject({ ok: true, result: { totalEvents: 3 } });
        const exportEvents = () => app.inject({ method: 'POST', url: '/v1/hosted/analytics/query', headers: {
            authorization: `Bearer ${retainerToken}`,
        }, payload: { operation: 'export', input: {
            serverId, environmentId: f.environmentId, since: 0, until: Date.now() + 10_000, limit: 10,
        } } });
        const expectRetainedExport = async () => {
            const exported = await exportEvents();
            expect(exported.statusCode, exported.body).toBe(200);
            expect(HostedAnalyticsExportResultV1Schema.parse(exported.json())).toMatchObject({
                ok: true, result: { format: 'json', events: expect.arrayContaining([
                    expect.objectContaining({ name: 'purchase' }), expect.objectContaining({ name: 'signup' }),
                    expect.objectContaining({ name: 'purchase_eventual' }),
                ]) },
            });
        };
        await expectRetainedExport();

        expect((await query(f)).json()).toMatchObject({ ok: true, result: { totalEvents: 3 } });
        const left = await app.inject({ method: 'POST', url: '/v1/teams/members/leave',
            headers: { authorization: `Bearer ${f.token}` }, payload: { v: 1, teamId: team.id } });
        expect(left.statusCode, left.body).toBe(200);
        expect(left.json()).toMatchObject({ status: 'removed' });
        expect((await query(f)).statusCode).toBe(404);
        expect((await query(retained)).json()).toMatchObject({ ok: true, result: { totalEvents: 3 } });
        await expectRetainedExport();

        expect(await deleteAccountForErasure({ accountId: f.ownerId })).toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
        expect(await db.projectSource.findUnique({ where: { id: f.sourceId }, select: {
            owner: true, createdByAccountId: true,
        } })).toEqual({ owner: { kind: 'team', teamId: team.id }, createdByAccountId: null });
        expect((await query(retained)).json()).toMatchObject({ ok: true, result: { totalEvents: 3 } });
        await expectRetainedExport();
        const afterErasure = await ingest(f, { 'idempotency-key': 'after-erasure' }, [{ name: 'checkout', actorId }]);
        expect(afterErasure.statusCode, afterErasure.body).toBe(200);
        expect((await query(retained)).json()).toMatchObject({ ok: true, result: { totalEvents: 4 } });

        const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environmentId } });
        const removed = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${f.environmentId}/delete`,
            headers: { authorization: `Bearer ${retainerToken}` }, payload: {
                serverId, environmentId: f.environmentId, expectedRevision: environment.revision,
                requestKey: randomUUID(), teardownDeploymentIds: [],
            } });
        expect(removed.statusCode, removed.body).toBe(200);
        expect(rows.size).toBe(0);
    });

    it.each(['Account to Team', 'Team to Account', 'Source deletion'] as const)(
        'recovers the original payer’s last unit after %s', async transition => {
            vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST', '10');
            await start();
            const f = await fixture(false);
            const sibling = await fixture(false, f.ownerId);
            const accountOwner = { kind: 'account', accountId: f.ownerId } as const;
            const team = await db.team.create({ data: {
                name: 'Analytics Team', paidSeats: 1,
                memberships: { create: { accountId: f.ownerId, role: 'owner', status: 'active' } },
            } });
            const teamOwner = { kind: 'team', teamId: team.id } as const;
            const teamUsage = () => db.hostedUsageBucket.findFirst({ where: {
                ownerKind: 'team', ownerId: team.id, metric: 'analytics_events',
            } });
            const moveToTeam = async (target: Fixture) => {
                const { revision } = await db.projectSource.findUniqueOrThrow({ where: { id: target.sourceId } });
                expect(await inTx(tx => updateProjectSourceInTx(tx, target.ownerId, {
                    serverId, sourceId: target.sourceId, expectedRevision: revision, patch: { owner: teamOwner },
                }))).toMatchObject({ ok: true, source: { owner: teamOwner } });
            };
            const fromTeam = transition === 'Team to Account';
            const originalUsage = fromTeam ? teamUsage : () => usage(f);
            const destinationUsage = fromTeam ? () => usage(f) : teamUsage;
            if (transition !== 'Source deletion') await prepareAnalyticsMove(f, f.ownerId, team.id);
            if (fromTeam) {
                await prepareAnalyticsMove(sibling, f.ownerId, team.id);
                await moveToTeam(f);
                await moveToTeam(sibling);
            }

            const send = (target: Fixture, ...ids: string[]) =>
                ingest(target, {}, ids.map(id => ({ id, name: 'purchase', actorId })));
            expect((await send(f, 'seed-one', 'seed-two')).statusCode).toBe(200);
            failInsert = true;
            expect((await send(f, 'lost')).statusCode).toBe(503);
            terminalInsertIds.add(lastInsertId);
            failInsert = false;
            expect(await originalUsage()).toMatchObject({ reserved: 0, settled: 3 });
            expect(rows.size).toBe(2);

            if (transition === 'Source deletion') {
                const { revision } = await db.projectSource.findUniqueOrThrow({ where: { id: f.sourceId } });
                expect(await inTx(tx => deleteProjectSourceInTx(tx, f.ownerId, {
                    serverId, sourceId: f.sourceId, expectedRevision: revision,
                }))).toMatchObject({ ok: true });
            } else if (fromTeam) {
                // Source Move only supports Account to Team. Exercise Analytics against the persisted reverse ownership change.
                await db.projectSource.update({ where: { id: f.sourceId }, data: { owner: accountOwner } });
            } else {
                await moveToTeam(f);
            }

            const replacement = await send(sibling, 'replacement');
            expect(replacement.statusCode, replacement.body).toBe(200);
            expect(replacement.json()).toMatchObject({ accepted: 1 });
            const overLimit = await send(sibling, 'over-limit');
            expect(overLimit.statusCode).toBe(429);
            expect(overLimit.json()).toMatchObject({ code: 'hosted_analytics_events_limit', current: 3 });
            expect([...rows.values()].map(row => row.id)).toEqual(['seed-one', 'seed-two', 'replacement']);

            if (transition !== 'Source deletion') {
                expect(await destinationUsage()).toBeNull();
                const replay = await send(f, 'lost');
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toMatchObject({ accepted: 1 });
                expect((await send(f, 'lost')).json()).toMatchObject({ ok: true, accepted: 0 });
                expect(await destinationUsage()).toMatchObject({ reserved: 0, settled: 1 });
            }
            expect(await originalUsage()).toMatchObject({ reserved: 0, settled: 3 });
        },
    );

    it.each([
        { removal: 'Environment', written: 0 },
        { removal: 'Environment', written: 1 },
        { removal: 'person', written: 0 },
        { removal: 'person', written: 1 },
    ])('settles allowance before $removal erasure ($written stored)', async ({ removal, written }) => {
        vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST', '10');
        await start();
        registerDeploymentRoutes(app);
        const f = await fixture(false);
        const sibling = await fixture(false, f.ownerId);
        const send = (target: Fixture, visitor: string, ...ids: string[]) =>
            ingest(target, {}, ids.map(id => ({ id, name: 'purchase', actorId: visitor })));
        expect((await send(f, actorId, 'seed-one', 'seed-two')).statusCode).toBe(200);
        failInsert = written === 0;
        loseInsertResponse = written === 1;
        onInsert = async () => {
            onReadExisting = async () => { throw new Error('connection lost during write verification'); };
        };
        expect((await send(f, actorId, 'uncertain')).statusCode).toBe(503);
        expect(rows.size).toBe(2 + written);
        expect(await usage(f)).toMatchObject({ settled: 3 });
        onReadExisting = undefined;
        onInsert = undefined;
        failInsert = false;
        loseInsertResponse = false;
        terminalInsertIds.add(lastInsertId);

        if (removal === 'Environment') {
            const environment = await db.deploymentEnvironment.update({
                where: { id: f.environmentId }, data: { controllerMachineId: null },
            });
            const response = await app.inject({
                method: 'POST', url: `/v1/deployments/environments/${f.environmentId}/delete`,
                headers: { authorization: `Bearer ${f.token}` },
                payload: { serverId, environmentId: f.environmentId, expectedRevision: environment.revision,
                    requestKey: randomUUID(), teardownDeploymentIds: [] },
            });
            expect(response.statusCode, response.body).toBe(200);
            await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
            await finishPendingHostedAnalyticsEnvironmentErasures(process.env);
        } else {
            expect((await query(f, f, 'deleteActor')).json()).toEqual({ ok: true, result: { deleted: 2 + written } });
            expect((await query(f, f, 'deleteActor')).json()).toEqual({ ok: true, result: { deleted: 0 } });
        }
        expect(rows.size).toBe(0);
        const response = await send(sibling, 'another-visitor', 'replacement');
        expect(response.statusCode, response.body).toBe(written ? 429 : 200);
        expect(response.json()).toMatchObject(written
            ? { code: 'hosted_analytics_events_limit', current: 3 }
            : { accepted: 1 });
        expect(await usage(f)).toMatchObject({ settled: 3 });
        expect((await send(sibling, 'another-visitor', 'over-limit')).json())
            .toMatchObject({ code: 'hosted_analytics_events_limit', current: 3 });
    });

    it('erases a person and preserves the allowance of an unrelated in-flight insert', async () => {
        vi.stubEnv('HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST', '10');
        await start();
        const f = await fixture(false);
        const sibling = await fixture(false, f.ownerId);
        const send = (target: Fixture, id: string, visitor: string) =>
            ingest(target, {}, [{ id, name: 'purchase', actorId: visitor }]);
        expect((await send(f, 'identified', actorId)).statusCode).toBe(200);
        expect((await send(f, 'unrelated', 'someone-else')).statusCode).toBe(200);

        let release!: () => void;
        let started!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const inFlight = new Promise<void>(resolve => { started = resolve; });
        onInsert = async () => { started(); await held; };
        const arriving = send(f, 'unrelated-late', 'someone-else');
        try {
            await inFlight;
            const erased = await query(f, f, 'deleteActor');
            expect(erased.statusCode, erased.body).toBe(200);
            expect(erased.json()).toEqual({ ok: true, result: { deleted: 1 } });
            expect([...rows.values()].map(row => row.id)).toEqual(['unrelated']);
        } finally {
            release();
            await arriving;
        }
        const arrived = await arriving;
        expect(arrived.statusCode, arrived.body).toBe(200);
        expect(arrived.json()).toMatchObject({ accepted: 1 });
        expect([...rows.values()].map(row => row.id)).toEqual(['unrelated', 'unrelated-late']);

        const overLimit = await send(sibling, 'over-limit', 'someone-else');
        expect(overLimit.statusCode, overLimit.body).toBe(429);
        expect(overLimit.json()).toMatchObject({ code: 'hosted_analytics_events_limit', current: 3 });
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 3 });
    });

    it('erases and settles pseudonymous browser visits through the hosted route', async () => {
        const config = JSON.parse(env.HAPPIER_PLANS__CONFIG) as { plans: { limits: { hostedAnalyticsEventsPerMonth: number } }[] };
        config.plans[0]!.limits.hostedAnalyticsEventsPerMonth = 4;
        vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify(config));
        await start();
        const f = await fixture();
        const partition = hostedAnalyticsPartition(f.sourceId, f.environmentId);
        const pending = () => db.simpleCache.findMany({
            where: { key: { startsWith: hostedAnalyticsInFlightPrefix(partition) } }, select: { key: true },
        });
        const pin = { kind: 'test', testId: 'purchase', round: 1, allocationRevision: 1, version: 'A', visitorId: 'shared' };
        const second = { id: 'second-person', name: 'purchase', actorId: 'a'.repeat(64), versionContext: [pin] };
        const send = (events: readonly unknown[]) => app.inject({
            method: 'POST', url: `${endpoint}?key=${f.key}`, headers: { origin, 'user-agent': 'Mozilla/5.0' },
            payload: { events },
        });
        const forged = await send([{ ...second, versionContext: [{ ...pin, anonymous: true }] }]);
        expect(forged.statusCode, forged.body).toBe(400);
        expect(forged.json()).toMatchObject({ code: 'invalid_batch' });

        // Leave the actual insert claims outstanding after the store receives the rows.
        loseInsertResponse = true;
        onInsertStored = async () => {
            onReadExisting = async () => { throw new Error('connection lost during write verification'); };
        };
        const sendWithoutAcknowledgement = async (events: readonly unknown[]) => {
            const sent = await send(events);
            onReadExisting = undefined;
            expect(sent.statusCode, sent.body).toBe(503);
        };
        await sendWithoutAcknowledgement([
            { id: 'assigned', name: '$version', versionContext: [{ ...pin, outcome: 'assigned' }] },
            { id: 'shown', name: '$version', versionContext: [{ ...pin, outcome: 'shown' }] },
        ]);
        await sendWithoutAcknowledgement([{ id: 'signed', name: '$identify', actorId, versionContext: [pin] }]);
        const beforeSecond = new Set((await pending()).map(({ key }) => key));
        expect(beforeSecond.size).toBe(3);
        await sendWithoutAcknowledgement([second]);
        const secondClaims = (await pending()).filter(({ key }) => !beforeSecond.has(key));
        expect(secondClaims).toHaveLength(1);
        expect([...rows.values()].filter(({ id }) => id === 'assigned' || id === 'shown').map(({ actor_id }) => actor_id))
            .toEqual([expect.stringMatching(/^[a-f0-9]{64}$/u), expect.stringMatching(/^[a-f0-9]{64}$/u)]);

        const erased = await query(f, f, 'deleteActor');
        expect(erased.statusCode, erased.body).toBe(200);
        expect({
            deleted: erased.json().result.deleted,
            ids: [...rows.values()].map(({ id }) => id),
            claims: await pending(),
        }).toEqual({ deleted: 3, ids: [second.id], claims: secondClaims });
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 4 });
    });

    it('refuses oversized public payloads without reserving or writing any events', async () => {
        await start();
        const f = await fixture();
        const send = (events: unknown[]) => app.inject({ method: 'POST', url: `${endpoint}?key=${f.key}`,
            headers: { origin }, payload: { events } });
        expect((await send(Array.from({ length: limits.batchEvents + 1 }, () => ({ name: 'too-many' })))).statusCode).toBe(400);
        const event = await send([{ name: 'too-big', utm_source: 'x'.repeat(limits.eventBytes) }]);
        expect(event.statusCode).toBe(413);
        expect(event.json()).toMatchObject({ code: 'event_too_large' });
        const props = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`p${i}`, 'x'.repeat(500)]));
        const properties = await send([{ name: 'too-many-properties-bytes', properties: props }]);
        expect(properties.statusCode).toBe(413);
        expect(properties.json()).toMatchObject({ code: 'properties_too_large' });
        expect((await send([{ name: 'too-big', utm_source: 'x'.repeat(limits.bodyBytes) }])).statusCode).toBe(413);
        expect(await usage(f)).toBeNull();
        expect(writes).toHaveLength(0);
    });

    it('skips DNT and GPC before accounting and limits origin-less writes by IP', async () => {
        await start();
        const f = await fixture();
        for (const header of ['dnt', 'sec-gpc']) {
            const skipped = await ingest(f, { [header]: '1' });
            expect(skipped.statusCode).toBe(200);
            expect(skipped.json()).toEqual({ ok: true, accepted: 0, skipped: 'dnt' });
        }
        expect(await usage(f)).toBeNull();
        expect(writes).toHaveLength(0);
        expect((await ingest(f)).statusCode).toBe(200);
        const limited = await ingest(f);
        expect(limited.statusCode).toBe(429);
        expect(limited.json()).toMatchObject({ code: 'rate_limited' });
    });

    it('frees the last unit for a different event after a failed insert is proven absent', async () => {
        await start();
        const f = await fixture();
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
            clickhouseNowSeconds = Math.floor(Date.now() / 1000);
            const send = (...ids: string[]) => ingest(f, { origin }, ids.map(id => ({ id, name: 'purchase', actorId })));
            expect((await send('seed-one', 'seed-two')).statusCode).toBe(200);
            expect(await usage(f)).toMatchObject({ settled: 2 });
            expect(rows.size).toBe(2);

            failInsert = true;
            expect((await send('lost-a')).statusCode).toBe(503);
            expect(await usage(f)).toMatchObject({ settled: 3 });
            expect(rows.size).toBe(2);
            terminalInsertIds.add(lastInsertId);
            failInsert = false;
            vi.setSystemTime(new Date('2026-12-10T12:01:10Z'));
            clickhouseNowSeconds = Math.floor(Date.now() / 1000);

            const replacement = await send('fresh-b');
            expect(replacement.statusCode, replacement.body).toBe(200);
            expect(replacement.json()).toMatchObject({ ok: true, accepted: 1 });
            const probesAfterRecovery = quiescenceQueries;
            for (const id of ['fresh-c', 'lost-a']) {
                const refused = await send(id);
                expect(refused.statusCode, refused.body).toBe(429);
                expect(refused.json()).toMatchObject({ code: 'hosted_analytics_events_limit', limit: 3, current: 3 });
            }
            expect(quiescenceQueries).toBe(probesAfterRecovery);
            expect([...rows.values()].map(row => row.id)).toEqual(['seed-one', 'seed-two', 'fresh-b']);
            expect(await usage(f)).toMatchObject({ settled: 3 });
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['absent first', 'unknown first'] as const)(
        'refunds a proven absent insert while another insert is unknown (%s)',
        async order => {
            await start();
            const f = await fixture();
            const send = (id: string) => ingest(f, { origin }, [{ id, name: 'purchase', actorId }]);
            const claims = () => db.simpleCache.count({ where: {
                key: { startsWith: hostedAnalyticsInFlightPrefix(hostedAnalyticsPartition(f.sourceId, f.environmentId)) },
            } });
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
                clickhouseNowSeconds = Math.floor(Date.now() / 1000);
                expect((await send('seed')).statusCode).toBe(200);

                const eventIds = ['event-one', 'event-two'] as const;
                const unknownEvent = order === 'absent first' ? eventIds[1] : eventIds[0];
                const queryIds: string[] = [];
                for (const id of eventIds) {
                    const unknown = id === unknownEvent;
                    failInsert = !unknown;
                    loseInsertResponse = unknown;
                    onInsertStored = unknown ? async () => {
                        onReadExisting = async () => { throw new Error('connection lost during write verification'); };
                    } : undefined;
                    expect((await send(id)).statusCode).toBe(503);
                    queryIds.push(lastInsertId);
                    if (unknown) runningInsertIds.add(lastInsertId);
                    onReadExisting = undefined;
                }
                expect(await claims()).toBe(2);
                expect(await usage(f)).toMatchObject({ settled: 3 });

                failInsert = false;
                loseInsertResponse = false;
                onInsertStored = undefined;
                vi.setSystemTime(new Date('2026-12-10T12:01:10Z'));
                clickhouseNowSeconds = Math.floor(Date.now() / 1000);
                queryLogUnavailable = true;
                const replacement = await send('replacement');
                expect(processLookups).toContainEqual(queryIds);
                expect(replacement.statusCode, replacement.body).toBe(200);
                expect(replacement.json()).toMatchObject({ ok: true, accepted: 1 });
                expect(await claims()).toBe(1);
                expect(await usage(f)).toMatchObject({ settled: 3 });

                const unknownQuery = queryIds[eventIds.indexOf(unknownEvent)]!;
                runningInsertIds.delete(unknownQuery);
                terminalInsertIds.add(unknownQuery);
                queryLogUnavailable = false;
                const refused = await send('extra');
                expect(refused.statusCode, refused.body).toBe(429);
                expect(refused.json()).toMatchObject({ code: 'hosted_analytics_events_limit', current: 3 });
                expect(await claims()).toBe(0);
                for (const id of ['seed', unknownEvent, 'replacement']) {
                    const replay = await send(id);
                    expect(replay.statusCode, replay.body).toBe(200);
                    expect(replay.json()).toMatchObject({ ok: true, accepted: 0 });
                }
                expect(await usage(f)).toMatchObject({ settled: 3 });
                expect(writes.flatMap(batch => batch.map(row => row.id))).toEqual(['seed', unknownEvent, 'replacement']);
                expect([...rows.values()].map(row => row.id)).toEqual(['seed', unknownEvent, 'replacement']);
            } finally {
                vi.useRealTimers();
            }
        },
    );

    it('keeps the last unit charged while a failed insert may still be running', async () => {
        await start();
        const f = await fixture();
        const send = (...ids: string[]) => ingest(f, { origin }, ids.map(id => ({ id, name: 'purchase', actorId })));
        expect((await send('first', 'second')).statusCode).toBe(200);
        failInsert = true;
        expect((await send('possibly-running')).statusCode).toBe(503);
        runningInsertIds.add(lastInsertId);
        clickhouseNowSeconds += 70;
        const refused = await send('distinct');
        expect(refused.statusCode, refused.body).toBe(429);
        expect(refused.json()).toMatchObject({ code: 'hosted_analytics_events_limit', current: 3 });
        expect(rows.size).toBe(2);
        expect(await usage(f)).toMatchObject({ settled: 3 });
    });

    it.each([false, true])('settles a stored insert without releasing its unit (partial batch: %s)', async partial => {
        await start();
        const f = await fixture();
        const send = (...ids: string[]) => ingest(f, { origin }, ids.map(id => ({ id, name: 'purchase', actorId })));
        const claims = () => db.simpleCache.count({ where: {
            key: { startsWith: hostedAnalyticsInFlightPrefix(hostedAnalyticsPartition(f.sourceId, f.environmentId)) },
        } });
        expect((await send(...(partial ? ['seed'] : ['seed-one', 'seed-two']))).statusCode).toBe(200);
        loseInsertResponse = true;
        if (partial) rejectInsertAfter = 1;
        onInsert = async () => {
            onReadExisting = async () => { throw new Error('connection lost during write verification'); };
        };
        expect((await send(...(partial ? ['stored', 'absent'] : ['stored']))).statusCode).toBe(503);
        expect(await claims()).toBe(partial ? 2 : 1);
        expect(await usage(f)).toMatchObject({ settled: 3 });
        onReadExisting = undefined;
        onInsert = undefined;
        loseInsertResponse = false;
        rejectInsertAfter = undefined;
        terminalInsertIds.add(lastInsertId);
        const replacement = await send('replacement');
        expect(replacement.statusCode, replacement.body).toBe(partial ? 200 : 429);
        expect(await claims()).toBe(0);
        expect(await usage(f)).toMatchObject({ settled: 3 });
        expect(rows.size).toBe(3);
        const probesAfterRecovery = quiescenceQueries;
        expect((await send('one-too-many')).statusCode).toBe(429);
        expect(quiescenceQueries).toBe(probesAfterRecovery);
    });

    it.each(['account', 'team'] as const)('settles claims across Environments for only the capped %s payer', async ownerKind => {
        await start();
        const f = await fixture();
        const second = await fixture(true, f.ownerId);
        const other = await fixture();
        let scopedUsage = () => usage(f);
        if (ownerKind === 'team') {
            const team = await db.team.create({ data: { name: 'Shared analytics', paidSeats: 1 } });
            await db.teamMembership.create({ data: {
                teamId: team.id, accountId: f.ownerId, role: 'owner', status: 'active',
            } });
            await db.projectSource.updateMany({ where: { id: { in: [f.sourceId, second.sourceId] } },
                data: { owner: { kind: 'team', teamId: team.id } } });
            scopedUsage = () => db.hostedUsageBucket.findFirst({ where: {
                ownerKind: 'team', ownerId: team.id, metric: 'analytics_events',
            } });
        }
        const send = (target: Fixture, ...ids: string[]) =>
            ingest(target, { origin }, ids.map(id => ({ id, name: 'purchase', actorId })));
        expect((await send(f, 'first', 'second')).statusCode).toBe(200);
        failInsert = true;
        expect((await send(other, 'other-payer-failed')).statusCode).toBe(503);
        terminalInsertIds.add(lastInsertId);
        expect((await send(second, 'shared-payer-failed')).statusCode).toBe(503);
        terminalInsertIds.add(lastInsertId);
        expect(await scopedUsage()).toMatchObject({ settled: 3 });
        const otherClaims = () => db.simpleCache.findMany({
            where: { key: { startsWith: hostedAnalyticsInFlightPrefix(hostedAnalyticsPartition(other.sourceId, other.environmentId)) } },
        });
        const before = await otherClaims();
        expect(before).toHaveLength(1);
        failInsert = false;

        const responses = await Promise.all([send(f, 'fresh-one'), send(second, 'fresh-two')]);
        expect(responses.map(response => response.statusCode).sort()).toEqual([200, 429]);
        expect(responses.find(response => response.statusCode === 429)?.json())
            .toMatchObject({ code: 'hosted_analytics_events_limit', current: 3 });
        expect(await scopedUsage()).toMatchObject({ settled: 3 });
        expect(await usage(other)).toMatchObject({ settled: 1 });
        expect(await otherClaims()).toEqual(before);
        expect((await send(second, 'shared-payer-failed')).statusCode).toBe(429);
        expect(rows.size).toBe(3);
    });

    it('commits single-step usage before ClickHouse, refuses at cap and releases on store failure', async () => {
        await start();
        const f = await fixture();
        failInsert = true;
        onInsert = async () => {
            expect(await usage(f)).toMatchObject({ reserved: 0, settled: 2 });
            terminalInsertIds.add(lastInsertId);
        };
        const two = [{ name: 'one', actorId }, { name: 'two', actorId }];
        const failed = await ingest(f, { origin }, two);
        expect(failed.statusCode).toBe(503);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 0 });
        failInsert = false;
        onInsert = async () => {
            expect(await usage(f)).toMatchObject({ reserved: 0, settled: 2 });
            const concurrent = await ingest(f, { origin }, two);
            expect(concurrent.statusCode).toBe(429);
            expect(concurrent.json()).toMatchObject({ code: 'hosted_analytics_events_limit', limit: 3, current: 2 });
        };
        expect((await ingest(f, { origin }, two)).statusCode).toBe(200);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 2 });
        onInsert = undefined;
        const four = ['a', 'b', 'c', 'd'].map(name => ({ name, actorId }));
        const larger = await ingest(f, { origin }, four);
        expect(larger.statusCode).toBe(429);
        expect(larger.json()).toMatchObject({ code: 'hosted_analytics_events_limit', limit: 3, current: 2 });
    });

    it.each(['469', '16'])('refunds a confirmed ClickHouse rejection with exception code %s before replay', async code => {
        await start();
        const f = await fixture();
        expect((await ingest(f, { origin }, [{ name: 'one', actorId }, { name: 'two', actorId }])).statusCode).toBe(200);
        rejectInsertAfter = 0;
        insertExceptionCode = code;
        queryLogUnavailable = true;
        const rejected = [{ id: 'check-constraint-rejection', name: 'purchase', actorId }];
        for (let attempt = 0; attempt < 2; attempt++) {
            const response = await ingest(f, { origin }, rejected);
            expect(response.statusCode).toBe(503);
            expect(response.json()).toMatchObject({ code: 'analytics_store_unavailable' });
            expect(rows.size).toBe(2);
            expect(await usage(f)).toMatchObject({ reserved: 0, settled: 2 });
        }
        expect(quiescenceQueries).toBe(0);
        rejectInsertAfter = undefined;
        const next = await ingest(f, { origin }, [{ id: 'after-rejection', name: 'purchase', actorId }]);
        expect(next.json()).toMatchObject({ ok: true, accepted: 1 });
        expect(rows.size).toBe(3);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 3 });
    });

    it('refunds only absent rows when a constraint rejects a later ClickHouse block', async () => {
        await start();
        const f = await fixture();
        rejectInsertAfter = 1;
        const events = [{ id: 'committed-block', name: 'one', actorId }, { id: 'rejected-block', name: 'two', actorId }];
        expect((await ingest(f, { origin }, events)).statusCode).toBe(503);
        expect(rows.size).toBe(1);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
        rejectInsertAfter = undefined;
        expect((await ingest(f, { origin }, events)).json()).toMatchObject({ ok: true, accepted: 1 });
        expect(rows.size).toBe(2);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 2 });
    });

    it.each([
        { availability: 'available', unavailable: false },
        { availability: 'unavailable', unavailable: true },
    ])('cleans up a stored event after a lost response with the query log $availability', async ({ unavailable }) => {
        await start();
        const f = await fixture();
        const events = [{ id: 'lost-insert-response', name: 'purchase', actorId }];
        queryLogUnavailable = unavailable;
        loseInsertResponse = true;
        const original = await ingest(f, { origin }, events);
        expect(original.statusCode).toBe(503);
        expect(writes).toHaveLength(1);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });

        terminalInsertIds.add(lastInsertId);
        loseInsertResponse = false;
        const retry = await ingest(f, { origin }, events);
        expect(retry.statusCode, retry.body).toBe(200);
        expect(retry.json()).toMatchObject({ ok: true, accepted: 0 });
        expect(writes).toHaveLength(1);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
        expect(await db.simpleCache.count({
            where: { key: { startsWith: `hosted-analytics.inflight.v1:source:${f.sourceId}:${f.environmentId}:event:` } },
        })).toBe(0);
    });

    it('refunds the original billing period when a recovered write is confirmed absent', async () => {
        await start();
        const f = await fixture();
        const events = [{ id: 'absent-insert-response', name: 'purchase', actorId }];
        const bucket = (period: string) => db.hostedUsageBucket.findFirst({
            where: { ownerKind: 'account', ownerId: f.ownerId, metric: 'analytics_events', period },
        });
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(new Date('2026-04-30T23:59:50Z'));
            clickhouseNowSeconds = Math.floor(Date.now() / 1000);
            failInsert = true;
            expect((await ingest(f, { origin }, events)).statusCode).toBe(503);
            expect(await bucket('2026-04')).toMatchObject({ settled: 1 });

            terminalInsertIds.add(lastInsertId);
            vi.setSystemTime(new Date('2026-05-01T00:01:00Z'));
            clickhouseNowSeconds = Math.floor(Date.now() / 1000);
            failInsert = false;
            expect((await ingest(f, { origin }, [{ name: 'unrelated', actorId }])).statusCode).toBe(200);
            failInsert = true;
            onInsert = async () => { terminalInsertIds.add(lastInsertId); };
            const retry = await ingest(f, { origin }, events);
            expect(retry.statusCode, retry.body).toBe(503);
            expect(writes).toEqual([[expect.objectContaining({ name: 'unrelated' })]]);
            expect(await bucket('2026-04')).toMatchObject({ settled: 0 });
            expect(await bucket('2026-05')).toMatchObject({ settled: 1 });
        } finally {
            vi.useRealTimers();
        }
    });

    it('deduplicates retried batches durably across fresh service instances without double-charging HostedUsageBucket', async () => {
        await start();
        const f = await fixture();
        for (let attempt = 0; attempt < 2; attempt++) {
            expect((await ingest(f, { origin, 'idempotency-key': 'retry-batch' })).statusCode).toBe(200);
        }
        expect(writes).toHaveLength(1);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
        expect((await query(f)).json()).toMatchObject({ result: { totalEvents: 1 } });
        // Simulate server restart / second API instance: fresh Fastify + service has no process-local state.
        await app.close();
        await start();
        expect((await ingest(f, { origin, 'idempotency-key': 'retry-batch' })).statusCode).toBe(200);
        expect(writes).toHaveLength(1);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
        // A second distinct event still fits inside the cap because retries did not double-charge.
        const second = [{ id: 'evt-second', name: 'purchase', actorId }];
        expect((await ingest(f, { origin }, second)).statusCode).toBe(200);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 2 });
        // Retrying the same client-generated event id on a fresh instance also does not burn quota.
        await app.close();
        await start();
        expect((await ingest(f, { origin }, second)).statusCode).toBe(200);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 2 });
        expect((await query(f)).json()).toMatchObject({ result: { totalEvents: 2 } });
    });

    it('meters events in a single settle-immediately step without a follow-up settlement transaction', async () => {
        await start();
        const f = await fixture();
        const bucketMod = await import('@/app/plans/hostedUsageBucket');
        const settleSpy = vi.spyOn(bucketMod, 'settleHostedUsageBucketInTx');
        try {
            const first = await ingest(f, { origin, 'idempotency-key': 'single-step-batch' });
            expect(first.statusCode).toBe(200);
            expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
            expect(settleSpy).not.toHaveBeenCalled();
            // Retry sees the persisted event in ClickHouse and does not double-charge.
            const retry = await ingest(f, { origin, 'idempotency-key': 'single-step-batch' });
            expect(retry.statusCode).toBe(200);
            expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
            expect(settleSpy).not.toHaveBeenCalled();
        } finally {
            settleSpy.mockRestore();
        }
    });

    it('deduplicates sequential retries with the same event ID via ClickHouse existingEventIds without double-charging HostedUsageBucket', async () => {
        await start();
        const f = await fixture();
        const r1 = await ingest(f, { origin, 'idempotency-key': 'sequential-retry' });
        const r2 = await ingest(f, { origin, 'idempotency-key': 'sequential-retry' });
        expect(r1.statusCode).toBe(200);
        expect(r2.statusCode).toBe(200);
        expect(r2.json()).toMatchObject({ ok: true, accepted: 0 });
        expect(writes).toHaveLength(1);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
        expect((await query(f)).json()).toMatchObject({ result: { totalEvents: 1 } });
    });

    it('charges one event once when its duplicate arrives before the first ClickHouse insert', async () => {
        await start();
        const f = await fixture();
        const event = [{ id: 'concurrent-event', name: 'purchase', actorId }];
        const secondReplica = createAuthenticatedTestApp({ authentication: 'real' });
        registerHostedAnalyticsRoutes(secondReplica);
        const retry = () => secondReplica.inject({
            method: 'POST', url: `${endpoint}?key=${f.key}`, headers: { origin }, payload: { events: event },
        });
        onInsert = async () => {
            onInsert = undefined;
            const duplicate = await retry();
            expect(duplicate.statusCode, duplicate.body).toBe(503);
            expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
        };
        try {
            const first = await ingest(f, { origin }, event);
            expect(first.statusCode, first.body).toBe(200);
            const settledRetry = await retry();
            expect(settledRetry.statusCode, settledRetry.body).toBe(200);
            expect(settledRetry.json()).toMatchObject({ ok: true, accepted: 0 });
            expect(writes).toHaveLength(1);
            expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
            expect((await query(f)).json()).toMatchObject({ result: { totalEvents: 1 } });
        } finally {
            await secondReplica.close();
        }
    });

    it.each([
        { batch: 'mixed', winnerIds: ['same'], accepted: 1 },
        { batch: 'all duplicates', winnerIds: ['same', 'unique'], accepted: 0 },
    ])('admits a delayed $batch batch within the remaining allowance', async ({ winnerIds, accepted }) => {
        await start();
        const f = await fixture();
        const send = (...ids: string[]) => ingest(f, { origin }, ids.map(id => ({ id, name: 'purchase', actorId })));

        let eventLookups = 0;
        onReadExisting = async () => { eventLookups++; };
        const seed = await send('seed');
        expect(seed.statusCode, seed.body).toBe(200);
        expect(seed.json()).toMatchObject({ ok: true, accepted: 1 });
        expect(eventLookups).toBe(2);

        onReadExisting = async () => {
            // The delayed sender already captured its first lookup result.
            onReadExisting = undefined;
            const winner = await send(...winnerIds);
            expect(winner.statusCode, winner.body).toBe(200);
            expect(winner.json()).toMatchObject({ ok: true, accepted: winnerIds.length });
            expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 + winnerIds.length });
        };
        const delayed = await send('same', 'unique');
        expect(delayed.statusCode, delayed.body).toBe(200);
        expect(delayed.json()).toMatchObject({ ok: true, accepted });
        expect(writes.flatMap(batch => batch.map(row => row.id))).toEqual(['seed', 'same', 'unique']);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 3 });

        const excess = await send('excess');
        expect(excess.statusCode, excess.body).toBe(429);
        expect(excess.json()).toMatchObject({ code: 'hosted_analytics_events_limit', limit: 3, current: 3 });
        expect(rows.size).toBe(3);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 3 });
    });

    it.each(['none', 'test', 'mixed'] as const)('admits a delayed batch after an allowance refund and a late overlap (evidence: %s)', async evidence => {
        const withEvidence = evidence !== 'none';
        await start();
        const f = await fixture();
        const key = 'counted-overlap';
        const readCountedPlan = async () => (await db.deploymentVersion.findUniqueOrThrow({
            where: { environmentId_key: { environmentId: f.environmentId, key } },
            select: { countedPlan: true },
        })).countedPlan;
        let versionContext: readonly object[] | undefined;
        if (withEvidence) {
            vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
            vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
            await registerDeploymentRoutes(app);
            const base = `/v1/deployments/environments/${f.environmentId}/versions`;
            const write = (operation: string, input: object) => app.inject({ method: 'POST', url: `${base}/${operation}`,
                headers: { authorization: `Bearer ${f.token}` }, payload: { serverId, environmentId: f.environmentId, key, ...input },
            });
            const saved = await write('save', { expectedRevision: null, serving: {
                versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } },
                    { id: 'b', value: { kind: 'text', text: 'Alternative' } }],
                originalVersionId: 'a', rules: [{ id: 'rollout', kind: 'everyone', versionId: 'a', off: true }],
                allowedOrigins: [],
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            const now = Date.now();
            const started = await write('start', { expectedRevision: 1, ruleId: 'rollout',
                shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
                newVisitorsUntilMs: now + 60_000, resultOnMs: now + 120_000,
                counted: { kind: 'hosted', decision: 'manual', comparison: {
                    versions: [{ version: 'a', share: 5000, needed: 50 }, { version: 'b', share: 5000, needed: 50 }],
                    goal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 60_000,
                        step: { event: 'purchase' } },
                    furtherGoals: [], limits: [],
                } },
            });
            expect(started.statusCode, started.body).toBe(200);
            const answer = await app.inject({ method: 'POST', url: `${base}/answer`,
                payload: { path: '/', consent: 'allowed', visitorId: 'overlapping-visitor' },
            });
            expect(answer.statusCode, answer.body).toBe(200);
            const { testId, versionId, visitorId, allocationRevision } = answer.json().versions[0].assignment;
            versionContext = [{ kind: 'test', testId, round: started.json().round, version: versionId, visitorId, allocationRevision },
                ...(evidence === 'mixed' ? [{ kind: 'flag', key, revision: started.json().revision,
                    version: versionId, visitorId, outcome: 'assigned' }] : [])];
        }
        const originalPlan = withEvidence ? await readCountedPlan() : undefined;
        const send = (...ids: string[]) => ingest(f, { origin }, ids.map(id => ({
            id, name: 'purchase', actorId, versionContext,
        })));

        failInsert = true;
        const lost = await ingest(f, { origin }, [{ id: 'absent', name: 'purchase', actorId }]);
        expect(lost.statusCode, lost.body).toBe(503);
        expect(rows.size).toBe(0);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
        failInsert = false;
        terminalInsertIds.add(lastInsertId);

        onReadExisting = async () => {
            // Intake's first lookup sees nothing while the absent insert still holds one unit.
            onReadExisting = async () => {
                // Settlement verifies that the terminal insert wrote nothing.
                onReadExisting = async () => {
                    // The corrective lookup already took its empty snapshot.
                    onReadExisting = undefined;
                    expect(await usage(f)).toMatchObject({ reserved: 0, settled: 0 });
                    const overlap = await send('x');
                    expect(overlap.statusCode, overlap.body).toBe(200);
                    expect(overlap.json()).toMatchObject({ ok: true, accepted: 1 });
                    expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
                };
            };
        };

        const delayed = await send('x', 'y', 'z');
        const resultingPlan = withEvidence ? await readCountedPlan() : undefined;
        expect({ status: delayed.statusCode, plan: resultingPlan }, delayed.body).toEqual({ status: 200, plan: originalPlan });
        expect(delayed.json()).toMatchObject({ ok: true, accepted: 2 });
        const replay = await send('x', 'y', 'z');
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toMatchObject({ ok: true, accepted: 0 });
        const excess = await send('extra');
        expect(excess.statusCode, excess.body).toBe(429);
        expect(excess.json()).toMatchObject({ code: 'hosted_analytics_events_limit', current: 3, limit: 3 });
        if (withEvidence) expect(await readCountedPlan()).toMatchObject({ comparison: { gaps: [{ reason: 'monthly-allowance' }] } });
        expect(writes.flatMap(batch => batch.map(row => row.id))).toEqual(['x', 'y', 'z']);
        expect(rows.size).toBe(3);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 3 });
    });

    it('admits the last distinct event when two overlapping sends complete during admission', async () => {
        await start();
        const f = await fixture();
        const send = (...ids: string[]) => ingest(f, { origin }, ids.map(id => ({ id, name: 'purchase', actorId })));

        onReadExisting = async () => {
            // The first lookup has captured an empty result.
            onReadExisting = undefined;
            const first = await send('first');
            expect(first.statusCode, first.body).toBe(200);
            expect(first.json()).toMatchObject({ ok: true, accepted: 1 });
            expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });

            // The corrective lookup sees the first event before the second send completes.
            onReadExisting = async () => {
                onReadExisting = undefined;
                const second = await send('second');
                expect(second.statusCode, second.body).toBe(200);
                expect(second.json()).toMatchObject({ ok: true, accepted: 1 });
                expect(await usage(f)).toMatchObject({ reserved: 0, settled: 2 });
            };
        };

        const delayed = await send('first', 'second', 'last');
        expect(delayed.statusCode, delayed.body).toBe(200);
        expect(delayed.json()).toMatchObject({ ok: true, accepted: 1 });

        const replay = await send('first', 'second', 'last');
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toMatchObject({ ok: true, accepted: 0 });

        const excess = await send('excess');
        expect(excess.statusCode, excess.body).toBe(429);
        expect(excess.json()).toMatchObject({ code: 'hosted_analytics_events_limit', limit: 3, current: 3 });
        expect(writes.flatMap(batch => batch.map(row => row.id))).toEqual(['first', 'second', 'last']);
        expect(rows.size).toBe(3);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 3 });
    });

    it('does not charge a delayed retry whose prepared claim was taken over', async () => {
        await start();
        const f = await fixture();
        const event = [{ id: 'prepared-retry', name: 'purchase', actorId }];
        const submit = () => ingest(f, { origin }, event);
        onReadExisting = async () => {
            onReadExisting = undefined;
            const retry = await submit();
            expect(retry.statusCode, retry.body).toBe(200);
            expect(retry.json()).toMatchObject({ ok: true, accepted: 1 });
        };
        const delayed = await submit();
        expect(delayed.statusCode, delayed.body).toBe(200);
        expect(delayed.json()).toMatchObject({ ok: true, accepted: 0 });
        expect(writes).toHaveLength(1);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
    });

    it.each([
        { batch: 'all-duplicate', distinct: false, expire: false },
        { batch: 'mixed', distinct: true, expire: false },
        { batch: 'all-duplicate after the write deadline', distinct: false, expire: true },
    ])('charges each stored visit once when the third sender batch is $batch', async ({ distinct, expire }) => {
        await start();
        const f = await fixture();
        const visit = { id: 'shared-visit', name: '$pageview', actorId };
        const distinctVisit = { ...visit, id: 'distinct-visit' };
        const submit = () => ingest(f, { origin }, [visit]);
        const replies: Array<[number, number]> = [];

        onReadExisting = async () => {
            // The first sender's read has captured an empty result. Let the second sender finish first.
            onReadExisting = undefined;
            const second = await submit();
            replies.push([second.statusCode, second.json().accepted]);

            // The first sender has now charged again and is waiting on its second read.
            onReadExisting = async () => {
                onReadExisting = undefined;
                if (expire) clickhouseNowSeconds += 61;
                const third = await ingest(f, { origin }, distinct ? [visit, distinctVisit] : [visit]);
                replies.push([third.statusCode, third.json().accepted]);
            };
        };
        const first = await submit();
        replies.push([first.statusCode, first.json().accepted]);

        const expectedIds = distinct ? [visit.id, distinctVisit.id] : [visit.id];
        expect(replies).toEqual([[200, 1], [200, expectedIds.length - 1], [200, 0]]);
        expect([...rows.values()].map(row => row.id)).toEqual(expectedIds);
        expect(writes.flatMap(batch => batch.map(row => row.id))).toEqual(expectedIds);
        expect(await db.simpleCache.count({ where: { OR: [
            { key: { startsWith: `hosted-analytics.inflight.v1:source:${f.sourceId}:${f.environmentId}:` } },
            { key: { startsWith: `hosted-analytics.quiescence.v1:source:${f.sourceId}:${f.environmentId}:` } },
        ] } })).toBe(0);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: expectedIds.length });
    });

    it('preserves the distinct write and releases duplicate usage when the first refund fails', async () => {
        await start();
        const f = await fixture();
        const send = (...ids: string[]) => ingest(f, { origin }, ids.map(id => ({ id, name: 'purchase', actorId })));
        let failRefund = false;
        let next: { status: number; accepted?: number } | undefined;
        let settledBeforeNext: number | undefined;
        let reservedBeforeNext: number | undefined;
        const stop = observeSqliteRequests({ before: request => {
            if (failRefund && request.model === 'SimpleCache' && request.action === 'deleteMany' && request.transactionId) {
                failRefund = false;
                throw new Error('refund database write failed');
            }
        } });
        try {
            onReadExisting = async () => {
                onReadExisting = undefined;
                expect((await send('same')).json()).toMatchObject({ accepted: 1 });
                onReadExisting = async () => {
                    onReadExisting = undefined;
                    failRefund = true;
                    onInsertStored = async () => {
                        onInsertStored = undefined;
                        terminalInsertIds.add(lastInsertId);
                        const bucket = await usage(f);
                        settledBeforeNext = bucket?.settled;
                        reservedBeforeNext = bucket?.reserved;
                        const response = await send('distinct-next');
                        next = { status: response.statusCode, accepted: response.json().accepted };
                    };
                };
            };
            const response = await send('same', 'unique');
            expect(failRefund).toBe(false);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ accepted: 1 });
            expect(next).toEqual({ status: 200, accepted: 1 });
            expect({ reservedBeforeNext, settledBeforeNext }).toEqual({ reservedBeforeNext: 0, settledBeforeNext: 2 });
            expect(writes.map(batch => batch.map(row => row.id))).toEqual([['same'], ['unique'], ['distinct-next']]);
            const replay = await send('same');
            expect(replay.statusCode).toBe(200);
            expect(replay.json()).toMatchObject({ accepted: 0 });
            expect((await send('over-cap')).statusCode).toBe(429);
            expect(await usage(f)).toMatchObject({ reserved: 0, settled: 3 });
            expect([...rows.values()].map(row => row.id)).toEqual(['same', 'unique', 'distinct-next']);
        } finally {
            stop();
        }
    });

    it('keeps prepaid replay custody while a different request hits the cap', async () => {
        await start();
        const f = await fixture();
        const send = (...ids: string[]) => ingest(f, { origin }, ids.map(id => ({ id, name: 'purchase', actorId })));
        expect((await send('seed')).json()).toMatchObject({ accepted: 1 });
        failInsert = true;
        expect((await send('prepaid')).statusCode).toBe(503);
        const previous = lastInsertId;
        terminalInsertIds.add(previous);
        failInsert = false;
        onReadExisting = async () => {
            onReadExisting = undefined;
            onReadExisting = async () => {
                onReadExisting = undefined;
                const challenger = await send('challenger');
                expect(challenger.statusCode, challenger.body).toBe(429);
            };
        };
        const replay = await send('prepaid', 'fresh');
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toMatchObject({ accepted: 2 });
        expect(writes.map(batch => batch.map(row => row.id))).toEqual([['seed'], ['prepaid', 'fresh']]);
        expect(await usage(f)).toMatchObject({ settled: 3, reserved: 0 });
    });

    it('keeps the duplicate claim when only the other sender has a terminal record', async () => {
        await start();
        const f = await fixture();
        const send = (...ids: string[]) => ingest(f, { origin }, ids.map(id => ({ id, name: 'purchase', actorId })));
        const partition = hostedAnalyticsPartition(f.sourceId, f.environmentId);
        const where = { key: { startsWith: hostedAnalyticsInFlightPrefix(partition) } };
        const beforeDispatch = { OR: [where, { key: { startsWith: hostedAnalyticsQuiescencePrefix(partition) } }] };
        const readClaims = () => db.simpleCache.findMany({
            where: beforeDispatch, select: { key: true, value: true, createdAt: true },
        });
        expect((await send('seed')).json()).toMatchObject({ accepted: 1 });
        let interrupted: Awaited<ReturnType<typeof readClaims>> = [];
        onReadExisting = async () => {
            onReadExisting = undefined;
            expect((await send('same')).json()).toMatchObject({ accepted: 1 });
            terminalInsertIds.add(lastInsertId);
            onReadExisting = async () => {
                onReadExisting = undefined;
                interrupted = await readClaims();
                expect(await usage(f)).toMatchObject({ settled: 3, reserved: 0 });
            };
        };
        expect((await send('same')).json()).toMatchObject({ accepted: 0 });
        expect(interrupted.filter(({ key }) => key.startsWith(hostedAnalyticsInFlightPrefix(partition)))).toHaveLength(1);
        expect(interrupted.some(({ key }) => key.startsWith(hostedAnalyticsQuiescencePrefix(partition)))).toBe(true);
        const afterRefund = new Set((await readClaims()).map(({ key }) => key));
        // Restore the exact metering state that survives an exit before the sender could refund.
        await db.simpleCache.createMany({ data: interrupted.filter(({ key }) => !afterRefund.has(key)) });
        await db.hostedUsageBucket.updateMany({ where: { ownerId: f.ownerId, metric: 'analytics_events' }, data: { settled: { increment: 1 } } });
        clickhouseNowSeconds += 61;
        expect((await send('distinct')).statusCode).toBe(429);
        expect(writes.map(batch => batch.map(row => row.id))).toEqual([['seed'], ['same']]);
        expect(await db.simpleCache.count({ where })).toBe(1);
        expect(await usage(f)).toMatchObject({ settled: 3, reserved: 0 });
    });


    it.each(['duplicate only', 'erasure only', 'erasure after refund'] as const)(
        'settles each stored event once with %s across a month boundary',
        async order => {
            await start();
            const f = await fixture();
            const visit = { id: 'shared-visit', name: '$pageview', actorId };
            const submit = () => ingest(f, { origin }, [visit]);
            const erase = async () => {
                const token = await createAccountTokenForTests(f.ownerId, { kind: 'account', authority: 'present_user' });
                const response = await query({ ...f, token }, f, 'deleteActor');
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ result: { deleted: 1 } });
            };
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                const nextMonth = () => {
                    vi.setSystemTime(new Date('2026-05-01T00:00:01Z'));
                    clickhouseNowSeconds = Math.floor(Date.now() / 1000);
                };
                if (order === 'erasure only') {
                    nextMonth();
                    const writer = await submit();
                    expect(writer.json()).toMatchObject({ accepted: 1 });
                    await erase();
                } else {
                    vi.setSystemTime(new Date('2026-04-30T23:59:50Z'));
                    clickhouseNowSeconds = Math.floor(Date.now() / 1000);
                    onReadExisting = async () => {
                        onReadExisting = undefined;
                        nextMonth();
                        const writer = await submit();
                        expect(writer.statusCode, writer.body).toBe(200);
                        expect(writer.json()).toMatchObject({ accepted: 1 });
                    };
                    const duplicate = await submit();
                    expect(duplicate.statusCode, duplicate.body).toBe(200);
                    expect(duplicate.json()).toMatchObject({ accepted: 0 });
                    if (order === 'erasure after refund') await erase();
                }

                expect(rows.size).toBe(order === 'duplicate only' ? 1 : 0);
                expect(writes).toEqual([[expect.objectContaining({ id: visit.id })]]);
                const buckets = await db.hostedUsageBucket.findMany({
                    where: { ownerKind: 'account', ownerId: f.ownerId, metric: 'analytics_events' },
                    orderBy: { period: 'asc' },
                });
                expect(buckets).toMatchObject([
                    ...(order === 'erasure only' ? [] : [{ period: '2026-04', reserved: 0, settled: 0 }]),
                    { period: '2026-05', reserved: 0, settled: 1 },
                ]);
                const next = await ingest(f, { origin }, ['distinct-one', 'distinct-two'].map(id => ({
                    id, name: 'purchase', actorId: 'another-visitor',
                })));
                expect(next.statusCode, next.body).toBe(200);
                expect(next.json()).toMatchObject({ accepted: 2 });
            } finally {
                vi.useRealTimers();
            }
        },
    );
    it('stores and charges every visit when different batches arrive together', async () => {
        await start();
        const f = await fixture();
        const visitors = 3;
        // Hold every batch at its first lookup, so all of them have read before any of them is admitted.
        let waiting = 0;
        let release!: () => void;
        const together = new Promise<void>(resolve => { release = resolve; });
        onReadExisting = async () => {
            if (++waiting === visitors) release();
            await together;
        };
        const responses = await Promise.all(Array.from({ length: visitors }, (_, visitor) =>
            ingest(f, { origin }, [{ id: `visit-${visitor}`, name: '$pageview', actorId: `visitor-${visitor}` }])));
        expect(responses.map(response => [response.statusCode, response.json().accepted]))
            .toEqual(Array.from({ length: visitors }, () => [200, 1]));
        expect(rows.size).toBe(visitors);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: visitors });
        expect((await query(f)).json()).toMatchObject({ result: { totalEvents: visitors } });
    });

    it('replays an expired submitted event without a second charge or a refund from the old attempt', async () => {
        await start();
        const f = await fixture();
        const event = [{ id: 'orphaned-submission', name: 'purchase', actorId }];
        const submit = () => ingest(f, { origin }, event);
        let started!: () => void;
        let release!: () => void;
        const dispatched = new Promise<void>(resolve => { started = resolve; });
        const suspended = new Promise<void>(resolve => { release = resolve; });
        onInsert = async () => { onInsert = undefined; started(); await suspended; };
        const original = submit();
        await dispatched;
        const clock = vi.spyOn(Date, 'now');
        try {
            expect((await submit()).statusCode).toBe(503);
            clickhouseNowSeconds += 61;
            clock.mockReturnValue(clickhouseNowSeconds * 1000);
            const retry = await submit();
            expect(retry.statusCode, retry.body).toBe(200);
            expect(retry.json()).toMatchObject({ ok: true, accepted: 1 });
        } finally {
            clock.mockRestore();
            release();
            expect((await original).statusCode).toBe(503);
        }
        expect(writes).toHaveLength(1);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
    });

    it('deduplicates a written event whose process stopped before removing its submitted claim', async () => {
        await start();
        const f = await fixture();
        const event = [{ id: 'written-submission', name: 'purchase', actorId }];
        const submit = () => ingest(f, { origin }, event);
        const where = { key: { startsWith: `hosted-analytics.inflight.v1:source:${f.sourceId}:${f.environmentId}:event:` } };
        let interruptedClaim!: { key: string; value: string };
        onInsert = async () => {
            interruptedClaim = await db.simpleCache.findFirstOrThrow({ where, select: { key: true, value: true } });
        };
        expect((await submit()).statusCode).toBe(200);
        // Restore the exact durable state left by a process exit after ClickHouse committed.
        await db.simpleCache.create({ data: interruptedClaim });
        terminalInsertIds.add(lastInsertId);
        const retry = await submit();
        expect(retry.statusCode, retry.body).toBe(200);
        expect(retry.json()).toMatchObject({ ok: true, accepted: 0 });
        expect(await db.simpleCache.count({ where })).toBe(0);
        expect(writes).toHaveLength(1);
        expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
    });

    it('rejects a collectorless events activation on Free and accepts the same revision after upgrading', async () => {
        await start();
        registerDeploymentRoutes(app);
        const f = await fixture(false);
        await db.account.update({ where: { id: f.ownerId }, data: { plan: null } });
        const content = { name: 'Production', retainPreviousDeployments: 1, definition: { kind: 'repository' as const, ref: 'main' }, bindings: [] };
        const current = await inTx(tx => createHostedDeploymentStoredContentInTx(tx, f.ownerId,
            DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, content, content.name));
        const environment = await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: {
            ...current, controllerMachineId: null, telemetryEventsEnabled: false, analyticsPublicKeyHash: null,
        } });
        const candidate = await inTx(tx => createHostedDeploymentStoredContentInTx(tx, f.ownerId,
            DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, { ...content, telemetry: { events: true }, eventsPublicKey: f.key }, content.name));
        const eventsPublicKeyHash = createHash('sha256').update(f.key).digest('hex');
        const save = () => app.inject({ method: 'POST', url: `/v1/deployments/environments/${f.environmentId}/bindings`,
            headers: { authorization: `Bearer ${f.token}` }, payload: { serverId, environmentId: f.environmentId,
                expectedRevision: environment.revision, ...candidate, referencedSavedSecretRevisions: [], grants: [],
                telemetryMachineId: null, telemetryCapabilities: { events: true }, eventsPublicKeyHash,
            } });
        const refused = await save();
        expect(refused.statusCode, refused.body).toBe(403);
        expect(refused.json()).toMatchObject({ ok: false, error: 'hosted_analytics_not_included' });
        expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: f.environmentId } })).toMatchObject({
            ...current, revision: environment.revision, analyticsPublicKeyHash: null, telemetryEventsEnabled: false,
        });
        await db.account.update({ where: { id: f.ownerId }, data: { plan: 'pro' } });
        const configured = await save();
        expect(configured.statusCode, configured.body).toBe(200);
        expect(configured.json()).toMatchObject({ ok: true, revision: environment.revision + 1 });
        expect((await ingest(f)).statusCode).toBe(200);
    });

    it('lists readable Artifacts after a hosted Environment changes to Account-encrypted content', async () => {
        await start();
        registerDeploymentRoutes(app);
        artifactsRoutes(app);
        const { accountId } = await createRotatedE2eeAccount();
        await db.account.update({ where: { id: accountId }, data: { plan: 'pro' } });
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}`,
            'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) };
        const source = await inTx(tx => createProjectSourceInTx(tx, accountId, {
            serverId, requestKey: randomUUID(), name: 'Hosted analytics', audience: [],
            repository: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'Synthetic Git',
                baseUrl: 'https://forge.example.invalid' }, repository: { nameWithOwner: 'test/analytics',
                cloneUrl: 'https://forge.example.invalid/test/analytics.git', visibility: 'private' }, protocol: 'https' },
        }));
        if (!source.ok) throw new Error(source.error);
        const created = await app.inject({ method: 'POST', url: '/v1/deployments/environments', headers,
            payload: { serverId, requestKey: randomUUID(), projectSourceId: source.source.id, controllerMachineId: null,
                purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', name: 'Production',
                definition: { from: 'repository', ref: 'main' } } });
        expect(created.statusCode, created.body).toBe(200);
        const { environmentId } = created.json();
        const initial = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
        const list = () => app.inject({ method: 'GET', url: '/v1/artifacts?includeBody=true', headers });
        const before = await list();
        expect(before.statusCode, before.body).toBe(200);
        expect(before.json()).toMatchObject([{ id: initial.contentArtifactId, encryptionMode: 'plain', body: expect.any(String) }]);

        const id = randomUUID();
        const eventsPublicKey = `pub_${randomUUID()}`;
        const dataKey = tweetnacl.randomBytes(32);
        const content = { name: 'Production', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' },
            bindings: [], telemetry: { events: true }, eventsPublicKey };
        const encode = async (value: unknown) => Buffer.from(await sealSessionDataKeyBundleV0(value, dataKey)).toString('base64');
        const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]))).get(accountId)?.recipient;
        if (!recipient) throw new Error('Expected the current Account Artifact recipient');
        const envelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient },
            purpose: 'artifact', dataKey, randomBytes: tweetnacl.randomBytes });
        const encrypted = {
            header: await encode({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' }),
            body: await encode({ body: JSON.stringify(content) }),
            dataEncryptionKey: envelope.encryptedDataKey,
        };
        const artifact = await app.inject({ method: 'POST', url: '/v1/artifacts', headers,
            payload: { id, kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, ...encrypted,
                expectedOwnerContentPublicKeyFingerprint: recipient.bindingFingerprint } });
        expect(artifact.statusCode, artifact.body).toBe(200);
        const { headerVersion, bodyVersion } = artifact.json();
        const rebound = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${environmentId}/bindings`, headers,
            payload: { serverId, environmentId, expectedRevision: initial.revision, contentArtifactId: id,
                contentHeaderVersion: headerVersion, contentBodyVersion: bodyVersion, telemetryMachineId: null,
                telemetryCapabilities: { events: true }, eventsPublicKeyHash: createHash('sha256').update(eventsPublicKey).digest('hex'),
                grants: [], referencedSavedSecretRevisions: [] } });
        expect(rebound.statusCode, rebound.body).toBe(200);

        const after = await list();
        expect(after.statusCode, after.body).toBe(200);
        expect(after.json()).toHaveLength(2);
        expect(after.json()).toContainEqual(expect.objectContaining({ id, encryptionMode: 'e2ee', ...encrypted }));
        const retained = after.json().find((item: { id: string }) => item.id === initial.contentArtifactId);
        expect(ArtifactHttpLockedListItemV1Schema.parse(retained)).toMatchObject({
            id: initial.contentArtifactId, access: 'owner', availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
        });
        expect(retained).not.toHaveProperty('header');
        expect(retained).not.toHaveProperty('body');
        expect(retained).not.toHaveProperty('dataEncryptionKey');

        const headersOnly = await app.inject({ method: 'GET', url: '/v1/artifacts', headers });
        expect(headersOnly.statusCode, headersOnly.body).toBe(200);
        expect(headersOnly.json()).toContainEqual(retained);
        expect(headersOnly.json()).toContainEqual(expect.objectContaining({ id, header: encrypted.header }));
    });

    it('sets up and disables Product events from an authenticated collectorless Environment', async () => {
        await start();
        registerDeploymentRoutes(app);
        const f = await fixture(false);
        const reference = await inTx(tx => createHostedDeploymentStoredContentInTx(tx, f.ownerId,
            DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, {
                name: 'Production', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' }, bindings: [],
            }, 'Production'));
        const environment = await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: {
            ...reference, controllerMachineId: null, telemetryEventsEnabled: false, analyticsPublicKeyHash: null,
        } });
        const configure = (hostedEvents: boolean, expectedRevision = environment.revision, account = f) => app.inject({
            method: 'POST', url: `/v1/deployments/environments/${f.environmentId}/telemetry`,
            headers: { authorization: `Bearer ${account.token}` },
            payload: { serverId, environmentId: f.environmentId, expectedRevision, hostedEvents },
        });
        const outsider = await fixture(false);
        expect((await configure(true, environment.revision, outsider)).statusCode).toBe(404);
        await db.account.update({ where: { id: f.ownerId }, data: { plan: null } });
        const refused = await configure(true);
        expect(refused.statusCode, refused.body).toBe(403);
        expect(refused.json()).toMatchObject({ ok: false, error: 'hosted_analytics_not_included' });
        await db.account.update({ where: { id: f.ownerId }, data: { plan: 'pro' } });
        const team = await db.team.create({ data: { name: 'Events Team', paidSeats: 0 } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: f.ownerId, role: 'owner', status: 'active' } });
        await db.projectSource.update({ where: { id: f.sourceId }, data: { owner: { kind: 'team', teamId: team.id } } });
        const teamRefused = await configure(true);
        expect(teamRefused.statusCode, teamRefused.body).toBe(403);
        expect(teamRefused.json()).toMatchObject({ ok: false, error: 'hosted_analytics_not_included' });
        await db.team.update({ where: { id: team.id }, data: { paidSeats: 1 } });
        await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: reference.contentArtifactId, teamId: team.id,
            accessLevel: 'admin', createdByAccountId: f.ownerId } });
        const saved = await configure(true);
        expect(saved.statusCode, saved.body).toBe(200);
        const result = saved.json();
        expect(result).toMatchObject({ ok: true, revision: environment.revision + 1, eventsPublicKey: expect.stringMatching(/^pub_/u) });
        expect((await ingest({ ...f, key: result.eventsPublicKey })).statusCode).toBe(200);
        expect((await configure(true, result.revision)).json()).toMatchObject({ ok: true, revision: result.revision });
        const disabled = await configure(false, result.revision);
        expect(disabled.statusCode, disabled.body).toBe(200);
        expect((await ingest({ ...f, key: result.eventsPublicKey })).statusCode).toBe(401);
    });

    it('commits sealed Product events content to the exact encrypted Environment Artifact', async () => {
        await start();
        registerDeploymentRoutes(app);
        const keys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', plan: 'pro', ...createSignedAccountContentBinding(keys.publicKey) } });
        const f = await fixture(false, owner.id);
        const dataKey = tweetnacl.randomBytes(32);
        const content = { name: 'Production', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'private-ref' }, bindings: [] };
        const initial = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
            kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
            header: await sealSessionDataKeyBundleV0({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' }, dataKey),
            body: await sealSessionDataKeyBundleV0({ body: JSON.stringify(content) }, dataKey),
            dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
                recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes }),
        } });
        const current = await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: {
            contentArtifactId: initial.id, contentHeaderVersion: initial.headerVersion, contentBodyVersion: initial.bodyVersion,
            controllerMachineId: null, telemetryEventsEnabled: false, analyticsPublicKeyHash: null,
        } });
        const body = Buffer.from(await sealSessionDataKeyBundleV0({ body: JSON.stringify({ ...content, telemetry: { events: true }, eventsPublicKey: f.key }) }, dataKey));
        const eventsPublicKeyHash = createHash('sha256').update(f.key).digest('hex');
        const save = (sealedContent?: { body: string; eventsPublicKeyHash: string }) => app.inject({
            method: 'POST', url: `/v1/deployments/environments/${f.environmentId}/telemetry`,
            headers: { authorization: `Bearer ${f.token}` },
            payload: { serverId, environmentId: f.environmentId, expectedRevision: current.revision, hostedEvents: true, sealedContent },
        });
        expect((await save()).json()).toMatchObject({ ok: false, error: 'deployment_content_unavailable' });
        const accepted = await save({ body: body.toString('base64'), eventsPublicKeyHash });
        expect(accepted.statusCode, accepted.body).toBe(200);
        expect(accepted.json()).toEqual({ ok: true, state: 'saved', environmentId: f.environmentId, revision: current.revision + 1 });
        const stored = await db.artifact.findUniqueOrThrow({ where: { id: initial.id } });
        expect(Buffer.from(stored.body)).toEqual(body);
        expect(stored.dataEncryptionKey).toEqual(initial.dataEncryptionKey);
        expect(stored.headerVersion).toBe(initial.headerVersion);
        expect(stored.bodyVersion).toBe(initial.bodyVersion + 1);
        expect((await ingest(f)).statusCode).toBe(200);

        await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: { deletedAt: new Date() } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
        const outsiderToken = await createAccountTokenForTests(outsider.id, { kind: 'account', authority: 'present_user' });
        const change = async (path: 'telemetry' | 'bindings', token: string, environmentId = f.environmentId) => (await app.inject({
            method: 'POST', url: `/v1/deployments/environments/${environmentId}/${path}`,
            headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` },
            payload: { serverId, environmentId, expectedRevision: current.revision + 1, ...(path === 'telemetry' ? { hostedEvents: false }
                : { contentArtifactId: initial.id, contentHeaderVersion: 1, contentBodyVersion: 2, referencedSavedSecretRevisions: [], grants: [] }) },
        })).json();
        for (const path of ['telemetry', 'bindings'] as const) {
            expect(await change(path, f.token), path).toEqual({ ok: false, error: 'deployment_content_unavailable' });
            // Somebody else can't tell a removed Environment from one that never existed.
            const unknown = await change(path, outsiderToken, randomUUID());
            expect(unknown, path).toMatchObject({ ok: false, error: expect.not.stringMatching('deployment_content_unavailable') });
            expect(await change(path, outsiderToken), path).toEqual(unknown);
        }
    });

    it('saves and reads a named funnel on a hosted Environment with no controller or collector', async () => {
        await start();
        registerDeploymentRoutes(app);
        const signing = tweetnacl.sign.keyPair();
        const contentPublicKey = tweetnacl.box.keyPair().publicKey;
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', plan: 'pro',
            publicKey: Buffer.from(signing.publicKey).toString('hex'), contentPublicKey: Buffer.from(contentPublicKey),
            contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey })),
        } });
        const f = await fixture(false, owner.id);
        const reference = await inTx(tx => createHostedDeploymentStoredContentInTx(tx, f.ownerId,
            DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, {
                name: 'Production', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' }, bindings: [],
            }, 'Production'));
        const environment = await db.deploymentEnvironment.update({ where: { id: f.environmentId },
            data: { ...reference, controllerMachineId: null } });
        const headers = { authorization: `Bearer ${f.token}` };
        const steps = [{ event: 'pageview' }, { event: 'purchase' }];
        const funnel = { id: 'checkout', name: 'Checkout', steps };
        const payload = { serverId, environmentId: f.environmentId, ...reference, expectedRevision: environment.revision,
            hostedTelemetryFunnel: { expectedRevision: 0, steps, funnels: [funnel] } };
        const update = () => app.inject({ method: 'PATCH', url: `/v1/deployments/environments/${f.environmentId}`, headers, payload });
        const outsider = await fixture(false);
        const refused = await app.inject({ method: 'PATCH', url: `/v1/deployments/environments/${f.environmentId}`,
            headers: { authorization: `Bearer ${outsider.token}` }, payload });
        expect(refused.json()).toMatchObject({ ok: false });
        const duplicate = await app.inject({ method: 'PATCH', url: `/v1/deployments/environments/${f.environmentId}`, headers,
            payload: { ...payload, hostedTelemetryFunnel: { ...payload.hostedTelemetryFunnel,
                funnels: [funnel, { ...funnel, name: 'Another checkout' }],
            } } });
        expect(duplicate.statusCode, duplicate.body).toBe(400);
        expect(duplicate.json()).toMatchObject({ ok: false, error: 'deployment_invalid' });
        const saved = await update();
        expect(saved.statusCode, saved.body).toBe(200);
        expect(saved.json()).toMatchObject({ ok: true, revision: environment.revision + 1 });
        expect((await update()).json()).toMatchObject({ ok: false, error: 'deployment_conflict' });
        const result = await app.inject({ method: 'POST', url: '/v1/hosted/analytics/query', headers, payload: {
            operation: 'funnel', input: { serverId, environmentId: f.environmentId, since: 0, until: Date.now(), funnelId: 'checkout' },
        } });
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json()).toMatchObject({ ok: true, result: { definition: { revision: 1 }, funnels: [funnel] } });
    });

    it('admits a visitor comparison through hosted Environment Analytics for people and agents', async () => {
        await start();
        const f = await fixture();
        const stranger = await fixture();
        const automation = await createAccountTokenForTests(f.ownerId, { kind: 'terminal', authority: 'account_automation' });
        const now = Date.now();
        const read = (token: string) => app.inject({
            method: 'POST', url: '/v1/hosted/analytics/query', headers: { authorization: `Bearer ${token}` },
            payload: { operation: 'versionComparison', input: {
                serverId, environmentId: f.environmentId, testId: 'purchase', round: 1, allocationRevision: 1,
                enrollmentStartsAt: now - 60_000, enrollmentEndsAt: now - 30_000, evidenceEndsAt: now,
                state: 'running', mode: 'concurrent', versions: [
                    { version: 'A', share: 5000, needed: 100 }, { version: 'B', share: 5000, needed: 100 },
                ],
                goal: { id: 'orders', kind: 'rate', direction: 'higher', unit: 'share', step: { event: 'purchase' }, windowMs: 30_000 },
                furtherGoals: [], limits: [], gaps: [],
            } },
        });
        for (const token of [f.token, automation]) {
            const response = await read(token);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({
                ok: true, result: { testId: 'purchase', case: 'too-few', keepVersion: null },
            });
        }
        expect((await read(stranger.token)).statusCode).toBe(404);
    });

    it.each([2, 20])('measures %s Version comparisons and closes on one Home', async count => {
        vi.stubEnv('HAPPIER_FEATURE_AUTOMATIONS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_WORKFLOWS__ENABLED', '1');
        vi.stubEnv('HAPPIER_ANALYTICS_RETENTION_DAYS', '365');
        const realClickHouse = process.env.VERSIONSTORE_DOCKER === '1';
        let clickHouseUrl: string | undefined;
        if (realClickHouse) {
            const container = `happier-versionstore-${randomUUID()}`;
            execFileSync('docker', ['run', '--detach', '--rm', '--name', container, '--publish', '127.0.0.1::8123',
                '--env', 'CLICKHOUSE_SKIP_USER_SETUP=1', 'clickhouse/clickhouse-server:24.8-alpine']);
            onTestFinished(() => { execFileSync('docker', ['rm', '-f', container]); });
            clickHouseUrl = `http://${execFileSync('docker', ['port', container, '8123/tcp'], { encoding: 'utf8' }).trim()}`;
            execFileSync('curl', ['--fail', '--silent', '--show-error', '--retry', '4', '--retry-delay', '15',
                '--retry-connrefused', '--retry-all-errors', `${clickHouseUrl}/ping`]);
        }
        let cancelComparison: AbortController | undefined;
        let cancelledReadSignal: AbortSignal | undefined;
        const setup = { factory: 0, schema: 0, retention: 0, setupMs: 0, query: 0, queryMs: 0 };
        const { createClickHouseAnalyticsStore } = await vi.importActual<typeof import('@happier-dev/plugins-telemetry/analytics')>(
            '@happier-dev/plugins-telemetry/analytics');
        const startSetup = performance.now();
        const collector = clickHouseUrl ? undefined : await createCaptureSqliteWalFixture();
        if (clickHouseUrl) {
            vi.stubEnv('HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL', clickHouseUrl);
        } else if (collector) {
            onTestFinished(() => collector.dispose());
            for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(collector.db);
        }
        const sqlite = collector && createSqliteAnalyticsStore(collector.db, () => {}, 365);
        if (sqlite) onTestFinished(() => sqlite.close());
        const sqliteSetupMs = sqlite ? performance.now() - startSetup : 0;
        onTestFinished(() => { sqliteCollector.current = undefined; });
        sqliteCollector.current = options => {
            const startedAt = performance.now();
            setup.factory++;
            const clickHouse = createClickHouseAnalyticsStore({
                ...options,
                fetch: async (url, init) => {
                    const sql = String(init?.body).trim();
                    const retention = sql.startsWith('ALTER TABLE') && sql.includes('MODIFY TTL');
                    const schema = !retention && /^(CREATE|ALTER) TABLE/u.test(sql);
                    const start = performance.now();
                    if (retention) setup.retention++;
                    else if (schema) setup.schema++;
                    try { return await nativeFetch(url, init); }
                    finally { if (retention || schema) setup.setupMs += performance.now() - start; }
                },
            });
            setup.setupMs += performance.now() - startedAt;
            const store = sqlite ?? clickHouse;
            return {
                ...clickHouse,
                ...(sqlite ? { hasQuiescentInserts: async () => true } : {}),
                queryVersionComparison: async input => {
                    if (cancelComparison) {
                        cancelledReadSignal = input.signal;
                        cancelComparison.abort();
                        input.signal?.throwIfAborted();
                    }
                    setup.query++;
                    const startedAt = performance.now();
                    try { return await store.queryVersionComparison(input); }
                    finally { setup.queryMs += performance.now() - startedAt; }
                },
            };
        };
        const analytics = await start();
        registerDeploymentRoutes(app, analytics);
        const f = await fixture();
        const stranger = await fixture();
        const headers = { authorization: `Bearer ${f.token}` };
        const now = Date.now();
        const versions = [{ version: 'a', share: 5000, needed: 50 }, { version: 'b', share: 5000, needed: 50 }];
        const goal = { id: 'goal', kind: 'rate', direction: 'higher', unit: 'rate', step: { event: 'purchase' }, windowMs: 30_000 };
        const furtherGoals = Array.from({ length: count - 1 }, (_, index) => ({ ...goal, id: `exploratory:${index}` }));
        const comparison = { versions, goal, furtherGoals, limits: [] };
        let wholeMs = 0;
        const report = (operation: string, reset = true) => {
            console.info('VERSIONSTORE', JSON.stringify({
                backend: sqlite ? 'SQLite' : 'ClickHouse', count, operation, ...setup, wholeMs, sqliteSetupMs,
            }));
            if (reset) {
                Object.assign(setup, { factory: 0, schema: 0, retention: 0, setupMs: 0, query: 0, queryMs: 0 });
                wholeMs = 0;
            }
        };
        const read = (token: string, testId: string) => app.inject({
            method: 'POST', url: '/v1/hosted/analytics/query', headers: { authorization: `Bearer ${token}` },
            payload: { operation: 'versionComparison', input: {
                serverId, environmentId: f.environmentId, ...comparison, testId, round: 1, allocationRevision: 1,
                enrollmentStartsAt: now - 60_000, enrollmentEndsAt: now - 30_000, evidenceEndsAt: now,
                state: 'running', mode: 'concurrent', gaps: [],
            } },
        });
        for (let index = 0; index < count; index++) {
            if (index === 1) {
                expect((await read(stranger.token, 'refused')).statusCode).toBe(404);
                expect(setup.query).toBe(1);
            }
            const startedAt = performance.now();
            const result = await read(f.token, `compare-${index}`);
            wholeMs += performance.now() - startedAt;
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ ok: true, result: { testId: `compare-${index}` } });
            if (index === 0) report('first compare', false);
        }
        expect(setup.query).toBe(count);
        report('compare');

        const { runAutomationScheduleWorkerPass } = await import('../automations/automationScheduleWorker');
        const { claimNextCloudAutomationRun, settleCloudAutomationRun, startCloudAutomationRun } = await import('../automations/automationCloudClaimService');
        const { createHostedDeploymentVersionCloser } = await import('./deploymentVersionCloseService');
        const base = `/v1/deployments/environments/${f.environmentId}/versions`;
        const write = (key: string, operation: string, payload: object) => app.inject({ method: 'POST',
            url: `${base}/${operation}`, headers, payload: { serverId, environmentId: f.environmentId, key, ...payload },
        });
        const createRound = async (key: string, begins: number) => {
            vi.setSystemTime(begins);
            const saved = await write(key, 'save', { expectedRevision: null, serving: {
                versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } },
                    { id: 'b', value: { kind: 'text', text: 'Alternative' } }],
                originalVersionId: 'a', rules: [{ id: 'rollout', kind: 'everyone', versionId: 'a', off: true }],
                allowedOrigins: [],
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            const started = await write(key, 'start', { expectedRevision: 1, ruleId: 'rollout',
                shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
                newVisitorsUntilMs: begins + 60_000, resultOnMs: begins + 120_000,
                counted: { kind: 'hosted', decision: 'manual', comparison },
            });
            expect(started.statusCode, started.body).toBe(200);
        };
        const closeExecution = async (begins: number) => {
            vi.setSystemTime(begins + 120_000);
            expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ progressed: true, failed: false });
            const claim = await claimNextCloudAutomationRun({ workerId: 'versionstore' });
            if (claim?.jobKind !== 'deployment_version_effect') throw new Error('Expected the counted round close');
            expect(await startCloudAutomationRun({ workerId: 'versionstore', runId: claim.runId, attempt: claim.attempt })).toBe(true);
            return claim;
        };
        const round = (key: string) => db.deploymentVersion.findUniqueOrThrow({ where: {
            environmentId_key: { environmentId: f.environmentId, key },
        }, select: { countedPlan: true, countedResults: true } });
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            let closeVersion: ReturnType<typeof createHostedDeploymentVersionCloser> | undefined;
            for (let index = 0; index < count; index++) {
                const key = `close-${index}`;
                const begins = now + index * 360_000;
                if (index === 1) {
                    const cancelledAt = begins - 180_000;
                    await createRound('cancelled-close', cancelledAt);
                    const claim = await closeExecution(cancelledAt);
                    const controller = new AbortController();
                    cancelComparison = controller;
                    try {
                        await closeVersion!(claim, { workerId: 'versionstore', signal: controller.signal });
                    } finally {
                        cancelComparison = undefined;
                    }
                    expect(cancelledReadSignal).toBe(controller.signal);
                    expect(controller.signal.aborted).toBe(true);
                    expect(await round('cancelled-close')).toMatchObject({ countedPlan: expect.any(Object) });
                    expect(await db.automationRun.findUniqueOrThrow({ where: { id: claim.runId }, select: { state: true } }))
                        .toEqual({ state: 'running' });
                    expect(await settleCloudAutomationRun({ workerId: 'versionstore', runId: claim.runId,
                        attempt: claim.attempt, outcome: { kind: 'failed' } })).toBe(true);
                }
                await createRound(key, begins);
                const claim = await closeExecution(begins);
                const startedAt = performance.now();
                closeVersion ??= createHostedDeploymentVersionCloser(process.env);
                await closeVersion(claim, { workerId: 'versionstore', signal: new AbortController().signal });
                wholeMs += performance.now() - startedAt;
                if (index === 0) report('first close', false);
                expect(await round(key)).toMatchObject({ countedPlan: null, countedResults: [{ choice: { kind: 'ask' } }] });
            }
            expect(setup.query).toBe(count);
            const closeStores = setup.factory;
            report('close');
            expect(closeStores).toBe(1);

            for (let index = 0; index < count; index++) {
                const key = `stopped-${index}`;
                const begins = now + (count + index) * 360_000;
                await createRound(key, begins);
                vi.setSystemTime(begins + 30_000);
                const startedAt = performance.now();
                const stopped = await write(key, 'stop', { expectedRevision: 2 });
                wholeMs += performance.now() - startedAt;
                expect(stopped.statusCode, stopped.body).toBe(200);
                expect(await round(key)).toMatchObject({ countedPlan: null, countedResults: [{ choice: { kind: 'record' } }] });
                if (index === 0) report('first early stop', false);
            }
            expect(setup.query).toBe(count);
            const stopStores = setup.factory;
            report('early stop');
            expect(stopStores).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    }, 180_000);

    it.each(['plain', 'e2ee'] as const)('reads the way for a counted test on a %s Environment', async mode => {
        await start();
        const keys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { encryptionMode: mode, plan: 'pro',
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(keys.publicKey) : {}),
        } });
        const f = await fixture(false, owner.id);
        const steps = [{ event: 'pageview', propertyFilter: { key: 'path', value: '/pricing' } }, { event: 'purchase' }, { event: 'later' }];
        const content = {
            name: 'Production', retainPreviousDeployments: 1, definition: { kind: 'repository' as const, ref: 'main' }, bindings: [],
        };
        async function storeDefinition(withFunnel: boolean) {
            const document = withFunnel ? { ...content, telemetryFunnel: { revision: 1, steps } } : content;
            if (mode === 'plain') {
                return inTx(tx => createHostedDeploymentStoredContentInTx(tx, owner.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
                    document, 'Production'));
            }
            const dataKey = tweetnacl.randomBytes(32);
            const artifact = await db.artifact.create({ data: {
                id: randomUUID(), accountId: owner.id, kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
                header: await sealSessionDataKeyBundleV0({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' }, dataKey),
                body: await sealSessionDataKeyBundleV0({ body: JSON.stringify(document) }, dataKey),
                dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
                    recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes }),
            } });
            return { contentArtifactId: artifact.id, contentHeaderVersion: artifact.headerVersion, contentBodyVersion: artifact.bodyVersion };
        }
        const now = Date.now();
        const read = (detail: object, token = f.token) => app.inject({
            method: 'POST', url: '/v1/hosted/analytics/query', headers: { authorization: `Bearer ${token}` },
            payload: { operation: 'versionComparison', input: {
                serverId, environmentId: f.environmentId, testId: 'purchase', round: 1, allocationRevision: 1,
                enrollmentStartsAt: now - 60_000, enrollmentEndsAt: now - 30_000, evidenceEndsAt: now,
                state: 'running', mode: 'concurrent', versions: [
                    { version: 'A', share: 5000, needed: 100 }, { version: 'B', share: 5000, needed: 100 },
                ],
                goal: { id: 'orders', kind: 'rate', direction: 'higher', unit: 'share', step: { event: 'purchase' }, windowMs: 30_000 },
                furtherGoals: [], limits: [], gaps: [], detail,
            } },
        });
        const way = { kind: 'way' };
        const reference = await storeDefinition(true);
        await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: reference });
        const withoutSteps = await read(way);
        if (mode === 'e2ee') {
            expect(withoutSteps.statusCode, withoutSteps.body).toBe(404);
            expect(withoutSteps.json()).toMatchObject({ ok: false, code: 'deployment_content_unavailable' });
        }
        const ready = mode === 'e2ee' ? await read({ ...way, steps }) : withoutSteps;
        expect(ready.statusCode, ready.body).toBe(200);
        expect(HostedAnalyticsQueryResultV1Schema.parse(ready.json())).toEqual({
            ok: true, result: { kind: 'way', status: 'ready', steps: steps.slice(0, 2).map(step => ({
                step, versions: [{ version: 'A', reached: 0 }, { version: 'B', reached: 0 }],
            })) },
        });

        const emptyReference = await storeDefinition(false);
        await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: emptyReference });
        const empty = await read(mode === 'e2ee' ? { ...way, steps: null } : way);
        expect(empty.statusCode, empty.body).toBe(200);
        expect(HostedAnalyticsQueryResultV1Schema.parse(empty.json())).toEqual({ ok: true, result: { kind: 'way', status: 'no-funnel' } });
        await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: {
            contentBodyVersion: emptyReference.contentBodyVersion + 1,
        } });
        const stale = await read(way);
        expect(stale.statusCode, stale.body).toBe(404);
        expect(stale.json()).toMatchObject({ ok: false, code: 'deployment_conflict' });
        const other = await fixture(false);
        expect((await read(mode === 'e2ee' ? { ...way, steps } : way, other.token)).statusCode).toBe(404);
    });

    it('runs a funnel with caller-supplied steps without opening private Environment content', async () => {
        await start();
        const f = await fixture();
        expect((await ingest(f, { origin })).statusCode).toBe(200);
        const result = await app.inject({ method: 'POST', url: '/v1/hosted/analytics/query',
            headers: { authorization: `Bearer ${f.token}` }, payload: { operation: 'funnel', input: {
                serverId, environmentId: f.environmentId, since: 0, until: Date.now() + 10_000,
                steps: [{ event: 'pageview' }, { event: 'purchase' }],
            } } });
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json()).toMatchObject({ ok: true, result: { steps: [
            { event: 'pageview', actors: 1 }, { event: 'purchase', actors: 0 },
        ] } });
        const comparison = await app.inject({ method: 'POST', url: '/v1/hosted/analytics/query',
            headers: { authorization: `Bearer ${f.token}` }, payload: { operation: 'funnel', input: {
                serverId, environmentId: f.environmentId, since: 7_200_000, until: 10_800_000,
                steps: [{ event: 'pageview' }, { event: 'purchase' }], comparisonBucketMs: 3_600_000,
            } } });
        expect(comparison.statusCode, comparison.body).toBe(200);
        expect(comparison.json()).toMatchObject({ ok: true, result: {
            steps: [{ event: 'pageview', actors: 1 }, { event: 'purchase', actors: 0 }],
            previousConversionFromStart: 0,
            conversionBuckets: [{ at: 7_200_000, conversionFromStart: 0 }],
        } });
    });

    it('runs a hosted funnel with explicit steps on an E2EE Environment without ever reading its encrypted Artifact', async () => {
        await start();
        const e2eeOwner = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro' } });
        await createRotatedE2eeAccount({ existingAccountId: e2eeOwner.id });
        const f = await fixture(false, e2eeOwner.id);
        const encryptedArtifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: e2eeOwner.id,
                kind: 'deployment-environment.v1',
                header: Buffer.from('ciphertext-header'),
                body: Buffer.from('ciphertext-body'),
                dataEncryptionKey: Buffer.from('wrapped-e2ee-dek'),
            },
        });
        await db.deploymentEnvironment.update({
            where: { id: f.environmentId },
            data: { contentArtifactId: encryptedArtifact.id },
        });
        expect((await ingest(f)).statusCode).toBe(200);
        const storedContent = await import('./deploymentStoredContent');
        const readSpy = vi.spyOn(storedContent, 'readPlainDeploymentContentsInTx');
        try {
            const result = await app.inject({
                method: 'POST',
                url: '/v1/hosted/analytics/query',
                headers: { authorization: `Bearer ${f.token}` },
                payload: {
                    operation: 'funnel',
                    input: {
                        serverId,
                        environmentId: f.environmentId,
                        since: 0,
                        until: Date.now() + 10_000,
                        steps: [
                            { event: 'pageview', propertyFilter: { key: 'path', value: '/pricing' } },
                            { event: 'purchase' },
                        ],
                    },
                },
            });
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({
                ok: true,
                result: {
                    definition: null,
                    steps: [
                        { event: 'pageview', actors: 1 },
                        { event: 'purchase', actors: 0 },
                    ],
                },
            });
            expect(readSpy).not.toHaveBeenCalled();

            // Mutual exclusion: supplying both steps and funnelId is rejected before any Artifact read.
            const invalid = await app.inject({
                method: 'POST',
                url: '/v1/hosted/analytics/query',
                headers: { authorization: `Bearer ${f.token}` },
                payload: {
                    operation: 'funnel',
                    input: {
                        serverId,
                        environmentId: f.environmentId,
                        since: 0,
                        until: Date.now() + 10_000,
                        funnelId: 'onboarding',
                        steps: [{ event: 'pageview' }, { event: 'purchase' }],
                    },
                },
            });
            expect(invalid.statusCode, invalid.body).toBe(400);
            expect(invalid.json()).toMatchObject({ ok: false, code: 'invalid_analytics_query' });
            expect(readSpy).not.toHaveBeenCalled();
        } finally {
            readSpy.mockRestore();
        }
    });

    it('returns typed unavailable with no usage or ClickHouse writes when hosted is unset', async () => {
        delete process.env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL;
        await start();
        const f = await fixture();
        const botTraffic = await app.inject({
            method: 'POST', url: '/v1/hosted/analytics/query', headers: { authorization: `Bearer ${f.token}` },
            payload: { operation: 'botTraffic', input: { serverId, environmentId: f.environmentId, since: 0, until: 1 } },
        });
        expect(botTraffic.statusCode).toBe(503);
        expect(botTraffic.json()).toEqual({ ok: false, code: 'hosted_analytics_not_configured' });
        const result = await query(f);
        expect(result.statusCode).toBe(503);
        expect(result.json()).toEqual({ ok: false, code: 'hosted_analytics_not_configured' });
        expect(await usage(f)).toBeNull();
        expect(writes).toHaveLength(0);
    });

    it.each(['the failing request', 'a replay'])('wakes only interested hosted Analytics readers after %s confirms a stored row', async confirmation => {
        await start();
        const stopSocket = startSocket(app);
        const address = await app.listen({ port: 0, host: '127.0.0.1' });
        const f = await fixture();
        const unrelated = await fixture();
        const daemonToken = await createAccountTokenForTests(f.ownerId, { kind: 'terminal', authority: 'account_automation' });
        const open = (token: string, clientPurpose?: 'sync') => connectSocket(address, {
            path: '/v1/updates', transports: ['websocket'], reconnection: false,
            auth: { ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                token, clientType: 'user-scoped', ...(clientPurpose ? { clientPurpose } : {}) },
        });
        const readers = [open(f.token, 'sync'), open(daemonToken), open(unrelated.token, 'sync')];
        try {
            await Promise.all(readers.map(socket => new Promise<void>((ready, fail) => {
                socket.once('connect', ready);
                socket.once('connect_error', fail);
            })));
            const targets = [f, { ...f, token: daemonToken }, unrelated];
            const refreshes = await Promise.all(readers.map(async (socket, index) => {
                const target = targets[index]!;
                const subscriptionId = randomUUID();
                expect(await socket.timeout(1500).emitWithAck(HOSTED_ANALYTICS_WATCH_EVENT_V1, {
                    v: 1, subscriptionId, serverId, environmentId: target.environmentId, active: true,
                })).toEqual({ ok: true });
                const initial = await query(target);
                expect(initial.statusCode, initial.body).toBe(200);
                expect(initial.json()).toMatchObject({ ok: true, result: { totalEvents: 0 } });
                const refresh = vi.fn(async (hint: unknown) => ({ hint, response: (await query(target)).json() }));
                socket.on(HOSTED_ANALYTICS_CHANGED_EVENT_V1, refresh);
                return { refresh, subscriptionId };
            }));

            queryLogUnavailable = true;
            loseInsertResponse = true;
            if (confirmation === 'a replay') {
                onInsert = async () => {
                    onReadExisting = async () => {
                        onReadExisting = undefined;
                        throw new Error('connection lost during the first recovery read');
                    };
                };
            }
            const events = [{ id: randomUUID(), name: 'purchase', actorId }];
            const send = () => ingest(f, { origin }, events);
            const first = await send();
            expect(first.statusCode, first.body).toBe(503);
            expect(first.json()).toMatchObject({ ok: false, code: 'analytics_store_unavailable' });
            expect(writes).toEqual([[expect.objectContaining({ id: events[0]!.id })]]);
            expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
            if (confirmation === 'a replay') {
                queryLogUnavailable = false;
                terminalInsertIds.add(lastInsertId);
                const replay = await send();
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toMatchObject({ ok: true, accepted: 0 });
            }
            for (const { refresh, subscriptionId } of refreshes.slice(0, 2)) {
                await vi.waitFor(() => expect(refresh).toHaveBeenCalledWith({ v: 1, subscriptionId }));
                await expect(refresh.mock.results[0]?.value).resolves.toMatchObject({
                    response: { ok: true, result: { totalEvents: 1 } },
                });
            }

            const duplicate = await send();
            expect(duplicate.statusCode, duplicate.body).toBe(200);
            expect(duplicate.json()).toMatchObject({ ok: true, accepted: 0 });
            expect(await usage(f)).toMatchObject({ reserved: 0, settled: 1 });
            expect(writes).toHaveLength(1);
            // Give the asynchronous socket delivery a chance to deliver an unexpected wake.
            await new Promise(resolve => setTimeout(resolve, 100));
            const [viewer, computer, other] = refreshes;
            expect(viewer!.refresh).toHaveBeenCalledTimes(1);
            expect(computer!.refresh).toHaveBeenCalledTimes(1);
            expect(other!.refresh).not.toHaveBeenCalled();
        } finally {
            for (const socket of readers) socket.disconnect();
            await stopSocket();
        }
    });

    it('wakes demanded browser and daemon hosted Analytics reads after ingest and actor erasure', async () => {
        process.env.HAPPIER_TELEMETRY_ANALYTICS_NO_ORIGIN_IP_BURST = '2';
        await start();
        const stopSocket = startSocket(app);
        const address = await app.listen({ port: 0, host: '127.0.0.1' });
        const f = await fixture(false);
        const stranger = await fixture(false);
        const open = (token: string, clientPurpose?: 'sync') => connectSocket(address, {
            path: '/v1/updates', transports: ['websocket'], reconnection: false,
            auth: { ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
                token, clientType: 'user-scoped', ...(clientPurpose ? { clientPurpose } : {}) },
        });
        // A daemon's ordinary signed-in credential is a terminal Account credential.
        const daemonToken = await createAccountTokenForTests(f.ownerId, { kind: 'terminal', authority: 'account_automation' });
        const outsiderToken = await createAccountTokenForTests(stranger.ownerId, { kind: 'terminal', authority: 'account_automation' });
        const [view, daemon, otherTab, outsider] = [open(f.token, 'sync'), open(daemonToken), open(f.token, 'sync'), open(outsiderToken)];
        try {
            await Promise.all([view, daemon, otherTab, outsider].map(socket => new Promise<void>((ready, fail) => {
                socket.once('connect', ready);
                socket.once('connect_error', fail);
            })));
            const watch = { v: 1, subscriptionId: randomUUID(), serverId, environmentId: f.environmentId, active: true };
            const daemonWatch = { ...watch, subscriptionId: randomUUID() };
            const watchOn = (socket: typeof view, demand = watch) => socket.timeout(1500).emitWithAck(HOSTED_ANALYTICS_WATCH_EVENT_V1, demand);
            expect(await watchOn(view)).toEqual({ ok: true });
            const initial = await query({ ...f, token: daemonToken });
            expect(initial.statusCode, initial.body).toBe(200);
            expect(initial.json()).toMatchObject({ ok: true, result: { totalEvents: 0 } });
            expect(await watchOn(daemon, daemonWatch)).toEqual({ ok: true });
            expect(await watchOn(outsider)).toEqual({ ok: false, code: 'deployment_unavailable' });
            const unrequestedWake = vi.fn();
            otherTab.on(HOSTED_ANALYTICS_CHANGED_EVENT_V1, unrequestedWake);
            outsider.on(HOSTED_ANALYTICS_CHANGED_EVENT_V1, unrequestedWake);
            const refreshed = vi.fn();
            const daemonRefreshed = vi.fn();
            view.on(HOSTED_ANALYTICS_CHANGED_EVENT_V1, refreshed);
            daemon.on(HOSTED_ANALYTICS_CHANGED_EVENT_V1, daemonRefreshed);
            const event = [{ name: 'purchase', actorId, id: randomUUID() }];
            expect((await ingest(f, {}, event)).json()).toMatchObject({ ok: true, accepted: 1 });
            await vi.waitFor(() => expect(refreshed).toHaveBeenCalledWith({ v: 1, subscriptionId: watch.subscriptionId }));
            await vi.waitFor(() => expect(daemonRefreshed).toHaveBeenCalledWith({ v: 1, subscriptionId: daemonWatch.subscriptionId }));
            expect((await query({ ...f, token: daemonToken })).json()).toMatchObject({ ok: true, result: { totalEvents: 1 } });
            refreshed.mockClear();
            daemonRefreshed.mockClear();

            const removed = await query(f, f, 'deleteActor');
            expect(removed.statusCode, removed.body).toBe(200);
            expect(removed.json()).toMatchObject({ ok: true, result: { deleted: 1 } });
            expect((await query(f)).json()).toMatchObject({ ok: true, result: { totalEvents: 0 } });
            await vi.waitFor(() => expect(refreshed).toHaveBeenCalledWith({ v: 1, subscriptionId: watch.subscriptionId }));
            await vi.waitFor(() => expect(daemonRefreshed).toHaveBeenCalledWith({ v: 1, subscriptionId: daemonWatch.subscriptionId }));
            expect((await query({ ...f, token: daemonToken })).json()).toMatchObject({ ok: true, result: { totalEvents: 0 } });
            refreshed.mockClear();
            daemonRefreshed.mockClear();

            const repeated = await query(f, f, 'deleteActor');
            expect(repeated.statusCode, repeated.body).toBe(200);
            expect(repeated.json()).toMatchObject({ ok: true, result: { deleted: 0 } });
            const restored = await ingest(f, {}, [{ name: 'checkout', actorId, id: randomUUID() }]);
            expect(restored.statusCode, restored.body).toBe(200);
            expect(restored.json()).toMatchObject({ ok: true, accepted: 1 });
            await vi.waitFor(() => expect(refreshed).toHaveBeenCalledWith({ v: 1, subscriptionId: watch.subscriptionId }));
            await vi.waitFor(() => expect(daemonRefreshed).toHaveBeenCalledWith({ v: 1, subscriptionId: daemonWatch.subscriptionId }));
            expect(refreshed).toHaveBeenCalledTimes(1);
            expect(daemonRefreshed).toHaveBeenCalledTimes(1);
            expect(unrequestedWake).not.toHaveBeenCalled();
        } finally {
            for (const socket of [view, daemon, otherTab, outsider]) socket.disconnect();
            await stopSocket();
        }
    });

    it('reports the hosted Events placement in the Environment header without a collector', async () => {
        await start();
        registerDeploymentRoutes(app);
        const f = await fixture(false);
        const content = await inTx(tx => createHostedDeploymentStoredContentInTx(tx, f.ownerId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, {
            name: 'Production', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' }, bindings: [],
        }, 'Production'));
        await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: content });
        const response = await app.inject({
            method: 'GET', url: `/v1/deployments/environments/${f.environmentId}?serverId=${serverId}`,
            headers: { authorization: `Bearer ${f.token}` },
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({
            ok: true, environment: { telemetryMachineId: null, telemetryPlacement: 'hosted' },
        });
    });

    it('projects Insights counts for the admitted Hosted page and marks Collector counts unavailable', async () => {
        const analytics = await start();
        registerDeploymentRoutes(app, analytics);
        const hosted = await fixture();
        const collector = await fixture(false, hosted.ownerId);
        const emptyHosted = await fixture(false, hosted.ownerId);
        const outsider = await fixture(false);
        for (const [fixture, name] of [[hosted, 'Hosted'], [collector, 'Collector'], [emptyHosted, 'Empty Hosted']] as const) {
            const content = await inTx(tx => createHostedDeploymentStoredContentInTx(
                tx, fixture.ownerId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
                { name, retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' }, bindings: [] },
                name,
            ));
            const environment = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: fixture.environmentId } });
            await db.deploymentEnvironment.update({
                where: { id: fixture.environmentId },
                data: { ...content, telemetryMachineId: fixture === collector ? environment.controllerMachineId : null },
            });
        }
        const accepted = await ingest(hosted, { origin }, [{ name: '$pageview', actorId }, { name: 'purchase', actorId }]);
        expect(accepted.statusCode, accepted.body).toBe(200);
        expect(accepted.json()).toMatchObject({ ok: true, accepted: 2 });

        const read = (caller: Fixture, projection?: 'insights') => {
            const query = new URLSearchParams({ serverId });
            query.append('environmentIds', hosted.environmentId);
            query.append('environmentIds', collector.environmentId);
            query.append('environmentIds', emptyHosted.environmentId);
            if (projection) query.set('projection', projection);
            return app.inject({ method: 'GET', url: `/v1/deployments/environments?${query}`,
                headers: { authorization: `Bearer ${caller.token}` } });
        };
        const ordinaryPage = await read(hosted);
        expect(ordinaryPage.statusCode, ordinaryPage.body).toBe(200);
        expect(ordinaryPage.json().items).toHaveLength(3);
        expect(ordinaryPage.json().items[0]).not.toHaveProperty('insights');
        expect(insightsReads).toEqual([]);

        const { result: page, readSnapshots, writeTransactions } = await captureSqliteTransactionModes(
            'DeploymentEnvironment', () => read(hosted, 'insights'),
        );
        expect(page.statusCode, page.body).toBe(200);
        expect({ readSnapshots, writeTransactions }).toEqual({ readSnapshots: 1, writeTransactions: 0 });
        expect(insightsReads).toHaveLength(1);
        expect(insightsReads[0]).toHaveLength(2);
        expect(page.json().items).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: hosted.environmentId, insights: {
                product: { status: 'available', events: 2, pageviews: 1 },
                errors: { status: 'unavailable' },
                regression: null,
            } }),
            expect.objectContaining({ id: emptyHosted.environmentId, insights: {
                product: { status: 'available', events: 0, pageviews: 0 }, errors: { status: 'unavailable' }, regression: null,
            } }),
            expect.objectContaining({ id: collector.environmentId, insights: {
                product: { status: 'unavailable' }, errors: { status: 'unavailable' }, regression: null,
            } }),
        ]));

        const deniedPage = await read(outsider, 'insights');
        expect(deniedPage.statusCode, deniedPage.body).toBe(200);
        expect(deniedPage.json()).toMatchObject({ ok: true, items: [] });
        expect(insightsReads).toHaveLength(1);
    });


    it('aborts the Insights store read on disconnect and serves the next reader', async () => {
        const analytics = await start();
        registerDeploymentRoutes(app, analytics);
        const f = await fixture();
        const content = await inTx(tx => createHostedDeploymentStoredContentInTx(
            tx, f.ownerId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
            { name: 'Hosted', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' }, bindings: [] },
            'Hosted',
        ));
        await db.deploymentEnvironment.update({ where: { id: f.environmentId }, data: content });
        expect((await ingest(f, { origin }, [{ name: '$pageview', actorId }])).json()).toMatchObject({ ok: true, accepted: 1 });
        const path = `/v1/deployments/environments?serverId=${serverId}&projection=insights&environmentIds=${f.environmentId}`;
        const headers = { authorization: `Bearer ${f.token}` };
        const read = () => app.inject({ method: 'GET', url: path, headers });
        const expectInsights = (response: Awaited<ReturnType<typeof read>>) => {
            expect(response.statusCode, response.body).toBe(200);
            expect(DeploymentEnvironmentListHttpResultV1Schema.parse(response.json())).toMatchObject({
                ok: true, items: [{ id: f.environmentId, insights: { product: { status: 'available', events: 1, pageviews: 1 } } }],
            });
        };
        expectInsights(await read());

        let storeSignal: AbortSignal | undefined;
        const stalled = Promise.withResolvers<Response>();
        onAnalyticsRead = async signal => {
            onAnalyticsRead = undefined;
            storeSignal = signal;
            signal.addEventListener('abort', () => stalled.reject(signal.reason), { once: true });
            return stalled.promise;
        };
        const address = await app.listen({ port: 0, host: '127.0.0.1' });
        const reader = httpRequest(new URL(path, address), { headers });
        reader.on('error', () => undefined);
        reader.end();
        try {
            await vi.waitFor(() => expect(storeSignal?.aborted).toBe(false));
            reader.destroy();
            await vi.waitFor(() => expect(storeSignal?.aborted).toBe(true));
            expectInsights(await read());
        } finally {
            reader.destroy();
            stalled.resolve(new Response());
        }
    });

    it('sets the hosted ClickHouse TTL to the advertised Cloud analytics retention', async () => {
        harness.resetEnv({ ...env, HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev', HAPPIER_ANALYTICS_RETENTION_DAYS: '17' });
        await start();
        const f = await fixture();
        expect((await query(f)).statusCode).toBe(200);
        expect(ttlSql).toHaveLength(1);
        expect(ttlSql[0]).toContain(`INTERVAL ${HAPPIER_CLOUD_PLANS_CATALOG_V1.analytics.pro.retentionDays} DAY`);
    });

    it('honors ClickHouse retention configured by a self-hosted Home with paid plans', async () => {
        harness.resetEnv({ ...env, HAPPIER_ANALYTICS_RETENTION_DAYS: '17' });
        await start();
        const f = await fixture();
        expect((await query(f)).statusCode).toBe(200);
        expect(ttlSql).toHaveLength(1);
        expect(ttlSql[0]).toContain('INTERVAL 17 DAY');
    });

    it('refuses reads with a typed not-included code when the owner plan has no hosted analytics events', async () => {
        await start();
        const f = await fixture();
        await db.account.update({ where: { id: f.ownerId }, data: { plan: null } });
        const result = await query(f);
        expect(result.statusCode).toBe(403);
        expect(result.json()).toEqual({ ok: false, code: 'hosted_analytics_not_included' });
        expect(writes).toHaveLength(0);
    });

    it('still exports and erases one person’s stored events after the plan has lapsed', async () => {
        await start();
        const [f, outsider] = [await fixture(), await fixture()];
        expect((await ingest(f, { origin })).statusCode).toBe(200);
        await db.account.update({ where: { id: f.ownerId }, data: { plan: null } });
        const exportEvents = (caller: Fixture) => app.inject({ method: 'POST', url: '/v1/hosted/analytics/query',
            headers: { authorization: `Bearer ${caller.token}` }, payload: { operation: 'export', input: {
                serverId, environmentId: f.environmentId, since: 0, until: Date.now() + 10_000, limit: 10 } } });
        const readReader = async () => {
            const team = await db.team.create({ data: { name: 'Lapsed readers' } });
            const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: f.ownerId, role: 'owner', status: 'active' },
                { teamId: team.id, accountId: reader.id, role: 'member', status: 'active' },
            ] });
            await db.projectSource.update({ where: { id: f.sourceId }, data: { owner: { kind: 'team', teamId: team.id } } });
            return { ...f, token: await createAccountTokenForTests(reader.id, { kind: 'account', authority: 'present_user' }) };
        };

        const exported = await exportEvents(f);
        expect(exported.statusCode, exported.body).toBe(200);
        expect(exported.json()).toMatchObject({ ok: true, result: { events: [{ name: 'purchase', actorId }] } });
        const window = { since: 5_000_000, until: 10_000_000 };
        for (const [operation, selection] of [['trend', { ...window, bucketMs: 60_000 }], ['live', {}],
            ['overview', { ...window, bucketMs: 60_000, limit: 6 }], ['names', { ...window, limit: 10 }]] as const) {
            const refused = await app.inject({ method: 'POST', url: '/v1/hosted/analytics/query',
                headers: { authorization: `Bearer ${f.token}` },
                payload: { operation, input: { serverId, environmentId: f.environmentId, ...selection } } });
            expect(refused.json(), operation).toEqual({ ok: false, code: 'hosted_analytics_not_included' });
        }
        expect((await exportEvents(outsider)).statusCode).toBe(404);
        expect((await query(outsider, f, 'deleteActor')).statusCode).toBe(404);
        // The erasure role stays: a Team member who only reads the Environment can't erase.
        const reader = await readReader();
        expect((await exportEvents(reader)).statusCode).toBe(200);
        expect((await query(reader, f, 'deleteActor')).json()).toEqual({ ok: false, code: 'deployment_access_denied' });
        expect(rows.size).toBe(1);
        const erased = await query(f, f, 'deleteActor');
        expect(erased.statusCode, erased.body).toBe(200);
        expect(erased.json()).toEqual({ ok: true, result: { deleted: 1 } });
        expect(rows.size).toBe(0);
    });

    it('refuses reads when the canonical plan configuration cannot be resolved', async () => {
        harness.resetEnv({ ...env, HAPPIER_PLANS__CONFIG: '{' });
        await start();
        const f = await fixture();
        const result = await query(f);
        expect(result.statusCode).toBe(503);
        expect(result.json()).toEqual({ ok: false, code: 'plan_config_unavailable' });
        expect(writes).toHaveLength(0);
    });

    it('serves the canonical browser analytics script at GET /v1/hosted/analytics/script.js and keeps visitor hashes stable across replicas', async () => {
        await start();
        const script = await app.inject({ method: 'GET', url: '/v1/hosted/analytics/script.js' });
        expect(script.statusCode).toBe(200);
        expect(script.headers['content-type']).toContain('application/javascript');
        expect(script.body).toContain('happierAnalytics');

        const { createHostedAnalyticsService } = await import('./hostedAnalyticsService');
        const envWithSecret = { ...process.env, HAPPIER_ANALYTICS_VISITOR_SALT_SECRET: 'shared-cloud-visitor-secret' };
        const replicaA = createHostedAnalyticsService(envWithSecret);
        const replicaB = createHostedAnalyticsService(envWithSecret);
        const f = await fixture();
        const r1 = await replicaA.ingestHostedAnalyticsEvents({
            key: f.key,
            origin,
            ip: '198.51.100.42',
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/125.0.0.0 Safari/537.36',
            body: { events: [{ name: '$pageview', path: '/' }] },
            privacyOptOut: false,
        });
        const r2 = await replicaB.ingestHostedAnalyticsEvents({
            key: f.key,
            origin,
            ip: '198.51.100.42',
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/125.0.0.0 Safari/537.36',
            body: { events: [{ name: '$pageview', path: '/pricing' }] },
            privacyOptOut: false,
        });
        expect(r1.status).toBe(200);
        expect(r2.status).toBe(200);
        expect(writes).toHaveLength(2);
        expect(writes[0]?.[0]?.actor_id).toBeTruthy();
        expect(writes[1]?.[0]?.actor_id).toBe(writes[0]?.[0]?.actor_id);
    });
});
