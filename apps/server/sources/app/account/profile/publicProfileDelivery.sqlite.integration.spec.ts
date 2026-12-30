import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerPublicProfileReadRoutes, publicProfileRepresentationEtag } from '@/app/api/routes/account/registerPublicProfileReadRoutes';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { loadSharp } from '@/storage/blob/sharpRuntime';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { changeUsernameInTx } from '@/app/social/usernameUpdate';
import { accountAvatarObjectPrefix } from './accountAvatar';
import { DEFAULT_PUBLIC_PROFILE_POLICY_V1 } from '@happier-dev/protocol/account/publicProfile';
import { DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, PublicProfileOwnerReadV1Schema, PublicProfilePublishBodyV1Schema,
    PublicProfileReadResultV1Schema } from '@happier-dev/protocol/account/publicProfilePublication';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import { COMMUNITY_INDEX_HTTP_PATH_V1, CommunityIndexListingReadV1Schema, freezeRegistryWorkflowV1,
    communityIndexCatalogUrlV1, communityIndexListingUrlV1, readCommunityStoreListingPageSlugV1 } from '@happier-dev/protocol/registries';
import { registerAccountPublicProfileRoutes } from '@/app/api/routes/account/registerAccountPublicProfileRoutes';
import { registerCommunityIndexRoutes } from '@/app/api/routes/communityIndex/registerCommunityIndexRoutes';
import { readPublicProfileForAccount } from './publicProfileRead';
import * as svgRenderer from './render/publicProfileSvg';
import * as htmlRenderer from './render/publicProfileHtml';
import * as pngRenderer from './render/publicProfileOg';
import * as heroRenderer from './render/publicProfileHero';
import { publicProfileServerDependencies } from './publicProfileDependencies';
import { registerSupporterRoutes } from '@/app/billing/registerSupporterRoutes';

describe('anonymous public-profile delivery', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-profile-delivery-', initFiles: true, env: {
        HAPPIER_PUBLIC_SERVER_URL: 'https://profiles.example/prefix', HAPPIER_PUBLIC_PROFILE_REPORT_URL: 'mailto:operator@example.test',
    } }); }, 120_000);
    afterAll(async () => { await harness?.close(); });
    afterEach(async () => { vi.restoreAllMocks(); harness.restoreEnv(); await db.account.deleteMany(); });

    it('restores a hidden bio into the current edition without replacing a second device’s link', async () => {
        const account = await db.account.create({ data: { publicKey: 'restore-bio-owner', username: 'restore_bio' } });
        const policy = { ...DEFAULT_PUBLIC_PROFILE_POLICY_V1,
            fields: { ...DEFAULT_PUBLIC_PROFILE_POLICY_V1.fields, bio: true, links: true } };
        const candidate = PublicProfilePublishBodyV1Schema.parse({ policy, metadata: { bio: 'Former public bio' }, projectSelections: [],
            query: normalizeUsageQuery({ population: 'public_eligible_personal', period: { startMs: 1000, endMs: 2000 }, timeZoneOffsetMinutes: 0 }),
            snapshot: { v: 1, computedAtMs: 2000, period: { startMs: 1000, endMs: 2000, timeZoneOffsetMinutes: 0 },
                coverage: { status: 'unknown', method: 'unknown' }, fieldCoverage: {}, facts: {} },
            appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, layout: { v: 1, items: [] } });
        await withAuthenticatedTestApp(app => { registerAccountPublicProfileRoutes(app); registerPublicProfileReadRoutes(app); }, async app => {
            const headers = { 'x-test-user-id': account.id };
            const path = '/v1/account/public-profile';
            const update = (payload: Record<string, unknown>) => app.inject({ method: 'PUT', url: path + '/policy', headers, payload });
            const read = async () => {
                const result = PublicProfileReadResultV1Schema.parse((await app.inject('/v1/public/profiles/restore_bio')).json());
                if (result.kind !== 'published') throw new Error('Expected published profile');
                return result.view.metadata;
            };
            expect((await app.inject({ method: 'POST', url: path + '/publish', headers, payload: candidate })).json().kind).toBe('updated');
            const prior = (await read()).bio;
            expect(prior).toBe('Former public bio');
            expect((await update({ policy: { fields: { bio: false } } })).json().kind).toBe('updated');
            expect(await read()).not.toHaveProperty('bio');
            const link = { label: 'B’s new link', url: 'https://link.test' };
            expect((await update({ metadata: { links: [link] } })).json().kind).toBe('updated');
            const restored = await update({ policy: { fields: { bio: true } }, restoreMetadata: { bio: prior } });
            expect(restored.statusCode).toBe(200);
            expect(await read()).toMatchObject({ bio: prior, links: [link] });
            expect((await update({ metadata: { bio: 'B’s newer bio', links: [link] } })).json().kind).toBe('updated');
            expect((await update({ policy: { fields: { bio: true } }, restoreMetadata: { bio: prior } })).json().kind).toBe('updated');
            expect(await read()).toMatchObject({ bio: 'B’s newer bio', links: [link] });
        });
    });

    it('preserves independent policy edits from two devices', async () => {
        const account = await db.account.create({ data: {
            publicKey: 'profile-policy-owner', username: 'policy_owner', name: 'Profile Owner',
        } });
        const candidate = PublicProfilePublishBodyV1Schema.parse({ policy: DEFAULT_PUBLIC_PROFILE_POLICY_V1,
            metadata: {}, projectSelections: [],
            query: normalizeUsageQuery({ population: 'public_eligible_personal', period: { startMs: 1000, endMs: 2000 }, timeZoneOffsetMinutes: 0 }),
            snapshot: { v: 1, computedAtMs: 2000, period: { startMs: 1000, endMs: 2000, timeZoneOffsetMinutes: 0 },
                coverage: { status: 'unknown', method: 'unknown' }, fieldCoverage: {}, facts: { tokens: 10, activeDays: 2 } },
            appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, layout: { v: 1, items: [] } });
        await withAuthenticatedTestApp(app => { registerAccountPublicProfileRoutes(app); registerPublicProfileReadRoutes(app); }, async app => {
            const ownerPath = '/v1/account/public-profile';
            const device = () => {
                const headers = { 'x-test-user-id': account.id };
                return {
                    read: async () => PublicProfileOwnerReadV1Schema.parse((await app.inject({ url: ownerPath, headers })).json()),
                    update: (policy: unknown) => app.inject({ method: 'PUT', url: ownerPath + '/policy', headers, payload: { policy } }),
                };
            };
            const a = device();
            const b = device();
            const publish = (policy: unknown) => app.inject({ method: 'POST', url: ownerPath + '/publish',
                headers: { 'x-test-user-id': account.id }, payload: { ...candidate, policy } });
            const readPublic = async () => {
                const result = PublicProfileReadResultV1Schema.parse((await app.inject('/v1/public/profiles/policy_owner')).json());
                if (result.kind !== 'published') throw new Error('Expected published profile');
                return result.view;
            };
            expect((await publish({ fields: { name: true } })).statusCode).toBe(400);
            expect((await publish(candidate.policy)).json()).toMatchObject({ kind: 'updated' });
            const copyA = await a.read();
            const copyB = await b.read();
            if (copyA.kind !== 'ready' || copyB.kind !== 'ready') throw new Error('Expected two copies of the profile');
            const policyA = copyA.record.policy!;
            const policyB = copyB.record.policy!;
            expect((await readPublic()).identity.name).toBe('Profile Owner');

            const hidden = await a.update({ fields: { name: !policyA.fields.name } });
            expect(hidden.statusCode).toBe(200);
            expect(hidden.json()).toMatchObject({ kind: 'updated' });
            expect((await readPublic()).identity).not.toHaveProperty('name');

            for (const change of [{ fields: { avatar: !policyB.fields.avatar } }, { indexable: !policyB.indexable }]) {
                const response = await b.update(change);
                expect(response.statusCode).toBe(200);
                expect(response.json()).toMatchObject({ kind: 'updated' });
                expect((await readPublic()).identity).not.toHaveProperty('name');
            }

            const simultaneous = await Promise.all([a.update({ fields: { tokens: !policyA.fields.tokens } }),
                b.update({ fields: { activeDays: !policyB.fields.activeDays } })]);
            for (const response of simultaneous) {
                expect(response.statusCode).toBe(200);
                expect(response.json()).toMatchObject({ kind: 'updated' });
            }
            expect((await b.update({ fields: { unrecognizedField: true } })).statusCode).toBe(400);

            const undo = await a.update({ fields: { name: policyA.fields.name } });
            expect(undo.json()).toMatchObject({ kind: 'updated', record: { policy: { indexable: true,
                fields: { name: true, avatar: false, tokens: false, activeDays: false } } } });
            const view = await readPublic();
            expect(view.indexable).toBe(true);
            expect(view.identity).toMatchObject({ name: 'Profile Owner' });
            expect(view.identity).not.toHaveProperty('avatarUrl');

            // A client sending complete policies still sets every choice.
            const fullHide = { ...policyA, fields: { ...policyA.fields, name: false } };
            expect((await a.update(fullHide)).json()).toMatchObject({ kind: 'updated' });
            expect((await readPublic()).identity).not.toHaveProperty('name');
            const olderApp = await b.update(policyB);
            expect(olderApp.json()).toMatchObject({ kind: 'updated', record: { policy: policyB } });
            expect((await readPublic()).identity.name).toBe('Profile Owner');
        });
    });

    it('serves the selected Account photo or planet in JSON and cold HTML, including while paused', async () => {
        const account = await db.account.create({ data: { publicKey: 'profile-selected-avatar', username: 'avatar_choice' } });
        const avatarPath = `${accountAvatarObjectPrefix(account.id)}photo.png`;
        await db.account.update({ where: { id: account.id }, data: { avatar: { path: avatarPath, width: 96, height: 96, thumbhash: '' } } });
        const avatarUrl = `https://profiles.example/prefix/files/${avatarPath}`;
        const policy = structuredClone(DEFAULT_PUBLIC_PROFILE_POLICY_V1);
        const candidate = PublicProfilePublishBodyV1Schema.parse({ policy, metadata: { avatar: { kind: 'account' } }, projectSelections: [],
            query: normalizeUsageQuery({ population: 'public_eligible_personal', period: { startMs: 1000, endMs: 2000 }, timeZoneOffsetMinutes: 0 }),
            snapshot: { v: 1, computedAtMs: 2000, period: { startMs: 1000, endMs: 2000, timeZoneOffsetMinutes: 0 },
                coverage: { status: 'unknown', method: 'unknown' }, fieldCoverage: {}, facts: {} },
            appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, layout: { v: 1, items: [] } });
        await withAuthenticatedTestApp(app => { registerAccountPublicProfileRoutes(app); registerPublicProfileReadRoutes(app); }, async app => {
            const headers = { 'x-test-user-id': account.id };
            const publish = () => app.inject({ method: 'POST', url: '/v1/account/public-profile/publish', headers, payload: candidate });
            expect((await publish()).json().kind).toBe('updated');
            const read = async () => PublicProfileReadResultV1Schema.parse((await app.inject('/v1/public/profiles/avatar_choice')).json());
            const html = () => app.inject('/@avatar_choice');
            const published = await read();
            expect(published).toMatchObject({ kind: 'published', view: { identity: { avatarUrl } } });
            const assertPhoto = async () => {
                const page = await html();
                expect(page.statusCode).toBe(200);
                expect(page.body.includes(`src="${avatarUrl}"`), 'the Account photo is painted in the cold page').toBe(true);
                expect(page.headers['content-security-policy']).toContain(`img-src 'self' data: ${new URL(avatarUrl).origin};`);
            };
            await assertPhoto();
            expect((await app.inject({ method: 'POST', url: '/v1/account/public-profile/pause', headers, payload: {} })).json().kind).toBe('updated');
            expect(await read()).toMatchObject({ kind: 'paused', identity: { avatarUrl } });
            await assertPhoto();

            candidate.metadata.avatar = { kind: 'planet' };
            expect((await publish()).json().kind).toBe('updated');
            const assertPlanet = async () => {
                const profile = await read();
                const identity = profile.kind === 'published' ? profile.view.identity : profile.kind === 'paused' ? profile.identity : null;
                expect(identity).toMatchObject({ avatar: { kind: 'planet' } });
                expect(identity).not.toHaveProperty('avatar.reason');
                expect(identity).not.toHaveProperty('avatarUrl');
                const page = await html();
                expect(page.body.includes('public-profile-avatar')).toBe(true);
                expect(page.body.includes(avatarUrl)).toBe(false);
                expect(page.headers['content-security-policy']).toContain("img-src 'self' data:;");
            };
            await assertPlanet();
            expect((await app.inject({ method: 'POST', url: '/v1/account/public-profile/pause', headers, payload: {} })).json().kind).toBe('updated');
            await assertPlanet();

            candidate.metadata.avatar = { kind: 'account' };
            candidate.policy.fields.avatar = false;
            expect((await publish()).json().kind).toBe('updated');
            const hidden = await read();
            expect(hidden.kind).toBe('published');
            if (hidden.kind !== 'published') throw new Error('expected published profile');
            expect(hidden.view.identity).not.toHaveProperty('avatar');
            expect(hidden.view.identity).not.toHaveProperty('avatarUrl');
            expect((await html()).body.includes('public-profile-avatar')).toBe(false);
        });
    });

    it('lets a verified contributor show and hide their public ring without a paid grant', async () => {
        const account = await db.account.create({ data: { publicKey: 'public-profile-contributor-owner', username: 'contributor_owner' } });
        const candidate = PublicProfilePublishBodyV1Schema.parse({ policy: DEFAULT_PUBLIC_PROFILE_POLICY_V1, metadata: {}, projectSelections: [],
            query: normalizeUsageQuery({ population: 'public_eligible_personal', period: { startMs: 1000, endMs: 2000 }, timeZoneOffsetMinutes: 0 }),
            snapshot: { v: 1, computedAtMs: 2000, period: { startMs: 1000, endMs: 2000, timeZoneOffsetMinutes: 0 },
                coverage: { status: 'unknown', method: 'unknown' }, fieldCoverage: {}, facts: {} },
            appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, layout: { v: 1, items: [] } });
        await withAuthenticatedTestApp(app => {
            registerAccountPublicProfileRoutes(app);
            registerPublicProfileReadRoutes(app);
            registerSupporterRoutes(app, { billingConfigured: false });
        }, async app => {
            const headers = { 'x-test-user-id': account.id };
            const ring = (visible: boolean) => app.inject({ method: 'PUT', url: '/v1/account/supporter/ring', headers, payload: { visible } });
            expect((await ring(true)).statusCode).toBe(409);
            await db.contributorRecord.create({ data: { accountId: account.id, number: 125 } });
            expect((await app.inject({ method: 'POST', url: '/v1/account/public-profile/publish', headers, payload: candidate }))
                .json().kind).toBe('updated');
            expect((await ring(true)).json()).toEqual({ visible: true });
            const read = () => app.inject('/v1/public/profiles/contributor_owner');
            expect((await read()).json().view.identity.supporter).toEqual({ contributor: true });
            const page = await app.inject('/@contributor_owner');
            expect(page.body).toContain('public-profile-supporter-ring');
            expect(page.body).toContain('Contributor');
            expect((await ring(false)).json()).toEqual({ visible: false });
            expect((await read()).json().view.identity).not.toHaveProperty('supporter');
        });
    });

    it('renders current supporter consent and withdraws the badge and tenure without republishing', async () => {
        const account = await db.account.create({ data: { publicKey: 'public-profile-supporter-owner', username: 'supporter_owner', supporterRing: true } });
        const grant = await db.supporterRecord.create({ data: { accountId: account.id, code: 'profile-supporter-code', number: 123,
            grantedAt: new Date('2024-01-02T00:00:00Z') } });
        vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 10, 27));
        const candidate = PublicProfilePublishBodyV1Schema.parse({ policy: DEFAULT_PUBLIC_PROFILE_POLICY_V1, metadata: {}, projectSelections: [],
            query: normalizeUsageQuery({ population: 'public_eligible_personal', period: { startMs: 1000, endMs: 2000 }, timeZoneOffsetMinutes: 0 }),
            snapshot: { v: 1, computedAtMs: 2000, period: { startMs: 1000, endMs: 2000, timeZoneOffsetMinutes: 0 },
                coverage: { status: 'unknown', method: 'unknown' }, fieldCoverage: {}, facts: {} },
            appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, layout: { v: 1, items: [] } });
        await withAuthenticatedTestApp(app => {
            registerAccountPublicProfileRoutes(app);
            registerPublicProfileReadRoutes(app);
            registerSupporterRoutes(app, { billingConfigured: false });
        }, async app => {
            const headers = { 'x-test-user-id': account.id };
            const ring = (includePublicProfile?: boolean) => app.inject({ method: 'PUT', url: '/v1/account/supporter/ring',
                headers, payload: { visible: true, ...(includePublicProfile ? { includePublicProfile } : {}) } });
            expect((await ring()).json()).toEqual({ visible: true });
            expect((await ring(true)).json()).toEqual({ visible: true, hasPublishedPublicProfile: false });
            const publication = await app.inject({ method: 'POST', url: '/v1/account/public-profile/publish', headers, payload: candidate });
            expect(publication.json().kind).toBe('updated');
            const page = await app.inject('/@supporter_owner');
            expect(page.body.includes('Supporter since 2024'), 'the cold page includes one-time tenure').toBe(true);
            expect(page.body.includes('public-profile-supporter-ring'), 'the cold page renders an avatar ring').toBe(true);
            expect((await ring(true)).json()).toEqual({ visible: true, hasPublishedPublicProfile: true });
            expect((await app.inject('/@supporter_owner/card.svg')).body).toContain('Supporter');
            const json = () => app.inject('/v1/public/profiles/supporter_owner');
            const visible = await json();
            expect(visible.json().view.identity.supporter).toEqual({ sinceYear: 2024 });

            const hidden = structuredClone(candidate.policy);
            hidden.fields.supporter = false;
            const optedOut = await app.inject({ method: 'PUT', url: '/v1/account/public-profile/policy', headers, payload: { policy: hidden } });
            expect(optedOut.json().kind).toBe('updated');
            expect((await json()).json().view.identity).not.toHaveProperty('supporter');
            expect((await app.inject('/@supporter_owner')).body).not.toContain('public-profile-supporter-ring');

            const { supporter: _supporter, ...legacyFields } = candidate.policy.fields;
            await db.accountPublicProfile.update({ where: { accountId: account.id }, data: {
                policyJson: JSON.stringify({ ...candidate.policy, fields: legacyFields }),
            } });
            expect((await json()).json().view.identity).not.toHaveProperty('supporter');

            const restored = await app.inject({ method: 'PUT', url: '/v1/account/public-profile/policy', headers, payload: { policy: candidate.policy } });
            expect(restored.json().kind).toBe('updated');
            await db.account.update({ where: { id: account.id }, data: { supporterRing: false } });
            expect((await json()).json().view.identity).not.toHaveProperty('supporter');
            await db.account.update({ where: { id: account.id }, data: { supporterRing: true } });
            expect((await json()).json().view.identity).toHaveProperty('supporter');

            await db.supporterRecord.update({ where: { id: grant.id }, data: {
                recurringActive: true, recurringSince: new Date('2026-04-12T13:45:00Z'),
            } });
            const recurring = await json();
            expect(recurring.json().view.identity.supporter).toEqual({ sinceYear: 2024,
                recurring: { sinceMonthMs: Date.UTC(2026, 3, 1), months: 7 } });
            expect((await app.inject('/@supporter_owner')).body.includes('Supporting for 7 months · since April 2026'),
                'the cold page includes recurring tenure').toBe(true);
            vi.mocked(Date.now).mockReturnValue(Date.UTC(2026, 11, 27));
            const aged = await app.inject({ url: '/v1/public/profiles/supporter_owner', headers: { 'if-none-match': String(recurring.headers.etag) } });
            expect(aged.statusCode).toBe(200);
            expect(aged.json().view.identity.supporter.recurring.months).toBe(8);

            await db.supporterRecord.update({ where: { id: grant.id }, data: { revokedAt: new Date() } });
            const refunded = await app.inject({ url: '/v1/public/profiles/supporter_owner', headers: { 'if-none-match': String(aged.headers.etag) } });
            expect(refunded.statusCode).toBe(200);
            expect(refunded.headers.etag).not.toBe(aged.headers.etag);
            expect(refunded.json().view.identity).not.toHaveProperty('supporter');
            expect((await app.inject('/@supporter_owner')).body).not.toContain('public-profile-supporter-ring');

            await db.supporterRecord.update({ where: { id: grant.id }, data: { revokedAt: null } });
            const paused = await app.inject({ method: 'POST', url: '/v1/account/public-profile/pause', headers, payload: {} });
            expect(paused.json()).toMatchObject({ kind: 'updated', record: { state: 'paused' } });
            expect((await json()).json()).toMatchObject({ kind: 'paused' });
            expect((await json()).json().identity).not.toHaveProperty('supporter');
            expect((await ring(true)).json()).toEqual({ visible: true, hasPublishedPublicProfile: false });
        });
    });

    it('publishes through the actual feature-admitted HTTP owner and revalidates every output after hide and withdrawal', async () => {
        const account = await db.account.create({ data: { publicKey: 'public-profile-delivery-owner', username: 'delivery_owner', name: 'Delivery Owner' } });
        const candidate = PublicProfilePublishBodyV1Schema.parse({ policy: DEFAULT_PUBLIC_PROFILE_POLICY_V1, metadata: {}, projectSelections: [],
            query: normalizeUsageQuery({ population: 'public_eligible_personal', period: { startMs: 1000, endMs: 2000 }, timeZoneOffsetMinutes: 0 }),
            snapshot: { v: 1, computedAtMs: 2000, period: { startMs: 1000, endMs: 2000, timeZoneOffsetMinutes: 0 },
                coverage: { status: 'partial', method: 'runtime' }, fieldCoverage: {}, facts: { tokens: 987654321, activeDays: 2 } },
            appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1,
            layout: { v: 1, items: [{ kind: 'widget', id: 'token-figure', size: 'medium', frameStyle: 'plain',
                presentation: { kind: 'declarative', document: { version: 1, root: { kind: 'metric', label: 'Tokens',
                    data: { kind: 'value', value: { kind: 'public_profile' } }, value: { path: ['snapshot', 'facts', 'tokens'], type: 'number' } } } } }] } });
        await withAuthenticatedTestApp(app => { registerAccountPublicProfileRoutes(app); registerPublicProfileReadRoutes(app); }, async app => {
            const headers = { 'x-test-user-id': account.id };
            const published = await app.inject({ method: 'POST', url: '/v1/account/public-profile/publish', headers, payload: candidate });
            expect(published.statusCode).toBe(200);
            expect(published.json()).toMatchObject({ kind: 'updated', record: { state: 'published' } });
            await inTx(async tx => {
                await tx.accountPublicProfile.update({ where: { accountId: account.id }, data: { state: 'paused' } });
                const profile = await readPublicProfileForAccount(account.id, process.env, publicProfileServerDependencies, tx);
                expect(profile.kind).toBe('paused');
                await tx.accountPublicProfile.update({ where: { accountId: account.id }, data: { state: 'published' } });
            });
            const paths = ['/v1/public/profiles/delivery_owner', '/@delivery_owner', '/@delivery_owner/badge/tokens.svg',
                '/@delivery_owner/card.svg', '/@delivery_owner/card.png?theme=dark', '/@delivery_owner/og.png?v=old',
                '/@delivery_owner/background?theme=light&viewport=phone&density=1'];
            // Count actual paint and database boundary work; all implementations remain real.
            const paints = [vi.spyOn(svgRenderer, 'renderPublicProfileSvg'), vi.spyOn(htmlRenderer, 'renderPublicProfileHtml'),
                vi.spyOn(pngRenderer, 'renderPublicProfileCardPng'), vi.spyOn(pngRenderer, 'renderPublicProfileOg'),
                vi.spyOn(heroRenderer, 'renderPublicProfileHeroImage')];
            const snapshots = vi.spyOn(publicProfileServerDependencies, 'readPublicationContext');
            const validators = new Map<string, string>();
            for (const url of paths) {
                snapshots.mockClear();
                const response = await app.inject({ method: 'GET', url });
                expect(response.statusCode, url).toBe(200);
                expect(snapshots.mock.calls.length, `admission reads for ${url}`).toBe(1);
                expect(typeof response.headers.etag, url).toBe('string');
                const etag = String(response.headers.etag);
                validators.set(url, etag);
                if (!url.startsWith('/v1/')) {
                    expect(paints.reduce((count, paint) => count + paint.mock.calls.length, 0), `initial paints for ${url}`).toBeGreaterThan(0);
                }
                paints.forEach(paint => paint.mockClear());
                snapshots.mockClear();
                const unchanged = await app.inject({ method: 'GET', url, headers: { 'if-none-match': etag } });
                expect(unchanged.statusCode, url).toBe(304);
                expect(unchanged.body).toBe('');
                expect(paints.reduce((count, paint) => count + paint.mock.calls.length, 0), `paints for ${url}`).toBe(0);
                expect(snapshots.mock.calls.length, `publication snapshots for ${url}`).toBe(1);
                if (!url.startsWith('/v1/')) {
                    // GET comparison is weak even when an intermediary sends the strong form in a list.
                    expect((await app.inject({ method: 'GET', url, headers: { 'if-none-match': `"other", ${etag.replace(/^W\//, '')}` } })).statusCode).toBe(304);
                    // Previously issued byte validators safely miss after the rendering-validator transition.
                    const oldBytes = publicProfileRepresentationEtag(response.rawPayload);
                    expect((await app.inject({ method: 'GET', url, headers: { 'if-none-match': oldBytes } })).statusCode).toBe(200);
                }
                paints.forEach(paint => paint.mockClear());
            }
            // The page says how long ago it synced, so its validator follows that age; the JSON does not.
            const later = Date.now() + 2 * 86_400_000;
            vi.spyOn(Date, 'now').mockReturnValue(later);
            const agedPage = await app.inject({ method: 'GET', url: '/@delivery_owner', headers: { 'if-none-match': validators.get('/@delivery_owner')! } });
            expect(agedPage.statusCode).toBe(200);
            expect(agedPage.headers.etag).not.toBe(validators.get('/@delivery_owner'));
            expect((await app.inject({ method: 'GET', url: '/@delivery_owner', headers: { 'if-none-match': String(agedPage.headers.etag) } })).statusCode).toBe(304);
            expect((await app.inject({ method: 'GET', url: '/v1/public/profiles/delivery_owner',
                headers: { 'if-none-match': validators.get('/v1/public/profiles/delivery_owner')! } })).statusCode).toBe(304);
            vi.mocked(Date.now).mockRestore();
            const otherTheme = await app.inject({ method: 'GET', url: '/@delivery_owner/card.svg?theme=dark',
                headers: { 'if-none-match': validators.get('/@delivery_owner/card.svg')! } });
            expect(otherTheme.statusCode).toBe(200);
            expect(otherTheme.headers.etag).not.toBe(validators.get('/@delivery_owner/card.svg'));
            const otherDensity = await app.inject({ method: 'GET', url: '/@delivery_owner/background?theme=light&viewport=phone&density=2',
                headers: { 'if-none-match': validators.get('/@delivery_owner/background?theme=light&viewport=phone&density=1')! } });
            expect(otherDensity.statusCode).toBe(200);
            expect(otherDensity.headers.etag).not.toBe(validators.get('/@delivery_owner/background?theme=light&viewport=phone&density=1'));
            const hidden = structuredClone(candidate.policy);
            hidden.fields.tokens = false;
            const applied = await app.inject({ method: 'PUT', url: '/v1/account/public-profile/policy', headers, payload: { policy: hidden } });
            expect(applied.json().kind).toBe('updated');
            for (const url of paths) {
                const response = await app.inject({ method: 'GET', url, headers: { 'if-none-match': validators.get(url)! } });
                expect(response.statusCode, url).toBe(200);
                expect(response.headers.etag, url).not.toBe(validators.get(url));
                if (url.startsWith('/v1/')) {
                    const current = PublicProfileReadResultV1Schema.parse(response.json());
                    expect(current.kind).toBe('published');
                    if (current.kind === 'published') expect(current.view.snapshot.facts.tokens).toBeUndefined();
                }
                expect(response.body, url).not.toContain('987654321');
            }
            const withdrawn = await app.inject({ method: 'DELETE', url: '/v1/account/public-profile', headers });
            expect(withdrawn.json()).toEqual({ kind: 'updated', record: null });
            for (const url of paths) {
                const response = await app.inject({ method: 'GET', url, headers: { 'if-none-match': validators.get(url)! } });
                expect(response.statusCode, url).toBe(url === '/@delivery_owner' || url.startsWith('/v1/') || url.includes('/background?') ? 404 : 200);
                expect(response.headers.etag, url).toBeUndefined();
            }
            await inTx(tx => changeUsernameInTx(tx, account.id, { kind: 'manual_set', username: 'previous_owner' }, process.env),
                { isolationLevel: 'Serializable' });
            const replacement = await db.account.create({ data: { publicKey: 'public-profile-replacement-owner',
                username: 'delivery_owner', name: 'Replacement Owner' } });
            const replacementCandidate = structuredClone(candidate);
            replacementCandidate.snapshot.facts.tokens = 123;
            expect((await app.inject({ method: 'POST', url: '/v1/account/public-profile/publish',
                headers: { 'x-test-user-id': replacement.id }, payload: replacementCandidate })).json().kind).toBe('updated');
            for (const url of paths) {
                const response = await app.inject({ method: 'GET', url, headers: { 'if-none-match': validators.get(url)! } });
                expect(response.statusCode, url).toBe(200);
                expect(response.headers.etag, url).not.toBe(validators.get(url));
                expect(response.body, url).not.toContain('987654321');
                const current = await app.inject({ method: 'GET', url });
                expect(response.rawPayload, url).toEqual(current.rawPayload);
                if (url.startsWith('/v1/')) expect(response.json()).toMatchObject({ kind: 'published', view: {
                    identity: { name: 'Replacement Owner' }, snapshot: { facts: { tokens: 123 } },
                } });
            }
        });
    });

    it('serves a cold anonymous HTML unavailable state without an optional UI mount', async () => {
        await withAuthenticatedTestApp(app => registerPublicProfileReadRoutes(app), async app => {
            const response = await app.inject({ method: 'GET', url: '/@missing_profile', headers: { 'if-none-match': '*' } });
            expect(response.statusCode).toBe(404);
            expect(response.headers['content-type']).toContain('text/html');
            expect(response.body).toContain('Profile unavailable');
            expect(response.body).toContain('profiles.example');
            expect(response.body).not.toContain('https://profiles.example/prefix');
            expect(response.headers.etag).toBeUndefined();
        });
    });

    it('serves indistinguishable unavailable embed canvases and a strict Shields envelope for unknown or hidden metrics', async () => {
        await withAuthenticatedTestApp(app => registerPublicProfileReadRoutes(app), async app => {
            for (const path of ['/badge/tokens.svg', '/badge/unknown.svg', '/card.svg']) {
                const response = await app.inject({ method: 'GET', url: `/@missing_profile${path}`, headers: { 'if-none-match': '*' } });
                expect(response.statusCode).toBe(200);
                expect(response.headers['content-type']).toContain('image/svg+xml');
                expect(response.body).toContain('Profile unavailable');
                expect(response.headers.etag).toBeUndefined();
                expect(response.headers['x-robots-tag']).toContain('noindex');
            }
            const shield = await app.inject({ method: 'GET', url: '/@missing_profile/badge/tokens.json' });
            expect(shield.statusCode).toBe(200);
            expect(shield.json()).toEqual({ schemaVersion: 1, label: 'Happier', message: 'Profile unavailable', color: '5C5C5C', isError: true });
            for (const [path, width, height] of [['/card.png?theme=dark', 495, 195], ['/og.png?v=old', 1200, 630]] as const) {
                const image = await app.inject({ method: 'GET', url: `/@missing_profile${path}`, headers: { 'if-none-match': '*' } });
                expect(image.statusCode, path).toBe(200);
                expect(image.headers['content-type']).toContain('image/png');
                expect(image.rawPayload.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
                expect(await (await loadSharp())(image.rawPayload).metadata()).toMatchObject({ width, height });
                expect(image.headers.etag).toBeUndefined();
            }
        });
    });

    it('keeps a missing publication background unavailable before considering an old image validator', async () => {
        await withAuthenticatedTestApp(app => registerPublicProfileReadRoutes(app), async app => {
            const response = await app.inject({ method: 'GET', url: '/@missing_profile/background', headers: { 'if-none-match': '*' } });
            expect(response.statusCode).toBe(404);
            expect(response.json()).toEqual({ kind: 'unavailable' });
            expect(response.headers.etag).toBeUndefined();
        });
    });

    it.each(['cloud', 'custom'] as const)('delivers live published Store listings on a %s profile', async home => {
        harness.resetEnv({
            HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true',
            HAPPIER_CANONICAL_SERVER_URL: home === 'cloud' ? HAPPIER_CLOUD_ORIGIN : 'https://custom-index.example',
        });
        const listingSlug = home === 'cloud' ? 'triage-bot' : 'custom-triage-bot';
        const account = await db.account.create({ data: { publicKey: 'public-profile-store-owner', username: 'store_owner' } });
        await db.communityIndexListing.create({
            data: {
                slug: `hidden-draft-${home}`,
                kind: 'workflow',
                publisherAccountId: account.id,
                publisherByline: '@store_owner',
                title: 'Restricted Listing',
                summary: 'Should not appear',
                markdownDescription: 'Hidden',
                galleryKeys: [],
                tags: [],
                license: 'MIT',
                status: 'restricted',
            },
        });
        const storeWidget = {
            kind: 'widget',
            id: 'store-items',
            title: 'Published in Store',
            size: 'wide',
            frameStyle: 'card',
            presentation: { kind: 'store_published', widgetId: 'store_published', inputs: {} },
        };
        const candidate = PublicProfilePublishBodyV1Schema.parse({
            policy: DEFAULT_PUBLIC_PROFILE_POLICY_V1,
            metadata: {},
            projectSelections: [],
            query: normalizeUsageQuery({ population: 'public_eligible_personal', period: { startMs: 1000, endMs: 2000 }, timeZoneOffsetMinutes: 0 }),
            snapshot: {
                v: 1,
                computedAtMs: 2000,
                period: { startMs: 1000, endMs: 2000, timeZoneOffsetMinutes: 0 },
                coverage: { status: 'unknown', method: 'unknown' },
                fieldCoverage: {},
                facts: {},
            },
            appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1,
            layout: {
                v: 1,
                // One page has the widget on its own, the other inside a group.
                items: [home === 'cloud' ? storeWidget : {
                    kind: 'group', id: 'store-group', width: 'full', frameStyle: 'card', dividers: 'none', children: [storeWidget],
                }, {
                    kind: 'widget',
                    id: 'activity',
                    title: 'Account Activity',
                    size: 'wide',
                    frameStyle: 'card',
                    presentation: { kind: 'usage', widgetId: 'usage_period_summary', inputs: {} },
                }],
            },
        });
        await withAuthenticatedTestApp(app => {
            registerAccountPublicProfileRoutes(app);
            registerPublicProfileReadRoutes(app);
            registerCommunityIndexRoutes(app);
        }, async app => {
            const headers = { 'x-test-user-id': account.id };
            const payload = freezeRegistryWorkflowV1({ version: '1', definition: { version: 1, inputs: [], defaults: {}, blocks: [{
                kind: 'wait', id: 'triage', document: { text: 'Triage the report', references: [], attachments: [] },
            }] }, automations: [] });
            expect(payload).not.toBeNull();
            const coverBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4sKABAARkAgEV0Nz7AAAAAElFTkSuQmCC', 'base64');
            const cover = { key: createHash('sha256').update(coverBytes).digest('hex'), mediaType: 'image/png', contentBase64: coverBytes.toString('base64') };
            const listing = await app.inject({ method: 'POST', url: `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings`, headers, payload: {
                slug: listingSlug, kind: 'workflow', version: '1', title: 'Triage Bot Workflow', summary: 'Triages open session questions.',
                publisherByline: '@store_owner', markdownDescription: 'Detailed description', galleryKeys: [cover.key], tags: [],
                cover: cover.key, galleryMedia: [cover], category: null, license: 'MIT', payload,
            } });
            expect(listing.statusCode, listing.body).toBe(201);
            const fan = await db.account.create({ data: { publicKey: `public-profile-store-fan-${home}` } });
            const liked = await app.inject({ method: 'PUT', url: `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings/${listingSlug}/like`,
                headers: { 'x-test-user-id': fan.id } });
            expect(liked.statusCode, liked.body).toBe(200);
            const pub = await app.inject({ method: 'POST', url: '/v1/account/public-profile/publish', headers, payload: candidate });
            expect(pub.json().kind).toBe('updated');
            const page = await app.inject('/@store_owner');
            expect(page.statusCode).toBe(200);
            expect(page.body).toContain('Triage Bot Workflow');
            expect(page.body).toContain('Triages open session questions.');
            // The Store's card: its selected cover from this Home, its byline and the index's adoption counts.
            const coverSrc = page.body.match(/<img src="([^"]+)"[^>]*alt=""[^>]*loading="lazy"/)?.[1];
            const coverPath = `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings/${listingSlug}/assets/${cover.key}`;
            const pageUrl = page.body.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
            expect(coverSrc).toBe(new URL(coverPath.slice(1), new URL('./', pageUrl!)).toString());
            const coverRead = await app.inject(coverPath);
            expect(coverRead.statusCode).toBe(200);
            expect(coverRead.rawPayload.equals(coverBytes)).toBe(true);
            expect(page.body).toContain('@store_owner · Workflow');
            expect(page.body).toContain('0 uses');
            expect(page.body).toContain('1 like');
            // The owner's preview reads the same cards through the owner read.
            const owner = PublicProfileOwnerReadV1Schema.parse((await app.inject({ url: '/v1/account/public-profile', headers })).json());
            expect(owner.storePublished).toEqual([expect.objectContaining({
                slug: listingSlug, title: 'Triage Bot Workflow', byline: '@store_owner', uses: 0, likes: 1, coverUrl: coverSrc,
            })]);
            const listingHref = page.body.match(/href="([^"]+)"[^>]*>Triage Bot Workflow<\/a>/)?.[1];
            if (home === 'cloud') {
                expect(listingHref).toBe('https://happier.dev/store#page-community-triage-bot');
                const slug = readCommunityStoreListingPageSlugV1(new URL(listingHref!).hash);
                expect(slug).toBe('triage-bot');
                const exactUrl = new URL(communityIndexListingUrlV1(communityIndexCatalogUrlV1(HAPPIER_CLOUD_ORIGIN), slug!));
                const exact = await app.inject(exactUrl.pathname);
                expect(exact.statusCode).toBe(200);
                expect(CommunityIndexListingReadV1Schema.parse(exact.json()).summary).toMatchObject({
                    itemId: 'triage-bot', title: 'Triage Bot Workflow', version: '1',
                });
            } else {
                expect(listingHref).toBeUndefined();
            }
            expect(page.body).not.toContain('Restricted Listing');
            const etag1 = String(page.headers.etag);
            expect(etag1.length).toBeGreaterThan(0);

            const unchanged = await app.inject({ method: 'GET', url: '/@store_owner', headers: { 'if-none-match': etag1 } });
            expect(unchanged.statusCode).toBe(304);

            process.env.HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED = 'false';
            expect((await app.inject(coverPath)).statusCode).toBe(404);
            const disabled = await app.inject({ method: 'GET', url: '/@store_owner', headers: { 'if-none-match': etag1 } });
            expect(disabled.statusCode).toBe(200);
            expect(disabled.body).not.toContain('Triage Bot Workflow');
            expect(disabled.body).not.toContain(coverSrc);
            expect(disabled.body).toContain('Account Activity');
            const disabledOwner = PublicProfileOwnerReadV1Schema.parse(
                (await app.inject({ url: '/v1/account/public-profile', headers })).json(),
            );
            expect(disabledOwner.storePublished).toEqual([]);

            process.env.HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED = 'true';
            const restored = await app.inject({ method: 'GET', url: '/@store_owner',
                headers: { 'if-none-match': String(disabled.headers.etag) } });
            expect(restored.statusCode).toBe(200);
            expect(restored.body).toContain('Triage Bot Workflow');
            expect(restored.body).toContain(coverSrc);
            expect(restored.body).toContain('Account Activity');
            expect(restored.body).not.toContain('Restricted Listing');
            expect((await app.inject(coverPath)).statusCode).toBe(200);

            await db.communityIndexListing.update({
                where: { slug: listingSlug },
                data: { title: 'Triage Bot Workflow v2' },
            });
            const updated = await app.inject({ method: 'GET', url: '/@store_owner', headers: { 'if-none-match': etag1 } });
            expect(updated.statusCode).toBe(200);
            expect(updated.headers.etag).not.toBe(etag1);
            expect(updated.body).toContain('Triage Bot Workflow v2');
            const etag2 = String(updated.headers.etag);

            const unchangedAfterUpdate = await app.inject({ method: 'GET', url: '/@store_owner', headers: { 'if-none-match': etag2 } });
            expect(unchangedAfterUpdate.statusCode).toBe(304);

            await db.communityIndexListing.update({
                where: { slug: listingSlug },
                data: { status: 'restricted' },
            });
            const restricted = await app.inject({ method: 'GET', url: '/@store_owner', headers: { 'if-none-match': etag2 } });
            expect(restricted.statusCode).toBe(200);
            expect(restricted.headers.etag).not.toBe(etag2);
            expect(restricted.body).not.toContain('Triage Bot Workflow v2');
        });
    });
});
