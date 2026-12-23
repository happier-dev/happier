import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { decodeBase64 } from 'privacy-kit';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { deriveWorkflowCanvasDiscussionLocalIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { projectWorkflowDiscussionProducerV1 } from '@happier-dev/protocol/workflows/workflowDiscussionPublicationV1';
import { deriveCanvasCommentDiscussionCreationLocalIdV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { DiscussionCreateResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedPluginInstallationPublisherHeader, createTrustedMachineInstallation } from '@/testkit/pluginInstallationPublisherTestkit';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { db } from '@/storage/db';
import { registerWorkflowRunStorageRoutes } from './registerWorkflowRunStorageRoutes';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'workflow-canvas-create-', initEncrypt: true }); }, 180_000);
afterAll(async () => { await harness?.close(); });

// Storage-owner fixture only. The joined Design test must produce these accepted rows through the real Workflow.
it('creates once through signed requester storage on a foreign Machine and refuses another requester', async () => {
    const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
    const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
    const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
    const machineId = randomUUID();
    const installationId = randomUUID();
    const keyPair = tweetnacl.sign.keyPair();
    await createTrustedMachineInstallation({ accountId: custodian.id, machineId, installationId, keyPair });
    const artifact = await createArtifact({ actorUserId: requester.id, artifactId: randomUUID(),
        header: decodeBase64(encodePlainArtifactStoredContent({ title: 'Canvas', kind: 'design_work.v1' })),
        body: decodeBase64(encodePlainArtifactStoredContent({ v: 1 })),
        dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
    if (!artifact.ok) throw new Error(artifact.error);
    const canvas = { ref: { serverId: 'test-home', artifactId: artifact.artifact.id },
        revision: { headerVersion: artifact.artifact.headerVersion, bodyVersion: artifact.artifact.bodyVersion } };
    const run = await db.automationRun.create({ data: { accountId: requester.id, linkedAccountId: requester.id, originKind: 'direct', causeKind: null,
        scheduledAt: new Date(), dueAt: new Date(), claimedByMachineId: machineId,
        workflowAcceptedSnapshotEnvelope: '{}', workflowCustodyState: 'pending',
        assignments: { create: { machineId, admittedMachineInstallationId: installationId, admittedMachineRole: 'member' } } } });
    const accepted = await db.workflowRunInvocation.create({ data: { runId: run.id, sequence: 1n,
        memberOrdinal: 0n, lifecycle: 'completed', contentEnvelope: '{}' } });
    const saved = await db.workflowRunInvocation.create({ data: { runId: run.id, sequence: 2n,
        memberOrdinal: 1n, lifecycle: 'completed', contentEnvelope: '{}' } });
    const result = { runId: run.id, invocationRecordId: accepted.id, invocationAttempt: '0' };
    const save = { runId: run.id, invocationRecordId: saved.id, invocationAttempt: '0' };
    const producer = projectWorkflowDiscussionProducerV1({ ...result, blockKind: 'action', lifecycle: 'completed',
        execution: { kind: 'action', actionId: 'machines.list' }, result: { checked: true } });
    if (!producer) throw new Error('fixture_producer_missing');
    const makePayload = (ordinal: number[]) => {
        const source = { result: { ...result }, save: { ...save }, ordinal };
        const localId = deriveWorkflowCanvasDiscussionLocalIdV1(source);
        return { operation: 'discussion.canvas.create', publisherMachineId: machineId, runId: run.id,
            source, producer: { ...producer },
            request: { creationLocalId: deriveCanvasCommentDiscussionCreationLocalIdV1({ ref: canvas.ref, localId }), anchor: { kind: 'canvas', canvas },
                titleContent: { t: 'plain', v: { v: 1, title: 'Design comments' } },
                firstMessage: { localId, mentionedAccountIds: [], replyTarget: { kind: 'canvas_node', canvas },
                    content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Increase visual hierarchy' }] } } } } };
    };
    await withAuthenticatedTestApp(app => registerWorkflowRunStorageRoutes(app), async app => {
        const control = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
            headers: { 'x-test-user-id': requester.id }, payload: { operation: 'get', runId: run.id, projection: 'revision' } });
        expect(control.statusCode, control.body).toBe(200);
        const post = (accountId: string, payload: ReturnType<typeof makePayload>) => app.inject({
            method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
            headers: { 'x-test-user-id': accountId,
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                    keyPair, machineId, installationId, path: WORKFLOW_RUN_STORAGE_HTTP_PATH, body: payload,
                    nonce: randomUUID() }) }, payload });
        const first = await post(requester.id, makePayload([0, 0]));
        expect(first.statusCode, first.body).toBe(200);
        const opened = DiscussionCreateResponseV1Schema.parse(first.json());
        expect(opened.firstMessage.authorAccountId).toBe(requester.id);
        expect(opened.firstMessage.producerV1).toEqual(producer);
        const replay = await post(requester.id, makePayload([0, 0]));
        expect(replay.statusCode, replay.body).toBe(200);
        expect(DiscussionCreateResponseV1Schema.parse(replay.json()).firstMessage.id).toBe(opened.firstMessage.id);
        const distinct = await post(requester.id, makePayload([0, 1]));
        expect(distinct.statusCode, distinct.body).toBe(200);
        expect(DiscussionCreateResponseV1Schema.parse(distinct.json()).firstMessage.id).not.toBe(opened.firstMessage.id);
        const changedIdentity = makePayload([0, 0]);
        changedIdentity.request.creationLocalId = randomUUID();
        const changed = await post(requester.id, changedIdentity);
        expect(changed.statusCode, changed.body).toBe(200);
        expect(DiscussionCreateResponseV1Schema.parse(changed.json()).firstMessage.id).toBe(opened.firstMessage.id);
        const wrongAttempt = makePayload([0, 2]);
        wrongAttempt.source.result.invocationAttempt = '1';
        wrongAttempt.producer.invocationAttempt = '1';
        const stale = await post(requester.id, wrongAttempt);
        expect(stale.json()).toMatchObject({ error: 'discussion_workflow_producer_mismatch' });
        const wrongSave = makePayload([0, 2]);
        wrongSave.source.save.invocationAttempt = '1';
        const unsaved = await post(requester.id, wrongSave);
        expect(unsaved.json()).toMatchObject({ error: 'discussion_workflow_producer_mismatch' });
        const refused = await post(outsider.id, makePayload([0, 2]));
        expect(refused.statusCode).toBe(401);
        expect(await db.discussionMessage.count({ where: { authorAccountId: requester.id } })).toBe(2);
    });
});
