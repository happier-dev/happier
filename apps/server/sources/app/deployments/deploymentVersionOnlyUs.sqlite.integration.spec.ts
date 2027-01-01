import { randomUUID } from 'node:crypto';
import { createReleasedTokenGenerator } from '../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDeploymentVersions } from '../../../../../packages/analytics/src/versions';
import { DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { repository } from './hostedDeploymentTargetRead.testFixture';

const serverId = `srv_${'c'.repeat(32)}`;
const origin = 'https://visitors.example.test';
const key = 'signup-page';

describe('Only Us through the Home', () => {
    let sqlite: LightSqliteHarness;
    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: 'deployment-version-', initEncrypt: true, initAuth: true, sqliteConnectionLimit: 1,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    }, 180_000);
    afterAll(async () => { if (sqlite) await sqlite.close(); });

    it('exchanges Nora’s link once and answers only while she has Project access', async () => {
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain', name: 'Owner on Home' } });
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const nora = await db.account.create({ data: { encryptionMode: 'plain', name: 'Nora' } });
            const team = await db.team.create({ data: { name: 'Visitors Team' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: nora.id, role: 'member' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, requestKey: randomUUID(), name: 'Visitors', audience: [], repository,
                owner: { kind: 'team', teamId: team.id },
            }));
            if (!source.ok) throw new Error('Expected a Project Source');
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.source.id, createdByAccountId: owner.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                contentHeaderVersion: 0, contentBodyVersion: 0,
            } });
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
            const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
                kind: DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, header: new Uint8Array(), body: new Uint8Array(),
                dataEncryptionKey: new Uint8Array() } });
            const reference = { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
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
            const base = `/v1/deployments/environments/${environment.id}/versions`;
            const token = (id: string) => createAccountTokenForTests(id, { kind: 'account', authority: 'present_user' });
            const bearer = (value: string) => ({ authorization: `Bearer ${value}` });
            const issue = (value: string, url = `${origin}/signup#section`) => app.inject({
                method: 'POST', url: `${base}/only-us/open`, headers: bearer(value), payload: { url },
            });
            const noraToken = await token(nora.id);
            expect.soft((await issue(noraToken)).statusCode).toBe(403);
            const serving = {
                versions: [{ id: 'a', value: { kind: 'text', text: 'Sign up' } }, { id: 'b', value: { kind: 'text', text: 'Join now' } }],
                originalVersionId: 'a', rules: [{ id: 'team-rule', kind: 'team', off: false, versionId: 'b' }],
                allowedOrigins: [origin],
            };
            const save = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                serverId, environmentId: environment.id, key, expectedRevision: null, serving, originDomains: [{ origin, domainId }],
            });
            if (save.method !== 'POST' || !save.body || typeof save.body !== 'object') {
                throw new Error('Expected a JSON POST for the version save');
            }
            const saved = await app.inject({ method: save.method, url: save.path, headers: bearer(await token(owner.id)), payload: save.body });
            expect(saved.statusCode, saved.body).toBe(200);
            const second = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.source.id, createdByAccountId: owner.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                contentHeaderVersion: 0, contentBodyVersion: 0,
            } });
            await db.deploymentVersion.create({ data: {
                environmentId: second.id, key, createdByAccountId: owner.id, serving: { ...serving, test: null },
            } });
            const explanation = await app.inject({
                method: 'POST', url: `${base}/explanation`, headers: bearer(await token(owner.id)),
                payload: { serverId, key, path: '/signup', team: true },
            });
            expect(explanation.statusCode, explanation.body).toBe(200);
            expect(explanation.json()).toMatchObject({ versionId: 'b', reason: 'team' });
            const opened = await issue(noraToken);
            expect(opened.statusCode, opened.body).toBe(200);
            expect((await issue(await token(outsider.id))).statusCode).toBe(403);
            const seed = process.env.HANDY_MASTER_SECRET;
            if (!seed) throw new Error('test_auth_seed_unavailable');
            const signInBefore03 = await (await createReleasedTokenGenerator({ service: 'handy', seed })).new({ user: nora.id });
            expect((await issue(signInBefore03)).statusCode).toBe(403);
            expect((await issue(noraToken, 'https://other.example.test/signup')).statusCode).toBe(403);
            const address = new URL(opened.json().url);
            expect(address.search).toBe('');
            expect(address.origin).toBe(origin);
            const code = new URLSearchParams(address.hash.slice(1)).get('happier-only-us');
            expect(code).toEqual(expect.any(String));
            const exchange = (environmentId = environment.id, requestOrigin = origin) => app.inject({
                method: 'POST', url: `/v1/deployments/environments/${environmentId}/versions/only-us/exchange`,
                headers: { origin: requestOrigin, 'content-type': 'text/plain' }, payload: JSON.stringify({ code }),
            });
            expect((await exchange(second.id)).statusCode).toBe(403);
            expect((await exchange(environment.id, 'https://other.example.test')).statusCode).toBe(403);
            const browserStorage = new Map<string, string>();
            const browser = {
                location: { href: address.href },
                history: { state: null, replaceState: (_state: unknown, _unused: string, href: string) => { browser.location.href = href; } },
                localStorage: {
                    getItem: (id: string) => browserStorage.get(id) ?? null,
                    setItem: (id: string, value: string) => { browserStorage.set(id, value); },
                    removeItem: (id: string) => { browserStorage.delete(id); },
                },
            };
            const fetchFromBrowser: typeof fetch = async (target, init) => {
                const url = new URL(String(target));
                expect(url.origin).toBe('https://home.example.test');
                expect(url.hash).toBe('');
                expect(init?.credentials).toBe('omit');
                const response = await app.inject({
                    method: 'POST', url: url.pathname, headers: { origin, 'content-type': 'text/plain' },
                    payload: String(init?.body),
                });
                return new Response(response.body, { status: response.statusCode });
            };
            vi.stubGlobal('window', browser);
            try {
                const options = { endpoint: `https://home.example.test${base}/answer`, fetch: fetchFromBrowser };
                const visit = { path: '/signup', consent: 'refused' as const };
                const first = createDeploymentVersions(options);
                expect(new URL(browser.location.href).hash).toBe('#section');
                const result = await first.load({ ...visit, consent: 'allowed' });
                expect(result).toEqual({ versions: [{ key, revision: 1, versionId: 'b', value: { kind: 'text', text: 'Join now' } }] });
                expect((await createDeploymentVersions(options).load(visit))?.versions[0].versionId).toBe('b');
                expect((await exchange()).statusCode).toBe(403);
                const proof = [...browserStorage.values()][0];
                expect(Buffer.from(proof, 'base64').toString('latin1')).not.toContain(nora.id);
                const answer = (teamProof?: string, environmentId = environment.id) => app.inject({
                    method: 'POST', url: `/v1/deployments/environments/${environmentId}/versions/answer`, headers: { origin },
                    payload: { path: '/signup', consent: 'refused', ...(teamProof ? { teamProof } : {}) },
                });
                expect((await answer()).json().versions[0].versionId).toBe('a');
                expect((await answer(proof, second.id)).json().versions[0].versionId).toBe('a');
                await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: nora.id } });
                expect((await createDeploymentVersions(options).load(visit))?.versions[0].versionId).toBe('a');
                expect((await answer(proof)).json().visitorId).toBeUndefined();
                browser.location.href = address.href;
                expect((await createDeploymentVersions(options).load(visit))?.versions[0].versionId).toBe('a');
            } finally {
                vi.unstubAllGlobals();
            }
        }, { authentication: 'real' });
    }, 60_000);
});
