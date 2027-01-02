import { createHash, randomBytes, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { io as ioClient, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    ArtifactHttpReadV1Schema,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    buildAccountStoredContentCompatibilitySocketAuthV1,
    createActionExecutor,
    decodePlainArtifactStoredContent,
    encodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import { artifactPublicCopyIdentityV1, deriveArtifactPublicPageIdentityV1 } from '@happier-dev/protocol/actions/executor/workflowPublicLinkCopy';
import {
    DESIGN_WORK_ARTIFACT_KIND_V1,
    WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
    WORKFLOW_PUBLICATION_INDEXED_KIND_V1,
    tryDeriveArtifactStoredKindV1,
} from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    COMMUNITY_INDEX_HTTP_PATH_V1,
    CommunityIndexPublishInputV1Schema,
    createHappierCommunitySourceV1,
    HAPPIER_COMMUNITY_SOURCE_ID,
    createRegistryHostV1,
    listRegistrySourcesV1,
} from '@happier-dev/protocol/registries';
import { REGISTRY_ITEMS_READ_ACTION_ID_V1, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';
import * as design from '@happier-dev/plugins-design/manifest';
import { DESIGN_ACTION_IDS, readHomeDesignPreviewWorkArtifactId } from '@happier-dev/plugins-design';
import { freezePublishedDesignArtifactV1 } from '@happier-dev/plugins-design/published-content';
import * as privacyKit from 'privacy-kit';
import { WorkBoardV1Schema, buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';
import {
    WorkflowDefinitionArtifactBodyV1ReadSchema,
    WorkflowDefinitionArtifactHeaderV1Schema,
    WorkflowDefinitionImportResultV1Schema,
    WorkflowDefinitionV1Schema,
} from '@happier-dev/protocol/workflows';
import { openPlainArtifactRevisionDetailsV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { ArtifactActionIdV1Schema, ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { projectPortableWorkflowDefinitionV1 } from '@happier-dev/protocol/registries/registryWorkflowPublicationV1';
import {
    PublicShareReviewCommentResultV1Schema,
    StoredContentPublicShareCreateResponseV1Schema,
    StoredContentPublicShareReadResponseV1Schema,
    buildStoredContentPublicShareUrlV1,
    generateStoredContentPublicShareMaterialV1,
} from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { createCliActionDeps } from '../../../../../../cli/src/session/actions/createCliActionDeps';
import { buildWorkflowImportLink, readWorkflowImportLink } from '../../../../../../ui/sources/components/workflows/preview/workflowImportLink';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { startSocket } from '@/app/api/socket';
import type { Fastify as AppFastify } from '@/app/api/types';
import { accountRoutes } from '../account/accountRoutes';
import { registerCommunityIndexRoutes } from '../communityIndex/registerCommunityIndexRoutes';
import { artifactsRoutes } from './artifactsRoutes';
import { publicShareRoutes } from '../share/publicShareRoutes';
import { registerDiscussionRoutes } from '../discussions/registerDiscussionRoutes';
import { pluginDataRoutes } from '../plugins/data/pluginDataRoutes';
import { registerPluginAvailabilityRoutes } from '@/app/plugins/availability/routes';
import { materializePluginCollectionContractsFromManifestTx } from '@/app/plugins/data/collections/contracts';
import { inTx } from '@/storage/inTx';
import { loadPublicShareViewerContent } from '../share/publicShareViewerClient';
import { db } from '@/storage/db';
import { eventRouter } from '@/app/events/eventRouter';
import { resolveServerFeaturePayload } from '@/app/features/catalog/resolveServerFeaturePayload';
import { serverFeatureRegistry } from '@/app/features/catalog/serverFeatureRegistry';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

describe('unified work Actions through CLI, HTTP, SQLite and Socket.IO', () => {
    let harness: LightSqliteHarness;
    let app: AppFastify;
    let origin: string;
    let accountId: string;
    let token: string;
    let socket: Socket;
    let executor: ReturnType<typeof createActionExecutor>;
    const context = { surface: 'cli', authority: 'present_user', bypassApprovals: true } as const;
    const issuedLinks: string[] = [];
    let saveDesignPreviewSource: (source: Readonly<{ id: string; workArtifactId: string }>) => Promise<void>;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-int-action-seams-', initAuth: true,
            initEncrypt: true, initFiles: true, env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
                HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true',
                HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
                HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
                HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.other.test',
                HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1',
            } });
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        accountId = account.id;
        const refs = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest: design.manifest }));
        const ref = refs.find(({ collectionId }) => collectionId === 'preview-sources');
        if (!ref) throw new Error('Missing Design source collection');
        const contract = await db.pluginCollectionContract.findFirstOrThrow({ where: ref });
        await db.accountPluginIntent.create({ data: {
            accountId, pluginId: ref.pluginId, desiredVersion: design.manifest.version, enabled: true,
            offlineUiHosting: 'disabled', writableCollections: [ref], revision: BigInt(1),
        } });
        await db.accountPluginRelease.create({ data: {
            accountId, pluginId: ref.pluginId, version: design.manifest.version,
            archiveDigestSha256: `sha256:${'f'.repeat(64)}`, normalizedManifest: JSON.parse(JSON.stringify(design.manifest)),
            collectionContracts: [...refs], uiSlots: [],
        } });
        saveDesignPreviewSource = async ({ id, workArtifactId }) => {
            await db.pluginCollectionRow.create({ data: {
                ...ref, accountId, rowId: id, revision: 1, contractId: contract.id,
                contentEnvelope: { t: 'plain', v: { workArtifactId } },
                projections: { create: { accountId, pluginId: ref.pluginId, collectionId: ref.collectionId, rowId: id,
                    fieldId: 'id', typedEncodedValue: JSON.stringify(id), rowRevision: 1 } },
            } });
        };
        token = await auth.createToken(accountId, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        enableErrorHandlers(app);
        enableAuthentication(app);
        accountRoutes(app);
        artifactsRoutes(app);
        registerCommunityIndexRoutes(app);
        pluginDataRoutes(app);
        registerPluginAvailabilityRoutes(app);
        publicShareRoutes(app);
        registerDiscussionRoutes(app);
        startSocket(app);
        await app.listen({ port: 0, host: '127.0.0.1' });
        const address = app.server.address();
        if (!address || typeof address === 'string') throw new Error('Expected the HTTP listener');
        origin = `http://127.0.0.1:${address.port}`;
        const actions = createActionExecutor(createCliActionDeps({ token,
            // A new link's secret goes only to the person's terminal, never into the Action result.
            onPublicLinkIssued: link => { issuedLinks.push(link.url); }, credentials: { token, encryption: null },
            serverId: origin, serverHttpBaseUrl: origin, sessionId: '', mode: 'plain', ctx: null,
            resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
                features: resolveServerFeaturePayload(process.env, serverFeatureRegistry) }),
        }));
        executor = { ...actions, execute: (...input) => runWithServerHttpBaseUrl(origin, () => actions.execute(...input)) };
        socket = ioClient(origin, { path: '/v1/updates/', transports: ['websocket'], autoConnect: false, reconnection: false,
            auth: { token, clientType: 'user-scoped', clientPurpose: 'sync',
                ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) } });
        await new Promise<void>((resolve, reject) => {
            socket.once('connect', resolve);
            socket.once('connect_error', reject);
            socket.connect();
        });
        // A connect event precedes server convergence; an admitted packet proves
        // the real middleware has finished binding rooms and handlers.
        await socket.emitWithAck(SOCKET_RPC_EVENTS.CALL, { method: 'neutral.missing', params: {} });
    }, 120_000);

    afterAll(async () => {
        socket?.close();
        try { await app?.close(); } finally {
            eventRouter.clearIo();
            await harness?.close();
        }
    });

    async function readWireArtifact(id: string) {
        const response = await fetch(`${origin}/v1/artifacts/${id}`, { headers: { authorization: `Bearer ${token}` } });
        expect(response.status).toBe(200);
        return ArtifactHttpReadV1Schema.parse(await response.json());
    }

    async function publishReviewBoard() {
        const boardId = randomUUID();
        expect(await executor.execute('boards.apply', { intent: { kind: 'create', board: { id: boardId, name: 'Board review' } } }, context))
            .toMatchObject({ ok: true });
        const issuedCount = issuedLinks.length;
        const result = await executor.execute('artifact.public_link.create', {
            artifactId: boardId, commentMode: 'open', commentVisibility: 'everyone',
        }, context);
        if (!result.ok) throw new Error('Expected a published Board review');
        const { publicShare } = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(result.result);
        const issuedUrl = issuedLinks[issuedCount];
        if (!issuedUrl) throw new Error('Expected a privately delivered link');
        const link = new URL(issuedUrl);
        expect(publicShare.subject.id).not.toBe(boardId);
        return { boardId, publicShare, link };
    }

    it('lists and withdraws a retained direct Board link from the source alongside its frozen link', async () => {
        const { boardId, publicShare: frozen, link } = await publishReviewBoard();
        const lookupId = randomUUID();
        // Direct Board publications could be issued before the frozen-copy policy.
        const retained = await db.publicSessionShare.create({ data: {
            artifactId: boardId, createdByUserId: accountId, keyDerivation: 'fragment_v1',
            tokenHash: createHash('sha256').update(lookupId).digest(),
        } });
        const list = () => executor.execute('artifact.public_link.list', { artifactId: boardId }, context);
        expect.soft(await list()).toMatchObject({ ok: true, result: { publicShares: [
            { id: frozen.id, subject: frozen.subject }, { id: retained.id, subject: { kind: 'artifact', id: boardId } },
        ] } });
        expect(await executor.execute('artifact.public_link.revoke', { artifactId: boardId, shareId: retained.id }, context))
            .toMatchObject({ ok: true, result: { revoked: true } });
        expect(await db.publicSessionShare.findUnique({ where: { id: retained.id } })).toBeNull();
        expect(await list()).toMatchObject({ ok: true, result: { publicShares: [{ id: frozen.id }] } });
        expect((await app.inject({ method: 'GET', url: `/v1/public-shares/${link.pathname.split('/').at(-1)}/content`,
            headers: { host: link.host } })).statusCode).toBe(200);
    });

    it('changes frozen Board link settings from the source ID before opening the same link', async () => {
        const { boardId, publicShare, link } = await publishReviewBoard();
        const expiresAt = Date.now() + 60 * 60 * 1000;
        const result = await executor.execute('artifact.public_link.update', {
            artifactId: boardId, shareId: publicShare.id, expiresAt, maxUses: 5, commentVisibility: 'own_and_replies',
        }, context);
        expect.soft(result, result.ok ? undefined : result.errorCode).toMatchObject({
            ok: true, result: { publicShare: { id: publicShare.id, subject: publicShare.subject,
                expiresAt, maxUses: 5, commentVisibility: 'own_and_replies' } },
        });
        expect.soft(await executor.execute('artifact.public_link.list', { artifactId: boardId }, context)).toMatchObject({
            ok: true, result: { publicShares: [{ id: publicShare.id, expiresAt, maxUses: 5, commentVisibility: 'own_and_replies' }] },
        });
        const opened = await app.inject({ method: 'GET', url: `/v1/public-shares/${link.pathname.split('/').at(-1)}/content`,
            headers: { host: link.host } });
        expect(opened.statusCode).toBe(200);
    });

    it('manages guest comments on a frozen Board link from the source ID', async () => {
        const { boardId, publicShare, link } = await publishReviewBoard();
        const guestPath = `/v1/public-shares/${link.pathname.split('/').at(-1)}`;
        const guestHeaders = { host: link.host, 'x-public-share-guest-secret': randomBytes(32).toString('base64url') };
        expect((await app.inject({ method: 'GET', url: `${guestPath}/content`, headers: guestHeaders })).statusCode).toBe(200);
        const posted = await app.inject({
            method: 'POST', url: `${guestPath}/comments`, headers: guestHeaders,
            payload: { localId: randomUUID(), content: { t: 'plain', v: {
                v: 1, parts: [{ t: 'text', text: 'Looks good' }], publicReview: { name: 'Guest' },
            } } },
        });
        expect(posted.statusCode, posted.body).toBe(200);
        const { id: commentId } = PublicShareReviewCommentResultV1Schema.parse(posted.json()).comment;
        const target = { artifactId: boardId, shareId: publicShare.id };
        const list = () => executor.execute('artifact.public_link.comments.list', target, context);
        const expectResult = (result: Awaited<ReturnType<typeof executor.execute>>) =>
            expect.soft(result, result.ok ? undefined : result.errorCode);
        expectResult(await list()).toMatchObject({
            ok: true, result: { comments: [{ id: commentId, hidden: false, author: 'guest' }] },
        });
        expectResult(await executor.execute('artifact.public_link.comments.reply', {
            ...target, comment: { localId: randomUUID(), replyTo: commentId,
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Thanks' }], publicReview: { name: 'Owner' } } } },
        }, context)).toMatchObject({ ok: true, result: { comment: { replyTo: commentId } } });
        expectResult(await executor.execute('artifact.public_link.comments.set_hidden', {
            ...target, commentId, hidden: true,
        }, context)).toMatchObject({ ok: true, result: { success: true } });
        expect.soft(await list()).toMatchObject({
            ok: true, result: { comments: expect.arrayContaining([
                expect.objectContaining({ id: commentId, hidden: true }),
                expect.objectContaining({ author: 'owner', replyTo: commentId }),
            ]) },
        });
        expectResult(await executor.execute('artifact.public_link.comments.delete', { ...target, commentId }, context))
            .toMatchObject({ ok: true, result: { success: true } });
        expectResult(await list()).toMatchObject({ ok: true, result: { comments: [{
            author: 'owner', content: { parts: [{ t: 'text', text: 'Thanks' }] },
        }] } });
    });

    it('uses the selected Store Design release in another Account and applies a later release to the same Work', async () => {
        const publisher = await db.account.create({ data: { encryptionMode: 'plain' } });
        const publisherToken = await auth.createToken(publisher.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const indexOrigin = 'https://index.example.test';
        const itemId = 'weekly-review-template';
        const kind = 'designTemplate' as const;
        const source = { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId, version: '1.0.0' };
        const newer = { ...source, version: '2.0.0' };
        const payload = (version: string, title: string) => ({ kind, version, contentBase64: privacyKit.encodeBase64(
            freezePublishedDesignArtifactV1(kind, { header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 }, body: JSON.stringify({
                v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'], nodes: { frame: { kind: 'frame', title, children: [] } },
                frames: { frame: { frameId: 'frame', frameRevision: 1, stylesheet: '', styles: {}, layerTree: { roots: [], nodes: {} } } },
                viewports: [], themeModes: [], assets: [],
            }) }),
        ) });
        const listings = `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings`;
        const publish = (url: string, body: object) => app.inject({ method: 'POST', url, payload: body,
            headers: { authorization: `Bearer ${publisherToken}` } });
        const first = await publish(listings, CommunityIndexPublishInputV1Schema.parse({
            slug: itemId, kind, title: 'Weekly review', license: 'CC0-1.0', version: source.version,
            summary: '', markdownDescription: '', galleryKeys: [], tags: [], cover: null, category: null, publisherByline: 'QA Author',
            payload: payload(source.version, 'First layout'),
        }));
        expect(first.statusCode, first.body).toBe(201);
        const second = await publish(`${listings}/${itemId}/versions`, {
            version: newer.version, payload: payload(newer.version, 'Second layout'),
        });
        expect(second.statusCode, second.body).toBe(201);

        const registry = createRegistryHostV1({ host: 'web',
            readSources: async () => listRegistrySourcesV1({
                record: { v: 2, sources: [], disabledSourceIds: [] }, pluginSources: [],
                communitySource: createHappierCommunitySourceV1(indexOrigin),
            }),
            http: {
                getText: async () => { throw new Error('Unexpected text request'); },
                getBytes: async () => { throw new Error('Unexpected byte request'); },
                getJson: async url => {
                    const target = new URL(url);
                    expect(target.origin).toBe(indexOrigin);
                    const response = await app.inject(target.pathname + target.search);
                    expect(response.statusCode, response.body).toBe(200);
                    return { ok: true, fetchedAt: Date.now(), value: response.json() };
                },
            },
        });
        // Bridge the plugin's host transport to the actual registry and CLI Artifact Action executors.
        const execute = (async (id: string, input: unknown) => {
            try {
                if (id === REGISTRY_ITEMS_READ_ACTION_ID_V1) return await registry.execute(id, input);
                const outcome = await executor.execute(ArtifactActionIdV1Schema.parse(id), input, context);
                if (!outcome.ok) throw new Error(JSON.stringify(outcome));
                return outcome.result;
            } catch (error) {
                throw new PluginError({ code: 'test_host_action_failed', message: `${id}: ${String(error)}` });
            }
        }) as ActionsService['execute'];
        const kit = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions: { execute } } });
        const buyer = { accountScope: { serverId: origin, accountId }, surface: 'ui' } as const;
        try {
            const copy = await kit.invokeAction(DESIGN_ACTION_IDS.storeAdopt, { kind, source }, buyer);
            if (!copy || typeof copy !== 'object' || !('artifactId' in copy) || typeof copy.artifactId !== 'string') {
                throw new Error('The Store Action did not create an editable Work');
            }
            const { artifactId } = copy;
            const expectWork = async (version: string, title: string) => {
                const wire = await readWireArtifact(artifactId);
                expect(wire.ownerAccountId).toBe(accountId);
                expect(decodePlainArtifactStoredContent(wire.header)).toMatchObject({
                    kind: DESIGN_WORK_ARTIFACT_KIND_V1, storeLineage: { source: { ...source, version } },
                });
                const opened = decodePlainArtifactStoredContent(wire.body);
                if (!opened || typeof opened !== 'object' || !('body' in opened) || typeof opened.body !== 'string') {
                    throw new Error('Expected the persisted Design Work snapshot');
                }
                expect(JSON.parse(opened.body)).toMatchObject({ nodes: { frame: { title } } });
                return { headerVersion: wire.headerVersion, bodyVersion: wire.bodyVersion };
            };
            const expectedRevision = await expectWork(source.version, 'First layout');
            await kit.invokeAction(DESIGN_ACTION_IDS.restore, { ref: { serverId: origin, artifactId }, expectedRevision,
                store: { kind, source: newer } }, buyer);
            expect((await expectWork(newer.version, 'Second layout')).bodyVersion).toBe(expectedRevision.bodyVersion + 1);
            expect((await app.inject({ url: `/v1/artifacts/${artifactId}`,
                headers: { authorization: `Bearer ${publisherToken}` } })).statusCode).toBe(404);
        } finally { await kit.dispose(); }
    });

    it.each(['App-selected source', 'CLI-selected source'] as const)(
        'withdraws a direct preview link using the %s when its stored Design is deleted', async source => {
        const execute = (async (id: string, input: unknown) => {
            const result = await executor.execute(ArtifactActionIdV1Schema.parse(id), input, context);
            if (!result.ok) throw new PluginError({ code: 'test_host_action_failed', message: JSON.stringify(result) });
            return result.result;
        }) as ActionsService['execute'];
        // Persist the source produced by the real Design Action at the collection transport boundary.
        // The CLI reads that row through Home's authenticated Collection route.
        const sources = new Map<string, { id: string; workArtifactId: string }>();
        const storage = { account: { kv: { get: async () => null }, collection: () => ({
            put: async (value: { id: string; workArtifactId: string }) => {
                await saveDesignPreviewSource(value);
                sources.set(value.id, value);
                return { revision: 1 };
            },
            get: async (rowId: string) => {
                const value = sources.get(rowId);
                return value ? { rowId, revision: 1, value } : null;
            },
        }) } } as unknown as StorageService;
        const kit = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions: { execute }, storage } });
        async function publishWork(title: string) {
            const artifactId = randomUUID();
            const header = { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title };
            const body = JSON.stringify({
                v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'], nodes: { frame: { kind: 'frame', title, children: [] } },
                frames: { frame: { frameId: 'frame', frameRevision: 1, stylesheet: '', styles: {}, layerTree: { roots: [], nodes: {} } } },
                viewports: [], themeModes: [], assets: [],
            });
            await expect(executor.execute('artifact.create', { artifactId, header, body }, context))
                .resolves.toMatchObject({ ok: true, result: { artifactId } });
            const { headerVersion, bodyVersion } = await readWireArtifact(artifactId);
            const published = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, {
                ref: { serverId: origin, artifactId }, expectedRevision: { headerVersion, bodyVersion },
            }, { accountScope: { serverId: origin, accountId }, surface: 'ui' });
            expect(published).toMatchObject({ ref: { serverId: origin, artifactId: expect.any(String) } });
            const { ref: { artifactId: previewId } } = published as { ref: { artifactId: string } };
            return { artifactId, previewId };
        }
        async function openPublicLink(previewId: string, designSourceArtifactId?: string) {
            const result = await executor.execute('artifact.public_link.create', {
                artifactId: previewId, ...(designSourceArtifactId ? { designSourceArtifactId } : {}),
            }, context);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
            if (!result.ok) throw new Error('Expected a created public link');
            const { publicShare } = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(result.result);
            expect(publicShare.subject).toEqual({ kind: 'artifact', id: previewId });
            const url = new URL(issuedLinks.at(-1)!);
            const prefix = '/v1/public-shares';
            const guest = (lookupId = url.pathname.split('/').at(-1)) => app.inject({
                url: `${prefix}/${lookupId}/content`, headers: { host: url.host },
            });
            const open = await guest();
            expect(open.statusCode, open.body).toBe(200);
            return { guest, open, shareId: publicShare.id };
        }
        try {
            const deleted = await publishWork('First Design');
            if (source === 'CLI-selected source') {
                const firstLink = await openPublicLink(deleted.previewId);
                expect(firstLink.open.body).not.toContain(deleted.artifactId);
                const { headerVersion, bodyVersion } = await readWireArtifact(deleted.artifactId);
                const result = await executor.execute('artifact.delete', {
                    artifactId: deleted.artifactId, expectedRevision: { headerVersion, bodyVersion },
                }, context);
                expect(result).toMatchObject({ ok: true });
                expect((await firstLink.guest()).statusCode).toBe(404);

                // The published preview outlives its Design, so it can still get an ordinary link.
                const afterDeletion = await openPublicLink(deleted.previewId);
                expect((await afterDeletion.guest()).statusCode).toBe(200);

                // With the plugin off its private association can't be read; the preview can still be shared.
                const withoutPlugin = await publishWork('Design with the plugin off');
                const intent = { accountId_pluginId: { accountId, pluginId: design.manifest.id } };
                await db.accountPluginIntent.update({ where: intent, data: { enabled: false } });
                try {
                    await openPublicLink(withoutPlugin.previewId);
                } finally {
                    await db.accountPluginIntent.update({ where: intent, data: { enabled: true } });
                }
                return;
            }
            const retained = await publishWork('Second Design');
            const rejected = await executor.execute('artifact.public_link.create', {
                artifactId: deleted.previewId, designSourceArtifactId: retained.previewId,
            }, context);
            expect(rejected).toMatchObject({ ok: false });
            expect(await readWireArtifact(deleted.artifactId)).not.toHaveProperty('hasOpenDesignPreviewLink');
            const sourceCursor = async (artifactId: string) => (await db.accountChange.findUniqueOrThrow({
                where: { accountId_kind_entityId: { accountId, kind: 'artifact', entityId: artifactId } },
                select: { cursor: true },
            })).cursor;
            const beforePublish = await sourceCursor(deleted.artifactId);
            const deletedLink = await openPublicLink(deleted.previewId, deleted.artifactId);
            expect.soft(await sourceCursor(deleted.artifactId)).toBeGreaterThan(beforePublish);
            expect(await readWireArtifact(deleted.artifactId)).toHaveProperty('hasOpenDesignPreviewLink', true);
            expect(await readWireArtifact(retained.artifactId)).not.toHaveProperty('hasOpenDesignPreviewLink');
            const retainedLink = await openPublicLink(retained.previewId, retained.artifactId);
            const unknown = await deletedLink.guest(randomUUID());
            expect(unknown.statusCode).toBe(404);
            // An in-place replacement inherits the association already stored on the link.
            const replacementLink = await openPublicLink(deleted.previewId);
            expect((await deletedLink.guest()).statusCode).toBe(404);
            expect(await readWireArtifact(deleted.artifactId)).toHaveProperty('hasOpenDesignPreviewLink', true);
            const beforeWithdrawal = await sourceCursor(deleted.artifactId);
            const withdrawn = await app.inject({ method: 'DELETE', url: `/v1/public-shares/${replacementLink.shareId}`,
                headers: { authorization: `Bearer ${token}` } });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expect.soft(await sourceCursor(deleted.artifactId)).toBeGreaterThan(beforeWithdrawal);
            expect(await readWireArtifact(deleted.artifactId)).not.toHaveProperty('hasOpenDesignPreviewLink');
            expect((await replacementLink.guest()).statusCode).toBe(404);

            // Once the link is gone, the direct preview uses Design's private association by preview ID.
            const designSourceArtifactId = await readHomeDesignPreviewWorkArtifactId(storage.account!, deleted.previewId);
            const recreatedLink = await openPublicLink(deleted.previewId, designSourceArtifactId);
            expect(await readWireArtifact(deleted.artifactId)).toHaveProperty('hasOpenDesignPreviewLink', true);
            const inventory = await app.inject({ url: '/v1/artifacts', headers: { authorization: `Bearer ${token}` } });
            expect(inventory.statusCode, inventory.body).toBe(200);
            expect(inventory.json()).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: deleted.artifactId, hasOpenDesignPreviewLink: true }),
                expect.objectContaining({ id: retained.artifactId, hasOpenDesignPreviewLink: true }),
            ]));

            const { headerVersion, bodyVersion } = await readWireArtifact(deleted.artifactId);
            const result = await executor.execute('artifact.delete', {
                artifactId: deleted.artifactId, expectedRevision: { headerVersion, bodyVersion },
            }, context);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
            expect(await db.artifact.findUnique({ where: { id: deleted.artifactId } })).toBeNull();
            expect(await db.artifact.findUnique({ where: { id: deleted.previewId } })).not.toBeNull();
            expect(await db.publicSessionShare.findUnique({ where: { id: recreatedLink.shareId } })).toBeNull();
            const removed = await recreatedLink.guest();
            expect({ status: removed.statusCode, body: removed.json() }).toEqual({ status: 404, body: unknown.json() });
            const unaffected = await retainedLink.guest();
            expect(unaffected.statusCode, unaffected.body).toBe(200);
            expect(unaffected.json().content).toEqual(retainedLink.open.json().content);
        } finally { await kit.dispose(); }
    });

    it('persists a Board edit, delivers its committed cursor, and reopens canonical content and provenance', async () => {
        const boardId = randomUUID();
        const ref = { kind: 'session', qualifiedId: { serverId: origin, id: 'destination-session' } } as const;
        const key = buildWorkBoardItemKeyV1(ref);
        const update = new Promise<unknown>(resolve => {
            const receive = (payload: { body?: { t?: string; artifactId?: string } }) => {
                if (payload.body?.t !== 'new-artifact' || payload.body.artifactId !== boardId) return;
                socket.off('update', receive);
                resolve(payload);
            };
            socket.on('update', receive);
        });
        expect(await executor.execute('boards.apply', { intent: { kind: 'create', board: { id: boardId, name: 'Release' } } }, context))
            .toMatchObject({ ok: true, result: { board: { id: boardId, name: 'Release' } } });
        const change = await db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
            accountId, kind: 'artifact', entityId: boardId,
        } } });
        expect(UpdateContainerSchema.parse(await update)).toMatchObject({ seq: change.cursor, body: { t: 'new-artifact', artifactId: boardId } });
        expect(await executor.execute('boards.apply', { intent: { kind: 'add_items', boardId, refs: [ref] } }, context))
            .toMatchObject({ ok: true });
        expect(await executor.execute('boards.apply', { intent: { kind: 'set_positions', boardId,
            positionsByItemRef: { [key]: { x: 24, y: 48 } } } }, context)).toMatchObject({ ok: true });
        const wire = await readWireArtifact(boardId);
        const opened = decodePlainArtifactStoredContent(wire.body);
        if (!opened || typeof opened !== 'object' || !('body' in opened) || typeof opened.body !== 'string') {
            throw new Error('Expected a produced Board body');
        }
        const board = WorkBoardV1Schema.parse(JSON.parse(opened.body));
        expect(board).toMatchObject({ id: boardId, source: { picked: [ref] }, positionsByItemRef: { [key]: { x: 24, y: 48 } } });
        expect(await executor.execute('boards.list', {}, context)).toMatchObject({ ok: true, result: { boards: expect.arrayContaining([board]) } });
        const metadata = openPlainArtifactRevisionDetailsV1({
            artifactId: boardId, bodyVersion: wire.bodyVersion, provenance: wire.provenance,
        });
        expect(metadata).toMatchObject({ savedBy: { kind: 'person', accountId } });
        const before = await db.artifact.findUniqueOrThrow({ where: { id: boardId } });
        expect(await executor.execute('boards.apply', { intent: { kind: 'update', boardId,
            patch: { source: { unknown: { sections: ['future'] } } } } }, context)).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        expect(await db.artifact.findUniqueOrThrow({ where: { id: boardId } })).toEqual(before);
    });

    it('normalizes a Workflow definition at the real Action entry point and reads its produced stored schemas', async () => {
        const definitionId = randomUUID();
        const created = await executor.execute('workflow.definition.create', { definitionId, metadata: { title: 'Review' },
            definition: { version: 1, defaults: { agentTarget: { kind: 'agent', identity: {
                pluginId: 'happier.agent.claude', localId: 'claude',
            } } }, blocks: ['Review this'] } }, context);
        expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result: { definitionId } });
        const wire = await readWireArtifact(definitionId);
        const header = WorkflowDefinitionArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(wire.header));
        expect(header).toMatchObject({ definitionId, metadata: { title: 'Review' }, revision: {
            headerVersion: wire.headerVersion, bodyVersion: wire.bodyVersion,
        } });
        const opened = decodePlainArtifactStoredContent(wire.body);
        if (!opened || typeof opened !== 'object' || !('body' in opened) || typeof opened.body !== 'string') {
            throw new Error('Expected a produced Workflow body');
        }
        const body = WorkflowDefinitionArtifactBodyV1ReadSchema.parse(JSON.parse(opened.body));
        expect(body.definition.blocks[0]).toMatchObject({ kind: 'step', id: 'wf--step-0' });
        expect(await executor.execute('workflow.definition.get', { definitionId }, context))
            .toMatchObject({ ok: true, result: { definitionId, definition: body.definition } });
        const invalidId = randomUUID();
        expect(await executor.execute('workflow.definition.create', { definitionId: invalidId,
            metadata: { title: 'Invalid' }, definition: { blocks: [] } }, context)).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        expect(await db.artifact.findUnique({ where: { id: invalidId } })).toBeNull();
    });

    const beforeCleanup = { kind: 'wait', id: 'check', document: { text: 'Check', references: [], attachments: [] } } as const;
    const cleanup = { kind: 'wait', id: 'cleanup', document: { text: 'Clean up', references: [], attachments: [] } } as const;
    const positional = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [beforeCleanup, { ...cleanup, runWhen: 'always' }] });
    const manualMigration = {
        code: 'legacy_run_when_requires_manual_migration',
        blockId: 'cleanup',
        path: '/blocks/1/runWhen',
        message: 'Place the preceding work in a Group and move this cleanup to its Always branch.',
    };

    const workflowKind = WORKFLOW_DEFINITION_ARTIFACT_KIND_V1;

    async function createPositionalWorkflow(title: string) {
        const definitionId = randomUUID();
        const created = await executor.execute('artifact.create', {
            artifactId: definitionId,
            header: { kind: workflowKind, definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title } },
            body: JSON.stringify({ kind: workflowKind, definition: positional }),
        }, context);
        expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
        return definitionId;
    }

    async function openGuestWorkflow(link: URL, title: string) {
        const loaded = await loadPublicShareViewerContent({
            location: link,
            fetch: async (input, init) => {
                const { pathname, search, host } = new URL(String(input));
                const served = await app.inject({ method: 'GET', url: pathname + search,
                    headers: { ...Object.fromEntries(new Headers(init?.headers)), host } });
                return new Response(served.body, { status: served.statusCode });
            },
        });
        expect(loaded).toMatchObject({ status: 'ready', title });
        if (loaded.status !== 'ready' || loaded.artifact?.body?.kind !== 'text') throw new Error('Expected the guest Workflow');
        return WorkflowDefinitionArtifactBodyV1ReadSchema.parse(JSON.parse(loaded.artifact.body.text)).definition;
    }

    it('refuses to publish a positional Always authored through the CLI artifact Action', async () => {
        const definitionId = await createPositionalWorkflow('Checks');
        expect(await executor.execute('workflow.definition.get', { definitionId }, context)).toMatchObject({
            ok: true, result: { editability: { kind: 'read_only', issue: manualMigration } },
        });
        const before = await readWireArtifact(definitionId);
        const exported = await executor.execute('workflow.definition.export', { definitionId }, context);
        if (!exported.ok) throw new Error(exported.error);
        expect(exported.result).toMatchObject({ document: { definition: { blocks: positional.blocks } } });
        const issuedCount = issuedLinks.length;

        const publication = await executor.execute('artifact.public_link.create', { artifactId: definitionId }, context);
        expect(publication).toMatchObject({
            ok: false,
            errorCode: manualMigration.code,
            error: manualMigration.message,
            effectAttempted: false,
            details: { issues: [manualMigration] },
        });
        expect(issuedLinks).toHaveLength(issuedCount);
        expect(await executor.execute('artifact.public_link.list', { artifactId: definitionId }, context))
            .toMatchObject({ ok: true, result: { publicShares: [] } });
        expect(await readWireArtifact(definitionId)).toEqual(before);
        expect(await executor.execute('workflow.definition.export', { definitionId }, context))
            .toMatchObject({ ok: true, result: exported.result });
        const copy = artifactPublicCopyIdentityV1({
            artifactId: definitionId, ownerAccountId: accountId, encryptionMode: 'plain', dataKey: null, header: { kind: workflowKind },
        }, WORKFLOW_PUBLICATION_INDEXED_KIND_V1);
        expect(await db.artifact.findUnique({ where: { id: copy.artifactId } })).toBeNull();
    });

    it('keeps a retained positional Always link readable when the author tries to refresh it', async () => {
        const title = 'Retained checks';
        const definitionId = await createPositionalWorkflow(title);
        // Keep the old publication in the fixture without sending it through the Action under test.
        const identity = artifactPublicCopyIdentityV1({
            artifactId: definitionId, ownerAccountId: accountId, encryptionMode: 'plain', dataKey: null, header: { kind: workflowKind },
        }, WORKFLOW_PUBLICATION_INDEXED_KIND_V1);
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const header = { kind: workflowKind, publication: true, definitionId: identity.artifactId, revision, metadata: { title } };
        expect(await createArtifact({
            ...identity, actorUserId: accountId, kind: tryDeriveArtifactStoredKindV1(header),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify({
                kind: workflowKind, definition: projectPortableWorkflowDefinitionV1(positional),
            }) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        const material = generateStoredContentPublicShareMaterialV1(randomBytes);
        const issued = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: { authorization: `Bearer ${token}` },
            payload: { subject: { kind: 'artifact', id: identity.artifactId }, workflowSourceArtifactId: definitionId,
                lookupId: material.lookupId, keyDerivation: 'fragment_v1', commentMode: 'off' } });
        expect(issued.statusCode, issued.body).toBe(200);
        const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(issued.json());
        const link = new URL(buildStoredContentPublicShareUrlV1({ ...material, origin: viewerOrigin }));

        expect(await executor.execute('artifact.public_link.update', {
            artifactId: definitionId, shareId: publicShare.id, refreshContent: true,
        }, context)).toMatchObject({ ok: false, errorCode: manualMigration.code, effectAttempted: false });
        expect(await openGuestWorkflow(link, title)).toMatchObject({ blocks: positional.blocks });
    });

    it('publishes a Group Always that a different Account can copy, save and reopen', async () => {
        const title = 'Grouped checks';
        const definitionId = randomUUID();
        const group = { kind: 'group', id: 'checks', body: [beforeCleanup], always: [cleanup] };
        expect(await executor.execute('workflow.definition.create', { definitionId, metadata: { title },
            definition: { version: 1, blocks: [group] } }, context)).toMatchObject({ ok: true });
        const issuedCount = issuedLinks.length;
        expect(await executor.execute('artifact.public_link.create', { artifactId: definitionId }, context)).toMatchObject({ ok: true });
        const url = issuedLinks[issuedCount];
        if (!url) throw new Error('Expected a privately delivered Workflow link');

        const guestDefinition = await openGuestWorkflow(new URL(url), title);
        const handoff = new URL(buildWorkflowImportLink('https://app.example.test', JSON.stringify({
            kind: 'happier.workflow', version: 1, definition: projectPortableWorkflowDefinitionV1(guestDefinition),
        })));
        const json = readWorkflowImportLink(handoff.hash);
        if (!json) throw new Error('Expected a Workflow import document');

        const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
        const recipientToken = await auth.createToken(recipient.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const recipientActions = createActionExecutor(createCliActionDeps({
            token: recipientToken, credentials: { token: recipientToken, encryption: null },
            serverId: origin, serverHttpBaseUrl: origin, sessionId: '', mode: 'plain', ctx: null,
            resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
                features: resolveServerFeaturePayload(process.env, serverFeatureRegistry) }),
        }));
        await runWithServerHttpBaseUrl(origin, async () => {
            const result = await recipientActions.execute('workflow.definition.import', { json }, context);
            if (!result.ok) throw new Error(result.error);
            const imported = WorkflowDefinitionImportResultV1Schema.parse(result.result);
            if (!imported.ok) throw new Error('Expected an importable Workflow document');
            expect(imported.editability).toBeUndefined();
            const recipientId = randomUUID();
            expect(await recipientActions.execute('workflow.definition.create', {
                definitionId: recipientId, definition: imported.document.definition, metadata: { title: 'My checks' },
            }, context)).toMatchObject({ ok: true, result: { definitionId: recipientId } });
            expect(await recipientActions.execute('workflow.definition.get', { definitionId: recipientId }, context)).toMatchObject({
                ok: true, result: { definitionId: recipientId, definition: { blocks: [group] }, metadata: { title: 'My checks' } },
            });
            expect((await db.artifact.findUniqueOrThrow({ where: { id: recipientId } })).accountId).toBe(recipient.id);
        });
    });

    it('publishes frozen Board copies and revokes their links by original or copy ID', async () => {
        const boardId = randomUUID();
        expect(await executor.execute('boards.apply', { intent: { kind: 'create', board: { id: boardId, name: 'Shared release' } } }, context))
            .toMatchObject({ ok: true });
        const { artifactId: publicPageId } = deriveArtifactPublicPageIdentityV1(accountId, boardId);
        expect(publicPageId).not.toBe(boardId);
        const publish = async () => {
            const issuedCount = issuedLinks.length;
            const result = await executor.execute('artifact.public_link.create', { artifactId: boardId }, context);
            expect(result).toMatchObject({ ok: true });
            if (!result.ok) throw new Error('Expected a created public link');
            const publication = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(result.result);
            expect(publication.url).toBeUndefined();
            const issuedUrl = issuedLinks[issuedCount];
            if (!issuedUrl) throw new Error('Explicit anonymous creation did not issue a URL');
            const link = new URL(issuedUrl);
            const secret = link.hash.slice('#k='.length);
            expect(link.pathname.split('/').at(-1) !== secret).toBe(true);
            expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: publication.publicShare.id } })).artifactId).toBe(publicPageId);
            expect(await executor.execute('artifact.public_link.list', { artifactId: boardId }, context))
                .toMatchObject({ ok: true, result: { publicShares: [
                    { id: publication.publicShare.id, subject: { kind: 'artifact', id: publicPageId } },
                ] } });
            // The network boundary maps the isolated hostname to the real listener and viewer.
            const viewerFetch: typeof fetch = async (input, init) => {
                const requested = new URL(input instanceof Request ? input.url : String(input));
                expect(requested.origin).toBe(link.origin);
                const served = await app.inject({ method: 'GET', url: `${requested.pathname}${requested.search}`,
                    headers: { ...Object.fromEntries(new Headers(init?.headers)), host: requested.host } });
                const response = new Response(served.body, { status: served.statusCode });
                if (response.ok) {
                    const wire = StoredContentPublicShareReadResponseV1Schema.parse(await response.clone().json());
                    expect(wire).toMatchObject({ subject: { kind: 'artifact', id: publicPageId }, encryptionMode: 'plain',
                        content: { kind: 'artifact' } });
                    expect(JSON.stringify(wire).includes(secret)).toBe(false);
                }
                return response;
            };
            const location = { origin: link.origin, pathname: link.pathname, hash: link.hash };
            return { shareId: publication.publicShare.id, open: () => loadPublicShareViewerContent({ location, fetch: viewerFetch }) };
        };

        const first = await publish();
        expect(await executor.execute('boards.apply', {
            intent: { kind: 'update', boardId, patch: { name: 'Private release edit' } },
        }, context)).toMatchObject({
            ok: true,
            result: { boardId, board: { id: boardId, name: 'Private release edit' } },
        });
        expect(await first.open()).toMatchObject({ status: 'ready', title: 'Shared release' });
        expect(await executor.execute('artifact.public_link.revoke', { artifactId: boardId, shareId: first.shareId }, context))
            .toMatchObject({ ok: true, result: { artifactId: boardId, shareId: first.shareId, revoked: true } });
        expect(await first.open()).toEqual({ status: 'unavailable' });

        const second = await publish();
        expect(await first.open()).toEqual({ status: 'unavailable' });
        expect(await second.open()).toMatchObject({ status: 'ready', title: 'Private release edit' });
        expect(await executor.execute('artifact.public_link.revoke', { artifactId: publicPageId, shareId: second.shareId }, context))
            .toMatchObject({ ok: true, result: { artifactId: publicPageId, shareId: second.shareId, revoked: true } });
        expect(await second.open()).toEqual({ status: 'unavailable' });
    });
});
