import { executeCanvasEditDecisionV1 } from '@happier-dev/protocol/actions';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1, type CanvasEditDecisionInputV1,
    type PrepareCanvasEditCandidateV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { artifactSavedByFromActionContextV1, createArtifactBodyEnvelopeV1, type ArtifactBlobReferenceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { randomUUID } from '@/platform/randomUUID';
import { uploadArtifactContent } from '@/sync/api/artifacts/apiArtifacts';
import { executeDiscussionActionInAccountContext, readHomeCollaborationAvailability } from '@/sync/api/discussions/discussionActions';
import { hashArtifactBinaryContent, sealArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import type { LazyActionAccountContext } from './actionAccountContext';

const refuse = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode });

/** Use the verified person's captured Home, credentials, and exact Artifact key for settlement. */
export async function decideUiCanvasProposal(account: LazyActionAccountContext, context: ActionExecutorContext,
    input: CanvasEditDecisionInputV1, prepare: PrepareCanvasEditCandidateV1) {
    const { signal } = context;
    const current = () => { account.assertCurrent(); signal?.throwIfAborted(); };
    const send = async (sendRequest: () => Promise<Response>) => {
        current();
        let response: Response;
        try { response = await sendRequest(); }
        catch { current(); return refuse('outcome_unknown'); }
        const payload: unknown = await response.json().catch(() => null);
        if (response.ok) return payload;
        return refuse(payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
            ? payload.error : 'action_failed');
    };
    const decide = (path: string, value: unknown) => send(() => account.request(path, {
        method: 'POST', signal, headers: { Authorization: `Bearer ${account.credentials.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(value),
    }, { includeAuth: false, retry: 'none' }));

    const decisionContext = { ...context, runtimeAccountId: account.accountId, serverId: account.serverId, serverIdentityId: account.serverIdentityId };
    return await executeCanvasEditDecisionV1(input, decisionContext, {
        readDiscussion: async args => executeDiscussionActionInAccountContext(account, await readHomeCollaborationAvailability(account.serverId), args),
        decline: request => decide(CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1.decline, request),
        accept: async (request, proposal) => {
            if (!proposal) return decide(CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1.accept, request);
            const { artifactId } = proposal.target.ref;
            const artifact = await account.readArtifactPublicLinkResource(artifactId, signal, { prepareRecipientKeys: false });
            current();
            if (!artifact) return refuse('not_found');
            if (!artifact.revision || artifact.body == null || (artifact.encryptionMode === 'e2ee' && !artifact.dataKey)) return refuse('content_unavailable');
            if (artifact.revision.headerVersion !== request.expectedRevision.headerVersion || artifact.revision.bodyVersion !== request.expectedRevision.bodyVersion)
                return refuse('version_mismatch');
            const bytes = typeof artifact.body === 'string' ? undefined : await account.readArtifactBinary(artifactId, artifact.body, signal);
            current();
            const candidate = prepare(proposal, { header: artifact.header, body: artifact.body, revision: artifact.revision }, bytes);
            const encryption = artifact.dataKey ? new ArtifactEncryption(artifact.dataKey) : null;
            const savedBy = artifactSavedByFromActionContextV1(decisionContext);
            const encode = (body: string | ArtifactBlobReferenceV1) => {
                const envelope = createArtifactBodyEnvelopeV1(body, artifact.owner, savedBy);
                return encryption ? encryption.encryptBody(envelope) : encodePlainArtifactStoredContent(envelope);
            };
            const canvas = { ref: { serverId: request.proposalRef.discussion.serverId, artifactId }, revision: request.expectedRevision };
            if (typeof candidate === 'string') {
                const preparation = { canvas, body: await encode(candidate) };
                return decide(CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1.accept, { ...request, preparation });
            }
            const blobId = randomUUID();
            const reference = { blobId, mime: candidate.mime, sizeBytes: candidate.bytes.byteLength, sha256: hashArtifactBinaryContent(candidate.bytes) };
            const preparation = { canvas, body: await encode(reference) };
            const content = await sealArtifactBinaryContent(candidate.bytes, artifact.encryptionMode, encryption);
            return send(() => uploadArtifactContent(account.credentials, { ...request, kind: 'canvas-proposal-accept', artifactId, blobId, preparation },
                content, { request: account.request, signal }));
        },
    });
}
