import { randomBytes, randomUUID } from 'node:crypto';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { DiscussionCreateRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { createCredentialedWorkflowActionAdmissionReader } from '../../../../apps/cli/src/daemon/workflows/workflowActionAdmission';
import { createDaemonApprovalExecutionOriginCurrentness } from '../../../../apps/cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
import { onTestFinished } from 'vitest';
import { createDiscussionActionDeps } from '../../../../apps/cli/src/discussions/discussionActionDeps';
import { createWorkflowRunStorageClient } from '../../../../apps/cli/src/daemon/workflows/workflowRunStorageClient';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { WorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowInvocationBindingRowV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

// Load the cold Home module graph during test collection.
const [{ createLightSqliteHarness }, { createAuthenticatedTestApp }, { registerWorkflowRunStorageRoutes },
    { registerDiscussionRoutes }, { artifactsRoutes }, { registerAccountEncryptionRoutes }, { auth }, { db }, { createArtifact, updateArtifact },
    { createTrustedMachineInstallation, createSignedPluginInstallationPublisherHeader }, { default: nacl },
    { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent }] = await Promise.all([
    import('../../../../apps/server/sources/testkit/lightSqliteHarness'),
    import('../../../../apps/server/sources/app/api/testkit/sqliteFastify'),
    import('../../../../apps/server/sources/app/api/routes/automations/registerWorkflowRunStorageRoutes'),
    import('../../../../apps/server/sources/app/api/routes/discussions/registerDiscussionRoutes'),
    import('../../../../apps/server/sources/app/api/routes/artifacts/artifactsRoutes'),
    import('../../../../apps/server/sources/app/api/routes/account/registerAccountEncryptionRoutes'),
    import('../../../../apps/server/sources/app/auth/auth'),
    import('../../../../apps/server/sources/storage/db'),
    import('../../../../apps/server/sources/app/artifacts/artifactWriteService'),
    import('../../../../apps/server/sources/testkit/pluginInstallationPublisherTestkit'),
    import('tweetnacl'),
    import('@happier-dev/protocol/storage/artifactStoredContent'),
]);

// Cold migrations can outlast a test case on a shared worker. Prepare the canonical
// SQLite template before the case timers. Each case still starts its own Home.
const templatePreparation = await createLightSqliteHarness({ tempDirPrefix: 'design-signed-judge-template-' });
await templatePreparation.close();

/** A real SQLite Home. The in-memory coordinator journal supplies the rows it actually produced. */
export async function createSignedJudgeHome(runId: string) {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'design-signed-judge-', initAuth: true, initEncrypt: true });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    onTestFinished(async () => { try { await app.close(); } finally { await harness.close(); } });
    registerWorkflowRunStorageRoutes(app);
    registerDiscussionRoutes(app);
    artifactsRoutes(app);
    registerAccountEncryptionRoutes(app);
    const serverHttpBaseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    const signIn = { none: 'readiness' } as const;
    const [requester, custodian, foreign] = await Promise.all(Array.from({ length: 3 }, () =>
        db.account.create({ data: { encryptionMode: 'plain', publicKey: randomBytes(32).toString('hex') } })));
    const [token, foreignToken] = await Promise.all([requester, foreign].map(account =>
        auth.createToken(account!.id, undefined, { kind: 'account', authority: 'present_user', signIn })));
    const machineId = randomUUID();
    const installationId = randomUUID();
    const keyPair = nacl.sign.keyPair();
    await createTrustedMachineInstallation({ accountId: custodian!.id, machineId, installationId, keyPair });
    const accountId = requester!.id;
    const credentials = { token: token!, encryption: null };
    const encode = (value: unknown) => Buffer.from(encodePlainArtifactStoredContent(value), 'base64');
    const signedWrites: Readonly<Record<string, unknown>>[] = [];
    const createPublisherHeader = ({ path, body }: { path: string; body: unknown }) => {
        if (typeof body === 'object' && body !== null && 'operation' in body && body.operation === 'discussion.canvas.create') {
            signedWrites.push(body as Readonly<Record<string, unknown>>);
        }
        return createSignedPluginInstallationPublisherHeader({ path, body, machineId, installationId, keyPair, nonce: randomUUID() });
    };
    const storage = createWorkflowRunStorageClient({ token: credentials.token, machineId, serverHttpBaseUrl, createPublisherHeader });
    const discussion = createDiscussionActionDeps({ credentials, serverHttpBaseUrl, serverId: 'home', serverIdentityId: 'home',
        createWorkflowPublisherHeader: createPublisherHeader,
        resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: { features: {
            sessions: { enabled: true, conversations: { enabled: true } },
            sharing: { enabled: true, session: { enabled: true } },
        }, capabilities: {} } }) }).discussionAction!;
    const approvals = new Map<string, ApprovalRequest>();
    const approvalDeps: Pick<ActionExecutorDeps, 'approvalsCreate' | 'approvalsGet' | 'approvalsUpdate' | 'isApprovalExecutionOriginCurrent'> = {
        async approvalsCreate({ request }) {
            const artifactId = randomUUID();
            approvals.set(artifactId, ApprovalRequestV2Schema.parse(request));
            return { artifactId };
        },
        async approvalsGet({ artifactId }) { return approvals.get(artifactId) ?? null; },
        async approvalsUpdate({ artifactId, request }) {
            const previous = approvals.get(artifactId);
            if (!previous) throw new Error('Expected the held approval');
            const transition = decideApprovalRequestTransition(previous, request);
            if (!transition.ok) return transition;
            approvals.set(artifactId, ApprovalRequestV2Schema.parse(request));
            return { ok: true };
        },
        isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({
            accountId, machineId, serverId: 'home',
            resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: 'home' }),
            resolveTarget: async ({ target }) => target ?? null,
            isAccountCurrent: async () => (await db.account.findUnique({ where: { id: accountId } })) !== null,
            listAccountApiTokens: async () => ({ tokens: [] }),
            resolveCurrentSessionAgentSpawnPolicyV1: async () => DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
            readWorkflowActionAdmission: createCredentialedWorkflowActionAdmissionReader({ credentials, serverHttpBaseUrl }),
            // No installed credentials or full Machine bootstrap live inside this test's local secret boundary.
            acquireCanvasDiscussionRequester: async requester => requester.accountId === accountId && requester.runId === runId
                ? { credentials, release: async () => {} } : null,
        }),
    };
    const sendSignedWrite = (requesterToken: string, payload: Readonly<Record<string, unknown>>) => app.inject({
        method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH, payload,
        headers: { authorization: `Bearer ${requesterToken}`,
            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                path: WORKFLOW_RUN_STORAGE_HTTP_PATH, body: payload, machineId, installationId, keyPair, nonce: randomUUID(),
            }) },
    });
    const firstSignedWrite = () => {
        const payload = signedWrites[0];
        if (!payload) throw new Error('Expected an actual signed publication');
        return payload;
    };
    return {
        approvalDeps, accountId, custodianAccountId: custodian!.id, machineId, storage, discussion, signedWrites,
        async admit(acceptedSnapshot: WorkflowAcceptedSnapshotV1) {
            const workflowAcceptedSnapshotEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot,
            }));
            await db.automationRun.create({ data: { id: runId, accountId, originKind: 'direct', causeKind: null, state: 'running',
                scheduledAt: new Date(), dueAt: new Date(), claimedByMachineId: machineId, workflowAcceptedSnapshotEnvelope,
                workflowCustodyState: 'pending', assignments: { create: { machineId, admittedMachineInstallationId: installationId, admittedMachineRole: 'member' } } } });
        },
        async retain(rows: readonly WorkflowInvocationBindingRowV1[]) {
            for (const { index, progress } of rows) {
                const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                    mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id,
                        sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress,
                }));
                const revision = { lifecycle: index.lifecycle, contentEnvelope, contentRevision: BigInt(index.contentRevision) };
                await db.workflowRunInvocation.upsert({ where: { id: index.id }, update: revision, create: { ...revision, id: index.id, runId,
                    sequence: BigInt(index.sequence), parentRecordId: index.parentRecordId,
                    memberOrdinal: BigInt(index.memberOrdinal), attempt: BigInt(index.attempt) } });
            }
        },
        async save(artifactId: string, header: unknown, body: unknown) {
            const result = await createArtifact({ actorUserId: accountId, artifactId, header: encode(header), body: encode(body),
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64') });
            if (!result.ok) throw new Error(result.error);
            return { headerVersion: result.artifact.headerVersion, bodyVersion: result.artifact.bodyVersion };
        },
        async update(artifactId: string, revision: Readonly<{ headerVersion: number; bodyVersion: number }>, body: unknown) {
            const result = await updateArtifact({ actorUserId: accountId, artifactId,
                body: { expectedVersion: revision.bodyVersion, bytes: encode(body) } });
            if (!result.ok || !result.body) throw new Error('Expected the committed Design improvement');
            return { headerVersion: revision.headerVersion, bodyVersion: result.body.version };
        },
        refuseForeignWrite() { return sendSignedWrite(foreignToken!, firstSignedWrite()); },
        async retryWithDifferentIds() {
            const payload = firstSignedWrite();
            const request = DiscussionCreateRequestV1Schema.parse(payload.request);
            return sendSignedWrite(token!, { ...payload, request: { ...request, creationLocalId: randomUUID(),
                firstMessage: { ...request.firstMessage, localId: randomUUID() } } });
        },
    };
}
