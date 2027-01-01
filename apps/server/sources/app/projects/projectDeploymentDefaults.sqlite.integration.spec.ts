import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, createActionExecutor,
    bindHomeDomainActionHttpRequestV1, ProjectDeploymentDefaultsSetInputV1Schema,
    ProjectDeploymentDefaultsOutputV1Schema, type ActionExecutorDeps } from '@happier-dev/protocol';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { hashPasswordMaterial } from '@/app/auth/password/passwordMaterialVerifier';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { db } from '@/storage/db';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { createProjectSourceInTx } from './sources/projectSourceService';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { readArtifactForCallerInTx } from '@/app/artifacts/artifactAccessService';
import { exerciseProjectDefaultsStorage } from './projectDeploymentDefaults.testkit';
import { setProjectDeploymentDefaultsInTx } from './projectDeploymentDefaultsService';

describe('shared Project deployment defaults real storage', () => {
    const serverId = `srv_${'a'.repeat(32)}`;
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-project-defaults-', initEncrypt: true,
        env: {
            HAPPIER_SERVER_IDENTITY_ID: serverId,
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '1',
        } }); }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it.each(['plain', 'e2ee'] as const)('admits the same %s defaults through real Team, Artifact mode and recipient keys', async mode => {
        await exerciseProjectDefaultsStorage(mode, serverId);
    });

    it.each(['team', 'account'] as const)('opens defaults and their Artifact through the %s Source share', async share => {
        const [owner, member] = await Promise.all(Array.from({ length: 2 }, () =>
            db.account.create({ data: { encryptionMode: 'plain', publicKey: createSignedAccountContentBinding().publicKey } })));
        await db.accountIdentity.create({ data: {
            accountId: member.id, provider: 'email', providerUserId: `${randomUUID()}@example.test`, profile: {},
        } });
        await db.accountPasswordCredential.create({ data: {
            accountId: member.id,
            credential: {
                v: 1,
                kind: 'password_verifier',
                kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: 'AAAAAAAAAAAAAAAAAAAAAA' },
                authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode('test password material')) },
            },
        } });
        const team = await db.team.create({ data: { name: 'Restricted defaults readers', authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
        } } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: member.id, role: 'member' },
        ] });
        if (share === 'account') await makeShareEligibleForTest(owner.id, member.id);
        const principal = share === 'team' ? { kind: 'team', teamId: team.id } : { kind: 'account', accountId: member.id };
        const headers = (id: string, methodId: string) => ({
            'x-test-user-id': id,
            'x-test-authentication-evidence': JSON.stringify([{ kind: 'home_method', methodId }]),
        });

        await withAuthenticatedTestApp(app => { projectSourceRoutes(app); artifactsRoutes(app); }, async app => {
            const ownerHeaders = headers(owner.id, 'key_challenge');
            const created = await app.inject({ method: 'POST', url: '/v1/projects/sources', headers: ownerHeaders,
                payload: { serverId, requestKey: randomUUID(), name: 'Shared defaults', audience: [{ principal, level: 'view' }] } });
            expect(created.statusCode, created.body).toBe(200);
            const { source } = created.json<{ source: { id: string; revision: number } }>();
            const opened = { projectSourceId: source.id, deploymentDefaults: { retainPreviousDeployments: 0 } };
            const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'project-deployment-defaults.v1', title: 'Project defaults' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(opened) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            const content = { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
            const defaultsUrl = `/v1/projects/${source.id}/deployment-defaults`;
            const saved = await app.inject({ method: 'PUT', url: defaultsUrl, headers: ownerHeaders, payload: {
                serverId, projectSourceId: source.id, expectedSourceRevision: source.revision, expectedRevision: 0, content,
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            expect(ProjectDeploymentDefaultsOutputV1Schema.parse(saved.json())).toMatchObject({ ok: true, revision: 1, content });
            expect(await db.artifactGrant.count({ where: { artifactId: content.contentArtifactId } })).toBe(0);

            for (const methodId of ['email_password', 'key_challenge']) {
                const memberHeaders = headers(member.id, methodId);
                const allowed = share === 'account' || methodId === 'key_challenge';
                const sourceRead = await app.inject({ method: 'GET', url: `/v1/projects/sources/${source.id}?serverId=${serverId}`, headers: memberHeaders });
                expect(sourceRead.statusCode, sourceRead.body).toBe(allowed ? 200 : 403);
                if (!allowed) {
                    expect(sourceRead.json()).toMatchObject({ ok: false, error: 'team_authentication_required', signInTeamId: team.id });
                }
                const defaults = await app.inject({ method: 'GET', url: `${defaultsUrl}?serverId=${serverId}`, headers: memberHeaders });
                const artifactRead = await app.inject({ method: 'GET', url: `/v1/artifacts/${content.contentArtifactId}`, headers: memberHeaders });
                expect({ defaults: [defaults.statusCode, defaults.json()], artifact: [artifactRead.statusCode, artifactRead.json()] })
                    .toMatchObject(allowed
                        ? { defaults: [200, { ok: true, content }], artifact: [200, { id: content.contentArtifactId }] }
                        : { defaults: [404, { ok: false, error: 'project_defaults_unavailable' }], artifact: [404, { error: 'Artifact not found' }] });
                if (allowed) {
                    ProjectDeploymentDefaultsOutputV1Schema.parse(defaults.json());
                    expect(ArtifactHttpReadV1Schema.parse(artifactRead.json()).body).toBeTruthy();
                }
            }
        });
    });

    it('shares one Source-admitted leaf under content CAS without rewriting configured Environments', async () => {
        const [owner, member, outsider] = await Promise.all(Array.from({ length: 3 }, () => db.account.create({ data: { encryptionMode: 'plain' } })));
        await makeShareEligibleForTest(owner.id, member.id);
        const created = await inTx(tx => createProjectSourceInTx(tx, owner.id, { serverId, requestKey: randomUUID(), name: 'Shared defaults',
            audience: [{ principal: { kind: 'account', accountId: member.id }, level: 'view' }],
            repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'acme/defaults', cloneUrl: 'https://github.com/acme/defaults.git' }, protocol: 'https' } }));
        if (!created.ok) throw new Error(created.error);
        const source = created.source;
        await withAuthenticatedTestApp(projectSourceRoutes, async app => {
            const url = `/v1/projects/${source.id}/deployment-defaults`;
            const headers = (id: string) => ({ 'x-test-user-id': id });
            const initial = await app.inject({ method: 'GET', url: `${url}?serverId=${serverId}`, headers: headers(owner.id) });
            expect(initial.statusCode, initial.body).toBe(200);
            expect(initial.json()).toMatchObject({ ok: true, projectSourceId: source.id, revision: 0, content: null });
            expect(ProjectDeploymentDefaultsOutputV1Schema.parse(initial.json()).ok).toBe(true);
            expect((await app.inject({ method: 'GET', url: `${url}?serverId=${serverId}&owner=forged`, headers: headers(owner.id) })).statusCode).toBe(400);
            const opened = { projectSourceId: source.id, deploymentDefaults: { retainPreviousDeployments: 0 } };
            const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'project-deployment-defaults.v1', title: 'Project defaults' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(opened) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            const content = { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}', installationId: randomUUID() } });
            const configured = await db.deploymentEnvironment.create({ data: { projectSourceId: source.id, createdByAccountId: owner.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machine.id, ...content } });
            const payload = { serverId, projectSourceId: source.id, expectedSourceRevision: source.revision, expectedRevision: 0, content };
            expect((await app.inject({ method: 'PUT', url: `/v1/projects/foreign/deployment-defaults`, headers: headers(owner.id), payload })).statusCode).toBe(400);
            expect((await app.inject({ method: 'PUT', url, headers: headers(owner.id), payload: { ...payload, expectedSourceRevision: source.revision + 1 } })).statusCode).toBe(409);
            const actionDeps = {
                // In-process HTTP replaces only the network; Action admission, binding, route and storage stay real.
                homeDomainAction: async ({ actionId, input }) => {
                    const bound = bindHomeDomainActionHttpRequestV1(actionId, input);
                    expect(bound.method).toBe('PUT');
                    const response = await app.inject({ method: 'PUT', url: bound.path, headers: headers(owner.id),
                        payload: ProjectDeploymentDefaultsSetInputV1Schema.parse(bound.body) });
                    return ProjectDeploymentDefaultsOutputV1Schema.parse(response.json());
                },
            } satisfies Partial<ActionExecutorDeps>;
            // This harness invokes only the defaults Home-domain Action. Other
            // executor ports are intentionally absent, not substituted internally.
            const executor = createActionExecutor(actionDeps as ActionExecutorDeps);
            const environmentWrites: unknown[] = [];
            const stop = observeSqliteRequests({ before: request => {
                if (request.model === 'DeploymentEnvironment' && !['findMany', 'findUnique', 'findFirst', 'count'].includes(request.action)) environmentWrites.push(request);
            } });
            try {
                // Somebody outside the Project who can already read the content is refused; the Project's own people need no share of their own.
                const surplus = { principalKind: 'account' as const, artifactId: artifact.artifact.id, accountId: outsider.id };
                await db.artifactGrant.create({ data: { ...surplus, accessLevel: 'view', createdByAccountId: owner.id } });
                expect((await app.inject({ method: 'PUT', url, headers: headers(owner.id), payload })).json()).toEqual({ ok: false, error: 'project_defaults_content_unavailable' });
                await db.artifactGrant.deleteMany({ where: surplus });
                const saved = await app.inject({ method: 'PUT', url, headers: headers(owner.id), payload });
                expect(saved.statusCode, saved.body).toBe(200);
                expect(saved.json()).toMatchObject({ ok: true, projectSourceId: source.id, revision: 1, content });
                expect(ProjectDeploymentDefaultsOutputV1Schema.parse(saved.json()).ok).toBe(true);
                expect(await inTx(tx => readArtifactForCallerInTx(tx, { actorAccountId: member.id, artifactId: artifact.artifact.id }))).toMatchObject({ ok: true });
                const reads: { model?: string; action: string; args: unknown }[] = [];
                const stopReads = observeSqliteRequests({ before: request => { reads.push(request); } });
                const memberRead = await app.inject({ method: 'GET', url: `${url}?serverId=${serverId}`, headers: headers(member.id) });
                stopReads();
                expect(memberRead.json()).toEqual(saved.json());
                // The settings row, then the same row as the reason this member may read the content.
                expect(reads.filter(read => read.model === 'ProjectDeploymentDefaults').map(read => read.action)).toEqual(['findUnique', 'findMany']);
                expect(reads.filter(read => read.model === 'Artifact')).toMatchObject([{ action: 'findFirst', args: { where: { id: artifact.artifact.id }, select: { body: false } } }]);
                expect((await app.inject({ method: 'GET', url: `${url}?serverId=${serverId}`, headers: headers(outsider.id) })).statusCode).toBe(404);
                expect((await app.inject({ method: 'GET', url: `${url}?serverId=srv_${'b'.repeat(32)}`, headers: headers(owner.id) })).statusCode).toBe(404);
                expect((await app.inject({ method: 'PUT', url, headers: headers(member.id), payload: { ...payload, expectedRevision: 1 } })).statusCode).toBe(403);
                expect((await app.inject({ method: 'PUT', url, headers: headers(owner.id), payload: { ...payload, projectSourceId: 'foreign' } })).statusCode).toBe(400);
                expect((await app.inject({ method: 'PUT', url, headers: headers(owner.id), payload: { ...payload, owner: owner.id } })).statusCode).toBe(400);
                expect((await app.inject({ method: 'PUT', url, headers: headers(owner.id), payload })).statusCode).toBe(409);
                expect((await app.inject({ method: 'PUT', url, headers: headers(owner.id), payload: { ...payload, expectedRevision: 1,
                    content: { ...content, contentBodyVersion: 2 } } })).statusCode).toBe(409);
                const changes = await db.accountChange.findMany({ where: { entityId: `projects:${source.id}:deploymentDefaults` }, orderBy: { accountId: 'asc' } });
                expect(changes.map(row => row.accountId).sort()).toEqual([owner.id, member.id].sort());
                expect(changes.map(row => row.hint)).toEqual(Array.from({ length: 2 }, () => ({ projectSourceId: source.id, key: 'deploymentDefaults', revision: 1 })));
                const cursors = changes.map(row => row.cursor);
                const equal = await executor.execute('projects.deploymentDefaults.set', { ...payload, expectedRevision: 1 },
                    { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId });
                expect(equal).toEqual({ ok: true, result: saved.json() });
                expect((await db.accountChange.findMany({ where: { entityId: `projects:${source.id}:deploymentDefaults` }, orderBy: { accountId: 'asc' } })).map(row => row.cursor)).toEqual(cursors);
                const clear = await app.inject({ method: 'PUT', url, headers: headers(owner.id), payload: { ...payload, expectedRevision: 1, content: null } });
                expect(clear.json()).toMatchObject({ ok: true, revision: 2, content: null });
                expect(environmentWrites).toEqual([]);
                expect(await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: configured.id } })).toEqual(configured);
            } finally { stop(); }
        });
    });

    it('publishes deployment defaults change hints in O(1) batched SQL statements across audience size', async () => {
        const measureAudienceWrite = async (audienceSize: number) => {
            const accounts = await Promise.all(Array.from({ length: audienceSize }, () =>
                db.account.create({ data: { encryptionMode: 'plain' } })));
            const [owner, ...members] = accounts;
            await makeShareEligibleForTest(owner.id, members[0]!.id);
            const team = await db.team.create({ data: { name: `Batched defaults team ${audienceSize}` } });
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                ...members.map(member => ({ teamId: team.id, accountId: member.id, role: 'member' as const })),
            ] });
            const created = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId,
                requestKey: randomUUID(),
                name: `Batched defaults ${audienceSize}`,
                owner: { kind: 'team', teamId: team.id },
                // Duplicate one member via an explicit share so deduplication is exercised on the same audience.
                audience: [{ principal: { kind: 'account', accountId: members[0]!.id }, level: 'view' }],
                repository: {
                    provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: 'acme/batched-defaults', cloneUrl: 'https://github.com/acme/batched-defaults.git' },
                    protocol: 'https',
                },
            }));
            if (!created.ok) throw new Error(created.error);
            const makeArtifact = async () => {
                const artifact = await createArtifact({
                    actorUserId: owner.id,
                    artifactId: randomUUID(),
                    header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'project-deployment-defaults.v1', title: 'Defaults' })),
                    body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify({ projectSourceId: created.source.id, deploymentDefaults: { retainPreviousDeployments: 0 } }) })),
                    dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                });
                if (!artifact.ok) throw new Error(artifact.error);
                await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.artifact.id, teamId: team.id, accessLevel: 'view', createdByAccountId: owner.id } });
                return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
            };
            const firstContent = await makeArtifact();
            const secondContent = await makeArtifact();
            const entityId = `projects:${created.source.id}:deploymentDefaults`;
            const accountIds = accounts.map(account => account.id).sort();
            const initialCursors = new Map((await db.account.findMany({ where: { id: { in: accountIds } }, select: { id: true, seq: true } }))
                .map(row => [row.id, row.seq]));

            const runMeasuredSet = async (expectedRevision: number, content: typeof firstContent) => {
                let statements = 0;
                const stop = observeSqliteRequests({
                    before: () => { statements += 1; },
                });
                const startedAt = performance.now();
                try {
                    const saved = await inTx(tx => setProjectDeploymentDefaultsInTx(tx, owner.id, {
                        serverId,
                        projectSourceId: created.source.id,
                        expectedSourceRevision: created.source.revision,
                        expectedRevision,
                        content,
                    }), { isolationLevel: 'Serializable' });
                    return { saved, statements, elapsedMs: performance.now() - startedAt };
                } finally { stop(); }
            };

            const first = await runMeasuredSet(0, firstContent);
            expect(first.saved).toMatchObject({ ok: true, revision: 1, content: firstContent });
            const firstChanges = await db.accountChange.findMany({ where: { entityId }, orderBy: { accountId: 'asc' } });
            expect(firstChanges.map(row => row.accountId)).toEqual(accountIds);
            expect(firstChanges.map(row => row.hint)).toEqual(accountIds.map(() => ({
                projectSourceId: created.source.id, key: 'deploymentDefaults', revision: 1,
            })));
            for (const row of firstChanges) {
                expect(row.cursor).toBe((initialCursors.get(row.accountId) ?? 0) + 1);
            }

            const second = await runMeasuredSet(1, secondContent);
            expect(second.saved).toMatchObject({ ok: true, revision: 2, content: secondContent });
            const secondChanges = await db.accountChange.findMany({ where: { entityId }, orderBy: { accountId: 'asc' } });
            expect(secondChanges.map(row => row.accountId)).toEqual(accountIds);
            expect(secondChanges.map(row => row.hint)).toEqual(accountIds.map(() => ({
                projectSourceId: created.source.id, key: 'deploymentDefaults', revision: 2,
            })));
            for (const row of secondChanges) {
                expect(row.cursor).toBe((initialCursors.get(row.accountId) ?? 0) + 2);
            }
            return { first, second };
        };

        const small = await measureAudienceWrite(2);
        const large = await measureAudienceWrite(20);
        expect(large.first.statements - small.first.statements).toBe(0);
        expect(large.second.statements - small.second.statements).toBe(0);
    });
});
