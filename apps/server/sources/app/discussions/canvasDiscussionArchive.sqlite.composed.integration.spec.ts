import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify, { type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { DiscussionCreateRequestV1Schema, DiscussionListResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionListQueryV1Schema } from '@happier-dev/protocol/discussions/query';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { db } from '@/storage/db';
import { archiveDiscussion, createDiscussion } from './mutations';

const authentication = createPresentUserSessionAccessAuthentication();

describe('resolved canvas discussions through the authenticated route and real writer', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-canvas-archive-', initEncrypt: true,
        env: { HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1' } }); }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it('lists only archived discussions on the requested canvas and preserves the Doc active-only contract', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const created = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Canvas', kind: 'design_work.v1' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ v: 1 })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!created.ok) throw new Error(created.error);
        const canvas = { ref: { serverId: 'test-home', artifactId: created.artifact.id },
            revision: { headerVersion: created.artifact.headerVersion, bodyVersion: created.artifact.bodyVersion } };
        const node = { v: 1, ref: canvas.ref, baseRevision: canvas.revision, frameId: 'frame', frameRevision: 1, nodeId: 'headline' };
        const result = await createDiscussion({ authentication, actorAccountId: owner.id,
            request: DiscussionCreateRequestV1Schema.parse({ creationLocalId: randomUUID(), anchor: { kind: 'canvas', canvas },
                titleContent: { t: 'plain', v: { v: 1, title: 'A resolved decision' } },
                firstMessage: { localId: randomUUID(), content: { t: 'plain', v: { kind: 'canvas_node_comment', node,
                    content: { v: 1, parts: [{ t: 'text', text: 'Keep this decision available.' }] } } },
                    mentionedAccountIds: [], replyTarget: { kind: 'canvas_node', canvas } } }) });
        if (!result.ok) throw new Error(result.error);
        const archived = await archiveDiscussion({ authentication, actorAccountId: owner.id, discussionId: result.value.discussion.id });
        expect(archived.ok).toBe(true);
        const query = DiscussionListQueryV1Schema.parse({ state: 'archived', anchorCanvasArtifactId: canvas.ref.artifactId });
        expect(DiscussionListQueryV1Schema.safeParse({ state: 'archived', anchorDocArtifactId: canvas.ref.artifactId }).success).toBe(false);
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (incoming: FastifyRequest) => {
            incoming.userId = owner.id; incoming.authAuthority = 'present_user'; incoming.authTokenKind = 'account';
        });
        registerDiscussionRoutes(app);
        try {
            const response = await app.inject({ method: 'GET', url: `/v1/discussions?${new URLSearchParams({ state: query.state!, anchorCanvasArtifactId: query.anchorCanvasArtifactId! })}` });
            expect(response.statusCode).toBe(200);
            expect(DiscussionListResponseV1Schema.parse(response.json())).toMatchObject({ discussions: [{ id: result.value.discussion.id,
                firstMessage: { id: result.value.firstMessage.id }, capabilities: { restore: true } }] });
            const active = await app.inject({ method: 'GET', url: `/v1/discussions?anchorCanvasArtifactId=${canvas.ref.artifactId}&state=active` });
            expect(DiscussionListResponseV1Schema.parse(active.json()).discussions).toEqual([]);
            const other = await app.inject({ method: 'GET', url: '/v1/discussions?anchorCanvasArtifactId=another-canvas&state=archived' });
            expect(DiscussionListResponseV1Schema.parse(other.json()).discussions).toEqual([]);
        } finally { await app.close(); }
    });
});
