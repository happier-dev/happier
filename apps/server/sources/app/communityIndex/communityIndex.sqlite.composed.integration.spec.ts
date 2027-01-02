import { parseThemeProfileDocument } from '@happier-dev/protocol/account/settings/themeProfiles';
import { COMMUNITY_INDEX_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { buildWorkBoardArtifactHeaderV1, freezeWorkBoardForStoreV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, readAccountNoticeArtifactHeaderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { DEFAULT_PUBLIC_PROFILE_POLICY_V1 } from '@happier-dev/protocol/account/publicProfile';
import { DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, PublicProfilePublishBodyV1Schema } from '@happier-dev/protocol/account/publicProfilePublication';
import { CREW_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1, DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { freezeWave2StoreArtifactContentV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { projectPortableCrewV1, readPortableCrewV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import { RoleArtifactV1Schema } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { buildCrewArtifactHeaderV1, CrewArtifactV1Schema } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { buildHomeGovernanceChangeHintV1, HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { COMMUNITY_INDEX_PUBLISHER_PREVIEW_HTTP_PATH_V1, CommunityIndexListingReadV1Schema,
    CommunityIndexAdoptionReceiptV1Schema, CommunityIndexEngagementV1Schema, CommunityIndexFollowingV1Schema,
    CommunityIndexListingV1Schema, CommunityIndexPublisherPreviewV1Schema, CommunityIndexReportsV1Schema, freezeRegistryWorkflowV1,
    RegistryItemPayloadV1Schema, RegistryItemV1Schema, checkRegistryUpstreamV1,
    createHappierCommunitySourceV1, createRegistryHostV1, readCommunityIndexHttpRefusalV1, readCommunityIndexUpdatePostRefusalV1 } from '@happier-dev/protocol/registries';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import tweetnacl from 'tweetnacl';

import { registerCommunityIndexPublisherCredentialRoute } from '@/app/api/routes/communityIndex/registerCommunityIndexPublisherCredentialRoute';
import { registerCommunityIndexRoutes } from '@/app/api/routes/communityIndex/registerCommunityIndexRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { enableApiRateLimits } from '@/app/api/utils/apiRateLimitPolicy';
import { makeHttpEntityTag } from '@/app/api/utils/httpEntityTag';
import { auth } from '@/app/auth/auth';
import { readArtifactStorageUsageInTx } from '@/app/artifacts/artifactStorageService';
import { openArtifactStoredContentBytes } from '@/app/artifacts/artifactStoredContent';
import { setAccountAvatar } from '@/app/account/profile/accountAvatar';
import { publicProfileServerDependencies } from '@/app/account/profile/publicProfileDependencies';
import { pausePublicProfile } from '@/app/account/profile/publicProfilePause';
import { publishPublicProfile } from '@/app/account/profile/publicProfilePublish';
import { updatePublicProfile } from '@/app/account/profile/publicProfileUpdate';
import { readCommunityIndexCatalog, readCommunityIndexVersion } from '@/app/communityIndex/read';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

const catalogPath = '/v1/community-index/catalog.json';
const publisherCredentialPath = '/v1/account-directory/community-index/publisher-credential';
const publisherListingsPath = '/v1/community-index/mine';
const moderationReportsPath = '/v1/community-index/operator/reports';
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const registerRoutes: Parameters<typeof withAuthenticatedTestApp>[0] = async app => {
    const { createApiCorsOptions, registerApiRoutes } = await import('@/app/api/api');
    app.register(import('@fastify/cors'), createApiCorsOptions(process.env));
    await enableApiRateLimits(app, process.env);
    registerApiRoutes(app);
};

function publicProfilePublication() {
    return PublicProfilePublishBodyV1Schema.parse({
        policy: DEFAULT_PUBLIC_PROFILE_POLICY_V1,
        metadata: {},
        projectSelections: [],
        query: normalizeUsageQuery({
            population: 'public_eligible_personal',
            period: { startMs: 1000, endMs: 2000 },
            timeZoneOffsetMinutes: 0,
        }),
        snapshot: {
            v: 1,
            computedAtMs: 2000,
            period: { startMs: 1000, endMs: 2000, timeZoneOffsetMinutes: 0 },
            coverage: { status: 'unknown', method: 'unknown' },
            fieldCoverage: {},
            facts: {},
        },
        appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1,
        layout: { v: 1, items: [] },
    });
}

async function avatarPngBase64(): Promise<string> {
    return (await sharp({
        create: { width: 16, height: 16, channels: 4, background: { r: 24, g: 112, b: 224, alpha: 0.9 } },
    }).png().toBuffer()).toString('base64');
}

describe('Community Index through the server API', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-community-index-', initAuth: true, initEncrypt: true, initFiles: true,
            env: { PUBLIC_URL: 'https://files.example.test', HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' },
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('serves a conditional public catalog when enabled and withdraws a warm representation when disabled', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        await withAuthenticatedTestApp(registerRoutes, async app => {
            expect((await app.inject('/v1/features')).statusCode).toBe(200);
            const cold = await app.inject({ url: catalogPath, headers: { origin: 'https://happier.dev' } });
            expect(cold.statusCode).toBe(200);
            expect(cold.json()).toEqual({ v: 1, kind: 'happier-catalog', items: [] });
            expect(cold.headers.etag).toBeTypeOf('string');
            expect(cold.headers['access-control-allow-origin']).toBe('*');
            expect(cold.headers['access-control-expose-headers']?.toLowerCase()).toContain('etag');
            const headers = { 'if-none-match': cold.headers.etag! };
            const warm = await app.inject({ url: catalogPath, headers });
            expect(warm.statusCode).toBe(304);

            harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'false' });
            expect((await app.inject({ url: catalogPath, headers })).statusCode).toBe(404);
            const disabledReport = await app.inject({ method: 'POST', url: '/v1/community-index/listings/not-listed/report',
                payload: { kind: 'abuse', details: 'Listing unavailable' } });
            expect(disabledReport.statusCode).toBe(404);
            expect(disabledReport.json()).toEqual({ error: 'not_found' });
        }, { authentication: 'real' });
    });

    it('shows only public Workflow step labels and withholds the projection when restricted', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const creator = await db.account.create({ data: { publicKey: 'workflow-preview-creator' } });
        const operator = await db.account.create({ data: { publicKey: 'workflow-preview-operator', homeRole: 'owner', encryptionMode: 'plain' } });
        const signIn = (id: string) => auth.createToken(id, undefined,
            { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
        const [creatorToken, operatorToken] = await Promise.all([signIn(creator.id), signIn(operator.id)]);
        const slug = 'public-workflow-steps';
        const listing = `/v1/community-index/listings/${slug}`;
        const prompt = 'The complete review instruction belongs to the Workflow payload.';
        const payload = freezeRegistryWorkflowV1({ version: '1', definition: {
            version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'group', id: 'release', name: 'Release', body: [
                { kind: 'step', id: 'review', name: 'Review changes', document: { text: prompt, references: [], attachments: [] } },
            ] }],
        } });
        await withAuthenticatedTestApp(registerCommunityIndexRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/community-index/listings', headers: bearer(creatorToken),
                payload: { slug, kind: 'workflow', version: '1', payload, title: 'Release notes', summary: '', markdownDescription: '',
                    galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Release author' } });
            expect(created.statusCode, created.body).toBe(201);
            const previewUrl = `${listing}?workflowPreview=1`;
            const live = await app.inject(previewUrl);
            expect(live.statusCode, live.body).toBe(200);
            expect(live.json().workflowPreview).toEqual([
                { nodeId: 'release', parentNodeId: null, label: 'Release' },
                { nodeId: 'review', parentNodeId: 'release', label: 'Review changes' },
            ]);
            expect(live.body).not.toContain(prompt);
            const restricted = await app.inject({ method: 'POST', url: `/v1/community-index/operator/listings/${slug}/restrict`,
                headers: bearer(operatorToken), payload: { reason: 'Attribution review' } });
            expect(restricted.statusCode, restricted.body).toBe(200);
            const hidden = await app.inject(previewUrl);
            expect(hidden.statusCode, hidden.body).toBe(403);
            expect(hidden.json()).toEqual({ status: 'restricted', reason: 'Attribution review' });
        }, { authentication: 'real' });
    });

    it('publishes the live Theme face mode in discovery and preserves the mode of an exact older version', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const account = await db.account.create({ data: {
            publicKey: Buffer.from(tweetnacl.sign.keyPair().publicKey).toString('hex'),
            homeRole: 'owner', encryptionMode: 'plain',
        } });
        const token = await auth.createToken(account.id, undefined,
            { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
        const parsed = parseThemeProfileDocument({
            schemaVersion: 1, id: 'community_theme_mode', name: 'Community Theme mode',
            createdAt: '2026-11-16T00:00:00Z', updatedAt: '2026-11-16T00:00:00Z',
            base: { light: 'light', dark: 'dark' }, overrides: { light: {}, dark: {} },
        });
        if (!parsed.ok) throw new Error(parsed.error);
        const document = parsed.document;
        const slug = 'community-theme-mode';
        const listingUrl = `/v1/community-index/listings/${slug}`;
        const revision = (version: string, mode: 'dark' | 'light') => {
            const face = { key: 'main', label: 'Main', mode };
            return { version, payload: { kind: 'theme', state: 'ready', version, listing: { includes: [face] },
                themes: [{ ...face, document }], ref: { kind: 'version', version } } };
        };
        const modeSummary = (version: string, mode: 'dark' | 'light') => ({
            itemId: slug, version, themeMetadata: { includes: [{ key: 'main', label: 'Main', mode }] },
        });
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const published = await app.inject({ method: 'POST', url: '/v1/community-index/listings',
                headers: bearer(token), payload: { slug, kind: 'theme', title: 'Community Theme mode',
                    summary: 'A Theme with one face', markdownDescription: '', tags: [], galleryKeys: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Public author',
                    ...revision('1.0.0', 'dark') } });
            expect(published.statusCode, published.body).toBe(201);
            const first = await app.inject(catalogPath);
            expect(first.statusCode).toBe(200);
            expect(first.json().items).toContainEqual({ summary: expect.objectContaining(modeSummary('1.0.0', 'dark')) });
            const updated = await app.inject({ method: 'POST', url: `${listingUrl}/versions`,
                headers: bearer(token), payload: revision('2.0.0', 'light') });
            expect(updated.statusCode, updated.body).toBe(201);
            const current = await app.inject({ url: catalogPath, headers: { 'if-none-match': first.headers.etag! } });
            expect(current.statusCode).toBe(200);
            expect(current.json().items).toContainEqual({ summary: expect.objectContaining(modeSummary('2.0.0', 'light')) });
            expect((await app.inject({ url: catalogPath, headers: { 'if-none-match': current.headers.etag! } })).statusCode).toBe(304);
            expect((await app.inject(listingUrl)).json().summary).toMatchObject(modeSummary('2.0.0', 'light'));
            expect((await app.inject(`${listingUrl}/versions/1.0.0`)).json().summary).toMatchObject(modeSummary('1.0.0', 'dark'));
        }, { authentication: 'real' });
    });

    it('checks installed Community versions in one narrow request without conflating restricted or missing listings', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const account = await db.account.create({ data: {
            publicKey: Buffer.from(tweetnacl.sign.keyPair().publicKey).toString('hex'),
            homeRole: 'owner', encryptionMode: 'plain',
        } });
        const token = await auth.createToken(account.id, undefined,
            { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
        const origin = 'https://files.example.test';
        const source = createHappierCommunitySourceV1('https://index.example.test');
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const published = {
                kind: 'designSystem', title: 'Release design', summary: 'A shipped style',
                markdownDescription: '**Complete product context**', galleryKeys: [], tags: [], cover: null, category: null,
                license: 'CC0-1.0', publisherByline: 'Public author', version: '9.0.0',
                payload: { kind: 'designSystem', state: 'published', version: '9.0.0',
                    contentBase64: Buffer.from(JSON.stringify({ v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1,
                        designMarkdown: 'Use warm neutrals.', tokenModes: [], provenance: [], specimens: [], assets: [] })).toString('base64') },
            };
            const installed = ['narrow-live', 'narrow-restricted', 'narrow-missing'];
            for (const slug of installed.slice(0, 2)) {
                expect((await app.inject({ method: 'POST', url: '/v1/community-index/listings',
                    headers: bearer(token), payload: { ...published, slug } })).statusCode).toBe(201);
            }
            expect((await app.inject({ method: 'POST', url: '/v1/community-index/listings/narrow-live/versions',
                headers: bearer(token), payload: { version: '2.0.0', payload: { ...published.payload, version: '2.0.0' } },
            })).statusCode).toBe(201);
            expect((await app.inject({ method: 'POST', url: '/v1/community-index/operator/listings/narrow-restricted/restrict',
                headers: bearer(token), payload: { reason: 'Attribution review' } })).statusCode).toBe(200);
            const batchPath = '/v1/community-index/listings/updates';
            const preflight = await app.inject({ method: 'OPTIONS', url: batchPath, headers: {
                origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type',
            } });
            expect(preflight.statusCode).toBe(204);
            expect(preflight.headers['access-control-allow-methods']).toContain('POST');
            expect(preflight.headers['access-control-allow-headers']?.toLowerCase()).toContain('content-type');
            const requests: string[] = [];
            const replies: unknown[] = [];
            const read = async (method: 'GET' | 'POST', address: string, payload?: object, home = app) => {
                const url = new URL(address);
                requests.push(`${method} ${url.pathname}`);
                const response = await home.inject({ method, url: url.pathname + url.search, headers: { origin }, payload });
                expect(response.headers['access-control-allow-origin']).toBe('*');
                const value: unknown = response.json();
                replies.push(value);
                const wire = { status: response.statusCode, json: async () => value };
                if (method === 'POST') {
                    const refusal = await readCommunityIndexUpdatePostRefusalV1(address, source, wire);
                    if (refusal) return refusal;
                    expect(response.headers['cache-control']).toBe('no-store');
                }
                const refusal = await readCommunityIndexHttpRefusalV1(wire);
                if (refusal) return { ok: false as const, status: refusal };
                expect(response.statusCode).toBe(200);
                return { ok: true as const, value, fetchedAt: 1 };
            };
            const http = {
                getJson: (url: string) => read('GET', url),
                postJson: (url: string, payload: object) => read('POST', url, payload),
                getText: async () => { throw new Error('Unexpected text read'); },
                getBytes: async () => { throw new Error('Unexpected byte read'); },
            };
            const check = (itemIds: string[], transport = http) => checkRegistryUpstreamV1({ http: transport }, { sources: [source],
                items: itemIds.map(itemId => ({ key: itemId, provenance: { sourceId: source.id, format: source.format,
                    sourceUrl: source.url, itemId, importedAt: 0, ref: { kind: 'version' as const, version: '1.0.0' } } })),
            });
            const checkCopy = (itemId: string, kind: 'designSystem' | 'prompt' = 'designSystem', transport = http) =>
                createRegistryHostV1({ host: 'node', readSources: async () => [source], http: transport }).execute(
                    'registries.updates.check', { kind, source: { sourceId: source.id, itemId, version: '2.0.0' } });
            const listingReads: string[] = [];
            const stop = observeSqliteRequests({ before: ({ model, action }) => {
                if (model === 'CommunityIndexListing') listingReads.push(action);
            } });
            let results;
            try {
                results = await check(installed);
                expect(requests).toEqual([`POST ${batchPath}`]);
                expect(listingReads).toEqual(['findMany']);
                requests.length = 0;
                listingReads.length = 0;
                await check(installed.slice(0, 1));
                expect(requests).toEqual([`POST ${batchPath}`]);
                expect(listingReads).toEqual(['findMany']);
                requests.length = 0;
                listingReads.length = 0;
                const copies = installed.map(itemId => ({ kind: 'designSystem',
                    source: { sourceId: source.id, itemId, version: '1.0.0' } }));
                await expect(createRegistryHostV1({ host: 'node', readSources: async () => [source], http }).execute(
                    'registries.updates.check', { copies })).resolves.toMatchObject({ results: [
                    { upstream: { state: 'update_available', latest: { version: '2.0.0' } } },
                    { upstream: { state: 'unchecked', reason: { state: 'restricted' } } },
                    { upstream: { state: 'removed_from_source' } },
                ] });
                expect(requests).toEqual([`POST ${batchPath}`]);
                expect(listingReads).toEqual(['findMany']);
                expect(replies.at(-1)).toMatchObject({ listings: [
                    { slug: 'narrow-live', kind: 'designSystem', version: '2.0.0' },
                    { slug: 'narrow-restricted', status: 'restricted' },
                    { slug: 'narrow-missing', status: 'not_found' },
                ] });
            } finally {
                stop();
            }
            expect(replies[0]).toEqual({ listings: [
                { slug: 'narrow-live', status: 'live', kind: 'designSystem', version: '2.0.0' },
                { slug: 'narrow-restricted', status: 'restricted', reason: 'Attribution review' },
                { slug: 'narrow-missing', status: 'not_found' },
            ] });
            expect([...results]).toEqual([
                ['narrow-live', { state: 'update_available', latest: { kind: 'version', version: '2.0.0' } }],
                ['narrow-restricted', { state: 'unchecked', reason: { state: 'restricted', reason: 'Attribution review' } }],
                ['narrow-missing', { state: 'removed_from_source' }],
            ]);
            const purged = await app.inject({ method: 'POST', url: '/v1/community-index/operator/listings/narrow-live/purge',
                headers: bearer(token), payload: { reason: 'Remove the latest version', version: '2.0.0' },
            });
            expect(purged.statusCode, purged.body).toBe(200);
            requests.length = 0;
            const afterPurge = await check(installed.slice(0, 1));
            expect(requests).toEqual([`POST ${batchPath}`]);
            expect(afterPurge.get('narrow-live')).toEqual({ state: 'update_available', latest: { kind: 'version', version: '9.0.0' } });
            expect(await checkCopy('narrow-live')).toMatchObject({ results: [{
                kind: 'designSystem', key: 'narrow-live', upstream: afterPurge.get('narrow-live'),
            }] });
            expect(await checkCopy('narrow-live', 'prompt')).toMatchObject({ results: [{
                kind: 'prompt', key: 'narrow-live', upstream: { state: 'unchecked', reason: { state: 'not_found' } },
            }] });
            expect(await checkCopy('narrow-restricted')).toMatchObject({ results: [{
                kind: 'designSystem', key: 'narrow-restricted', upstream: results.get('narrow-restricted'),
            }] });

            const withdraw = bindHomeDomainActionHttpRequestV1(COMMUNITY_INDEX_ACTION_IDS_V1.withdraw, { slug: 'narrow-live' });
            const withdrawn = await app.inject({ method: 'DELETE', url: withdraw.path, headers: bearer(token) });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expect((await app.inject('/v1/community-index/listings/narrow-live')).statusCode).toBe(404);
            expect(await checkCopy('narrow-live')).toMatchObject({ results: [{
                kind: 'designSystem', key: 'narrow-live', upstream: { state: 'removed_from_source' },
            }] });

            harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'false' });
            requests.length = 0;
            const disabled = await check(installed);
            expect(requests).toEqual([`POST ${batchPath}`]);
            expect([...disabled]).toEqual(installed.map(slug => [slug, { state: 'unchecked', reason: { state: 'not_found' } }]));
            expect(await checkCopy('narrow-live')).toMatchObject({ results: [{
                kind: 'designSystem', key: 'narrow-live', upstream: { state: 'unchecked', reason: { state: 'not_found' } },
            }] });
        }, { authentication: 'real' });
    });

    it('refuses fixed author bindings on publish and serves legacy Workflow versions as portable recipes', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const creator = await db.account.create({ data: { publicKey: 'portable-schedule-creator' } });
        const native = await auth.createToken(creator.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const metadata = { kind: 'workflow', title: 'Release notes', summary: '', markdownDescription: '',
            galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Release author' };
        const portable = {
            kind: 'workflow', format: 'store-workflow.v1', version: '1',
            definition: { version: 1, inputs: [], defaults: {}, blocks: [{
                kind: 'action', id: 'notes', actionId: 'projects.compute.exec',
                input: { title: { kind: 'literal', value: 'Write release notes' } },
            }] },
            automations: [{ name: 'Write notes', triggers: [{ kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1800000000000 } }] }],
        };
        const authorDefinition = { ...portable.definition, blocks: portable.definition.blocks.map(block => ({
            ...block, input: { ...block.input, cwd: { kind: 'literal', value: '/publisher/private' } },
        })) };
        const legacy = { ...portable, definition: authorDefinition, automations: [{ ...portable.automations[0], triggers: [{
            ...portable.automations[0]!.triggers[0], defaultApprovalProfileId: 'publisher-private-profile',
        }] }] };
        const slug = 'legacy-portable-schedule';
        const bytes = Buffer.from(JSON.stringify(legacy));
        const listing = await db.communityIndexListing.create({ data: {
            ...metadata, slug, publisherAccountId: creator.id,
        } });
        const version = await db.communityIndexVersion.create({ data: {
            listingId: listing.id, version: portable.version, payloadBytes: bytes, byteSize: BigInt(bytes.length),
        } });
        await withAuthenticatedTestApp(registerCommunityIndexRoutes, async app => {
            const write = await app.inject({ method: 'POST', url: '/v1/community-index/listings', headers: bearer(native),
                payload: { ...metadata, slug: 'new-portable-schedule', version: portable.version, payload: legacy } });
            expect.soft(write.statusCode).toBe(400);
            const fixed = await app.inject({ method: 'POST', url: '/v1/community-index/listings', headers: bearer(native),
                payload: { ...metadata, slug: 'fixed-workflow-input', version: portable.version,
                    payload: { ...portable, definition: authorDefinition } } });
            expect.soft(fixed.statusCode).toBe(400);

            const url = `/v1/community-index/listings/${slug}/versions/${version.version}`;
            const cold = await app.inject(url);
            expect(cold.statusCode).toBe(200);
            expect.soft(RegistryItemV1Schema.parse(cold.json()).payload).toEqual(portable);
            const read = await readCommunityIndexVersion(slug, version.version, undefined);
            if (read.status !== 'ready') throw new Error('Expected the stored Workflow version');
            const oldTag = makeHttpEntityTag(JSON.stringify([read.value.summary, version.id, version.createdAt, 'portable-schedules']));
            const previouslyCached = await app.inject({ url, headers: { 'if-none-match': oldTag } });
            expect.soft(previouslyCached.statusCode).toBe(200);
            expect((await app.inject({ url, headers: { 'if-none-match': cold.headers.etag! } })).statusCode).toBe(304);
        }, { authentication: 'real' });
    });

    it('refreshes opted-in Workflow description and tags at the same exact pin', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const creator = await db.account.create({ data: { publicKey: 'workflow-listing-details-creator' } });
        const native = await auth.createToken(creator.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const slug = 'workflow-listing-details';
        const version = '1';
        const initial = { markdownDescription: '**Review** the release', tags: ['release', 'review'] };
        const revised = { markdownDescription: 'Confirm the signed release', tags: ['release', 'signed'] };
        const payload = freezeRegistryWorkflowV1({ version, definition: { version: 1, inputs: [], defaults: {},
            blocks: [{ kind: 'wait', id: 'release', document: { text: 'Review release', references: [], attachments: [] } }] },
            members: [] });
        await withAuthenticatedTestApp(registerCommunityIndexRoutes, async app => {
            const listing = `/v1/community-index/listings/${slug}`;
            const exact = `${listing}/versions/${version}`;
            const published = await app.inject({ method: 'POST', url: '/v1/community-index/listings', headers: bearer(native),
                payload: { slug, kind: 'workflow', version, payload, title: 'Release notes', summary: 'Short summary',
                    galleryKeys: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Release author', ...initial } });
            expect(published.statusCode, published.body).toBe(201);

            const legacy = await app.inject(exact);
            expect(legacy.statusCode).toBe(200);
            expect(legacy.json()).not.toHaveProperty('listingDetails');
            const selectedUrl = `${exact}?listingDetails=1`;
            const selected = await app.inject(selectedUrl);
            expect(selected.statusCode, selected.body).toBe(200);
            expect(selected.json().listingDetails).toEqual({ ...initial, galleryKeys: [] });
            expect((await app.inject(`${listing}/versions?listingDetails=1`)).json().listingDetails).toEqual({ ...initial, galleryKeys: [] });
            expect((await app.inject(`${listing}?listingDetails=1`)).json()).toMatchObject(initial);
            expect((await app.inject({ url: selectedUrl, headers: { 'if-none-match': legacy.headers.etag! } })).statusCode).toBe(200);
            expect((await app.inject({ url: selectedUrl, headers: { 'if-none-match': selected.headers.etag! } })).statusCode).toBe(304);

            const updated = await app.inject({ method: 'PATCH', url: listing, headers: bearer(native), payload: revised });
            expect(updated.statusCode, updated.body).toBe(200);
            const reopened = await app.inject({ url: selectedUrl, headers: { 'if-none-match': selected.headers.etag! } });
            expect(reopened.statusCode, reopened.body).toBe(200);
            expect(reopened.json()).toMatchObject({ summary: { version }, payload, listingDetails: revised });

            const pictures = ['b', 'a'].map(letter => letter.repeat(64));
            const { id: listingId } = await db.communityIndexListing.findUniqueOrThrow({ where: { slug }, select: { id: true } });
            await db.communityIndexListingMedia.createMany({ data: pictures.map(key => ({ listingId, key,
                mediaType: 'image/png', byteSize: 1n, contentBytes: new Uint8Array([0]) })) });
            await db.communityIndexListing.update({ where: { id: listingId }, data: { galleryKeys: pictures } });
            const illustrated = await app.inject({ url: selectedUrl, headers: { 'if-none-match': reopened.headers.etag! } });
            expect(illustrated.statusCode, illustrated.body).toBe(200);
            expect(illustrated.json().listingDetails).toEqual({ ...revised, galleryKeys: pictures });
        }, { authentication: 'real' });
    });

    it('publishes a changed Crew branch under a new immutable version without editing its parent', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const creator = await db.account.create({ data: { publicKey: 'crew-branch-version-creator' } });
        const reader = await db.account.create({ data: { publicKey: 'crew-branch-version-reader' } });
        const publisher = await auth.createToken(creator.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const recipient = await auth.createToken(reader.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const slug = 'crew-branch-edits-keep-root-version';
        const listing = `/v1/community-index/listings/${slug}`;
        const roleId = 'private-release-role';
        const childId = 'private-release-crew';
        const role = RoleArtifactV1Schema.parse({ name: 'Release reviewer', instructions: roleInstructionsFromTextV1('Check the release.'),
            runsAs: { kind: 'session' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true });
        const parent = CrewArtifactV1Schema.parse({ name: 'Release Crew', members: [
            { rowId: 'delegate', as: 'session', label: 'Review team', job: 'Run the review', setup: { kind: 'crew', crewId: childId, crewName: 'Review' } },
        ] });
        const childWithJob = (job: string) => CrewArtifactV1Schema.parse({ name: 'Review',
            lead: { rowId: 'lead', as: 'session', roleId, job: 'Coordinate the review' },
            members: [{ rowId: 'review', as: 'subagent', label: 'Reviewer', job }],
        });
        let child = childWithJob('Review the app');
        const freeze = async () => {
            const { copy } = await projectPortableCrewV1(parent, {
                crew: async id => id === childId ? child : null,
                role: async id => id === roleId ? role : null,
                preset: async () => null,
            });
            const frozen = freezeWave2StoreArtifactContentV1('crew', { header: buildCrewArtifactHeaderV1(parent), body: JSON.stringify(copy) });
            if (!frozen) throw new Error('Expected the projected Crew to be publishable');
            const version = '1';
            return { version, payload: { kind: 'crew', artifactKind: CREW_ARTIFACT_KIND_V1, version, ...frozen } };
        };
        await withAuthenticatedTestApp(registerCommunityIndexRoutes, async app => {
            const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: bearer(publisher), payload });
            const preview = async () => {
                const response = await app.inject({ url: `${COMMUNITY_INDEX_PUBLISHER_PREVIEW_HTTP_PATH_V1}?slug=${slug}`, headers: bearer(publisher) });
                expect(response.statusCode).toBe(200);
                const preview = CommunityIndexPublisherPreviewV1Schema.parse(response.json());
                if (!('listing' in preview)) throw new Error('Expected the owned listing preview');
                return preview.listing.expectedWorkflowVersion;
            };
            const first = await post('/v1/community-index/listings', { ...await freeze(), slug, kind: 'crew', title: parent.name, summary: '',
                markdownDescription: '', galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0', publisherByline: 'Release author' });
            expect(first.statusCode, first.body).toBe(201);

            child = childWithJob('Review the website');
            const edit = await freeze();
            const next = { ...edit, expectedWorkflowVersion: await preview() };
            const republished = await post(`${listing}/versions`, next);
            expect(republished.statusCode, republished.body).toBe(201);
            expect(republished.json()).toEqual({ slug, version: '2', status: 'live' });
            expect((await post(`${listing}/versions`, next)).json()).toEqual(republished.json());
            expect((await post(`${listing}/versions`, { ...edit, expectedWorkflowVersion: await preview() })).json()).toEqual(republished.json());

            for (const [version, job] of [['1', 'Review the app'], ['2', 'Review the website']] as const) {
                const response = await app.inject({ url: `${listing}/versions/${version}`, headers: bearer(recipient) });
                expect(response.statusCode).toBe(200);
                const { payload } = RegistryItemV1Schema.parse(response.json());
                if (payload.kind !== 'crew') throw new Error('Expected a published Crew');
                expect(readPortableCrewV1(JSON.parse(payload.body))).toMatchObject({
                    crew: { members: [expect.objectContaining({ roleId: 'role-1' }), expect.objectContaining({ job })] }, roles: [role],
                });
            }
            const catalogEntry = await app.inject({ url: listing, headers: bearer(recipient) });
            expect(CommunityIndexListingReadV1Schema.parse(catalogEntry.json())).toMatchObject({
                versions: [expect.objectContaining({ version: '2' }), expect.objectContaining({ version: '1' })],
            });
        }, { authentication: 'real' });
    });

    it('publishes a Workflow with a bundled Prompt when only the root needs the recipient to choose its Agent', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const creator = await db.account.create({ data: { publicKey: 'root-agent-prompt-publisher' } });
        const native = await auth.createToken(creator.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const slug = 'root-agent-prompt-bundle';
        const { buildMentionRefForKindV1, MENTION_KIND_V1 } = await import('@happier-dev/protocol/runtime/input/mentionRefV1');
        const { formatInlineReferenceTokenV1 } = await import('@happier-dev/protocol/runtime/input/inlineReferenceTokenV1');
        const kind = MENTION_KIND_V1.artifact;
        const ref = buildMentionRefForKindV1(kind, '3f4455fb-7fb7-43dd-aa25-c79b9f1f065f');
        const token = formatInlineReferenceTokenV1({ label: 'Release notes', ref });
        const payload = freezeRegistryWorkflowV1({
            version: '1',
            definition: { version: 1, inputs: [], defaults: { agentTarget: { kind: 'agent',
                identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'publisher-local' } },
                blocks: [{ kind: 'step', id: 'release', document: { text: token, references: [{ kind, ref, token }], attachments: [] },
                    input: [], result: { kind: 'text' } }] },
            prompts: [{ sourceRef: '3f4455fb-7fb7-43dd-aa25-c79b9f1f065f', key: '2e6b5368-15d2-48bc-b2f4-bee5f67bd03f', title: 'Release notes', markdown: 'Check the changelog.' }],
        });
        expect(payload).not.toBeNull();
        await withAuthenticatedTestApp(registerCommunityIndexRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v1/community-index/listings', headers: bearer(native),
                payload: { slug, kind: 'workflow', version: '1', payload, title: 'Release notes', summary: '', markdownDescription: '',
                    galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Release author' } });
            expect(response.statusCode, response.body).toBe(201);
            const read = await app.inject({ method: 'GET', url: `/v1/community-index/listings/${slug}/versions/1`, headers: bearer(native) });
            expect(read.statusCode).toBe(200);
            expect(read.json().payload).toMatchObject({ definition: { defaults: {} }, prompts: [{ key: '2e6b5368-15d2-48bc-b2f4-bee5f67bd03f' }] });
        }, { authentication: 'real' });
    });

    it('allocates distinct Store versions for successive Workflow member edits at the same root revision', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const creator = await db.account.create({ data: { publicKey: 'workflow-member-version-creator' } });
        const native = await auth.createToken(creator.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const directory = await auth.createToken(creator.id, undefined, { kind: 'account_directory', authority: 'present_user', signIn: 'new' });
        const slug = 'member-edits-keep-root-version';
        const metadata = { slug, kind: 'workflow', title: 'Release notes', summary: '', markdownDescription: '',
            galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Release author' };
        const memberRef = '2a14018c-10cc-4bc6-8cec-cf5f7c25e831';
        const memberKey = '00000000-0000-8000-8000-000000000001';
        const revision = (version: string, text: string) => ({
            version, payload: freezeRegistryWorkflowV1({ version,
                definition: { version: 1, inputs: [], defaults: {},
                    blocks: [{ kind: 'workflow', id: 'release-member', workflowRef: memberRef, input: {} }] },
                members: [{ sourceRef: memberRef, key: memberKey, title: 'Document release', definition: {
                    version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'release',
                        document: { text, references: [], attachments: [] } }],
                } }],
            }),
        });
        await withAuthenticatedTestApp(app => {
            registerCommunityIndexPublisherCredentialRoute(app);
            registerCommunityIndexRoutes(app);
        }, async app => {
            const publish = (url: string, payload: object, token = native) => app.inject({ method: 'POST', url, headers: bearer(token), payload });
            const listing = `/v1/community-index/listings/${slug}`;
            const { mine, publisherPreview } = COMMUNITY_INDEX_ACTION_IDS_V1;
            const readPublisherAction = (id: typeof mine | typeof publisherPreview, input: { slug?: string }, token = native) => {
                const request = bindHomeDomainActionHttpRequestV1(id, input);
                return app.inject({ method: 'GET', url: request.path, headers: bearer(token) });
            };
            const preview = async (token = native) => {
                const response = await readPublisherAction(publisherPreview, { slug }, token);
                expect(response.statusCode).toBe(200);
                return response.json().listing.expectedWorkflowVersion;
            };
            const created = await publish('/v1/community-index/listings', { ...metadata, ...revision('1', 'Prepare notes') });
            expect(created.statusCode).toBe(201);
            expect(await preview()).toBe('1');
            const firstEdit = { ...revision('2', 'Review release notes'), expectedWorkflowVersion: '1' };
            const first = await publish(`${listing}/versions`, firstEdit);
            expect(first.statusCode).toBe(201);
            expect(first.json()).toEqual({ slug, version: '2', status: 'live' });
            const replay = await publish(`${listing}/versions`, firstEdit);
            expect(replay.statusCode).toBe(201);
            expect(replay.json()).toEqual({ slug, version: '2', status: 'live' });

            const mint = await app.inject({ method: 'POST', url: publisherCredentialPath, headers: bearer(directory) });
            expect(mint.statusCode).toBe(200);
            const publisher = mint.json().token;
            expect(await preview(publisher)).toBe('2');
            for (const token of [native, publisher]) {
                const inventory = await readPublisherAction(mine, {}, token);
                expect(inventory.statusCode).toBe(200);
                expect(inventory.json()).toMatchObject({ listings: [{ slug, title: metadata.title }] });
            }
            const other = await db.account.create({ data: { publicKey: 'publisher-inventory-other' } });
            const otherNative = await auth.createToken(other.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const foreignMine = await readPublisherAction(mine, { slug }, otherNative);
            expect(foreignMine.statusCode).toBe(200);
            expect(foreignMine.json()).toEqual({ listings: [] });
            const foreignPreview = await readPublisherAction(publisherPreview, { slug }, otherNative);
            expect(foreignPreview.statusCode).toBe(404);
            expect(foreignPreview.json()).toEqual({ error: 'not_found' });
            const recipientVersion = (slug: string, version: string) => app.inject({ method: 'GET',
                url: `/v1/community-index/listings/${slug}/versions/${version}`, headers: bearer(otherNative) });
            const portable = await recipientVersion(slug, '2');
            expect(portable.statusCode).toBe(200);
            expect(portable.json().payload).toEqual(firstEdit.payload);

            const localAgentBundle = (version: string) => {
                const payload = freezeRegistryWorkflowV1({
                    version,
                    definition: { version: 1, inputs: [], defaults: {},
                        blocks: [{ kind: 'workflow', id: 'release-member', workflowRef: memberRef, input: {} }] },
                    members: [{ sourceRef: memberRef, key: memberKey, title: 'Local Agent member', definition: {
                        version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'release',
                            document: { text: 'Write release notes', references: [], attachments: [] },
                            input: [], result: { kind: 'text' }, execution: { agentTarget: { kind: 'agent',
                                identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'publisher-local' } },
                        }],
                    } }],
                });
                if (!payload) throw new Error('Missing frozen workflow fixture');
                return { version, payload };
            };
            const separateSlug = 'local-agent-bundle';
            const refusedCreate = await publish('/v1/community-index/listings', { ...metadata, slug: separateSlug, ...localAgentBundle('1') });
            const refusedAppend = await publish(`${listing}/versions`, { ...localAgentBundle('3'), expectedWorkflowVersion: '2' });
            for (const response of [refusedCreate, refusedAppend]) {
                expect.soft(response.statusCode).toBe(400);
                expect.soft(response.json()).toEqual({ error: 'invalid_payload' });
            }
            expect((await recipientVersion(separateSlug, '1')).statusCode).toBe(404);
            expect((await recipientVersion(slug, '3')).statusCode).toBe(404);

            const work = { kind: 'wait' as const, id: 'work', document: { text: 'Work', references: [], attachments: [] } };
            const legacy = { version: 1 as const, inputs: [], defaults: {},
                blocks: [work, { ...work, id: 'cleanup', runWhen: 'always' as const }] };
            const frozenRoot = freezeRegistryWorkflowV1({ version: '1', definition: legacy });
            const frozenBundle = freezeRegistryWorkflowV1({ version: '3',
                definition: { ...legacy, blocks: [{ kind: 'workflow', id: 'child', workflowRef: memberRef }] },
                members: [{ sourceRef: memberRef, key: memberKey, title: 'Legacy cleanup', definition: legacy }],
            });
            expect(frozenRoot?.definition.blocks[1]).toHaveProperty('runWhen', 'always');
            expect(frozenBundle?.members?.[0]?.definition.blocks[1]).toHaveProperty('runWhen', 'always');
            const legacySlug = 'legacy-cleanup-root';
            for (const response of [
                await publish('/v1/community-index/listings', { ...metadata, slug: legacySlug, version: '1', payload: frozenRoot }),
                await publish(`${listing}/versions`, { version: '3', payload: frozenBundle, expectedWorkflowVersion: '2' }),
            ]) {
                expect.soft(response.statusCode).toBe(400);
                expect.soft(response.json()).toEqual({ error: 'legacy_run_when_requires_manual_migration' });
            }
            expect(await preview()).toBe('2');
            expect((await recipientVersion(legacySlug, '1')).statusCode).toBe(404);

            const reopened = await publish(`${listing}/versions`, { ...firstEdit, expectedWorkflowVersion: '2' });
            expect(reopened.statusCode).toBe(201);
            expect(reopened.json()).toEqual({ slug, version: '2', status: 'live' });

            const secondEdit = { ...revision('2', 'Publish release notes'), expectedWorkflowVersion: '2' };
            const second = await publish(`${listing}/versions`, secondEdit, publisher);
            expect(second.statusCode, JSON.stringify(second.json())).toBe(201);
            expect(second.json()).toEqual({ slug, version: '3', status: 'live' });
            expect((await publish(`${listing}/versions`, firstEdit)).json()).toEqual({ slug, version: '2', status: 'live' });
            const conflict = await publish(`${listing}/versions`, { ...secondEdit, expectedWorkflowVersion: '1' });
            expect(conflict.statusCode).toBe(409);
            expect(conflict.json()).toEqual({ error: 'version_exists' });

            for (const [label, expected] of [['2', firstEdit.payload], ['3', secondEdit.payload]] as const) {
                const exact = await app.inject(`${listing}/versions/${label}`);
                expect(exact.statusCode).toBe(200);
                expect(exact.json().payload).toEqual({ ...expected, version: label });
            }
            const operator = await db.account.create({ data: { publicKey: 'workflow-member-version-operator', homeRole: 'owner' } });
            const operatorToken = await auth.createToken(operator.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            const catalogBeforePurge = await app.inject(catalogPath);
            expect(catalogBeforePurge.statusCode).toBe(200);
            expect(catalogBeforePurge.json().items).toContainEqual({ summary: expect.objectContaining({ itemId: slug, version: '3' }) });
            const purged = await publish(`/v1/community-index/operator/listings/${slug}/purge`, {
                version: '3', reason: 'Remove the third published revision',
            }, operatorToken);
            expect(purged.statusCode, purged.body).toBe(200);
            expect(purged.json()).toEqual({ ok: true });
            const catalogAfterPurge = await app.inject({ url: catalogPath, headers: { 'if-none-match': catalogBeforePurge.headers.etag! } });
            expect(catalogAfterPurge.statusCode).toBe(200);
            expect(catalogAfterPurge.json().items).toContainEqual({ summary: expect.objectContaining({ itemId: slug, version: '2' }) });
            expect((await app.inject(`${listing}/versions/3`)).statusCode).toBe(404);
            expect((await app.inject(`${listing}/versions/2`)).statusCode).toBe(200);

            const expectedWorkflowVersion = await preview(publisher);
            expect.soft(expectedWorkflowVersion).toBe('3');
            const nextEdit = revision('2', 'Review the next report');
            const republished = await publish(`${listing}/versions`, { ...nextEdit, expectedWorkflowVersion }, publisher);
            expect(republished.statusCode, republished.body).toBe(201);
            expect(republished.json()).toEqual({ slug, version: '4', status: 'live' });
            const reopenedAfterPurge = await app.inject(`${listing}/versions/4`);
            expect(reopenedAfterPurge.statusCode).toBe(200);
            expect(reopenedAfterPurge.json().payload).toEqual({ ...nextEdit.payload, version: '4' });
            expect((await app.inject(`${listing}/versions/3`)).statusCode).toBe(404);

            const manual = await publish(`${listing}/versions`, revision('spring.4', 'Publish the report'));
            expect(manual.statusCode).toBe(201);
            expect(manual.json()).toEqual({ slug, version: 'spring.4', status: 'live' });
            expect(await preview()).toBeUndefined();
            expect((await publish(`${listing}/versions`, revision('spring.5', 'Archive the report'))).json())
                .toEqual({ slug, version: 'spring.5', status: 'live' });
        }, { authentication: 'real' });
    });

    it('appends changed Design Template content from version 1 and refuses a different stale write', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const { freezePublishedDesignArtifactV1 } = await import('@happier-dev/plugins-design/published-content');
        const creator = await db.account.create({ data: { publicKey: 'design-template-version-creator' } });
        const token = await auth.createToken(creator.id, undefined,
            { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
        const kind = 'designTemplate';
        const slug = 'design-template-version-allocation';
        const basePath = '/v1/community-index/listings';
        const revision = (text: string) => {
            const work = {
                v: 1, kind: 'design_work.v1', roots: ['frame'],
                nodes: { frame: { kind: 'frame', title: 'Release frame', children: [] } },
                frames: { frame: { frameId: 'frame', frameRevision: 1, stylesheet: '', styles: {},
                    layerTree: { roots: ['title'], nodes: { title: { kind: 'text', text } } } } },
                viewports: [], themeModes: [], assets: [],
            };
            const bytes = freezePublishedDesignArtifactV1(kind, { header: { kind: work.kind }, body: JSON.stringify(work) });
            return { version: '1', payload: { kind, version: '1', contentBase64: Buffer.from(bytes).toString('base64') } };
        };
        await withAuthenticatedTestApp(registerCommunityIndexRoutes, async app => {
            const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers: bearer(token), payload });
            const initial = revision('Original headline');
            const created = await post(basePath, { slug, kind, title: 'Release frame', summary: '', markdownDescription: '',
                galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Release author', ...initial });
            expect(created.statusCode, created.body).toBe(201);
            expect(created.json()).toMatchObject({ slug, version: '1' });
            const append = (content: ReturnType<typeof revision>) => post(`${basePath}/${slug}/versions`,
                { ...content, expectedWorkflowVersion: '1' });
            const unchanged = await append(initial);
            expect(unchanged.statusCode, unchanged.body).toBe(201);
            expect(unchanged.json()).toEqual({ slug, version: '1', status: 'live' });
            const changed = await append(revision('Revised headline'));
            expect(changed.statusCode, changed.body).toBe(201);
            expect(changed.json()).toEqual({ slug, version: '2', status: 'live' });
            const stale = await append(revision('Another headline'));
            expect(stale.statusCode, stale.body).toBe(409);
            expect(stale.json()).toEqual({ error: 'version_exists' });
        }, { authentication: 'real' });
    });

    it('never answers changed release notes as published while the older ones stay', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const creator = await db.account.create({ data: { publicKey: 'release-notes-creator' } });
        const token = await auth.createToken(creator.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const slug = 'release-notes-repeat';
        const listing = `/v1/community-index/listings/${slug}`;
        const metadata = { slug, kind: 'workflow', title: 'Release notes', summary: '', markdownDescription: '',
            galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Release author' };
        const revision = (version: string) => ({ version, payload: freezeRegistryWorkflowV1({ version, members: [],
            definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'release',
                document: { text: 'Prepare notes', references: [], attachments: [] } }] } }) });
        await withAuthenticatedTestApp(registerCommunityIndexRoutes, async app => {
            const publish = async (url: string, payload: object) => {
                const response = await app.inject({ method: 'POST', url, headers: bearer(token), payload });
                return [response.statusCode, response.json().version ?? response.json().error];
            };
            const first = { ...metadata, ...revision('1'), changelog: 'First release' };
            expect(await publish('/v1/community-index/listings', first)).toEqual([201, '1']);
            expect(await publish('/v1/community-index/listings', first)).toEqual([201, '1']);
            expect(await publish('/v1/community-index/listings', { ...first, changelog: 'Corrected' })).toEqual([409, 'slug_taken']);

            const next = { ...revision('1'), expectedWorkflowVersion: '1' };
            // Publishing the same content without a word about its notes stays the version it already is.
            expect(await publish(`${listing}/versions`, next)).toEqual([201, '1']);
            expect(await publish(`${listing}/versions`, { ...next, changelog: 'First release' })).toEqual([201, '1']);
            expect(await publish(`${listing}/versions`, { ...next, changelog: 'Second release' })).toEqual([201, '2']);
            expect(await publish(`${listing}/versions`, { ...next, changelog: 'Second release' })).toEqual([201, '2']);
            expect(await publish(`${listing}/versions`, { ...next, changelog: 'Other notes' })).toEqual([409, 'version_exists']);

            const named = { ...revision('spring'), changelog: 'Spring release' };
            expect(await publish(`${listing}/versions`, named)).toEqual([201, 'spring']);
            expect(await publish(`${listing}/versions`, named)).toEqual([201, 'spring']);
            expect(await publish(`${listing}/versions`, { ...named, changelog: 'Summer release' })).toEqual([409, 'version_exists']);

            const notes = [{ version: 'spring', changelog: 'Spring release' }, { version: '2', changelog: 'Second release' },
                { version: '1', changelog: 'First release' }].map(version => expect.objectContaining(version));
            expect((await app.inject(listing)).json().versions).toEqual(notes);
            const owned = bindHomeDomainActionHttpRequestV1(COMMUNITY_INDEX_ACTION_IDS_V1.mine, { slug });
            expect((await app.inject({ method: 'GET', url: owned.path, headers: bearer(token) })).json().listings[0].versions).toEqual(notes);
        }, { authentication: 'real' });
    });

    it('keeps only the purged Workflow address and moderation evidence after the publisher erases their Account', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const [creator, operator, successor] = await Promise.all([
            db.account.create({ data: { publicKey: 'partial-purge-erasure-creator', encryptionMode: 'plain' } }),
            db.account.create({ data: { publicKey: 'partial-purge-erasure-operator', homeRole: 'owner', encryptionMode: 'plain' } }),
            db.account.create({ data: { publicKey: 'partial-purge-erasure-successor', encryptionMode: 'plain' } }),
        ]);
        const [creatorToken, operatorToken, successorToken] = await Promise.all([creator, operator, successor].map(account =>
            auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' })));
        const slug = 'partial-purge-erasure-workflow';
        const ordinarySlug = 'ordinary-erasure-workflow';
        const listing = `/v1/community-index/listings/${slug}`;
        const metadata = { kind: 'workflow', title: 'Release notes', summary: 'Publish notes', markdownDescription: '',
            galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Release author' };
        const revision = (version: string, text: string) => ({
            version, payload: freezeRegistryWorkflowV1({ version,
                definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'release',
                    document: { text, references: [], attachments: [] } }] },
            }),
        });

        await withAuthenticatedTestApp(registerCommunityIndexRoutes, async app => {
            const send = (url: string, payload: object, token = creatorToken) =>
                app.inject({ method: 'POST', url, headers: bearer(token), payload });
            const first = revision('1', 'Prepare notes');
            const second = revision('2', 'Review notes');
            for (const address of [slug, ordinarySlug]) {
                expect((await send('/v1/community-index/listings', { slug: address, ...metadata, ...first })).statusCode).toBe(201);
            }
            expect((await send(`${listing}/versions`, second)).statusCode).toBe(201);
            expect((await send(`${listing}/report`, { kind: 'abuse', details: 'Review the second version' }, successorToken)).statusCode).toBe(201);
            const purge = await send(`/v1/community-index/operator/listings/${slug}/purge`, { version: '2', reason: 'Remove version 2' }, operatorToken);
            expect(purge.statusCode, purge.body).toBe(200);
            expect((await app.inject(`${listing}/versions/1`)).statusCode).toBe(200);
            expect((await app.inject(`${listing}/versions/2`)).statusCode).toBe(404);

            const { deleteAccountForErasure } = await import('@/app/plugins/data/accountDataErase');
            await expect(deleteAccountForErasure({ accountId: creator.id })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });

            expect(await db.communityIndexListing.findUnique({ where: { slug: ordinarySlug } })).toBeNull();
            expect((await app.inject(`${listing}/versions/1`)).statusCode).toBe(404);
            const replacement = await send('/v1/community-index/listings', { slug, ...metadata, ...second }, successorToken);
            expect(replacement.statusCode, replacement.body).toBe(409);
            expect(replacement.json()).toEqual({ error: 'slug_taken' });
            const retained = await db.communityIndexListing.findUniqueOrThrow({ where: { slug }, include: { versions: true, reports: true } });
            expect(retained).toMatchObject({
                status: 'purged', publisherAccountId: null, publisherByline: '', title: '', summary: '',
                versions: [{ version: '2', byteSize: 0n }],
                reports: [{ reporterAccountId: successor.id, status: 'resolved' }],
            });
            expect(retained.versions[0]?.payloadBytes.byteLength).toBe(0);
            expect(await db.homeAdministrationEvent.findFirst({ where: { targetId: retained.id, action: 'community_index.listing.purged' } }))
                .toMatchObject({ actorAccountId: operator.id });
        }, { authentication: 'real' });
    });

    it('projects a creator profile only on opted-in Store detail and exact reads while public disclosure permits it', async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true',
            HAPPIER_FEATURE_ACCOUNT_PUBLIC_PROFILES__ENABLED: 'true',
            HAPPIER_PUBLIC_SERVER_URL: 'https://profiles.example.test',
            HAPPIER_PUBLIC_PROFILE_REPORT_URL: 'mailto:operator@example.test',
        });
        const creator = await db.account.create({ data: {
            publicKey: 'community-public-creator-profile', username: 'creator_profile', name: 'Creator Profile',
        } });
        const avatar = await setAccountAvatar({ accountId: creator.id, image: {
            mimeType: 'image/png', dataBase64: await avatarPngBase64(),
        } });
        if (!avatar.ok || !avatar.response.avatar) throw new Error('Expected Account avatar upload to succeed');
        expect(await publishPublicProfile(creator.id, publicProfilePublication(), process.env, publicProfileServerDependencies))
            .toMatchObject({ kind: 'updated' });
        const selectedPayload = RegistryItemPayloadV1Schema.parse({
            kind: 'designSystem', state: 'published', version: '1.0.0', contentBase64: Buffer.from(JSON.stringify({
                v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: 'Selected profile design.',
                tokenModes: [], provenance: [], specimens: [], assets: [],
            })).toString('base64'),
        });
        const latestPayload = RegistryItemPayloadV1Schema.parse({ ...selectedPayload, version: '2.0.0' });
        const selectedBytes = Buffer.from(JSON.stringify(selectedPayload));
        const latestBytes = Buffer.from(JSON.stringify(latestPayload));
        const listing = await db.communityIndexListing.create({ data: {
            publisherAccountId: creator.id, publisherByline: 'Creator Profile', slug: 'creator-profile-listing', kind: 'designSystem',
            title: 'Creator profile listing', summary: '', markdownDescription: '', galleryKeys: [], tags: [], license: 'CC0-1.0',
        } });
        await db.communityIndexVersion.createMany({ data: [{
            listingId: listing.id, version: '1.0.0', payloadBytes: selectedBytes,
            byteSize: BigInt(selectedBytes.byteLength),
        }, {
            listingId: listing.id, version: '2.0.0', payloadBytes: latestBytes,
            byteSize: BigInt(latestBytes.byteLength),
        }] });

        const directory = await auth.createToken(creator.id, undefined, { kind: 'account_directory', authority: 'present_user', signIn: 'new' });
        const native = await auth.createToken(creator.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        await withAuthenticatedTestApp(app => {
            registerCommunityIndexPublisherCredentialRoute(app);
            registerCommunityIndexRoutes(app);
        }, async app => {
            const path = '/v1/community-index/listings/creator-profile-listing';
            const exactPath = `${path}/versions/1.0.0`;
            const previewPath = COMMUNITY_INDEX_PUBLISHER_PREVIEW_HTTP_PATH_V1;
            const mint = await app.inject({ method: 'POST', url: publisherCredentialPath, headers: bearer(directory) });
            expect(mint.statusCode).toBe(200);
            const publisher = mint.json().token;
            for (const token of [native, publisher]) {
                const preview = await app.inject({ url: previewPath, headers: bearer(token) });
                expect(preview.statusCode).toBe(200);
                expect(CommunityIndexPublisherPreviewV1Schema.parse(preview.json())).toEqual({ publicByline: 'Creator Profile' });
            }
            expect((await app.inject({ url: previewPath, headers: bearer(directory) })).statusCode).toBe(403);
            const defaultDetail = await app.inject(path);
            expect(defaultDetail.statusCode).toBe(200);
            expect(CommunityIndexListingV1Schema.parse(defaultDetail.json())).not.toHaveProperty('creatorProfile');
            expect(CommunityIndexListingReadV1Schema.parse(defaultDetail.json())).not.toHaveProperty('creatorProfile');

            const readExact = async (url: string, etag?: string) => {
                let profileReads = 0;
                const stop = observeSqliteRequests({ before: ({ model }) => {
                    if (model === 'AccountPublicProfile') profileReads++;
                } });
                try {
                    const response = await app.inject({ url, headers: etag ? { 'if-none-match': etag } : {} });
                    return { response, profileReads };
                } finally {
                    stop();
                }
            };
            const regularExact = await readExact(exactPath);
            expect(regularExact.response.statusCode).toBe(200);
            expect(RegistryItemV1Schema.parse(regularExact.response.json())).toMatchObject({
                summary: { version: '1.0.0', publisher: { accountId: creator.id } }, payload: selectedPayload,
            });
            expect(regularExact.response.json()).not.toHaveProperty('creatorProfile');
            expect(regularExact.profileReads).toBe(0);
            const optedInExactPath = `${exactPath}?creatorProfile=1`;
            const exactDisclosed = await readExact(optedInExactPath);

            const disclosed = await app.inject(`${path}?creatorProfile=1`);
            expect(disclosed.statusCode).toBe(200);
            expect(disclosed.json()).toMatchObject({
                creatorProfile: {
                    profileUrl: 'https://profiles.example.test/@creator_profile',
                    avatarUrl: avatar.response.avatar.url,
                },
            });
            expect(disclosed.json().creatorProfile).not.toHaveProperty('verified');

            const planetPublication = { ...publicProfilePublication(), metadata: { avatar: { kind: 'planet' as const } } };
            expect(await publishPublicProfile(creator.id, planetPublication, process.env, publicProfileServerDependencies))
                .toMatchObject({ kind: 'updated' });
            const planet = await app.inject(`${path}?creatorProfile=1`);
            expect(planet.json().creatorProfile).toEqual({ profileUrl: 'https://profiles.example.test/@creator_profile' });
            const exactPlanet = await readExact(optedInExactPath, exactDisclosed.response.headers.etag);
            expect(exactPlanet.response.statusCode).toBe(200);
            expect(exactPlanet.response.json().creatorProfile).toEqual(planet.json().creatorProfile);

            expect(await publishPublicProfile(creator.id, publicProfilePublication(), process.env, publicProfileServerDependencies))
                .toMatchObject({ kind: 'updated' });
            const avatarHidden = structuredClone(DEFAULT_PUBLIC_PROFILE_POLICY_V1);
            avatarHidden.fields.avatar = false;
            expect(await updatePublicProfile(creator.id, { policy: avatarHidden })).toMatchObject({ kind: 'updated' });
            const hidden = await app.inject(`${path}?creatorProfile=1`);
            expect(hidden.json().creatorProfile).toEqual({ profileUrl: 'https://profiles.example.test/@creator_profile' });
            const exactHidden = await readExact(optedInExactPath, exactDisclosed.response.headers.etag);

            // The Home's own switch decides, not only the deployment's.
            const deploymentSwitch = process.env.HAPPIER_FEATURE_ACCOUNT_PUBLIC_PROFILES__ENABLED;
            const readOptedIn = (etags: readonly (string | undefined)[] = []) => Promise.all(
                [path, `${path}/versions`, exactPath].map((url, index) => app.inject({
                    url: `${url}?creatorProfile=1`, headers: etags[index] ? { 'if-none-match': etags[index] } : {},
                })));
            const beforeSwitch = await readOptedIn();
            delete process.env.HAPPIER_FEATURE_ACCOUNT_PUBLIC_PROFILES__ENABLED;
            await db.homeSettings.create({ data: { id: 'home', revision: 1, values: {
                HAPPIER_FEATURE_ACCOUNT_PUBLIC_PROFILES__ENABLED: false,
            } } });
            const switchedOff = await readOptedIn(beforeSwitch.map(response => response.headers.etag));
            expect(beforeSwitch.map(response => response.json().creatorProfile !== undefined)).toEqual([true, true, true]);
            expect(switchedOff.map(response => response.statusCode)).toEqual([200, 200, 200]);
            for (const response of switchedOff) expect(response.json()).not.toHaveProperty('creatorProfile');
            await db.homeSettings.delete({ where: { id: 'home' } });
            process.env.HAPPIER_FEATURE_ACCOUNT_PUBLIC_PROFILES__ENABLED = deploymentSwitch;

            expect(await pausePublicProfile(creator.id)).toMatchObject({ kind: 'updated' });
            const paused = await app.inject(`${path}?creatorProfile=1`);
            expect(paused.json()).not.toHaveProperty('creatorProfile');
            const exactPaused = await readExact(optedInExactPath, exactHidden.response.headers.etag);
            const pausedPreview = await app.inject({ url: previewPath, headers: bearer(publisher) });
            expect(pausedPreview.statusCode).toBe(200);
            expect(CommunityIndexPublisherPreviewV1Schema.parse(pausedPreview.json())).toEqual({ publicByline: null });
            const existing = await app.inject({ url: `${previewPath}?slug=creator-profile-listing`, headers: bearer(publisher) });
            expect(existing.statusCode).toBe(200);
            expect(CommunityIndexPublisherPreviewV1Schema.parse(existing.json())).toEqual({ listing: {
                title: 'Creator profile listing', summary: '', license: 'CC0-1.0', publisherByline: 'Creator Profile', status: 'live',
            } });
            const other = await db.account.create({ data: { publicKey: 'community-other-creator-profile' } });
            const otherNative = await auth.createToken(other.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
            expect((await app.inject({ url: `${previewPath}?slug=creator-profile-listing`, headers: bearer(otherNative) })).statusCode).toBe(404);

            const exactReads = [exactDisclosed, exactHidden, exactPaused];
            expect(exactReads.map(({ response }) => response.statusCode)).toEqual([200, 200, 200]);
            expect(exactReads.map(({ profileReads }) => profileReads)).toEqual([1, 1, 1]);
            const exactItems = exactReads.map(({ response }) => response.json());
            expect(exactItems.map(({ creatorProfile }) => creatorProfile)).toEqual([
                { profileUrl: 'https://profiles.example.test/@creator_profile', avatarUrl: avatar.response.avatar.url },
                { profileUrl: 'https://profiles.example.test/@creator_profile' },
                undefined,
            ]);
            expect(exactItems.map(({ payload }) => payload)).toEqual([selectedPayload, selectedPayload, selectedPayload]);
            expect(new Set(exactReads.map(({ response }) => response.headers.etag)).size).toBe(3);
        }, { authentication: 'real' });
    });

    it('reuses Directory sign-in currentness for publisher access without granting operator or ordinary Home access', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const account = await db.account.create({ data: { publicKey: 'community-index-publisher', homeRole: 'owner' } });
        const [directory, native, terminal] = await Promise.all([
            auth.createToken(account.id, undefined, { kind: 'account_directory', authority: 'present_user', signIn: 'new' }),
            auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' }),
            auth.createToken(account.id, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' }),
        ]);
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const mint = await app.inject({ method: 'POST', url: publisherCredentialPath, headers: bearer(directory) });
            expect(mint.statusCode).toBe(200);
            const publisher = mint.json().token;
            expect(publisher).toBeTypeOf('string');
            const directorySignIn = await db.accountSignIn.findFirstOrThrow({ where: { accountId: account.id, kind: 'account_directory' } });
            const wrongIssuer = await auth.createToken(account.id, {
                communityIndexPublisher: { issuerKind: 'cloud_account_service', issuerServerIdentityId: 'other-issuer',
                    scope: 'community_index:publish' },
            }, { kind: 'community_index_publisher', authority: 'account_automation', signIn: { existing: directorySignIn.id } });
            expect((await app.inject({ url: publisherListingsPath, headers: bearer(wrongIssuer) })).statusCode).toBe(401);
            const wrongScope = await auth.createToken(account.id, {
                communityIndexPublisher: { issuerKind: 'cloud_account_service', issuerServerIdentityId: await getOrCreateServerIdentityId(process.env),
                    scope: 'account_directory:read' },
            }, { kind: 'community_index_publisher', authority: 'account_automation', signIn: { existing: directorySignIn.id } });
            expect((await app.inject({ url: publisherListingsPath, headers: bearer(wrongScope) })).statusCode).toBe(401);
            const nativeMint = await app.inject({ method: 'POST', url: publisherCredentialPath, headers: bearer(native) });
            expect(nativeMint.statusCode).toBe(403);
            expect(nativeMint.json()).toEqual({ error: 'invalid_request' });

            for (const token of [publisher, native, terminal]) {
                const mine = await app.inject({ url: publisherListingsPath, headers: bearer(token) });
                expect(mine.statusCode).toBe(200);
                expect(mine.json()).toEqual({ listings: [] });
            }
            expect((await app.inject({ url: publisherListingsPath, headers: bearer(directory) })).statusCode).toBe(403);
            expect((await app.inject({ url: moderationReportsPath, headers: bearer(native) })).statusCode).toBe(200);
            for (const token of [directory, publisher]) {
                expect((await app.inject({ url: moderationReportsPath, headers: bearer(token) })).statusCode).toBe(403);
                expect((await app.inject({ url: '/v1/account/profile', headers: bearer(token) })).statusCode).toBe(403);
            }

            await db.accountSignIn.deleteMany({ where: { accountId: account.id, kind: 'account_directory' } });
            expect((await app.inject({ url: publisherListingsPath, headers: bearer(publisher) })).statusCode).toBe(401);
            expect((await app.inject({ url: publisherListingsPath, headers: bearer(native) })).statusCode).toBe(200);
        }, { authentication: 'real' });
    });

    it('publishes pinned versions, counts distinct adoption, and revalidates a restriction ahead of cached bytes', async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true',
            HAPPIER_API_RATE_LIMITS_ENABLED: 'true',
            HAPPIER_SHARE_PUBLIC_READ_RATE_LIMIT_MAX: '1',
        });
        const [creator, reader, operator] = await Promise.all([
            db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } }),
            db.account.create({ data: { publicKey: 'community-publish-reader' } }),
            db.account.create({ data: { publicKey: Buffer.from(tweetnacl.sign.keyPair().publicKey).toString('hex'),
                homeRole: 'owner', encryptionMode: 'plain' } }),
        ]);
        const [creatorToken, readerToken, operatorToken] = await Promise.all([creator, reader, operator].map(account =>
            auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } })));
        const directorySignIn = await db.accountSignIn.create({ data: { accountId: creator.id, kind: 'account_directory' } });
        const directory = await auth.createToken(creator.id, undefined, {
            kind: 'account_directory', authority: 'present_user', signIn: { existing: directorySignIn.id },
        });
        const path = '/v1/community-index/listings/weekly-review';
        const payload = {
            kind: 'designSystem', state: 'published', version: '1.0.0', contentBase64: Buffer.from(JSON.stringify({
                v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: 'Use warm neutrals.',
                tokenModes: [], provenance: [], specimens: [], assets: [],
            })).toString('base64'),
        };
        const listing = {
            slug: 'weekly-review', kind: 'designSystem', title: 'Weekly review', summary: 'Review a week of changes',
            markdownDescription: '**Review** the week', galleryKeys: [], tags: [], cover: null, category: null,
            license: 'CC0-1.0', publisherByline: 'Weekly author', version: '1.0.0', payload,
        };
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const send = (method: 'POST' | 'PUT' | 'PATCH', url: string, token?: string, payload?: object) =>
                app.inject({ method, url, headers: token ? bearer(token) : {}, payload });
            const oversized = await app.inject({ method: 'POST', url: '/v1/community-index/listings', payload: '{}', headers: {
                ...bearer(creatorToken), 'content-type': 'application/json',
                'content-length': String(SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 + 1),
            } });
            expect(oversized.statusCode).toBe(413);
            expect((await send('POST', '/v1/community-index/listings', directory, listing)).statusCode).toBe(403);
            const invalidDesign = await send('POST', '/v1/community-index/listings', creatorToken, {
                ...listing,
                slug: 'unvalidated-design',
                kind: 'designTemplate',
                payload: { kind: 'designTemplate', version: '1.0.0', contentBase64: Buffer.from('{"privateProjectPath":"secret"}').toString('base64') },
            });
            expect(invalidDesign.statusCode).toBe(400);
            expect(invalidDesign.json()).toEqual({ error: 'invalid_payload' });
            const localWorkflow = RegistryItemPayloadV1Schema.parse({
                kind: 'workflow', version: '1.0.0', definition: { version: 1, inputs: [], blocks: [{
                    kind: 'step', id: 'review', execution: { environmentVariables: { TOKEN: 'private-test-value' } },
                    document: { text: 'Review changes', references: [], attachments: [] },
                }] },
            });
            const invalidWorkflow = await send('POST', '/v1/community-index/listings', creatorToken, {
                ...listing, slug: 'local-workflow', kind: 'workflow', payload: localWorkflow,
            });
            expect(invalidWorkflow.statusCode).toBe(400);
            expect(invalidWorkflow.json()).toEqual({ error: 'invalid_payload' });
            expect((await send('POST', '/v1/community-index/listings', creatorToken, listing)).statusCode).toBe(201);
            const credential = await send('POST', publisherCredentialPath, directory);
            expect(credential.statusCode).toBe(200);
            const second = { ...payload, version: '2.0.0' };
            const secondVersion = { version: second.version, payload: second };
            expect((await send('POST', `${path}/versions`, credential.json().token, secondVersion)).statusCode).toBe(201);
            expect((await send('POST', `${path}/versions`, credential.json().token, secondVersion)).statusCode).toBe(201);
            const usage = await inReadSnapshot(tx => readArtifactStorageUsageInTx(tx, creator.id));
            const bytesFromStoredVersions = await db.communityIndexVersion.aggregate({ _sum: { byteSize: true },
                where: { listing: { publisherAccountId: creator.id } } });
            expect(usage.usedBytes).toBe(Number(bytesFromStoredVersions._sum.byteSize));
            expect(usage.usedBytes).toBeGreaterThan(0);
            expect((await send('PATCH', path, readerToken, { title: 'Hijacked' })).statusCode).toBe(404);
            expect((await send('PATCH', path, creatorToken, { kind: 'designTemplate' })).statusCode).toBe(400);
            expect((await send('PATCH', path, credential.json().token, { title: 'Weekly review system' })).statusCode).toBe(200);
            const edited = await app.inject(path);
            expect(edited.json()).toMatchObject({ summary: { title: 'Weekly review system' },
                versions: [{ version: '2.0.0' }, { version: '1.0.0' }],
            });
            // The overview names each listing's current version; one listing by slug carries its history.
            const ownVersions = async (query: string) => (await app.inject({ url: `${publisherListingsPath}${query}`, headers: bearer(creatorToken) }))
                .json().listings.map((row: { versions: { version: string }[] }) => row.versions.map(({ version }) => version));
            expect(await ownVersions('')).toEqual([['2.0.0']]);
            expect(await ownVersions('?slug=weekly-review')).toEqual([['2.0.0', '1.0.0']]);
            const catalogBeforeAdoption = await app.inject(catalogPath);
            expect(catalogBeforeAdoption.statusCode).toBe(200);
            const beforeAdoption = { 'if-none-match': catalogBeforeAdoption.headers.etag! };
            const unchangedCatalog = await captureSqlTelemetry(() => app.inject({ url: catalogPath, headers: beforeAdoption }));
            expect(unchangedCatalog.result.statusCode).toBe(304);
            expect(unchangedCatalog.result.rawPayload.byteLength).toBe(0);
            const unchangedCatalogRead = await captureSqlTelemetry(() => readCommunityIndexCatalog(beforeAdoption['if-none-match']));
            expect(unchangedCatalogRead.result.status).toBe('not_modified');
            expect(unchangedCatalogRead.summary?.sqlCount).toBe(1);
            expect(unchangedCatalog.summary?.sqlFingerprints?.filter(({ table }) =>
                typeof table === 'string' && /^CommunityIndex(?:Listing|Version|Use|Like|Follow)$/.test(table))).toEqual([]);

            const engagementPath = `${path}/engagement`;
            const followingPath = '/v1/community-index/following';
            const followPath = `/v1/community-index/creators/${creator.id}/follow`;
            const likePath = `${path}/like`;
            const usePath = `${path}/use`;
            const routes = [
                { method: 'POST', url: usePath },
                { method: 'POST', url: likePath, payload: { liked: true } },
                { method: 'PUT', url: likePath },
                { method: 'DELETE', url: likePath },
                { method: 'POST', url: followPath, payload: { following: true } },
                { method: 'PUT', url: followPath },
                { method: 'DELETE', url: followPath },
                { method: 'GET', url: engagementPath },
                { method: 'GET', url: followingPath },
            ] as const;
            const engage = (route: typeof routes[number], token?: string) =>
                app.inject({ ...route, headers: token ? bearer(token) : {} });
            const readEngagement = async (token: string) => {
                const response = await app.inject({ url: engagementPath, headers: bearer(token) });
                expect(response.statusCode).toBe(200);
                expect(response.headers['cache-control']).toBe('no-store');
                return CommunityIndexEngagementV1Schema.parse(response.json());
            };
            expect(await readEngagement(readerToken)).toEqual({ liked: false, following: false });
            const readerTerminal = await auth.createToken(reader.id, undefined, {
                kind: 'terminal', authority: 'account_automation', signIn: { none: 'readiness' },
            });
            const readerDirectory = await auth.createToken(reader.id, undefined, {
                kind: 'account_directory', authority: 'present_user', signIn: 'new',
            });
            const readerSignIn = await db.accountSignIn.findFirstOrThrow({ where: { accountId: reader.id, kind: 'account_directory' } });
            const readerCredential = await send('POST', publisherCredentialPath, readerDirectory);
            expect(readerCredential.statusCode).toBe(200);
            const readerPublisher: string = readerCredential.json().token;
            const foreignPublisher = await auth.createToken(reader.id, {
                communityIndexPublisher: { issuerKind: 'cloud_account_service', issuerServerIdentityId: 'other-issuer',
                    scope: 'community_index:publish' },
            }, { kind: 'community_index_publisher', authority: 'account_automation', signIn: { existing: readerSignIn.id } });
            for (const route of routes) {
                expect((await engage(route)).statusCode, route.url).toBe(401);
                expect((await engage(route, readerDirectory)).statusCode, route.url).toBe(403);
                expect((await engage(route, foreignPublisher)).statusCode, route.url).toBe(401);
            }
            const record = async (route: typeof routes[number], token = readerPublisher, recorded = true) => {
                const response = await engage(route, token);
                expect(response.statusCode, `${route.method} ${route.url}`).toBe(200);
                expect(CommunityIndexAdoptionReceiptV1Schema.parse(response.json())).toEqual({ recorded });
            };
            await record({ method: 'POST', url: usePath });
            await record({ method: 'POST', url: usePath }, readerToken, false);
            await record({ method: 'POST', url: likePath, payload: { liked: true } });
            await record({ method: 'PUT', url: likePath }, readerToken, false);
            await record({ method: 'DELETE', url: likePath });
            await record({ method: 'PUT', url: likePath });
            await record({ method: 'POST', url: followPath, payload: { following: true } });
            await record({ method: 'PUT', url: followPath }, readerToken, false);
            await record({ method: 'DELETE', url: followPath });
            await record({ method: 'PUT', url: followPath });
            await record({ method: 'PUT', url: likePath }, readerTerminal, false);
            await record({ method: 'PUT', url: followPath }, readerTerminal, false);
            expect(await readEngagement(readerPublisher)).toEqual({ liked: true, following: true });
            expect(await readEngagement(readerToken)).toEqual({ liked: true, following: true });
            expect(await readEngagement(credential.json().token)).toEqual({ liked: false, following: false });
            const forgedLike = await app.inject({
                method: 'POST', url: likePath, headers: bearer(readerPublisher), payload: { liked: false, accountId: creator.id },
            });
            expect(forgedLike.statusCode).toBe(400);
            const following = await app.inject({ url: followingPath, headers: bearer(readerPublisher) });
            expect(following.statusCode).toBe(200);
            expect(CommunityIndexFollowingV1Schema.parse(following.json()).listings).toContainEqual(expect.objectContaining({
                itemId: 'weekly-review', version: '2.0.0',
                publisher: { name: 'Weekly author', accountId: creator.id },
            }));
            await db.accountSignIn.delete({ where: { id: readerSignIn.id } });
            for (const route of routes) expect((await engage(route, readerPublisher)).statusCode, route.url).toBe(401);
            const otherReader = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'plain' } });
            const otherReaderToken = await auth.createToken(otherReader.id, undefined, {
                kind: 'account', authority: 'present_user', signIn: { none: 'readiness' },
            });
            expect((await app.inject({ url: engagementPath, headers: bearer(otherReaderToken) })).json())
                .toEqual({ liked: false, following: false });
            const catalogAfterAdoption = await app.inject({ url: catalogPath, headers: beforeAdoption });
            expect(catalogAfterAdoption.statusCode).toBe(200);
            const discovery = catalogAfterAdoption.json();
            expect(discovery.items).toContainEqual({ summary: expect.objectContaining({
                itemId: 'weekly-review', version: '2.0.0',
                publisher: { name: 'Weekly author', accountId: creator.id },
                adoption: { uses: 1, likes: 1, followers: 1 },
            }) });
            expect((await send('PUT', `${path}/like`, otherReaderToken)).json()).toEqual({ recorded: true });
            const catalogWithOtherLike = await app.inject({
                url: catalogPath, headers: { 'if-none-match': catalogAfterAdoption.headers.etag! },
            });
            expect(catalogWithOtherLike.statusCode).toBe(200);
            expect(catalogWithOtherLike.json().items).toContainEqual({ summary: expect.objectContaining({
                itemId: 'weekly-review', adoption: { uses: 1, likes: 2, followers: 1 },
            }) });
            expect(await deleteAccountForErasure({ accountId: otherReader.id })).toMatchObject({ status: 'deleted' });
            const catalogAfterErasure = await app.inject({
                url: catalogPath, headers: { 'if-none-match': catalogWithOtherLike.headers.etag! },
            });
            expect(catalogAfterErasure.statusCode).toBe(200);
            expect(catalogAfterErasure.json().items).toContainEqual({ summary: expect.objectContaining({
                itemId: 'weekly-review', adoption: { uses: 1, likes: 1, followers: 1 },
            }) });

            const latest = await app.inject(`${path}/versions`);
            expect(latest.statusCode).toBe(200);
            expect(latest.json()).toMatchObject({ summary: { version: '2.0.0' }, payload: second });
            const exactUrl = `${path}/versions/1.0.0`;
            const exact = await app.inject(exactUrl);
            expect(exact.statusCode).toBe(200);
            expect(exact.json()).toMatchObject({ payload });
            expect(exact.headers['cache-control']).toContain('no-cache');
            const warmHeaders = { 'if-none-match': exact.headers.etag! };
            expect((await app.inject({ url: exactUrl, headers: warmHeaders })).statusCode).toBe(304);

            const readQueueChanges = () => db.accountChange.findMany({ where: { entityId: HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 },
                select: { accountId: true, cursor: true, hint: true } });
            const queueChangesBefore = await readQueueChanges();
            const report = await send('POST', `${path}/report`, undefined, { kind: 'abuse', details: 'Incorrect attribution' });
            expect(report.statusCode).toBe(201);
            const queueChanges = (await readQueueChanges()).filter(change =>
                !queueChangesBefore.some(before => before.accountId === change.accountId && before.cursor === change.cursor));
            expect(queueChanges.find(change => change.accountId === operator.id)?.hint)
                .toEqual(buildHomeGovernanceChangeHintV1('communityIndex'));
            expect(queueChanges.map(change => change.accountId)).not.toContain(reader.id);
            expect((await send('POST', `${path}/report`, undefined, { kind: 'abuse', details: 'Duplicate report' })).statusCode)
                .toBe(429);
            const notice = await db.artifact.findFirstOrThrow({ where: { accountId: operator.id,
                kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }),
            } });
            const openedHeader = openArtifactStoredContentBytes({ accountId: notice.accountId, artifactId: notice.id,
                field: 'header', mode: 'plain', content: notice.header, dataEncryptionKey: notice.dataEncryptionKey,
            });
            expect(openedHeader).not.toBeNull();
            const noticeHeader = readAccountNoticeArtifactHeaderV1(decodePlainArtifactStoredContent(Buffer.from(openedHeader!).toString('base64')));
            expect(noticeHeader).toMatchObject({
                source: { kind: 'host', topic: 'community_index_report' }, communityIndexReportId: report.json().id,
            });
            expect(JSON.stringify(noticeHeader)).not.toContain('Incorrect attribution');
            const readReportedListing = async () => {
                const response = await app.inject({ url: moderationReportsPath, headers: bearer(operatorToken) });
                expect(response.statusCode).toBe(200);
                return CommunityIndexReportsV1Schema.parse(response.json()).reports.find(row => row.id === report.json().id);
            };
            expect(await readReportedListing()).toMatchObject({ slug: 'weekly-review', title: 'Weekly review system', listingOperation: 'restrict' });
            const moderation = '/v1/community-index/operator/listings/weekly-review';
            expect((await send('POST', `${moderation}/restrict`, operatorToken, { reason: 'Attribution review' })).statusCode).toBe(200);
            const reportListingUrl = `${moderationReportsPath}?reportId=${encodeURIComponent(report.json().id)}&compareVersion=1.0.0`;
            expect((await app.inject(reportListingUrl)).statusCode).toBe(401);
            expect((await app.inject({ url: reportListingUrl, headers: bearer(readerToken) })).statusCode).toBe(403);
            const reportListing = await app.inject({ url: reportListingUrl, headers: bearer(operatorToken) });
            expect(reportListing.statusCode, reportListing.body).toBe(200);
            expect(reportListing.headers['cache-control']).toBe('no-store');
            expect(reportListing.json().listing).toMatchObject({
                status: 'restricted',
                preview: { summary: { version: '2.0.0' }, payload: second },
                comparison: { summary: { version: '1.0.0' }, payload },
                versions: [{ version: '2.0.0' }, { version: '1.0.0' }],
                history: { items: [expect.objectContaining({
                    action: 'community_index.listing.restricted',
                    summary: { slug: 'weekly-review', reason: 'Attribution review' },
                })] },
            });
            const restricted = await app.inject({ url: exactUrl, headers: { ...warmHeaders, origin: 'https://happier.dev' } });
            expect(restricted.statusCode).toBe(403);
            expect(restricted.json()).toEqual({ status: 'restricted', reason: 'Attribution review' });
            expect(restricted.headers['access-control-allow-origin']).toBe('*');
            const previewUrl = `${COMMUNITY_INDEX_PUBLISHER_PREVIEW_HTTP_PATH_V1}?slug=${listing.slug}`;
            expect((await app.inject(previewUrl)).statusCode).toBe(401);
            const foreignPreview = await app.inject({ url: previewUrl, headers: bearer(readerToken) });
            expect(foreignPreview.statusCode).toBe(404);
            expect(foreignPreview.json()).toEqual({ error: 'not_found' });
            for (const token of [creatorToken, credential.json().token]) {
                const preview = await app.inject({ url: previewUrl, headers: bearer(token) });
                expect(preview.statusCode, preview.body).toBe(200);
                expect(preview.headers['cache-control']).toBe('no-store');
                expect(preview.json()).toEqual({ listing: {
                    title: 'Weekly review system', summary: listing.summary, license: listing.license,
                    publisherByline: listing.publisherByline, status: 'restricted',
                } });
            }
            const third = { ...payload, version: '3.0.0' };
            const thirdVersion = { version: third.version, payload: third };
            const savedDuringRestriction = await send('POST', `${path}/versions`, credential.json().token, thirdVersion);
            expect(savedDuringRestriction.statusCode, savedDuringRestriction.body).toBe(201);
            expect(savedDuringRestriction.json()).toEqual({ slug: 'weekly-review', version: third.version, status: 'restricted' });
            expect((await app.inject(`${path}/versions/${third.version}`)).statusCode).toBe(403);
            const replayDuringRestriction = await send('POST', `${path}/versions`, credential.json().token, thirdVersion);
            expect(replayDuringRestriction.statusCode).toBe(201);
            expect(replayDuringRestriction.json()).toEqual(savedDuringRestriction.json());
            const catalogAfterRestriction = await app.inject({
                url: catalogPath, headers: { 'if-none-match': catalogAfterErasure.headers.etag! },
            });
            expect(catalogAfterRestriction.statusCode).toBe(200);
            expect(catalogAfterRestriction.json().items).not.toContainEqual(expect.objectContaining({
                summary: expect.objectContaining({ itemId: 'weekly-review' }),
            }));
            expect((await app.inject({ url: publisherListingsPath, headers: bearer(creatorToken) })).json().listings[0].restrictionReason)
                .toBe('Attribution review');
            expect(await readReportedListing()).toMatchObject({ kind: 'abuse', listingOperation: 'restore' });
            expect((await send('POST', `${moderation}/restore`, operatorToken, { reason: 'Confirmed' })).statusCode).toBe(200);
            expect(await readReportedListing()).toMatchObject({ listingOperation: 'restrict' });
            expect((await app.inject(exactUrl)).statusCode).toBe(200);
            const actionReport = await send('POST', `${path}/reports`, readerToken, { kind: 'abuse', details: 'Present-user report' });
            expect(actionReport.statusCode).toBe(201);
            const anonymousActionReport = await app.inject({ method: 'POST', url: `${path}/reports`, remoteAddress: '192.0.2.12',
                payload: { kind: 'abuse', details: 'Anonymous' } });
            expect(anonymousActionReport.statusCode).toBe(401);
            expect((await send('POST', `${moderation}/restrict`, operatorToken, { reason: 'Second review' })).statusCode).toBe(200);
            const outsiderAppeal = await send('POST', `${path}/appeal`, readerToken, { details: 'Outsider' });
            expect(outsiderAppeal.statusCode).toBe(404);
            expect(outsiderAppeal.json()).toEqual({ error: 'community_index_not_found' });
            expect((await send('POST', `${path}/appeal`, creatorToken, { details: 'Here is confirmation' })).statusCode).toBe(201);
            const scopedAppeal = await send('POST', `${path}/appeal`, credential.json().token, { details: 'Scoped publisher counter-notice' });
            expect(scopedAppeal.statusCode, scopedAppeal.body).toBe(201);

            const audit = await send('POST', '/v1/home/audit/list', operatorToken, {});
            expect(audit.statusCode).toBe(200);
            expect(audit.json().items).toEqual(expect.arrayContaining([
                expect.objectContaining({ action: 'community_index.listing.restricted',
                    summary: { slug: 'weekly-review', reason: 'Attribution review' } }),
                expect.objectContaining({ action: 'community_index.listing.restored',
                    summary: { slug: 'weekly-review', reason: 'Confirmed' } }),
            ]));

            const purged = await send('POST', `${moderation}/purge`, operatorToken, { version: '1.0.0', reason: 'Remove the first version' });
            expect(purged.statusCode, purged.body).toBe(200);
            const afterPurge = await app.inject({ url: reportListingUrl, headers: bearer(operatorToken) });
            expect(afterPurge.statusCode, afterPurge.body).toBe(200);
            expect(afterPurge.json().listing).toMatchObject({
                preview: { summary: { version: '3.0.0' }, payload: third },
                comparison: null,
                versions: [{ version: '3.0.0' }, { version: '2.0.0' }],
            });

            const withdrawn = await app.inject({ method: 'DELETE', url: path, headers: bearer(creatorToken) });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expect((await app.inject(`${path}/versions/3.0.0`)).statusCode).toBe(404);
            expect((await app.inject(reportListingUrl)).statusCode).toBe(401);
            for (const token of [readerToken, creatorToken]) {
                expect((await app.inject({ url: reportListingUrl, headers: bearer(token) })).statusCode).toBe(403);
            }
            const afterWithdrawal = await app.inject({ url: reportListingUrl, headers: bearer(operatorToken) });
            expect(afterWithdrawal.statusCode, afterWithdrawal.body).toBe(200);
            expect(afterWithdrawal.json().listing).toMatchObject({
                status: 'withdrawn', preview: { summary: { version: '3.0.0' }, payload: third }, comparison: null,
            });
        }, { authentication: 'real', bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
    });

    it('keeps Verified through a refused edit and answers a repeated publish only for the same terms', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const account = await db.account.create({ data: { publicKey: 'community-refused-edit', encryptionMode: 'plain' } });
        const token = await auth.createToken(account.id, undefined,
            { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
        const slug = 'refused-edit';
        const path = `/v1/community-index/listings/${slug}`;
        const listing = {
            slug, kind: 'designSystem', title: 'Calm design', summary: 'A calm style', markdownDescription: 'Calm.',
            galleryKeys: [], tags: ['calm'], cover: null, category: 'Brand sets', license: 'CC0-1.0', publisherByline: 'First name',
            version: '1.0.0', payload: { kind: 'designSystem', state: 'published', version: '1.0.0',
                contentBase64: Buffer.from(JSON.stringify({ v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1,
                    designMarkdown: 'Use calm colors.', tokenModes: [], provenance: [], specimens: [], assets: [] })).toString('base64') },
        };
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const send = (method: 'POST' | 'PATCH', url: string, payload: object) =>
                app.inject({ method, url, headers: bearer(token), payload });
            const publish = (changes: object = {}) => send('POST', '/v1/community-index/listings', { ...listing, ...changes });
            expect((await publish()).statusCode).toBe(201);
            expect((await publish()).statusCode).toBe(201);
            for (const changes of [{ license: 'MIT' }, { publisherByline: 'Second name' }]) {
                const refused = await publish(changes);
                expect(refused.statusCode).toBe(409);
                expect(refused.json()).toEqual({ error: 'slug_taken' });
            }

            await db.communityIndexListing.update({ where: { slug }, data: { verified: true } });
            const stored = () => db.communityIndexListing.findUniqueOrThrow({ where: { slug },
                select: { verified: true, publisherByline: true, license: true } });
            const refusedEdit = await send('PATCH', path, { publisherByline: 'Second name', expectedGalleryKeys: [], galleryKeys: ['a'.repeat(64)] });
            expect(refusedEdit.statusCode).toBe(400);
            expect(refusedEdit.json()).toEqual({ error: 'unknown_gallery_key' });
            expect(await stored()).toEqual({ verified: true, publisherByline: 'First name', license: 'CC0-1.0' });

            const expectPublicCategory = async (category: string) => {
                const catalog = await app.inject(catalogPath);
                expect(catalog.statusCode).toBe(200);
                expect(catalog.json().items).toContainEqual({ summary: expect.objectContaining({ itemId: slug, version: '1.0.0', category }) });
                const detail = await app.inject(path);
                expect(detail.statusCode).toBe(200);
                expect(detail.json().summary).toMatchObject({ version: '1.0.0', category });
            };
            await expectPublicCategory('Brand sets');
            // The accepted edit shows another name, which nobody reviewed yet.
            expect((await send('PATCH', path, { publisherByline: 'Second name', expectedGalleryKeys: [], galleryKeys: [], category: 'Design systems' })).statusCode).toBe(200);
            expect(await stored()).toEqual({ verified: false, publisherByline: 'Second name', license: 'CC0-1.0' });
            await expectPublicCategory('Design systems');
        }, { authentication: 'real' });
    });

    it('takes the reviewed mark back when purging the newest version puts an older one in its place', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const [creator, operator] = await Promise.all([
            db.account.create({ data: { publicKey: 'purge-mark-creator', encryptionMode: 'plain' } }),
            db.account.create({ data: { publicKey: 'purge-mark-operator', homeRole: 'owner', encryptionMode: 'plain' } }),
        ]);
        const [creatorToken, operatorToken] = await Promise.all([creator, operator].map(account =>
            auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' })));
        const slug = 'purge-mark-workflow';
        const listing = `/v1/community-index/listings/${slug}`;
        const revision = (version: string) => ({ version, payload: freezeRegistryWorkflowV1({ version,
            definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'release',
                document: { text: `Notes ${version}`, references: [], attachments: [] } }] } }) });
        await withAuthenticatedTestApp(registerCommunityIndexRoutes, async app => {
            const send = (url: string, payload: object, token = creatorToken) =>
                app.inject({ method: 'POST', url, headers: bearer(token), payload });
            expect((await send('/v1/community-index/listings', { slug, kind: 'workflow', title: 'Release notes', summary: 'Publish notes',
                markdownDescription: '', galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0-1.0',
                publisherByline: 'Release author', ...revision('1') })).statusCode).toBe(201);
            for (const version of ['2', '3']) expect((await send(`${listing}/versions`, revision(version))).statusCode).toBe(201);
            await db.communityIndexListing.update({ where: { slug }, data: { verified: true } });
            const shown = async () => {
                const { summary } = (await app.inject(listing)).json();
                return { version: summary.version, verification: summary.publisher.verification };
            };
            const purge = async (version: string) => {
                const purged = await send(`/v1/community-index/operator/listings/${slug}/purge`, { version, reason: `Remove version ${version}` }, operatorToken);
                expect(purged.statusCode, purged.body).toBe(200);
            };
            // The reviewed version is still the one people get.
            await purge('1');
            expect(await shown()).toEqual({ version: '3', verification: 'happier-reviewed' });
            // Nobody reviewed version 2 for this mark.
            await purge('3');
            expect(await shown()).toEqual({ version: '2', verification: undefined });
        }, { authentication: 'real' });
    });

    it('only stores exact portable Board bytes through native and Directory publication routes', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const account = await db.account.create({ data: { publicKey: 'community-wave2-publisher', encryptionMode: 'plain' } });
        const [native, directory] = await Promise.all([
            auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' }),
            auth.createToken(account.id, undefined, { kind: 'account_directory', authority: 'present_user', signIn: 'new' }),
        ]);
        const metadata = { title: 'Board', summary: '', markdownDescription: '', galleryKeys: [], tags: [], cover: null,
            category: null, license: 'CC0-1.0', publisherByline: 'Board publisher', version: '1.0.0' };
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const send = (method: 'POST', url: string, token: string, payload?: object) =>
                app.inject({ method, url, headers: bearer(token), payload });
            const credential = await send('POST', publisherCredentialPath, directory);
            expect(credential.statusCode).toBe(200);
            const publisher = credential.json().token;
            const board = WorkBoardV1Schema.parse({ id: 'public-board', name: 'Board', source: { picked: [] } });
            const frozen = freezeWorkBoardForStoreV1(board);
            if (!frozen) throw new Error('Expected a portable Board');
            const boardPayload = { kind: 'board', version: '1.0.0', artifactKind: frozen.header.kind, header: frozen.header, body: frozen.body };
            const malformed = await send('POST', '/v1/community-index/listings', native, {
                ...metadata, slug: 'cross-kind', kind: 'prompt', payload: { ...boardPayload, kind: 'prompt' },
            });
            expect(malformed.statusCode).toBe(400);
            expect(malformed.json()).toEqual({ error: 'invalid_payload' });
            expect((await send('POST', '/v1/community-index/listings', native, {
                ...metadata, slug: 'public-board', kind: 'board', payload: boardPayload,
            })).statusCode).toBe(201);
            const privateBoard = WorkBoardV1Schema.parse({ ...board, source: { picked: [], filter: {
                show: ['sessions'], startedBy: [], scope: 'all_accessible', attention: 'any', source: 'all',
                homeServerIds: [], audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
                machines: { include: [{ serverId: 'private-home', machineId: 'private-machine' }], exclude: [] },
            } } });
            const privateVersion = await send('POST', '/v1/community-index/listings/public-board/versions', publisher, {
                version: '2.0.0', payload: { ...boardPayload, version: '2.0.0', header: buildWorkBoardArtifactHeaderV1(privateBoard),
                    body: JSON.stringify(privateBoard) },
            });
            expect(privateVersion.statusCode).toBe(400);
            expect(privateVersion.json()).toEqual({ error: 'invalid_payload' });
            const shadowedSelector = `{"source":${JSON.stringify(privateBoard.source)},${boardPayload.body.slice(1)}`;
            const shadowedVersion = await send('POST', '/v1/community-index/listings/public-board/versions', publisher, {
                version: '2.0.0', payload: { ...boardPayload, version: '2.0.0', body: shadowedSelector },
            });
            expect(shadowedVersion.statusCode).toBe(400);
            expect(shadowedVersion.json()).toEqual({ error: 'invalid_payload' });
            expect((await app.inject('/v1/community-index/listings/public-board/versions/1.0.0')).json())
                .toMatchObject({ payload: boardPayload });
            expect((await app.inject('/v1/community-index/listings/public-board')).json()).toMatchObject({
                versions: [{ version: '1.0.0' }],
            });
        }, { authentication: 'real' });
    });

    it('admits report detail and a moderated write against the same publisher authority', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const [owner, admin, member] = await Promise.all([
            db.account.create({ data: { publicKey: 'report-authority-owner', homeRole: 'owner', encryptionMode: 'plain' } }),
            db.account.create({ data: { publicKey: 'report-authority-admin', homeRole: 'admin', encryptionMode: 'plain' } }),
            db.account.create({ data: { publicKey: 'report-authority-member', encryptionMode: 'plain' } }),
        ]);
        const [ownerToken, adminToken] = await Promise.all([owner, admin].map(account =>
            auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } })));
        async function createReport(publisherAccountId: string, slug: string) {
            const listing = await db.communityIndexListing.create({ data: {
                publisherAccountId, publisherByline: 'Publisher', slug, kind: 'designSystem', title: 'Review pending',
                summary: '', markdownDescription: '', galleryKeys: [], tags: [], license: 'CC0-1.0', status: 'live',
            } });
            return db.communityIndexReport.create({ data: { listingId: listing.id, kind: 'abuse', details: 'Incorrect attribution' } });
        }
        const [protectedReport, ordinaryReport] = await Promise.all([
            createReport(owner.id, 'reported-owner-listing'), createReport(member.id, 'reported-member-listing'),
        ]);
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const read = (reportId: string, token: string) => app.inject({
                url: `${moderationReportsPath}?reportId=${reportId}`, headers: bearer(token),
            });
            const dismiss = (reportId: string) => app.inject({ method: 'POST', url: `${moderationReportsPath}/${reportId}/dismiss`,
                headers: bearer(adminToken), payload: { reason: 'Reviewed for attribution' } });
            expect((await read(protectedReport.id, adminToken)).statusCode).toBe(403);
            expect((await dismiss(protectedReport.id)).statusCode).toBe(403);
            expect((await read(protectedReport.id, ownerToken)).statusCode).toBe(200);
            expect((await read(ordinaryReport.id, adminToken)).statusCode).toBe(200);
            expect((await dismiss(ordinaryReport.id)).statusCode).toBe(200);
            const audit = await app.inject({ method: 'POST', url: '/v1/home/audit/list', headers: bearer(ownerToken), payload: {} });
            const decisions = audit.json().items.filter((event: { action: string }) => event.action === 'community_index.report.dismissed');
            expect(decisions).toEqual([expect.objectContaining({ actor: expect.objectContaining({ accountId: admin.id }),
                summary: { slug: 'reported-member-listing', reportId: ordinaryReport.id, reason: 'Reviewed for attribution' } })]);
        }, { authentication: 'real' });
    });

    it('keeps moderation reports reviewable after legacy publisher deletion withdraws a listing', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const [publisher, operator] = await Promise.all([
            db.account.create({ data: { publicKey: 'community-withdrawal-publisher', encryptionMode: 'plain' } }),
            db.account.create({ data: { publicKey: 'community-withdrawal-operator', homeRole: 'owner', encryptionMode: 'plain' } }),
        ]);
        const [publisherToken, operatorToken] = await Promise.all([publisher, operator].map(account =>
            auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } })));
        const listing = await db.communityIndexListing.create({ data: {
            publisherAccountId: publisher.id, publisherByline: 'Publisher', slug: 'withdrawal-under-review', kind: 'designSystem',
            title: 'Review pending', summary: '', markdownDescription: '', galleryKeys: [], tags: [], license: 'CC0-1.0',
            status: 'restricted', restrictionReason: 'Attribution review',
        } });
        const report = await db.communityIndexReport.create({ data: {
            listingId: listing.id, kind: 'abuse', details: 'Incorrect attribution',
        } });
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const path = `/v1/community-index/listings/${listing.slug}`;
            expect((await app.inject(path)).statusCode).toBe(403);
            // An operator's open queue and preview follow what the publisher does to a reported listing.
            const queueChange = async () => (await db.accountChange.findFirst({
                where: { accountId: operator.id, entityId: HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 }, select: { cursor: true, hint: true },
            })) ?? null;
            const beforeRename = await queueChange();
            const rename = await app.inject({ method: 'PATCH', url: path, headers: bearer(publisherToken), payload: { title: 'Renamed in review' } });
            expect(rename.statusCode, rename.body).toBe(200);
            const afterRename = await queueChange();
            expect(afterRename?.hint).toEqual(buildHomeGovernanceChangeHintV1('communityIndex'));
            expect(afterRename?.cursor).not.toBe(beforeRename?.cursor);
            const withdraw = await app.inject({ method: 'DELETE', url: path, headers: bearer(publisherToken) });
            expect(withdraw.statusCode, withdraw.body).toBe(200);
            const afterWithdraw = await queueChange();
            expect(afterWithdraw?.cursor).not.toBe(afterRename?.cursor);
            // A repeated withdrawal changes nothing for the queue.
            expect((await app.inject({ method: 'DELETE', url: path, headers: bearer(publisherToken) })).statusCode).toBe(200);
            expect((await queueChange())?.cursor).toBe(afterWithdraw?.cursor);
            expect((await app.inject(path)).statusCode).toBe(404);
            const preview = await app.inject({ url: `${COMMUNITY_INDEX_PUBLISHER_PREVIEW_HTTP_PATH_V1}?slug=${listing.slug}`,
                headers: bearer(publisherToken) });
            expect(preview.statusCode, preview.body).toBe(200);
            expect(preview.json().listing.status).toBe('withdrawn');
            const queue = await app.inject({ url: moderationReportsPath, headers: bearer(operatorToken) });
            expect(CommunityIndexReportsV1Schema.parse(queue.json()).reports).toContainEqual(expect.objectContaining({
                id: report.id, slug: listing.slug, listingOperation: null,
            }));
            const dismissed = await app.inject({ method: 'POST', url: `${moderationReportsPath}/${report.id}/dismiss`,
                headers: bearer(operatorToken), payload: { reason: 'Reviewed after withdrawal' } });
            expect(dismissed.statusCode, dismissed.body).toBe(200);
            const afterDismiss = await queueChange();
            expect((await app.inject({ method: 'PATCH', url: path, headers: bearer(publisherToken), payload: { title: 'After the review' } })).statusCode).toBe(200);
            expect((await queueChange())?.cursor).toBe(afterDismiss?.cursor);
            const audit = await app.inject({ method: 'POST', url: '/v1/home/audit/list', headers: bearer(operatorToken), payload: {} });
            expect(audit.json().items).toContainEqual(expect.objectContaining({ action: 'community_index.report.dismissed',
                summary: { slug: listing.slug, reportId: report.id, reason: 'Reviewed after withdrawal' } }));
        }, { authentication: 'real' });
    });
});
