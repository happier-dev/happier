import { rawRecordSchema } from '@happier-dev/session-core/raw';
import { resolveTranscriptBodySessionMessageRole } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { SessionWorkEventV1Schema, SESSION_WORK_EVENT_SIDECAR_KEY } from '@happier-dev/protocol/sessions/messages/sessionWorkEventV1';
import { SESSION_AGENT_TRANSITION_DIVIDER_SIDECAR_KEY } from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { buildSessionStopTranscriptEventV1 } from '@happier-dev/protocol/machines/guard/sessionGuardStateV1';
import { buildAgentEventLocalId, getPublicLinkOmittedAgentEventKinds, type TranscriptRawAgentRecordV1 } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { registerSessionMessageRoutes } from '../session/registerSessionMessageRoutes';
import { isPublicLinkSessionMessageVisible } from '@/app/session/sessionTranscriptPublicationPolicy';
import { get as httpGet } from 'node:http';
import { runInNewContext } from 'node:vm';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import { createHash } from "node:crypto";
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { ActionsService, ActionExecutionOptions } from '@happier-dev/plugin-sdk/actions';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';
import * as design from '@happier-dev/plugins-design/manifest';
import { DESIGN_ACTION_IDS } from '@happier-dev/plugins-design/action-ids';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ArtifactBodyEnvelopeV1StoredSchema, ArtifactBlobStoredContentV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { designCoverFixtureJpeg, uploadDesignCoverFixture } from '@/testkit/designCoverHttp';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, ARTIFACT_HTML_BUNDLE_MIME_V1, encodePlainArtifactStoredContent, decodePlainArtifactStoredContent, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, buildAccountStoredContentCompatibilityHttpHeadersV1, StoredContentPublicShareCreateResponseV1Schema } from "@happier-dev/protocol";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { sealPublicShareDataKeyV1, openPublicShareDataKeyV1, sealSessionDataKeyBundleV0, openSessionDataKeyBundleV0 } from "@happier-dev/protocol";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { publicShareRoutes } from "./publicShareRoutes";
import { registerSessionDeleteRoute } from "../session/registerSessionDeleteRoute";
import { registerSessionListingRoutes } from "../session/registerSessionListingRoutes";
import { registerSessionPatchRoute } from "../session/registerSessionPatchRoute";
import { updateSessionMetadataTupleWithRetry } from "@happier-dev/cli-common/sessionMetadata";
import { createPlainSessionOwnerMetadataEnvelopeV1 } from "@happier-dev/protocol";
import { createAccountScopedCryptoMaterialSnapshotV1, sealSessionOwnerMetadataEnvelopeV1, openSessionOwnerMetadataEnvelopeV1 } from "@happier-dev/protocol";
import tweetnacl from "tweetnacl";
import { resolveStoredContentPublicShareOrigin } from "@/app/share/storedContentPublicShareOrigin";
import { artifactsRoutes } from '../artifacts/artifactsRoutes';
import { frameSessionDataKeyBundleV0, sealAesGcmPayloadWebCrypto } from '@happier-dev/protocol';
import { loadPublicShareViewerContent } from './publicShareViewerClient';
import { bundlePublicShareViewerForVm } from './publicShareViewerVmFixture';
import { createPublicShareReviewClient } from './publicShareReviewClient';
import { compilePublishedDesignPreviewHtmlV1, freezePublishedDesignArtifactV1, freezePublishedDesignTemplateV1 } from '@happier-dev/plugins-design/published-content';
import { writeSessionPublicShare } from '@/app/share/storedContentPublicShare';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { deriveSessionSystemRecordAddressKeys } from '@/app/session/systemRecords/sessionSystemRecordAddressKeys';
import { encodeSessionSystemRecordRevision } from '@/app/session/systemRecords/sessionSystemRecordRevision';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { projectSessionDisplayV1, sealSessionSharedDisplayEnvelopeV1 } from '@happier-dev/protocol';
import { readPublishedSessionTranscript } from '@happier-dev/session-core/transcript';
import { resolveToolRowPresentation, normalizeToolCallForRendering } from '@happier-dev/session-core/tools';
import { createArtifact, deleteArtifact, updateArtifact } from '@/app/artifacts/artifactWriteService';
import { inReadSnapshot } from '@/storage/inTx';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import { PublicShareReviewEmailV1Schema, PublicShareReviewOpenV1Schema, PublicShareReviewOwnerCommentsV1Schema, StoredContentPublicShareReadResponseV1Schema, type PublicShareReviewOpenV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { deriveArtifactStoredKindV1, tryDeriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readDiscussionAttention } from '@/app/discussions/attentionFacts';
import { getDiscussion, listDiscussions, readDiscussionMessages } from '@/app/discussions/queries';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { publishCloudDesignPreview } from '@/app/share/cloudDesignPreviewPublication';
import { registerCloudDesignPreviewPublicationRoutes } from '@/app/accountDirectory/registerCloudDesignPreviewPublicationRoutes';
import { CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1, CloudDesignPreviewPublicationV1Schema } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { createActionExecutor, createWorkflowActionExecutor, normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions';
import { createArtifactPublicLinkActionsV1, type ArtifactPublicLinkIssuedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { bindSessionAccessActionHttpRequestV1 } from '@happier-dev/protocol/actions/sessionAccessActionFamily';
import { projectSessionPublicLinkActionResultV1, projectSessionPublicLinkUpdateActionResultV1 } from '@happier-dev/protocol/sessions/access/sessionAccessActionsV1';
import type { ArtifactIdScopeV1 } from '@happier-dev/protocol/artifacts/idScope';

type KnownAcpBody<T> = T extends { type: infer Kind } ? string extends Kind ? never : T : never;
type AcpBody = KnownAcpBody<Extract<TranscriptRawAgentRecordV1, { type: "acp" }>["data"]>;

const acpRowFields = {
    reasoning: { message: "Reasoning" },
    message: { message: "An answer" },
    thinking: { text: "Thinking" },
    "tool-call": { callId: "call", name: "Read", input: { file_path: "example.txt" } },
    "tool-result": { callId: "call", output: { text: "Read result" } },
    "tool-call-result": { callId: "call", output: { text: "Read result" }, id: "result" },
    "file-edit": { description: "Edit example", filePath: "example.txt", id: "edit", diff: "+line" },
    "terminal-output": { callId: "call", data: "Terminal output" },
    task_started: { id: "task" },
    task_complete: { id: "task" },
    turn_failed: { id: "task" },
    turn_cancelled: { id: "task" },
    turn_aborted: { id: "task" },
    "permission-request": { permissionId: "question", toolName: "Read", description: "Read example.txt" },
    token_count: {},
    "context-compaction": { phase: "completed" },
} satisfies { [Kind in AcpBody["type"]]: Omit<Extract<AcpBody, { type: Kind }>, "type"> };

function acpRow(type: string, fields: object) {
    return { role: "agent", content: { type: "acp", agentId: "codex", data: { type, ...fields } } };
}

const eventRecord = { type: "message", message: "Email helper finished" };
const directEvent = { role: "agent", content: { type: "event", id: "notice", data: eventRecord } };

function interruptedResponse(status: number, prefix: string): Response {
    const stream = new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new TextEncoder().encode(prefix)); },
        pull(controller) { controller.error(new TypeError('Connection lost')); },
    });
    return new Response(stream, { status });
}

async function prepareArtifactOwner(mode: 'plain' | 'e2ee', key: Uint8Array, fixtureSeed: number) {
    if (mode === 'plain') {
        const owner = await db.account.create({ data: { encryptionMode: mode } });
        return { ownerId: owner.id, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER };
    }
    const { accountId } = await createRotatedE2eeAccount({ seed: fixtureSeed });
    const recipient = (await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]))).get(accountId)!.recipient;
    const envelope = await sealAccountRecipientDataKey({
        recipient: { kind: 'other', recipient }, purpose: 'artifact', dataKey: key,
        randomBytes: size => crypto.getRandomValues(new Uint8Array(size)),
    });
    return { ownerId: accountId, dataEncryptionKey: envelope.encryptedDataKey,
        expectedOwnerContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint };
}

async function expectSealedDesignHeader(artifactId: string, key: Uint8Array, header: Readonly<Record<string, string>>) {
    const row = await db.artifact.findUniqueOrThrow({ where: { id: artifactId } });
    expect(row.kind).toBe(tryDeriveArtifactStoredKindV1(header));
    expect(await openSessionDataKeyBundleV0(row.header, key)).toMatchObject({ status: 'authenticated', value: header });
    const share = await db.publicSessionShare.findUnique({ where: { artifactId }, include: { reviewDiscussion: true } });
    const stored = JSON.stringify([row, share, share?.reviewDiscussion].map(record =>
        Object.entries(record ?? {}).map(([name, value]) => [name,
            value instanceof Uint8Array ? new TextDecoder().decode(value) : value])));
    for (const fact of ['reviewQuestion', 'sharerName', header.title, header.reviewQuestion, header.sharerName]) {
        if (fact) expect(stored).not.toContain(fact);
    }
    return row;
}

describe("stored-content public share owner (real SQLite)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-stored-public-share-", initEncrypt: true, initFiles: true, env: {
            HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: "preview.example.org",
            HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: "1",
        } });
    }, 180_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('reads the admitted Cloud revision and renews only the owner’s existing link, preserving its guest address and comments', async () => {
        const key = new Uint8Array(32).fill(61);
        const owner = await prepareArtifactOwner('e2ee', key, 61);
        const artifactId = crypto.randomUUID();
        const firstHeader = { kind: 'design_preview.v1', title: 'Captured Cloud photo album',
            reviewQuestion: 'Which Cloud photo would you frame?', sharerName: 'Nora Cloud Photographer' };
        const header = privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(firstHeader, key));
        async function sealPackage(value: string) {
            const blobId = crypto.randomUUID();
            const bytes = new TextEncoder().encode(value);
            const body = privacyKit.encodeBase64(await sealSessionDataKeyBundleV0({ body: {
                blobId, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), mime: 'application/octet-stream',
            } }, key));
            const cipher = frameSessionDataKeyBundleV0(await sealAesGcmPayloadWebCrypto(bytes, key));
            return { body, blob: { blobId, content: { t: 'encrypted' as const, c: privacyKit.encodeBase64(cipher) } } };
        }
        const { body, blob } = await sealPackage('First frozen package');
        const lookupId = crypto.randomUUID();
        const fragmentSecret = 'a'.repeat(43);
        const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
        const discussionKey = randomBytes(32);
        const recipient = (await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [owner.ownerId]))).get(owner.ownerId)!.recipient;
        const discussionEnvelope = await sealAccountRecipientDataKey({
            recipient: { kind: 'other', recipient }, purpose: 'discussion', dataKey: discussionKey, randomBytes,
        });
        const wrapGuest = (dataKey: Uint8Array) => sealPublicShareDataKeyV1({ dataKey, secret: fragmentSecret, randomBytes });
        const context = { userId: owner.ownerId, configEnv: process.env,
            authentication: { authority: 'present_user' as const, env: process.env, authenticationEvidence: undefined } };
        const publicationRequest = {
            artifactId, header, body, dataEncryptionKey: owner.dataEncryptionKey,
            expectedOwnerContentPublicKeyFingerprint: owner.expectedOwnerContentPublicKeyFingerprint!,
            encryptedDataKey: wrapGuest(key), lookupId, commentMode: 'open', hideGuestEmail: false, maxUses: 10, blob,
            reviewKeys: {
                sealedDiscussionKey: wrapGuest(discussionKey),
                dataEncryptionKey: discussionEnvelope.encryptedDataKey,
                expectedOwnerContentPublicKeyFingerprint: discussionEnvelope.recipientContentPublicKeyFingerprint,
                titleContent: { t: 'encrypted', c: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0({ v: 1, title: 'Review' }, discussionKey)) },
            },
        } as const;
        const startedAt = Date.now();
        const created = await publishCloudDesignPreview({ ...context, artifactId }, publicationRequest);
        expect(created).toMatchObject({ ok: true });
        if (!created.ok) throw new Error('Cloud publication fixture was refused');
        expect(created.value.publicShare.expiresAt).toBeGreaterThanOrEqual(startedAt + 7 * 86_400_000);
        expect(created.value.publicShare.expiresAt).toBeLessThanOrEqual(Date.now() + 7 * 86_400_000);
        await expectSealedDesignHeader(artifactId, key, firstHeader);
        await withAuthenticatedTestApp(app => {
            // Directory sign-in identity is supplied by the authentication boundary in production.
            app.addHook('onRequest', async request => { request.authSignInId = 'directory-fixture'; });
            registerCloudDesignPreviewPublicationRoutes(app);
            publicShareRoutes(app);
        }, async app => {
            const headers = { 'x-test-user-id': owner.ownerId, 'x-test-auth-token-kind': 'account_directory' };
            const url = `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${artifactId}`;
            const ordinary = await app.inject({ method: 'GET', url, headers });
            expect(ordinary.statusCode, ordinary.body).toBe(200);
            expect(CloudDesignPreviewPublicationV1Schema.parse(ordinary.json())).toMatchObject({ header, headerVersion: 1, bodyVersion: 1,
                publicShare: { addressRevision: expect.any(String) } });
            expect(ordinary.json().publicShare.addressRevision).toBe(created.value.publicShare.addressRevision);
            expect(ordinary.json()).not.toHaveProperty('body');
            expect(ordinary.json()).not.toHaveProperty('blob');
            const stale = await app.inject({ method: 'PATCH', url: `${url}/${created.value.publicShare.id}`, headers,
                payload: { body: { content: body, expectedVersion: 2 } } });
            expect(stale.statusCode, stale.body).toBe(409);
            expect(stale.json()).toEqual({ error: 'version-mismatch' });
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const batchUrl = `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${crypto.randomUUID()}?additionalArtifactId=${artifactId}`;
            const batch = await app.inject({ url: batchUrl, headers });
            expect(batch.statusCode, batch.body).toBe(200);
            expect(batch.json()).toEqual({ publications: [ordinary.json()] });
            const outsiderBatch = await app.inject({ url: batchUrl, headers: { ...headers, 'x-test-user-id': outsider.id } });
            expect(outsiderBatch.statusCode, outsiderBatch.body).toBe(404);
            // The same Design can have several independently published preview artifacts.
            const secondId = crypto.randomUUID();
            const second = await publishCloudDesignPreview({ ...context, artifactId: secondId }, {
                ...publicationRequest, artifactId: secondId, lookupId: crypto.randomUUID(), expiresAt: null, ...await sealPackage('Another publication'),
            });
            if (!second.ok) throw new Error(`Second Cloud publication refused: ${second.error}`);
            expect(second.value.publicShare.expiresAt).toBeNull();
            await db.publicSessionShare.update({ where: { id: created.value.publicShare.id }, data: { createdAt: new Date(1000) } });
            await db.publicSessionShare.update({ where: { id: second.value.publicShare.id }, data: { createdAt: new Date(2000) } });
            const reopenUrl = `${url}?additionalArtifactId=${secondId}`;
            const reopenedBatch = await app.inject({ url: reopenUrl, headers });
            expect(reopenedBatch.statusCode, reopenedBatch.body).toBe(200);
            expect(reopenedBatch.json()).toMatchObject({ publications: [
                { publicShare: { id: second.value.publicShare.id, subject: { id: secondId } } },
                { publicShare: { id: created.value.publicShare.id, subject: { id: artifactId } } },
            ] });
            const withdraw = await app.inject({ method: 'DELETE', headers,
                url: `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${secondId}/${second.value.publicShare.id}` });
            expect(withdraw.statusCode, withdraw.body).toBe(200);
            const remaining = await app.inject({ url: reopenUrl, headers });
            expect(remaining.statusCode, remaining.body).toBe(200);
            expect(remaining.json()).toMatchObject({ publications: [{ publicShare: { id: created.value.publicShare.id } }] });

            const preview = await app.inject({ method: 'GET', url: `${url}?previewBodyVersion=1`, headers });
            expect(preview.statusCode, preview.body).toBe(200);
            expect(preview.json()).toMatchObject({ publicShare: { id: created.value.publicShare.id, useCount: 0 },
                body, bodyVersion: 1, blob });
            const forbidden = await app.inject({ method: 'GET', url: `${url}?previewBodyVersion=1`,
                headers: { ...headers, 'x-test-user-id': outsider.id } });
            expect(forbidden.statusCode, forbidden.body).toBe(404);
            expect(forbidden.json()).toEqual({ error: 'public_share_unavailable' });
            const callerBlob = await app.inject({ method: 'GET', url: `${url}?previewBodyVersion=1&blobId=${blob.blobId}`, headers });
            expect(callerBlob.statusCode, callerBlob.body).toBe(400);
            expect(callerBlob.json()).not.toHaveProperty('blob');
            const captured = await app.inject({ method: 'GET', url: `${url}?includeBody=true`, headers });
            expect(captured.statusCode, captured.body).toBe(200);
            expect(CloudDesignPreviewPublicationV1Schema.parse(captured.json())).toMatchObject({
                publicShare: { id: created.value.publicShare.id, useCount: 0 }, header, body, headerVersion: 1, bodyVersion: 1,
            });
            expect(captured.json()).not.toHaveProperty('blob');
            const updatedHeader = { ...firstHeader, reviewQuestion: 'Which Cloud photo would you retake?' };
            const nextHeader = privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(updatedHeader, key));
            const next = await sealPackage('Second frozen package');
            const refresh = await app.inject({ method: 'PATCH', url: `${url}/${created.value.publicShare.id}`, headers,
                payload: { header: { content: nextHeader, expectedVersion: 1 },
                    body: { content: next.body, expectedVersion: 1 }, blob: next.blob } });
            expect(refresh.statusCode, refresh.body).toBe(200);
            expect(refresh.json()).toMatchObject({ headerVersion: 2, bodyVersion: 2 });
            await expectSealedDesignHeader(artifactId, key, updatedHeader);
            await expect(db.artifactRevision.findFirst({ where: { artifactId, bodyVersion: 1 } }))
                .resolves.toMatchObject({ blobId: blob.blobId });
            const otherRevision = await app.inject({ method: 'GET', url: `${url}?previewBodyVersion=1`, headers });
            expect(otherRevision.statusCode, otherRevision.body).toBe(409);
            expect(otherRevision.json()).toEqual({ error: 'version-mismatch' });
            const current = await app.inject({ method: 'GET', url: `${url}?previewBodyVersion=2`, headers });
            expect(current.statusCode, current.body).toBe(200);
            expect(current.json()).toMatchObject({ body: next.body, bodyVersion: 2, blob: next.blob });
            const origin = created.value.viewerOrigin;
            const guestSecret = 'B'.repeat(43);
            const fetch: typeof globalThis.fetch = async (input, init) => {
                const address = new URL(String(input));
                const result = await app.inject({ method: init?.method === 'POST' ? 'POST' : 'GET', url: address.pathname + address.search,
                    headers: { host: address.host, ...Object.fromEntries(new Headers(init?.headers)) },
                    ...(typeof init?.body === 'string' ? { payload: init.body } : {}) });
                return new Response(result.body, { status: result.statusCode });
            };
            const guestContent = () => fetch(new URL(`/v1/public-shares/${lookupId}/content`, origin), {
                headers: { 'x-public-share-guest-secret': guestSecret },
            });
            async function openReview(response: Response) {
                expect(response.status).toBe(200);
                const content = StoredContentPublicShareReadResponseV1Schema.parse(await response.json());
                expect(content.content).toMatchObject({ kind: 'artifact', header: nextHeader, body: next.body });
                if (content.content?.kind !== 'artifact') throw new Error('Expected a Cloud preview Artifact');
                expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(content.content.header), key))
                    .toMatchObject({ status: 'authenticated', value: updatedHeader });
                return createPublicShareReviewClient({ origin, lookupId, fragmentSecret, guestSecret, consent: false,
                    encrypted: true, review: PublicShareReviewOpenV1Schema.parse(content.review), fetch, randomBytes });
            }
            const firstReview = await openReview(await guestContent());
            const posted = await firstReview.post({ name: 'Ada', text: 'Keep this review on the renewed link' });
            if (!posted.ok) throw new Error(`Could not post a Cloud review (${posted.failure})`);

            const shareId = created.value.publicShare.id;
            const expiresAt = new Date(Date.now() - 1);
            const expired = await db.publicSessionShare.update({ where: { id: shareId }, data: { expiresAt } });
            expect((await guestContent()).status).toBe(404);

            const updateUrl = `${url}/${shareId}`;
            const renewedAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
            const renew = (accountId: string) => app.inject({ method: 'PATCH', url: updateUrl,
                headers: { ...headers, 'x-test-user-id': accountId }, payload: { expiresAt: renewedAt } });
            const otherAccount = await renew(outsider.id);
            expect(otherAccount.statusCode).toBe(404);
            expect(otherAccount.json()).toEqual({ error: 'public_share_unavailable' });
            expect((await guestContent()).status).toBe(404);

            const renewed = await renew(owner.ownerId);
            expect(renewed.statusCode, renewed.body).toBe(200);
            expect(CloudDesignPreviewPublicationV1Schema.parse(renewed.json())).toMatchObject({
                viewerOrigin: origin, bodyVersion: 2,
                publicShare: { id: shareId, expiresAt: renewedAt, maxUses: 10, useCount: expired.useCount, commentMode: 'open' },
            });
            const reopened = await openReview(await guestContent());
            await expect(reopened.list()).resolves.toMatchObject({ ok: true, value: {
                comments: [{ id: posted.value.id, opened: { text: 'Keep this review on the renewed link' } }],
            } });

            const unrelatedId = crypto.randomUUID();
            await db.artifact.create({ data: { ...await db.artifact.findUniqueOrThrow({ where: { id: artifactId }, select: {
                accountId: true, header: true, headerVersion: true, body: true, bodyVersion: true, dataEncryptionKey: true, seq: true,
            } }), id: unrelatedId } });
            for (const address of [`${url}/${crypto.randomUUID()}`, updateUrl.replace(artifactId, unrelatedId)]) {
                const unmatched = await app.inject({ method: 'DELETE', url: address, headers });
                expect(unmatched.statusCode).toBe(404);
            }
            expect(await db.artifact.count({ where: { id: { in: [artifactId, unrelatedId] }, deletedAt: null } })).toBe(2);
            expect((await guestContent()).status).toBe(200);

            const turnedOff = await app.inject({ method: 'DELETE', url: updateUrl, headers });
            expect(turnedOff.statusCode).toBe(200);
            const revoked = await renew(owner.ownerId);
            expect(revoked.statusCode).toBe(404);
            expect(revoked.json()).toEqual({ error: 'public_share_unavailable' });
            expect((await guestContent()).status).toBe(404);
        });
    });

    it.each(['plain', 'e2ee'] as const)('denies direct Workflow publication and serves the separate copy (%s)', async mode => {
        const sourceKey = new Uint8Array(32).fill(71);
        const copyKey = new Uint8Array(32).fill(72);
        const sourceOwner = await prepareArtifactOwner(mode, sourceKey, 71);
        const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
        const recipient = mode === 'e2ee' ? (await inReadSnapshot(tx =>
            readCurrentAccountResourceRecipientsInTx(tx, [sourceOwner.ownerId]))).get(sourceOwner.ownerId)!.recipient : undefined;
        const copyEnvelope = recipient ? await sealAccountRecipientDataKey({
            recipient: { kind: 'other', recipient }, purpose: 'artifact', dataKey: copyKey, randomBytes,
        }) : undefined;
        const encode = async (value: object, key: Uint8Array) => mode === 'plain' ? privacyKit.decodeBase64(encodePlainArtifactStoredContent(value))
            : await sealSessionDataKeyBundleV0(value, key);
        const create = async (artifactId: string, publication: boolean) => {
            const header = { kind: 'workflow-definition.v1', definitionId: artifactId, ...(publication ? { publication: true } : {}) };
            const codecKey = publication ? copyKey : sourceKey;
            expect(await createArtifact({
                artifactId, actorUserId: sourceOwner.ownerId, kind: tryDeriveArtifactStoredKindV1(header),
                header: await encode(header, codecKey),
                body: await encode({ body: publication ? 'portable fixture' : 'private source fixture' }, codecKey),
                dataEncryptionKey: privacyKit.decodeBase64(publication && copyEnvelope
                    ? copyEnvelope.encryptedDataKey : sourceOwner.dataEncryptionKey),
                expectedOwnerContentPublicKeyFingerprint: sourceOwner.expectedOwnerContentPublicKeyFingerprint,
            })).toMatchObject({ ok: true });
        };
        const source = crypto.randomUUID();
        const copy = crypto.randomUUID();
        await create(source, false);
        await create(copy, true);
        const fragmentSecret = 'a'.repeat(43);
        const wrapForGuest = (dataKey: Uint8Array) => sealPublicShareDataKeyV1({
            dataKey, secret: fragmentSecret, randomBytes,
        });
        const reviewKeys = recipient ? await (async () => {
            const discussionKey = randomBytes(32);
            const envelope = await sealAccountRecipientDataKey({
                recipient: { kind: 'other', recipient }, purpose: 'discussion', dataKey: discussionKey, randomBytes,
            });
            return { dataEncryptionKey: envelope.encryptedDataKey,
                expectedOwnerContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
                sealedDiscussionKey: wrapForGuest(discussionKey),
                titleContent: { t: 'encrypted' as const, c: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0({ v: 1, title: 'Review' }, discussionKey)) } };
        })() : undefined;
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const ownerHeaders = { 'x-test-user-id': sourceOwner.ownerId };
            const lookupId = crypto.randomUUID();
            const createLink = (id: string, lookup: string) => app.inject({ method: 'POST', url: '/v1/public-shares', headers: ownerHeaders,
                payload: { subject: { kind: 'artifact', id }, lookupId: lookup, keyDerivation: 'fragment_v1',
                    commentMode: 'open', reviewKeys, ...(id === copy ? { workflowSourceArtifactId: source } : {}),
                    ...(mode === 'e2ee' ? { encryptedDataKey: wrapForGuest(id === copy ? copyKey : sourceKey) } : {}) } });
            const refused = await createLink(source, crypto.randomUUID());
            expect(refused.json()).toMatchObject({ error: 'artifact_kind_not_shareable' });
            if (mode === 'plain') {
                const claimed = tryDeriveArtifactStoredKindV1({ kind: 'workflow-definition.v1', publication: true });
                await db.artifact.update({ where: { id: source }, data: { kind: claimed } });
                expect((await createLink(source, crypto.randomUUID())).json()).toMatchObject({ error: 'artifact_kind_not_shareable' });
                await db.artifact.update({ where: { id: source }, data: { kind: null } });
            }
            const fetch: typeof globalThis.fetch = async (url, init) => {
                const request = new URL(String(url));
                const result = await app.inject({ method: init?.method === 'POST' ? 'POST' : 'GET', url: request.pathname + request.search,
                    headers: { host: request.host, ...Object.fromEntries(new Headers(init?.headers)) },
                    ...(typeof init?.body === 'string' ? { payload: init.body } : {}) });
                return new Response(result.body, { status: result.statusCode });
            };
            const guestSecret = () => 'B'.repeat(43);
            async function openGuest(expectedBody: string, origin: string, lookup: string) {
                const location = { origin, pathname: `/s/${lookup}`, hash: `#k=${fragmentSecret}` };
                const opened = await loadPublicShareViewerContent({ location, fetch, guestSecret });
                if (opened.status !== 'ready' || !opened.review) throw new Error(`Workflow review unavailable (${opened.status})`);
                expect(opened.artifact?.body).toEqual({ kind: 'text', text: expectedBody });
                return createPublicShareReviewClient({ origin: location.origin, ...opened.review, review: opened.review.open,
                    encrypted: mode === 'e2ee', fetch, randomBytes });
            }
            const created = await createLink(copy, lookupId);
            expect(created.statusCode, created.body).toBe(200);
            const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
            expect(publicShare.subject).toEqual({ kind: 'artifact', id: copy });
            const visitor = (lookup: string, origin = viewerOrigin) => app.inject({
                method: 'GET', url: `/v1/public-shares/${lookup}/content`, headers: { host: new URL(origin).host },
            });
            expect(viewerOrigin).toBe(resolveStoredContentPublicShareOrigin(copy));
            const served = await visitor(lookupId);
            expect(served.statusCode).toBe(200);
            expect(served.json()).not.toHaveProperty('addressRevision');
            const addressRevision = created.json().publicShare.addressRevision;
            const listShare = async () => {
                const response = await app.inject({ method: 'GET', url: `/v1/public-shares?subjectKind=artifact&subjectId=${copy}`, headers: ownerHeaders });
                expect(response.statusCode, response.body).toBe(200);
                return response.json().publicShares[0];
            };
            expect(await listShare()).toMatchObject({ addressRevision: expect.any(String) });
            expect((await listShare()).addressRevision).toBe(addressRevision);
            const guestBody = served.json().content.body;
            if (mode === 'e2ee') {
                const key = openPublicShareDataKeyV1({ encryptedDataKey: served.json().encryptedDataKey, secret: fragmentSecret });
                expect(key).toEqual(copyKey);
                expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(guestBody), copyKey))
                    .toMatchObject({ status: 'authenticated', value: { body: 'portable fixture' } });
            } else {
                expect(decodePlainArtifactStoredContent(guestBody)).toEqual({ body: 'portable fixture' });
            }
            const guest = await openGuest('portable fixture', viewerOrigin, lookupId);
            const posted = await guest.post({ name: 'Ada', text: 'Keep this review while updating the Workflow' });
            if (!posted.ok) throw new Error(`Could not post a Workflow review (${posted.failure})`);
            expect(await updateArtifact({ artifactId: copy, actorUserId: sourceOwner.ownerId, expectedHeaderVersion: 1, body: {
                bytes: await encode({ body: 'updated portable fixture' }, copyKey), expectedVersion: 1,
            } })).toMatchObject({ ok: true, didWrite: true, body: { version: 2 } });
            const reopened = await openGuest('updated portable fixture', viewerOrigin, lookupId);
            const reopenedReview = await reopened.list();
            expect(reopenedReview).toMatchObject({ ok: true, value: { comments: expect.arrayContaining([
                expect.objectContaining({ id: posted.value.id, mine: true }),
            ]) } });
            expect(await db.publicSessionShare.findUnique({ where: { artifactId: copy }, select: { id: true } })).toEqual({ id: publicShare.id });

            const replacementLookup = crypto.randomUUID();
            const workflowCopyMutation = {
                header: privacyKit.encodeBase64(await encode({ kind: 'workflow-definition.v1', publication: true, title: 'Replacement' }, copyKey)),
                body: privacyKit.encodeBase64(await encode({ body: 'replacement portable fixture' }, copyKey)),
                expectedHeaderVersion: 1,
                expectedBodyVersion: 2,
            };
            const replaceLink = (mutation: typeof workflowCopyMutation, omitReviewKey = false) => app.inject({
                method: 'POST', url: '/v1/public-shares', headers: ownerHeaders,
                payload: { subject: { kind: 'artifact', id: copy }, lookupId: replacementLookup, keyDerivation: 'fragment_v1',
                    workflowSourceArtifactId: source, workflowCopyMutation: mutation, commentMode: 'open', ...(!omitReviewKey && reviewKeys ? { reviewKeys } : {}),
                    ...(mode === 'e2ee' ? { encryptedDataKey: wrapForGuest(copyKey) } : {}) },
            });
            const stale = await replaceLink({ ...workflowCopyMutation, expectedBodyVersion: 1 });
            expect(stale.statusCode, stale.body).toBe(409);
            expect(stale.json()).toMatchObject({ error: 'version_mismatch' });
            if (mode === 'e2ee') {
                const refused = await replaceLink(workflowCopyMutation, true);
                expect(refused.json()).toMatchObject({ error: 'public_share_review_key_required' });
            }
            expect(await db.artifact.findUnique({ where: { id: copy }, select: { bodyVersion: true } })).toEqual({ bodyVersion: 2 });
            await openGuest('updated portable fixture', viewerOrigin, lookupId);
            const replacement = await replaceLink(workflowCopyMutation);
            expect(replacement.statusCode, replacement.body).toBe(200);
            expect(replacement.json()).toMatchObject({ workflowCopyRevision: { headerVersion: 2, bodyVersion: 3 } });
            const replacementRevision = replacement.json().publicShare.addressRevision;
            expect(replacementRevision).not.toBe(addressRevision);
            const settings = await app.inject({ method: 'PATCH', url: `/v1/public-shares/${publicShare.id}`, headers: ownerHeaders,
                payload: { artifactId: copy, commentVisibility: 'everyone' } });
            expect(settings.statusCode, settings.body).toBe(200);
            expect(settings.json().publicShare.addressRevision).toBe(replacementRevision);
            expect((await listShare()).addressRevision).toBe(replacementRevision);
            expect((await visitor(lookupId)).statusCode).toBe(404);
            const shown = await visitor(replacementLookup, replacement.json().viewerOrigin);
            expect(shown.statusCode, shown.body).toBe(200);
            expect(await db.artifact.findUnique({ where: { id: copy }, select: { bodyVersion: true } })).toEqual({ bodyVersion: 3 });
            const issuedBody: string = shown.json().content.body;
            if (mode === 'e2ee') {
                expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(issuedBody), copyKey))
                    .toMatchObject({ status: 'authenticated', value: { body: 'replacement portable fixture' } });
            } else {
                expect(decodePlainArtifactStoredContent(issuedBody)).toEqual({ body: 'replacement portable fixture' });
            }
            // The Home cannot derive an E2EE copy's id, so deleting the source reaches the copy's link through its recorded source.
            expect(await deleteArtifact({ artifactId: source, actorUserId: sourceOwner.ownerId })).toMatchObject({ ok: true });
            expect((await visitor(replacementLookup, replacement.json().viewerOrigin)).statusCode).toBe(404);
        });
    });

    it.each(['Workflow', 'Artifact', 'older HTTP'] as const)('withdraws the anonymous publication when the owner deletes through %s', async entryPoint => {
        const owner = await prepareArtifactOwner('plain', new Uint8Array(32), 75);
        const artifactId = crypto.randomUUID();
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const source = { artifactId, ownerAccountId: owner.ownerId, access: 'owner' as const, encryptionMode: 'plain' as const,
            dataKey: null, revision, header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision, metadata: { title: 'Published Workflow' } },
            body: JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1, defaults: {}, inputs: [], blocks: [
                { kind: 'step', id: 'step-1', document: { text: 'Portable step', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            ] } }) };
        const writeArtifact = async (input: Pick<typeof source, 'artifactId' | 'body'> & { header: Record<string, unknown>; idScope?: ArtifactIdScopeV1 }) =>
            createArtifact({ artifactId: input.artifactId, actorUserId: owner.ownerId, idScope: input.idScope,
                kind: tryDeriveArtifactStoredKindV1(input.header),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(input.header)),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: input.body })),
                dataEncryptionKey: privacyKit.decodeBase64(owner.dataEncryptionKey) });
        expect(await writeArtifact(source)).toMatchObject({ ok: true });
        await withAuthenticatedTestApp(app => { publicShareRoutes(app); artifactsRoutes(app); }, async app => {
            const headers = { 'x-test-user-id': owner.ownerId };
            const readSource = async () => {
                const response = await app.inject({ url: `/v1/artifacts/${artifactId}`, headers });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            expect(await readSource()).not.toHaveProperty('hasOpenLinkedPublication');
            const rows = new Map<string, Omit<typeof source, 'header'> & { header: Record<string, unknown> }>([[artifactId, source]]);
            const read = async (id: string) => await db.artifact.findUnique({ where: { id }, select: { id: true } }) ? rows.get(id) ?? null : null;
            const issued: ArtifactPublicLinkIssuedV1[] = [];
            const links = createArtifactPublicLinkActionsV1({ read,
                randomBytes: size => crypto.getRandomValues(new Uint8Array(size)),
                writePublicCopy: async copy => {
                    expect(await writeArtifact(copy)).toMatchObject({ ok: true });
                    rows.set(copy.artifactId, { ...source, ...copy });
                },
                onPublicLinkIssued: value => { issued.push(value); },
                request: async ({ method, path, body }) => {
                    const response = await app.inject({ method, url: path,
                        headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
                        payload: body === undefined ? undefined : JSON.stringify(body) });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                },
            });
            const created = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(
                await links({ actionId: 'artifact.public_link.create', input: { artifactId } }));
            expect(issued).toHaveLength(1);
            const link = issued[0]!;
            const visitor = () => app.inject({ url: `/v1/public-shares/${link.lookupId}/content`, headers: { host: new URL(link.url).host } });
            expect((await visitor()).statusCode).toBe(200);
            expect(await readSource()).toHaveProperty('hasOpenLinkedPublication', true);
            await db.publicSessionShare.update({ where: { id: created.publicShare.id }, data: { expiresAt: new Date(0) } });
            expect(await readSource()).not.toHaveProperty('hasOpenLinkedPublication');
            await db.publicSessionShare.update({ where: { id: created.publicShare.id }, data: { expiresAt: null } });
            const unused = () => { throw new Error('Unrelated Workflow port called during delete'); };
            const remove = async (id: string, options?: { expectedRevision?: typeof revision }) => {
                const expected = options?.expectedRevision;
                const suffix = expected ? `/revision/${expected.headerVersion}/${expected.bodyVersion}` : '';
                const response = await app.inject({ method: 'DELETE', url: `/v1/artifacts/${id}${suffix}`, headers });
                return response.statusCode === 200 ? { ok: true as const }
                    : { ok: false as const, errorCode: response.statusCode === 409 ? 'version_mismatch' : 'not_found', error: response.body };
            };
            const definitions = createWorkflowDefinitionActions({ encodeListCursor: unused, artifactStore: {
                read, readPublicLinkResource: read, list: unused, create: unused, update: unused, delete: remove,
            } });
            const executor = createActionExecutor({
                workflowAction: createWorkflowActionExecutor({ definitions, isWorkflowFeatureEnabled: () => entryPoint !== 'Artifact', runs: { execute: unused } }),
                artifactAction: async args => {
                    if (args.actionId === 'artifact.get') {
                        const row = await read(args.input.artifactId);
                        if (!row) return { artifact: null };
                        const { encryptionMode: _mode, dataKey: _key, ...artifact } = row;
                        return { artifact: { ...artifact, publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1 } };
                    }
                    if (args.actionId === 'artifact.delete') {
                        const result = await remove(args.input.artifactId, args.input);
                        return result.ok ? { artifactId: args.input.artifactId, deleted: true } : result;
                    }
                    return unused();
                },
            });
            const context = { surface: 'ui', authority: 'present_user', runtimeAccountId: owner.ownerId,
                expectedAccountId: owner.ownerId, actionCaller: { kind: 'host' },
                actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
                    'artifact.delete': ['ui'], 'workflow.definition.delete': ['ui'],
                } }) } as const;
            if (entryPoint === 'Workflow') {
                await expect(executor.execute('workflow.definition.delete', { definitionId: artifactId }, context))
                    .resolves.toMatchObject({ ok: true, result: { deleted: true, definitionId: artifactId } });
            } else if (entryPoint === 'Artifact') {
                await expect(executor.execute('artifact.delete', { artifactId, expectedRevision: { ...revision, bodyVersion: 2 } }, context))
                    .resolves.toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
                expect((await visitor()).statusCode).toBe(200);
                await expect(executor.execute('artifact.delete', { artifactId, expectedRevision: revision }, context))
                    .resolves.toMatchObject({ ok: true, result: { deleted: true, artifactId } });
            } else {
                await expect(remove(artifactId)).resolves.toEqual({ ok: true });
            }
            expect((await visitor()).statusCode).toBe(404);
            if (entryPoint === 'older HTTP') {
                // A stale Share sheet can reach Home after its source was deleted. The copy
                // still exists on this older path, but it can no longer be published.
                const retry = await app.inject({ method: 'POST', url: '/v1/public-shares', headers,
                    payload: { subject: created.publicShare.subject, workflowSourceArtifactId: artifactId,
                        lookupId: 'stale-workflow-publication-lookup', keyDerivation: 'fragment_v1' } });
                expect(retry.statusCode, retry.body).toBe(403);
            } else {
                await expect(db.artifact.findUnique({ where: { id: created.publicShare.subject.id } })).resolves.toBeNull();
            }
        });
    });

    it('publishes the copy when an unclassified plain Workflow source is server sealed', async () => {
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST', 'server_sealed');
        try {
            const owner = await prepareArtifactOwner('plain', new Uint8Array(32), 76);
            const artifactId = crypto.randomUUID();
            const copyId = crypto.randomUUID();
            for (const id of [artifactId, copyId]) {
                const header = { kind: 'workflow-definition.v1', definitionId: id, ...(id === copyId ? { publication: true } : {}) };
                expect(await createArtifact({ artifactId: id, actorUserId: owner.ownerId,
                    ...(id === copyId ? { kind: tryDeriveArtifactStoredKindV1(header) } : {}),
                    header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)),
                    body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: id })),
                    dataEncryptionKey: privacyKit.decodeBase64(owner.dataEncryptionKey) })).toMatchObject({ ok: true });
            }
            await db.artifact.update({ where: { id: artifactId }, data: { kind: null } });
            const storedSource = await db.artifact.findUniqueOrThrow({ where: { id: artifactId }, select: { header: true, kind: true } });
            expect(storedSource.kind).toBeNull();
            expect(JSON.parse(new TextDecoder().decode(storedSource.header))).toMatchObject({ t: 'sealed_v1' });
            await withAuthenticatedTestApp(publicShareRoutes, async app => {
                const startedAt = Date.now();
                const response = await app.inject({ method: 'POST', url: '/v1/public-shares',
                    headers: { 'x-test-user-id': owner.ownerId }, payload: { subject: { kind: 'artifact', id: copyId },
                        lookupId: 'sealed-copy-lookup', keyDerivation: 'fragment_v1',
                        workflowSourceArtifactId: artifactId } });
                expect(response.statusCode, response.body).toBe(200);
                const { publicShare } = StoredContentPublicShareCreateResponseV1Schema.parse(response.json());
                expect(publicShare.subject.id).toBe(copyId);
                expect(publicShare.expiresAt).toBeGreaterThanOrEqual(startedAt + 7 * 86_400_000);
                expect(publicShare.expiresAt).toBeLessThanOrEqual(Date.now() + 7 * 86_400_000);
            });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('updates Artifact review settings as the owner without rotating or spending the public link', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = crypto.randomUUID();
        const lookupId = crypto.randomUUID();
        const header = { kind: 'design_preview.v1', title: 'Review' };
        expect(await createArtifact({
            artifactId, actorUserId: owner.id, kind: tryDeriveArtifactStoredKindV1(header),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Review' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });

        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/public-shares',
                headers: { 'x-test-user-id': owner.id },
                payload: { subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1', maxUses: 1 } });
            expect(created.statusCode, created.body).toBe(200);
            const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
            expect(publicShare).toMatchObject({ commentMode: 'open', commentVisibility: 'own_and_replies', addressRevision: expect.any(String) });
            const content = await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/content`,
                headers: { host: new URL(viewerOrigin).host } });
            expect(content.statusCode, content.body).toBe(200);
            const update = (accountId: string, subject = artifactId) => app.inject({
                method: 'PATCH', url: `/v1/public-shares/${publicShare.id}`, headers: { 'x-test-user-id': accountId },
                payload: { artifactId: subject, commentMode: 'view_only', commentVisibility: 'everyone' },
            });
            expect((await update(outsider.id)).statusCode).toBe(403);
            expect((await update(owner.id, crypto.randomUUID())).statusCode).toBe(403);
            const changed = await update(owner.id);
            expect(changed.statusCode, changed.body).toBe(200);
            expect(content.json()).not.toHaveProperty('addressRevision');
            expect(changed.json()).toMatchObject({ publicShare: { id: publicShare.id, useCount: 1, maxUses: 1, addressRevision: publicShare.addressRevision,
                commentMode: 'view_only', commentVisibility: 'everyone' } });
            const retained = await db.publicSessionShare.findUniqueOrThrow({ where: { id: publicShare.id } });
            expect(Buffer.from(retained.tokenHash)).toEqual(createHash('sha256').update(lookupId).digest());
            expect(retained.useCount).toBe(1);
        });
    });

    it('keeps the Store listing of a Plain preview on the owner’s side of its public link', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = crypto.randomUUID();
        const lookupId = crypto.randomUUID();
        const publicHeader = { kind: 'design_preview.v1', title: 'Listed' };
        const header = { ...publicHeader, publishedAs: { indexUrl: 'https://store.internal.example.test', listingId: 'listed' } };
        expect(await createArtifact({
            artifactId, actorUserId: owner.id, kind: tryDeriveArtifactStoredKindV1(header),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Listed' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        const stored = await db.artifact.findUniqueOrThrow({ where: { id: artifactId }, select: { header: true } });

        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: { 'x-test-user-id': owner.id },
                payload: { subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1' } });
            expect(created.statusCode, created.body).toBe(200);
            const { viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
            const content = await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/content`,
                headers: { host: new URL(viewerOrigin).host } });
            expect(content.statusCode, content.body).toBe(200);
            const shown = StoredContentPublicShareReadResponseV1Schema.parse(content.json());
            if (shown.content.kind !== 'artifact') throw new Error('Expected the Preview');
            expect(decodePlainArtifactStoredContent(shown.content.header)).toEqual(publicHeader);
        });
        expect(await db.artifact.findUniqueOrThrow({ where: { id: artifactId }, select: { header: true } })).toEqual(stored);
    });

    it.each(['plain', 'e2ee'] as const)('edits %s Artifact public-link limits through the Action and Home', async mode => {
        const key = new Uint8Array(32).fill(52);
        const { ownerId, ...envelope } = await prepareArtifactOwner(mode, key, 52);
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = crypto.randomUUID();
        const header = { title: 'Public document' };
        const body = 'Public text';
        const encode = async (value: unknown) => privacyKit.decodeBase64(mode === 'plain' ? encodePlainArtifactStoredContent(value)
            : privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, key)));
        expect(await createArtifact({ artifactId, actorUserId: ownerId, kind: tryDeriveArtifactStoredKindV1(header), header: await encode(header),
            body: await encode({ body }), ...envelope, dataEncryptionKey: privacyKit.decodeBase64(envelope.dataEncryptionKey),
        })).toMatchObject({ ok: true });

        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const issued: ArtifactPublicLinkIssuedV1[] = [];
            const links = createArtifactPublicLinkActionsV1({
                read: async () => ({ artifactId, ownerAccountId: ownerId, access: 'owner', encryptionMode: mode,
                    dataKey: mode === 'e2ee' ? key : null, header, body, revision: { headerVersion: 1, bodyVersion: 1 } }),
                randomBytes: size => crypto.getRandomValues(new Uint8Array(size)),
                onPublicLinkIssued: value => { issued.push(value); },
                request: async ({ method, path, body }) => {
                    const response = await app.inject({ method, url: path, headers: { 'x-test-user-id': ownerId },
                        ...(body === undefined ? {} : { payload: JSON.stringify(body), headers: {
                            'x-test-user-id': ownerId, 'content-type': 'application/json',
                        } }),
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                },
            });
            const now = Date.now();
            const day = 86_400_000;
            const { publicShare } = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(
                await links({ actionId: 'artifact.public_link.create', input: { artifactId, commentMode: 'off' } }));
            expect(publicShare).toMatchObject({ maxUses: null, useCount: 0 });
            expect(publicShare.expiresAt).toBeGreaterThanOrEqual(now + 7 * day);
            expect(publicShare.expiresAt).toBeLessThanOrEqual(Date.now() + 7 * day);
            const [link] = issued;
            if (!link) throw new Error('Public link was not issued');
            const visitor = () => app.inject({ url: `/v1/public-shares/${link.lookupId}/content`, headers: { host: new URL(link.url).host } });
            const original = await visitor();
            expect(original.statusCode, original.body).toBe(200);
            const shareId = publicShare.id;
            const update = async (settings: { expiresAt?: number | null; maxUses?: number | null }) =>
                ArtifactActionOutputSchemasV1['artifact.public_link.update'].parse(await links({
                    actionId: 'artifact.public_link.update', input: { artifactId, shareId, ...settings },
                })).publicShare;
            const identity = { id: shareId, addressRevision: publicShare.addressRevision, useCount: 1 };
            expect(await update({ expiresAt: null })).toMatchObject({ ...identity, expiresAt: null, maxUses: null });
            expect(await update({ maxUses: 10 })).toMatchObject({ ...identity, expiresAt: null, maxUses: 10 });
            expect(await update({ expiresAt: now + 30 * day })).toMatchObject({ ...identity, expiresAt: now + 30 * day, maxUses: 10 });

            const denied = await app.inject({ method: 'PATCH', url: `/v1/public-shares/${shareId}`,
                headers: { 'x-test-user-id': outsider.id }, payload: { artifactId, expiresAt: null, maxUses: null } });
            expect(denied.statusCode).toBe(403);
            expect(denied.json()).toEqual({ error: 'artifact_access_forbidden' });
            expect(await update({ maxUses: 1 })).toMatchObject({ ...identity, expiresAt: now + 30 * day, maxUses: 1 });
            expect((await visitor()).statusCode).toBe(404);
            expect(await update({ expiresAt: now - 1, maxUses: null })).toMatchObject({ ...identity, expiresAt: now - 1, maxUses: null });
            expect((await visitor()).statusCode).toBe(404);
            expect(await update({ expiresAt: now + 30 * day })).toMatchObject({ ...identity, expiresAt: now + 30 * day, maxUses: null });
            const reopened = await visitor();
            expect(reopened.statusCode, reopened.body).toBe(200);
            expect(reopened.json().encryptedDataKey).toEqual(original.json().encryptedDataKey);
            if (mode === 'e2ee') {
                expect(openPublicShareDataKeyV1({ encryptedDataKey: reopened.json().encryptedDataKey, secret: link.secret })).toEqual(key);
            }
            expect(issued).toHaveLength(1);
            const replacement = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(
                await links({ actionId: 'artifact.public_link.create', input: { artifactId, expiresAt: null, commentMode: 'off' } }));
            expect(replacement.publicShare).toMatchObject({ expiresAt: null, useCount: 0 });
            expect(replacement.publicShare.addressRevision).not.toBe(publicShare.addressRevision);
        });
    });

    it.each(['plain', 'e2ee'] as const)('edits the existing %s Session publication without rotating its address', async mode => {
        const machineKey = new Uint8Array(32).fill(19);
        const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
        const material = createAccountScopedCryptoMaterialSnapshotV1({
            accountEncryptionMode: 'e2ee', material: { type: 'dataKey', machineKey }, dataKeyPublicKey: contentPublicKey,
        });
        const owner = await db.account.create({ data: {
            ...(mode === 'e2ee' ? createSignedAccountContentBinding(contentPublicKey) : {}), encryptionMode: mode,
        } });
        const key = new Uint8Array(32).fill(17);
        const secret = 'A'.repeat(43);
        const seal = async (value: unknown) => privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, key));
        const ownerMetadata = { v: 1 as const, workspace: {} };
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: mode,
            metadata: mode === 'plain' ? '{"v":1}' : await seal({ v: 1 }), metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify(mode === 'plain' ? createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata)
                : sealSessionOwnerMetadataEnvelopeV1({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    material: material.material, ownerMetadata, randomBytes: length => new Uint8Array(length).fill(7),
                })),
        } });
        const lookupId = crypto.randomUUID();
        const headers = { 'x-test-user-id': owner.id };
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const startedAt = Date.now();
            const created = await app.inject({ method: 'POST', url: '/v1/public-shares', headers,
                payload: { subject: { kind: 'session', id: session.id }, lookupId, keyDerivation: 'fragment_v1',
                    isConsentRequired: true, networkOff: true,
                    ...(mode === 'e2ee' ? { encryptedDataKey: sealPublicShareDataKeyV1({ dataKey: key, secret,
                        randomBytes: size => crypto.getRandomValues(new Uint8Array(size)) }) } : {}) } });
            expect(created.statusCode, created.body).toBe(200);
            const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
            const { expiresAt } = publicShare;
            expect(expiresAt).toBeGreaterThanOrEqual(startedAt + 7 * 86_400_000);
            expect(expiresAt).toBeLessThanOrEqual(Date.now() + 7 * 86_400_000);
            expect(publicShare.maxUses).toBeNull();
            const visitor = () => app.inject({ url: `/v1/public-shares/${lookupId}/content?consent=true`,
                headers: { host: new URL(viewerOrigin).host } });
            const opened = await visitor();
            expect(opened.statusCode, opened.body).toBe(200);
            const update = async (updateSettings: { expiresAt?: number | null; maxUses?: number | null }) => {
                const request = bindSessionAccessActionHttpRequestV1('session.public_link.create', { sessionId: session.id, updateSettings });
                const response = await app.inject({ method: 'POST', url: request.path,
                    headers: { ...headers, 'content-type': 'application/json' }, payload: JSON.stringify(request.body) });
                expect(response.statusCode, response.body).toBe(200);
                return projectSessionPublicLinkUpdateActionResultV1(response.json());
            };
            expect(publicShare.addressRevision).toEqual(expect.any(String));
            const identity = { id: publicShare.id, addressRevision: publicShare.addressRevision, useCount: 1,
                isConsentRequired: true, networkOff: true, updated: true };
            const ownerPath = `/v1/sessions/${session.id}/public-share`;
            const legacyUpdate = await app.inject({ method: 'POST', url: ownerPath, headers,
                payload: { isConsentRequired: true, networkOff: true } });
            expect(legacyUpdate.statusCode, legacyUpdate.body).toBe(200);
            expect(projectSessionPublicLinkActionResultV1(legacyUpdate.json())).toMatchObject({
                id: publicShare.id, addressRevision: publicShare.addressRevision, expiresAt, useCount: 1,
            });
            expect(await update({ maxUses: 1 })).toMatchObject({ ...identity, expiresAt, maxUses: 1 });
            expect((await visitor()).statusCode).toBe(404);
            expect(await update({ expiresAt: null, maxUses: null })).toMatchObject({ ...identity, expiresAt: null, maxUses: null });
            const keepNever = await app.inject({ method: 'POST', url: ownerPath, headers,
                payload: { isConsentRequired: true, networkOff: true } });
            expect(keepNever.statusCode, keepNever.body).toBe(200);
            expect(projectSessionPublicLinkActionResultV1(keepNever.json())?.expiresAt).toBeNull();
            const reopened = await visitor();
            expect(reopened.statusCode, reopened.body).toBe(200);
            expect(reopened.json().encryptedDataKey).toEqual(opened.json().encryptedDataKey);
            if (mode === 'e2ee') {
                expect(openPublicShareDataKeyV1({ encryptedDataKey: reopened.json().encryptedDataKey, secret })).toEqual(key);
            }
        });
    });

    it('lets the admitted guest continue a one-use link across network changes', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = crypto.randomUUID();
        const lookupId = crypto.randomUUID();
        const header = { kind: 'text', title: 'Review' };
        expect(await createArtifact({
            artifactId, actorUserId: owner.id, kind: tryDeriveArtifactStoredKindV1(header),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Review' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/public-shares',
                headers: { 'x-test-user-id': owner.id },
                payload: { subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1', maxUses: 1 } });
            expect(created.statusCode, created.body).toBe(200);
            const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
            const visit = (guestSecret: string, remoteAddress: string, agent: string) => app.inject({ method: 'GET',
                url: `/v1/public-shares/${lookupId}/content`, remoteAddress,
                headers: { host: new URL(viewerOrigin).host, 'x-public-share-guest-secret': guestSecret, 'user-agent': agent } });
            const secret = 'A'.repeat(43);
            expect((await visit(secret, '192.0.2.1', 'first')).statusCode).toBe(200);
            await db.publicShareAccessLog.updateMany({ where: { publicShareId: publicShare.id },
                data: { accessedAt: new Date(Date.now() - 11 * 60 * 1000) } });
            expect((await visit(secret, '192.0.2.2', 'second')).statusCode).toBe(200);
            expect((await visit('B'.repeat(43), '192.0.2.1', 'first')).statusCode).toBe(404);
            expect(await db.publicSessionShare.findUnique({ where: { id: publicShare.id } })).toMatchObject({ useCount: 1 });
            expect(await db.publicShareAccessLog.count({ where: { publicShareId: publicShare.id } })).toBe(2);
            await db.publicShareAccessLog.deleteMany({ where: { publicShareId: publicShare.id } });
            expect((await visit(secret, '192.0.2.2', 'second')).statusCode).toBe(200);
            expect(await db.publicShareAccessLog.count({ where: { publicShareId: publicShare.id } })).toBe(1);
            const rotated = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: { 'x-test-user-id': owner.id },
                payload: { subject: { kind: 'artifact', id: artifactId }, lookupId: crypto.randomUUID(), keyDerivation: 'fragment_v1', maxUses: 1 } });
            expect(rotated.statusCode, rotated.body).toBe(200);
            expect((await visit(secret, '192.0.2.2', 'second')).statusCode).toBe(404);
            expect(await db.publicShareGuestGrant.count({ where: { publicShareId: publicShare.id } })).toBe(0);
        });
    });

    it('isolates guest threads and email while allowing the owner to moderate', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = crypto.randomUUID();
        const lookupId = crypto.randomUUID();
        const header = { kind: 'design_preview.v1', title: 'Review' };
        expect(await createArtifact({
            artifactId, actorUserId: owner.id, kind: tryDeriveArtifactStoredKindV1(header),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Review' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const ownerHeaders = { 'x-test-user-id': owner.id };
            const created = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: ownerHeaders,
                payload: { subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1' } });
            expect(created.statusCode, created.body).toBe(200);
            const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
            const url = `/v1/public-shares/${lookupId}`;
            const a = { host: new URL(viewerOrigin).host, 'x-public-share-guest-secret': 'A'.repeat(43) };
            const b = { ...a, 'x-public-share-guest-secret': 'B'.repeat(43) };
            const post = (headers: typeof a) => app.inject({ method: 'POST', url: `${url}/comments`, headers,
                payload: { localId: crypto.randomUUID(), email: { t: 'plain', v: 'ada@example.test' },
                    content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Looks good' }],
                        publicReview: { name: 'Ada', pin: { frameId: 'frame', nodeId: 'node', x: 0.25, y: 0.5 } } } } } });
            expect((await app.inject({ method: 'GET', url: `${url}/content`, headers: a })).statusCode).toBe(200);
            expect((await app.inject({ method: 'GET', url: `${url}/content`, headers: b })).statusCode).toBe(200);
            // A guest who takes back the only comment leaves nothing to list; the next comment brings the Discussion back.
            const listed = async () => {
                const result = await listDiscussions({ actorAccountId: owner.id, state: 'active', publicReviewArtifactId: artifactId,
                    authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }) });
                if (!result.ok) throw new Error(result.error);
                return result.value.discussions;
            };
            const only = await post(a);
            const [opened] = await listed();
            expect((await app.inject({ method: 'DELETE', url: `${url}/comments/${only.json().comment.id}`, headers: a })).statusCode).toBe(200);
            expect(await listed()).toEqual([]);
            expect(await getDiscussion({ actorAccountId: owner.id, discussionId: opened!.id,
                authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }) }))
                .toEqual({ ok: false, error: 'discussion_not_found' });
            const posted = await post(a);
            expect(posted.statusCode, posted.body).toBe(200);
            const { comment } = posted.json();
            expect(comment).toMatchObject({ mine: true, content: { t: 'plain', v: {
                publicReview: { name: 'Ada', pin: { frameId: 'frame', nodeId: 'node', x: 0.25, y: 0.5 } },
            } } });
            expect((await app.inject({ method: 'GET', url: `${url}/comments`, headers: b })).json().comments).toEqual([]);
            const settings = `/v1/public-shares/${publicShare.id}`;
            const replyLocalId = crypto.randomUUID();
            const ownerReply = await app.inject({ method: 'POST', url: `${settings}/review-comments`, headers: ownerHeaders, payload: {
                artifactId, comment: { localId: replyLocalId, replyTo: comment.id,
                    content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Thank you' }], publicReview: { name: 'Owner' } } } },
            } });
            expect(ownerReply.statusCode, ownerReply.body).toBe(200);
            expect((await app.inject({ method: 'GET', url: `${url}/comments`, headers: a })).json().comments)
                .toMatchObject([{ id: ownerReply.json().comment.id, replyTo: comment.id, mine: false }, { id: comment.id, mine: true }]);
            expect((await app.inject({ method: 'GET', url: `${url}/comments`, headers: b })).json().comments).toEqual([]);
            expect((await app.inject({ method: 'PATCH', url: settings, headers: ownerHeaders,
                payload: { artifactId, commentMode: 'view_only', commentVisibility: 'everyone' } })).statusCode).toBe(200);
            expect((await post(a)).json().error).toBe('public_share_comments_disabled');
            const page = await app.inject({ method: 'GET', url: `${url}/comments`, headers: b });
            expect(page.json().comments).toMatchObject([{ id: ownerReply.json().comment.id, mine: false }, { id: comment.id, mine: false }]);
            expect(page.body).not.toContain('ada@example.test');
            expect(page.body).not.toContain('sourceWorkRef');
            expect(page.body).not.toContain('guestSecretHash');
            const ownerPage = await app.inject({ method: 'GET', url: `${settings}/review-comments?artifactId=${artifactId}`, headers: ownerHeaders });
            expect(ownerPage.json().comments).toEqual([
                expect.objectContaining({ id: ownerReply.json().comment.id, author: 'owner' }),
                expect.objectContaining({ id: comment.id, author: 'guest', email: { t: 'plain', v: 'ada@example.test' } }),
            ]);
            const readReply = (localId: string, selectedArtifactId = artifactId) => app.inject({ method: 'GET', headers: ownerHeaders,
                url: `${settings}/review-comments?${new URLSearchParams({ artifactId: selectedArtifactId, localId, limit: '1' })}` });
            const exact = await readReply(replyLocalId);
            expect(exact.statusCode, exact.body).toBe(200);
            expect(exact.json()).toMatchObject({ matchedLocalId: replyLocalId, nextBeforeSeq: null, comments: [
                { ...ownerReply.json().comment, author: 'owner' },
            ] });
            const guestRow = await db.discussionMessage.findUniqueOrThrow({ where: { id: comment.id } });
            expect((await readReply(guestRow.localId!)).json()).toEqual({
                discussionId: ownerPage.json().discussionId, nextBeforeSeq: null, comments: [],
            });
            expect((await readReply(replyLocalId, crypto.randomUUID())).statusCode).toBe(403);
            const attention = await readDiscussionAttention({ actorAccountId: owner.id, discussionId: ownerPage.json().discussionId,
                authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }) });
            expect(attention).toMatchObject({ ok: true, value: { discussions: [{
                discussion: { unreadCount: 1 }, occurrences: [{ type: 'update', message: { id: comment.id } }],
            }] } });
            const moderate = (hidden: boolean) => app.inject({ method: 'PATCH', url: `${settings}/review-comments/${comment.id}`,
                headers: ownerHeaders, payload: { artifactId, hidden } });
            expect((await moderate(true)).statusCode).toBe(200);
            expect((await app.inject({ method: 'GET', url: `${url}/comments`, headers: b })).json().comments)
                .toMatchObject([{ id: ownerReply.json().comment.id }]);
            expect((await moderate(false)).statusCode).toBe(200);
            expect((await app.inject({ method: 'GET', url: `${url}/comments`, headers: b })).json().comments)
                .toMatchObject([{ id: ownerReply.json().comment.id }, { id: comment.id }]);
            expect((await app.inject({ method: 'DELETE', url: `${settings}/review-comments/${comment.id}`,
                headers: ownerHeaders, payload: { artifactId } })).statusCode).toBe(200);
            expect((await app.inject({ method: 'GET', url: `${url}/comments`, headers: b })).json().comments)
                .toMatchObject([{ id: ownerReply.json().comment.id }]);

            const setVisibility = (commentVisibility: string) => app.inject({ method: 'PATCH', url: settings, headers: ownerHeaders,
                payload: { artifactId, commentMode: 'open', commentVisibility } });
            expect((await setVisibility('everyone')).statusCode).toBe(200);
            const guestComment = { localId: crypto.randomUUID(),
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Original' }], publicReview: { name: 'Ada' } } } };
            const commentRequest = (payload: unknown) =>
                app.inject({ method: 'POST', url: `${url}/comments`, headers: a, payload });
            const badReply = await commentRequest({ ...guestComment, replyTo: crypto.randomUUID() });
            expect(badReply.statusCode).toBe(400);
            expect(badReply.json()).toEqual({ error: 'discussion_invalid_reply_target' });
            const badEmail = await commentRequest({ ...guestComment, email: { t: 'encrypted', c: 'AA==' } });
            expect(badEmail.statusCode).toBe(400);
            expect(badEmail.json()).toEqual({ error: 'public_share_review_email_invalid' });
            const original = await commentRequest(guestComment);
            expect(original.statusCode, original.body).toBe(200);
            expect((await app.inject({ method: 'PATCH', url: `${url}/comments/${original.json().comment.id}`, headers: a,
                payload: { content: { ...guestComment.content, v: { ...guestComment.content.v, parts: [{ t: 'text', text: 'Edited' }] } } },
            })).statusCode).toBe(200);
            const replay = await commentRequest(guestComment);
            expect(replay.statusCode).toBe(409);
            expect(replay.json()).toEqual({ error: 'discussion_idempotency_conflict' });

            const commentInput = (name: string, replyTo?: string) => ({ localId: crypto.randomUUID(), replyTo,
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Follow up' }], publicReview: { name } } } });
            const thread = await app.inject({ method: 'POST', url: `${url}/comments`, headers: a, payload: commentInput('Ada') });
            const otherReply = await app.inject({ method: 'POST', url: `${url}/comments`, headers: b,
                payload: commentInput('Ben', thread.json().comment.id) });
            const directedReply = await app.inject({ method: 'POST', url: `${settings}/review-comments`, headers: ownerHeaders,
                payload: { artifactId, comment: commentInput('Owner', otherReply.json().comment.id) } });
            expect(directedReply.statusCode, directedReply.body).toBe(200);
            const sharedThread = await app.inject({ method: 'GET', url: `${url}/comments`, headers: a });
            expect(sharedThread.json().comments).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: otherReply.json().comment.id, author: 'guest', mine: false }),
                expect.objectContaining({ id: directedReply.json().comment.id, author: 'owner', mine: false }),
            ]));

            const disposable = await post(b);
            expect(disposable.statusCode, disposable.body).toBe(200);
            const disposableId = disposable.json().comment.id;
            const removeGuestComment = (headers: typeof a) => app.inject({
                method: 'DELETE', url: `${url}/comments/${disposableId}`, headers,
            });
            const foreignDelete = await removeGuestComment(a);
            expect(foreignDelete.statusCode).toBe(404);
            expect(foreignDelete.json()).toEqual({ error: 'discussion_not_found' });
            expect((await app.inject({ method: 'GET', url: `${url}/comments`, headers: b })).json().comments)
                .toEqual(expect.arrayContaining([expect.objectContaining({ id: disposableId, mine: true })]));
            const ownDelete = await removeGuestComment(b);
            expect(ownDelete.statusCode, ownDelete.body).toBe(200);
            expect(await db.discussionMessage.findUnique({ where: { id: disposableId } })).toBeNull();
            // The last comment is gone; the owner's list goes on with the one before it.
            expect(await listed()).toMatchObject([{ latestMessage: { id: directedReply.json().comment.id } }]);

            expect((await setVisibility('own_and_replies')).statusCode).toBe(200);
            const replyId = directedReply.json().comment.id;
            const readGuestIds = async (headers: typeof a) =>
                (await app.inject({ method: 'GET', url: `${url}/comments`, headers })).json().comments.map((row: { id: string }) => row.id);
            expect(await readGuestIds(a)).not.toContain(replyId);
            expect(await readGuestIds(b)).toContain(replyId);
            expect((await app.inject({ method: 'DELETE', url: settings, headers: ownerHeaders })).statusCode).toBe(200);
            expect((await app.inject({ method: 'GET', url: `${url}/comments`, headers: b })).statusCode).toBe(404);
            const history = await app.inject({ url: `/v1/artifacts/${artifactId}/public-review-discussions`, headers: ownerHeaders });
            expect(history.statusCode, history.body).toBe(200);
            const discussionId = ownerPage.json().discussionId;
            expect(history.json().discussions).toContainEqual({ id: discussionId });
            const retained = await readDiscussionMessages({ actorAccountId: owner.id, discussionId,
                authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }) });
            expect(retained).toMatchObject({ ok: true, value: { messages: expect.arrayContaining([
                expect.objectContaining({ id: original.json().comment.id,
                    content: expect.objectContaining({ t: 'plain', v: expect.objectContaining({
                        parts: [{ t: 'text', text: 'Edited' }],
                    }) }) }),
            ]) } });

        });
    });

    it('keeps encrypted guest emails owner-only across Account recovery replacement and erases them with the Account', async () => {
        const artifactId = crypto.randomUUID();
        const lookupId = crypto.randomUUID();
        const fragmentSecret = 'a'.repeat(43);
        const artifactKey = crypto.getRandomValues(new Uint8Array(32));
        const discussionKey = crypto.getRandomValues(new Uint8Array(32));
        const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
        const sealed = async (value: unknown) => ({ t: 'encrypted' as const,
            c: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, discussionKey)) });
        const wrapGuest = (dataKey: Uint8Array) => sealPublicShareDataKeyV1({ dataKey, secret: fragmentSecret, randomBytes });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const url = `/v1/public-shares/${lookupId}`;
            const guestSecret = 'A'.repeat(43);
            const emailText = 'owner-only@example.test';
            const review = { name: 'Private display name', pin: { frameId: 'private-frame', nodeId: 'private-node', x: 0.25, y: 0.5 } };
            const message = { v: 1, parts: [{ t: 'text', text: 'Confidential feedback' }], publicReview: review };
            const ownerHeadersFor = (accountId: string) => ({ 'x-test-user-id': accountId });
            const guestHeadersFor = (origin: string, secret: string) => ({ host: new URL(origin).host, 'x-public-share-guest-secret': secret });
            const openReview = async (headers: ReturnType<typeof guestHeadersFor>) => {
                const content = await app.inject({ method: 'GET', url: `${url}/content`, headers });
                expect(content.statusCode, content.body).toBe(200);
                const reviewOpen = PublicShareReviewOpenV1Schema.parse(content.json().review);
                const page = await app.inject({ method: 'GET', url: `${url}/comments`, headers });
                expect(page.statusCode, page.body).toBe(200);
                expect(page.json().email).toEqual(reviewOpen.email);
                return reviewOpen;
            };
            const guestClient = (viewerOrigin: string, reviewOpen: PublicShareReviewOpenV1) => createPublicShareReviewClient({
                origin: viewerOrigin, lookupId, fragmentSecret, consent: false, guestSecret, encrypted: true, review: reviewOpen,
                randomBytes, fetch: async (target, init) => {
                    const request = new URL(String(target));
                    const result = await app.inject({ method: 'POST', url: request.pathname + request.search, payload: JSON.parse(String(init?.body)),
                        headers: { host: request.host, ...Object.fromEntries(new Headers(init?.headers)) } });
                    return new Response(result.body, { status: result.statusCode });
                },
            });
            const publishAndPost = async (ownerId: string) => {
                const ownerHeaders = ownerHeadersFor(ownerId);
                const admitted = (await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [ownerId]))).get(ownerId);
                if (!admitted) throw new Error('Expected the signed binding before replacement');
                const recipient = { kind: 'other' as const, recipient: admitted.recipient };
                const artifactEnvelope = await sealAccountRecipientDataKey({ recipient, purpose: 'artifact', dataKey: artifactKey, randomBytes });
                const discussionEnvelope = await sealAccountRecipientDataKey({ recipient, purpose: 'discussion', dataKey: discussionKey, randomBytes });
                const header = { kind: 'design_preview.v1', title: 'Preview' };
                expect(await createArtifact({
                    artifactId, actorUserId: ownerId, kind: tryDeriveArtifactStoredKindV1(header),
                    header: await sealSessionDataKeyBundleV0(header, artifactKey),
                    body: await sealSessionDataKeyBundleV0({ body: 'Preview' }, artifactKey),
                    dataEncryptionKey: privacyKit.decodeBase64(artifactEnvelope.encryptedDataKey),
                    expectedOwnerContentPublicKeyFingerprint: artifactEnvelope.recipientContentPublicKeyFingerprint,
                })).toMatchObject({ ok: true });
                const legacyLookup = crypto.randomUUID();
                const reviewKeys = { sealedDiscussionKey: wrapGuest(discussionKey),
                    dataEncryptionKey: discussionEnvelope.encryptedDataKey,
                    expectedOwnerContentPublicKeyFingerprint: discussionEnvelope.recipientContentPublicKeyFingerprint,
                    titleContent: await sealed({ v: 1, title: 'Review' }) };
                const legacy = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: ownerHeaders, payload: {
                    subject: { kind: 'artifact', id: artifactId }, lookupId: legacyLookup, keyDerivation: 'fragment_v1',
                    encryptedDataKey: wrapGuest(artifactKey),
                } });
                expect(legacy.statusCode, legacy.body).toBe(200);
                const legacyLink = StoredContentPublicShareCreateResponseV1Schema.parse(legacy.json()).publicShare;
                const unsealedUpdate = await app.inject({ method: 'PATCH', url: `/v1/public-shares/${legacyLink.id}`, headers: ownerHeaders,
                    payload: { artifactId, commentMode: 'open' } });
                expect(unsealedUpdate.json()).toEqual({ error: 'public_share_review_key_required' });
                expect(unsealedUpdate.statusCode).toBe(409);
                expect(legacyLink.commentMode).toBe('off');
                const activate = (expectedLookupId: string) => app.inject({ method: 'PATCH', url: `/v1/public-shares/${legacyLink.id}`,
                    headers: ownerHeaders, payload: { artifactId, commentMode: 'open', activation: { lookupId: expectedLookupId, keys: reviewKeys } } });
                const staleActivation = await activate(crypto.randomUUID());
                expect(staleActivation.statusCode, staleActivation.body).toBe(409);
                expect(staleActivation.json()).toEqual({ error: 'public_share_review_key_required' });
                const enabled = await activate(legacyLookup);
                expect(enabled.statusCode, enabled.body).toBe(200);
                expect(enabled.json()).toMatchObject({ publicShare: { id: legacyLink.id, commentMode: 'open', useCount: 0 } });
                const created = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: ownerHeaders, payload: {
                    subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1', maxUses: 2,
                    encryptedDataKey: wrapGuest(artifactKey), commentMode: 'off', commentVisibility: 'everyone',
                    reviewKeys,
                } });
                expect(created.statusCode, created.body).toBe(200);
                const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
                // Reopening Share carries only the selected publication, never the guest bearer.
                for (const commentMode of ['view_only', 'open'] as const) {
                    const updated = await app.inject({ method: 'PATCH', url: `/v1/public-shares/${publicShare.id}`,
                        headers: ownerHeaders, payload: { artifactId, commentMode } });
                    expect(updated.statusCode, updated.body).toBe(200);
                    expect(updated.json()).toMatchObject({ publicShare: { id: publicShare.id, commentMode } });
                }
                const a = guestHeadersFor(viewerOrigin, guestSecret);
                const b = guestHeadersFor(viewerOrigin, 'B'.repeat(43));
                expect((await app.inject({ method: 'GET', url: `${url}/content`, headers: b })).statusCode).toBe(200);
                const reviewOpen = await openReview(a);
                expect(reviewOpen).toMatchObject({ commentMode: 'open', commentVisibility: 'everyone' });
                const viewerKey = openPublicShareDataKeyV1({ encryptedDataKey: reviewOpen.sealedDiscussionKey!, secret: fragmentSecret });
                expect(viewerKey).toEqual(discussionKey);
                // The link opened its review Discussion already; without a message it isn't a list row, and never fails the list.
                const listIds = async (query: { publicReviewArtifactId?: string } = {}) => {
                    const listed = await listDiscussions({ actorAccountId: ownerId, state: 'active', ...query,
                        authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }) });
                    return listed.ok ? listed.value.discussions.map(row => row.id) : listed;
                };
                const { reviewDiscussionId } = await db.publicSessionShare.findUniqueOrThrow({ where: { id: publicShare.id } });
                expect(reviewDiscussionId).not.toBeNull();
                expect(await listIds()).toEqual([]);
                expect(await listIds({ publicReviewArtifactId: artifactId })).toEqual([]);
                const client = guestClient(viewerOrigin, reviewOpen);
                const posted = await client.post({ name: review.name, text: message.parts[0]!.text, pins: [review.pin], email: emailText });
                expect(posted).toMatchObject({ ok: true, value: { opened: { text: message.parts[0]!.text } } });
                if (!posted.ok) throw new Error('Public reviewer could not post with email before replacement');
                expect(await listIds()).toEqual([reviewDiscussionId]);
                expect(await listIds({ publicReviewArtifactId: artifactId })).toEqual([reviewDiscussionId]);
                const id = posted.value.id;
                const row = await db.discussionMessage.findUniqueOrThrow({ where: { id } });
                const stored = PublicShareReviewEmailV1Schema.parse(row.publicReviewEmail);
                if (stored.t === 'plain') throw new Error('Expected an encrypted original guest email');
                expect(row).toMatchObject({ content: { t: 'encrypted' },
                    producerV1: { v: 1, kind: 'public_share_guest', shareId: publicShare.id } });
                expect(JSON.stringify(row)).not.toContain(emailText);
                expect(JSON.stringify(row)).not.toContain(message.parts[0]!.text);
                expect(JSON.stringify(row)).not.toContain(review.name);
                expect(JSON.stringify(row)).not.toContain(review.pin.frameId);
                return { publicShare, viewerOrigin, a, b, id, row, stored, viewerKey, reviewKeys,
                    originalProjection: reviewOpen.email, originalPublicKey: recipient.recipient.publicKey };
            };
            let published: Awaited<ReturnType<typeof publishAndPost>> | undefined;
            const seed = 223;
            const owner = await createRotatedE2eeAccount({ seed, beforeRotation: async ownerId => {
                published = await publishAndPost(ownerId);
            } });
            if (!published) throw new Error('Expected a publication created before replacement');
            const { publicShare, viewerOrigin, a, b, id, row, stored, viewerKey, reviewKeys, originalProjection, originalPublicKey } = published;
            const ownerId = owner.accountId;
            const ownerHeaders = ownerHeadersFor(ownerId);
            const reviewOpen = await openReview(a);
            expect(reviewOpen).toMatchObject({ commentMode: 'open', commentVisibility: 'everyone',
                email: { mode: 'encrypted-other', publicKey: privacyKit.encodeBase64(owner.currentRecipient.publicKey) } });
            expect(originalProjection).toEqual({ mode: 'encrypted-other', publicKey: privacyKit.encodeBase64(originalPublicKey) });
            expect(reviewOpen.email).not.toEqual(originalProjection);
            const localId = crypto.randomUUID();
            const send = (payload: unknown) => app.inject({ method: 'POST', url: `${url}/comments`, headers: a, payload });
            const wrongEnvelope = await send({ localId, content: { t: 'plain', v: message } });
            expect(wrongEnvelope.statusCode).toBe(400);
            expect(wrongEnvelope.json()).toEqual({ error: 'discussion_encryption_mode_mismatch' });
            const wrongEmail = await send({ localId, content: await sealed(message), email: { t: 'plain', v: emailText } });
            expect(wrongEmail.statusCode).toBe(400);
            expect(wrongEmail.json()).toEqual({ error: 'public_share_review_email_invalid' });
            expect((await send({ localId, name: review.name, content: await sealed(message) })).statusCode).toBe(400);
            const oldBox = privacyKit.encodeBase64(sealBoxBundle({ plaintext: new TextEncoder().encode(emailText),
                recipientPublicKey: owner.retiredContent.publicKey, randomBytes }));
            const obsoleteEmailEnvelope = await send({ localId, content: await sealed(message), email: { t: 'encrypted', c: oldBox } });
            expect(obsoleteEmailEnvelope.statusCode, obsoleteEmailEnvelope.body).toBe(400);
            expect(obsoleteEmailEnvelope.json()).toEqual({ error: 'public_share_review_email_invalid' });
            const currentAddress = 'current-owner@example.test';
            const current = await guestClient(viewerOrigin, reviewOpen).post({ name: 'Current visitor', text: 'Next review', email: currentAddress });
            expect(current).toMatchObject({ ok: true, value: { opened: { text: 'Next review' } } });
            if (!current.ok) throw new Error('Public reviewer could not post with email after replacement');
            const currentRow = await db.discussionMessage.findUniqueOrThrow({ where: { id: current.value.id } });
            const postedEmail = PublicShareReviewEmailV1Schema.parse(currentRow.publicReviewEmail);
            if (postedEmail.t !== 'encrypted-other') throw new Error('Expected the current guest email X-Wing box');
            expect(JSON.stringify(currentRow)).not.toContain(currentAddress);
            const guest = await app.inject({ method: 'GET', url: `${url}/comments`, headers: b });
            expect(guest.statusCode, guest.body).toBe(200);
            const guestComments = guest.json().comments as Array<{ id: string; mine: boolean; content: { c: string } }>;
            expect(guestComments).toEqual(expect.arrayContaining([expect.objectContaining({ id, mine: false }),
                expect.objectContaining({ id: current.value.id, mine: false })]));
            expect(guest.body).not.toContain(stored.c);
            expect(guest.body).not.toContain(postedEmail.c);
            expect(guest.body).not.toContain('sourceWorkRef');
            const opened = await openSessionDataKeyBundleV0(privacyKit.decodeBase64(guestComments.find(comment => comment.id === id)!.content.c), viewerKey!);
            expect(opened).toMatchObject({ status: 'authenticated', value: message });
            const unavailable = await send({ localId: crypto.randomUUID(), content: await sealed(message) });
            expect(unavailable.statusCode, unavailable.body).toBe(200);
            const unavailableEmailId = unavailable.json().comment.id;
            await db.discussionMessage.update({ where: { id: unavailableEmailId }, data: { publicReviewEmail: { t: 'encrypted', c: 'damaged contact' } } });
            const ownerPage = await app.inject({ method: 'GET',
                url: `/v1/public-shares/${publicShare.id}/review-comments?artifactId=${artifactId}`, headers: ownerHeaders });
            expect(ownerPage.statusCode, ownerPage.body).toBe(200);
            const { discussionId, comments } = PublicShareReviewOwnerCommentsV1Schema.parse(ownerPage.json());
            expect(comments.find(comment => comment.id === unavailableEmailId)).toMatchObject({ id: unavailableEmailId, content: { t: 'encrypted' } });
            expect(comments.find(comment => comment.id === unavailableEmailId)).not.toHaveProperty('email');
            expect(comments.find(comment => comment.id === current.value.id)?.email).toEqual(postedEmail);
            const retainedEmail = comments.find(comment => comment.id === id)?.email;
            expect(retainedEmail).toEqual(stored);
            if (retainedEmail?.t !== 'encrypted-other') throw new Error('Expected the predecessor X-Wing email');
            const currentEmail = comments.find(comment => comment.id === current.value.id)?.email;
            if (currentEmail?.t !== 'encrypted-other') throw new Error('Expected the current X-Wing email');
            const { openPublicShareReviewEmailsV1 } = await import('@happier-dev/protocol/sharing/storedContentPublicShareV1');
            const emails = [retainedEmail, currentEmail];
            await expect(openPublicShareReviewEmailsV1({ emails, contentRoots: [owner.rotatedRoot] }))
                .resolves.toEqual([null, currentAddress]);
            const outgoingRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(seed));
            await expect(openPublicShareReviewEmailsV1({ emails, contentRoots: [owner.rotatedRoot, outgoingRoot] }))
                .resolves.toEqual([emailText, currentAddress]);
            const invalidRotation = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: ownerHeaders, payload: {
                subject: { kind: 'artifact', id: artifactId }, lookupId: crypto.randomUUID(), keyDerivation: 'fragment_v1',
                encryptedDataKey: wrapGuest(artifactKey), commentMode: 'off',
                reviewKeys: { ...reviewKeys, expectedOwnerContentPublicKeyFingerprint: '0'.repeat(64) },
            } });
            expect(invalidRotation.statusCode, invalidRotation.body).toBe(400);
            expect(invalidRotation.json()).toEqual({ error: 'public_share_invalid_review_key' });
            const rotated = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: ownerHeaders, payload: {
                subject: { kind: 'artifact', id: artifactId }, lookupId: crypto.randomUUID(), keyDerivation: 'fragment_v1',
                encryptedDataKey: wrapGuest(artifactKey), commentMode: 'off',
            } });
            expect(rotated.statusCode, rotated.body).toBe(200);
            expect(rotated.json()).toMatchObject({ publicShare: { commentMode: 'off' } });
            const rotatedId = rotated.json().publicShare.id;
            expect(await db.publicSessionShare.findUniqueOrThrow({ where: { id: rotatedId } })).toMatchObject({
                reviewDiscussionId: null, sealedDiscussionKey: null,
            });
            expect((await app.inject({ url: `${url}/comments`, headers: a })).statusCode).toBe(404);
            const historyUrl = `/v1/artifacts/${artifactId}/public-review-discussions`;
            const history = () => app.inject({ url: historyUrl, headers: ownerHeaders });
            expect((await history()).json().discussions).toContainEqual({ id: discussionId });
            expect((await app.inject({ method: 'DELETE', url: `/v1/public-shares/${rotatedId}`, headers: ownerHeaders })).statusCode).toBe(200);
            expect((await history()).json().discussions).toContainEqual({ id: discussionId });
            const retained = await readDiscussionMessages({ actorAccountId: ownerId, discussionId, messageId: id,
                authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }) });
            expect(retained).toMatchObject({ ok: true, value: { messages: [{ id, content: row.content }] } });
            expect(await db.discussionMessage.findUniqueOrThrow({ where: { id }, select: { publicReviewEmail: true } }))
                .toEqual({ publicReviewEmail: stored });
            await expect(deleteAccountForErasure({ accountId: ownerId })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
            expect(await db.discussion.findUnique({ where: { id: discussionId } })).toBeNull();
            expect(await db.discussionMessage.findUnique({ where: { id } })).toBeNull();
        });
    });

    it('keeps an answer about photos when the owner changed them while the guest was writing', async () => {
        const { ownerId, dataEncryptionKey } = await prepareArtifactOwner('plain', new Uint8Array(32), 225);
        const sourceId = crypto.randomUUID();
        const header = { kind: 'design_work.v1', title: 'Three photographs' };
        const frameIds = ['first', 'second', 'third'];
        const photoNode = (frameId: string) => `photo-${frameId}`;
        const assetId = 'photo';
        const image = privacyKit.decodeBase64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==');
        const work: Parameters<typeof freezePublishedDesignTemplateV1>[0] = {
            v: 1, kind: 'design_work.v1', roots: frameIds, viewports: [], themeModes: [], assets: [assetId],
            nodes: Object.fromEntries(frameIds.map(frameId => [frameId, { kind: 'frame', title: frameId, children: [] }])),
            frames: Object.fromEntries(frameIds.map(frameId => [frameId, {
                frameId, frameRevision: 1, styles: {}, stylesheet: '', layerTree: {
                    roots: [photoNode(frameId)],
                    nodes: { [photoNode(frameId)]: { kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: {}, styles: {}, assetId } },
                },
            }])),
        };
        const packed = freezePublishedDesignTemplateV1(work, {
            assets: new Map([[assetId, { assetId, mime: 'image/png', bytes: image }]]), fontFaces: [],
        });
        const blobId = crypto.randomUUID();
        const body = { blobId, mime: 'application/vnd.happier.design-package.v1',
            sha256: createHash('sha256').update(packed).digest('hex'), sizeBytes: packed.byteLength };
        const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        expect(await createArtifact({
            artifactId: sourceId, actorUserId: ownerId, kind: tryDeriveArtifactStoredKindV1(header), header: bytes(header), body: bytes({ body }),
            dataEncryptionKey: privacyKit.decodeBase64(dataEncryptionKey),
            blob: { blobId, content: { t: 'plain', v: privacyKit.encodeBase64(packed) } },
        })).toMatchObject({ ok: true });

        await withAuthenticatedTestApp(app => { publicShareRoutes(app); artifactsRoutes(app); }, async app => {
            const ownerHeaders = { 'x-test-user-id': ownerId };
            const cover = await uploadDesignCoverFixture(app, { artifactId: sourceId, headers: ownerHeaders });
            expect(cover.response.statusCode, cover.response.body).toBe(200);
            expect(cover.response.json()).toEqual({ status: 'saved' });
            const readCover = (id: string) => app.inject({ url: `/v1/artifacts/${id}/cover/1`, headers: ownerHeaders });
            expect((await readCover(sourceId)).json().content).toEqual({ t: 'plain', v: cover.bytes.toString('base64') });
            expect((await app.inject({ url: `/v1/artifacts/${sourceId}/cover/1` })).statusCode).toBe(401);

            const noCover = (content: string) => {
                expect(content).not.toContain(designCoverFixtureJpeg);
                expect(content).not.toContain(cover.blobId);
                expect(content).not.toContain(cover.bytes.toString('base64'));
            };
            const read = async (id: string) => {
                const response = await app.inject({ url: `/v1/artifacts/${id}`, headers: ownerHeaders });
                expect(response.statusCode, response.body).toBe(200);
                noCover(response.body);
                const row = ArtifactHttpReadV1Schema.parse(response.json());
                const header = decodePlainArtifactStoredContent(row.header);
                const { body } = ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent(row.body));
                return { artifactId: id, access: row.access, header, body,
                    revision: { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion } };
            };
            const readBlob = async (id: string, blobId: string) => {
                const response = await app.inject({ url: `/v1/artifacts/${id}/blobs/${blobId}`, headers: ownerHeaders });
                expect(response.statusCode, response.body).toBe(200);
                const content = ArtifactBlobStoredContentV1Schema.parse(response.json().content);
                if (content.t !== 'plain') throw new Error('Expected the plain fixture package');
                const packageBytes = privacyKit.decodeBase64(content.v);
                noCover(Buffer.from(packageBytes).toString('utf8'));
                expect(Buffer.from(packageBytes).includes(Buffer.from(designCoverFixtureJpeg, 'base64'))).toBe(false);
                return packageBytes;
            };
            // Use the real Home read and write owners at the plugin's host transport boundary.
            const actions = {
                async execute(id: string, value: unknown, options?: ActionExecutionOptions) {
                    if (id === 'artifact.get') {
                        const { artifactId } = ArtifactActionInputSchemasV1[id].parse(value);
                        const artifact = await read(artifactId);
                        if (artifact.body && typeof artifact.body === 'object') {
                            options?.artifactBinaryTransfer?.opened?.(artifactId, await readBlob(artifactId, artifact.body.blobId));
                        }
                        return { artifact };
                    }
                    if (id === 'artifact.create') {
                        const input = ArtifactActionInputSchemasV1[id].parse(value);
                        const artifactId = input.artifactId ?? crypto.randomUUID();
                        const transfer = 'uploadHandle' in input
                            ? options?.artifactBinaryTransfer?.consume?.({ artifactId, uploadHandle: input.uploadHandle }) : null;
                        const blobId = crypto.randomUUID();
                        const body = 'body' in input ? input.body : transfer && {
                            blobId, sizeBytes: transfer.bytes.length, mime: transfer.mime,
                            sha256: createHash('sha256').update(transfer.bytes).digest('hex'),
                        };
                        if (body === undefined || body === null) throw new Error('Design action supplied no body');
                        const created = await createArtifact({ artifactId, actorUserId: ownerId,
                            kind: tryDeriveArtifactStoredKindV1(input.header), header: bytes(input.header), body: bytes({ body }),
                            dataEncryptionKey: privacyKit.decodeBase64(dataEncryptionKey),
                            ...(transfer ? { blob: { blobId, content: { t: 'plain' as const, v: privacyKit.encodeBase64(transfer.bytes) } } } : {}),
                        });
                        expect(created).toMatchObject({ ok: true });
                        return { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } };
                    }
                    throw new Error(`Unexpected Home Action ${id}`);
                },
            } as ActionsService;
            // Design settings and Preview association use the plugin storage boundary.
            const storage = { account: { kv: { async get() { return null; } },
                collection: () => ({ async put() {} }) } } as unknown as StorageService;
            const kit = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
            const ref = { serverId: 'home', artifactId: sourceId };
            const caller = { accountScope: { serverId: ref.serverId, accountId: ownerId }, surface: 'ui' } as const;
            let artifactId: string;
            let previewBlobId: string;
            try {
                const exported = await kit.invokeAction(DESIGN_ACTION_IDS.exportCode, { ref, frameId: 'first', format: 'html-css' }, caller);
                expect(exported).toMatchObject({ code: expect.stringContaining(privacyKit.encodeBase64(image)) });
                noCover(JSON.stringify(exported));

                // This is the Design Store freeze Action used by the App's Share flow.
                const store = await kit.invokeAction(DESIGN_ACTION_IDS.previewFreeze, { ref }, caller) as { contentBase64: string };
                const frozen = Buffer.from(store.contentBase64, 'base64');
                expect(frozen.includes(Buffer.from(image))).toBe(true);
                expect(frozen.includes(Buffer.from(designCoverFixtureJpeg, 'base64'))).toBe(false);
                noCover(frozen.toString('utf8'));

                const copy = await kit.invokeAction(DESIGN_ACTION_IDS.duplicate, { ref, destination: 'personal', title: 'Copy' }, caller) as { artifactId: string };
                const applied = await kit.invokeAction(DESIGN_ACTION_IDS.templateApply, { ref, title: 'Template copy',
                    output: 'per-row', rows: [{ values: {} }] }, caller) as { works: { ref: { artifactId: string } }[] };
                for (const id of [copy.artifactId, applied.works[0]!.ref.artifactId]) {
                    expect(id).not.toBe(sourceId);
                    const saved = await read(id);
                    expect(saved.body).toMatchObject({ mime: body.mime });
                    if (!saved.body || typeof saved.body !== 'object') throw new Error('Expected copied Design package');
                    const copied = await readBlob(id, saved.body.blobId);
                    expect(Buffer.from(copied).includes(Buffer.from(image))).toBe(true);
                    expect((await readCover(id)).statusCode).toBe(404);
                }

                const preview = await kit.invokeAction(DESIGN_ACTION_IDS.previewPublish, { ref,
                    expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, caller) as { ref: { artifactId: string } };
                artifactId = preview.ref.artifactId;
                const saved = await read(artifactId);
                if (!saved.body || typeof saved.body !== 'object') throw new Error('Expected frozen Design package');
                previewBlobId = saved.body.blobId;
                expect((await readCover(artifactId)).statusCode).toBe(404);
                await readBlob(artifactId, previewBlobId);
            } finally { await kit.dispose(); }


            const lookupId = crypto.randomUUID();
            const link = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: { 'x-test-user-id': ownerId },
                payload: { subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1', commentMode: 'open' } });
            expect(link.statusCode, link.body).toBe(200);
            const { viewerOrigin, publicShare } = StoredContentPublicShareCreateResponseV1Schema.parse(link.json());
            const url = `/v1/public-shares/${lookupId}`;
            const headers = { host: new URL(viewerOrigin).host, 'x-public-share-guest-secret': 'A'.repeat(43) };
            const opened = await app.inject({ url: `${url}/content`, headers });
            expect(opened.statusCode, opened.body).toBe(200);
            expect(opened.json().content.blob).toMatchObject({ blobId: previewBlobId });
            noCover(opened.body);
            const anonymousPackage = ArtifactBlobStoredContentV1Schema.parse(opened.json().content.blob.content);
            if (anonymousPackage.t !== 'plain') throw new Error('Expected a plain frozen package');
            const guestBytes = Buffer.from(anonymousPackage.v, 'base64');
            expect(guestBytes.includes(Buffer.from(image))).toBe(true);
            expect(guestBytes.includes(Buffer.from(designCoverFixtureJpeg, 'base64'))).toBe(false);
            noCover(guestBytes.toString('utf8'));
            const endpoint = `${url}/comments`;
            const marks = frameIds.map(frameId => ({ frameId, nodeId: photoNode(frameId), x: 0.25, y: 0.8 }));
            const content = (photoMarks: typeof marks) => ({
                t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Contrast' }], publicReview: { name: 'Ada',
                    pin: photoMarks[0], ...(photoMarks.length > 1 ? { pins: photoMarks } : {}) } },
            });
            const send = (photoMarks: typeof marks, options: { localId?: string; replyTo?: string } = {}) => app.inject({
                method: 'POST', url: endpoint, headers, payload: { localId: crypto.randomUUID(), ...options, content: content(photoMarks) },
            });
            // The guest still sees three photos; the owner's new version has none of them.
            expect(await updateArtifact({ artifactId, actorUserId: ownerId,
                body: { bytes: bytes({ body: 'A new revision without these photos' }), expectedVersion: 1 }, blob: null,
            })).toMatchObject({ ok: true, didWrite: true, body: { version: 2 } });
            const localId = crypto.randomUUID();
            const accepted = await send(marks, { localId });
            expect(accepted.statusCode, accepted.body).toBe(200);
            const { id } = accepted.json().comment;
            const replayed = await send(marks, { localId });
            expect(replayed.statusCode, replayed.body).toBe(200);
            expect(replayed.json().comment.id).toBe(id);
            const conflict = await send(marks.slice(1), { localId });
            expect(conflict.statusCode, conflict.body).toBe(409);
            expect((await send([marks[0]!, { ...marks[0]!, x: 0.9 }])).statusCode).toBe(400);
            expect((await send(marks, { replyTo: id })).statusCode).toBe(400);

            const reopened = await app.inject({ url: `/v1/public-shares/${publicShare.id}/review-comments?artifactId=${artifactId}`,
                headers: { 'x-test-user-id': ownerId } });
            expect(reopened.statusCode, reopened.body).toBe(200);
            expect(reopened.json().comments).toMatchObject([{ id, content: content(marks) }]);
        });
    });

    it.each(['plain', 'e2ee'] as const)('keeps a pinned guest review on the same one-use %s link after updating the Design preview', async mode => {
        const key = new Uint8Array(32).fill(21);
        const { ownerId, ...envelope } = await prepareArtifactOwner(mode, key, 224);
        const secret = 'A'.repeat(43);
        const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
        const bytes = async (value: unknown) => mode === 'plain' ? privacyKit.decodeBase64(encodePlainArtifactStoredContent(value))
            : new Uint8Array(await sealSessionDataKeyBundleV0(value, key));
        const previewBody = (text: string) => new TextDecoder().decode(freezePublishedDesignArtifactV1('designTemplate', {
            header: { kind: 'design_work.v1' },
            body: JSON.stringify({
                v: 1, kind: 'design_work.v1', roots: ['frame'],
                nodes: { frame: { kind: 'frame', title: 'Review', children: [] } },
                viewports: [], themeModes: [], assets: [],
                designSystem: { serverId: 'private-home', artifactId: 'private-system', bodyVersion: 1 },
                frames: { frame: { frameId: 'frame', frameRevision: 1, styles: {}, stylesheet: '', layerTree: {
                    roots: ['headline'], nodes: {
                        headline: { kind: 'element', namespace: 'html', tag: 'h1', children: ['headline-text'], attributes: {}, styles: {} },
                        'headline-text': { kind: 'text', text },
                    },
                } } },
            }),
        }));
        const workHeader = { kind: 'design_work.v1', title: 'Private Design photo album', reviewQuestion: 'Which original photo belongs here?' };
        const copyHeader = { kind: 'design_preview.v1', title: workHeader.title, reviewQuestion: workHeader.reviewQuestion,
            sharerName: 'Nora Home Photographer' };
        async function create(header: typeof workHeader | typeof copyHeader) {
            const artifactId = crypto.randomUUID();
            expect(await createArtifact({ artifactId, actorUserId: ownerId, kind: tryDeriveArtifactStoredKindV1(header),
                header: await bytes(header), body: await bytes({ body: previewBody('Original headline') }),
                ...envelope, dataEncryptionKey: privacyKit.decodeBase64(envelope.dataEncryptionKey),
            })).toMatchObject({ ok: true });
            return artifactId;
        }
        const discussionKey = mode === 'e2ee' ? randomBytes(32) : null;
        const reviewContent = async (value: unknown) => discussionKey
            ? { t: 'encrypted' as const, c: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, discussionKey)) }
            : { t: 'plain' as const, v: value };
        const reviewKeys = discussionKey ? await (async () => {
            const recipient = (await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [ownerId]))).get(ownerId)!.recipient;
            const discussionEnvelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient },
                purpose: 'discussion', dataKey: discussionKey, randomBytes });
            return { dataEncryptionKey: discussionEnvelope.encryptedDataKey,
                expectedOwnerContentPublicKeyFingerprint: discussionEnvelope.recipientContentPublicKeyFingerprint,
                sealedDiscussionKey: sealPublicShareDataKeyV1({ dataKey: discussionKey, secret, randomBytes }),
                titleContent: await reviewContent({ v: 1, title: workHeader.title }) };
        })() : undefined;
        const live = await create(workHeader);
        const preview = await create(copyHeader);
        const unindexedPreview = mode === 'plain' ? await create(copyHeader) : undefined;
        const changedQuestion = 'Which of these photos would you take again?';
        if (unindexedPreview) await db.artifact.update({ where: { id: unindexedPreview }, data: { kind: null } });
        await withAuthenticatedTestApp(app => { publicShareRoutes(app); artifactsRoutes(app); }, async app => {
            const encryptedDataKey = mode === 'e2ee' ? sealPublicShareDataKeyV1({ dataKey: key, secret, randomBytes }) : undefined;
            const ownerHeaders = { 'x-test-user-id': ownerId };
            const updateHeader = async (artifactId: string, header: typeof workHeader | typeof copyHeader) => {
                const response = await app.inject({ method: 'POST', url: `/v1/artifacts/${artifactId}`, headers: ownerHeaders,
                    payload: { header: privacyKit.encodeBase64(await bytes(header)), kind: tryDeriveArtifactStoredKindV1(header),
                        expectedMetadataRevision: { headerVersion: 1, bodyVersion: 1 } } });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ success: true, headerVersion: 2 });
            };
            if (mode === 'e2ee') {
                const original = await expectSealedDesignHeader(live, key, workHeader);
                const updated = { ...workHeader, reviewQuestion: changedQuestion };
                await updateHeader(live, updated);
                const revised = await expectSealedDesignHeader(live, key, updated);
                expect(revised).toMatchObject({ body: original.body, bodyVersion: original.bodyVersion });
            }
            const publish = (id: string, lookupId: string) => app.inject({ method: 'POST', url: '/v1/public-shares',
                headers: ownerHeaders, payload: { subject: { kind: 'artifact', id }, lookupId, keyDerivation: 'fragment_v1',
                    encryptedDataKey, maxUses: 1, commentMode: 'open', reviewKeys } });
            const lookupId = crypto.randomUUID();
            const share = await publish(preview, lookupId);
            expect(share.statusCode, share.body).toBe(200);
            const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(share.json());
            if (mode === 'e2ee') await expectSealedDesignHeader(preview, key, copyHeader);
            const settings = `/v1/public-shares/${publicShare.id}`;
            const location = { origin: viewerOrigin, pathname: `/s/${lookupId}`, hash: `#k=${secret}` };
            let loseGuestPostResponse = false;
            const fetch: typeof globalThis.fetch = async (url, init) => {
                expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
                expect(String(url)).not.toContain(secret);
                const request = new URL(String(url));
                const method = init?.method === 'POST' ? 'POST' : 'GET';
                const response = await app.inject({ method, url: request.pathname + request.search,
                    headers: { host: request.host, ...Object.fromEntries(new Headers(init?.headers)) },
                    ...(typeof init?.body === 'string' ? { payload: init.body } : {}) });
                if (request.pathname.endsWith('/content') && response.statusCode === 200) {
                    expect(response.json().encryptedDataKey).toBe(encryptedDataKey ?? null);
                }
                expect(response.body).not.toContain('sourceWorkRef');
                expect(response.body).not.toContain('ada@example.test');
                if (method === 'POST' && request.pathname.endsWith('/comments') && loseGuestPostResponse) {
                    loseGuestPostResponse = false;
                    expect(response.statusCode).toBe(200);
                    throw new TypeError('Response lost after Home accepted the comment');
                }
                return new Response(response.body, { status: response.statusCode });
            };
            const guestSecret = () => 'B'.repeat(43);
            const open = async (headline: string, header = copyHeader) => {
                const opened = await loadPublicShareViewerContent({ location, fetch, guestSecret });
                if (opened.status !== 'ready' || !opened.review || opened.artifact?.body?.kind !== 'text') {
                    throw new Error(`Guest could not open the Design review (${opened.status})`);
                }
                expect(opened.artifact.header).toEqual(header);
                expect(opened.artifact.body.text).not.toContain('private-home');
                expect(compilePublishedDesignPreviewHtmlV1({ header: opened.artifact.header, body: opened.artifact.body.text })).toContain(`${headline}</h1>`);
                return createPublicShareReviewClient({ origin: location.origin, ...opened.review, review: opened.review.open,
                    encrypted: mode === 'e2ee', fetch, randomBytes });
            };
            const guest = await open('Original headline');
            const draft = { name: 'Ada', text: 'Please update this headline', email: 'ada@example.test',
                pins: [{ frameId: 'frame', nodeId: 'headline', x: 0.25, y: 0.5 }] };
            const storedComments = () => db.discussionMessage.findMany({
                where: { discussion: { publicReviewArtifactId: preview } }, select: { id: true },
            });
            const posted = await (async () => {
                const windowMs = 60_000;
                vi.stubEnv('HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_CHECKER', 'fixed_window');
                vi.stubEnv('HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_MAX_REQUESTS', '1');
                vi.stubEnv('HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_WINDOW_MS', String(windowMs));
                const now = Date.now();
                const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
                try {
                    loseGuestPostResponse = true;
                    expect(await guest.post(draft)).toEqual({ ok: false, failure: 'network_error' });
                    const accepted = await storedComments();
                    expect(accepted).toHaveLength(1);
                    expect(await guest.post(draft)).toEqual({ ok: false, failure: 'rate_limited' });

                    clock.mockReturnValue(now + windowMs);
                    const recovered = await guest.post({ ...draft });
                    expect(await storedComments()).toEqual(accepted);
                    if (!recovered.ok) throw new Error(`Could not post a review (${recovered.failure})`);
                    expect(recovered.value.id).toBe(accepted[0]!.id);
                    return recovered;
                } finally {
                    clock.mockRestore();
                    vi.unstubAllEnvs();
                }
            })();
            const afterRetry = await guest.list();
            expect(afterRetry.ok && afterRetry.value.comments.map(comment => comment.id)).toEqual([posted.value.id]);
            const commentId = posted.value.id;
            expect(posted.value).toMatchObject({ mine: true, opened: { name: draft.name, text: draft.text, pins: draft.pins } });
            expect(await loadPublicShareViewerContent({ location, fetch, guestSecret: () => 'C'.repeat(43) })).toEqual({ status: 'unavailable' });
            // The owner's own review Discussion names its live link, so an answer can go to the guest; a closed one says so.
            const reviewLink = async () => {
                const listed = await listDiscussions({ actorAccountId: ownerId, state: 'active', publicReviewArtifactId: preview,
                    authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }) });
                return listed.ok ? listed.value.discussions.map(row => row.publicReviewLinkV1) : listed;
            };
            expect(await reviewLink()).toEqual([{ artifactId: preview, shareId: publicShare.id, everyoneSeesComments: false }]);
            // The first guest comment opens a Plain link's Discussion under its Document's title.
            if (mode === 'plain') expect(await db.discussion.findFirst({ where: { publicReviewArtifactId: preview } }))
                .toMatchObject({ titleContent: { t: 'plain', v: { title: copyHeader.title } } });
            const reply = await app.inject({ method: 'POST', url: `${settings}/review-comments`, headers: ownerHeaders, payload: {
                artifactId: preview, comment: { localId: crypto.randomUUID(), replyTo: commentId, content: await reviewContent({
                    v: 1, parts: [{ t: 'text', text: 'Updated the headline' }], publicReview: { name: 'Owner' },
                }) },
            } });
            expect(reply.statusCode, reply.body).toBe(200);
            const updatedHeader = { ...copyHeader, reviewQuestion: changedQuestion };
            await updateHeader(preview, updatedHeader);
            if (mode === 'e2ee') await expectSealedDesignHeader(preview, key, updatedHeader);
            await open('Original headline', updatedHeader);
            const updatedBody = await app.inject({ method: 'POST', url: `/v1/artifacts/${preview}`, headers: ownerHeaders,
                payload: { body: privacyKit.encodeBase64(await bytes({ body: previewBody('Updated headline') })),
                    expectedHeaderVersion: 2, expectedBodyVersion: 1 } });
            expect(updatedBody.statusCode, updatedBody.body).toBe(200);
            expect(updatedBody.json()).toMatchObject({ success: true, bodyVersion: 2 });
            const denied = await publish(live, crypto.randomUUID());
            expect(denied.json()).toMatchObject({ error: 'artifact_kind_not_shareable' });
            if (unindexedPreview) {
                const deniedUnindexed = await publish(unindexedPreview, crypto.randomUUID());
                expect(deniedUnindexed.json()).toMatchObject({ error: 'artifact_kind_not_shareable' });
            }
            const updated = await open('Updated headline', updatedHeader);
            expect(await updated.list()).toMatchObject({ ok: true, value: { comments: [
                { replyTo: commentId, mine: false, opened: { text: 'Updated the headline' } },
                { id: commentId, mine: true, opened: { text: draft.text, pins: draft.pins } },
            ] } });
            expect(await db.publicSessionShare.count({ where: { artifactId: preview } })).toBe(1);
            expect(await db.publicSessionShare.findUnique({ where: { id: publicShare.id } })).toMatchObject({ useCount: 1 });
            expect((await app.inject({ method: 'PATCH', url: settings, headers: ownerHeaders,
                payload: { artifactId: preview, commentMode: 'off' } })).statusCode).toBe(200);
            expect(await updated.post(draft)).toMatchObject({ ok: false, failure: 'comments_disabled' });
            expect(await reviewLink()).toEqual([null]);
            expect((await app.inject({ method: 'DELETE', url: settings, headers: ownerHeaders })).statusCode).toBe(200);
            expect(await updated.list()).toEqual({ ok: false, failure: 'unavailable' });
        });
    });

    describe('main-origin delivery with live Home configuration', () => {
        let previousDomain: string | undefined;
        let previousOptIn: string | undefined;
        beforeEach(async () => {
            previousDomain = process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
            previousOptIn = process.env.HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH;
            delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
            delete process.env.HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH;
            await db.homeSettings.upsert({ where: { id: 'home' }, create: { id: 'home', values: {} }, update: { values: {} } });
        });
        afterEach(async () => {
            await db.homeSettings.delete({ where: { id: 'home' } });
            if (previousDomain === undefined) delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
            else process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN = previousDomain;
            if (previousOptIn === undefined) delete process.env.HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH;
            else process.env.HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH = previousOptIn;
        });

        it.each(['before headers', 'during body', 'malformed body'] as const)('handles a committed one-use visit with blocked storage and a failed reply: %s', async failure => {
            await db.homeSettings.update({ where: { id: 'home' }, data: { values: { HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH: true } } });
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            let failNextContentResponse = true;
            await withAuthenticatedTestApp(app => {
                app.addHook('onSend', async (request, reply, payload) => {
                    if (failure === 'before headers' && failNextContentResponse && request.routeOptions.url === '/v1/public-shares/:lookupId/content' && reply.statusCode === 200) {
                        // The content handler has committed. Close the socket before the guest gets the answer.
                        failNextContentResponse = false;
                        reply.hijack();
                        reply.raw.destroy();
                    }
                    return payload;
                });
                publicShareRoutes(app);
            }, async app => {
                const listenUrl = await app.listen({ host: '127.0.0.1', port: 0 });
                const publish = async (title: string) => {
                    const artifactId = crypto.randomUUID();
                    const lookupId = crypto.randomUUID();
                    expect(await createArtifact({
                        artifactId, actorUserId: owner.id,
                        header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title })),
                        body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: title })),
                        dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                    })).toMatchObject({ ok: true });
                    const created = await app.inject({ method: 'POST', url: '/v1/public-shares',
                        headers: { 'x-test-user-id': owner.id },
                        payload: { subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1', maxUses: 1, commentMode: 'off' } });
                    expect(created.statusCode, created.body).toBe(200);
                    const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
                    return { id: publicShare.id, origin: viewerOrigin, pathname: `/s/${lookupId}`, hash: `#k=${'A'.repeat(43)}` };
                };
                const first = await publish('First note');
                const second = await publish('Second note');
                expect(second.origin).toBe(first.origin);

                const script = await bundlePublicShareViewerForVm();
                const expectOneUse = async (id: string) => {
                    await expect(db.publicSessionShare.findUnique({ where: { id }, select: { useCount: true } }))
                        .resolves.toEqual({ useCount: 1 });
                };
                const openPage = (link: typeof first, stored: Map<string, string> | null) => {
                    type Node = { tag: string; textContent?: string; innerHTML?: string; click?: () => void };
                    let rendered: Node[] = [];
                    const document = {
                        getElementById: () => root,
                        createElement: (tag: string) => ({ tag, setAttribute() {}, addEventListener(_type: string, click: () => void) {
                            this.click = click;
                        }, click: undefined as Node['click'] }),
                    };
                    const root = { ownerDocument: document, getAttribute: () => null,
                        append: (node: Node) => { rendered.push(node); },
                        replaceChildren: (...nodes: Node[]) => { rendered = nodes; },
                        set textContent(value: string) { rendered = [{ tag: '#text', textContent: value }]; } };
                    const location = new URL(link.pathname + link.hash, link.origin);
                    const statuses: number[] = [];
                    let hashChanged: (() => void) | undefined;
                    runInNewContext(script, {
                        document, location, URL, URLSearchParams, TextEncoder, TextDecoder, Uint8Array, crypto: globalThis.crypto, atob, btoa,
                        get localStorage() {
                            if (!stored) throw new DOMException('Storage blocked', 'SecurityError');
                            return { getItem: (key: string) => stored.get(key), setItem: (key: string, value: string) => stored.set(key, value) };
                        },
                        addEventListener(type: string, handler: () => void) { if (type === 'hashchange') hashChanged = handler; },
                        fetch(input: string, init: RequestInit) {
                            const url = new URL(input);
                            const headers = new Headers(init.headers);
                            headers.set('host', url.host);
                            // Make one wire request for each viewer fetch so Retry remains the viewer's decision.
                            return new Promise<Response>((resolve, reject) => {
                                httpGet(new URL(url.pathname + url.search, listenUrl), { headers: Object.fromEntries(headers) }, response => {
                                    const status = response.statusCode!;
                                    statuses.push(status);
                                    response.setEncoding('utf8');
                                    let body = '';
                                    response.on('data', chunk => { body += chunk; });
                                    response.once('end', () => {
                                        if (failNextContentResponse && status === 200) {
                                            failNextContentResponse = false;
                                            const prefix = body.slice(0, 1);
                                            if (failure === 'malformed body') {
                                                resolve(new Response(prefix, { status }));
                                                return;
                                            }
                                            // Keep the committed HTTP status and fail delivery during the browser's body read.
                                            resolve(interruptedResponse(status, prefix));
                                            return;
                                        }
                                        resolve(new Response(body, { status }));
                                    });
                                    response.once('error', reject);
                                }).once('error', reject);
                            });
                        },
                    }, { contextCodeGeneration: { strings: false, wasm: false } });
                    return {
                        statuses,
                        retryButton: () => rendered.find(node => node.tag === 'button' && node.textContent === 'Try again'),
                        notice: () => rendered.find(node => node.tag === 'p')?.textContent,
                        showsNote: (title: string) => rendered.some(node => node.innerHTML === `<p>${title}</p>`),
                        showsUnavailable: () => rendered.some(node => node.textContent?.includes('Ask the owner for a new one.')),
                        navigate(next: typeof first, hash = next.hash) {
                            location.pathname = next.pathname;
                            location.hash = hash;
                            hashChanged!();
                        },
                    };
                };

                const page = openPage(first, null);
                await vi.waitFor(() => expect(failNextContentResponse, `HTTP statuses: ${page.statuses}`).toBe(false));
                await expectOneUse(first.id);
                const initialStatuses = failure === 'before headers' ? [] : [200];
                expect(page.statuses).toEqual(initialStatuses);
                if (failure === 'malformed body') {
                    await vi.waitFor(() => expect(page.notice()).toContain('Ask the owner for a new link'));
                    expect(page.retryButton()).toBeUndefined();
                    return;
                }
                await vi.waitFor(() => expect(page.notice()).toContain('could not be reached'));
                expect(page.retryButton()).toBeDefined();

                page.retryButton()!.click!();
                await vi.waitFor(() => expect(page.statuses).toEqual([...initialStatuses, 200]));
                await vi.waitFor(() => expect(page.showsNote('First note')).toBe(true));
                await expectOneUse(first.id);

                const otherBrowser = openPage(first, new Map());
                const reloadedPage = openPage(first, null);
                for (const freshPage of [otherBrowser, reloadedPage]) {
                    await vi.waitFor(() => expect(freshPage.showsUnavailable()).toBe(true));
                    expect(freshPage.statuses).toEqual([404]);
                }

                // Re-reading the current lookup during a fragment update is still the same visit.
                page.navigate(first, `#k=${'B'.repeat(43)}`);
                await vi.waitFor(() => expect(page.showsNote('First note')).toBe(true));
                page.navigate(second);
                await vi.waitFor(() => expect(page.showsNote('Second note')).toBe(true));
                await expectOneUse(second.id);

                page.navigate(first);
                await vi.waitFor(() => expect(page.showsUnavailable()).toBe(true));
                expect(page.statuses).toEqual([...initialStatuses, 200, 200, 200, 404]);
                await expectOneUse(first.id);

                const third = await publish('Stored visit');
                const stored = new Map<string, string>();
                const storedPage = openPage(third, stored);
                await vi.waitFor(() => expect(storedPage.showsNote('Stored visit')).toBe(true));
                const reopenedPage = openPage(third, stored);
                await vi.waitFor(() => expect(reopenedPage.showsNote('Stored visit')).toBe(true));
                expect(reopenedPage.statuses).toEqual([200]);

                stored.clear();
                reopenedPage.navigate(third, `#k=${'B'.repeat(43)}`);
                await vi.waitFor(() => expect(reopenedPage.statuses).toEqual([200, 404]));
                await vi.waitFor(() => expect(reopenedPage.showsUnavailable()).toBe(true));
                await expectOneUse(third.id);
            });
        });

        it('refuses same-site Artifact publication and prefers a separate origin when opted in', async () => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id, headerVersion: 1, bodyVersion: 1,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'html', title: 'Public HTML' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '<h1>Text</h1>' })), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
            await withAuthenticatedTestApp(app => { publicShareRoutes(app); artifactsRoutes(app); }, async app => {
                const ownerHeaders = { 'x-test-user-id': owner.id };
                const lookupId = crypto.randomUUID();
                const request = { method: 'POST' as const, url: '/v1/public-shares', headers: ownerHeaders,
                    payload: { subject: { kind: 'artifact', id: artifact.id }, lookupId, keyDerivation: 'fragment_v1' } };
                process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN = 'preview.example.test';
                const blocked = await app.inject(request);
                expect(blocked.statusCode, blocked.body).toBe(503);
                expect(blocked.json()).toEqual({ error: 'public_share_isolation_unavailable', missingPrerequisites: ['viewer_origin'] });
                expect(await db.publicSessionShare.count({ where: { artifactId: artifact.id } })).toBe(0);

                delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
                await db.homeSettings.update({ where: { id: 'home' }, data: { values: { HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH: true } } });
                expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${artifact.id}/html-preview`, headers: ownerHeaders })).statusCode).toBe(404);
                expect((await app.inject({ method: 'GET', url: `/a/${artifact.id}`, headers: { host: 'home.example.test' } })).statusCode).toBe(404);
                process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN = 'preview.example.org';
                const created = await app.inject(request);
                expect(created.statusCode, created.body).toBe(200);
                const host = new URL(created.json().viewerOrigin).host;
                expect(host).not.toBe('home.example.test');
                for (const url of [`/s/${lookupId}`, `/s/${lookupId}/viewer.js`]) {
                    expect((await app.inject({ method: 'GET', url, headers: { host } })).statusCode).toBe(200);
                    expect((await app.inject({ method: 'GET', url, headers: { host, cookie: 'account=secret' } })).statusCode).toBe(404);
                    if (url === `/s/${lookupId}`) expect((await app.inject({ method: 'GET', url, headers: { host: 'home.example.test' } })).statusCode).toBe(404);
                }
                expect((await app.inject({ method: 'GET', url: `/s/${lookupId}`, headers: { host } })).body).toContain('data-public-share-delivery="isolated-origin"');
            });
        });

        it('honors deployment opt-out and refuses a non-HTTPS public endpoint', async () => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{"v":1}', metadataLayoutVersion: 1,
                ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} })) } });
            await db.homeSettings.update({ where: { id: 'home' }, data: { values: { HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH: true } } });
            const previousUrl = process.env.HAPPIER_PUBLIC_SERVER_URL;
            try {
                await withAuthenticatedTestApp(publicShareRoutes, async app => {
                    const request = { method: 'POST' as const, url: `/v1/sessions/${session.id}/public-share`, headers: { 'x-test-user-id': owner.id }, payload: { lookupId: crypto.randomUUID(), keyDerivation: 'fragment_v1' } };
                    process.env.HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH = 'false';
                    expect((await app.inject(request)).statusCode).toBe(503);
                    delete process.env.HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH;
                    process.env.HAPPIER_PUBLIC_SERVER_URL = 'http://home.example.test';
                    expect((await app.inject(request)).statusCode).toBe(503);
                    expect(await db.publicSessionShare.count({ where: { sessionId: session.id } })).toBe(0);
                });
            } finally {
                if (previousUrl === undefined) delete process.env.HAPPIER_PUBLIC_SERVER_URL;
                else process.env.HAPPIER_PUBLIC_SERVER_URL = previousUrl;
            }
        });

        it('retains the request snapshot when Home opt-in changes after admission', async () => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id, headerVersion: 1, bodyVersion: 1,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Snapshot' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Text' })), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
            let changed = false;
            await withAuthenticatedTestApp(app => {
                app.addHook('preHandler', async (request: object) => {
                    if (changed) return;
                    await readRequestHomeEnv(request);
                    await db.homeSettings.update({ where: { id: 'home' }, data: { values: { HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH: true } } });
                    changed = true;
                });
                publicShareRoutes(app);
            }, async app => {
                const request = { method: 'POST' as const, url: '/v1/public-shares', headers: { 'x-test-user-id': owner.id },
                    payload: { subject: { kind: 'artifact', id: artifact.id }, lookupId: crypto.randomUUID(), keyDerivation: 'fragment_v1' } };
                const capturedOff = await app.inject(request);
                expect(capturedOff.statusCode, capturedOff.body).toBe(503);
                expect(await db.publicSessionShare.count({ where: { artifactId: artifact.id } })).toBe(0);
                const nextRequest = await app.inject(request);
                expect(nextRequest.statusCode, nextRequest.body).toBe(200);
                expect(nextRequest.json().viewerOrigin).toBe('https://home.example.test');
            });
        });

        it('requires a limiter this Home has and preserves its buckets across fresh settings snapshots', async () => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id, headerVersion: 1, bodyVersion: 1,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Limited' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Text' })), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
            await db.homeSettings.update({ where: { id: 'home' }, data: { values: { HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH: true } } });
            const previousChecker = process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_CHECKER;
            const previousTestChecker = process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER;
            const previousMaxRequests = process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_MAX_REQUESTS;
            const previousWindow = process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_WINDOW_MS;
            const previousUrl = process.env.HAPPIER_PUBLIC_SERVER_URL;
            process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_CHECKER = 'unknown';
            delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER;
            const lookupId = crypto.randomUUID();
            try {
                await withAuthenticatedTestApp(publicShareRoutes, async app => {
                    const request = { method: 'POST' as const, url: '/v1/public-shares', headers: { 'x-test-user-id': owner.id },
                        payload: { subject: { kind: 'artifact', id: artifact.id }, lookupId, keyDerivation: 'fragment_v1' } };
                    const blocked = await app.inject(request);
                    expect(blocked.statusCode, blocked.body).toBe(503);
                    expect(blocked.json()).toEqual({ error: 'public_share_isolation_unavailable', missingPrerequisites: ['public_rate_limiter'] });
                    process.env.HAPPIER_PUBLIC_SERVER_URL = 'http://home.example.test';
                    const bothMissing = await app.inject(request);
                    expect(bothMissing.statusCode, bothMissing.body).toBe(503);
                    expect(bothMissing.json()).toEqual({ error: 'public_share_isolation_unavailable', missingPrerequisites: ['viewer_origin', 'public_rate_limiter'] });
                    if (previousUrl === undefined) delete process.env.HAPPIER_PUBLIC_SERVER_URL;
                    else process.env.HAPPIER_PUBLIC_SERVER_URL = previousUrl;
                    expect(await db.publicSessionShare.count({ where: { artifactId: artifact.id } })).toBe(0);
                    // Limiter configuration is restart-applied; only the public-share opt-in is live.
                    process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_CHECKER = 'fixed_window';
                    process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_MAX_REQUESTS = '1';
                    process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_WINDOW_MS = '60000';
                    const created = await app.inject(request);
                    expect(created.statusCode, created.body).toBe(200);
                    const headers = { host: 'home.example.test' };
                    const first = await app.inject({ method: 'GET', url: `/s/${lookupId}`, headers });
                    expect(first.statusCode, first.body).toBe(200);
                    expect((await app.inject({ method: 'GET', url: `/s/${lookupId}`, headers })).statusCode).toBe(200);
                    const content = await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/content`, headers });
                    expect(content.statusCode).toBe(200);
                    expect((await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/content`, headers })).statusCode).toBe(429);
                    expect((await db.publicSessionShare.findUniqueOrThrow({ where: { artifactId: artifact.id } })).useCount).toBe(1);
                });
            } finally {
                if (previousUrl === undefined) delete process.env.HAPPIER_PUBLIC_SERVER_URL;
                else process.env.HAPPIER_PUBLIC_SERVER_URL = previousUrl;
                if (previousChecker === undefined) delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_CHECKER;
                else process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_CHECKER = previousChecker;
                if (previousTestChecker === undefined) delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER;
                else process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER = previousTestChecker;
                if (previousMaxRequests === undefined) delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_MAX_REQUESTS;
                else process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_MAX_REQUESTS = previousMaxRequests;
                if (previousWindow === undefined) delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_WINDOW_MS;
                else process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_WINDOW_MS = previousWindow;
            }
        });

        it.each([
            ['plain', 'session'], ['e2ee', 'session'], ['plain', 'stored-content'], ['e2ee', 'stored-content'],
            ['plain', 'artifact'], ['e2ee', 'artifact'],
        ] as const)('publishes %s %s content only after opt-in and restores the same link after off/on', async (mode, route) => {
            const owner = await db.account.create({ data: { ...(mode === 'e2ee' ? createSignedAccountContentBinding() : {}), encryptionMode: mode } });
            const key = new Uint8Array(32).fill(17);
            const secret = 'A'.repeat(43);
            const subject = route === 'artifact'
                ? await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id, headerVersion: 1, bodyVersion: 1,
                    kind: deriveArtifactStoredKindV1({}),
                    header: mode === 'plain' ? privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Public' })) : new Uint8Array(await sealSessionDataKeyBundleV0({ title: 'Public' }, key)),
                    body: mode === 'plain' ? privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Public text' })) : new Uint8Array(await sealSessionDataKeyBundleV0({ body: 'Public text' }, key)),
                    dataEncryptionKey: mode === 'plain' ? privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) : new Uint8Array([31]) } })
                : await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: mode, metadataLayoutVersion: 1,
                    metadata: mode === 'plain' ? '{"v":1}' : privacyKit.encodeBase64(await sealSessionDataKeyBundleV0({ v: 1 }, key)),
                    ownerMetadata: mode === 'plain' ? JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} }))
                        : JSON.stringify({ t: 'encrypted', c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' }) } });
            const lookupId = crypto.randomUUID();
            const payload = { lookupId, keyDerivation: 'fragment_v1', isConsentRequired: true, maxUses: 2,
                ...(mode === 'e2ee' ? { encryptedDataKey: sealPublicShareDataKeyV1({ dataKey: key, secret, randomBytes: length => new Uint8Array(length).fill(4) }) } : {}),
                ...(route === 'session' ? {} : { subject: { kind: route === 'artifact' ? 'artifact' : 'session', id: subject.id } }) };
            const url = route === 'session' ? `/v1/sessions/${subject.id}/public-share` : '/v1/public-shares';
            const subjectWhere = route === 'artifact' ? { artifactId: subject.id } : { sessionId: subject.id };
            await withAuthenticatedTestApp(publicShareRoutes, async app => {
                const ownerHeaders = { 'x-test-user-id': owner.id };
                const blocked = await app.inject({ method: 'POST', url, headers: ownerHeaders, payload });
                expect(blocked.statusCode, blocked.body).toBe(503);
                expect(blocked.json()).toEqual({ error: 'public_share_isolation_unavailable', missingPrerequisites: ['viewer_origin'] });
                expect(await db.publicSessionShare.count({ where: subjectWhere })).toBe(0);
                await db.homeSettings.update({ where: { id: 'home' }, data: { values: { HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH: true } } });
                const created = await app.inject({ method: 'POST', url, headers: ownerHeaders, payload });
                expect(created.statusCode, created.body).toBe(200);
                if (route !== 'session') StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
                expect(created.json().viewerOrigin).toBe('https://home.example.test');
                const shareId = created.json().publicShare.id;
                const headers = { host: 'home.example.test' };
                const contentUrl = `/v1/public-shares/${lookupId}/content`;
                for (const viewerUrl of [`/s/${lookupId}`, `/s/${lookupId}/viewer.js`]) {
                    const navigation = await app.inject({ method: 'GET', url: viewerUrl, headers: { ...headers, cookie: 'account=secret' } });
                    expect(navigation.statusCode, navigation.body).toBe(200);
                    expect(navigation.headers['set-cookie']).toBeUndefined();
                    expect((await app.inject({ method: 'GET', url: viewerUrl, headers: { ...headers, authorization: 'Bearer secret' } })).statusCode).toBe(404);
                    expect((await app.inject({ method: 'GET', url: viewerUrl, headers: { host: 'attacker.example.test' } })).statusCode).toBe(404);
                }
                expect((await app.inject({ method: 'GET', url: `/s/${lookupId}`, headers })).body).toContain('data-public-share-delivery="main-origin"');
                for (const credentials of [{ cookie: 'account=secret' }, { authorization: 'Bearer secret' }]) {
                    expect((await app.inject({ method: 'GET', url: contentUrl, headers: { ...headers, ...credentials } })).statusCode).toBe(403);
                }
                expect((await app.inject({ method: 'GET', url: contentUrl, headers: { host: 'attacker.example.test' } })).statusCode).toBe(404);
                expect((await app.inject({ method: 'GET', url: contentUrl, headers })).json()).toMatchObject({ requiresConsent: true });
                const read = await app.inject({ method: 'GET', url: contentUrl + '?consent=true', headers });
                expect(read.statusCode, read.body).toBe(200);
                expect(read.json()).toMatchObject({ encryptionMode: mode, content: { kind: route === 'artifact' ? 'artifact' : 'session' } });
                await db.homeSettings.update({ where: { id: 'home' }, data: { values: { HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH: false } } });
                expect((await app.inject({ method: 'GET', url: `/s/${lookupId}`, headers })).statusCode).toBe(404);
                expect((await app.inject({ method: 'GET', url: contentUrl + '?consent=true', headers })).statusCode).toBe(404);
                expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: shareId } })).useCount).toBe(1);
                await db.homeSettings.update({ where: { id: 'home' }, data: { values: { HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH: true } } });
                expect((await app.inject({ method: 'GET', url: contentUrl + '?consent=true', headers })).statusCode).toBe(200);
                expect((await app.inject({ method: 'GET', url: contentUrl + '?consent=true', headers })).statusCode).toBe(404);
                expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: shareId } })).useCount).toBe(2);
                const deletionUrl = route === 'session' ? url : `/v1/public-shares/${shareId}`;
                expect((await app.inject({ method: 'DELETE', url: deletionUrl, headers: ownerHeaders })).statusCode).toBe(200);
                expect((await app.inject({ method: 'GET', url: contentUrl + '?consent=true', headers })).statusCode).toBe(404);
                expect((await app.inject({ method: 'GET', url: `/s/${lookupId}/viewer.js`, headers: { ...headers, cookie: 'account=secret' } })).statusCode).toBe(200);
            });
        });
    });

    it.each(['plain', 'e2ee'] as const)('opens a published %s transcript with current display metadata after consent', async mode => {
        const owner = await db.account.create({ data: { ...(mode === 'e2ee' ? createSignedAccountContentBinding() : {}), encryptionMode: mode } });
        const key = new Uint8Array(32).fill(17);
        const secret = 'A'.repeat(43);
        const seal = async (value: unknown) => privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, key));
        const sharedMetadata = { v: 1 as const, summary: { text: 'Shared transcript', updatedAt: 0 } };
        const display = await sealSessionSharedDisplayEnvelopeV1({ sessionMode: mode,
            display: projectSessionDisplayV1({ sharedMetadata }).shared, encryptPayload: seal });
        if (!display.ok) throw new Error('Canonical shared display producer failed');
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: mode,
            metadata: mode === 'plain' ? JSON.stringify(sharedMetadata) : await seal(sharedMetadata), metadataLayoutVersion: 1,
            ownerMetadata: mode === 'plain' ? JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} }))
                : JSON.stringify({ t: 'encrypted', c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' }),
            displayProjectionV1: JSON.stringify({ v: 1, metadataLayoutVersion: 1, sourceMetadataVersion: 0, shared: display.envelope }),
        } });
        // Stored output envelopes follow the runtime transcript projector; permission facts
        // remain on the result, and unknown presentation records use the normalizer's policy.
        const records = [
            { role: 'user', content: { type: 'text', text: 'Inspect the working folder' } },
            { role: 'agent', content: { type: 'output', data: { type: 'assistant', uuid: 'call',
                message: { role: 'assistant', content: [{ type: 'tool_use', id: 'exec', name: 'Bash', input: { command: 'pwd' } }] } } } },
            { role: 'agent', content: { type: 'output', data: { type: 'user', uuid: 'result',
                message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'exec', content: 'Permission denied',
                    is_error: false, permissions: { date: 2, result: 'denied' } }] } } } },
            { role: 'agent', content: { type: 'codex', data: { type: 'tool-call', callId: 'codex-exec', name: 'Bash', input: { command: 'pwd' } } } },
            { role: 'agent', content: { type: 'codex', data: { type: 'tool-result', callId: 'codex-exec',
                output: { type: 'commandExecution', status: 'declined', exitCode: null } } } },
            { role: 'agent', content: { type: 'output', data: { type: 'assistant', uuid: 'issue',
                message: { role: 'assistant', content: [{ type: 'text', text: 'The command was declined.' }] } } },
                meta: { source: 'runtime', runtimeIssueCode: 'agent_failed', runtimeIssueSource: 'agent_session_error', runtimeIssueV1: {
                    v: 1, scope: 'primary_session', status: 'failed', code: 'agent_failed', source: 'agent_session_error', occurredAt: 2,
                    failureCause: { phase: 'turn', failureReason: 'permission_denied' },
                } } },
            { role: 'agent', content: { type: 'future-presentation-record', data: {} } },
        ];
        for (const [index, raw] of records.entries()) await db.sessionMessage.create({ data: {
            sessionId: session.id, seq: index + 1,
            content: mode === 'plain' ? { t: 'plain', v: raw } : { t: 'encrypted', c: await seal(raw) },
        } });
        const lookupId = crypto.randomUUID();
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: { 'x-test-user-id': owner.id }, payload: {
                subject: { kind: 'session', id: session.id }, lookupId, keyDerivation: 'fragment_v1', isConsentRequired: true,
                ...(mode === 'e2ee' ? { encryptedDataKey: sealPublicShareDataKeyV1({ dataKey: key, secret, randomBytes: length => new Uint8Array(length).fill(4) }) } : {}),
            } });
            expect(created.statusCode).toBe(200);
            const origin = created.json().viewerOrigin;
            const location = { origin, pathname: `/s/${lookupId}`, hash: `#k=${secret}` };
            let requests = 0;
            const fetch: typeof globalThis.fetch = async input => {
                requests += 1;
                const response = await app.inject({ method: 'GET', url: new URL(String(input)).pathname + new URL(String(input)).search,
                    headers: { host: new URL(origin).host } });
                return new Response(response.body, { status: response.statusCode });
            };
            expect(await loadPublicShareViewerContent({ location, fetch })).toEqual({ status: 'consent_required' });
            const opened = await loadPublicShareViewerContent({ location, fetch, consent: true });
            expect(opened.status).toBe('ready');
            if (opened.status !== 'ready') return;
            expect(opened.messages).toHaveLength(records.length);
            expect(opened.text).toContain('Run pwd');
            expect(opened.text).toContain('Inspect the working folder');
            const transcript = readPublishedSessionTranscript(opened.messages ?? []).messages;
            const tools = transcript.flatMap(message => message.kind === 'tool-call'
                ? [resolveToolRowPresentation(normalizeToolCallForRendering(message.tool))] : []);
            expect(tools).toMatchObject([{ title: 'Run pwd', statusKind: 'permission_blocked' }, { title: 'Run pwd', statusKind: 'permission_blocked' }]);
            expect(transcript.find(message => message.kind === 'agent-text' && message.text === 'The command was declined.')?.meta?.runtimeIssueV1)
                .toMatchObject({ failureCause: { phase: 'turn', failureReason: 'permission_denied' } });
            expect(requests).toBe(2); // One page per attempt, with no per-tool or display read.
            if (mode === 'e2ee') {
                await db.sessionMessage.updateMany({ where: { sessionId: session.id, seq: 1 },
                    data: { content: { t: 'encrypted', c: privacyKit.encodeBase64(new Uint8Array([1])) } } });
                expect(await loadPublicShareViewerContent({ location, fetch, consent: true })).toEqual({ status: 'invalid_content' });
                expect(requests).toBe(3); // Corruption settles without retrying or fetching other resources.
            }
        });
    });

    it('rejects token-only Session publication at both the route and canonical owner without isolation', async () => {
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{"v":1}', metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify({ t: 'encrypted', c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' }) } });
        const previous = process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
        delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
        try {
            await withAuthenticatedTestApp(publicShareRoutes, async app => {
                const response = await app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/public-share`,
                    headers: { 'x-test-user-id': owner.id, ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
                    payload: { token: 'new-legacy-publication' } });
                expect(response.statusCode, response.body).toBe(400);
            });
            const legacyInput = { userId: owner.id, sessionId: session.id,
                authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }),
                supportsCurrentProtocol: true, token: 'new-legacy-publication' };
            expect(await writeSessionPublicShare(legacyInput)).toEqual({ type: 'error', error: 'lookupId required' });
            expect(await db.publicSessionShare.count({ where: { sessionId: session.id } })).toBe(0);
        } finally {
            if (previous === undefined) delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
            else process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN = previous;
        }
    });

    it.each(['session', 'stored-content'] as const)('publishes a fragment Session link through the %s route without old-component negotiation and requires isolation', async route => {
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{"v":1}', metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify({ t: 'encrypted', c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' }) } });
        const lookupId = crypto.randomUUID();
        const payload = { lookupId, keyDerivation: 'fragment_v1', ...(route === 'stored-content' ? { subject: { kind: 'session', id: session.id } } : {}) };
        const url = route === 'session' ? `/v1/sessions/${session.id}/public-share` : '/v1/public-shares';
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const previous = process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
            delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
            try {
                const blocked = await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': owner.id }, payload });
                expect(blocked.statusCode, blocked.body).toBe(503);
                expect(blocked.json()).toEqual({ error: 'public_share_isolation_unavailable', missingPrerequisites: ['viewer_origin'] });
                expect(await db.publicSessionShare.count({ where: { sessionId: session.id } })).toBe(0);
            } finally {
                if (previous === undefined) delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
                else process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN = previous;
            }
            const created = await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': owner.id }, payload });
            expect(created.statusCode, created.body).toBe(200);
            const stored = await db.publicSessionShare.findUniqueOrThrow({ where: { sessionId: session.id } });
            expect(stored.keyDerivation).toBe('fragment_v1');
            expect(Buffer.from(stored.tokenHash)).toEqual(createHash('sha256').update(lookupId).digest());
            expect(created.json().viewerOrigin).toBe(resolveStoredContentPublicShareOrigin(stored.id));
        });
    });

    it.each(['session', 'stored-content'] as const)('persists the network-off choice through the %s Session publication owner and anonymous read', async route => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{"v":1}', metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} })) } });
        const lookupId = crypto.randomUUID();
        const url = route === 'session' ? `/v1/sessions/${session.id}/public-share` : '/v1/public-shares';
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const created = await app.inject({ method: 'POST', url, headers: { 'x-test-user-id': owner.id }, payload: {
                lookupId, keyDerivation: 'fragment_v1', networkOff: true,
                ...(route === 'stored-content' ? { subject: { kind: 'session', id: session.id } } : {}),
            } });
            expect(created.statusCode, created.body).toBe(200);
            expect(created.json().publicShare.networkOff).toBe(true);
            const read = await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/content`,
                headers: { host: new URL(created.json().viewerOrigin).host } });
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json().networkOff).toBe(true);
            // Share-level policy does not mutate the Session's own content.
            expect((await db.session.findUniqueOrThrow({ where: { id: session.id } })).metadata).toBe('{"v":1}');
        });
    });

    it.each(["plain", "e2ee"] as const)("keeps public pages full while leaving notices out in %s mode and preserves participant reads", async mode => {
        const owner = await db.account.create({ data: { encryptionMode: mode, ...(mode === "e2ee" ? createSignedAccountContentBinding() : {}) } });
        const member = await db.account.create({ data: { encryptionMode: "plain" } });
        const key = new Uint8Array(32).fill(17);

        const prompt = { role: "user", content: { type: "text", text: "A question" } };
        const notice = { ...acpRow("message", { message: "Usage limit reached" }), meta: { source: "runtime", runtimeIssueV1: {
            v: 1, scope: "primary_session", status: "failed", code: "usage_limit", source: "usage_limit", occurredAt: 200,
            usageLimit: {
                v: 1, resetAtMs: 1000, retryAfterMs: null, quotaScope: "account", recoverability: "manual",
                connectedService: { serviceId: "happier.agent.codex/openai-codex", profileId: "private-profile", groupId: "private-pool", groupExhausted: true },
                action: { kind: "open_url", url: "https://example.test/account/private-profile" },
            },
        } } };
        const workerReport = { type: "worker-report", summary: "The result is ready", deliverables: [
            { kind: "pull_request", url: "https://example.test/shop/pull/42" },
            { kind: "source_item", title: "Check stock counts", address: { kind: "url", url: "https://example.test/shop/issues/42" },
                checks: [{ name: "Recounted the shelf", outcome: "passed" }] },
        ] };
        const workerUpdate = { type: "worker-update", update: {
            v: 1, workerKind: "session", workerId: "helper-session", ownerState: "settled",
            wake: "finished", headline: "Helper finished", result: "The work is complete", canInspect: false,
        } };
        const invocation = { type: "message", message: "Asked the helper", sessionMessageInvocationV1: {
            v: 1, localId: "ask-helper", reply: "return", target: "helper-session", targets: [{
                target: { serverId: "home", sessionId: "helper-session" }, localId: "helper-input", immediate: { status: "accepted" },
            }],
        } };
        const workEvents = SessionWorkEventV1Schema.shape.kind.options.flatMap(kind => {
            const event = { type: "message", message: `Helper activity: ${kind}`, [SESSION_WORK_EVENT_SIDECAR_KEY]:
                SessionWorkEventV1Schema.parse({ v: 1, kind, accountId: owner.id, helpers: [{ name: "Helper" }] }) };
            return kind === "answered" ? [{ event, withheld: true }, { event: invocation, withheld: false }]
                : [{ event, withheld: true }];
        });
        const eventFixtures = [
            { event: workerReport, withheld: false }, { event: workerUpdate, withheld: false },
            { event: { ...invocation, sessionMessageInvocationV1: {
                ...invocation.sessionMessageInvocationV1, localId: "send-helper", reply: "none",
            } }, withheld: false },
            ...workEvents,
            ...[
                eventRecord, { type: "future-event" }, { ...invocation, sessionMessageInvocationV1: { v: 1 } },
                buildSessionStopTranscriptEventV1({ v: 1, at: 200, rule: "idle_sessions", status: "requested" }),
                { type: "message", message: "Continued with another Agent", [SESSION_AGENT_TRANSITION_DIVIDER_SIDECAR_KEY]: {
                    v: 1, fromAgentId: "happier.agent.codex/codex", toAgentId: "happier.agent.claude/claude", sourceCutoffSeqInclusive: 2,
                } },
                { type: "goal-changed" }, { type: "switch", mode: "local" }, { type: "limit-reached", endsAt: 1000 },
                { type: "agent-quota-wait", serviceId: "happier.agent.codex/openai-codex", resetAtMs: 1000, reason: "quota" },
            ].map(event => ({ event, withheld: true })),
        ].flatMap(({ event, withheld }, index) => [
            { role: "agent", content: { type: "event", id: `notice-${index}`, data: event } },
            acpRow("event", { data: event }),
        ].flatMap((value, carrier) => [
            { value, role: "event" as const, withheld, localId: withheld ? null : `${event.type}:${index}-${carrier}` },
            { value, role: null, withheld, localId: null },
        ]));
        const visible = [
            { value: prompt, role: "user" as const },
            ...Object.entries(acpRowFields).map(([type, fields]) => {
                const value = acpRow(type, fields);
                const role = resolveTranscriptBodySessionMessageRole({ protocol: "acp", body: value.content });
                expect(role, type).not.toBe("unknown");
                expect(rawRecordSchema.safeParse(value).success, type).toBe(true);
                return { value, role };
            }),
        ].flatMap(({ value, role }) => [{ value, role, withheld: false }, { value, role: null, withheld: false }]);
        const allowedActionId = buildAgentEventLocalId('allowed-action', [crypto.randomUUID()]);
        const allowedAction = acpRow('event', { data: {
            type: 'allowed-action', v: 1, actionId: 'session.edit', title: 'Private edit', settledAtMs: 1, outcome: 'done',
        } });
        const markedNotices = [
            [allowedActionId, allowedAction],
            ["session-notice:runtime", acpRow("event", { data: {
                type: "runtime-config-outcome", runtime: "opencode-server", status: "unsupported", message: "Configuration unavailable.",
            } })],
            ["session-notice:draft", acpRow("event", { data: {
                type: "terminal-composer-draft-blocked", reason: "idle_draft_guard", stateAtMs: 123, message: "Clear the terminal draft.",
            } })],
            ["session-work-event:work", directEvent],
            [`capability-notice:${crypto.randomUUID()}`, directEvent],
        ] as const;
        const markedFixtures = markedNotices.map(([localId, value]) => ({
            value: mode === "plain" && localId !== allowedActionId ? notice : value,
            role: "event" as const, withheld: true, localId,
        }));
        const historicalNotices = [...getPublicLinkOmittedAgentEventKinds()].map(kind => ({
            value: acpRow("message", { message: "An earlier notice" }),
            role: "event" as const, withheld: true, localId: `${kind}:previously-stored`,
        }));
        const retainedIds = [
            ...["message:ordinary", "invocation-v1:retained", "workflow-run:retained", "limit-reached-future:retained", "limit-reached"].map(localId => ({
                value: mode === "e2ee" ? directEvent : acpRow("message", { message: "An ordinary message" }),
                role: "event" as const, withheld: false, localId,
            })),
            { value: prompt, role: "user" as const, withheld: false, localId: "limit-reached:user" },
            { value: acpRow("message", { message: "An answer" }), role: "agent" as const, withheld: false, localId: "limit-reached:agent" },
        ];
        const fixtures = [
            { value: notice, role: "agent" as const, withheld: false, localId: "legacy-notice" },
            { value: directEvent, role: "event" as const, withheld: true, localId: "legacy-event" },
            ...visible.slice(0, -3),
            ...eventFixtures,
            ...markedFixtures,
            ...historicalNotices,
            ...retainedIds,
            { value: prompt, role: "user" as const, withheld: false, localId: "session-notice:user" },
            { value: acpRow("message", { message: "An answer" }), role: "agent" as const, withheld: false, localId: "session-work-event:agent" },
            { value: prompt, role: "user" as const, withheld: false, localId: "session-work-event:user" },
            { value: acpRow("message", { message: "Another answer" }), role: "agent" as const, withheld: false, localId: "session-notice:agent" },
            ...visible.slice(-3),
        ];
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: mode, seq: fixtures.length, metadataLayoutVersion: 1,
            metadata: mode === "plain" ? '{"v":1}' : privacyKit.encodeBase64(await sealSessionDataKeyBundleV0({ v: 1 }, key)),
            ownerMetadata: JSON.stringify(mode === "plain" ? createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} })
                : { t: "encrypted", c: "oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==" }),
        } });
        await db.sessionGrant.create({ data: {
            principalKind: "account", sessionId: session.id, createdByAccountId: owner.id, accountId: member.id, accessLevel: "view",
        } });
        const rows = await Promise.all(fixtures.map(async (fixture, index) => ({
            sessionId: session.id, seq: index + 1, messageRole: fixture.role,
            localId: "localId" in fixture ? fixture.localId : null,
            content: mode === "plain" ? { t: "plain" as const, v: fixture.value }
                : { t: "encrypted" as const, c: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(fixture.value, key)) },
        })));
        await db.sessionMessage.createMany({ data: rows });
        const omittedIds = new Set([...markedFixtures, ...historicalNotices].map(notice => notice.localId));
        const expected = rows.filter((row, index) => (row.localId === null || !omittedIds.has(row.localId))
            && (mode === "e2ee" || !fixtures[index]!.withheld)).reverse();
        const storedRows = await db.sessionMessage.findMany({
            where: { sessionId: session.id }, select: { seq: true, content: true, localId: true, messageRole: true }, orderBy: { seq: "desc" },
        });
        const visibleSeqs = storedRows.filter(isPublicLinkSessionMessageVisible).map(row => row.seq);
        const lookupId = crypto.randomUUID();
        const compatibilityHeaders = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
        await withAuthenticatedTestApp(app => { publicShareRoutes(app); registerSessionMessageRoutes(app); }, async app => {
            const created = await app.inject({ method: "POST", url: "/v1/public-shares", headers: { ...compatibilityHeaders, "x-test-user-id": owner.id }, payload: {
                subject: { kind: "session", id: session.id }, lookupId, keyDerivation: "fragment_v1",
                ...(mode === "e2ee" ? { encryptedDataKey: sealPublicShareDataKeyV1({ dataKey: key, secret: "A".repeat(43), randomBytes: size => new Uint8Array(size).fill(5) }) } : {}),
            } });
            expect(created.statusCode, created.body).toBe(200);
            const { viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());

            for (const kind of ["stored", "legacy"] as const) {
                if (kind === "legacy") {
                    await db.publicSessionShare.update({ where: { id: created.json().publicShare.id }, data: { keyDerivation: "legacy_token_v1" } });
                }
                const stored = kind === "stored";
                const url = stored ? `/v1/public-shares/${lookupId}/content` : `/v1/public-share/${lookupId}/messages`;
                const headers: Record<string, string> = { host: stored ? new URL(viewerOrigin).host : "home.example.test" };
                const returnedSeqs: number[] = [];
                const pageSize = 3;
                let beforeSeq: number | undefined;
                for (let offset = 0; offset < expected.length; offset += pageSize) {
                    const pageRows = expected.slice(offset, offset + pageSize);
                    const query = beforeSeq === undefined ? "" : `&beforeSeq=${beforeSeq}`;
                    const response = await app.inject({ method: "GET", url: url + "?limit=" + pageSize + query, headers });
                    expect(response.statusCode, response.body).toBe(200);
                    expect.soft(response.body, kind).not.toContain(allowedActionId);
                    const body = response.json();
                    if (stored) headers["x-public-share-messages-access-token"] = body.messagesAccessToken;
                    const page = stored ? body.content : body;
                    const more = offset + pageSize < expected.length;
                    const cursor = pageRows.at(-1)!.seq;
                    const pageSeqs = page.messages.map((row: { seq: number }) => row.seq);
                    returnedSeqs.push(...pageSeqs);
                    expect.soft(pageSeqs, kind).toEqual(pageRows.map(row => row.seq));
                    expect.soft(page, kind).toMatchObject({ hasMore: more, nextBeforeSeq: more ? cursor : null });
                    for (const row of pageRows) {
                        const actual = page.messages.find((message: { seq: number }) => message.seq === row.seq);
                        if (row.localId !== null) expect.soft(actual?.localId, kind).toBe(row.localId);
                        if (mode === "plain" && fixtures[row.seq - 1]!.value === notice) {
                            expect.soft(actual?.content.v.meta.runtimeIssueV1, kind).toMatchObject({ code: "usage_limit", usageLimit: { resetAtMs: 1000 } });
                            for (const value of ["private-profile", "private-pool", "open_url"]) {
                                expect.soft(response.body, kind).not.toContain(value);
                            }
                        } else {
                            expect.soft(actual?.content, `${kind} seq ${row.seq}`).toEqual(row.content);
                            expect.soft(actual?.messageRole, `${kind} seq ${row.seq}`).toBe(row.messageRole ?? undefined);
                        }
                    }
                    beforeSeq = cursor;
                }
                expect.soft(returnedSeqs, kind).toEqual(visibleSeqs);
            }

            for (const accountId of [owner.id, member.id]) {
                const authenticated = await app.inject({ method: "GET", url: `/v1/sessions/${session.id}/messages?limit=${rows.length}`,
                    headers: { ...compatibilityHeaders, "x-test-user-id": accountId } });
                expect(authenticated.statusCode, authenticated.body).toBe(200);
                expect(authenticated.json().messages).toEqual(rows.toReversed().map(row =>
                    expect.objectContaining({ seq: row.seq, ...(row.localId === null ? {} : { localId: row.localId }) })));
            }
        });
    });

    it.each([
        ['plain', 'isolated'], ['e2ee', 'isolated'], ['plain', 'main'], ['e2ee', 'main'],
    ] as const)('restricts lazy %s visuals on the %s origin to admitted message associations and the live share cutoff', async (mode, delivery) => {
        const owner = await db.account.create({ data: { ...(mode === 'e2ee' ? createSignedAccountContentBinding() : {}), encryptionMode: mode } });
        const key = new Uint8Array(32).fill(17);
        const secret = 'A'.repeat(43);
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: mode,
            metadata: mode === 'plain' ? '{"v":1}' : privacyKit.encodeBase64(await sealSessionDataKeyBundleV0({ v: 1 }, key)), metadataLayoutVersion: 1,
            ownerMetadata: mode === 'plain' ? JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} }))
                : JSON.stringify({ t: 'encrypted', c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' }),
            seq: 5, currentStorageState: 'snapshot_complete', materializationPublicationId: crypto.randomUUID(), materializedThroughSourceAt: 1n, publishedThroughServerSeq: 3,
        } });
        const envelope = async (value: Record<string, unknown>) => mode === 'plain' ? { t: 'plain' as const, v: value } : { t: 'encrypted' as const, c: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, key)) };
        const address = { ownerKind: 'host' as const, pluginId: null, namespace: 'surface', localId: 'visual' };
        const recordId = crypto.randomUUID();
        const item = { v: 1, destination: 'transcript', title: 'Published visual', frame: 'card', height: { mode: 'auto', fallback: 'regular' },
            source: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Published bytes' } } } };
        const recordData = { accountId: owner.id, contentWriterAccountId: owner.id, sessionId: session.id, ...address, ...deriveSessionSystemRecordAddressKeys(address),
            kind: 'item.v1', version: 1, content: await envelope(item) };
        await db.sessionSystemRecord.create({ data: { id: recordId, ...recordData } });
        const reference = { v: 1 as const, itemId: 'visual', itemRevision: encodeSessionSystemRecordRevision({ id: recordId, version: 1 }), sourceAddress: { serverId: 'home', sessionId: session.id } };
        const admitted = await db.sessionMessage.create({ data: { sessionId: session.id, seq: 3, messageRole: 'event', content: await envelope(acpRow('tool-call', acpRowFields['tool-call'])), surfaceItemReference: reference } });
        const unpublished = await db.sessionMessage.create({ data: { sessionId: session.id, seq: 4, content: await envelope({ text: 'Not published' }), surfaceItemReference: reference } });
        const sidechain = await db.sessionMessage.create({ data: { sessionId: session.id, seq: 5, sidechainId: 'private', content: await envelope({ text: 'Private branch' }), surfaceItemReference: reference } });
        const thinking = await db.sessionMessage.create({ data: { sessionId: session.id, seq: 2, messageRole: 'event', content: await envelope(acpRow('thinking', acpRowFields.thinking)) } });
        const event = await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1, messageRole: 'event', localId: buildAgentEventLocalId('allowed-action', ['visual']), content: await envelope(acpRow('event', { data: {
            type: 'allowed-action', v: 1, actionId: 'session.edit', title: 'Private edit', settledAtMs: 1, outcome: 'done',
        } })), surfaceItemReference: reference } });
        const lookupId = crypto.randomUUID();
        const previousDomain = process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
        const previousOptIn = process.env.HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH;
        if (delivery === 'main') {
            delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
            process.env.HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH = 'true';
        }
        try { await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: { 'x-test-user-id': owner.id }, payload: {
                subject: { kind: 'session', id: session.id }, lookupId, keyDerivation: 'fragment_v1', networkOff: true, isConsentRequired: true, maxUses: 1,
                ...(mode === 'e2ee' ? { encryptedDataKey: sealPublicShareDataKeyV1({ dataKey: key, secret, randomBytes: length => new Uint8Array(length).fill(4) }) } : {}),
            } });
            expect(created.statusCode, created.body).toBe(200);
            const { viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
            const headers = { host: new URL(viewerOrigin).host };
            let visualBody: 'complete' | 'malformed' | 'interrupted' = 'complete';
            const page = await loadPublicShareViewerContent({
                location: { origin: viewerOrigin, pathname: `/s/${lookupId}`, hash: `#k=${secret}` },
                consent: true,
                fetch: async (input, init) => {
                    const { pathname, search, host } = new URL(String(input));
                    const response = await app.inject({ method: 'GET', url: pathname + search,
                        headers: { ...Object.fromEntries(new Headers(init?.headers)), host } });
                    const status = response.statusCode;
                    if (status !== 200 || visualBody === 'complete') return new Response(response.body, { status });
                    const prefix = response.body.slice(0, 1);
                    return visualBody === 'malformed' ? new Response(prefix, { status }) : interruptedResponse(status, prefix);
                },
            });
            if (page.status !== 'ready' || !page.messagesAccessToken) throw new Error('Expected the admitted Session page');
            const admittedIds = [thinking.id, admitted.id];
            expect.soft(page.messages?.map(message => message.id)).toEqual(admittedIds);
            const loadVisual = page.messages?.find(message => message.id === admitted.id)?.loadVisual;
            if (!loadVisual) throw new Error('Expected the admitted message to have a visual');
            expect(await loadVisual()).toMatchObject({ status: 'ready', item });
            visualBody = 'malformed';
            expect(await loadVisual()).toEqual({ status: 'invalid_content' });
            visualBody = 'interrupted';
            expect(await loadVisual()).toEqual({ status: 'network_error' });
            visualBody = 'complete';
            expect(await loadVisual()).toMatchObject({ status: 'ready', item });

            const grantHeaders = { ...headers, 'x-public-share-messages-access-token': page.messagesAccessToken };
            const url = `/v1/public-shares/${lookupId}/visual/${admitted.id}`;
            expect((await app.inject({ method: 'GET', url: url + '?consent=true', headers: { ...grantHeaders, host: 'attacker.example.test' } })).statusCode).toBe(404);
            for (const credentials of [{ cookie: 'account=secret' }, { authorization: 'Bearer secret' }]) {
                expect((await app.inject({ method: 'GET', url: url + '?consent=true', headers: { ...grantHeaders, ...credentials } })).statusCode).toBe(403);
            }
            expect((await app.inject({ method: 'GET', url: url + '?consent=true', headers })).statusCode).toBe(404);
            expect((await app.inject({ method: 'GET', url, headers: grantHeaders })).statusCode).toBe(403);
            const visual = await app.inject({ method: 'GET', url: url + '?consent=true',
                headers: { ...grantHeaders, accept: 'application/json;happier-session-system-record-projection=viewer-writer-v1' } });
            expect(visual.statusCode, visual.body).toBe(200);
            expect(visual.json()).toMatchObject({ messageId: admitted.id, networkOff: true, record: { id: recordId, content: recordData.content } });
            expect(visual.json().record).not.toHaveProperty('contentWrittenByViewer');
            expect(visual.json().record).not.toHaveProperty('contentWriterAccountId');
            const eventVisual = await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/visual/${event.id}?consent=true`, headers: grantHeaders });
            expect.soft(eventVisual.statusCode).toBe(404);
            for (const denied of [unpublished.id, sidechain.id, 'arbitrary-item-id']) {
                expect((await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/visual/${denied}?consent=true`, headers: grantHeaders })).statusCode).toBe(404);
            }
            expect((await db.publicSessionShare.findUniqueOrThrow({ where: { sessionId: session.id } })).useCount).toBe(1);
            expect(await db.publicShareAccessLog.count({ where: { publicShareId: created.json().publicShare.id } })).toBe(1);
            await db.sessionSystemRecord.delete({ where: { id: recordId } });
            await db.sessionSystemRecord.create({ data: { ...recordData, id: crypto.randomUUID(),
                content: await envelope({ ...item, title: 'Replacement visual',
                    source: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Replacement bytes' } } } }) } });
            const oldOccurrence = await app.inject({ method: 'GET', url: url + '?consent=true', headers: grantHeaders });
            expect(oldOccurrence.statusCode).toBe(404);
            expect(oldOccurrence.json()).toEqual({ error: 'public_share_unavailable' });
            await db.publicSessionShare.update({ where: { sessionId: session.id }, data: { expiresAt: new Date(1) } });
            expect((await app.inject({ method: 'GET', url: url + '?consent=true', headers: grantHeaders })).statusCode).toBe(404);
        }); } finally {
            if (previousDomain === undefined) delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
            else process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN = previousDomain;
            if (previousOptIn === undefined) delete process.env.HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH;
            else process.env.HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH = previousOptIn;
        }
    });

    it('keeps legacy Session settings and revocation available while rotation requires fragment publication', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{"v":1}', metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} })) } });
        const token = 'retained-' + crypto.randomUUID();
        const share = await db.publicSessionShare.create({ data: { sessionId: session.id, createdByUserId: owner.id,
            tokenHash: createHash('sha256').update(token).digest(), useCount: 4 } });
        const headers = { 'x-test-user-id': owner.id };
        const url = `/v1/sessions/${session.id}/public-share`;
        const previous = process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
        delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
        try {
            await withAuthenticatedTestApp(publicShareRoutes, async app => {
                const settings = await app.inject({ method: 'POST', url, headers, payload: { isConsentRequired: true, maxUses: 8 } });
                expect(settings.statusCode, settings.body).toBe(200);
                expect(await db.publicSessionShare.findUniqueOrThrow({ where: { id: share.id } })).toMatchObject({
                    keyDerivation: 'legacy_token_v1', tokenHash: share.tokenHash, useCount: 4, maxUses: 8, isConsentRequired: true,
                });
                const refused = await app.inject({ method: 'POST', url, headers, payload: { token: 'replacement-token' } });
                expect(refused.statusCode, refused.body).toBe(400);
                const lookupId = crypto.randomUUID();
                const rotation = { lookupId, keyDerivation: 'fragment_v1', maxUses: 8 };
                const blocked = await app.inject({ method: 'POST', url, headers, payload: rotation });
                expect(blocked.statusCode, blocked.body).toBe(503);
                expect(await db.publicSessionShare.findUniqueOrThrow({ where: { id: share.id } })).toMatchObject({ tokenHash: share.tokenHash, useCount: 4 });
                process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN = previous;
                const rotated = await app.inject({ method: 'POST', url, headers, payload: rotation });
                expect(rotated.statusCode, rotated.body).toBe(200);
                const rotatedRow = await db.publicSessionShare.findUniqueOrThrow({ where: { id: share.id } });
                expect(rotatedRow).toMatchObject({ keyDerivation: 'fragment_v1', useCount: 0 });
                expect(Buffer.from(rotatedRow.tokenHash)).toEqual(createHash('sha256').update(lookupId).digest());
                expect((await app.inject({ method: 'GET', url: `/v1/public-share/${token}` })).statusCode).toBe(404);
                delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
                expect((await app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(200);
                expect(await db.publicSessionShare.findUnique({ where: { id: share.id } })).toBeNull();
            });
        } finally {
            if (previous === undefined) delete process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN;
            else process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN = previous;
        }
    });

    it.each(['widget-area-layout.v1', 'home-hub-layout.v1', 'approval_request.v1'])('refuses Plain Account public publication of %s without writing a share', async kind => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            headerVersion: 1, bodyVersion: 1, header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const response = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: { 'x-test-user-id': owner.id },
                payload: { subject: { kind: 'artifact', id: artifact.id }, lookupId: crypto.randomUUID(), keyDerivation: 'fragment_v1' } });
            expect(response.statusCode, response.body).toBe(400);
            expect(response.json()).toEqual({ error: 'artifact_kind_not_shareable' });
            expect(await db.publicSessionShare.count({ where: { artifactId: artifact.id } })).toBe(0);
        });
    });

    it('keeps a returned entry after worker deletion and grants no access from the lead transcript address', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sessionData = { accountId: owner.id, encryptionMode: 'plain' as const, metadata: '{"v":1}', metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} })) };
        const worker = await db.session.create({ data: { ...sessionData, tag: crypto.randomUUID(), active: false } });
        const lead = await db.session.create({ data: { ...sessionData, tag: crypto.randomUUID(), seq: 1 } });
        const artifactId = crypto.randomUUID();
        const header = encodePlainArtifactStoredContent({ title: 'Private return', returned: {
            v: 1, at: 1, by: { kind: 'session', id: worker.id }, forSessionId: lead.id,
        } });
        const body = encodePlainArtifactStoredContent({ body: 'Private report bytes' });
        const deliverable = { kind: 'artifact', artifactId, bodyVersion: 1 };
        const report = { role: 'agent', content: { type: 'event', data: {
            type: 'worker-report', summary: 'The result is ready', deliverables: [deliverable],
        } } };
        const headers = { 'x-test-user-id': owner.id };
        await withAuthenticatedTestApp(app => {
            publicShareRoutes(app);
            artifactsRoutes(app);
            registerSessionDeleteRoute(app);
        }, async app => {
            const kept = await app.inject({ method: 'POST', url: '/v1/artifacts', headers,
                payload: { id: artifactId, header, body, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER } });
            expect(kept.statusCode, kept.body).toBe(200);
            await db.sessionMessage.create({ data: { sessionId: lead.id, seq: 1, content: { t: 'plain', v: report } } });

            const deleted = await app.inject({ method: 'DELETE', url: `/v1/sessions/${worker.id}`, headers });
            expect(deleted.statusCode, deleted.body).toBe(200);
            expect(await db.session.findUnique({ where: { id: worker.id } })).toBeNull();
            const read = await app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}`, headers });
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json()).toMatchObject({ header: encodePlainArtifactStoredContent({ title: 'Private return' }), body });

            const lookupId = crypto.randomUUID();
            const shared = await app.inject({ method: 'POST', url: '/v1/public-shares', headers,
                payload: { subject: { kind: 'session', id: lead.id }, lookupId, keyDerivation: 'fragment_v1' } });
            expect(shared.statusCode, shared.body).toBe(200);
            const { viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(shared.json());
            const guestHeaders = { host: new URL(viewerOrigin).host };
            const transcript = await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/content`, headers: guestHeaders });
            expect(transcript.statusCode, transcript.body).toBe(200);
            expect(transcript.json().content.messages).toMatchObject([{ content: { t: 'plain', v: report } }]);
            const [{ content: { v: guestReport } }] = transcript.json().content.messages;
            const returnedId = guestReport.content.data.deliverables[0].artifactId;
            const guest = await app.inject({ method: 'GET', url: `/v1/artifacts/${returnedId}`, headers: guestHeaders });
            expect(guest.statusCode, guest.body).toBe(401);
            expect(guest.json()).toEqual({ error: 'Unauthorized' });
            const denied = await app.inject({ method: 'POST', url: '/v1/artifacts/read', headers: { 'x-test-user-id': outsider.id },
                payload: { artifactIds: [returnedId] } });
            expect(denied.statusCode, denied.body).toBe(200);
            expect(denied.json().items).toEqual([{ artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false }]);
        });
    });

    it('keeps private HTML under ordinary Artifact access without a private shell or a public share', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            headerVersion: 1, bodyVersion: 1, header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'html', title: 'Private HTML' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '<h1>Private bytes</h1>' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${artifact.id}`, headers: { 'x-test-user-id': owner.id } })).statusCode).toBe(200);
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${artifact.id}`, headers: { 'x-test-user-id': stranger.id } })).statusCode).toBe(404);
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${artifact.id}/html-preview`, headers: { 'x-test-user-id': owner.id } })).statusCode).toBe(404);
            expect(await db.publicSessionShare.count({ where: { artifactId: artifact.id } })).toBe(0);
            const origin = resolveStoredContentPublicShareOrigin(artifact.id);
            if (!origin) throw new Error('Missing test origin');
            const host = new URL(origin).host;
            for (const url of [`/a/${artifact.id}`, `/a/${artifact.id}/viewer.js`]) {
                expect((await app.inject({ method: 'GET', url, headers: { host } })).statusCode).toBe(404);
            }
        });
    });

    it('logs both one-use guest visits while serving the same retained bundle and spending one use', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const blobId = crypto.randomUUID();
        const bytes = Buffer.from(JSON.stringify({ v: 1, entrypoint: 'index.html', files: {
            'index.html': { mime: 'text/html', contentBase64: Buffer.from('<h1>Retained bundle</h1>').toString('base64') },
        } }));
        const reference = { blobId, mime: ARTIFACT_HTML_BUNDLE_MIME_V1, sizeBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex') };
        await withAuthenticatedTestApp(app => { publicShareRoutes(app); artifactsRoutes(app); }, async app => {
            const headers = { 'x-test-user-id': owner.id };
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts/content/binary', headers, payload: {
                id, header: encodePlainArtifactStoredContent({ kind: 'html', title: 'Bundle' }),
                body: encodePlainArtifactStoredContent({ body: reference }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                blob: { blobId, content: { t: 'plain', v: bytes.toString('base64') } },
            } });
            expect(created.statusCode, created.body).toBe(200);
            const lookupId = crypto.randomUUID();
            const shared = await app.inject({ method: 'POST', url: '/v1/public-shares', headers,
                payload: { subject: { kind: 'artifact', id }, lookupId, keyDerivation: 'fragment_v1', maxUses: 1 } });
            expect(shared.statusCode, shared.body).toBe(200);
            const readHeaders = { host: new URL(shared.json().viewerOrigin).host, 'x-public-share-guest-secret': 'A'.repeat(43), 'user-agent': 'Share QA guest' };
            const read = (headers = readHeaders) => app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/content`, headers });
            for (const response of [await read(), await read()]) {
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json().content.blob).toEqual({ blobId, content: { t: 'plain', v: bytes.toString('base64') } });
            }
            expect((await read({ ...readHeaders, 'x-public-share-guest-secret': 'B'.repeat(43) })).statusCode).toBe(404);
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/blobs/${blobId}`, headers: readHeaders })).statusCode).toBe(401);
            expect((await app.inject({ method: 'GET', url: `/v1/public-shares/${lookupId}/content`, headers: { ...readHeaders, cookie: 'account=secret' } })).statusCode).toBe(403);
            const shareId = shared.json().publicShare.id;
            expect(await db.publicSessionShare.findUnique({ where: { id: shareId } })).toMatchObject({ useCount: 1 });
            const audit = await app.inject({ method: 'GET', url: `/v1/public-shares/${shareId}/access-log`, headers });
            expect(audit.statusCode, audit.body).toBe(200);
            expect(audit.json().accessLog).toMatchObject([
                { id: expect.any(String), accessedAt: expect.any(Number), ipAddress: null, userAgent: null },
                { id: expect.any(String), accessedAt: expect.any(Number), ipAddress: null, userAgent: null },
            ]);
            await app.inject({ method: 'DELETE', url: `/v1/public-shares/${shareId}`, headers });
            expect((await read()).statusCode).toBe(404);
        });
    });

    it.each(['plain', 'e2ee'] as const)('opens %s binary publications through consent and revocation while private blobs stay authorized', async mode => {
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const key = new Uint8Array(32).fill(21);
        const { ownerId, ...envelope } = await prepareArtifactOwner(mode, key, 225);
        const secret = 'A'.repeat(43);
        const encode = async (value: unknown) => mode === 'plain' ? encodePlainArtifactStoredContent(value) : privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, key)));
        await withAuthenticatedTestApp(app => { publicShareRoutes(app); artifactsRoutes(app); }, async app => {
            for (const [kind, mime] of [['image', 'image/png'], ['pdf', 'application/pdf'], ['file', 'application/octet-stream']] as const) {
                const id = crypto.randomUUID();
                const blobId = crypto.randomUUID();
                const bytes = new Uint8Array([0, 128, 255, 13, 10]);
                const reference = { blobId, mime, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
                const blob = { blobId, content: mode === 'plain' ? { t: 'plain', v: privacyKit.encodeBase64(bytes) } : { t: 'encrypted', c: privacyKit.encodeBase64(new Uint8Array(frameSessionDataKeyBundleV0(await sealAesGcmPayloadWebCrypto(bytes, key)))) } };
                const headers = { 'x-test-user-id': ownerId };
                const created = await app.inject({ method: 'POST', url: '/v1/artifacts/content/binary', headers, payload: {
                    id, header: await encode({ kind, title: 'Shared file' }), body: await encode({ body: reference }),
                    kind: deriveArtifactStoredKindV1({ kind }), ...envelope, blob,
                } });
                expect(created.statusCode, created.body).toBe(200);
                const lookupId = crypto.randomUUID();
                const share = await app.inject({ method: 'POST', url: '/v1/public-shares', headers, payload: {
                    subject: { kind: 'artifact', id }, lookupId, keyDerivation: 'fragment_v1', isConsentRequired: true,
                    ...(mode === 'e2ee' ? { encryptedDataKey: sealPublicShareDataKeyV1({ dataKey: key, secret, randomBytes: length => new Uint8Array(length).fill(4) }) } : {}),
                } });
                expect(share.statusCode, share.body).toBe(200);
                const location = { origin: share.json().viewerOrigin, pathname: `/s/${lookupId}`, hash: `#k=${secret}` };
                const fetch: typeof globalThis.fetch = async (url, init) => {
                    expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
                    expect(String(url)).not.toContain(secret);
                    const request = new URL(String(url));
                    const response = await app.inject({ method: 'GET', url: request.pathname + request.search, headers: { host: request.host } });
                    return new Response(response.body, { status: response.statusCode });
                };
                expect(await loadPublicShareViewerContent({ location, fetch })).toEqual({ status: 'consent_required' });
                expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: share.json().publicShare.id } })).useCount).toBe(0);
                expect(await loadPublicShareViewerContent({ location, fetch, consent: true })).toMatchObject({ status: 'ready', binary: { bytes, mime } });
                expect(await db.publicShareAccessLog.count({ where: { publicShareId: share.json().publicShare.id } })).toBe(1);
                expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/blobs/${blobId}`, headers: { 'x-test-user-id': stranger.id } })).statusCode).toBe(404);
                await app.inject({ method: 'DELETE', url: `/v1/public-shares/${share.json().publicShare.id}`, headers });
                expect(await loadPublicShareViewerContent({ location, fetch, consent: true })).toEqual({ status: 'unavailable' });
            }
        });
    });

    it.each(['plain', 'e2ee'] as const)('opens a saved %s widget definition through the real public-share owner and fragment-key loader', async mode => {
        const owner = await db.account.create({ data: { ...(mode === 'e2ee' ? createSignedAccountContentBinding() : {}), encryptionMode: mode } });
        const key = new Uint8Array(32).fill(21);
        const secret = 'A'.repeat(43);
        const id = crypto.randomUUID();
        const definition = { v: 1, id, name: 'Saved public widget',
            sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
            body: { kind: 'html', requestedCapabilities: { network: 'open' }, source: { v: 1, entrypoint: 'index.html', files: {
                'index.html': { mime: 'text/html', contentBase64: privacyKit.encodeBase64(new TextEncoder().encode('<button>Local widget</button>')) },
            } } }, networkOverride: { network: 'none' },
            inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } } };
        const encode = async (value: unknown) => mode === 'plain' ? encodePlainArtifactStoredContent(value)
            : privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, key)));
        const header = { kind: 'widget-definition.v1', v: 1, title: definition.name };
        await db.artifact.create({ data: { id, accountId: owner.id, headerVersion: 1, bodyVersion: 1,
            kind: deriveArtifactStoredKindV1(header), header: privacyKit.decodeBase64(await encode(header)),
            body: privacyKit.decodeBase64(await encode({ body: JSON.stringify(definition) })),
            dataEncryptionKey: mode === 'plain' ? privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) : new Uint8Array([31]) } });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id };
            const lookupId = crypto.randomUUID();
            const share = await app.inject({ method: 'POST', url: '/v1/public-shares', headers, payload: {
                subject: { kind: 'artifact', id }, lookupId, keyDerivation: 'fragment_v1', isConsentRequired: true,
                ...(mode === 'e2ee' ? { encryptedDataKey: sealPublicShareDataKeyV1({ dataKey: key, secret, randomBytes: length => new Uint8Array(length).fill(4) }) } : {}),
            } });
            expect(share.statusCode, share.body).toBe(200);
            const location = { origin: share.json().viewerOrigin, pathname: `/s/${lookupId}`, hash: `#k=${secret}` };
            const fetch: typeof globalThis.fetch = async (url, init) => {
                expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
                expect(String(url)).not.toContain(secret);
                const request = new URL(String(url));
                const response = await app.inject({ method: 'GET', url: request.pathname + request.search, headers: { host: request.host } });
                return new Response(response.body, { status: response.statusCode });
            };
            expect(await loadPublicShareViewerContent({ location, fetch })).toEqual({ status: 'consent_required' });
            expect(await loadPublicShareViewerContent({ location, fetch, consent: true })).toMatchObject({ status: 'ready', widgetDefinition: definition });
            expect(await db.publicShareAccessLog.count({ where: { publicShareId: share.json().publicShare.id } })).toBe(1);
            await app.inject({ method: 'DELETE', url: `/v1/public-shares/${share.json().publicShare.id}`, headers });
            expect(await loadPublicShareViewerContent({ location, fetch, consent: true })).toEqual({ status: 'unavailable' });
        });
    });

    it("publishes an ordinary plain Artifact through the canonical owner, with consent, use admission, audit and immediate revoke", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const stranger = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            headerVersion: 1, bodyVersion: 1, header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "Public document" })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "Public text" })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        const lookupId = crypto.randomUUID();
        const headers = { "x-test-user-id": owner.id };
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const create = await app.inject({ method: "POST", url: "/v1/public-shares", headers,
                payload: { subject: { kind: "artifact", id: artifact.id }, lookupId, keyDerivation: "fragment_v1", maxUses: 1, isConsentRequired: true } });
            expect(create.statusCode, create.body).toBe(200);
            const share = create.json().publicShare;
            expect(share.subject).toEqual({ kind: "artifact", id: artifact.id });
            expect((await app.inject({ method: "GET", url: `/v1/public-shares?subjectKind=artifact&subjectId=${artifact.id}`, headers: { "x-test-user-id": stranger.id } })).statusCode).toBe(403);
            const batchUrl = `/v1/public-shares?subjectKind=artifact&subjectId=${artifact.id}&subjectId=${crypto.randomUUID()}`;
            const ownedBatch = await app.inject({ url: batchUrl, headers });
            expect(ownedBatch.statusCode, ownedBatch.body).toBe(200);
            expect(ownedBatch.json()).toEqual({ publicShares: [share] });
            const foreignBatch = await app.inject({ url: batchUrl, headers: { "x-test-user-id": stranger.id } });
            expect(foreignBatch.statusCode, foreignBatch.body).toBe(200);
            expect(foreignBatch.json()).toEqual({ publicShares: [] });
            const origin = create.json().viewerOrigin;
            expect(origin).toBe(resolveStoredContentPublicShareOrigin(artifact.id));
            const readHeaders = { host: new URL(origin).host };
            expect((await app.inject({ method: "GET", url: `/v1/public-shares/${lookupId}/content`, headers: readHeaders })).json()).toMatchObject({ requiresConsent: true });
            expect((await app.inject({ method: "GET", url: `/v1/public-shares/${lookupId}/content?consent=true`, headers: readHeaders })).json()).toMatchObject({ encryptionMode: "plain", encryptedDataKey: null, content: { kind: "artifact", body: encodePlainArtifactStoredContent({ body: "Public text" }) } });
            expect((await app.inject({ method: "GET", url: `/v1/public-shares/${lookupId}/content?consent=true`, headers: readHeaders })).statusCode).toBe(404);
            const logs = await app.inject({ method: "GET", url: `/v1/public-shares/${share.id}/access-log`, headers });
            expect(logs.json().accessLog).toHaveLength(1);
            expect((await app.inject({ method: "DELETE", url: `/v1/public-shares/${share.id}`, headers })).statusCode).toBe(200);
            expect((await app.inject({ method: "GET", url: `/v1/public-shares/${lookupId}/content?consent=true`, headers: readHeaders })).statusCode).toBe(404);
        });
    });

    it("preserves path-token Session rows after privacy upgrade and refuses ordinary publication of plugin assets", async () => {
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: '{"v":1}', metadataLayoutVersion: 1, ownerMetadata: JSON.stringify({ t: "encrypted", c: "oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==" }) } });
        const token = crypto.randomUUID();
        await db.publicSessionShare.create({ data: { sessionId: session.id, createdByUserId: owner.id, tokenHash: createHash("sha256").update(token).digest() } });
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id, header: new Uint8Array([1]), body: new Uint8Array([2]), dataEncryptionKey: new Uint8Array([3]) } });
        await db.accountPluginRelease.create({ data: { accountId: owner.id, pluginId: "com.test.public", version: "1.0.0", archiveDigestSha256: "0".repeat(64), normalizedManifest: {}, collectionContracts: {}, uiSlots: [], packageAssetArtifactId: artifact.id } });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            expect((await app.inject({ method: "GET", url: `/v1/public-share/${token}`, headers: buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) })).statusCode).toBe(200);
            const response = await app.inject({ method: "POST", url: "/v1/public-shares", headers: { "x-test-user-id": owner.id }, payload: { subject: { kind: "artifact", id: artifact.id }, lookupId: crypto.randomUUID(), keyDerivation: "fragment_v1" } });
            expect(response.statusCode).toBe(403);
        });
    });

    it("denies unavailable content while keeping the static viewer usable after revocation", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id, headerVersion: 1, bodyVersion: 1,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: "Shell" })), body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "Text" })), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const lookupId = crypto.randomUUID();
            const headers = { "x-test-user-id": owner.id };
            const created = await app.inject({ method: "POST", url: "/v1/public-shares", headers, payload: { subject: { kind: "artifact", id: artifact.id }, lookupId, keyDerivation: "fragment_v1" } });
            expect(created.statusCode, created.body).toBe(200);
            const host = new URL(created.json().viewerOrigin).host;
            for (const url of [`/s/${lookupId}`, `/s/${lookupId}/viewer.js`]) {
                expect((await app.inject({ method: 'GET', url, headers: { host, cookie: 'account=secret' } })).statusCode).toBe(404);
                expect((await app.inject({ method: 'GET', url, headers: { host, authorization: 'Bearer secret' } })).statusCode).toBe(404);
            }
            expect((await app.inject({ method: "GET", url: `/s/${lookupId}`, headers: { host: "home.example.test" } })).statusCode).toBe(404);
            expect((await app.inject({ method: "GET", url: `/v1/public-shares/${lookupId}/content`, headers: { host: "home.example.test" } })).statusCode).toBe(404);
            const shell = await app.inject({ method: "GET", url: `/s/${lookupId}`, headers: { host } });
            expect(shell.statusCode, shell.body).toBe(200);
            expect(shell.headers["content-security-policy"]).toContain("connect-src 'self'");
            expect(shell.headers["set-cookie"]).toBeUndefined();
            expect((await app.inject({ method: "GET", url: `/s/${lookupId}/viewer.js`, headers: { host } })).headers["content-type"]).toContain("application/javascript");
            await db.account.update({ where: { id: owner.id }, data: { encryptionMode: "e2ee" } });
            const mismatched = await app.inject({ method: "GET", url: `/v1/public-shares/${lookupId}/content`, headers: { host } });
            expect(mismatched.statusCode, mismatched.body).toBe(404);
            expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: created.json().publicShare.id } })).useCount).toBe(0);
            expect(await db.publicShareAccessLog.count({ where: { publicShareId: created.json().publicShare.id } })).toBe(0);
            await db.account.update({ where: { id: owner.id }, data: { encryptionMode: "plain" } });
            await db.artifact.update({ where: { id: artifact.id }, data: { deletedAt: new Date() } });
            expect((await app.inject({ method: "GET", url: `/v1/public-shares/${lookupId}/content`, headers: { host } })).statusCode).toBe(404);
            expect((await app.inject({ method: "GET", url: `/s/${lookupId}`, headers: { host } })).statusCode).toBe(200);
            expect((await app.inject({ method: "GET", url: `/s/${lookupId}/viewer.js`, headers: { host } })).statusCode).toBe(200);
            expect((await app.inject({ method: "POST", url: "/v1/public-shares", headers,
                payload: { subject: { kind: "artifact", id: artifact.id }, lookupId: crypto.randomUUID(), keyDerivation: "fragment_v1" } })).statusCode).toBe(403);
            expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: created.json().publicShare.id } })).useCount).toBe(0);
            await db.artifact.update({ where: { id: artifact.id }, data: { deletedAt: null } });
            await app.inject({ method: "DELETE", url: `/v1/public-shares/${created.json().publicShare.id}`, headers });
            const revoked = await app.inject({ method: "GET", url: `/s/${lookupId}`, headers: { host } });
            expect(revoked.statusCode).toBe(200);
            expect(revoked.body).toBe(shell.body);
            expect(revoked.headers["content-type"]).toContain("text/html");
            expect((await app.inject({ method: "GET", url: `/s/${lookupId}/viewer.js`, headers: { host } })).statusCode).toBe(200);
            expect((await app.inject({ method: "GET", url: `/v1/public-shares/${lookupId}/content`, headers: { host } })).statusCode).toBe(404);
        });
    });

    it.each(["artifact", "session"] as const)("cannot unwrap an E2EE %s with server-observed lookup/hash; the fragment secret alone opens canonical ciphertext", async kind => {
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const key = new Uint8Array(32).fill(17);
        const lookupId = "lookup-" + crypto.randomUUID();
        const secret = "secret-" + crypto.randomUUID();
        const sealed = new Uint8Array(await sealSessionDataKeyBundleV0({ v: 1, title: "Private document", body: "Private text" }, key));
        const encryptedDataKey = sealPublicShareDataKeyV1({ dataKey: key, secret, randomBytes: length => new Uint8Array(length).fill(23) });
        const storedOwner = JSON.stringify({ t: "encrypted", c: "oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==" });
        const subject = kind === "artifact"
            ? await db.artifact.create({ data: { id: crypto.randomUUID(), accountId: owner.id, headerVersion: 1, bodyVersion: 1, kind: deriveArtifactStoredKindV1({}), header: sealed, body: sealed, dataEncryptionKey: new Uint8Array([31]) } })
            : await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "e2ee", metadata: privacyKit.encodeBase64(sealed), metadataLayoutVersion: 1, ownerMetadata: storedOwner } });
        const headers = { "x-test-user-id": owner.id, ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
        if (kind === "session") {
            for (const seq of [1, 2]) await db.sessionMessage.create({ data: { sessionId: subject.id, seq, content: { t: "encrypted", c: privacyKit.encodeBase64(sealed) } } });
            // Canonical reader accepts the released retained bare-ciphertext
            // and ciphertext-object shapes without imposing a current floor.
            await db.$executeRawUnsafe('UPDATE "SessionMessage" SET "content"=? WHERE "sessionId"=? AND "seq"=1', JSON.stringify(privacyKit.encodeBase64(sealed)), subject.id);
            await db.$executeRawUnsafe('UPDATE "SessionMessage" SET "content"=? WHERE "sessionId"=? AND "seq"=2', JSON.stringify({ ciphertext: privacyKit.encodeBase64(sealed) }), subject.id);
        }
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const created = await app.inject({ method: "POST", url: "/v1/public-shares", headers, payload: { subject: { kind, id: subject.id }, lookupId, encryptedDataKey, keyDerivation: "fragment_v1", maxUses: 1 } });
            expect(created.statusCode, created.body).toBe(200);
            const stored = await db.publicSessionShare.findUniqueOrThrow({ where: { id: created.json().publicShare.id } });
            expect(Buffer.from(stored.tokenHash).toString("hex")).toBe(createHash("sha256").update(lookupId).digest("hex"));
            expect(JSON.stringify(stored)).not.toContain(secret);
            const envelope = Buffer.from(stored.encryptedDataKey!).toString("base64");
            expect(openPublicShareDataKeyV1({ encryptedDataKey: envelope, secret: lookupId })).toBeNull();
            expect(openPublicShareDataKeyV1({ encryptedDataKey: envelope, secret: Buffer.from(stored.tokenHash).toString("hex") })).toBeNull();
            const readHeaders = { host: new URL(created.json().viewerOrigin).host };
            const read = await app.inject({ method: "GET", url: `/v1/public-shares/${lookupId}/content?limit=1`, headers: readHeaders });
            expect(read.statusCode, read.body).toBe(200);
            const value = read.json();
            const openedKey = openPublicShareDataKeyV1({ encryptedDataKey: value.encryptedDataKey, secret });
            expect(openedKey).toEqual(key);
            const ciphertext = kind === "artifact" ? value.content.body : value.content.metadata;
            expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(ciphertext), openedKey!)).toMatchObject({ status: "authenticated", value: { body: "Private text" } });
            expect((await app.inject({ method: "GET", url: `/v1/public-share/${lookupId}`, headers })).statusCode).toBe(404);
            if (kind === "session") {
                expect(value.content.hasMore).toBe(true);
                const url = `/v1/public-shares/${lookupId}/content?beforeSeq=${value.content.nextBeforeSeq}&limit=1`;
                expect((await app.inject({ method: "GET", url, headers: readHeaders })).statusCode).toBe(404);
                const page = await app.inject({ method: "GET", url, headers: { ...readHeaders, "x-public-share-messages-access-token": value.messagesAccessToken } });
                expect(page.statusCode, page.body).toBe(200);
                expect(page.json().content.messages.map((message: { seq: number }) => message.seq)).toEqual([1]);
                await db.sessionMessage.create({ data: { sessionId: subject.id, seq: 3, content: { t: "encrypted", c: privacyKit.encodeBase64(sealed) } } });
                const latestUrl = `/v1/public-shares/${lookupId}/content?limit=1`;
                const grantHeaders = { ...readHeaders, "x-public-share-messages-access-token": value.messagesAccessToken };
                const latest = await app.inject({ method: "GET", url: latestUrl, headers: grantHeaders });
                expect(latest.statusCode, latest.body).toBe(200);
                const latestContent = StoredContentPublicShareReadResponseV1Schema.parse(latest.json()).content;
                expect(latestContent).toMatchObject({ kind: "session", messages: [{ seq: 3 }] });
                expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: stored.id } })).useCount).toBe(1);
                expect(await db.publicShareAccessLog.count({ where: { publicShareId: stored.id } })).toBe(1);
                await db.publicSessionShare.update({ where: { id: stored.id }, data: { expiresAt: new Date(0) } });
                expect((await app.inject({ method: "GET", url: latestUrl, headers: grantHeaders })).statusCode).toBe(404);
                await db.publicSessionShare.update({ where: { id: stored.id }, data: { expiresAt: stored.expiresAt } });
                const removed = await app.inject({ method: "DELETE", url: `/v1/public-shares/${stored.id}`, headers });
                expect(removed.statusCode).toBe(200);
                expect((await app.inject({ method: "GET", url: latestUrl, headers: grantHeaders })).statusCode).toBe(404);
            }
        });
    });

    it("enforces the configured shared public visitor rate limit and recovers the same published Session", async () => {
        const previous = { ...process.env };
        const windowMs = 60_000;
        process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_CHECKER = "fixed_window";
        process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_MAX_REQUESTS = "1";
        process.env.HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_WINDOW_MS = String(windowMs);
        try {
            const owner = await db.account.create({ data: { encryptionMode: "plain" } });
            const session = await db.session.create({ data: {
                accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadataLayoutVersion: 1,
                metadata: '{"v":1}', ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: {} })),
                seq: 2, currentStorageState: 'snapshot_complete', materializationPublicationId: crypto.randomUUID(),
                materializedThroughSourceAt: 1n, publishedThroughServerSeq: 1,
            } });
            await db.sessionMessage.createMany({ data: [
                { sessionId: session.id, seq: 1, content: { t: 'plain', v: { text: 'Published' } } },
                { sessionId: session.id, seq: 2, content: { t: 'plain', v: { text: 'Unpublished' } } },
            ] });
            await withAuthenticatedTestApp(publicShareRoutes, async app => {
                const lookupId = crypto.randomUUID();
                const created = await app.inject({ method: "POST", url: "/v1/public-shares", headers: { "x-test-user-id": owner.id },
                    payload: { subject: { kind: "session", id: session.id }, lookupId, keyDerivation: "fragment_v1" } });
                expect(created.statusCode, created.body).toBe(200);
                const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
                const headers = { host: new URL(viewerOrigin).host };
                const url = `/v1/public-shares/${lookupId}/content`;
                const read = () => app.inject({ method: 'GET', url, headers });
                const published = { subject: { kind: 'session', id: session.id }, content: { messages: [{ seq: 1,
                    content: { t: 'plain', v: { text: 'Published' } } }] } };
                const now = Date.now();
                const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
                try {
                    const wrongOrigin = await app.inject({ method: 'GET', url, headers: { host: 'home.example.test' } });
                    expect(wrongOrigin.statusCode).toBe(404);
                    expect(wrongOrigin.json()).toEqual({ error: 'public_share_unavailable' });
                    const first = await read();
                    expect(first.statusCode, first.body).toBe(200);
                    expect(first.json()).toMatchObject(published);
                    expect(first.json().content.messages).toHaveLength(1);
                    const limited = await read();
                    expect(limited.statusCode, limited.body).toBe(429);
                    expect(limited.json()).toEqual({ error: 'public_share_unavailable' });
                    expect((await app.inject({ method: "GET", url: `/s/${lookupId}`, headers })).statusCode).toBe(200);
                    expect((await app.inject({ method: "GET", url: `/s/${lookupId}/viewer.js`, headers })).statusCode).toBe(200);
                    expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: publicShare.id } })).useCount).toBe(1);

                    clock.mockReturnValue(now + windowMs);
                    const recovered = await read();
                    expect(recovered.statusCode, recovered.body).toBe(200);
                    expect(recovered.json()).toMatchObject(published);
                    expect(recovered.json().content.messages).toHaveLength(1);
                    expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: publicShare.id } })).useCount).toBe(2);
                } finally {
                    clock.mockRestore();
                }
            });
        } finally {
            for (const name of ["HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_CHECKER", "HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_MAX_REQUESTS", "HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_WINDOW_MS"]) {
                if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name];
            }
        }
    });


    it("upgrades predecessor layout-zero E2EE metadata while preserving the provenance-pinned legacy token and DEK envelope", async () => {
        // Preview asset358465308/source86d1385864dd528b864a8ba72e4c3201f67aece3.
        // ../0.2 publicShareEncryption.ts: Happy Public Share/v1 SecretBox
        // payload {v:0,keyB64}; this retained vector is not a fragment envelope.
        const token = "released-preview-public-share-vector";
        const envelope = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHMJ6ZwXvlgV+Ew6Jtlspr/Sg/SEHyrn8lcqu7Euram/O2gprQ7e4Fe1w3nB1i3RVUrT1cj9PUi4jF5+isG5G/WnzMt54qn3pC0aKPXk8e2w==";
        const key = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
        const machineKey = new Uint8Array(32).fill(19);
        const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
        const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: "e2ee", material: { type: "dataKey", machineKey }, dataKeyPublicKey: contentPublicKey });
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(contentPublicKey), encryptionMode: "e2ee" } });
        const metadata = { path: "/encrypted/owner/private", host: "owner-host", name: "Retained encrypted session" };
        const encryptPayload = async (value: unknown) => privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0(value, key)));
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "e2ee", metadata: await encryptPayload(metadata) } });
        const share = await db.publicSessionShare.create({ data: { sessionId: session.id, createdByUserId: owner.id, tokenHash: createHash("sha256").update(token).digest(), encryptedDataKey: privacyKit.decodeBase64(envelope) } });
        await withAuthenticatedTestApp(app => { publicShareRoutes(app); registerSessionListingRoutes(app); registerSessionPatchRoute(app); }, async app => {
            const headers = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
            const blocked = await app.inject({ method: "GET", url: `/v1/public-share/${token}`, headers });
            expect(blocked.statusCode, blocked.body).toBe(409);
            expect(blocked.json()).toMatchObject({ code: "metadata_privacy_upgrade_required" });
            expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: share.id } })).useCount).toBe(0);
            expect(await db.publicShareAccessLog.count({ where: { publicShareId: share.id } })).toBe(0);
            await updateSessionMetadataTupleWithRetry({
                initialSnapshot: { mode: "legacy_owner", metadataLayoutVersion: 0, metadataVersion: session.metadataVersion,
                    metadataCiphertext: session.metadata, ownerMetadata: null, agentStateVersion: session.agentStateVersion,
                    agentStateCiphertext: null, value: { metadata, agentState: null } },
                mutation: { kind: "ownerMigration" },
                ownerMigrationCurrentness: { expectedAccountEncryptionMode: "e2ee", expectedAccountContentPublicKeyFingerprint: material.contentPublicKeyFingerprint },
                crypto: { encryptPayload, encodeOwnerMetadata: ownerMetadata => sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: material.material, ownerMetadata, randomBytes: length => new Uint8Array(length).fill(7) }) },
                commit: async patch => {
                    const result = await app.inject({ method: "PATCH", url: `/v2/sessions/${session.id}`, headers: { ...headers, "x-test-user-id": owner.id }, payload: patch });
                    expect(result.statusCode, result.body).toBe(200);
                    const body = result.json();
                    return { result: "success" as const, metadataVersion: body.sharedMetadata.version, agentStateVersion: body.agentState.version };
                },
                refreshAfterConflict: async () => { throw new Error("Unexpected migration conflict"); },
            });
            const ownerHeaders = { "x-test-user-id": owner.id };
            const settingsReplay = await app.inject({ method: "POST", url: `/v1/sessions/${session.id}/public-share`,
                headers: ownerHeaders, payload: { encryptedDataKey: envelope } });
            expect(settingsReplay.statusCode, settingsReplay.body).toBe(200);
            const replacementEnvelope = sealPublicShareDataKeyV1({ dataKey: key, secret: "new-fragment-secret",
                randomBytes: length => new Uint8Array(length).fill(8) });
            const keyOnlyRotation = await app.inject({ method: "POST", url: `/v1/sessions/${session.id}/public-share`,
                headers: ownerHeaders, payload: { encryptedDataKey: replacementEnvelope } });
            expect(keyOnlyRotation.statusCode, keyOnlyRotation.body).toBe(400);
            expect(keyOnlyRotation.json()).toEqual({ error: "lookupId required" });
            const response = await app.inject({ method: "GET", url: `/v1/public-share/${token}`, headers });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().session.metadataLayoutVersion).toBe(1);
            expect(response.json().encryptedDataKey).toBe(envelope);
            const retainedKey = openPublicShareDataKeyV1({ encryptedDataKey: response.json().encryptedDataKey, secret: token });
            expect(retainedKey).toEqual(key);
            const openedShared = await openSessionDataKeyBundleV0(privacyKit.decodeBase64(response.json().session.metadata), retainedKey!);
            expect(openedShared.status).toBe("authenticated");
            expect(JSON.stringify(openedShared)).not.toContain(metadata.path);
            expect(JSON.stringify(openedShared)).not.toContain(metadata.host);
            const upgraded = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: "e2ee", envelope: JSON.parse(upgraded.ownerMetadata!), material: material.material })).toMatchObject({ ok: true, ownerMetadata: { workspace: { path: metadata.path, host: metadata.host } } });
            expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: share.id } })).tokenHash).toEqual(share.tokenHash);
        });
    });

    it("returns the typed privacy-upgrade state for a retained modern publication without consuming a visit", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: '{"path":"/modern/owner/private"}' } });
        const lookupId = crypto.randomUUID();
        const share = await db.publicSessionShare.create({ data: { sessionId: session.id, createdByUserId: owner.id, tokenHash: createHash("sha256").update(lookupId).digest(), keyDerivation: "fragment_v1", maxUses: 1 } });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const pending = await app.inject({ method: "GET", url: `/v1/public-shares/${lookupId}/content`, headers: { host: new URL(resolveStoredContentPublicShareOrigin(share.id)!).host } });
            expect(pending.statusCode, pending.body).toBe(409);
            expect(pending.json()).toMatchObject({ code: "metadata_privacy_upgrade_required" });
            expect(pending.body).not.toContain("/modern/owner/private");
            expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: share.id } })).useCount).toBe(0);
            expect(await db.publicShareAccessLog.count({ where: { publicShareId: share.id } })).toBe(0);
        });
    });

    it("discovers an archived predecessor public link on the owner's first visit and retains its token through the canonical privacy upgrade", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const metadata = { path: "/owner/private", host: "owner-host", name: "Predecessor session" };
        // ../0.2 388915739e64655b454e0bee8198833a54e6eabc has flat metadata,
        // no ownerMetadata/layout marker and SHA256(path token) publication.
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: JSON.stringify(metadata), archivedAt: new Date() } });
        const token = crypto.randomUUID();
        const share = await db.publicSessionShare.create({ data: { sessionId: session.id, createdByUserId: owner.id, tokenHash: createHash("sha256").update(token).digest() } });
        const unshared = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: JSON.stringify(metadata) } });
        const stranger = await db.account.create({ data: { encryptionMode: "plain" } });
        const direct = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: JSON.stringify(metadata), archivedAt: new Date() } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: direct.id, createdByAccountId: owner.id, accountId: stranger.id } });
        const headers = { "x-test-user-id": owner.id, ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
        await withAuthenticatedTestApp(app => { publicShareRoutes(app); registerSessionListingRoutes(app); registerSessionPatchRoute(app); }, async app => {
            const response = await app.inject({ method: "GET", url: `/v1/public-share/${token}`, headers });
            expect(response.statusCode).toBe(409);
            expect(response.body).not.toContain("/owner/private");
            expect(response.json()).toMatchObject({ code: "metadata_privacy_upgrade_required" });
            expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: share.id } })).useCount).toBe(0);
            const discovery = await app.inject({ method: "GET", url: "/v2/sessions/metadata-upgrades", headers });
            expect(discovery.statusCode, discovery.body).toBe(200);
            expect(discovery.json().sessionIds).toContain(session.id);
            expect(discovery.json().sessionIds).toContain(direct.id);
            expect(Object.keys(discovery.json())).toEqual(["sessionIds"]);
            expect(discovery.json().sessionIds).not.toContain(unshared.id);
            expect((await app.inject({ method: "GET", url: "/v2/sessions/metadata-upgrades", headers: { "x-test-user-id": stranger.id } })).json()).toEqual({ sessionIds: [] });
            expect((await app.inject({ method: "GET", url: "/v2/sessions/metadata-upgrades" })).statusCode).toBe(401);
            expect((await app.inject({ method: "GET", url: "/v2/sessions/metadata-upgrades", headers: { ...headers, "x-test-auth-token-kind": "api_token" } })).statusCode).toBe(403);
            await updateSessionMetadataTupleWithRetry({
                initialSnapshot: { mode: "legacy_owner", metadataLayoutVersion: 0, metadataVersion: session.metadataVersion,
                    metadataCiphertext: session.metadata, ownerMetadata: null, agentStateVersion: session.agentStateVersion,
                    agentStateCiphertext: null, value: { metadata, agentState: null } },
                mutation: { kind: "ownerMigration" },
                ownerMigrationCurrentness: { expectedAccountEncryptionMode: "plain", expectedAccountContentPublicKeyFingerprint: null },
                crypto: { encryptPayload: async value => JSON.stringify(value), encodeOwnerMetadata: createPlainSessionOwnerMetadataEnvelopeV1 },
                commit: async patch => {
                    const result = await app.inject({ method: "PATCH", url: `/v2/sessions/${session.id}`, headers, payload: patch });
                    expect(result.statusCode, result.body).toBe(200);
                    const body = result.json();
                    return { result: "success" as const, metadataVersion: body.sharedMetadata.version, agentStateVersion: body.agentState.version };
                },
                refreshAfterConflict: async () => { throw new Error("Unexpected migration conflict"); },
            });
            const reopened = await app.inject({ method: "GET", url: `/v1/public-share/${token}`, headers });
            expect(reopened.statusCode, reopened.body).toBe(200);
            expect(reopened.json().session.metadataLayoutVersion).toBe(1);
            expect(reopened.body).not.toContain("/owner/private");
            expect((await db.session.findUniqueOrThrow({ where: { id: session.id } })).ownerMetadata).toContain("/owner/private");
            expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: share.id } })).tokenHash).toEqual(share.tokenHash);
            expect((await app.inject({ method: "GET", url: "/v2/sessions/metadata-upgrades", headers })).json().sessionIds).not.toContain(session.id);
        });
    });


    it("rejects retained Session message mode mismatches before public disclosure or use/audit mutation on both read adapters", async () => {
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const key = new Uint8Array(32).fill(9);
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "e2ee", metadata: privacyKit.encodeBase64(new Uint8Array(await sealSessionDataKeyBundleV0({ v: 1 }, key))), metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify({ t: "encrypted", c: "oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==" }) } });
        await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1, content: { t: "plain", v: { text: "Retained inconsistent plaintext" } } } });
        const lookupId = crypto.randomUUID();
        const encryptedDataKey = sealPublicShareDataKeyV1({ dataKey: key, secret: "local-fragment-secret", randomBytes: size => new Uint8Array(size).fill(5) });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const headers = { "x-test-user-id": owner.id, ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
            const created = await app.inject({ method: "POST", url: "/v1/public-shares", headers, payload: { subject: { kind: "session", id: session.id }, lookupId, encryptedDataKey, keyDerivation: "fragment_v1" } });
            expect(created.statusCode, created.body).toBe(200);
            const response = await app.inject({ method: "GET", url: `/v1/public-shares/${lookupId}/content`, headers: { host: new URL(created.json().viewerOrigin).host } });
            expect(response.statusCode, response.body).toBe(404);
            expect(response.body).not.toContain("Retained inconsistent plaintext");
            const shareId = created.json().publicShare.id;
            expect((await db.publicSessionShare.findUniqueOrThrow({ where: { id: shareId } })).useCount).toBe(0);
            expect(await db.publicShareAccessLog.count({ where: { publicShareId: shareId } })).toBe(0);
            // Same retained row through the historical route shape must share
            // the canonical projection guard, rather than becoming a bypass.
            await db.publicSessionShare.update({ where: { id: shareId }, data: { keyDerivation: "legacy_token_v1" } });
            const legacy = await app.inject({ method: "GET", url: `/v1/public-share/${lookupId}/messages`, headers });
            expect(legacy.statusCode, legacy.body).toBe(404);
            expect(legacy.body).not.toContain("Retained inconsistent plaintext");
        });
    });


    it("treats derivation transitions as rotations for the canonical primary-Team policy even when lookup hashes are unchanged", async () => {
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const team = await db.team.create({ data: { name: "No external rotations", externalSharingPolicy: "disabled" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "owner" } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), primaryTeamId: team.id, encryptionMode: "plain", metadata: '{"v":1}', metadataLayoutVersion: 1,
            ownerMetadata: JSON.stringify({ t: "encrypted", c: "oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==" }) } });
        const lookupId = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + 60_000);
        const share = await db.publicSessionShare.create({ data: { sessionId: session.id, createdByUserId: owner.id, tokenHash: createHash("sha256").update(lookupId).digest(), keyDerivation: "legacy_token_v1", maxUses: 3, useCount: 1, expiresAt } });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const url = `/v1/sessions/${session.id}/public-share`;
            const headers = { "x-test-user-id": owner.id, ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
            const unchanged = await app.inject({ method: "POST", url, headers, payload: { maxUses: 3 } });
            expect(unchanged.statusCode, unchanged.body).toBe(200);
            expect(projectSessionPublicLinkActionResultV1(unchanged.json())).toMatchObject({ expiresAt: expiresAt.getTime() });
            const extension = await app.inject({ method: "POST", url, headers, payload: { maxUses: 3, expiresAt: null } });
            expect(extension.statusCode, extension.body).toBe(403);
            expect(extension.json()).toEqual({ error: "session_access_external_sharing_disabled" });
            const response = await app.inject({ method: "POST", url, headers,
                payload: { lookupId, keyDerivation: "fragment_v1", maxUses: 3, expiresAt: expiresAt.getTime() } });
            expect(response.statusCode, response.body).toBe(403);
            expect(response.json()).toEqual({ error: "session_access_external_sharing_disabled" });
            expect(await db.publicSessionShare.findUniqueOrThrow({ where: { id: share.id } })).toMatchObject({ keyDerivation: "legacy_token_v1", useCount: 1 });
        });
    });

});
