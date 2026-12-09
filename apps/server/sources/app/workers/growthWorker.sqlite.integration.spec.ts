import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import type { LookupAddress } from 'node:dns';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { createServer } from 'node:net';
import { Readable } from 'node:stream';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from 'privacy-kit';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeScheduledArtifactBindingTag } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
import { frameSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { sealAesGcmPayloadWebCrypto } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { mutateQualifiedConnectedServiceCredential, readQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { admitScheduledArtifactBlobInTx } from '@/app/artifacts/scheduledArtifactBlobCustody';
import { registerGrowthMediaDeliveryRoute } from '@/app/api/routes/growthMediaDelivery';
import { automationRoutes } from '@/app/api/routes/automations/automationRoutes';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { growthPlacementRoutes } from '@/app/api/routes/growthPlacementRoutes';
import { GROWTH_MEDIA_DELIVERY_PATH } from '@/app/growth/growthMediaDelivery';
import { startHostedGrowthMediaDelivery } from '@/app/growth/hostedGrowthMediaDelivery';
import { readConfiguredGrowthWorkerRecipientPublic } from '@/app/growth/growthWorkerRecipient';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { isVerifiedCloudGrowthJobKind, selectVerifiedCloudGrowthJob } from '@/app/growth/verifiedCloudGrowthJobs';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { decryptString, encryptString } from '@/modules/encrypt';
import { createSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { setHomeSettings } from '@/app/home/settings/homeSettings';

import * as execution from './growthWorker';

const env = {
    HAPPIER_PUBLIC_SERVER_URL: 'https://worker.example',
    HAPPIER_GSC_OAUTH_WEB_CLIENT: JSON.stringify({ clientId: 'gsc-client', clientSecret: 'gsc-secret' }),
    HAPPIER_HOSTED_SQL_CONCURRENCY: '1',
    HAPPIER_GROWTH_MEDIA_MAX_STORED_BYTES: '4096',
    HAPPIER_GROWTH_MEDIA_MAX_PLAINTEXT_BYTES: '4096',
    HAPPIER_GROWTH_MEDIA_CONCURRENT_BODIES: '1',
    HAPPIER_GROWTH_MEDIA_REQUESTS_PER_GRANT: '8',
    HAPPIER_PLANS__CONFIG: JSON.stringify({
    v: 1, graceDays: 30, supporter: null,
    plans: [{ id: 'pro', name: 'Pro', limits: {
        sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
        pinnedSessions: null, artifactStorageBytes: null, growthCrawlPagesPerMonth: 3, growthGscSyncsPerMonth: 2,
        growthSocialJobsPerMonth: 2,
        pinnedSessions: null, artifactStorageBytes: null, growthCrawlPagesPerMonth: 3, growthSocialJobsPerMonth: 2,
        hostedAnalyticsEventsPerMonth: 3, hostedIngressEventsPerMonth: 3,
    }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
    teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }] },
}) };

const account = (plan?: string) => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan } });
const signal = () => new AbortController().signal;
const usage = (ownerId: string, metric: string) => db.hostedUsageBucket.findFirst({ where: { ownerId, metric } });

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((accept, refuse) => { resolve = accept; reject = refuse; });
    return { promise, resolve, reject };
}

async function cloudSite(accountId: string) {
    const siteId = randomUUID();
    const store = createHostedGrowthStore(accountId);
    await expect(store.createPlacement(siteId, { kind: 'cloud' })).resolves.toMatchObject({ ok: true });
    return { store, siteId, crawlId: randomUUID() };
}

function siteNetwork(response: (path: string) => { status: number; body?: string; location?: string }) {
    // Replace the socket boundary while retaining the real DNS validation and pinned Node request options.
    return vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions, receive: (result: unknown) => void) => {
        const request = Object.assign(new EventEmitter(), { end() {
            const row = response(options.path!);
            receive(Object.assign(Readable.from(row.body ? [Buffer.from(row.body)] : []), {
                statusCode: row.status, headers: row.location ? { location: row.location } : {},
            }));
        } });
        return request;
    }) as typeof http.request);
}

describe('Growth worker SQLite execution', () => {
    let harness: LightSqliteHarness;
    let worker: ReturnType<typeof execution.startGrowthWorker>;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-growth-worker-', initAuth: true,
            initEncrypt: true, initFiles: true, env });
    }, 120_000);
    beforeEach(() => {
        worker = execution.startGrowthWorker({ env });
    });
    afterEach(async () => {
        await worker?.stop();
        vi.restoreAllMocks();
    });
    afterAll(async () => { await harness?.close(); });

    it('accepts only the deployed crawl kind and rejects caller-supplied entry points', () => {
        expect(isVerifiedCloudGrowthJobKind('gsc_sync')).toBe(true);
        expect(selectVerifiedCloudGrowthJob('gsc_sync')).not.toBeNull();
        expect(selectVerifiedCloudGrowthJob('account.entry')).toBeNull();
        expect(selectVerifiedCloudGrowthJob('__proto__')).toBeNull();
        const crawl = selectVerifiedCloudGrowthJob('seo_crawl');
        expect(crawl?.input.safeParse({ kind: 'seo_crawl', baseUrl: 'https://example.com', maxPages: 2 }).success).toBe(true);
        expect(crawl?.input.safeParse({
            kind: 'seo_crawl', baseUrl: 'https://example.com', maxPages: 2, entrypoint: '/tmp/plugin.js',
        }).success).toBe(false);
    });

    it('reserves the crawl ceiling before its first socket and settles the pages visited', async () => {
        const owner = await account('pro');
        const { store, siteId, crawlId } = await cloudSite(owner.id);
        const pending = deferred<Awaited<ReturnType<typeof usage>>>();
        const network = siteNetwork(path => {
            if (path === '/robots.txt') void usage(owner.id, 'growth_crawl_pages').then(pending.resolve, pending.reject);
            return path === '/' ? { status: 200, body: '<title>Hosted</title><script>window.location="/external"</script>' }
                : { status: 404 };
        });
        const job = { requesterAccountId: owner.id, siteId, crawlId, baseUrl: 'http://93.184.216.34', maxPages: 3, signal: signal() };
        const crawl = execution.runHostedGrowthSeoCrawl(job);
        expect(await Promise.race([pending.promise, crawl])).toMatchObject({ reserved: 3, settled: 0 });
        const result = await crawl;
        expect(result).toMatchObject({ ok: true, value: { pages: [{ title: 'Hosted' }] } });
        expect(await store.listSiteRows(siteId, 'crawl', { take: 1 })).toMatchObject([{
            id: crawlId, kind: 'crawl', value: {
                header: { trigger: 'manual', startedAt: expect.any(Number), finishedAt: expect.any(Number) },
                summary: {
                    pagesTotal: 1, pages2xx: 1, pages3xx: 0, pages4xx: 0, pages5xx: 0,
                    pagesFetchError: 0, pagesNoindex: 0, graphObserved: true,
                },
            },
        }]);
        expect(await store.listSiteRows(siteId, 'crawlPage', { take: 10 })).toMatchObject([{
            kind: 'crawlPage', value: { crawlId, page: { title: 'Hosted' } },
        }]);
        expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 1 });
        const calls = network.mock.calls.length;
        expect(await execution.runHostedGrowthSeoCrawl(job)).toMatchObject({ ok: false, error: 'bucket_limit_exceeded' });
        expect(network).toHaveBeenCalledTimes(calls);
    });

    it('admits a Cloud crawl through the authenticated site route and exposes its stored rows', async () => {
        const owner = await account('pro');
        const other = await account('pro');
        const { siteId } = await cloudSite(owner.id);
        const network = siteNetwork(path => path === '/' ? { status: 200, body: '<title>Hosted route</title>' } : { status: 404 });
        await withAuthenticatedTestApp(growthPlacementRoutes, async app => {
            const start = (accountId: string) => app.inject({
                method: 'POST', url: `/v1/growth/sites/${siteId}/seo-crawl`,
                headers: { 'x-test-user-id': accountId },
                payload: { baseUrl: 'http://93.184.216.34', maxPages: 3 },
            });
            expect((await start(other.id)).statusCode).toBe(409);
            expect(network).not.toHaveBeenCalled();
            const started = await start(owner.id);
            expect(started.statusCode, started.body).toBe(200);
            const { crawlId } = started.json();
            const stored = await app.inject({
                method: 'GET', url: `/v1/growth/sites/${siteId}/rows?kind=crawlPage&take=3`,
                headers: { 'x-test-user-id': owner.id },
            });
            expect(stored.json()).toMatchObject({
                rows: [{ kind: 'crawlPage', value: { crawlId, page: { title: 'Hosted route' } } }],
            });
        });
    });

    it('shares the Team crawl cap across members on Team-funded entitlement', async () => {
        const first = await account();
        const second = await account();
        const team = await db.team.create({ data: { name: 'Growth', paidSeats: 2 } });
        await db.teamMembership.createMany({ data: [first, second].map(({ id: accountId }) => ({
            teamId: team.id, accountId, role: 'member', status: 'active',
        })) });
        siteNetwork(path => ({ status: path === '/' ? 200 : 404 }));
        const input = { baseUrl: 'http://93.184.216.34', maxPages: 3, signal: signal() };
        const firstSite = await cloudSite(first.id);
        const secondSite = await cloudSite(second.id);
        expect(await execution.runHostedGrowthSeoCrawl({ ...input, ...firstSite, requesterAccountId: first.id }))
            .toMatchObject({ ok: true });
        expect(await usage(team.id, 'growth_crawl_pages')).toMatchObject({ ownerKind: 'team', reserved: 0, settled: 1 });
        expect(await execution.runHostedGrowthSeoCrawl({ ...input, ...secondSite, requesterAccountId: second.id }))
            .toMatchObject({ ok: false, error: 'bucket_limit_exceeded' });
    });

    it('releases the unspent crawl reservation and refuses private, loopback and rebound addresses', async () => {
        const owner = await account('pro');
        const { siteId, crawlId } = await cloudSite(owner.id);
        const dnsAll: { lookup: (host: string, options: { all: true }) => Promise<LookupAddress[]> } = dns;
        const lookup = vi.spyOn(dnsAll, 'lookup')
            .mockImplementationOnce(async () => [{ address: '93.184.216.34', family: 4 }])
            .mockImplementation(async () => [{ address: '127.0.0.1', family: 4 }]);
        const network = siteNetwork(() => ({ status: 404 }));
        for (const baseUrl of ['http://10.0.0.1', 'http://[::1]', 'http://growth.example']) {
            const result = await execution.runHostedGrowthSeoCrawl({ requesterAccountId: owner.id, siteId, crawlId, baseUrl, maxPages: 2, signal: signal() });
            expect(result).toMatchObject({ ok: false, error: 'site_address_disallowed' });
            expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 0 });
        }
        expect(lookup).toHaveBeenCalledTimes(2);
        expect(network).toHaveBeenCalledTimes(1);
        const [requestOptions] = network.mock.calls[0]! as unknown as [http.RequestOptions];
        const connected = vi.fn();
        requestOptions.lookup?.('growth.example', { all: false }, connected);
        expect(connected).toHaveBeenCalledWith(null, '93.184.216.34', 4);
        expect(lookup).toHaveBeenCalledTimes(2);
    });

    it('refuses another Account’s placement before reserving pages or reaching the site', async () => {
        const owner = await account('pro');
        const stranger = await account('pro');
        const { siteId, crawlId } = await cloudSite(owner.id);
        const network = siteNetwork(() => ({ status: 404 }));
        await expect(execution.runHostedGrowthSeoCrawl({
            requesterAccountId: stranger.id, siteId, crawlId, baseUrl: 'http://93.184.216.34', maxPages: 2, signal: signal(),
        })).resolves.toEqual({ ok: false, error: 'placement_conflict' });
        expect(await usage(stranger.id, 'growth_crawl_pages')).toBeNull();
        expect(network).not.toHaveBeenCalled();
    });

    it('aborts in-flight crawl IO and releases the reservation before shutdown completes', async () => {
        const owner = await account('pro');
        const { store, siteId, crawlId } = await cloudSite(owner.id);
        const entered = deferred<AbortSignal>();
        vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions) => {
            const request = Object.assign(new EventEmitter(), { end() {
                const requestSignal = options.signal!;
                requestSignal.addEventListener('abort', () => request.emit('error', requestSignal.reason), { once: true });
                entered.resolve(requestSignal);
            } });
            return request;
        }) as typeof http.request);
        const job = { requesterAccountId: owner.id, siteId, crawlId, baseUrl: 'http://93.184.216.34', maxPages: 3, signal: signal() };
        const crawl = execution.runHostedGrowthSeoCrawl(job);
        const requestSignal = await Promise.race([entered.promise, crawl]);
        expect(requestSignal).toBeInstanceOf(AbortSignal);
        await worker.stop();
        expect(requestSignal).toMatchObject({ aborted: true });
        await expect(crawl).resolves.toEqual({ ok: false, error: 'growth_job_cancelled' });
        expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 0 });
        expect(await store.listSiteRows(siteId, 'crawl', { take: 1 })).toEqual([]);
        await expect(execution.runHostedGrowthSeoCrawl(job)).resolves.toEqual({ ok: false, error: 'growth_worker_unavailable' });
    });

    it('settles a due Cloud GSC sync with zero Machines and refuses another Account credential', async () => {
        const requester = await account('pro');
        const otherAccount = await account('pro');
        const { store, siteId } = await cloudSite(requester.id);
        const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
        const credential = JSON.stringify({ client_email: 'gsc@example.com',
            private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
        const secret = async (ownerAccountId: string, value = credential) => {
            const resourceId = randomUUID();
            const storedContent = encodeSensitiveContentForAtRestStorage({
                contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                content: { t: 'plain', v: { v: 1, name: 'Search Console', kind: 'token', value,
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_gsc_sync' }] } },
                contentSchema: SavedSecretResourceStoredContentV1Schema,
            });
            await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId,
                displayName: 'Search Console', kind: 'token', encryptionMode: 'plain', revision: 1, storedContent } });
            return { resourceId, revision: 1 };
        };
        const ownedSecret = await secret(requester.id);
        const foreignSecret = await secret(otherAccount.id);
        const californiaParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles',
            year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(Date.now());
        const today = ['year', 'month', 'day'].map(type => californiaParts.find(part => part.type === type)?.value).join('-');
        const previousFinalDate = new Date(Date.parse(today) - 7 * 86_400_000).toISOString().slice(0, 10);
        const nextFinalDate = new Date(Date.parse(previousFinalDate) + 86_400_000).toISOString().slice(0, 10);
        expect(await store.writeSiteRows(siteId, 1, [{ kind: 'site',
            id: 'gsc-sync-state:sc-domain:example.com',
            value: { property: 'sc-domain:example.com', latestFinalDate: previousFinalDate },
        }])).toEqual({ ok: true });
        const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (request, init) => {
            const url = String(request);
            if (url.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'gsc-token',
                refresh_token: 'rotated-refresh', token_type: 'Bearer', expires_in: 3600 }), { status: 200 });
            expect(url).toContain('/searchAnalytics/query');
            const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)) as {
                dimensions: string[]; startDate: string; endDate: string;
            };
            if (body.dimensions[0] === 'date') {
                expect(body.startDate >= nextFinalDate).toBe(true);
                expect(body.endDate >= body.startDate).toBe(true);
            }
            const key = body.dimensions[0] === 'date' ? body.startDate
                : body.dimensions[0] === 'query' ? 'happier' : 'https://example.com/';
            return new Response(JSON.stringify({ rows: [{ keys: [key], clicks: 2, impressions: 10,
                ctr: 0.2, position: 3 }] }), { status: 200 });
        });
        const due = new Date(Date.now() - 1_000);
        const create = (name: string, selected: { resourceId: string; revision: number }) =>
            db.automation.create({ data: { accountId: requester.id, name,
                templateCiphertext: 'opaque-gsc-definition', templateVersion: 1,
                cloudSiteId: siteId, cloudJobKind: 'gsc_sync',
                cloudGscTarget: { siteId, jobKind: 'gsc_sync', gscProperty: 'sc-domain:example.com',
                    connectedAccountId: 'gsc-one', secret: selected },
                triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                    scheduledAt: due, nextRunAt: due } },
            } });
        const admitted = await create('Requester GSC', ownedSecret);
        expect(requester.id).not.toBe(otherAccount.id);
        expect(await db.machine.count()).toBe(0);
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: admitted.id },
            select: { id: true, cloudGscTarget: true, assignments: { select: { machineId: true } } } });
        expect(run.assignments).toEqual([]);
        expect(run.cloudGscTarget).toMatchObject({ secret: ownedSecret });
        await vi.waitFor(async () => expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'succeeded', errorCode: null }), { timeout: 3_000 });
        expect((await store.readSiteRow(siteId, 'site', 'gsc-sync-state:sc-domain:example.com'))?.value)
            .toMatchObject({ latestFinalDate: nextFinalDate, syncedAt: expect.any(Number) });
        expect(await store.listSiteRows(siteId, 'gscDay', { take: 10 })).toMatchObject([{
            value: { syncedAt: expect.any(Number) },
        }]);
        expect(await db.accountChange.count({ where: { accountId: requester.id, kind: 'pluginDomain' } })).toBe(1);
        expect(fetch).toHaveBeenCalledTimes(4);
        const refused = await create('Foreign GSC', foreignSecret);
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        await vi.waitFor(async () => expect(await db.automationRun.findFirstOrThrow({ where: { automationId: refused.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'binding_not_found' }), { timeout: 3_000 });
        expect(fetch).toHaveBeenCalledTimes(4);
        const legacyOAuth = await secret(requester.id, JSON.stringify({ type: 'oauth',
            clientId: 'gsc-client', refreshToken: 'legacy-refresh' }));
        const legacyRun = await create('Legacy standalone OAuth', legacyOAuth);
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        await vi.waitFor(async () => expect(await db.automationRun.findFirstOrThrow({ where: { automationId: legacyRun.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'reauth_required' }), { timeout: 3_000 });
        expect(fetch).toHaveBeenCalledTimes(4);
        const ref = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'gsc-one' };
        const created = await mutateQualifiedConnectedServiceCredential({ accountId: requester.id, ref,
            expectedCredentialRevision: null, authenticationModeId: 'oauth',
            content: { t: 'plain', v: { v: 1, values: { oauthClientId: 'gsc-client', refreshToken: 'old-refresh',
                accessToken: 'expired-token', expiresAtMs: '1' } } },
            metadata: { scopes: ['https://www.googleapis.com/auth/webmasters.readonly'],
                providerIdentity: { accountId: ref.accountId } },
        });
        expect(created.status).toBe('written');
        const qualifiedId = randomUUID();
        await db.savedSecretResource.create({ data: { id: qualifiedId, ownerAccountId: requester.id,
            displayName: 'Search Console OAuth', kind: 'token', encryptionMode: 'plain', revision: 1,
            storedContent: encodeSensitiveContentForAtRestStorage({
                contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', qualifiedId, 'v1'],
                content: { t: 'plain', v: { v: 3, name: 'Search Console OAuth', kind: 'token',
                    source: { kind: 'qualified-connected-account', ref },
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_gsc_sync' }] } },
                contentSchema: SavedSecretResourceStoredContentV1Schema,
            }),
        } });
        const oauthRun = await create('Qualified GSC OAuth', { resourceId: qualifiedId, revision: 1 });
        const tokenRequestsBeforeOauth = fetch.mock.calls.filter(([request]) =>
            String(request).includes('oauth2.googleapis.com/token')).length;
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        await vi.waitFor(async () => expect(await db.automationRun.findFirstOrThrow({ where: { automationId: oauthRun.id },
            select: { state: true, errorCode: true } })).toEqual({ state: 'succeeded', errorCode: null }), { timeout: 3_000 });
        const rotated = await readQualifiedConnectedServiceCredential({ accountId: requester.id, ref });
        expect(rotated.status).toBe('resolved');
        if (rotated.status === 'resolved') expect(JSON.stringify(rotated.credential.content)).toContain('rotated-refresh');
        expect(fetch.mock.calls.filter(([request]) =>
            String(request).includes('oauth2.googleapis.com/token'))).toHaveLength(tokenRequestsBeforeOauth + 1);
    });

    it('publishes a due Cloud Social post from one sealed row with zero Machine assignments', async () => {
        const owner = await account('pro');
        const selectedTeam = await db.team.create({ data: { name: `Selected ${randomUUID()}`, paidSeats: 1 } });
        await db.teamMembership.create({ data: { teamId: selectedTeam.id, accountId: owner.id,
            role: 'owner', status: 'active' } });
        const { store, siteId } = await cloudSite(owner.id);
        const scheduledPostId = randomUUID();
        const resourceId = randomUUID();
        const grant = JSON.stringify({ token: 'test-token', identity: { id: 'pub-1', handle: 'pub',
            displayName: 'Pub', profileUrl: 'https://social.example/pub' }, scopes: ['tweet.write'] });
        const storedContent = encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
            content: { t: 'plain', v: { v: 1, name: 'Social', kind: 'token', value: grant,
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }] } },
            contentSchema: SavedSecretResourceStoredContentV1Schema,
        });
        await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
            displayName: 'Social', kind: 'token', encryptionMode: 'plain', revision: 1, storedContent } });
        await db.savedSecretTeamGrant.create({ data: { resourceId, teamId: selectedTeam.id,
            createdByAccountId: owner.id } });
        const due = new Date(Date.now() - 1_000);
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Cloud Social', templateCiphertext: 'opaque-social-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            cloudTeamId: selectedTeam.id,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        expect(await store.createScheduledSocialPost({ id: scheduledPostId, siteId, teamId: selectedTeam.id,
            account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'pub-1' },
            parts: [{ text: 'Hello from hosted growth worker' }], scheduledAt: due.getTime(),
            automationId: automation.id, outcome: null, cloudCredential: { resourceId, revision: 1 },
        })).toMatchObject({ ok: true });
        const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: { id: 'tweet-1' } }),
            { status: 201, headers: { 'content-type': 'application/json' } }));
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id },
            select: { id: true, assignments: { select: { machineId: true } } } });
        expect(run.assignments).toEqual([]);
        await vi.waitFor(async () => {
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
                select: { state: true, errorCode: true } })).toEqual({ state: 'succeeded', errorCode: null });
        }, { timeout: 3_000 });
        expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome).toMatchObject({ status: 'published' });
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(await usage(selectedTeam.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 1 });
        expect(await usage(owner.id, 'growth_social_jobs')).toBeNull();
    });

    it('aborts an in-flight Cloud provider request when its Run is cancelled through Automation', async () => {
        const owner = await account('pro');
        const { store, siteId } = await cloudSite(owner.id);
        const scheduledPostId = randomUUID();
        const resourceId = randomUUID();
        const storedContent = encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
            content: { t: 'plain', v: { v: 1, name: 'Social', kind: 'token', value: JSON.stringify({
                token: 'test-token', identity: { id: 'pub-1', handle: 'pub', displayName: 'Pub',
                    profileUrl: 'https://social.example/pub' }, scopes: ['tweet.write'],
            }), hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }] } },
            contentSchema: SavedSecretResourceStoredContentV1Schema,
        });
        await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
            displayName: 'Social', kind: 'token', encryptionMode: 'plain', revision: 1, storedContent } });
        const due = new Date(Date.now() - 1_000);
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Cancel Cloud Social', templateCiphertext: 'opaque-social-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        expect(await store.createScheduledSocialPost({ id: scheduledPostId, siteId,
            account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'pub-1' },
            parts: [{ text: 'Cancelled before send' }], scheduledAt: due.getTime(),
            automationId: automation.id, outcome: null, cloudCredential: { resourceId, revision: 1 },
        })).toMatchObject({ ok: true });
        const entered = deferred<AbortSignal>();
        const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
            const requestSignal = init?.signal;
            if (!requestSignal) throw new Error('Missing provider cancellation signal');
            entered.resolve(requestSignal);
            return await new Promise<Response>((_, reject) => {
                requestSignal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
            });
        });
        const app = createAuthenticatedTestApp();
        automationRoutes(app);
        try {
            expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id }, select: { id: true } });
            const requestSignal = await entered.promise;
            expect(requestSignal.aborted).toBe(false);
            const cancelled = await app.inject({ method: 'POST', url: `/v3/automations/runs/${run.id}/cancel`,
                headers: { 'x-test-user-id': owner.id } });
            expect(cancelled.statusCode, cancelled.body).toBe(200);
            await vi.waitFor(() => expect(requestSignal.aborted).toBe(true), { timeout: 3_000 });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: { state: true } }))
                .toMatchObject({ state: 'outcome_uncertain' });
            expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome).not.toMatchObject({ status: 'published' });
            expect(fetch).toHaveBeenCalledTimes(1);
        } finally { await app.close(); }
    });

    it('settles an expired Cloud Social credential as reauth_required before a provider effect', async () => {
        const owner = await account('pro');
        const { store, siteId } = await cloudSite(owner.id);
        const scheduledPostId = randomUUID();
        const resourceId = randomUUID();
        const storedContent = encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
            content: { t: 'plain', v: { v: 1, name: 'Expired Social', kind: 'token',
                value: JSON.stringify({ token: 'expired', expiresAtMs: Date.now() - 1_000,
                    identity: { id: 'pub-1', handle: 'pub', displayName: 'Pub',
                        profileUrl: 'https://social.example/pub' } }),
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_x_publish' }] } },
            contentSchema: SavedSecretResourceStoredContentV1Schema,
        });
        await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
            displayName: 'Expired Social', kind: 'token', encryptionMode: 'plain', revision: 1, storedContent } });
        const due = new Date(Date.now() - 1_000);
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Expired Cloud Social', templateCiphertext: 'opaque-social-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        expect(await store.createScheduledSocialPost({ id: scheduledPostId, siteId,
            account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'pub-1' },
            parts: [{ text: 'Never sent' }], scheduledAt: due.getTime(),
            automationId: automation.id, outcome: null, cloudCredential: { resourceId, revision: 1 },
        })).toMatchObject({ ok: true });
        const fetch = vi.spyOn(globalThis, 'fetch');
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id }, select: { id: true } });
        await vi.waitFor(async () => {
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
                select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'reauth_required' });
        }, { timeout: 3_000 });
        expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome).toMatchObject({
            status: 'failed', code: 'reauth_required',
        });
        expect(fetch).not.toHaveBeenCalled();
        expect(await usage(owner.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 0 });
    });

    it('publishes admitted encrypted Artifact media through one Cloud occurrence and revokes its delivery URL', async () => {
        await worker.stop();
        const ownerKeys = tweetnacl.box.keyPair();
        const workerKeys = tweetnacl.box.keyPair();
        process.env.HAPPIER_GROWTH_WORKER_RECIPIENT_PUBLIC_KEY = encodeBase64(workerKeys.publicKey);
        const recipient = readConfiguredGrowthWorkerRecipientPublic()!;
        const owner = await db.account.create({ data: { plan: 'pro', encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(ownerKeys.publicKey) } });
        const { store, siteId } = await cloudSite(owner.id);
        const scheduledPostId = randomUUID();
        const artifactId = randomUUID();
        const blobId = randomUUID();
        const resourceId = randomUUID();
        const image = Buffer.from([255, 216, 255, 217]);
        const sha256 = createHash('sha256').update(image).digest('hex');
        const key = tweetnacl.randomBytes(32);
        const encrypted = frameSessionDataKeyBundleV0(await sealAesGcmPayloadWebCrypto(image, key));
        expect(await createArtifact({ actorUserId: owner.id, artifactId,
            header: Uint8Array.of(2, 0, 3), body: Uint8Array.of(2, 0, 4),
            dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: key,
                recipientPublicKey: ownerKeys.publicKey, randomBytes: tweetnacl.randomBytes }),
            blob: { blobId, content: { t: 'encrypted', c: encodeBase64(encrypted) } },
        })).toMatchObject({ ok: true });
        const due = new Date(Date.now() - 1_000);
        const binding = { requesterAccountId: owner.id, teamId: null, scheduledPostId,
            scheduledAt: due.getTime(), artifactId, revision: 1, blobId,
            recipientKeyId: recipient.recipientKeyId, provider: 'instagram' };
        const handoff = { binding, bindingTag: computeScheduledArtifactBindingTag(key, binding),
            keyEnvelope: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: key,
                recipientPublicKey: workerKeys.publicKey, randomBytes: tweetnacl.randomBytes })) };
        const admitted = await inTx(tx => admitScheduledArtifactBlobInTx(tx, handoff,
            { maxStoredBytes: 4096, maxPlaintextBytes: 4096 }));
        expect(admitted).toMatchObject({ ok: true, ownerAccountId: owner.id });
        if (!admitted.ok) throw new Error('Artifact admission failed');
        const grant = JSON.stringify({ token: 'test-token', identity: { id: 'ig-1', handle: 'pub',
            displayName: 'Pub', profileUrl: 'https://instagram.com/pub' }, scopes: [] });
        const storedContent = encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
            content: { t: 'plain', v: { v: 1, name: 'Instagram', kind: 'token', value: grant,
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_instagram_publish' }] } },
            contentSchema: SavedSecretResourceStoredContentV1Schema,
        });
        await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: owner.id,
            displayName: 'Instagram', kind: 'token', encryptionMode: 'plain', revision: 1, storedContent } });
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Encrypted Social', templateCiphertext: 'opaque-social-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            cloudMediaHandoffs: [{ handoff, ownerAccountId: admitted.ownerAccountId,
                storedSizeBytes: admitted.storedSizeBytes }],
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        expect(await store.createScheduledSocialPost({ id: scheduledPostId, siteId,
            account: { service: { pluginId: 'happier.social', localId: 'instagram' }, accountId: 'ig-1' },
            parts: [{ text: 'Image from Home', media: [{ path: 'image.jpg', sha256, size: image.length,
                mimeType: 'image/jpeg', artifactId, artifactRevision: { headerVersion: 1, bodyVersion: 1 } }] }],
            scheduledAt: due.getTime(), automationId: automation.id, outcome: null,
            cloudCredential: { resourceId, revision: 1 },
        })).toMatchObject({ ok: true });
        const api = fastify({ logger: false });
        registerGrowthMediaDeliveryRoute(api, startHostedGrowthMediaDelivery(env).delivery);
        let mediaUrl: URL | undefined;
        const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname.endsWith('/content_publishing_limit')) return new Response(JSON.stringify({
                data: [{ quota_usage: 0, config: { quota_total: 25 } }],
            }), { status: 200 });
            if (url.pathname.endsWith('/media')) {
                const values = new URLSearchParams(String(init?.body));
                mediaUrl = new URL(values.get('image_url')!);
                expect(mediaUrl.pathname).toBe(GROWTH_MEDIA_DELIVERY_PATH);
                const fetched = await api.inject({ method: 'GET', url: mediaUrl.pathname + mediaUrl.search });
                expect(fetched.statusCode).toBe(200);
                expect(fetched.rawPayload).toEqual(image);
                return new Response(JSON.stringify({ id: 'ig-container-1' }), { status: 200 });
            }
            if (url.pathname.endsWith('/media_publish')) return new Response(JSON.stringify({ id: 'ig-post-1' }), { status: 200 });
            if (url.pathname.endsWith('/ig-container-1')) return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 });
            return new Response(JSON.stringify({ permalink: 'https://instagram.com/p/ig-post-1' }), { status: 200 });
        });
        try {
            worker = execution.startGrowthWorker({ env: { ...env,
                HAPPIER_GROWTH_WORKER_RECIPIENT_PUBLIC_KEY: encodeBase64(workerKeys.publicKey),
                HAPPIER_GROWTH_WORKER_RECIPIENT_SECRET_KEY: encodeBase64(workerKeys.secretKey) } });
            expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id }, select: { id: true } });
            await vi.waitFor(async () => {
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
                    select: { state: true, errorCode: true } })).toEqual({ state: 'succeeded', errorCode: null });
            }, { timeout: 3_000 });
            expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome).toMatchObject({ status: 'published' });
            expect(provider).toHaveBeenCalled();
            expect(mediaUrl).toBeDefined();
            expect((await api.inject({ method: 'GET', url: mediaUrl!.pathname + mediaUrl!.search })).statusCode).toBe(404);
        } finally {
            delete process.env.HAPPIER_GROWTH_WORKER_RECIPIENT_PUBLIC_KEY;
            await api.close();
        }
    });

    it.each(['edit', 'cancel'] as const)('refuses a frozen Cloud Social occurrence after %s', async change => {
        await worker.stop();
        const owner = await account('pro');
        const { store, siteId } = await cloudSite(owner.id);
        const scheduledPostId = randomUUID();
        const due = new Date(Date.now() - 1_000);
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Cloud Social', templateCiphertext: 'opaque-social-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish', cloudScheduledPostId: scheduledPostId,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once', scheduledAt: due, nextRunAt: due } },
        }, include: { triggers: true } });
        expect(await store.createScheduledSocialPost({ id: scheduledPostId, siteId,
            account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'pub-1' },
            parts: [{ text: 'Original' }], scheduledAt: due.getTime(), automationId: automation.id, outcome: null,
            cloudCredential: { resourceId: 'unneeded', revision: 1 },
        })).toMatchObject({ ok: true });
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id }, select: { id: true } });
        await db.automationTrigger.update({ where: { id: automation.triggers[0]!.id },
            data: change === 'edit' ? { revision: { increment: 1 } } : { enabled: false } });
        const fetch = vi.spyOn(globalThis, 'fetch');
        worker = execution.startGrowthWorker({ env });
        await vi.waitFor(async () => {
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
                select: { state: true, errorCode: true } })).toEqual({ state: 'failed', errorCode: 'cloud_occurrence_superseded' });
        }, { timeout: 3_000 });
        expect((await store.readScheduledSocialPost(scheduledPostId))?.value.outcome).toBeNull();
        expect(fetch).not.toHaveBeenCalled();
    });

    it('wakes growth_worker for a due zero-Machine Cloud Social occurrence and settles a missing saved row', async () => {
        const owner = await account('pro');
        const { siteId } = await cloudSite(owner.id);
        const now = new Date();
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Cloud scheduled post', templateCiphertext: 'opaque-social-definition',
            templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'social_publish',
            cloudScheduledPostId: randomUUID(),
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: new Date(now.getTime() - 1_000), nextRunAt: new Date(now.getTime() - 1_000) } },
        } });

        expect(await runAutomationScheduleWorkerPass({ now })).toMatchObject({ failed: false, progressed: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id },
            select: { id: true, assignments: { select: { machineId: true } } } });
        expect(run.assignments).toEqual([]);
        await vi.waitFor(async () => {
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
                select: { state: true, errorCode: true } }))
                .toEqual({ state: 'failed', errorCode: 'scheduled_post_not_found' });
        }, { timeout: 3_000 });
        expect(await usage(owner.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 0 });
    });

    it('runs a native analytics Data View offline and stores one encrypted projection on the Cloud Run', async () => {
        const serverId = `srv_${'a'.repeat(32)}`;
        const analyticsEnv = { ...env, HAPPIER_SERVER_IDENTITY_ID: serverId,
            HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: 'http://clickhouse.test:8123' };
        await worker.stop();
        harness.resetEnv(analyticsEnv);
        worker = execution.startGrowthWorker({ env: analyticsEnv });
        const owner = await account('pro');
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: randomUUID(), name: 'Analytics source', audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id, kind: 'fixture',
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(), bodyVersion: 1 } });
        const environment = await db.deploymentEnvironment.create({ data: {
            contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
            projectSourceId: source.source.id, createdByAccountId: owner.id, controllerMachineId: machine.id,
            purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers', telemetryEventsEnabled: true,
        } });
        const viewId = randomUUID();
        const view = await db.dataView.create({ data: { id: viewId, accountId: owner.id, viewArtifactId: artifact.id,
            sourceKind: 'analytics_view', sourceRef: { kind: 'analytics_view' }, revision: 1,
            hostedSourceCiphertext: encryptString(['storage', 'dataViews', owner.id, viewId], JSON.stringify({
                operation: 'trend', input: { serverId, environmentId: environment.id,
                    since: Date.now() - 10 * 60_000, until: Date.now() + 10_000, bucketMs: 60_000 },
            })), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
            const sql = String(url.searchParams.get('query') ?? init.body).trim();
            if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
            if (sql.includes('grouping(bucket)')) return new Response(JSON.stringify({ isTotal: 1, bucket: 0, events: 7, actors: 0 }));
            throw new Error('Unexpected ClickHouse query');
        });
        const due = new Date(Date.now() - 1_000);
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Checkout conversion', templateCiphertext: 'opaque-view-definition',
            templateVersion: 1, cloudJobKind: 'data_view_run', cloudDataViewId: view.id,
            cloudDataViewRevision: view.revision,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });

        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id }, select: { id: true } });
        await vi.waitFor(async () => {
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: { state: true } }))
                .toEqual({ state: 'succeeded' });
        }, { timeout: 3_000 });
        const settled = await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: {
            dataViewResultCiphertext: true, dataViewResultRowCount: true,
        } });
        expect(settled.dataViewResultRowCount).toBe(0);
        expect(JSON.parse(decryptString(['storage', 'dataViews', owner.id, view.id, 'result'],
            new Uint8Array(settled.dataViewResultCiphertext!))))
            .toEqual({ totalEvents: 7, uniqueActors: null, buckets: [] });
        expect(await usage(owner.id, 'hosted_ingress_events')).toMatchObject({ settled: 1 });
        harness.resetEnv(env);
    });

    it('keeps the public default and admits a Home operator allowlisted private database socket', async () => {
        const owner = await account('pro');
        const credentialResourceId = `data-view-${randomUUID()}`;
        const secret = 'postgresql://reader:password@127.0.0.2:5432/example';
        expect(await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId: owner.id, resourceId: credentialResourceId, displayName: 'Database login',
            kind: 'password', encryptionMode: 'plain', storedContent: { t: 'plain', v: {
                v: 1, name: 'Database login', kind: 'password', value: secret,
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'data_view_query' }],
            } },
        }))).toMatchObject({ ok: true });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id, kind: 'fixture',
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(), bodyVersion: 1 } });
        const viewId = randomUUID();
        const view = await db.dataView.create({ data: { id: viewId, accountId: owner.id, viewArtifactId: artifact.id,
            sourceKind: 'database_query', sourceRef: { kind: 'saved_database_query', ownerAccountId: owner.id,
                rowId: randomUUID(), revision: 1 }, revision: 1,
            hostedSourceCiphertext: encryptString(['storage', 'dataViews', owner.id, viewId], JSON.stringify({
                statement: { sql: 'SELECT 1', parameters: [] },
                connectionRef: { ownerAccountId: owner.id, connectionId: 'private-database-view' },
            })), rowLimit: 1000, outputBytesLimit: 65536, engine: 'postgresql',
            credentialResourceId, credentialRevision: 1,
        } });
        const due = new Date(Date.now() - 1_000);
        const automation = await db.automation.create({ data: { accountId: owner.id, name: 'Database view',
            templateCiphertext: 'opaque-view-definition', templateVersion: 1, cloudJobKind: 'data_view_run',
            cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                scheduledAt: due, nextRunAt: due } },
        } });
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: automation.id }, select: { id: true } });
        await vi.waitFor(async () => {
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: {
                state: true, errorCode: true, dataViewResultCiphertext: true,
            } })).toEqual({ state: 'failed', errorCode: 'outbound_address_forbidden', dataViewResultCiphertext: null });
        }, { timeout: 3_000 });
        expect(await usage(owner.id, 'hosted_ingress_events')).toMatchObject({ settled: 1 });
        expect(JSON.stringify(await db.automationRunEvent.findMany({ where: { runId: run.id } }))).not.toContain(secret);
        expect(await db.homeAdministrationEvent.count({ where: {
            actorAccountId: owner.id, action: 'hosted_worker.secret_used',
        } })).toBe(1);

        await db.account.update({ where: { id: owner.id }, data: { homeRole: 'owner' } });
        expect(await setHomeSettings({ actorAccountId: owner.id, write: { expectedRevision: 0,
            values: { HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST: {
                hostnames: ['127.0.0.2'], cidrs: ['127.0.0.0/8'],
            } },
        } })).toMatchObject({ status: 'applied' });
        let accepted = 0;
        const listener = createServer(socket => { accepted += 1; socket.destroy(); });
        await new Promise<void>((resolve, reject) => {
            listener.once('error', reject);
            listener.listen(5432, '127.0.0.2', () => { listener.off('error', reject); resolve(); });
        });
        try {
            const allowlisted = await db.automation.create({ data: { accountId: owner.id, name: 'Private database view',
                templateCiphertext: 'opaque-view-definition', templateVersion: 1, cloudJobKind: 'data_view_run',
                cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
                triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once',
                    scheduledAt: due, nextRunAt: due } },
            } });
            expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
            const privateRun = await db.automationRun.findFirstOrThrow({ where: { automationId: allowlisted.id },
                select: { id: true } });
            await vi.waitFor(async () => {
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: privateRun.id }, select: {
                    state: true, errorCode: true,
                } })).toEqual({ state: 'failed', errorCode: 'database_connection_unavailable' });
            }, { timeout: 3_000 });
            expect(accepted).toBeGreaterThan(0);
        } finally {
            await new Promise<void>(resolve => listener.close(() => resolve()));
        }
    });
});
