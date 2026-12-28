import { teamResourceGrantFixture } from '@/testkit/resourceGrant.testkit';
import { randomUUID } from 'node:crypto';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListSelectionV1';
import { DeploymentEnvironmentListResultV1Schema } from '@happier-dev/protocol';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { MachineDeploymentReferencesPageV1Schema, readMachineDeploymentReferencesV1 } from '@happier-dev/protocol/machines/machineReferenceCensusV1';
import { createDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import nacl from 'tweetnacl';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent,
    sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { runArtifactRecipientKeyPreparationV1 } from '@happier-dev/protocol/artifacts/artifactRecipientKeyPreparationV1';
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { artifactKeyFields, createEncryptionFixtureAccount } from './deploymentAccountRecipient.testkit';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createProjectSourceInTx, updateProjectSourceInTx, resolveProjectSourceAudiencesInTx,
    resolveProjectSourceAudienceInTx } from '@/app/projects/sources/projectSourceService';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { listDeploymentEnvironmentsInTx } from './deploymentReadService';
import { listDeploymentDomainsInTx } from './deploymentDomainService';
import { listDeploymentDataPageInTx, listDeploymentDomainPageInTx } from './deploymentAccountPageReadService';
import { sealDeploymentReadCursor } from './deploymentReadCursor';
import { readActionOutputDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { linkDeploymentTargetInTx } from './deploymentTargetLinkService';
import { readArtifactHeadersForCallerInTx, resolveArtifactAccessInTx, readArtifactRecipientCensusInTx,
    commitArtifactRecipientKeyEnvelopesInTx, setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';

describe('deployment detail admission cost', () => {
    const serverId = `srv_${'d'.repeat(32)}`;
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-deployment-read-', initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId } });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('continues past a full unreadable Machine reference page without disclosing hidden Environment ids', async () => {
        const [reader, otherOwner] = await Promise.all([0, 1].map(() => db.account.create({ data: { encryptionMode: 'plain' } })));
        const [visibleSource, hiddenSource] = await Promise.all([reader, otherOwner].map(owner => inTx(tx =>
            createProjectSourceInTx(tx, owner.id, { serverId, requestKey: randomUUID(), name: 'Machine references' }))));
        if (!visibleSource.ok || !hiddenSource.ok) throw new Error('Could not create Sources');
        const [machine, peer] = await Promise.all(['Reference', 'Other'].map(host => db.machine.create({ data: {
            id: randomUUID(), accountId: reader.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host, platform: 'linux', happyCliVersion: 'test',
                homeDir: '/tmp', happyHomeDir: '/tmp/happier' }),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } })));
        const base = { protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            contentHeaderVersion: 1, contentBodyVersion: 1 };
        const hiddenIdPrefix = `a-private-${hiddenSource.source.id}-`;
        // Retained custody can outlive the reader's access to its Source.
        await db.deploymentEnvironment.createMany({ data: Array.from({ length: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 }, (_, index) => ({
            ...base, id: `${hiddenIdPrefix}${String(index).padStart(4, '0')}`,
            projectSourceId: hiddenSource.source.id, createdByAccountId: otherOwner.id,
            controllerMachineId: machine.id, deletedAt: new Date(),
        })) });
        const visible = await db.deploymentEnvironment.create({ data: { ...base, id: `z-visible-${visibleSource.source.id}`,
            projectSourceId: visibleSource.source.id, createdByAccountId: reader.id, controllerMachineId: peer.id } });
        const target = await db.deploymentTargetLink.create({ data: { environmentId: visible.id,
            role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
            machineId: peer.id, createdByAccountId: reader.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
        const domainId = randomUUID();
        await db.deploymentDomain.create({ data: { id: domainId, environmentId: visible.id, targetLinkId: target.id,
            state: 'removing', createdByAccountId: reader.id, contentHeaderVersion: 1, contentBodyVersion: 1,
            capturedPlacements: [{ desired: false, listener: 'privateOrigin',
                installationPublicKey: privacyKit.encodeBase64(new Uint8Array(32)),
                placement: { serverId, accountId: reader.id, environmentId: visible.id, targetLinkId: target.id, domainId,
                    machineId: machine.id, installationId: machine.installationId!, nativeServer: 'private',
                    actionOperationId: randomUUID(), requestId: randomUUID() },
                content: { contentArtifactId: randomUUID(), contentHeaderVersion: 1, contentBodyVersion: 1 } }],
        } });

        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const read = (input: { homeId: string; machineId: string; cursor?: string }) => app.inject({ method: 'GET',
                url: `/v1/deployments/machine-references?${new URLSearchParams(input)}`,
                headers: { 'x-test-user-id': reader.id } });
            const readPage = async (input: Parameters<typeof read>[0]) => {
                const response = await read(input);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.body).not.toContain(hiddenIdPrefix);
                expect(response.body).not.toContain(hiddenSource.source.id);
                return MachineDeploymentReferencesPageV1Schema.parse(response.json());
            };
            const selection = { homeId: serverId, machineId: machine.id };
            const first = await readPage(selection);
            expect(first).toMatchObject({ coverage: 'partial', references: [], nextCursor: expect.any(String) });
            const cursor = first.nextCursor!;
            const envelope = JSON.parse(cursor);
            expect(envelope).toEqual({ t: 'sealed_v1', c: expect.any(String) });
            expect(Buffer.from(privacyKit.decodeBase64(envelope.c)).toString('utf8')).not.toContain(hiddenIdPrefix);
            const wrongMachine = await read({ ...selection, machineId: peer.id, cursor });
            expect(wrongMachine.statusCode).toBe(400);
            expect(wrongMachine.json()).toMatchObject({ ok: false, error: 'deployment_invalid' });

            // Services and the census both consume this reader over actual Home pages.
            const references = await readMachineDeploymentReferencesV1(selection, input =>
                input.cursor ? readPage(input) : Promise.resolve(first));
            expect(references).toMatchObject({ coverage: 'partial', nextCursor: null,
                references: [{ id: visible.id, deploymentRoles: ['retiring'] }] });
        });
    });

    it('shows a created Environment in the first Account inventory page without extra inventory reads', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Hub inventory', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: encodePlainMachineStoredContent({ host: 'Hub inventory', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/tmp', happyHomeDir: '/tmp/happier' }),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), installationId: randomUUID() } });
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            kind: 'v1:other:deployment-environment.v1',
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'jop83-env' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(createDeploymentEnvironmentDetailV1().content) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        const base = { projectSourceId: source.source.id, createdByAccountId: owner.id,
            protection: 'nonProduction' as const, purpose: 'standard' as const, deployerMode: 'managers' as const,
            controllerMachineId: machine.id, contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        // The live hub spent its entire 500-row window on older ids; its Project had 12 rows.
        const olderIds = Array.from({ length: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 }, (_, index) =>
            `a-hub-${source.source.id}-${String(index).padStart(4, '0')}`);
        await db.deploymentEnvironment.createMany({ data: olderIds.map(id => ({ ...base, id })) });
        const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id,
            { ...base, serverId, requestKey: randomUUID() }));
        if (!created.ok) throw new Error(created.error);
        const app = createAuthenticatedTestApp();
        registerDeploymentRoutes(app);
        const inventoryReads: unknown[] = [];
        const stop = observeSqliteRequests({ before: request => {
            if (request.model === 'DeploymentEnvironment' && request.action === 'findMany') inventoryReads.push(request.args);
        } });
        const read = async (cursor?: string) => {
            const query = new URLSearchParams({ serverId, ...(cursor ? { cursor } : {}) });
            const response = await app.inject({ method: 'GET', url: `/v1/deployments/environments?${query}`,
                headers: { 'x-test-user-id': owner.id } });
            expect(response.statusCode, response.body).toBe(200);
            return DeploymentEnvironmentListResultV1Schema.parse(response.json());
        };
        try {
            const page = await read();
            if (!page.ok) throw new Error(page.error);
            expect(page.items[0]?.id).toBe(created.environmentId);
            expect(page.items).toHaveLength(ARTIFACT_LIST_PAGE_MAX_ITEMS_V1);
            expect(inventoryReads, 'one bounded page, no inventory drain to find the created row').toHaveLength(1);
            const next = await read(page.nextCursor ?? undefined);
            if (!next.ok) throw new Error(next.error);
            expect(next.items.map(row => row.id)).toEqual([olderIds[0]]);
            expect(next.nextCursor).toBeNull();
            expect(new Set([...page.items, ...next.items].map(row => row.id)).size).toBe(olderIds.length + 1);
        } finally { stop(); await app.close(); }
    });

    it('pages only Environments whose Artifact headers the Account can read, without inaccessible tail pages', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Readable inventory', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: '{}', installationId: randomUUID() } });
        const content = async (accountId: string) => {
            const artifact = await createArtifact({ actorUserId: accountId, artifactId: randomUUID(),
                kind: 'v1:other:deployment-environment.v1',
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Readable inventory' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const readable = await content(owner.id);
        const inaccessible = await content(stranger.id);
        const base = { projectSourceId: source.source.id, createdByAccountId: owner.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machine.id };
        const id = (prefix: string) => `${prefix}-${source.source.id}`;
        await db.deploymentEnvironment.createMany({ data: ['z', 'y', 'x', 'c', 'a'].map(prefix =>
            ({ ...base, id: id(prefix), ...inaccessible })).concat(['w', 'b'].map(prefix =>
                ({ ...base, id: id(prefix), ...readable }))) });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const read = async (accountId: string, cursor?: string, includeArtifacts = false,
                credential: 'account' | 'api_token' = 'account') => {
                const query = new URLSearchParams({ serverId, projectSourceId: source.source.id, limit: '1',
                    includeTotal: 'true', ...(cursor ? { cursor } : {}), ...(includeArtifacts ? { includeArtifacts: 'true' } : {}) });
                return app.inject({ method: 'GET', url: `/v1/deployments/environments?${query}`,
                    headers: { 'x-test-user-id': accountId, 'x-test-auth-token-kind': credential } });
            };
            const firstResponse = await read(owner.id);
            expect(firstResponse.statusCode).toBe(200);
            const first = DeploymentEnvironmentListResultV1Schema.parse(firstResponse.json());
            if (!first.ok) throw new Error(first.error);
            expect(first.items.map(row => row.id)).toEqual([id('w')]);
            expect(first.coverage).toBe('complete');
            expect(first).toMatchObject({ totalCount: 2 });
            expect(first.nextCursor).not.toBeNull();
            const next = DeploymentEnvironmentListResultV1Schema.parse((await read(owner.id, first.nextCursor!)).json());
            if (!next.ok) throw new Error(next.error);
            expect(next.items.map(row => row.id)).toEqual([id('b')]);
            expect(next).toMatchObject({ totalCount: 2 });
            expect(next.nextCursor).toBeNull();
            expect((await read(stranger.id)).statusCode).toBe(404);
            expect(first).not.toHaveProperty('artifacts');
            const access: Array<Readonly<{ model?: string; args: unknown }>> = [];
            const stop = observeSqliteRequests({ before: ({ model, action, args }) => {
                if (action.startsWith('find') || action === 'queryRaw') access.push({ model, args });
            } });
            try {
                const projected = await read(owner.id, undefined, true);
                expect(projected.statusCode, projected.body).toBe(200);
                expect(projected.json()).toMatchObject({ items: first.items, totalCount: 2, nextCursor: first.nextCursor,
                    artifacts: [{ id: readable.contentArtifactId, bodyVersion: 1 }] });
                expect(projected.json().artifacts).toHaveLength(1);
                const bodyReads = access.flatMap(({ model, args }) => {
                    // The observing Prisma adapter deliberately exposes opaque request arguments.
                    const query = args as Readonly<{ where?: { id?: unknown }; select?: { body?: boolean } }>;
                    return model === 'Artifact' && query.select?.body === true ? [query.where?.id] : [];
                });
                expect(bodyReads).toEqual([{ in: [readable.contentArtifactId] }]);
                console.info('perf-orchtop-1215-f03 bundled SQLite access', { reads: access.length, bodyReads: bodyReads.length });
            } finally { stop(); }
            expect((await read(stranger.id, undefined, true)).statusCode).toBe(404);
            const scoped = await read(owner.id, undefined, true, 'api_token');
            expect(scoped.statusCode).toBe(403);
            expect(scoped.json()).toEqual({ error: 'present_user_required' });
        });
    });

    it('preserves valid deployment list rows and continuation when stored siblings are malformed', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Partial deployment lists', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: '{}', installationId: randomUUID() } });
        const content = async (kind: string) => {
            const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'List row' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'unopened' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const environmentContent = await content('deployment-environment.v1');
        const base = { projectSourceId: source.source.id, createdByAccountId: owner.id,
            protection: 'nonProduction', deployerMode: 'managers', controllerMachineId: machine.id, ...environmentContent };
        const valid = await db.deploymentEnvironment.create({ data: { ...base, id: `a-${source.source.id}`, purpose: 'standard' } });
        const invalid = await db.deploymentEnvironment.create({ data: { ...base, id: `b-${source.source.id}`, purpose: 'standard', createdAt: new Date(-1) } });
        const later = await db.deploymentEnvironment.create({ data: { ...base, id: `c-${source.source.id}`, purpose: 'standard' } });
        const targetContent = await content('deployment-target-link.v1');
        const targetBase = { environmentId: valid.id, createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host',
            hostTargetId: 'own-server', targetKind: 'ownServer', ...targetContent,
            machines: { create: { machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' } } };
        const target = await db.deploymentTargetLink.create({ data: { ...targetBase, id: `b-${valid.id}`, state: 'configured' } });
        const badTarget = await db.deploymentTargetLink.create({ data: { ...targetBase, id: `a-${valid.id}`, state: 'configured', updatedAt: new Date(-1) } });
        await db.deploymentEnvironment.update({ where: { id: valid.id }, data: { runtimeTargetLinkId: badTarget.id } });
        await db.deploymentTargetLink.create({ data: { ...targetBase, id: `c-${valid.id}`, environmentId: invalid.id, state: 'configured' } });
        const receiptContent = await content('deployment-receipt.v1');
        const receiptBase = { environmentId: valid.id, targetLinkId: target.id, operation: 'deploy',
            requestedByAccountId: owner.id, ...receiptContent };
        const receipt = await db.deployment.create({ data: { ...receiptBase, state: 'failed', requestedAt: new Date(1000),
            requestKey: randomUUID(), actionOperationId: randomUUID() } });
        await db.deployment.create({ data: { ...receiptBase, state: 'failed', requestedAt: new Date(2000),
            requestKey: '', actionOperationId: randomUUID() } });
        const domainContent = await content('deployment-domain.v1');
        const domainBase = { environmentId: valid.id, targetLinkId: target.id, createdByAccountId: owner.id, ...domainContent };
        const domain = await db.deploymentDomain.create({ data: { ...domainBase, state: 'active' } });
        await db.deploymentDomain.create({ data: { ...domainBase, state: 'active', createdAt: new Date(-1) } });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const read = (url: string) => app.inject({ method: 'GET', url, headers: { 'x-test-user-id': owner.id } });
            const query = new URLSearchParams({ serverId, projectSourceId: source.source.id, limit: '2' });
            const first = await read(`/v1/deployments/environments?${query}`);
            expect(first.statusCode, first.body).toBe(200);
            expect(first.json()).toMatchObject({ ok: true, items: [{ id: later.id }], currentDeployments: [],
                runtimeTargetLinks: [], coverage: 'partial' });
            expect(first.json().items).toHaveLength(1);
            expect(first.json().nextCursor).toBeTruthy();
            expect(first.body).not.toContain(invalid.id);
            query.set('cursor', first.json().nextCursor);
            expect((await read(`/v1/deployments/environments?${query}`)).json()).toMatchObject({ items: [{ id: valid.id }], nextCursor: null });
            const history = await read(`/v1/deployments/environments/${valid.id}/deployments?serverId=${serverId}&limit=1`);
            expect(history.statusCode, history.body).toBe(200);
            expect(history.json()).toMatchObject({ ok: true, items: [] });
            expect(history.json().nextCursor).toBeTruthy();
            const next = await read(`/v1/deployments/environments/${valid.id}/deployments?${new URLSearchParams({ serverId, cursor: history.json().nextCursor })}`);
            expect(next.json()).toMatchObject({ ok: true, items: [{ id: receipt.id }], nextCursor: null });
            const links = await app.inject({ method: 'POST', url: '/v1/deployments/targets/list',
                headers: { 'x-test-user-id': owner.id }, payload: { serverId, scope: { kind: 'account', accountId: owner.id } } });
            expect(links.statusCode, links.body).toBe(200);
            expect(links.json()).toMatchObject({ ok: true, items: [{ targetLink: { id: target.id } }], coverage: 'partial' });
            expect(links.json().items).toHaveLength(1);
            const firstLinks = await app.inject({ method: 'POST', url: '/v1/deployments/targets/list',
                headers: { 'x-test-user-id': owner.id }, payload: { serverId, scope: { kind: 'account', accountId: owner.id }, limit: 1 } });
            expect(firstLinks.json()).toMatchObject({ ok: true, items: [], coverage: 'partial' });
            expect(firstLinks.json().nextCursor).toBeTruthy();
            expect(firstLinks.body).not.toContain(badTarget.id);
            const nextLinks = await app.inject({ method: 'POST', url: '/v1/deployments/targets/list',
                headers: { 'x-test-user-id': owner.id }, payload: { serverId, scope: { kind: 'account', accountId: owner.id },
                    cursor: firstLinks.json().nextCursor, limit: 1 } });
            expect(nextLinks.json()).toMatchObject({ ok: true, items: [{ targetLink: { id: target.id } }] });
            const domains = await read(`/v1/deployments/environments/${valid.id}/domains?serverId=${serverId}`);
            expect(domains.statusCode, domains.body).toBe(200);
            expect(domains.json()).toMatchObject({ ok: true, domains: [{ id: domain.id }] });
            expect(domains.json().domains).toHaveLength(1);
        });
    });

    it('reads exact PR preview relations through the existing list GET without a Source or Machine census', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Preview list', audience: [], repository: {
                provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'acme/preview' }, protocol: 'https' } }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: '{}', installationId: randomUUID() } });
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Preview' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'unopened-preview-body' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        const base = { projectSourceId: source.source.id, createdByAccountId: owner.id,
            protection: 'nonProduction', deployerMode: 'managers', controllerMachineId: machine.id,
            contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        const template = await db.deploymentEnvironment.create({ data: { ...base, purpose: 'standard' } });
        const link = await db.deploymentTargetLink.create({ data: { environmentId: template.id, createdByAccountId: owner.id,
            role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
            contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
        const children = await Promise.all(['pr:17', 'pr:18', 'pr:19'].map(previewPullRequestId =>
            db.deploymentEnvironment.create({ data: { ...base, purpose: 'preview', previewTemplateEnvironmentId: template.id,
                previewRepositoryId: source.source.id, previewPullRequestId, previewTargetLinkId: link.id } })));
        const peerTemplate = await db.deploymentEnvironment.create({ data: { ...base, purpose: 'standard' } });
        const peerLink = await db.deploymentTargetLink.create({ data: { environmentId: peerTemplate.id, createdByAccountId: owner.id,
            role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
            contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 } });
        await db.deploymentEnvironment.create({ data: { ...base, purpose: 'preview', previewTemplateEnvironmentId: peerTemplate.id,
            previewRepositoryId: source.source.id, previewPullRequestId: 'pr:sibling', previewTargetLinkId: peerLink.id } });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const templateQuery = new URLSearchParams({ serverId, previewTemplateEnvironmentId: template.id, limit: '1' });
            const templateRequests: { model?: string; action: string; args?: unknown }[] = [];
            const stopTemplate = observeSqliteRequests({ before: request => { templateRequests.push(request); } });
            const templatePage = await app.inject({ method: 'GET', url: `/v1/deployments/environments?${templateQuery}`,
                headers: { 'x-test-user-id': owner.id } }).finally(stopTemplate);
            expect(templatePage.statusCode, templatePage.body).toBe(200);
            expect(templateRequests.filter(row => row.model === 'DeploymentEnvironment' && row.action === 'findMany'))
                .toEqual([expect.objectContaining({ args: expect.objectContaining({ where: expect.objectContaining({
                    purpose: 'preview', previewTemplateEnvironmentId: template.id,
                }) }) })]);
            expect(templatePage.json().items.map((row: { id: string }) => row.id)).toEqual([children.map(row => row.id).sort().reverse()[0]]);
            expect(templatePage.json().nextCursor).toBeTruthy();
            expect(templateRequests.filter(row => row.model === 'Artifact' && row.action === 'findMany')).toEqual([
                expect.objectContaining({ args: expect.objectContaining({
                    where: expect.objectContaining({ id: { in: [artifact.artifact.id] } }),
                    select: expect.objectContaining({ body: false }),
                }) }),
            ]);
            templateQuery.set('cursor', templatePage.json().nextCursor);
            const templateNext = await app.inject({ method: 'GET', url: `/v1/deployments/environments?${templateQuery}`,
                headers: { 'x-test-user-id': owner.id } });
            expect(templateNext.json().items.map((row: { id: string }) => row.id)).toEqual([children.map(row => row.id).sort().reverse()[1]]);
            const sealedCursor = sealDeploymentReadCursor(owner.id, { serverId, previewTemplateEnvironmentId: template.id },
                children.map(row => row.id).sort().reverse()[0]!);
            expect(await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id,
                { serverId, previewTemplateEnvironmentId: template.id, cursor: sealedCursor, limit: 1 })))
                .toMatchObject({ ok: true, items: [{ id: children.map(row => row.id).sort().reverse()[1] }] });
            expect(await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id,
                { serverId, previewTemplateEnvironmentId: peerTemplate.id, cursor: sealedCursor, limit: 1 })))
                .toEqual({ ok: false, error: 'deployment_invalid' });
            const queries: { model?: string; action: string; args?: unknown }[] = [];
            const stop = observeSqliteRequests({ before: request => { queries.push(request); } });
            const query = new URLSearchParams({ serverId, previewRepositoryId: source.source.id });
            query.append('previewPullRequestIds', 'pr:17');
            query.append('previewPullRequestIds', 'pr:18');
            const response = await app.inject({ method: 'GET', url: `/v1/deployments/environments?${query}`,
                headers: { 'x-test-user-id': owner.id } }).finally(stop);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().items.map((row: { id: string }) => row.id).sort())
                .toEqual(children.slice(0, 2).map(row => row.id).sort());
            expect(response.json().projectSources).toEqual([{ id: source.source.id, name: source.source.name }]);
            const identityQuery = new URLSearchParams({ serverId, previewRepository: JSON.stringify({
                kind: 'github', deployment: 'https://github.com', repository: 'Acme/Preview' }), previewPullRequestIds: 'pr:17' });
            const predicates: unknown[] = [];
            const stopIdentity = observeSqliteRequests({ before: request => {
                if (request.model === 'DeploymentEnvironment' && request.action === 'findMany') predicates.push(request.args);
            } });
            const identityRead = await app.inject({ method: 'GET', url: `/v1/deployments/environments?${identityQuery}`,
                headers: { 'x-test-user-id': owner.id } }).finally(stopIdentity);
            expect(identityRead.statusCode, identityRead.body).toBe(200);
            expect(identityRead.json().items.map((row: { id: string }) => row.id)).toEqual([children[0]!.id]);
            const plan = await db.$queryRawUnsafe<{ detail: string }[]>(
                'EXPLAIN QUERY PLAN SELECT "id" FROM "DeploymentEnvironment" WHERE "previewPullRequestId" = ? AND "purpose" = ? AND "deletedAt" IS NULL ORDER BY "id"',
                'pr:17', 'preview');
            expect(plan.map(row => row.detail).join('\n')).toContain('DeploymentEnvironment_preview_scope_idx');
            expect(predicates).toEqual([expect.objectContaining({ where: expect.objectContaining({
                purpose: 'preview', previewPullRequestId: { in: ['pr:17'] } }) })]);
            identityQuery.set('previewRepository', JSON.stringify({ kind: 'github', deployment: 'https://github.com', repository: 'acme/other' }));
            const otherRepository = await app.inject({ method: 'GET', url: `/v1/deployments/environments?${identityQuery}`,
                headers: { 'x-test-user-id': owner.id } });
            expect(otherRepository.json()).toMatchObject({ ok: true, items: [] });
            expect(queries.filter(row => row.model === 'DeploymentEnvironment' && row.action === 'findMany')).toHaveLength(1);
            expect(queries.filter(row => row.model === 'ProjectSource' && row.action === 'findMany')).toEqual([
                expect.objectContaining({ args: expect.objectContaining({ where: { id: { in: [source.source.id] } } }) }),
            ]);
            expect(queries.filter(row => row.model === 'Machine' && row.action === 'findMany')).toEqual([]);
            expect(response.body).not.toContain('unopened-preview-body');
            const denied = await app.inject({ method: 'GET', url: `/v1/deployments/environments?${query}`,
                headers: { 'x-test-user-id': stranger.id } });
            expect(denied.body).not.toContain(children[0]!.id);
            expect(denied.body).not.toContain(source.source.id);
            expect(denied.body).not.toContain(source.source.name);
            const renamed = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: source.source.id,
                expectedRevision: source.source.revision, patch: { name: 'Renamed preview Project' } }));
            expect(renamed).toMatchObject({ ok: true });
            const updated = await app.inject({ method: 'GET', url: `/v1/deployments/environments?${query}`,
                headers: { 'x-test-user-id': owner.id } });
            expect(updated.json().projectSources).toEqual([{ id: source.source.id, name: 'Renamed preview Project' }]);
            // The failed receipt is outside the demanded PR page. The Projects
            // badge must read the list owner's metadata summary, not page it in.
            const runtime = await db.deploymentTargetLink.create({ data: { environmentId: children[2]!.id,
                createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
                targetKind: 'ownServer', state: 'configured', contentArtifactId: artifact.artifact.id,
                contentHeaderVersion: 1, contentBodyVersion: 1 } });
            const receipt = { environmentId: children[2]!.id, targetLinkId: runtime.id, operation: 'deploy',
                requestKey: randomUUID(), actionOperationId: randomUUID(), requestedByAccountId: owner.id,
                contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
            await db.deployment.create({ data: { ...receipt, state: 'failed', requestedAt: new Date(1000) } });
            const summaryQuery = new URLSearchParams({ serverId, projectSourceId: source.source.id, projection: 'activity' });
            const summaryRequests: { model?: string; action: string }[] = [];
            const stopSummary = observeSqliteRequests({ before: request => { summaryRequests.push(request); } });
            const summary = await app.inject({ method: 'GET', url: `/v1/deployments/environments?${summaryQuery}`,
                headers: { 'x-test-user-id': owner.id } }).finally(stopSummary);
            expect(summary.statusCode, summary.body).toBe(200);
            // The rail's default placement reads whether any readable Environment was ever deployed from the same rows.
            expect(summary.json()).toMatchObject({ activity: { running: false, failed: true, environmentCount: 1 }, items: [], nextCursor: null });
            expect(summaryRequests.filter(row => row.model === 'Artifact'
                || row.model === 'DeploymentEnvironment' && row.action === 'findMany'
                || row.model === 'Machine' && row.action === 'findMany')).toEqual([]);
            expect(summaryRequests.filter(row => row.model === 'ProjectSource' && row.action === 'findMany'))
                .toEqual([expect.objectContaining({ args: { where: { id: { in: [source.source.id] } } } })]);
            const hiddenSummary = await app.inject({ method: 'GET',
                url: `/v1/deployments/environments?${new URLSearchParams({ serverId, projection: 'activity' })}`,
                headers: { 'x-test-user-id': stranger.id } });
            expect(hiddenSummary.json()).toMatchObject({ activity: { running: false, failed: false, environmentCount: 0 }, items: [] });
            await withAuthenticatedTestApp(registerAccountProfileRoute, async profileApp => {
                const readProfile = (accountId: string, url: string) => profileApp.inject({
                    method: 'GET', url, headers: { 'x-test-user-id': accountId },
                });
                const url = '/v1/account/profile?includeDeploymentArrival=1';
                expect((await readProfile(owner.id, url)).json()).toMatchObject({ deploymentArrival: true });
                expect((await readProfile(stranger.id, url)).json()).toMatchObject({ deploymentArrival: false });
                expect((await readProfile(owner.id, '/v1/account/profile')).json()).not.toHaveProperty('deploymentArrival');
            });
            await db.deployment.create({ data: { ...receipt, requestKey: randomUUID(), actionOperationId: randomUUID(),
                state: 'succeeded', requestedAt: new Date(2000) } });
            const recovered = await app.inject({ method: 'GET', url: `/v1/deployments/environments?${summaryQuery}`,
                headers: { 'x-test-user-id': owner.id } });
            expect(recovered.json()).toMatchObject({ activity: { running: false, failed: false, environmentCount: 1 } });
        });
    });

    it('pages retained Source Environments only on explicit demand and keeps Source disclosure', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Retained Move inventory', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: '{}', installationId: randomUUID() } });
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Retained' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'private-retained-body' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        const ids = [0, 1, 2].map(index => `retained-${source.source.id}-${index}`);
        await db.deploymentEnvironment.createMany({ data: ids.map((id, index) => ({ id,
            projectSourceId: source.source.id, createdByAccountId: owner.id, controllerMachineId: machine.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
            deletedAt: index === 1 ? null : new Date(),
        })) });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const base = `/v1/deployments/environments?serverId=${serverId}&projectSourceId=${source.source.id}`;
            const read = (url: string, actor = owner.id) => app.inject({ method: 'GET', url,
                headers: { 'x-test-user-id': actor } });
            const live = await read(base);
            expect(live.statusCode, live.body).toBe(200);
            expect(live.json().items.map((item: { id: string }) => item.id)).toEqual([ids[1]]);
            let cursor: string | null = null;
            const found: string[] = [];
            do {
                const queries: { model?: string; action: string; args?: unknown }[] = [];
                const stop = observeSqliteRequests({ before: request => { queries.push(request); } });
                const page: Awaited<ReturnType<typeof read>> = await read(`${base}&includeDeleted=true&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
                    .finally(stop);
                expect(page.statusCode, page.body).toBe(200);
                expect(queries.filter(query => query.model === 'DeploymentEnvironment' && query.action === 'findMany')).toHaveLength(1);
                expect(queries.filter(query => query.model === 'Artifact' && query.action === 'findMany')).toEqual([
                    expect.objectContaining({ args: expect.objectContaining({
                        where: expect.objectContaining({ id: { in: [artifact.artifact.id] } }),
                        select: expect.objectContaining({ body: false }),
                    }) }),
                ]);
                expect(page.body).not.toContain('private-retained-body');
                const result: { coverage: string; items: { id: string }[]; nextCursor: string | null } = page.json();
                expect(result.coverage).toBe('complete');
                found.push(...result.items.map((item: { id: string }) => item.id));
                cursor = result.nextCursor;
            } while (cursor);
            expect(found).toEqual([...ids].reverse());
            const hidden = await read(`${base}&includeDeleted=true`, outsider.id);
            expect(hidden.statusCode).toBe(404);
            expect(hidden.json()).toMatchObject({ ok: false, error: 'deployment_unavailable' });
            expect(hidden.body).not.toContain(ids[0]);
            const account = `/v1/deployments/environments?serverId=${serverId}`;
            const accountLive = await read(account);
            expect(DeploymentEnvironmentListResultV1Schema.parse(accountLive.json())).toMatchObject({
                ok: true, items: expect.arrayContaining([expect.objectContaining({ id: ids[1] })]),
            });
            expect(accountLive.body).not.toContain(ids[0]);
            const accountRetained = await read(`${account}&includeDeleted=true`);
            expect(accountRetained.statusCode, accountRetained.body).toBe(200);
            const retained = DeploymentEnvironmentListResultV1Schema.parse(accountRetained.json());
            expect(retained.ok && retained.items.filter(item => item.projectSourceId === source.source.id).map(item => item.id))
                .toEqual([...ids].reverse());
            const outsiderInventory = await read(`${account}&includeDeleted=true`, outsider.id);
            expect(outsiderInventory.statusCode, outsiderInventory.body).toBe(200);
            expect(outsiderInventory.body).not.toContain(source.source.id);
            for (const url of [`${base}&includeDeleted=false`, `${base}&includeDeleted=1`]) {
                const refused = await read(url);
                expect(refused.statusCode, refused.body).toBe(400);
            }
        });
    });

    it('pages All across unreadable candidates without disclosing them or crawling Project sources', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sources = await Promise.all([owner, stranger].map(account => inTx(tx => createProjectSourceInTx(tx, account.id,
            { serverId, requestKey: randomUUID(), name: account.id === owner.id ? 'All inventory' : 'Private Source name', audience: [] }))));
        const [visible, hidden] = sources;
        if (!visible.ok || !hidden.ok) throw new Error('Source fixture refused');
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}', installationId: randomUUID() } });
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'All inventory' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'unopened' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        const prefix = `inventory-${randomUUID()}`;
        const ids = [2, 1, 0].map(index => `${prefix}-${index}`);
        await db.deploymentEnvironment.createMany({ data: ids.map((id, index) => ({ id,
            projectSourceId: index === 0 ? hidden.source.id : visible.source.id,
            createdByAccountId: owner.id, controllerMachineId: machine.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
        })) });
        // Start at this fixture's range: existing unrelated fixture rows are not this demand.
        let cursor: string | undefined = `${prefix}-3`;
        const found: string[] = [];
        do {
            const queries: { model?: string; action: string; args?: unknown }[] = [];
            const stop = observeSqliteRequests({ before: request => { queries.push(request); } });
            const page = await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id, { serverId, cursor, limit: 1 }));
            stop();
            expect(page).toMatchObject({ ok: true });
            if (!page.ok) throw new Error(page.error);
            for (const query of queries.filter(query => query.model === 'ProjectSource' && query.action === 'findMany')) {
                expect(query.args).toMatchObject({ where: { id: { in: expect.any(Array) } } });
            }
            expect(page.items).toHaveLength(1);
            expect(page).toMatchObject({ coverage: 'complete', projectSources: [{ id: visible.source.id, name: visible.source.name }] });
            expect(JSON.stringify(page)).not.toContain(hidden.source.name);
            expect(JSON.stringify(page)).not.toContain(ids[0]);
            expect(JSON.stringify(page)).not.toContain(hidden.source.id);
            if (found.length === 0) {
                // Visible rows retain raw-id cursors. An opaque continuation
                // remains bound to its Account and query when explicitly sealed.
                expect(page.nextCursor).toBeTruthy();
                const continuation = sealDeploymentReadCursor(owner.id, { serverId }, page.items[0]!.id);
                const foreignCursor = await inTx(tx => listDeploymentEnvironmentsInTx(tx, stranger.id,
                    { serverId, cursor: continuation, limit: 1 }));
                expect(foreignCursor).toEqual({ ok: false, error: 'deployment_invalid' });
                // The refusal keeps a private phase; the public shape above is unchanged.
                expect(readActionOutputDiagnostic(foreignCursor)).toMatchObject({ phase: 'deployment.read.cursor', causeKind: 'access_denied' });
                expect(await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id,
                    { serverId, projectSourceId: visible.source.id, cursor: continuation, limit: 1 })))
                    .toEqual({ ok: false, error: 'deployment_invalid' });
            }
            found.push(...page.items.map(item => item.id));
            cursor = page.nextCursor ?? undefined;
        } while (cursor);
        expect(found).toEqual(ids.slice(1));

        // Machine Services names its visible owner groups, not the Account's
        // inventory. The same list owner applies Source disclosure before
        // returning those exact headers; an unreadable id stays absent.
        const selectedInput = { serverId, environmentIds: [ids[0]!, ids[2]!] };
        const selected = await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id, selectedInput));
        expect(selected).toMatchObject({ ok: true, items: [{ id: ids[2] }] });
        if (!selected.ok) throw new Error(selected.error);
        expect(selected.items.map(item => item.id)).toEqual([ids[2]]);
        expect(JSON.stringify(selected)).not.toContain(ids[0]);
        expect(JSON.stringify(selected)).not.toContain(hidden.source.id);
        const emptyInput = { serverId, environmentIds: [] as string[] };
        expect(await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id, emptyInput)))
            .toMatchObject({ ok: true, items: [], nextCursor: null });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            // A single selected owner must decode as the same vector as a
            // multi-owner request at the genuine GET boundary.
            const response = await app.inject({ method: 'GET',
                url: `/v1/deployments/environments?serverId=${serverId}&environmentIds=${encodeURIComponent(ids[2]!)}`,
                headers: { 'x-test-user-id': owner.id } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().items.map((item: { id: string }) => item.id)).toEqual([ids[2]]);
        });
    });

    it.each(['account', 'team'] as const)('batches %s Artifact admission across retained links without weakening revision or grant checks', async kind => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Read owner' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: randomUUID(), name: 'Read owner',
            owner: kind === 'team' ? { kind, teamId: team.id } : { kind, accountId: owner.id },
        }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: '{}', installationId: randomUUID() } });
        async function content(artifactKind: string) {
            const created = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: artifactKind, title: 'Read owner' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'unopened' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!created.ok) throw new Error(created.error);
            if (kind === 'team') await db.artifactGrant.create({ data: { ...teamResourceGrantFixture({ teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id }), artifactId: created.artifact.id } });
            return { contentArtifactId: created.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        }
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
            createdByAccountId: owner.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: machine.id, ...await content('deployment-environment.v1') } });
        const reference = await content('deployment-target-link.v1');
        const ids = Array.from({ length: 100 }, () => randomUUID());
        // Storage fixtures preserve the real relation/header shape; the route performs all admission.
        await db.deploymentTargetLink.createMany({ data: ids.map(id => ({ id, environmentId: environment.id,
            role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
            createdByAccountId: owner.id, ...reference })) });
        await db.deploymentTargetLinkMachine.createMany({ data: ids.map(targetLinkId => ({ targetLinkId,
            machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' })) });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: ids.at(-1) } });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const read = () => app.inject({ method: 'GET', url: `/v1/deployments/environments/${environment.id}?serverId=${serverId}`,
                headers: { 'x-test-user-id': owner.id } });
            const queries: string[] = [];
            const stop = observeSqliteRequests({ before: request => {
                if (request.model === 'Artifact' || request.model === 'ArtifactGrant') queries.push(`${request.model}.${request.action}`);
            } });
            try {
                const result = await read();
                expect(result.statusCode, result.body).toBe(200);
                expect(result.json()).toMatchObject({ ok: true, environment: { runtimeTargetLinkId: ids.at(-1) } });
                expect(result.json().targetLinks).toHaveLength(ids.length);
                expect(queries.filter(query => query.startsWith('Artifact.'))).toHaveLength(1);
                expect(queries.filter(query => query.startsWith('ArtifactGrant.'))).toHaveLength(kind === 'team' ? 1 : 0);
            } finally { stop(); }
            await db.deploymentTargetLink.update({ where: { id: ids[0]! }, data: { contentBodyVersion: 2 } });
            expect((await read()).json()).toMatchObject({ ok: false, error: 'deployment_conflict' });
            await db.deploymentTargetLink.update({ where: { id: ids[0]! }, data: { contentBodyVersion: 1 } });
            if (kind === 'team') {
                await db.artifactGrant.deleteMany({ where: { principalKind: 'team', artifactId: reference.contentArtifactId, teamId: team.id } });
                expect((await read()).json()).toMatchObject({ ok: false, error: 'deployment_content_unavailable' });
            }
        });
    });
    it('routes a Plain Source viewer to the exact collector when the private Environment body cannot open', async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [owner.id]))).get(owner.id)?.recipient;
        if (!recipient) throw new Error('Expected the enrolled Environment owner recipient');
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Capture readers' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: viewer.id, role: 'member' },
        ] });
        const createEnvironment = async (name: string, shared: boolean) => {
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, requestKey: randomUUID(), name, audience: shared
                    ? [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }] : [],
            }));
            if (!source.ok) throw new Error(source.error);
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
                metadata: '{}', installationId: randomUUID() } });
            const dataKey = new Uint8Array(nacl.randomBytes(32));
            const ownerEnvelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient },
                purpose: 'artifact', dataKey, randomBytes: nacl.randomBytes });
            const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
                kind: 'v1:other:deployment-environment.v1',
                header: new Uint8Array(await sealSessionDataKeyBundleV0({ kind: 'deployment-environment.v1', title: name }, dataKey)),
                body: new Uint8Array(await sealSessionDataKeyBundleV0({
                    body: JSON.stringify(createDeploymentEnvironmentDetailV1().content),
                }, dataKey)),
                dataEncryptionKey: privacyKit.decodeBase64(ownerEnvelope.encryptedDataKey),
                expectedOwnerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint });
            if (!artifact.ok) throw new Error(artifact.error);
            const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id, {
                serverId, projectSourceId: source.source.id, requestKey: randomUUID(), protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', controllerMachineId: machine.id,
                contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
            }));
            if (!environment.ok) throw new Error(environment.error);
            await db.deploymentEnvironment.update({ where: { id: environment.environmentId },
                data: { telemetryMachineId: machine.id } });
            return { environmentId: environment.environmentId, projectSourceId: source.source.id, collectorMachineId: machine.id };
        };
        const shared = await createEnvironment('Shared Source A', true);
        const privateEnvironment = await createEnvironment('Private Source B', false);
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const read = (accountId: string, environmentId: string) => app.inject({ method: 'GET',
                url: `/v1/deployments/environments/${environmentId}?serverId=${serverId}`,
                headers: { 'x-test-user-id': accountId } });
            expect((await read(owner.id, shared.environmentId)).statusCode).toBe(200);
            const unavailable = await read(viewer.id, shared.environmentId);
            expect(unavailable.statusCode, unavailable.body).toBe(409);
            expect(unavailable.json()).toMatchObject({ ok: false, error: 'deployment_content_unavailable' });
            expect((await read(viewer.id, privateEnvironment.environmentId)).statusCode).toBe(404);

            const access = (includeTelemetryRoute?: true) => app.inject({
                method: 'POST', url: '/v1/deployments/environments/access', headers: { 'x-test-user-id': viewer.id },
                payload: { serverId, environmentIds: [shared.environmentId, privateEnvironment.environmentId],
                    ...(includeTelemetryRoute ? { includeTelemetryRoute } : {}) },
            });
            const ordinary = await access();
            expect(ordinary.statusCode, ordinary.body).toBe(200);
            expect(ordinary.json()).toEqual({ ok: true, items: [{ environmentId: shared.environmentId, read: true, deploy: false }] });
            const routed = await access(true);
            expect(routed.statusCode, routed.body).toBe(200);
            expect(routed.json()).toEqual({ ok: true, items: [{ environmentId: shared.environmentId, read: true, deploy: false,
                telemetryRoute: { projectSourceId: shared.projectSourceId, collectorMachineId: shared.collectorMachineId } }] });
        });
    });

    it('reuses the first Team inventory page prefix when counting readable Environments', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Team inventory totals' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: reader.id, role: 'member' },
        ] });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: randomUUID(), name: 'Team inventory totals',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const projectSourceId = source.source.id;
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({}),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const environmentIds: string[] = [];
        for (let index = 0; index < 5; index++) {
            const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
                kind: 'v1:other:deployment-environment.v1',
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Team inventory totals' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(createDeploymentEnvironmentDetailV1().content) })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!artifact.ok) throw new Error(artifact.error);
            const created = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id, {
                serverId, projectSourceId, requestKey: randomUUID(), protection: 'nonProduction', purpose: 'standard',
                deployerMode: 'managers', controllerMachineId: machine.id, contentArtifactId: artifact.artifact.id,
                contentHeaderVersion: 1, contentBodyVersion: 1,
            }));
            if (!created.ok) throw new Error(JSON.stringify(created));
            environmentIds.push(created.environmentId);
        }

        const shared = await inTx(tx => updateProjectSourceInTx(tx, owner.id, {
            serverId, sourceId: projectSourceId, expectedRevision: source.source.revision,
            patch: { audience: [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }] },
        }));
        if (!shared.ok) throw new Error(shared.error);
        environmentIds.sort();

        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const read = async (cursor?: string) => {
                const query = new URLSearchParams({ serverId, projectSourceId, limit: '1', includeTotal: 'true', ...(cursor ? { cursor } : {}) });
                const response = await app.inject({ method: 'GET', url: `/v1/deployments/environments?${query}`,
                    headers: { 'x-test-user-id': reader.id } });
                expect(response.statusCode).toBe(200);
                const page = DeploymentEnvironmentListResultV1Schema.parse(response.json());
                if (!page.ok) throw new Error(page.error);
                return page;
            };
            const selectedRows: number[] = [];
            const stop = observeSqliteRequests({ after({ model, action, args }, result) {
                if (model !== 'DeploymentEnvironment' || action !== 'findMany' || !Array.isArray(result)) return;
                const where: unknown = args && typeof args === 'object' && 'where' in args ? args.where : undefined;
                if (where && typeof where === 'object' && 'projectSourceId' in where && where.projectSourceId === projectSourceId) {
                    selectedRows.push(result.length);
                }
            } });
            const page = await read().finally(stop);
            expect(page.totalCount).toBe(5);
            expect(page.items.map(row => row.id)).toEqual([environmentIds.at(-1)]);
            expect(page.nextCursor).not.toBeNull();
            const next = await read(page.nextCursor!);
            expect(next.totalCount).toBe(5);
            expect(next.items.map(row => row.id)).toEqual([environmentIds.at(-2)]);
            expect(selectedRows).toEqual([2, 3]);
        });
    });

    it.each(['plain', 'e2ee'] as const)('opens Account-owned Environment and Link content for a Team Source audience in %s mode', async mode => {
        const owner = await createEncryptionFixtureAccount(mode);
        const member = await createEncryptionFixtureAccount(mode);
        const team = await db.team.create({ data: { name: 'Source content readers' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: member.id, role: 'member' },
        ] });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Source content readers', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId: randomUUID(),
            metadata: mode === 'plain' ? encodePlainMachineStoredContent({}) : '{}',
            ...(mode === 'plain' ? { dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER) } : {}) } });
        const contentKeys = new Map<string, { dataKey: Uint8Array<ArrayBuffer>; ownerEnvelope: Uint8Array<ArrayBuffer> }>();
        async function content(kind: string, body: unknown) {
            const dataKey = new Uint8Array(nacl.randomBytes(32));
            const seal = async (value: unknown) => mode === 'plain'
                ? privacyKit.decodeBase64(encodePlainArtifactStoredContent(value))
                : new Uint8Array(await sealSessionDataKeyBundleV0(value, dataKey));
            const keyFields = await artifactKeyFields(mode, owner.id, dataKey);
            const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(), kind: `v1:other:${kind}`,
                header: await seal({ kind, title: 'Source content readers' }),
                body: await seal({ body: JSON.stringify(body) }), ...keyFields });
            if (!artifact.ok) throw new Error(artifact.error);
            if (mode === 'e2ee') contentKeys.set(artifact.artifact.id, { dataKey, ownerEnvelope: new Uint8Array(keyFields.dataEncryptionKey) });
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        }
        const environmentContent = await content('deployment-environment.v1', createDeploymentEnvironmentDetailV1().content);
        const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner.id, {
            serverId, projectSourceId: source.source.id, requestKey: randomUUID(), protection: 'nonProduction',
            purpose: 'standard', deployerMode: 'managers', controllerMachineId: machine.id, ...environmentContent,
        }));
        if (!environment.ok) throw new Error(environment.error);
        const linkContent = await content('deployment-target-link.v1', {});
        const link = await inTx(tx => linkDeploymentTargetInTx(tx, owner.id, { serverId,
            environmentId: environment.environmentId, expectedRevision: environment.revision, requestKey: randomUUID(),
            role: 'runtime', targetId: 'own-server', machines: [{ machineId: machine.id, installationId: machine.installationId! }],
            ...linkContent }));
        if (!link.ok) throw new Error(link.error);
        const artifactIds = [environmentContent.contentArtifactId, linkContent.contentArtifactId];
        const headers = (actorAccountId: string) => inTx(tx => readArtifactHeadersForCallerInTx(tx, { actorAccountId, artifactIds }));
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); artifactsRoutes(app); }, async app => {
            const read = (accountId: string) => app.inject({ method: 'GET',
                url: `/v1/deployments/environments/${environment.environmentId}?serverId=${serverId}`,
                headers: { 'x-test-user-id': accountId } });
            expect((await read(owner.id)).statusCode).toBe(200);
            expect((await headers(owner.id)).map(item => item.read.ok)).toEqual([true, true]);
            expect((await read(member.id)).statusCode).toBe(404);
            const shared = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId,
                sourceId: source.source.id, expectedRevision: source.source.revision,
                patch: { audience: [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }] } }));
            expect(shared).toMatchObject({ ok: true });
            if (!shared.ok) throw new Error(shared.error);
            const list = async (accountId: string) => {
                const response = await app.inject({ method: 'GET',
                    url: `/v1/deployments/environments?${new URLSearchParams({ serverId, projectSourceId: source.source.id, includeTotal: 'true' })}`,
                    headers: { 'x-test-user-id': accountId } });
                expect(response.statusCode).toBe(200);
                return DeploymentEnvironmentListResultV1Schema.parse(response.json());
            };
            expect(await list(owner.id)).toMatchObject({ ok: true, items: [{ id: environment.environmentId }], totalCount: 1 });
            const readArtifact = (artifactId: string) => app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}`,
                headers: { 'x-test-user-id': member.id } });
            if (mode === 'e2ee') {
                expect((await headers(member.id)).map(item => item.read.ok ? 'ok' : item.read.error))
                    .toEqual(['artifact_content_unavailable', 'artifact_content_unavailable']);
                expect((await read(member.id)).json()).toMatchObject({ ok: false, error: 'deployment_content_unavailable' });
                expect(await list(member.id)).toMatchObject({ ok: true, items: [], nextCursor: null, totalCount: 0 });
                for (const [artifactId, keys] of contentKeys) {
                    await runArtifactRecipientKeyPreparationV1({ artifactId, dataKey: keys.dataKey,
                        openedDataEncryptionKey: privacyKit.encodeBase64(keys.ownerEnvelope), randomBytes: nacl.randomBytes, homeId: serverId,
                        actor: { accountId: owner.id }, readAdmission: () => ({ admits: () => true, contentPurpose: 'artifact', privateDetails: true }),
                        readCensus: async () => {
                            const result = await inTx(tx => readArtifactRecipientCensusInTx(tx, { actorAccountId: owner.id, artifactId }));
                            if (!result.ok) throw new Error(result.error);
                            return result.value;
                        },
                        commit: async input => {
                            const result = await inTx(tx => commitArtifactRecipientKeyEnvelopesInTx(tx, { ...input, actorAccountId: owner.id }));
                            if (!result.ok) throw new Error(result.error);
                            return result.value;
                        },
                    });
                }
            }
            expect(await list(member.id)).toMatchObject({ ok: true, items: [{ id: environment.environmentId }], nextCursor: null, totalCount: 1 });
            const observedHeaders = await headers(member.id);
            for (const item of observedHeaders) {
                const access = await inTx(tx => resolveArtifactAccessInTx(tx, { actorAccountId: member.id, artifactId: item.artifactId }));
                expect.soft({ artifactId: item.artifactId, header: item.read.ok ? 'ok' : item.read.error,
                    access: access?.level ?? null }).toMatchObject({ header: 'ok', access: 'view' });
            }
            const memberRead = await read(member.id);
            const result = memberRead.json();
            expect.soft({ status: memberRead.statusCode, result: result.ok ? 'ok' : result.error,
                targetLinkIds: result.targetLinks?.map((target: { id: string }) => target.id) })
                .toMatchObject({ status: 200, result: 'ok', targetLinkIds: [link.targetLinkId] });
            expect(await db.artifactGrant.count({ where: { principalKind: 'team', artifactId: { in: artifactIds } } })).toBe(0);
            for (const artifactId of artifactIds) expect((await readArtifact(artifactId)).statusCode).toBe(200);
            expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId: member.id,
                artifactId: artifactIds[0]!, principal: { kind: 'team', teamId: team.id }, accessLevel: 'view' })))
                .toMatchObject({ ok: false, error: 'artifact_access_forbidden' });
            const withdrawn = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId,
                sourceId: source.source.id, expectedRevision: shared.source.revision, patch: { audience: [] } }));
            if (!withdrawn.ok) throw new Error(withdrawn.error);
            expect(await inTx(tx => resolveProjectSourceAudiencesInTx(tx, [shared.source, withdrawn.source])))
                .toEqual([expect.arrayContaining([owner.id, member.id]), [owner.id]]);
            expect(await inTx(tx => resolveProjectSourceAudienceInTx(tx, [shared.source, withdrawn.source])))
                .toEqual(expect.arrayContaining([owner.id, member.id]));
            expect((await read(member.id)).statusCode).toBe(404);
            for (const artifactId of artifactIds) expect((await readArtifact(artifactId)).statusCode).toBe(404);
            for (const artifactId of artifactIds) {
                expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId: owner.id, artifactId,
                    principal: { kind: 'team', teamId: team.id }, accessLevel: 'view' }))).toMatchObject({ ok: true });
                expect((await readArtifact(artifactId)).statusCode).toBe(200);
                // The Environment document alone opens no Environment; sharing a Link's document shares that Link (5b9bddadf03).
                if (artifactId === artifactIds[0]) expect((await read(member.id)).statusCode).toBe(404);
            }
            const linkShared = await read(member.id);
            expect(linkShared.statusCode, linkShared.body).toBe(200);
            expect(linkShared.json()).toMatchObject({ environment: { contentRedacted: true }, targetLinks: [{ id: link.targetLinkId }] });
            const restored = await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId,
                sourceId: source.source.id, expectedRevision: withdrawn.source.revision,
                patch: { audience: [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }] } }));
            if (!restored.ok) throw new Error(restored.error);
            expect((await read(member.id)).statusCode).toBe(200);
            expect(await inTx(tx => updateProjectSourceInTx(tx, owner.id, { serverId, sourceId: source.source.id,
                expectedRevision: restored.source.revision, patch: { audience: [] } }))).toMatchObject({ ok: true });
            for (const artifactId of artifactIds) expect((await readArtifact(artifactId)).statusCode).toBe(200);
        });
    });

    it.each(['Domains', 'Data'] as const)(
        'retains the Home mismatch cause on the Account %s page without exposing it publicly', async page => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const listPage = (homeId: string) => page === 'Domains'
                ? inTx(tx => listDeploymentDomainPageInTx(tx, owner.id, { serverId: homeId }))
                : inTx(tx => listDeploymentDataPageInTx(tx, owner.id, { serverId: homeId }));
            expect(await listPage(serverId)).toMatchObject({ ok: true });
            const failure = await listPage(`srv_${'x'.repeat(32)}`);
            expect(failure).toEqual({ ok: false, error: 'deployment_unavailable' });
            expect(readActionOutputDiagnostic(failure)).toMatchObject({
                phase: 'deployment.account.page.server', causeKind: 'server_mismatch',
            });
        },
    );

    it('returns admitted Project Source names and the same Domain Artifact ids from both Project and Environment reads', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Saved domain Project', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
        const content = async (kind: string) => {
            const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(), kind: `v1:other:${kind}`,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Account page' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const environment = await db.deploymentEnvironment.create({ data: { id: randomUUID(), projectSourceId: source.source.id,
            createdByAccountId: owner.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: machine.id, ...await content('deployment-environment.v1') } });
        const target = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
            createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'configured', ...await content('deployment-target-link.v1') } });
        const domainBase = { environmentId: environment.id, targetLinkId: target.id, createdByAccountId: owner.id };
        const pending = await db.deploymentDomain.create({ data: { ...domainBase,
            state: 'pending', ...await content('deployment-domain.v1') } });
        const warning = await db.deploymentDomain.create({ data: { ...domainBase,
            state: 'warning', ...await content('deployment-domain.v1') } });
        await db.deploymentDomain.create({ data: { ...domainBase,
            state: 'active', deletedAt: new Date(), ...await content('deployment-domain.v1') } });
        const page = await inTx(tx => listDeploymentDomainPageInTx(tx, owner.id, { serverId }));
        expect(page).toMatchObject({ ok: true, projectSources: [{ id: source.source.id, name: source.source.name }],
            items: [{ environment: { id: environment.id } }, { environment: { id: environment.id } }] });
        const project = await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id, { serverId, projectSourceId: source.source.id }));
        const exact = await inTx(tx => listDeploymentDomainsInTx(tx, owner.id, { serverId, environmentId: environment.id }));
        if (!project.ok || !exact.ok || !('liveAddressDomains' in project)) throw new Error('Expected both admitted Domain reads');
        expect(project.liveAddressDomains?.map(item => item.contentArtifactId))
            .toEqual(exact.domains.map(item => item.contentArtifactId));
        expect(new Set(exact.domains.map(item => item.contentArtifactId)))
            .toEqual(new Set([pending.contentArtifactId, warning.contentArtifactId]));
    });

    it('scopes Account Domain pages to domainIds before pagination and binds continuation cursors to that set', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Scoped domain Project', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
        const content = async (kind: string) => {
            const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(), kind: `v1:other:${kind}`,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Scoped page' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const environment = await db.deploymentEnvironment.create({ data: { id: randomUUID(), projectSourceId: source.source.id,
            createdByAccountId: owner.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: machine.id, ...await content('deployment-environment.v1') } });
        const target = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
            createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'configured', ...await content('deployment-target-link.v1') } });
        const created: { contentArtifactId: string }[] = [];
        for (const id of ['dom-a', 'dom-b', 'dom-c', 'dom-d']) {
            const domainContent = await content('deployment-domain.v1');
            await db.deploymentDomain.create({ data: { id, environmentId: environment.id,
                targetLinkId: target.id, createdByAccountId: owner.id, state: 'active', ...domainContent } });
            created.push(domainContent);
        }
        const first = await inTx(tx => listDeploymentDomainPageInTx(tx, owner.id,
            { serverId, domainIds: ['dom-d', 'dom-b'], limit: 1 } as never));
        expect(first).toMatchObject({ ok: true, items: [{ domain: { id: 'dom-b' } }], nextCursor: expect.any(String) });
        if (!first.ok || !first.nextCursor) throw new Error('Expected scoped Domain continuation');
        const nextCursor = first.nextCursor;
        expect(first.artifacts.some(item => item.id === created[0]!.contentArtifactId)).toBe(false);
        expect(first.artifacts.some(item => item.id === created[2]!.contentArtifactId)).toBe(false);
        // Same set in different order is canonicalized to the same cursor scope.
        const second = await inTx(tx => listDeploymentDomainPageInTx(tx, owner.id,
            { serverId, domainIds: ['dom-b', 'dom-d'], limit: 1, cursor: nextCursor } as never));
        expect(second).toMatchObject({ ok: true, items: [{ domain: { id: 'dom-d' } }], nextCursor: null });
        // Cursor from a scoped query cannot be replayed on an unscoped query or a different domainIds set.
        expect(await inTx(tx => listDeploymentDomainPageInTx(tx, owner.id, { serverId, cursor: nextCursor })))
            .toMatchObject({ ok: false, error: 'deployment_invalid' });
        expect(await inTx(tx => listDeploymentDomainPageInTx(tx, owner.id,
            { serverId, domainIds: ['dom-a', 'dom-b'], cursor: nextCursor } as never)))
            .toMatchObject({ ok: false, error: 'deployment_invalid' });
        // An un-admitted foreign probeId alongside an ownedId with limit=1 must neither hide ownedId nor leak existence via nextCursor.
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreignSource = await inTx(tx => createProjectSourceInTx(tx, foreign.id,
            { serverId, requestKey: randomUUID(), name: 'Foreign domain Project', audience: [] }));
        if (!foreignSource.ok) throw new Error(foreignSource.error);
        const foreignMachine = await db.machine.create({ data: { id: randomUUID(), accountId: foreign.id, metadata: '{}' } });
        const foreignContent = async (kind: string) => {
            const artifact = await createArtifact({ actorUserId: foreign.id, artifactId: randomUUID(), kind: `v1:other:${kind}`,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Foreign page' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const foreignEnv = await db.deploymentEnvironment.create({ data: { id: randomUUID(), projectSourceId: foreignSource.source.id,
            createdByAccountId: foreign.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: foreignMachine.id, ...await foreignContent('deployment-environment.v1') } });
        const foreignTarget = await db.deploymentTargetLink.create({ data: { environmentId: foreignEnv.id,
            createdByAccountId: foreign.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'configured', ...await foreignContent('deployment-target-link.v1') } });
        await db.deploymentDomain.create({ data: { id: 'dom-0-probe', environmentId: foreignEnv.id,
            targetLinkId: foreignTarget.id, createdByAccountId: foreign.id, state: 'active', ...await foreignContent('deployment-domain.v1') } });
        await db.deploymentDomain.create({ data: { id: 'dom-z-probe', environmentId: foreignEnv.id,
            targetLinkId: foreignTarget.id, createdByAccountId: foreign.id, state: 'active', ...await foreignContent('deployment-domain.v1') } });
        expect(await inTx(tx => listDeploymentDomainPageInTx(tx, owner.id,
            { serverId, domainIds: ['dom-0-probe', 'dom-b'], limit: 1 })))
            .toMatchObject({ ok: true, items: [{ domain: { id: 'dom-b' } }], nextCursor: null });
        expect(await inTx(tx => listDeploymentDomainPageInTx(tx, owner.id,
            { serverId, domainIds: ['dom-b', 'dom-z-probe'], limit: 1 })))
            .toMatchObject({ ok: true, items: [{ domain: { id: 'dom-b' } }], nextCursor: null });
        expect(await inTx(tx => listDeploymentDomainPageInTx(tx, owner.id,
            { serverId, domainIds: ['dom-0-probe'], limit: 1 })))
            .toMatchObject({ ok: true, items: [], nextCursor: null });
    });

    it('carries the serving receipt and current Domains without widening exact Environment header reads', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Serving inventory', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: '{}', installationId: randomUUID() } });
        const content = async (kind: string) => {
            const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(), kind: `v1:other:${kind}`,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Serving page' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
            createdByAccountId: owner.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: machine.id, ...await content('deployment-environment.v1') } });
        const target = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
            createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'deployed', ...await content('deployment-target-link.v1'),
            machines: { create: { machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' } } } });
        const receipt = async (state: string, requestedAt: number) => db.deployment.create({ data: {
            environmentId: environment.id, targetLinkId: target.id, operation: 'deploy', state, requestedAt: new Date(requestedAt),
            requestedByAccountId: owner.id, requestKey: randomUUID(), actionOperationId: randomUUID(), ...await content('deployment-receipt.v1') } });
        const serving = await receipt('succeeded', 1000);
        const latest = await receipt('failed', 2000);
        await db.deploymentTargetLink.update({ where: { id: target.id }, data: { activeDeploymentId: serving.id } });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: target.id } });
        const domainBase = { environmentId: environment.id, targetLinkId: target.id, createdByAccountId: owner.id,
            state: 'active', ...await content('deployment-domain.v1') };
        const domain = await db.deploymentDomain.create({ data: domainBase });
        const removed = await db.deploymentDomain.create({ data: { ...domainBase, deletedAt: new Date() } });
        const page = await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id, { serverId, projectSourceId: source.source.id }));
        expect(page).toMatchObject({ ok: true, currentDeployments: [{ id: latest.id }],
            runtimeTargetLinks: [{ id: target.id }], servingDeployments: [{ id: serving.id }], liveAddressDomains: [{ id: domain.id }] });
        if (!page.ok) throw new Error(page.error);
        expect(JSON.stringify(page)).not.toContain(removed.id);
        const queries: string[] = [];
        const stop = observeSqliteRequests({ before: query => { if (query.model) queries.push(query.model); } });
        const exact = await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id,
            { serverId, projectSourceId: source.source.id, environmentIds: [environment.id] })).finally(stop);
        expect(exact).toMatchObject({ ok: true, items: [{ id: environment.id }], currentDeployments: [] });
        expect(exact).not.toHaveProperty('servingDeployments');
        expect(exact).not.toHaveProperty('liveAddressDomains');
        expect(queries.filter(model => model === 'Deployment' || model === 'DeploymentDomain')).toEqual([]);
        // A malformed retained link must not turn the owner's partial page into
        // an unmatched serving receipt that strict readers reject wholesale.
        await db.deploymentTargetLink.update({ where: { id: target.id }, data: { updatedAt: new Date(-1) } });
        const partial = await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id,
            { serverId, projectSourceId: source.source.id }));
        expect(partial).toMatchObject({ ok: true, coverage: 'partial', items: [{ id: environment.id }],
            runtimeTargetLinks: [], servingDeployments: [], currentDeployments: [{ id: latest.id }] });
    });

    it('projects the page’s admitted live data links for the Move picker in a fixed number of reads', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Move destinations', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id,
            metadata: '{}', installationId: randomUUID() } });
        const content = async (kind: string, accountId = owner.id) => {
            const artifact = await createArtifact({ actorUserId: accountId, artifactId: randomUUID(), kind: `v1:other:${kind}`,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Move page' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        // Each Environment serves on its own Machine and may keep one managed data link (the live #204 App shape).
        const environment = async (data: 'managed' | 'foreign' | 'detached' | 'none') => {
            const row = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
                createdByAccountId: owner.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                controllerMachineId: machine.id, ...await content('deployment-environment.v1') } });
            const runtime = await db.deploymentTargetLink.create({ data: { environmentId: row.id, createdByAccountId: owner.id,
                role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer', state: 'configured',
                ...await content('deployment-target-link.v1'),
                machines: { create: { machineId: machine.id, installationId: machine.installationId!, position: 0, state: 'active' } } } });
            await db.deploymentEnvironment.update({ where: { id: row.id }, data: { runtimeTargetLinkId: runtime.id } });
            const link = data === 'none' ? null : await db.deploymentTargetLink.create({ data: { environmentId: row.id,
                createdByAccountId: owner.id, role: 'data', sourceKind: 'plugin', pluginId: 'happier.deploy.neon',
                contributionLocalId: 'database', targetKind: 'neon', state: 'configured',
                ...(data === 'detached' ? { detachedAt: new Date() } : {}),
                ...await content('deployment-target-link.v1', data === 'foreign' ? stranger.id : owner.id) } });
            return { id: row.id, link: link?.id ?? null };
        };
        const managed = await environment('managed');
        const foreign = await environment('foreign');
        const detached = await environment('detached');
        const native = await environment('none');
        const queries: string[] = [];
        const read = async () => {
            let body: unknown;
            await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
                const stop = observeSqliteRequests({ before: query => { if (query.model) queries.push(`${query.model}.${query.action}`); } });
                try {
                    const response = await app.inject({ method: 'GET', headers: { 'x-test-user-id': owner.id },
                        url: `/v1/deployments/environments?${new URLSearchParams({ serverId, projectSourceId: source.source.id, dataTargetLinks: 'true' })}` });
                    expect(response.statusCode, response.body).toBe(200);
                    body = response.json();
                } finally { stop(); }
            });
            const page = DeploymentEnvironmentListResultV1Schema.parse(body);
            if (!page.ok) throw new Error(page.error);
            return page;
        };
        const page = await read();
        expect(page.items.map(row => row.id).sort()).toEqual([managed.id, foreign.id, detached.id, native.id].sort());
        // A link whose content the requester may not read stays hidden; retained custody is not a destination.
        expect(page.dataTargetLinks?.map(link => link.id)).toEqual([managed.link]);
        expect(JSON.stringify(page)).not.toContain(foreign.link!);
        expect(JSON.stringify(page)).not.toContain(detached.link!);
        const fixedReads = queries.length;
        queries.length = 0;
        for (let index = 0; index < 3; index++) await environment('managed');
        const larger = await read();
        expect(larger.dataTargetLinks).toHaveLength(4);
        expect(queries, 'opening the picker costs the same reads for a larger page').toHaveLength(fixedReads);
        const ordinary = await inTx(tx => listDeploymentEnvironmentsInTx(tx, owner.id, { serverId, projectSourceId: source.source.id }));
        expect(ordinary).not.toHaveProperty('dataTargetLinks');
    });

    it('scopes Account Data and Domains pages to actor-accessible ProjectSources before pagination without scanning foreign rows', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const ownerSource = await inTx(tx => createProjectSourceInTx(tx, owner.id,
            { serverId, requestKey: randomUUID(), name: 'Owner scoped Project', audience: [] }));
        const foreignSource = await inTx(tx => createProjectSourceInTx(tx, foreign.id,
            { serverId, requestKey: randomUUID(), name: 'Foreign noisy Project', audience: [] }));
        if (!ownerSource.ok || !foreignSource.ok) throw new Error('Expected ProjectSources');
        const ownerMachine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
        const foreignMachine = await db.machine.create({ data: { id: randomUUID(), accountId: foreign.id, metadata: '{}' } });
        const content = async (accountId: string, kind: string) => {
            const artifact = await createArtifact({ actorUserId: accountId, artifactId: randomUUID(), kind: `v1:other:${kind}`,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Tenant scoped' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };
        const foreignDomainIds: string[] = [];
        for (let index = 0; index < 8; index++) {
            const envId = `000-foreign-env-${String(index).padStart(2, '0')}-${randomUUID()}`;
            const domId = `000-foreign-dom-${String(index).padStart(2, '0')}-${randomUUID()}`;
            foreignDomainIds.push(domId);
            await db.deploymentEnvironment.create({ data: { id: envId, projectSourceId: foreignSource.source.id,
                createdByAccountId: foreign.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                controllerMachineId: foreignMachine.id, ...await content(foreign.id, 'deployment-environment.v1') } });
            const target = await db.deploymentTargetLink.create({ data: { environmentId: envId,
                createdByAccountId: foreign.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
                targetKind: 'ownServer', state: 'configured', ...await content(foreign.id, 'deployment-target-link.v1') } });
            await db.deploymentDomain.create({ data: { id: domId, environmentId: envId,
                targetLinkId: target.id, createdByAccountId: foreign.id, state: 'active', ...await content(foreign.id, 'deployment-domain.v1') } });
        }
        const ownerEnvId = `zzz-owner-env-${randomUUID()}`;
        const ownerDomId = `zzz-owner-dom-${randomUUID()}`;
        await db.deploymentEnvironment.create({ data: { id: ownerEnvId, projectSourceId: ownerSource.source.id,
            createdByAccountId: owner.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            controllerMachineId: ownerMachine.id, ...await content(owner.id, 'deployment-environment.v1') } });
        const ownerTarget = await db.deploymentTargetLink.create({ data: { environmentId: ownerEnvId,
            createdByAccountId: owner.id, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
            targetKind: 'ownServer', state: 'configured', ...await content(owner.id, 'deployment-target-link.v1') } });
        await db.deploymentDomain.create({ data: { id: ownerDomId, environmentId: ownerEnvId,
            targetLinkId: ownerTarget.id, createdByAccountId: owner.id, state: 'active', ...await content(owner.id, 'deployment-domain.v1') } });

        // Owner sees their own row on the first page with nextCursor: null even when foreign IDs sort ahead.
        const dataPage = await inTx(tx => listDeploymentDataPageInTx(tx, owner.id, { serverId, limit: 2 }));
        expect(dataPage).toMatchObject({ ok: true, items: [{ environment: { id: ownerEnvId } }], nextCursor: null });
        const domainPage = await inTx(tx => listDeploymentDomainPageInTx(tx, owner.id, { serverId, limit: 2 }));
        expect(domainPage).toMatchObject({ ok: true, items: [{ domain: { id: ownerDomId } }], nextCursor: null });

        // Outsider with zero accessible ProjectSources gets an empty page with nextCursor: null and zero Deployment* findMany reads.
        const outsiderQueries: string[] = [];
        const stopOutsider = observeSqliteRequests({ before: query => {
            if (query.model) outsiderQueries.push(`${query.model}.${query.action}`);
        } });
        try {
            const outsiderData = await inTx(tx => listDeploymentDataPageInTx(tx, outsider.id, { serverId, limit: 2 }));
            expect(outsiderData).toMatchObject({ ok: true, items: [], nextCursor: null });
            const outsiderDomains = await inTx(tx => listDeploymentDomainPageInTx(tx, outsider.id, { serverId, limit: 2 }));
            expect(outsiderDomains).toMatchObject({ ok: true, items: [], nextCursor: null });
        } finally { stopOutsider(); }
        expect(outsiderQueries.filter(q => q.startsWith('DeploymentEnvironment.') || q.startsWith('DeploymentDomain.'))).toEqual([]);

        // Scoped domainIds with many foreign IDs before the owned ID resolves in one bounded pass (not O(foreign / limit) loops).
        const scopedQueries: string[] = [];
        const stopScoped = observeSqliteRequests({ before: query => {
            if (query.model) scopedQueries.push(`${query.model}.${query.action}`);
        } });
        try {
            const scoped = await inTx(tx => listDeploymentDomainPageInTx(tx, owner.id,
                { serverId, domainIds: [...foreignDomainIds, ownerDomId], limit: 1 }));
            expect(scoped).toMatchObject({ ok: true, items: [{ domain: { id: ownerDomId } }], nextCursor: null });
        } finally { stopScoped(); }
        expect(scopedQueries.filter(q => q === 'DeploymentDomain.findMany')).toHaveLength(1);
    });

    it('scopes listDeploymentEnvironments to actor-accessible ProjectSources and Link grants in SQL without scanning foreign-tenant rows', async () => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Multi-tenant env scope team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: foreign.id, role: 'owner' },
            { teamId: team.id, accountId: actor.id, role: 'member' },
        ] });

        const personalSource = await inTx(tx => createProjectSourceInTx(tx, actor.id,
            { serverId, requestKey: randomUUID(), name: 'Actor personal source', audience: [] }));
        const teamSource = await inTx(tx => createProjectSourceInTx(tx, foreign.id,
            { serverId, requestKey: randomUUID(), name: 'Team shared source',
                audience: [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }] }));
        const foreignSource = await inTx(tx => createProjectSourceInTx(tx, foreign.id,
            { serverId, requestKey: randomUUID(), name: 'Foreign noisy source', audience: [] }));
        if (!personalSource.ok || !teamSource.ok || !foreignSource.ok) throw new Error('Expected ProjectSources');

        const actorMachine = await db.machine.create({ data: { id: randomUUID(), accountId: actor.id, metadata: '{}' } });
        const foreignMachine = await db.machine.create({ data: { id: randomUUID(), accountId: foreign.id, metadata: '{}' } });
        const makeContent = async (accountId: string, kind: string) => {
            const artifact = await createArtifact({ actorUserId: accountId, artifactId: randomUUID(), kind: `v1:other:${kind}`,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Tenant env scope' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            return { contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };

        // Seed 150 foreign-tenant Environments with newest IDs (sort ahead of actor rows under ORDER BY id DESC).
        const foreignEnvContent = await makeContent(foreign.id, 'deployment-environment.v1');
        const foreignEnvRows = Array.from({ length: 150 }, (_, index) => ({
            id: `zzz-foreign-mt-${String(index).padStart(4, '0')}-${randomUUID()}`,
            projectSourceId: foreignSource.source.id,
            createdByAccountId: foreign.id,
            protection: 'nonProduction',
            purpose: 'standard',
            deployerMode: 'managers',
            controllerMachineId: foreignMachine.id,
            ...foreignEnvContent,
        }));
        await db.deploymentEnvironment.createMany({ data: foreignEnvRows });

        // Seed 3 actor-accessible Environments with older IDs:
        // 1) Personal owned ProjectSource
        const personalEnvId = `aaa-actor-personal-${randomUUID()}`;
        await db.deploymentEnvironment.create({ data: {
            id: personalEnvId,
            projectSourceId: personalSource.source.id,
            createdByAccountId: actor.id,
            protection: 'nonProduction',
            purpose: 'standard',
            deployerMode: 'managers',
            controllerMachineId: actorMachine.id,
            ...await makeContent(actor.id, 'deployment-environment.v1'),
        } });

        // 2) Team-shared ProjectSource
        const teamEnvId = `aaa-actor-team-${randomUUID()}`;
        await db.deploymentEnvironment.create({ data: {
            id: teamEnvId,
            projectSourceId: teamSource.source.id,
            createdByAccountId: foreign.id,
            protection: 'nonProduction',
            purpose: 'standard',
            deployerMode: 'managers',
            controllerMachineId: foreignMachine.id,
            ...await makeContent(foreign.id, 'deployment-environment.v1'),
        } });

        // 3) Link-grant-only Environment on foreign ProjectSource
        const linkEnvId = `aaa-actor-link-${randomUUID()}`;
        await db.deploymentEnvironment.create({ data: {
            id: linkEnvId,
            projectSourceId: foreignSource.source.id,
            createdByAccountId: foreign.id,
            protection: 'nonProduction',
            purpose: 'standard',
            deployerMode: 'managers',
            controllerMachineId: foreignMachine.id,
            ...await makeContent(foreign.id, 'deployment-environment.v1'),
        } });
        const linkContent = await makeContent(foreign.id, 'deployment-target-link.v1');
        await db.deploymentTargetLink.create({ data: {
            environmentId: linkEnvId,
            createdByAccountId: foreign.id,
            role: 'runtime',
            sourceKind: 'host',
            hostTargetId: 'own-server',
            targetKind: 'ownServer',
            state: 'configured',
            ...linkContent,
        } });
        await db.artifactGrant.create({ data: {
            artifactId: linkContent.contentArtifactId,
            principalKind: 'account',
            accountId: actor.id,
            accessLevel: 'view',
            createdByAccountId: foreign.id,
        } });

        // Actor lists environments with limit=10 and includeTotal=true: must NOT scan 150 foreign rows!
        const actorEnvQueries: string[] = [];
        const stopActor = observeSqliteRequests({ before: request => {
            if (request.model === 'DeploymentEnvironment' && request.action === 'findMany') {
                actorEnvQueries.push(`${request.model}.${request.action}`);
            }
        } });
        let actorResult: Awaited<ReturnType<typeof listDeploymentEnvironmentsInTx>>;
        try {
            actorResult = await inTx(tx => listDeploymentEnvironmentsInTx(tx, actor.id, {
                serverId, limit: 10, includeTotal: true,
            }));
        } finally { stopActor(); }

        expect(actorResult.ok).toBe(true);
        if (!actorResult.ok) throw new Error(actorResult.error);
        expect(actorResult.items.map(item => item.id).sort()).toEqual([linkEnvId, personalEnvId, teamEnvId].sort());
        expect(actorResult).toMatchObject({ totalCount: 3, nextCursor: null });
        expect(actorEnvQueries.length, 'must scope DeploymentEnvironment in SQL without multi-batch foreign-tenant scan').toBeLessThanOrEqual(2);

        // Outsider with zero accessible ProjectSources and zero Link grants performs 0 DeploymentEnvironment reads.
        const outsiderEnvQueries: string[] = [];
        const stopOutsider = observeSqliteRequests({ before: request => {
            if (request.model === 'DeploymentEnvironment' && request.action === 'findMany') {
                outsiderEnvQueries.push(`${request.model}.${request.action}`);
            }
        } });
        let outsiderResult: Awaited<ReturnType<typeof listDeploymentEnvironmentsInTx>>;
        try {
            outsiderResult = await inTx(tx => listDeploymentEnvironmentsInTx(tx, outsider.id, {
                serverId, limit: 10, includeTotal: true,
            }));
        } finally { stopOutsider(); }
        expect(outsiderResult).toMatchObject({ ok: true, items: [], totalCount: 0, nextCursor: null });
        expect(outsiderEnvQueries).toHaveLength(0);
    });

});
