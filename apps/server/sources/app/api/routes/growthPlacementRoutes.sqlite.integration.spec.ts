import { createDeferred } from '@/testkit/createDeferred';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import fastifyRateLimit from '@fastify/rate-limit';
import fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { encodeBase64 } from 'privacy-kit';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { SOCIAL_SCHEDULED_POST_ACTION_V1, type ActionExecutionOptions, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import * as seo from '@happier-dev/plugins-seo';
import { cloudCrawlRows, createCrawlRecord } from '@happier-dev/plugins-seo/hosted';
import { growthGscRowV1Schema } from '@happier-dev/protocol/growth/gscRowsV1';
import { MACHINE_RPC_MAX_RESPONSE_UTF8_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import * as social from '@happier-dev/plugins-social';
import { sites } from '../../../../../../packages/plugins/seo/src/sites';
import { activate as activateBing, bingAccount } from '../../../../../../packages/plugins/seo/src/bing';
import { activateAccount } from '../../../../../../packages/plugins/seo/src/accountRuntime';
import { keywordLists } from '../../../../../../packages/plugins/seo/src/keywords';
import { scheduledPosts } from '../../../../../../packages/plugins/social/src/postRecords';
import { socialAccountActions } from '../../../../../../packages/plugins/social/src/socialAccountActions';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { frameSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { sealAesGcmPayloadWebCrypto } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { SocialScheduledPostActionInputSchemasV1 } from '@happier-dev/protocol/growth/socialScheduledPostActionsV1';
import { WorkflowTriggerAddRequestV1Schema, WorkflowTriggerRemoveRequestV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { registerApiRoutes } from '@/app/api/api';
import { createApiServer } from '@/app/api/apiServer';
import type { Fastify } from '@/app/api/types';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { registerGrowthMediaDeliveryRoute } from '@/app/api/routes/growthMediaDelivery';
import { growthPlacementRoutes } from '@/app/api/routes/growthPlacementRoutes';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { resolveApiRateLimitPluginOptions } from '@/app/api/utils/apiRateLimitPolicy';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { registerAuthEmailApplicationLinkTarget } from '@/app/auth/email/resolveAuthEmailDelivery';
import { GROWTH_MEDIA_DELIVERY_PATH } from '@/app/growth/growthMediaDelivery';
import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { mutateQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { growthMediaGrantKey } from '@/app/growth/growthMediaGrantKey';
import { startHostedGrowthMediaDelivery } from '@/app/growth/hostedGrowthMediaDelivery';
import { setHomeSettings } from '@/app/home/settings/homeSettings';
import { runRetentionDryRun } from '@/app/retention/runtime/runRetentionDryRun';
import { startRetentionWorker } from '@/app/retention/runtime/startRetentionWorker';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { startGrowthWorker } from '@/app/workers/growthWorker';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqliteTransactionModes, observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { readDatabaseTransactionTimeoutsFromEnv } from '@/config/databaseTransactions';

let harness: LightSqliteHarness;
const app = createApiServer().withTypeProvider<ZodTypeProvider>() as unknown as Fastify;

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-growth-api-', initAuth: true, initEncrypt: true, initFiles: true,
        env: {
            HAPPIER_PUBLIC_SERVER_URL: 'https://worker.example',
            HAPPIER_GROWTH_MEDIA_MAX_STORED_BYTES: '4096',
            HAPPIER_GROWTH_MEDIA_MAX_PLAINTEXT_BYTES: '4096',
            HAPPIER_GROWTH_MEDIA_CONCURRENT_BODIES: '1',
            HAPPIER_GROWTH_MEDIA_REQUESTS_PER_GRANT: '8',
        },
    });
    await app.register(fastifyRateLimit, resolveApiRateLimitPluginOptions(process.env));
    enableSchemaValidation(app);
    enableAuthentication(app);
    registerApiRoutes(app);
    await app.ready();
}, 120_000);

afterAll(async () => {
    await app.close();
    registerAuthEmailApplicationLinkTarget(null);
    await harness?.close();
});

it('atomically replaces Bing observations for only the caller’s settled Cloud site', async () => {
    const makeAccount = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const [owner, neighbor] = await Promise.all([makeAccount(), makeAccount()]);
    const token = (id: string) => createAccountTokenForTests(id, { kind: 'account', authority: 'present_user' });
    const [ownerToken, neighborToken] = await Promise.all([token(owner.id), token(neighbor.id)]);
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    await store.createPlacement(siteId, { kind: 'cloud' });
    const machineSite = randomUUID();
    const oldHistoryMachine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
    await store.createPlacement(machineSite, { kind: 'machine', machineId: oldHistoryMachine.id });
    const metrics = { clicks: 4, impressions: 12, ctr: null, position: null };
    const date = '2026-12-24';
    const dimension = { dimension: 'query', key: 'initial', windowStart: date, windowEnd: date, incomplete: true, ...metrics };
    const observation = { property: 'https://example.com/', daily: [{ date, ...metrics }], dimensions: [dimension] };
    const post = (body: unknown, target = siteId, bearer = ownerToken) => app.inject({
        method: 'POST', url: `/v1/growth/sites/${target}/placement/bing-observation`,
        headers: { authorization: `Bearer ${bearer}` }, payload: body as Record<string, unknown>,
    });
    const payload = { revision: 1, observation };
    expect((await post(payload)).statusCode).toBe(200);
    expect((await post(payload)).statusCode).toBe(200);
    expect((await post(payload, siteId, neighborToken)).statusCode).toBe(409);
    expect((await post(payload, machineSite)).statusCode).toBe(409);
    expect((await post({ ...payload, revision: 2 })).statusCode).toBe(409);
    expect((await post({ ...payload, observation: { ...observation, dimensions: [{ ...dimension, dimension: 'query_page' }] } })).statusCode).toBe(400);
    const rows = () => store.listSiteRows(siteId, 'seoHistory', { take: 10 });
    expect(await rows()).toHaveLength(2);
    expect((await post({ ...payload, observation: { ...observation, dimensions: [{ ...dimension, key: 'replacement' }] } })).statusCode).toBe(200);
    expect(await rows()).toMatchObject([
        { value: { row: { source: 'bing', clicks: 4 } } },
        { value: { row: { source: 'bing', key: 'replacement' } } },
    ]);
    const prior = await rows();
    let deleted = false;
    const stop = observeSqliteRequests({
        after(request) {
            if (request.model === 'UserKVStore' && request.action === 'deleteMany') deleted = true;
        },
        before(request) {
            if (deleted && request.action === 'executeRaw' && request.rawSql?.includes('UserKVStore'))
                throw new Error('fixture Bing batch failure');
        },
    });
    try {
        expect((await post({ ...payload, observation: { ...observation, dimensions: [{ ...dimension, key: 'failed' }] } })).statusCode).toBe(500);
        expect(deleted).toBe(true);
    } finally { stop(); }
    expect(await rows()).toEqual(prior);
    const moving = await store.beginMove(siteId, 1, { kind: 'machine', machineId: oldHistoryMachine.id });
    expect(moving).toMatchObject({ ok: true, placement: { kind: 'moving' } });
    if (!moving.ok) throw new Error('Expected moving placement');
    expect((await post({ ...payload, revision: moving.revision })).statusCode).toBe(409);
    expect(await rows()).toHaveLength(2);
});

it('meters hosted CrUX by the admitted requester across two executors and leaves the teammate capacity', async () => {
    const makeAccount = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const [owner, teammate] = await Promise.all([makeAccount(), makeAccount()]);
    const team = await db.team.create({ data: { name: 'Speed Team', paidSeats: 2 } });
    await db.teamMembership.createMany({ data: [owner, teammate].map(({ id: accountId }) => ({
        accountId, teamId: team.id, role: 'member', status: 'active',
    })) });
    const placeSite = async (accountId: string) => {
        const siteId = randomUUID();
        await createHostedGrowthStore(accountId).createPlacement(siteId, { kind: 'cloud' });
        return siteId;
    };
    const [ownerSite, teammateSite] = await Promise.all([placeSite(owner.id), placeSite(teammate.id)]);
    const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const teammateToken = await createAccountTokenForTests(teammate.id, { kind: 'account', authority: 'present_user' });
    const otherExecutor = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    enableSchemaValidation(otherExecutor);
    enableAuthentication(otherExecutor);
    growthPlacementRoutes(otherExecutor);
    await otherExecutor.ready();
    const freeze = new Date(Math.ceil(Date.now() / 60_000) * 60_000);
    // CrUX's current release is Monday 04:00 UTC, with history through the preceding Saturday.
    const release = new Date(freeze);
    release.setUTCHours(release.getUTCHours() - 4);
    const end = new Date(Date.UTC(release.getUTCFullYear(), release.getUTCMonth(),
        release.getUTCDate() - (release.getUTCDay() + 6) % 7 - 2));
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - 27);
    const cruxDate = (date: Date) => ({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() });
    let refuseProvider = false;
    const vendor = vi.fn<typeof fetch>(async (url, init) => {
        expect(String(url)).toBe('https://chromeuxreport.googleapis.com/v1/records:queryHistoryRecord');
        expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('fixture-speed-key');
        if (refuseProvider) return new Response(null, { status: 429 });
        return Response.json({ record: {
            collectionPeriods: [{ firstDate: cruxDate(start), lastDate: cruxDate(end) }],
            metrics: { interaction_to_next_paint: { percentilesTimeseries: { p75s: [140] } } },
        } });
    });
    vi.stubGlobal('fetch', vendor);
    vi.stubEnv('HAPPIER_SEO_CRUX_API_KEY', 'fixture-speed-key');
    vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify({ v: 1, graceDays: 30, supporter: null,
        plans: [{ id: 'pro', name: 'Pro', limits: { sessionRetentionDays: null, subagentRetentionDays: null,
            toolOutputRetentionDays: null, pinnedSessions: null, artifactStorageBytes: null, growthGscSyncsPerMonth: 31,
        }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
        teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }] },
    }));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(freeze);
    const measure = (executor: typeof app, siteId: string, token: string, page: number, ref = '') => executor.inject({
        method: 'POST', url: `/v1/growth/sites/${siteId}/speed`, headers: { authorization: `Bearer ${token}` },
        payload: { vendor: 'crux', url: `https://8.8.8.8/page-${page}${ref}`, scope: 'url', formFactor: 'PHONE' },
    });
    try {
        const first = await measure(app, ownerSite, ownerToken, 0);
        expect(first.statusCode).toBe(200);
        expect(first.json()).toMatchObject({ status: 'synced', periods: 1 });
        expect((await measure(otherExecutor, ownerSite, ownerToken, 0, '?campaign=launch#heading')).json())
            .toEqual({ status: 'up_to_date' });
        expect(vendor).toHaveBeenCalledTimes(1);
        for (let index = 1; index < 37; index++) {
            const admitted = await measure(index % 2 === 0 ? app : otherExecutor, ownerSite, ownerToken, index);
            expect(admitted.json()).toMatchObject({ status: 'synced', periods: 1 });
        }
        expect(vendor).toHaveBeenCalledTimes(37);
        expect((await measure(otherExecutor, ownerSite, ownerToken, 37)).json()).toEqual({ status: 'rate_limited' });
        expect((await measure(app, ownerSite, teammateToken, 0)).statusCode).toBe(409);
        expect(vendor).toHaveBeenCalledTimes(37);
        const peer = await measure(otherExecutor, teammateSite, teammateToken, 0);
        expect(peer.json()).toMatchObject({ status: 'synced', periods: 1 });
        refuseProvider = true;
        expect((await measure(app, teammateSite, teammateToken, 1)).json()).toEqual({ status: 'rate_limited' });
        expect(vendor).toHaveBeenCalledTimes(39);
        const charges = await db.hostedUsageBucket.findMany({ where: { ownerId: { in: [owner.id, teammate.id, team.id] } },
            select: { ownerId: true, ownerKind: true, settled: true },
        });
        expect(charges).toHaveLength(2);
        expect(charges).toEqual(expect.arrayContaining([
            { ownerId: owner.id, ownerKind: 'account', settled: 37 },
            { ownerId: teammate.id, ownerKind: 'account', settled: 2 },
        ]));
        const installed = await createHostedGrowthStore(owner.id).listPlacedSiteRows(ownerSite, 'seoHistory', { take: 38 });
        expect(installed).toHaveLength(37);
        expect(installed).toEqual(expect.arrayContaining([expect.objectContaining({
            value: { table: 'cwv_crux_weekly', row: expect.objectContaining({ inp: 140, location: 'https://8.8.8.8/page-0' }) },
        })]));
        vi.setSystemTime(new Date(freeze.getTime() + 60_000));
        refuseProvider = false;
        expect((await measure(otherExecutor, ownerSite, ownerToken, 37)).json()).toMatchObject({ status: 'synced' });
        expect(vendor).toHaveBeenCalledTimes(40);

        vi.stubEnv('HAPPIER_SEO_PSI_API_KEY', 'fixture-psi-key');
        vi.stubEnv('HAPPIER_SEO_PSI_PROJECT_REQUESTS_PER_100_SECONDS', '4');
        vendor.mockImplementation(async url => {
            const request = new URL(String(url));
            expect(request.origin).toBe('https://www.googleapis.com');
            expect(request.searchParams.get('url')).toBe('https://8.8.8.8/lab');
            return Response.json({ lighthouseResult: {
                lighthouseVersion: '13.0.0', audits: { 'total-blocking-time': { numericValue: 130 } },
            } });
        });
        const measureLab = () => otherExecutor.inject({
            method: 'POST', url: `/v1/growth/sites/${ownerSite}/speed`,
            headers: { authorization: `Bearer ${ownerToken}` },
            payload: { vendor: 'psi', url: 'https://8.8.8.8/lab', formFactor: 'PHONE', environmentId: null },
        });
        const freshLab = await measureLab();
        expect(freshLab.statusCode).toBe(200);
        expect(freshLab.json()).toMatchObject({ status: 'measured', sample: { kind: 'seoHistory' } });
        const { sample } = freshLab.json();
        await expect(createHostedGrowthStore(owner.id).readSiteRow(ownerSite, 'seoHistory', sample.id))
            .resolves.toEqual(sample);
        expect((await measureLab()).json()).toEqual({ status: 'rate_limited' });
        expect(vendor).toHaveBeenCalledTimes(41);
    } finally {
        vi.useRealTimers();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        await otherExecutor.close();
    }
});

it('does not expose inline Cloud Search Console execution', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const response = await app.inject({ method: 'POST', url: `/v1/growth/sites/${randomUUID()}/gsc-sync`,
        headers: { authorization: `Bearer ${token}` },
        payload: { gscProperty: 'sc-domain:example.com', secret: { resourceId: randomUUID(), revision: 1 } },
    });
    expect(response.statusCode).toBe(404);
});

it('counts only the requested Cloud history prefix for its Account', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const neighbor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const siteId = randomUUID();
    const store = createHostedGrowthStore(owner.id);
    await store.createPlacement(siteId, { kind: 'cloud' });
    await store.writeSiteRows(siteId, 1, [
        { kind: 'crawlPage', id: 'crawl-1/page-a', value: { crawlId: 'crawl-1', page: { url: 'https://example.com/a' } } },
        { kind: 'crawlPage', id: 'crawl-1/page-b', value: { crawlId: 'crawl-1', page: { url: 'https://example.com/b' } } },
        { kind: 'crawlPage', id: 'crawl-2/page-a', value: { crawlId: 'crawl-2', page: { url: 'https://example.com/c' } } },
    ]);
    const path = `/v1/growth/sites/${siteId}/row-count?kind=crawlPage&idPrefix=crawl-1%2F`;
    const read = async (accountId: string) => app.inject({ method: 'GET', url: path,
        headers: { authorization: `Bearer ${await createAccountTokenForTests(accountId,
            { kind: 'account', authority: 'present_user' })}` } });
    expect((await read(owner.id)).json()).toEqual({ count: 2 });
    expect((await read(neighbor.id)).statusCode).toBe(409);
    expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(401);
});

it('reads selected Cloud crawl pages in one history query under the Account placement', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const neighbor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const siteId = randomUUID();
    const store = createHostedGrowthStore(owner.id);
    const rows = ['a', 'a-other', 'b', 'c'].map(suffix => ({
        kind: 'crawlPage' as const, id: `crawl-1/${suffix}`,
        value: { crawlId: 'crawl-1', page: { url: `https://example.com/${suffix}` } },
    }));
    await store.createPlacement(siteId, { kind: 'cloud' });
    await store.writeSiteRows(siteId, 1, rows);
    const read = async (accountId: string) => app.inject({ method: 'POST', url: `/v1/growth/sites/${siteId}/rows`,
        headers: { authorization: `Bearer ${await createAccountTokenForTests(accountId,
            { kind: 'account', authority: 'present_user' })}` },
        payload: { kind: 'crawlPage', ids: ['crawl-1/b', 'crawl-1/a', 'crawl-1/a', 'crawl-1/missing'] } });
    let historyReads = 0;
    const stop = observeSqliteRequests({ before: request => {
        if (request.model === 'UserKVStore' && request.action === 'findMany') historyReads++;
    } });
    const response = await read(owner.id).finally(stop);
    expect(historyReads).toBe(1);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ rows: [rows[0], rows[2]] });
    expect((await read(neighbor.id)).statusCode).toBe(409);
});

async function scheduleGsc(accountId: string, siteId: string, target: {
    gscProperty: string; connectedAccountId: string; secret: { resourceId: string; revision: number };
}) {
    const due = new Date(Date.now() - 1_000);
    const automation = await db.automation.create({ data: {
        accountId, name: 'Scheduled Search Console sync', templateCiphertext: 'opaque-gsc-definition',
        templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'gsc_sync',
        cloudGrowthTarget: { siteId, jobKind: 'gsc_sync', ...target },
        triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
            scheduledAt: due, nextRunAt: due } },
    } });
    const pass = await runAutomationScheduleWorkerPass({ now: new Date() });
    expect(pass.failed).toBe(false);
    const where = { automationId: automation.id };
    const select = { state: true, errorCode: true } as const;
    if (!await db.automationRun.findFirst({ where, select: { id: true } })) return null;
    return vi.waitFor(async () => {
        const run = await db.automationRun.findFirstOrThrow({ where, select });
        expect(['succeeded', 'failed']).toContain(run.state);
        return run;
    }, { timeout: 10_000 });
}

it('syncs Cloud Search Console through the admitted worker, reads stored rows, and refuses quota and Machine placement', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const strangerToken = await createAccountTokenForTests(stranger.id, { kind: 'account', authority: 'present_user' });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    await store.createPlacement(siteId, { kind: 'cloud' });
    const resourceId = randomUUID();
    const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const credential = { v: 1, name: 'GSC', kind: 'token',
        value: JSON.stringify({ client_email: 'search@example.com', private_key: privateKey }) } as const;
    await db.savedSecretResource.create({ data: {
        id: resourceId, ownerAccountId: owner.id, displayName: 'GSC', kind: 'token', revision: 1,
        encryptionMode: 'plain', storedContent: encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
            content: { t: 'plain', v: { ...credential,
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_gsc_sync' }],
            } }, contentSchema: SavedSecretResourceStoredContentV1Schema,
        }),
    } });
    const today = new Date().toISOString().slice(0, 10);
    let tokenExchanges = 0;
    const signedInAs: unknown[] = [];
    const provider = vi.fn<typeof fetch>(async (url, init) => {
        if (String(url) === 'https://oauth2.googleapis.com/token') {
            tokenExchanges += 1;
            const assertion = new URLSearchParams(await new Response(init?.body).text()).get('assertion') ?? '';
            signedInAs.push(JSON.parse(Buffer.from(assertion.split('.')[1] ?? '', 'base64url').toString()).iss);
            return Response.json({ access_token: 'test-gsc-token' });
        }
        expect(String(url)).toContain('/searchAnalytics/query');
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-gsc-token');
        const { dimensions } = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
        if (tokenExchanges !== 1 && tokenExchanges !== 3 && dimensions[0] === 'date') {
            throw new Error('A repeated property sync must resume after the final day');
        }
        return Response.json({ rows: dimensions[0] === 'date'
            ? [{ keys: [today], clicks: 4, impressions: 10, ctr: 0.4, position: 2 }]
            : [{ keys: (dimensions as string[]).map(dimension => dimension === 'query'
                ? `happier-${tokenExchanges}` : `https://example.com/${tokenExchanges}`), clicks: 4,
                impressions: 10, ctr: 0.4, position: 2 }] });
    });
    vi.stubGlobal('fetch', provider);
    const worker = startGrowthWorker({ env: { HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 30,
        supporter: null, plans: [{ id: 'pro', name: 'Pro', limits: {
            sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
            pinnedSessions: null, artifactStorageBytes: null, growthGscSyncsPerMonth: 31,
        }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
        teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }] },
    }) } });
    const body = { gscProperty: 'sc-domain:example.com', connectedAccountId: 'service-account',
        secret: { resourceId, revision: 1 } };
    const sync = (target: string, accountId: string, payload = body) => scheduleGsc(accountId, target, payload);
    const read = (bearer: string) => app.inject({ method: 'GET', url: `/v1/growth/sites/${siteId}/rows?kind=gscDay&take=10`,
        headers: { authorization: `Bearer ${bearer}` } });
    try {
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: 'test' } });
        expect(await store.beginMove(siteId, 1, { kind: 'machine', machineId })).toMatchObject({
            ok: true, revision: 2, placement: { kind: 'moving', from: { kind: 'cloud' } },
        });
        expect(await sync(siteId, stranger.id)).toBeNull();
        expect(await sync(siteId, owner.id)).toEqual({ state: 'succeeded', errorCode: null });
        expect(await store.readPlacement(siteId)).toEqual({ revision: 3, placement: { kind: 'cloud' } });
        expect((await read(token)).json()).toMatchObject({ rows: [{ kind: 'gscDay', value: { clicks: 4 } }] });
        const dimensions = () => app.inject({ method: 'GET',
            url: `/v1/growth/sites/${siteId}/rows?kind=gscDimension&take=10`,
            headers: { authorization: `Bearer ${token}` } });
        expect((await dimensions()).json().rows).toHaveLength(3);
        expect(await sync(siteId, owner.id)).toEqual({ state: 'succeeded', errorCode: null });
        const refreshed = (await dimensions()).json().rows;
        expect(refreshed).toHaveLength(3);
        expect(refreshed).toEqual(expect.arrayContaining([
            expect.objectContaining({ value: expect.objectContaining({ key: 'happier-2' }) }),
        ]));
        expect(await sync(siteId, owner.id, { ...body, gscProperty: 'sc-domain:other.example' }))
            .toEqual({ state: 'succeeded', errorCode: null });
        expect((await dimensions()).json().rows).toHaveLength(6);
        expect(await sync(siteId, owner.id)).toEqual({ state: 'succeeded', errorCode: null });
        expect((await dimensions()).json().rows).toHaveLength(6);
        expect((await read(strangerToken)).statusCode).toBe(409);
        // The person replaces the key. The schedule still names the revision it was saved with.
        const updateSecret = (expectedRevision: number, content: Record<string, unknown>) => app.inject({
            method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.update', 'POST'),
            headers: { authorization: `Bearer ${token}` },
            payload: { resourceId, expectedRevision, displayName: 'GSC', kind: 'token', storedContent: { t: 'plain', v: content } },
        });
        const replaced = await updateSecret(1, { ...credential,
            value: JSON.stringify({ client_email: 'replacement@example.com', private_key: privateKey }),
            hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_gsc_sync' }] });
        expect(replaced.statusCode, replaced.body).toBe(200);
        expect(await sync(siteId, owner.id)).toEqual({ state: 'succeeded', errorCode: null });
        expect(signedInAs.slice(-2)).toEqual(['search@example.com', 'replacement@example.com']);
        const strangerSite = randomUUID();
        await createHostedGrowthStore(stranger.id).createPlacement(strangerSite, { kind: 'cloud' });
        expect(await sync(strangerSite, stranger.id)).toEqual({ state: 'failed', errorCode: 'binding_not_found' });
        const bucket = await db.hostedUsageBucket.findFirstOrThrow({ where: { ownerId: owner.id, metric: 'growth_gsc_syncs' } });
        expect(bucket).toMatchObject({ reserved: 0, settled: 5 });
        await db.hostedUsageBucket.update({ where: { ownerKind_ownerId_period_metric: {
            ownerKind: bucket.ownerKind, ownerId: bucket.ownerId, period: bucket.period, metric: bucket.metric,
        } }, data: { settled: 31 } });
        const retainedDays = (await read(token)).json().rows;
        expect(retainedDays.map((row: { value: { property: string } }) => row.value.property).sort())
            .toEqual(['sc-domain:example.com', 'sc-domain:other.example']);
        const callsBeforeExhaustion = provider.mock.calls.length;
        expect(await sync(siteId, owner.id)).toEqual({ state: 'failed', errorCode: 'bucket_limit_exceeded' });
        expect(provider).toHaveBeenCalledTimes(callsBeforeExhaustion);
        const withdrawn = await updateSecret(2, credential);
        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
        expect(withdrawn.json()).toEqual({ resourceId, revision: 3 });
        expect(await sync(siteId, owner.id)).toEqual({ state: 'failed', errorCode: 'hosted_worker_use_not_allowed' });
        await db.savedSecretResource.delete({ where: { id: resourceId } });
        expect(await sync(siteId, owner.id)).toEqual({ state: 'failed', errorCode: 'binding_not_found' });
        expect((await read(token)).json().rows).toEqual(retainedDays);
        expect(provider).toHaveBeenCalledTimes(callsBeforeExhaustion);
        const machineSiteId = randomUUID();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
        await store.createPlacement(machineSiteId, { kind: 'machine', machineId: machine.id });
        expect(await sync(machineSiteId, owner.id)).toBeNull();
        const moving = await store.beginMove(siteId, 3, { kind: 'machine', machineId: machine.id });
        expect(moving).toMatchObject({ ok: true, placement: { kind: 'moving', from: { kind: 'cloud' } } });
        expect((await read(token)).json().rows).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'gscDay', value: expect.objectContaining({ clicks: 4 }) }),
        ]));
    } finally {
        await worker.stop();
        vi.unstubAllGlobals();
    }
});

function growthCredentialActions(token: string, ref: QualifiedConnectedAccountRef,
    purpose: 'growth_gsc_sync' | 'growth_x_publish', displayName: string) {
    const resourceId = randomUUID();
    const headers = { authorization: `Bearer ${token}` };
    const create = (acceptTerms: boolean) => app.inject({
        method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.create', 'POST'), headers,
        payload: { resourceId, displayName, kind: 'token', encryptionMode: 'plain', storedContent: { t: 'plain', v: {
            v: 3, name: displayName, kind: 'token', source: { kind: 'qualified-connected-account', ref },
            hostedWorkerConsents: [{ service: 'always_on', purpose }],
        } }, ...(acceptTerms ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}) },
    });
    const list = (options?: { token?: string; ref?: QualifiedConnectedAccountRef; purpose?: typeof purpose }) => app.inject({
        method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.hostedCredentials.list', 'POST'),
        headers: options?.token ? { authorization: `Bearer ${options.token}` } : headers,
        payload: { purpose: options?.purpose ?? purpose, ref: options?.ref ?? ref },
    });
    return { create, list };
}

// The plugin testkit bridges App host transport to Home using the Action's own recipe and schedule.
let submittedSchedule: { method: 'POST'; url: string; headers: { authorization: string };
    payload: Record<string, unknown> & { cloudGrowth: object } } | undefined;
async function submitGrowthSchedule(token: string, raw: unknown) {
    const input = WorkflowTriggerAddRequestV1Schema.parse(raw);
    if (!('cloudGrowth' in input) || !input.cloudGrowth || input.target?.kind !== 'inline' || !input.project || !input.display?.name) {
        throw new Error('Expected an inline Home Growth schedule from the plugin');
    }
    const automationId = randomUUID();
    const triggerId = randomUUID();
    submittedSchedule = {
        method: 'POST', url: '/v3/automations', headers: { authorization: `Bearer ${token}` },
        payload: { automationId, name: input.display.name, enabled: true, assignments: [],
            termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
            executionRecipe: { v: 2, templateVersion: 1, triggerEvidence: null,
                workflow: { t: 'plain', v: { workspace: { directory: input.project.directory }, executionTarget: { kind: 'detached_run' },
                    inlineDefinition: input.target.definition, inputs: input.inputs } },
            },
            cloudGrowth: input.cloudGrowth, triggers: [{ triggerId, trigger: input.trigger }],
        },
    };
    const saved = await app.inject(submittedSchedule);
    expect(saved.statusCode, saved.body).toBe(200);
    return { set: { automationId, revision: 1 }, triggerId };
}

it('exchanges Google OAuth on an own Home and refreshes a consented Search Console secret there', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const client = { clientId: 'home-gsc-web', clientSecret: 'home-only-gsc-secret' };
    harness.resetEnv({ HAPPIER_CANONICAL_SERVER_URL: 'https://own.example', HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 30,
        supporter: null, plans: [{ id: 'pro', name: 'Pro', limits: { sessionRetentionDays: null,
            subagentRetentionDays: null, toolOutputRetentionDays: null, pinnedSessions: null,
            artifactStorageBytes: null, growthGscSyncsPerMonth: 31 },
            prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
        teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [] },
    }) });
    // The Home's owner saves the Google client in the App; the environment has none.
    const operator = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', homeRole: 'owner' } });
    expect(await setHomeSettings({ actorAccountId: operator.id, write: { expectedRevision: 0, values: {},
        secrets: { HAPPIER_GSC_OAUTH_WEB_CLIENT: { replace: JSON.stringify(client) } } } })).toMatchObject({ status: 'applied' });
    const store = createHostedGrowthStore(owner.id);
    const collection = createInMemoryAccountCollection({ definition: sites, pluginId: seo.manifest.id }).collection;
    const keywords = createInMemoryAccountCollection({ definition: keywordLists, pluginId: seo.manifest.id }).collection;
    let bridgeFailure: unknown;
    let refuseRetirement = false;
    let refuseRestore = false;
    const siteStorage = {
        ...collection,
        put(...args: Parameters<typeof collection.put>) {
            if (refuseRestore && args[0].syncGscDaily === true) {
                throw new PluginError({ code: 'plugin_collection_conflict' });
            }
            return collection.put(...args);
        },
    };
    const createSeoHost = () => createPluginTestkit({ manifest: seo.manifest, module: { activate: seo.activate, activateAccount(api, target) {
        const bing = bingAccount.declaration.authentication.account;
        if (target?.artifactId === bing.artifactId && target.exportName === bing.exportName) return activateBing(api);
        return activateAccount(api, target);
    } },
        resolveCurrentPluginMaterializationRef: () => null, services: {
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        storage: { account: { collection: (definition: { id: string }) => definition.id === sites.id ? siteStorage : keywords } },
        growthPlacement: { read: store.readPlacement, listSiteRows: async (target: string, kind: string, page: { take: number; idPrefix?: string; afterId?: string }) => {
            const query = new URLSearchParams({ kind, take: String(page.take) });
            if (page.idPrefix) query.set('idPrefix', page.idPrefix);
            if (page.afterId) query.set('afterId', page.afterId);
            const response = await app.inject({ method: 'GET', url: `/v1/growth/sites/${target}/rows?${query}`,
                headers: { authorization: `Bearer ${token}` } });
            expect(response.statusCode, response.body).toBe(200);
            return response.json().rows;
        } },
        actions: { async execute(action: string, input: unknown) {
            try {
                if (action === 'workflow.trigger.add') return await submitGrowthSchedule(token, input);
                expect(action).toBe('workflow.trigger.remove');
                if (refuseRetirement) throw new PluginError({ code: 'approval_required' });
                const removed = WorkflowTriggerRemoveRequestV1Schema.parse(input);
                const row = await db.automation.findUniqueOrThrow({ where: { id: removed.automationId }, include: { triggers: true } });
                expect(row.triggers).toMatchObject([{ id: removed.triggerId }]);
                const [trigger] = row.triggers;
                // The Workflow Action retires Cloud triggers through whole-set reconciliation.
                const response = await app.inject({ method: 'PUT', url: `/v3/automations/${row.id}`,
                    headers: { authorization: `Bearer ${token}` },
                    payload: { name: row.name, description: row.description, enabled: row.enabled,
                        expectedTemplateVersion: row.templateVersion, assignments: [], triggers: [],
                        removedTriggers: [{ triggerId: trigger.id, expectedRevision: trigger.revision }] },
                });
                expect(response.statusCode, response.body).toBe(200);
                return { set: { automationId: row.id, revision: response.json().templateVersion } };
            } catch (error) {
                bridgeFailure = error;
                throw error;
            }
        } },
    } as unknown as PluginInvocationContext['services'] });
    const seoHost = await createSeoHost();
    const siteSettings = { displayName: 'Growth site', baseUrl: 'https://example.com', homeMachineId: 'offline-site-machine',
        serverId: 'test-home', workspaceTarget: { directory: '/site', machineId: 'offline-site-machine' } };
    const invoke = { surface: 'ui' as const, requesterAccount: { accountId: owner.id } };
    const initial = await seoHost.invokeAction(seo.SEO_ACTION_IDS.siteSave, siteSettings, invoke) as { site: { id: string } };
    const siteId = initial.site.id;
    await store.createPlacement(siteId, { kind: 'cloud' });
    const ref = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'selected-gsc-account' };
    const created = await mutateQualifiedConnectedServiceCredential({ accountId: owner.id, ref,
        expectedCredentialRevision: null, authenticationModeId: 'oauth',
        content: { t: 'plain', v: { v: 1, values: { oauthClientId: client.clientId,
            refreshToken: 'refresh-gsc', accessToken: 'expired-access', expiresAtMs: '1' } } },
        metadata: { scopes: ['https://www.googleapis.com/auth/webmasters.readonly'] },
    });
    expect(created.status).toBe('written');
    const outside = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const outsideToken = await createAccountTokenForTests(outside.id, { kind: 'account', authority: 'present_user' });
    const credential = growthCredentialActions(token, ref, 'growth_gsc_sync', 'Home credential for Search Console');
    const unconsented = { resourceId: randomUUID(), revision: 1 };
    await db.savedSecretResource.create({ data: {
        id: unconsented.resourceId, ownerAccountId: owner.id, displayName: 'Unconsented', kind: 'token', revision: 1,
        encryptionMode: 'plain', storedContent: encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', unconsented.resourceId, 'v1'],
            content: { t: 'plain', v: { v: 1, name: 'Unconsented', kind: 'token', value: 'unconsented' } },
            contentSchema: SavedSecretResourceStoredContentV1Schema,
        }),
    } });
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
    let jointPages = ['one', 'two'];
    const provider = vi.fn<typeof fetch>(async (url, init) => {
        if (String(url) === 'https://oauth2.googleapis.com/token') {
            const form = Object.fromEntries(new URLSearchParams(init?.body as string));
            expect(form.client_secret).toBe(client.clientSecret);
            if (form.grant_type === 'authorization_code') return Response.json({ access_token: 'code-access',
                refresh_token: 'refresh-gsc', token_type: 'Bearer', expires_in: 3600,
                scope: 'https://www.googleapis.com/auth/webmasters.readonly' });
            expect(form).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh-gsc' });
            return Response.json({ access_token: 'hosted-access', token_type: 'Bearer', expires_in: 3600 });
        }
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer hosted-access');
        const { dimensions } = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
        if (dimensions.length === 2) return Response.json({ rows: jointPages.map(page => ({
            keys: ['growth', `https://example.com/${page}`], clicks: 1, impressions: 24, ctr: 1 / 24, position: 2,
        })) });
        return Response.json({ rows: [{ keys: [dimensions[0] === 'date' ? (jointPages.length === 2 ? today : tomorrow) : 'growth'],
            clicks: 1, impressions: 2, ctr: 0.5, position: 1 }] });
    });
    vi.stubGlobal('fetch', provider);
    const worker = startGrowthWorker();
    const bearer = (value: string) => ({ authorization: `Bearer ${value}` });
    const exchange = (value: string, clientId = client.clientId) => app.inject({ method: 'POST',
        url: '/v1/connect/qualified/oauth/token', headers: bearer(value), payload: { service: {
            pluginId: 'happier.seo', localId: 'gsc' }, modeId: 'oauth', clientId,
            grant: { kind: 'authorizationCode', code: 'code', verifier: 'verifier',
                redirectUri: 'https://worker.example/oauth/connected-account/callback' } } });
    const sync = (secret: { resourceId: string; revision: number }, connectedAccountId = ref.accountId) =>
        scheduleGsc(owner.id, siteId, { gscProperty: 'sc-domain:example.com', connectedAccountId, secret });
    try {
        expect((await exchange('')).statusCode).toBe(401);
        expect((await exchange(token, 'other-client')).statusCode).toBe(403);
        expect((await exchange(token)).json()).toMatchObject({ accessToken: 'code-access', refreshToken: 'refresh-gsc' });
        expect((await credential.list()).json()).toEqual({ resources: [] });
        const receipt = await credential.create(false);
        expect(receipt.statusCode, receipt.body).toBe(200);
        const secret = receipt.json<{ resourceId: string; revision: number }>();
        expect((await credential.list()).json()).toMatchObject({ resources: [secret] });
        expect((await credential.list({ token: outsideToken })).json()).toEqual({ resources: [] });
        expect((await credential.list({ purpose: 'growth_x_publish' })).json()).toEqual({ resources: [] });
        expect(await db.machine.count({ where: { accountId: owner.id } })).toBe(0);
        expect(await sync(unconsented)).toEqual({ state: 'failed', errorCode: 'hosted_worker_use_not_allowed' });
        expect(await sync(secret, 'other-account')).toEqual({ state: 'failed', errorCode: 'cloud_credential_missing' });
        const saved = await seoHost.invokeAction(seo.SEO_ACTION_IDS.siteSave, {
            ...siteSettings, id: siteId, gscProperty: 'sc-domain:example.com', gscConnectedAccountId: ref.accountId,
            cloudGscSecret: secret, syncGscDaily: true,
        }, invoke) as { site: { workflowTriggers: { daily: { automationId: string; triggerId: string } } } };
        expect(saved.site).toMatchObject({ cloudGscSecret: secret, syncGscDaily: true });
        const original = saved.site.workflowTriggers.daily;
        const schedule = submittedSchedule!;
        expect(schedule.payload.automationId).toBe(original.automationId);
        expect((await app.inject(schedule)).statusCode).toBe(200);
        const otherProperty = await app.inject({ ...schedule, payload: { ...schedule.payload,
            cloudGrowth: { ...schedule.payload.cloudGrowth, gscProperty: 'sc-domain:other.example' } } });
        expect(otherProperty.statusCode, otherProperty.body).toBe(409);
        await seoHost.invokeAction(seo.SEO_ACTION_IDS.keywordsSave, {
            name: 'Tracked', siteId, terms: [{ id: 'term', keyword: 'growth', priority: 1, source: 'manual' }],
        }, invoke).catch(error => { throw bridgeFailure ?? new Error(error.code, { cause: error }); });
        // Saving keywords leaves the consented daily sync alone.
        expect((await collection.get(siteId))!.value.workflowTriggers).toMatchObject({ daily: original });
        const { automationId, triggerId } = original;
        const due = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        expect(due).toMatchObject({ scheduleKind: 'interval', enabled: true, automationId });
        expect(due.nextRunAt).toBeInstanceOf(Date);
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(due.nextRunAt!.getTime() + 1);
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        await vi.waitFor(async () => {
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId },
                select: { state: true, errorCode: true, assignments: true } });
            expect(run).toEqual({ state: 'succeeded', errorCode: null, assignments: [] });
        }, { timeout: 10_000 });
        expect(await store.listSiteRows(siteId, 'gscDay', { take: 10 })).toMatchObject([{
            value: { clicks: 1 },
        }]);
        const jointDimensions = async () => (await store.listSiteRows(siteId, 'gscDimension', { take: 20 }))
            .map(row => growthGscRowV1Schema.parse(row))
            .flatMap(row => row.kind === 'gscDimension' && row.value.dimension === 'query_page' ? [row.value] : []);
        expect(await jointDimensions()).toHaveLength(2);
        const crawl = createCrawlRecord('stored-crawl', { trigger: 'manual', environmentId: null, deploymentId: null,
            receiptRevision: null, deploymentObservedAt: null, commitSha: null, servingUrl: siteSettings.baseUrl,
            startedAt: Date.now(), finishedAt: Date.now() }, {
            state: 'succeeded', failureCode: null, discovery: 'links', sitemapStatus: 'absent', truncated: false, pages: [], links: new Map(),
            robots: { status: 'absent', bots: [] }, llms: { experimental: true, status: 'absent', brokenLinks: [] },
        });
        expect(await store.writeSiteRows(siteId, 1, cloudCrawlRows(crawl))).toEqual({ ok: true });
        const audit = () => seoHost.invokeAction(seo.SEO_ACTION_IDS.audit, { siteId }, invoke);
        await expect(audit()).resolves.toMatchObject({ findings: expect.arrayContaining([expect.objectContaining({
            code: 'gsc_keyword_cannibalization',
            urls: expect.arrayContaining(['https://example.com/one', 'https://example.com/two']),
        })]) });
        jointPages = ['two'];
        const following = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        vi.setSystemTime(following.nextRunAt!.getTime() + 1);
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        await vi.waitFor(async () => {
            const runs = await db.automationRun.findMany({ where: { automationId }, select: { state: true } });
            expect(runs).toEqual([{ state: 'succeeded' }, { state: 'succeeded' }]);
        }, { timeout: 10_000 });
        expect(await jointDimensions()).toMatchObject([{ key: JSON.stringify(['growth', 'https://example.com/two']), windowEnd: tomorrow }]);
        await expect(audit()).resolves.toMatchObject({ findings: expect.not.arrayContaining([
            expect.objectContaining({ code: 'gsc_keyword_cannibalization' }),
        ]) });
        const nextDue = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        const turnOff = () => seoHost.invokeAction(seo.SEO_ACTION_IDS.siteSave, {
            ...siteSettings, id: siteId, gscProperty: 'sc-domain:example.com', gscConnectedAccountId: ref.accountId,
            cloudGscSecret: secret, syncGscDaily: false,
        }, invoke);
        refuseRetirement = refuseRestore = true;
        await expect(turnOff()).rejects.toMatchObject({ code: 'approval_required' });
        refuseRetirement = refuseRestore = false;
        await turnOff();
        const reopened = await createSeoHost();
        try {
            await expect(reopened.invokeAction(seo.SEO_ACTION_IDS.sitesList, {}, invoke)).resolves.toMatchObject({
                items: [{ id: siteId, syncGscDaily: false }],
            });
        } finally {
            await reopened.dispose();
        }
        vi.setSystemTime(nextDue.nextRunAt!.getTime() + 1);
        await expect(runAutomationScheduleWorkerPass({ now: new Date() })).resolves.toMatchObject({ failed: false });
        expect(await db.automationRun.count({ where: { automationId } })).toBe(2);
    } finally {
        await worker.stop();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        await db.homeSettings.deleteMany();
        harness.resetEnv();
        await seoHost.dispose();
    }
});

it('publishes a scheduled X post from Home using the linked credential grant with no Machine', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    await store.createPlacement(siteId, { kind: 'cloud' });
    const ref = { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'social-author' };
    const connected = await mutateQualifiedConnectedServiceCredential({ accountId: owner.id, ref,
        expectedCredentialRevision: null, authenticationModeId: 'oauth',
        content: { t: 'plain', v: { v: 1, values: { token: 'fixture-x-access', providerId: ref.accountId,
            handle: 'author', displayName: 'Author', profileUrl: 'https://x.com/author', scopes: 'tweet.write',
            expiresAtMs: String(Date.now() + 3_600_000) } } },
        metadata: { scopes: ['tweet.write'], providerIdentity: { accountId: ref.accountId } },
    });
    expect(connected.status).toBe('written');
    const permissions = growthCredentialActions(token, ref, 'growth_x_publish', 'Home credential for @author');
    expect((await permissions.list()).json()).toEqual({ resources: [] });
    const granted = await permissions.create(true);
    expect(granted.statusCode, granted.body).toBe(200);
    const cloudCredential = granted.json<{ resourceId: string; revision: number }>();
    expect((await permissions.list()).json()).toMatchObject({ resources: [cloudCredential] });
    expect((await permissions.list({ ref: { ...ref, accountId: 'other-x-author' } })).json()).toEqual({ resources: [] });
    expect(await db.machine.count({ where: { accountId: owner.id } })).toBe(0);

    const scheduledAt = Date.now() + 60_000;
    const parts = [{ text: 'An approved post from Home' }];
    const project = { machineId: 'offline-social-machine', directory: '/repo' };
    const collection = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: social.manifest.id }).collection;
    const signal = new AbortController().signal;
    const chosenMachine = { machineId: project.machineId, installationId: 'offline-installation' };
    const services = {
        storage: { account: { collection: () => collection } },
        connectedAccounts: {
            async getBinding() { return null; },
            async materialize() { return { kind: 'environment', env: { HAPPIER_SOCIAL_GRANT: JSON.stringify({
                token: 'fixture-x-access', scopes: ['tweet.write'],
                identity: { id: ref.accountId, handle: 'author', displayName: 'Author', profileUrl: 'https://x.com/author' },
            }) } }; },
        },
        actions: { async execute(action: string | { pluginId: string; localId: string }, input: JsonValue, options?: ActionExecutionOptions) {
            if (typeof action !== 'string') {
                expect(action).toEqual({ pluginId: social.manifest.id, localId: social.SOCIAL_ACTIONS.scheduleOnComputer });
                expect(options?.machineId).toBe(project.machineId);
                return socialHost.invokeAction(action.localId, input, {
                    surface: 'plugin', requesterAccount: { accountId: owner.id }, chosenMachine, signal: options?.signal,
                });
            }
            if (action === 'workflow.trigger.add') return submitGrowthSchedule(token, input);
            if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.get) {
                const { scheduledPostId } = SocialScheduledPostActionInputSchemasV1[SOCIAL_SCHEDULED_POST_ACTION_V1.get].parse(input);
                const row = await store.readScheduledSocialPost(scheduledPostId);
                options?.cloudSocialPost?.opened?.(row);
                return row ? { found: true, revision: row.revision } : { found: false };
            }
            const value = scheduledPosts.schema.parse(options?.cloudSocialPost?.value);
            if (action === SOCIAL_SCHEDULED_POST_ACTION_V1.create) {
                const result = await store.createScheduledSocialPost(value);
                expect(result.ok).toBe(true);
                return result;
            }
            expect(action).toBe(SOCIAL_SCHEDULED_POST_ACTION_V1.put);
            const { expectedRevision } = SocialScheduledPostActionInputSchemasV1[SOCIAL_SCHEDULED_POST_ACTION_V1.put].parse(input);
            const result = await store.putAuthoringScheduledSocialPost(value, expectedRevision);
            expect(result.ok).toBe(true);
            return result;
        } },
    } as unknown as PluginAccountActionContext['services'] & PluginInvocationContext['services'];
    const socialHost = await createPluginTestkit({ manifest: social.manifest, module: social, services });
    const action = socialAccountActions[social.SOCIAL_ACTIONS.schedule];
    const scheduled = await action.run(action.inputSchema.parse({
        targets: [{ account: ref, parts, cloudCredential }], project, siteId, scheduledAt,
    }), {
        plugin: { id: social.manifest.id, version: social.manifest.version },
        contribution: { id: social.SOCIAL_ACTIONS.schedule, qualifiedId: `${social.manifest.id}/actions/${social.SOCIAL_ACTIONS.schedule}` },
        surface: 'ui', invokedAtMs: Date.now(), signal, services,
    });
    if (!('targets' in scheduled)) throw new Error('Expected the composed Social schedule');
    const { status, scheduledPostId, automationId } = scheduled.targets[0]!.outcome;
    expect(status).toBe('scheduled');
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (request, init) => {
        expect(String(request)).toBe('https://api.x.com/2/tweets');
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-x-access');
        expect(JSON.parse(String(init?.body))).toEqual(parts[0]);
        return Response.json({ data: { id: 'fixture-published-post' } }, { status: 201 });
    });
    const worker = startGrowthWorker({ env: process.env });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
        vi.setSystemTime(scheduledAt + 1);
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        await vi.waitFor(async () => {
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId },
                select: { state: true, errorCode: true, assignments: true } });
            expect(run).toEqual({ state: 'succeeded', errorCode: null, assignments: [] });
        }, { timeout: 10_000 });
        expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome)
            .toMatchObject({ status: 'published', posts: [{ id: 'fixture-published-post' }] });
        expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
        vi.useRealTimers();
        await worker.stop();
        fetch.mockRestore();
        await socialHost.dispose();
    }
});

it('ends an issued media capability when its scheduled occurrence settles', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
    const occurrenceKey = randomUUID();
    const automation = await db.automation.create({
        data: { accountId: owner.id, name: 'Scheduled Social post', templateCiphertext: 'sealed' },
    });
    const dueAt = new Date();
    const trigger = await db.automationTrigger.create({
        data: { automationId: automation.id, kind: 'schedule', scheduleKind: 'once', revision: 1,
            nextRunAt: dueAt, scheduledAt: dueAt },
    });
    const run = await db.automationRun.create({
        data: {
            accountId: owner.id, automationId: automation.id, state: 'claimed', attempt: 1, revision: 1,
            triggerId: trigger.id, causeKind: 'trigger', causeTriggerKind: 'schedule', causeTriggerRevision: 1,
            causeOccurredAt: dueAt, causeScheduledFor: dueAt, occurrenceKey,
            scheduledAt: dueAt, dueAt, claimedAt: new Date(),
            leaseExpiresAt: new Date(Date.now() + 60_000),
        },
    });
    const service = startHostedGrowthMediaDelivery();
    const occurrence = new AbortController();
    const media = {
        binding: {
            requesterAccountId: owner.id, ownerAccountId: owner.id, teamId: null, occurrenceId: occurrenceKey,
            jobId: run.id, attempt: 1, artifactId: randomUUID(), revision: 1,
            blobId: randomUUID(), recipientKeyId: 'growth-worker', provider: 'instagram',
        },
            mime: 'image/jpeg', sha256: 'a'.repeat(64), sizeBytes: 12, storedSizeBytes: 100,
    } as const;
    const key = randomBytes(32);
    const signal = new AbortController().signal;
    const head = (mediaUrl: string) => {
        const url = new URL(mediaUrl);
        return app.inject({ method: 'HEAD', url: url.pathname + url.search });
    };
    const unadmitted = await service.issueGrowthMediaDeliveryGrant({
        media: { ...media, binding: { ...media.binding, jobId: randomUUID() } },
        key, signal, occurrenceSignal: new AbortController().signal,
    });
    expect((await head(unadmitted!)).statusCode).toBe(404);

    let activeRunReads = 0;
    const stop = observeSqliteRequests({ before: request => {
        if (request.model === 'AutomationRun' && request.action === 'findFirst') activeRunReads++;
    } });
    const input = { media, key, signal, occurrenceSignal: occurrence.signal };
    const grant = await service.issueGrowthMediaDeliveryGrant(input).finally(stop);
    expect(grant).not.toBeNull();
    expect(activeRunReads).toBe(0);
    // A second URL would reset the configured request allowance for the same blob and occurrence.
    expect(await service.issueGrowthMediaDeliveryGrant(input)).toBe(grant);
    const request = () => head(grant!);
    expect((await request()).statusCode).toBe(200);
    await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', finishedAt: new Date() } });
    expect((await request()).statusCode).toBe(404);
    await service.revokeOccurrenceMediaDeliveryGrants(occurrence.signal);
});

it('refuses to create a site on a revoked or replaced Machine before recording placement', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const headers = { authorization: `Bearer ${token}` };
    const replacement = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
    const store = createHostedGrowthStore(owner.id);
    for (const retirement of [{ revokedAt: new Date() }, { replacedByMachineId: replacement.id }]) {
        const siteId = randomUUID();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test', ...retirement } });
        const response = await app.inject({ method: 'POST', url: `/v1/growth/sites/${siteId}/placement/create`, headers,
            payload: { destination: { kind: 'machine', machineId: machine.id } } });
        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ ok: false, error: 'machine_not_found' });
        expect(await store.readPlacement(siteId)).toBeNull();
    }
});

it('refuses an SEO move to a retired saved Machine before import and keeps the Cloud crawl eligible', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const headers = { authorization: `Bearer ${token}` };
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
    const store = createHostedGrowthStore(owner.id);
    const collection = createInMemoryAccountCollection({ definition: sites, pluginId: seo.manifest.id }).collection;
    const daemonAction = vi.fn(async () => { throw new Error('Unexpected Machine history import'); });
    const postMove = (siteId: string, revision: number, destination: { kind: 'machine'; machineId: string }) =>
        app.inject({ method: 'POST', url: `/v1/growth/sites/${siteId}/placement`, headers,
            payload: { revision, destination } });
    const [accountRuntime, bingRuntime] = await Promise.all([
        import('../../../../../../packages/plugins/seo/src/accountRuntime'),
        import('../../../../../../packages/plugins/seo/src/bing'),
    ]);
    const seoHost = await createPluginTestkit({ manifest: seo.manifest,
        module: { activate: seo.activate, activateAccount(api, target) {
            const bing = bingRuntime.bingAccount.declaration.authentication.account;
            if (target?.artifactId === bing.artifactId && target.exportName === bing.exportName) return bingRuntime.activate(api);
            return accountRuntime.activateAccount(api, target);
        } },
        resolveCurrentPluginMaterializationRef: () => null, services: {
            storage: { account: { collection: () => collection } },
            growthPlacement: {
                read: store.readPlacement,
                async move(siteId: string, revision: number, destination: { kind: 'machine'; machineId: string }) {
                    const response = await postMove(siteId, revision, destination);
                    if (response.statusCode === 404) throw new PluginError({ code: response.json().error });
                    return response.json();
                },
            },
            actions: { execute: daemonAction },
        } as unknown as PluginInvocationContext['services'] });
    const invoke = { surface: 'ui' as const, requesterAccount: { accountId: owner.id } };
    const baseUrl = 'https://example.com';
    const saved = await seoHost.invokeAction(seo.SEO_ACTION_IDS.siteSave, {
        displayName: 'Growth site', baseUrl, homeMachineId: machine.id,
        serverId: 'test-home', workspaceTarget: { directory: '/site', machineId: machine.id },
    }, invoke) as { site: { id: string } };
    const siteId = saved.site.id;
    const cloud = { kind: 'cloud' } as const;
    expect(await store.createPlacement(siteId, cloud)).toEqual({ ok: true, revision: 1, placement: cloud });

    const automationId = randomUUID();
    const cloudGrowth = { siteId, jobKind: 'seo_crawl', baseUrl, maxPages: 2 };
    const schedule = await app.inject({ method: 'POST', url: '/v3/automations', headers,
        payload: { automationId, name: 'Cloud crawl', enabled: true, assignments: [], cloudGrowth,
            triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'once', scheduledAt: Date.parse('2100-01-01T00:00:00Z') } } }],
            executionRecipe: { v: 1, templateVersion: 1, triggerEvidence: null,
                target: { kind: 'contributedAction', action: { pluginId: seo.manifest.id, localId: seo.SEO_ACTION_IDS.crawlRun } },
                template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { siteId } },
                    display: { name: 'Crawl a site', description: null } } },
            },
        } });
    expect(schedule.statusCode, schedule.body).toBeLessThan(300);

    await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
    const destination = { kind: 'machine', machineId: machine.id } as const;
    await expect(seoHost.invokeAction(seo.SEO_ACTION_IDS.siteMove, { siteId, destination }, invoke))
        .rejects.toMatchObject({ code: 'machine_not_found' });
    expect(daemonAction).not.toHaveBeenCalled();
    expect(await store.readPlacement(siteId)).toEqual({ revision: 1, placement: cloud });
    const crawl = await app.inject({ method: 'POST', url: `/v1/growth/sites/${siteId}/seo-crawl`,
        headers: { ...headers, 'idempotency-key': randomUUID() }, payload: { automationId, baseUrl, maxPages: 2 } });
    expect(crawl.statusCode, crawl.body).toBe(202);
    expect(await db.automationRun.findUnique({ where: { id: crawl.json().runId } }))
        .toMatchObject({ accountId: owner.id, cloudSiteId: siteId, state: 'queued' });
});

it('authenticates and completes revision-bound moves in both directions for the site owner', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const tokenOptions = { kind: 'account', authority: 'present_user' } as const;
    const ownerToken = await createAccountTokenForTests(owner.id, tokenOptions);
    const strangerToken = await createAccountTokenForTests(stranger.id, tokenOptions);
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    const machine = { kind: 'machine', machineId: 'original' } as const;
    await db.machine.create({ data: { id: machine.machineId, accountId: owner.id, metadata: 'test' } });
    const foreign = await db.machine.create({ data: { id: randomUUID(), accountId: stranger.id, metadata: 'test' } });
    const cloud = { kind: 'cloud' } as const;
    await store.createPlacement(siteId, machine);
    const read = (token?: string) => app.inject({
        method: 'GET', url: `/v1/growth/sites/${siteId}/placement`,
        headers: token ? { authorization: `Bearer ${token}` } : undefined,
    });
    expect((await read()).statusCode).toBe(401);
    expect((await read(strangerToken)).json()).toEqual({ placement: null });
    expect((await read(ownerToken)).json()).toEqual({ placement: { revision: 1, placement: machine } });
    const post = (payload: object, token?: string) => app.inject({
        method: 'POST', url: `/v1/growth/sites/${siteId}/placement`, payload,
        headers: token ? { authorization: `Bearer ${token}` } : undefined,
    });
    const toCloud = { revision: 1, destination: cloud };
    expect((await post(toCloud)).statusCode).toBe(401);
    expect((await post(toCloud, strangerToken)).statusCode).toBe(409);
    expect((await post({ ...toCloud, revision: '1' }, ownerToken)).statusCode).toBe(400);
    expect((await post(toCloud, ownerToken)).json()).toMatchObject({
        ok: true, revision: 2, placement: { kind: 'moving', imported: false },
    });
    const rows = [{ kind: 'finding', id: 'check-1', value: { code: 'missing_title' } }];
    const importPage = (token: string) => app.inject({
        method: 'POST', url: `/v1/growth/sites/${siteId}/placement/cloud-import-page`,
        payload: { revision: 2, rows }, headers: { authorization: `Bearer ${token}` },
    });
    expect((await importPage(strangerToken)).statusCode).toBe(409);
    expect((await importPage(ownerToken)).json()).toEqual({ ok: true });
    expect((await app.inject({ method: 'POST', url: `/v1/growth/sites/${siteId}/placement/cloud-import-finish`,
        payload: { revision: 2 }, headers: { authorization: `Bearer ${ownerToken}` } })).json()).toEqual({ ok: true });
    expect((await post(toCloud, ownerToken)).json()).toEqual({ ok: true, revision: 3, placement: cloud });
    expect((await read(ownerToken)).json()).toEqual({ placement: { revision: 3, placement: cloud } });
    expect(await store.listSiteRows(siteId, 'finding', { take: 10 })).toEqual(rows);

    const scheduled = (id: string, scheduledSiteId: string) => ({ id, siteId: scheduledSiteId,
        account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'sender' },
        parts: [{ text: 'Scheduled post' }], scheduledAt: Date.now() + 60_000,
        automationId: null, outcome: null, cloudCredential: { resourceId: 'fixture-secret', revision: 1 },
    });
    const pending = scheduled(randomUUID(), siteId);
    const otherSiteId = randomUUID();
    const otherPending = scheduled(randomUUID(), otherSiteId);
    expect(await store.createPlacement(otherSiteId, cloud)).toMatchObject({ ok: true });
    expect(await store.createScheduledSocialPost(pending)).toMatchObject({ ok: true });
    expect(await store.createScheduledSocialPost(otherPending)).toMatchObject({ ok: true });

    const toMachine = { revision: 3, destination: machine };
    for (const kind of ['machine', 'cloud']) {
        const refused = await post({ ...toMachine, destination: { kind, machineId: foreign.id } }, ownerToken);
        expect(refused.statusCode).toBe(404);
        expect(refused.json()).toEqual({ ok: false, error: 'machine_not_found' });
    }
    expect(await store.readPlacement(siteId)).toEqual({ revision: 3, placement: cloud });
    expect((await post({ ...toMachine, revision: 2 }, ownerToken)).statusCode).toBe(409);
    const blocked = await post(toMachine, ownerToken);
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.json()).toEqual({ ok: false, error: 'scheduled_posts_pending' });
    expect(await store.readPlacement(siteId)).toEqual({ revision: 3, placement: cloud });
    expect(await store.deleteScheduledSocialPost(pending.id, 1)).toEqual({ ok: true });
    const activeAutomation = await db.automation.create({ data: {
        accountId: owner.id, name: 'Active Cloud crawl', templateCiphertext: 'sealed',
    } });
    const dueAt = new Date();
    const activeTrigger = await db.automationTrigger.create({ data: {
        automationId: activeAutomation.id, kind: 'schedule', scheduleKind: 'once', revision: 1,
        scheduledAt: dueAt, nextRunAt: dueAt,
    } });
    const activeRun = await db.automationRun.create({ data: {
        accountId: owner.id, automationId: activeAutomation.id, triggerId: activeTrigger.id,
        causeKind: 'trigger', causeTriggerKind: 'schedule', causeTriggerRevision: 1,
        causeOccurredAt: dueAt, causeScheduledFor: dueAt, occurrenceKey: randomUUID(),
        cloudSiteId: siteId, cloudJobKind: 'seo_crawl', state: 'running', scheduledAt: dueAt, dueAt,
    } });
    const busy = await post(toMachine, ownerToken);
    expect(busy.statusCode, busy.body).toBe(409);
    expect(busy.json()).toEqual({ ok: false, error: 'growth_site_busy' });
    await db.automationRun.update({ where: { id: activeRun.id }, data: { state: 'succeeded' } });
    expect((await post(toMachine, ownerToken)).json()).toMatchObject({
        ok: true, revision: 4, placement: { kind: 'moving', imported: false },
    });
    expect(await store.readScheduledSocialPost(otherPending.id)).toMatchObject({ value: otherPending });
    expect((await post({ ...toMachine, transfer: { kind: 'machine', revision: 2 } }, ownerToken)).statusCode).toBe(409);
    await db.machine.update({ where: { id: machine.machineId }, data: { revokedAt: new Date() } });
    expect((await post(toMachine, ownerToken)).json()).toMatchObject({
        ok: true, revision: 4, placement: { kind: 'moving', imported: false },
    });
    const machineImport = { ...toMachine, transfer: { kind: 'machine', revision: 4 } };
    const complete = await post(machineImport, ownerToken);
    expect(complete.statusCode).toBe(200);
    expect(complete.json()).toEqual({ ok: true, revision: 5, placement: machine });
    expect((await post(machineImport, ownerToken)).json()).toEqual(complete.json());
    expect((await post(toMachine, ownerToken)).json()).toEqual(complete.json());
    expect((await post({ ...machineImport, transfer: { kind: 'machine', revision: 2 } }, ownerToken)).statusCode).toBe(409);
    expect(await store.readPlacement(siteId)).toEqual({ revision: 5, placement: machine });
});

it('returns interrupted moves to the source without accepting obsolete transfer traffic', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const headers = { authorization: `Bearer ${token}` };
    const store = createHostedGrowthStore(owner.id);
    const site = randomUUID();
    const machine = { kind: 'machine', machineId: randomUUID() } as const;
    const cloud = { kind: 'cloud' } as const;
    await db.machine.create({ data: { id: machine.machineId, accountId: owner.id, metadata: 'test' } });
    await store.createPlacement(site, machine);
    const url = `/v1/growth/sites/${site}/placement`;
    const post = (payload: object, suffix = '') => app.inject({ method: 'POST', url: url + suffix, headers, payload });
    const rows = Array.from({ length: 142 }, (_, index) => ({ kind: 'finding', id: `preserved-${String(index).padStart(3, '0')}`,
        value: { code: 'missing_title', detail: 'x'.repeat(5600) } }));
    const page = (revision: number) => post({ revision, rows }, '/cloud-import-page');
    const finish = (revision: number) => post({ revision }, '/cloud-import-finish');
    expect((await post({ revision: 1, destination: cloud })).statusCode).toBe(200);
    expect((await page(2)).statusCode).toBe(200);
    expect((await finish(2)).statusCode).toBe(200);
    expect((await post({ revision: 2, destination: machine })).json()).toEqual({ ok: true, revision: 3, placement: machine });
    expect(await store.listSiteRows(site, 'finding', { take: 10 })).toEqual([]);
    expect((await page(2)).statusCode).toBe(409);
    expect((await post({ revision: 1, destination: cloud })).statusCode).toBe(409);

    expect((await post({ revision: 3, destination: cloud })).statusCode).toBe(200);
    expect((await page(4)).statusCode).toBe(200);
    expect((await finish(4)).statusCode).toBe(200);
    expect((await post({ revision: 3, destination: cloud })).json()).toEqual({ ok: true, revision: 5, placement: cloud });
    expect((await post({ revision: 5, destination: machine })).statusCode).toBe(200);
    expect((await post({ revision: 6, destination: cloud })).json()).toEqual({ ok: true, revision: 7, placement: cloud });
    expect((await post({ revision: 5, destination: machine, transfer: { kind: 'machine', revision: 6 } })).statusCode).toBe(409);
    expect(await store.listSiteRows(site, 'finding', { take: rows.length })).toEqual(rows);
    expect((await app.inject({ method: 'DELETE', url: `/v1/growth/sites/${site}`, headers })).statusCode).toBe(200);
    expect(await store.readPlacement(site)).toBeNull();
});

it.each(['plain', 'e2ee'] as const)('imports a maximum Machine export page through the SQLite Home for a %s Account', async encryptionMode => {
    const owner = await db.account.create({ data: encryptionMode === 'e2ee'
        ? { encryptionMode, ...createSignedAccountContentBinding() }
        : { encryptionMode, publicKey: randomUUID() } });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const store = createHostedGrowthStore(owner.id);
    const site = randomUUID();
    const machine = { kind: 'machine', machineId: randomUUID() } as const;
    const cloud = { kind: 'cloud' } as const;
    await db.machine.create({ data: { id: machine.machineId, accountId: owner.id, metadata: 'test' } });
    await store.createPlacement(site, machine);
    const url = `/v1/growth/sites/${site}/placement`;
    const post = (payload: object | string, suffix = '') => app.inject({ method: 'POST', url: url + suffix, headers, payload });
    expect((await post({ revision: 1, destination: cloud })).statusCode).toBe(200);

    const rows = Array.from({ length: Math.floor(MACHINE_RPC_MAX_RESPONSE_UTF8_BYTES / 5_600) }, (_, index) => ({
        kind: 'seoHistory' as const, id: `crawl_pages:maximum-page:page-${String(index).padStart(4, '0')}`,
        value: { table: 'crawl_pages', row: {
            crawl_id: 'maximum-page', url: `https://maximum.example/page-${index}`, title: '',
            in_sitemap: 1, schema_types: '[]', json_ld: '[]', fetched_at: 1,
        } },
    }));
    const exportBytes = () => Buffer.byteLength(JSON.stringify({ ok: true, result: { rows, nextCursor: null } }));
    const remaining = MACHINE_RPC_MAX_RESPONSE_UTF8_BYTES - exportBytes();
    const bytesPerTitle = Math.floor(remaining / rows.length);
    for (const [index, row] of rows.entries()) {
        const titleBytes = bytesPerTitle + Number(index < remaining % rows.length);
        row.value.row.title = '😀'.repeat(Math.floor(titleBytes / 4)) + 'x'.repeat(titleBytes % 4);
    }
    expect(exportBytes()).toBe(MACHINE_RPC_MAX_RESPONSE_UTF8_BYTES);
    const payload = JSON.stringify({ revision: 2, rows });
    const requestBytes = Buffer.byteLength(payload);
    expect(app.initialConfig.bodyLimit).toBe(SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1);
    expect(requestBytes).toBeLessThan(app.initialConfig.bodyLimit!);

    const transaction = db.$transaction;
    const measurements: { elapsedMs: number; timeoutMs?: number }[] = [];
    const timedTransaction = async (...args: [unknown, { timeout?: number }?]) => {
        const startedAt = performance.now();
        try { return await Reflect.apply(transaction, db, args); }
        finally { measurements.push({ elapsedMs: performance.now() - startedAt, timeoutMs: args[1]?.timeout }); }
    };
    Reflect.set(db, '$transaction', timedTransaction);
    let response: Awaited<ReturnType<typeof post>>;
    try { response = await post(payload, '/cloud-import-page'); }
    finally { Reflect.set(db, '$transaction', transaction); }
    expect(response.json()).toEqual({ ok: true });
    const { timeoutMs } = readDatabaseTransactionTimeoutsFromEnv(process.env, 'sqlite');
    expect(measurements).toEqual([{ elapsedMs: expect.any(Number), timeoutMs }]);
    console.info('Maximum Machine export on SQLite Home', {
        encryptionMode, rows: rows.length, exportBytes: exportBytes(), requestBytes,
        bodyLimitBytes: app.initialConfig.bodyLimit, transactionMs: Math.round(measurements[0].elapsedMs), timeoutMs,
    });
    expect((await post({ revision: 2 }, '/cloud-import-finish')).statusCode).toBe(200);
    expect((await post({ revision: 1, destination: cloud })).json()).toEqual({ ok: true, revision: 3, placement: cloud });
    expect(await store.listSiteRows(site, 'seoHistory', { take: rows.length })).toEqual(rows);
});

it.each(['growthCrawlPagesPerMonth', 'growthGscSyncsPerMonth', 'growthSocialJobsPerMonth'] as const)(
    'requires a funded plan and hosted opt-in for Cloud placement with %s alone', async (meter) => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const siteId = randomUUID();
    const store = createHostedGrowthStore(owner.id);
    const machine = { kind: 'machine', machineId: randomUUID() } as const;
    await db.machine.create({ data: { id: machine.machineId, accountId: owner.id, metadata: 'test' } });
    await store.createPlacement(siteId, machine);
    vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', HAPPIER_CLOUD_ORIGIN);
    vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify({ v: 1, graceDays: 30, supporter: null,
        plans: [{ id: 'pro', name: 'Pro', limits: { sessionRetentionDays: null, subagentRetentionDays: null,
            toolOutputRetentionDays: null, pinnedSessions: null, artifactStorageBytes: null, [meter]: 31 },
        prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
        teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }] },
    }));
    const move = (termsAcceptance?: { version: string }) => app.inject({
        method: 'POST', url: `/v1/growth/sites/${siteId}/placement`,
        headers: { authorization: `Bearer ${token}` },
        payload: { revision: 1, destination: { kind: 'cloud' }, ...(termsAcceptance ? { termsAcceptance } : {}) },
    });
    const recorded = () => db.accountLegalAcceptance.findMany({ where: { accountId: owner.id },
        select: { context: true, termsVersion: true } });
    const acceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };
    try {
        const free = await move(acceptance);
        expect(free.statusCode, free.body).toBe(403);
        expect(free.json()).toEqual({ ok: false, error: 'growth_plan_required' });
        expect(await recorded()).toEqual([]);
        expect(await store.readPlacement(siteId)).toEqual({ revision: 1, placement: machine });

        await db.account.update({ where: { id: owner.id }, data: { plan: 'pro' } });
        const missing = await move();
        expect(missing.statusCode, missing.body).toBe(403);
        expect(missing.json()).toEqual({ ok: false, error: 'terms_acceptance_required' });
        expect(await store.readPlacement(siteId)).toEqual({ revision: 1, placement: machine });

        const admitted = await move(acceptance);
        expect(admitted.statusCode, admitted.body).toBe(200);
        expect(admitted.json()).toMatchObject({ ok: true, revision: 2, placement: { kind: 'moving' } });
        expect(await recorded()).toEqual([{ context: 'always_on', termsVersion: HAPPIER_CLOUD_TERMS_VERSION }]);
        expect((await move()).json()).toEqual(admitted.json());

        const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const strangerToken = await createAccountTokenForTests(stranger.id, { kind: 'account', authority: 'present_user' });
        const rows = [
            { kind: 'crawl', id: 'crawl-1', value: { header: {}, summary: {} } },
            { kind: 'seoHistory', id: JSON.stringify(['search_daily', siteId, 'gsc', 'sc-domain:example.com', '2026-12-05']),
                value: { table: 'search_daily', row: { site_id: siteId, source: 'gsc', property: 'sc-domain:example.com',
                    date: '2026-12-05', clicks: 4, impressions: 10, ctr: 0.4, position: 2, synced_at: 1 } } },
        ];
        const transfer = (step: 'page' | 'finish', bearer: string, payload: object) => app.inject({
            method: 'POST', url: `/v1/growth/sites/${siteId}/placement/cloud-import-${step}`,
            headers: { authorization: `Bearer ${bearer}` },
            payload,
        });
        expect((await transfer('page', strangerToken, { revision: 2, rows })).statusCode).toBe(409);
        expect((await transfer('page', token, { revision: 2, rows })).json()).toEqual({ ok: true });
        expect((await transfer('finish', token, { revision: 2 })).json()).toEqual({ ok: true });
        const settled = { ok: true, revision: 3, placement: { kind: 'cloud' } };
        const settling = await captureSqliteTransactionModes('UserKVStore', () => move());
        expect(settling.result.json()).toEqual(settled);
        expect(settling.writeTransactions).toBe(1);
        const retry = await captureSqliteTransactionModes('UserKVStore', () => move());
        expect(retry.result.json()).toEqual(settled);
        expect(retry.writeTransactions).toBe(0);
        expect(await recorded()).toHaveLength(1);
        for (const row of rows) {
            const read = (bearer: string) => app.inject({
                method: 'GET', url: `/v1/growth/sites/${siteId}/rows?kind=${row.kind}&take=10`,
                headers: { authorization: `Bearer ${bearer}` },
            });
            expect((await read(token)).json()).toEqual({ rows: [row] });
            expect((await read(strangerToken)).statusCode).toBe(409);
        }
    } finally {
        vi.unstubAllEnvs();
    }
});

it('erases only the requested site and rejects late Cloud history and scheduled-post writes', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const ownerStore = createHostedGrowthStore(owner.id);
    const foreignStore = createHostedGrowthStore(stranger.id);
    const siteId = randomUUID();
    const neighborId = randomUUID();
    const history = [
        { kind: 'crawl', id: 'crawl-1', value: { header: {}, summary: {} } },
        { kind: 'gscDay', id: 'day-1', value: { clicks: 4 } },
        { kind: 'gscDimension', id: 'query-1', value: { clicks: 4 } },
    ] as const;
    const post = (id: string, siteId: string) => ({ id, siteId,
        account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'sender' },
        parts: [{ text: 'Example post' }], scheduledAt: Date.now() + 60_000,
        automationId: null, outcome: null, cloudCredential: { resourceId: 'fixture-secret', revision: 1 },
    });
    const removedPost = post(randomUUID(), siteId);
    const neighborPost = post(randomUUID(), neighborId);
    const foreignPost = post(removedPost.id, siteId);
    for (const [store, id, scheduled] of [[ownerStore, siteId, removedPost], [ownerStore, neighborId, neighborPost],
        [foreignStore, siteId, foreignPost]] as const) {
        expect(await store.createPlacement(id, { kind: 'cloud' })).toMatchObject({ ok: true });
        expect(await store.writeSiteRows(id, 1, history)).toEqual({ ok: true });
        expect(await store.createScheduledSocialPost(scheduled)).toMatchObject({ ok: true });
    }
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const erase = () => app.inject({ method: 'DELETE', url: `/v1/growth/sites/${siteId}`,
        headers: { authorization: `Bearer ${token}` } });
    const result = await erase();
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toEqual({ ok: true });
    expect((await erase()).json()).toEqual({ ok: true });
    expect(await ownerStore.readPlacement(siteId)).toBeNull();
    expect(await ownerStore.readScheduledSocialPost(removedPost.id)).toBeNull();
    expect(await ownerStore.writeSiteRows(siteId, 1, history)).toEqual({ ok: false, error: 'placement_conflict' });
    expect(await ownerStore.createScheduledSocialPost(removedPost)).toEqual({ ok: false, error: 'placement_conflict' });
    for (const row of history) {
        expect(await ownerStore.listSiteRows(siteId, row.kind, { take: 10 })).toEqual([]);
        expect(await ownerStore.listSiteRows(neighborId, row.kind, { take: 10 })).toEqual([row]);
        expect(await foreignStore.listSiteRows(siteId, row.kind, { take: 10 })).toEqual([row]);
    }
    expect(await ownerStore.readScheduledSocialPost(neighborPost.id)).toMatchObject({ value: neighborPost });
    expect(await foreignStore.readScheduledSocialPost(foreignPost.id)).toMatchObject({ value: foreignPost });
});

it('enrolls an absent Machine site, transfers Cloud history by revisioned pages, and exposes rows only to its requester', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const strangerToken = await createAccountTokenForTests(stranger.id, { kind: 'account', authority: 'present_user' });
    const siteId = randomUUID();
    const machineId = randomUUID();
    await db.machine.create({ data: { id: machineId, accountId: owner.id, metadata: 'test' } });
    const headers = (token: string) => ({ authorization: `Bearer ${token}` });
    const create = (token: string, selectedMachineId = machineId) => app.inject({ method: 'POST',
        url: `/v1/growth/sites/${siteId}/placement/create`, headers: headers(token),
        payload: { destination: { kind: 'machine', machineId: selectedMachineId } } });
    expect((await create(strangerToken)).statusCode).toBe(404);
    expect((await create(ownerToken)).json()).toEqual({ ok: true, revision: 1,
        placement: { kind: 'machine', machineId } });
    expect((await create(ownerToken)).statusCode).toBe(409);
    const begin = await app.inject({ method: 'POST', url: `/v1/growth/sites/${siteId}/placement`,
        headers: headers(ownerToken), payload: { revision: 1, destination: { kind: 'cloud' } } });
    expect(begin.json()).toMatchObject({ ok: true, revision: 2, placement: { kind: 'moving', imported: false } });
    const rows = [{ kind: 'seoHistory', id: JSON.stringify(['search_daily', siteId, 'gsc', 'sc-domain:example.com', '2026-12-05']),
        value: { table: 'search_daily', row: { site_id: siteId, source: 'gsc', property: 'sc-domain:example.com',
            date: '2026-12-05', clicks: 4, impressions: 10, ctr: 0.4, position: 2, synced_at: 1 } } }];
    const page = (token: string, revision: number) => app.inject({ method: 'POST',
        url: `/v1/growth/sites/${siteId}/placement/cloud-import-page`, headers: headers(token), payload: { revision, rows } });
    expect((await page(strangerToken, 2)).statusCode).toBe(409);
    expect((await page(ownerToken, 1)).statusCode).toBe(409);
    expect((await page(ownerToken, 2)).json()).toEqual({ ok: true });
    expect((await page(ownerToken, 2)).json()).toEqual({ ok: true });
    const finish = (token: string) => app.inject({ method: 'POST',
        url: `/v1/growth/sites/${siteId}/placement/cloud-import-finish`, headers: headers(token), payload: { revision: 2 } });
    expect((await finish(ownerToken)).json()).toEqual({ ok: true });
    expect((await app.inject({ method: 'POST', url: `/v1/growth/sites/${siteId}/placement`,
        headers: headers(ownerToken), payload: { revision: 1, destination: { kind: 'cloud' } } })).json())
        .toEqual({ ok: true, revision: 3, placement: { kind: 'cloud' } });
    const read = (token: string) => app.inject({ method: 'GET',
        url: `/v1/growth/sites/${siteId}/rows?kind=seoHistory&take=10`, headers: headers(token) });
    expect((await read(ownerToken)).json()).toEqual({ rows });
    expect((await read(strangerToken)).statusCode).toBe(409);
});

it('serves admitted encrypted media through the DB-backed ingress and refuses revoked or expired capabilities', async () => {
    expect(app.hasRoute({ method: 'GET', url: GROWTH_MEDIA_DELIVERY_PATH })).toBe(true);
    const { accountId: ownerId, rotatedRoot } = await createRotatedE2eeAccount();
    const currentRecipient = (await inReadSnapshot(tx =>
        readCurrentAccountResourceRecipientsInTx(tx, [ownerId]))).get(ownerId);
    if (!currentRecipient) throw new Error('Expected the enrolled Artifact owner recipient');
    const key = randomBytes(32);
    const plaintext = Buffer.from('scheduled media');
    const ciphertext = frameSessionDataKeyBundleV0(await sealAesGcmPayloadWebCrypto(plaintext, key));
    const artifactId = randomUUID();
    const blobId = randomUUID();
    const sha256 = createHash('sha256').update(plaintext).digest('hex');
    const written = await createArtifact({
        actorUserId: ownerId, artifactId, header: Uint8Array.of(2, 0, 3), body: Uint8Array.of(2, 0, 4),
        expectedOwnerContentPublicKeyFingerprint: currentRecipient.recipient.bindingFingerprint,
        dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({
            purpose: 'artifact',
            suite: 'self',
            dataKey: key, contentRoot: rotatedRoot, randomBytes,
        }),
        blob: { blobId, content: { t: 'encrypted', c: encodeBase64(ciphertext) } },
    });
    expect(written).toMatchObject({ ok: true });

    const automation = await db.automation.create({ data: {
        accountId: ownerId, name: 'Scheduled Social post', templateCiphertext: 'sealed',
    } });
    const trigger = await db.automationTrigger.create({ data: {
        automationId: automation.id, kind: 'schedule', scheduleKind: 'once', revision: 1,
        nextRunAt: new Date(), scheduledAt: new Date(),
    } });
    const admittedBinding = async (accountId = ownerId) => {
        const dueAt = new Date();
        const occurrenceKey = randomUUID();
        const run = await db.automationRun.create({ data: {
            accountId, automationId: automation.id, state: 'claimed', attempt: 1, revision: 1,
            triggerId: trigger.id, causeKind: 'trigger', causeTriggerKind: 'schedule', causeTriggerRevision: 1,
            causeOccurredAt: dueAt, causeScheduledFor: dueAt, occurrenceKey,
            scheduledAt: dueAt, dueAt, claimedAt: dueAt, leaseExpiresAt: new Date(Date.now() + 60_000),
        } });
        return { requesterAccountId: accountId, ownerAccountId: ownerId, teamId: null, occurrenceId: occurrenceKey,
            jobId: run.id, attempt: 1, artifactId, revision: 1, blobId,
            recipientKeyId: 'growth-worker', provider: 'instagram' } as const;
    };
    const binding = await admittedBinding();
    const media = { binding, mime: 'image/jpeg', sha256, sizeBytes: plaintext.length, storedSizeBytes: ciphertext.length };
    const service = startHostedGrowthMediaDelivery();
    const separateApi = fastify({ logger: false });
    registerGrowthMediaDeliveryRoute(separateApi, startHostedGrowthMediaDelivery().delivery);
    const get = (url: URL) => separateApi.inject({ method: 'GET', url: url.pathname + url.search });
    const signal = new AbortController().signal;
    try {
        const occurrence = new AbortController();
        const grant = await service.issueGrowthMediaDeliveryGrant({ media, key, signal,
            occurrenceSignal: occurrence.signal });
        expect(grant).not.toBeNull();
        const url = new URL(grant!);
        expect(url.origin).toBe('https://worker.example');
        expect(url.pathname).toBe(GROWTH_MEDIA_DELIVERY_PATH);
        const fetched = await get(url);
        expect(fetched.statusCode).toBe(200);
        expect(fetched.rawPayload).toEqual(plaintext);
        await service.revokeOccurrenceMediaDeliveryGrants(occurrence.signal);
        expect((await get(url)).statusCode).toBe(404);

        const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const foreign = await service.issueGrowthMediaDeliveryGrant({ media: { ...media,
            binding: { ...binding, requesterAccountId: stranger.id } }, key, signal,
            occurrenceSignal: new AbortController().signal });
        expect((await get(new URL(foreign!))).statusCode).toBe(404);

        const revised = await service.issueGrowthMediaDeliveryGrant({ media: { ...media,
            binding: { ...binding, revision: binding.revision + 1 } }, key, signal,
            occurrenceSignal: new AbortController().signal });
        expect(revised).not.toBeNull();
        expect((await get(new URL(revised!))).statusCode).toBe(404);

        const expiring = await service.issueGrowthMediaDeliveryGrant({ media, key, signal,
            occurrenceSignal: new AbortController().signal });
        expect(expiring).not.toBeNull();
        const token = new URL(expiring!).searchParams.get('capability')!;
        const digest = createHash('sha256').update(token).digest('hex');
        const where = { key: growthMediaGrantKey(digest) };
        const stored = await db.repeatKey.findUniqueOrThrow({ where });
        expect(stored.value).not.toBe('');
        const unrelated = await db.repeatKey.create({
            data: { key: randomUUID(), value: 'test repeat key', expiresAt: new Date(stored.expiresAt.getTime() + 60_000) },
        });
        const env = { HAPPIER_SERVER_RETENTION__DRY_RUN: 'true' };
        const expiresAt = new Date(stored.expiresAt.getTime() + 1);
        const clock = vi.useFakeTimers({ toFake: ['Date'] });
        try {
            clock.setSystemTime(expiresAt);
            expect((await get(new URL(expiring!))).statusCode).toBe(410);
            expect((await runRetentionDryRun({ env, now: expiresAt })).status).toBe('ok');
            expect(await db.repeatKey.count({ where })).toBe(1);

            // Simulate process loss by leaving the issued grant behind without invoking its revocation callback.
            const finished = createDeferred<void>();
            const worker = startRetentionWorker({
                readEnv: async () => ({}),
                reclaimStorage: async () => finished.resolve(),
            });
            try {
                await finished.promise;
                expect(await db.repeatKey.count({ where })).toBe(0);
                expect(await db.repeatKey.count({ where: { key: unrelated.key } })).toBe(1);
            } finally { worker.stop(); }
        } finally { clock.useRealTimers(); }
        expect((await separateApi.inject({
            url: GROWTH_MEDIA_DELIVERY_PATH + '?capability=' + randomBytes(32).toString('base64url'),
        })).statusCode).toBe(404);
    } finally { await separateApi.close(); }
});
