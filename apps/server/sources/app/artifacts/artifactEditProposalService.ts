import * as privacyKit from 'privacy-kit';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { CanvasEditAcceptTransportInputV1, DocEditAcceptTransportInputV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { prepareDocEditV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import { artifactSupportsProseCollaborationV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactBodyEnvelopeV1Schema, createArtifactBodyEnvelopeV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { DiscussionCanvasEditProposalContentV1Schema, DiscussionDocEditProposalContentV1Schema } from '@happier-dev/protocol/discussions/content';
import { DocEditProposalDispositionV1Schema, type DocEditProposalDispositionV1 } from '@happier-dev/protocol/discussions/models';
import { DiscussionMessageRefV1Schema, type DiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { acquireDiscussionMutationAccountsInTx, resolveDiscussionAudienceInTx, resolveDiscussionContextInTx } from '@/app/discussions/access';
import { discoverArtifactEditProposalSourceInTx, readArtifactEditProposalInTx, setDocEditProposalDispositionInTx, type StoredArtifactEditProposal, type StoredDocEditProposal } from '@/app/discussions/docEditProposals';
import type { DiscussionFailureCode } from '@/app/discussions/serviceTypes';
import { inReadSnapshot, inTx, TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { discardAfterRefusal } from '@/storage/privateFiles/accountPrivateFileCustody';
import { acquireArtifactPublicationLocksInTx, projectPlainArtifactContent, readArtifactForCallerInTx, resolveArtifactAccessInTx, type ArtifactForCaller } from './artifactAccessService';
import { captureArtifactOrphanBlobsInTx, cleanupArtifactOrphanBlobsAfterCommit, cleanupRejectedArtifactBlobUploads, discardArtifactBlobCandidate,
    prepareArtifactBlobWrite, type ArtifactBlobWriteInput, type PreparedArtifactBlobWrite } from './artifactBlobService';
import { updateArtifactTx, type UpdateArtifactResult } from './artifactWriteService';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

type SettledDisposition = Exclude<DocEditProposalDispositionV1, { state: 'open' }>;
type ProposalActor = Readonly<{
    actorAccountId: string;
    authentication: SessionAccessAuthentication;
    proposalRef: DiscussionMessageRefV1;
}>;

type ProposalFailure = Readonly<{ ok: false; error: DiscussionFailureCode
    | 'doc_edit_proposal_present_person_required' | 'doc_edit_proposal_invalid'
    | 'doc_edit_proposal_edit_access_required' | 'doc_edit_proposal_prose_required'
    | 'doc_edit_proposal_disposition_unavailable'
    | 'doc_edit_proposal_preparation_required'
    | 'artifact_not_found' | 'artifact_content_unavailable' | 'version-mismatch' }>;
type PreparedArtifactEditProposalDecision = Readonly<{
    ok: true;
    artifactId: string;
    expectedRevision: ArtifactRevisionV1;
    body: Readonly<{ bytes: Uint8Array; expectedVersion: number }>;
    acceptedRange?: ReturnType<typeof prepareDocEditV1>['acceptedRange'];
}>;
export type ArtifactEditProposalDecisionResult = Readonly<{
    ok: true; disposition: SettledDisposition;
}> & (Readonly<{ artifactUpdate: Extract<UpdateArtifactResult, { ok: true }>; artifactId: string }>
    | Readonly<{ artifactUpdate?: undefined; artifactId?: undefined }>)
    | ProposalFailure | Extract<UpdateArtifactResult, { ok: false }>;

function admitPresentPerson(input: Pick<ProposalActor, 'authentication'>): ProposalFailure | null {
    return input.authentication.authority === 'present_user' && !input.authentication.sessionRuntimePrincipal
        && !input.authentication.contentDisclosureSessionId && !input.authentication.apiTokenGrant
        ? null : { ok: false, error: 'doc_edit_proposal_present_person_required' };
}

function parsePlainCandidate(input: ProposalActor, stored: StoredDocEditProposal, artifact: ArtifactForCaller) {
    const { message, source } = stored;
    if (message.id !== input.proposalRef.messageId || message.discussionId !== input.proposalRef.discussion.discussionId
        || message.content.t !== 'plain') return { ok: false, error: 'doc_edit_proposal_invalid' } as const;
    const parsed = createStoredReadSchema(DiscussionDocEditProposalContentV1Schema).safeParse(message.content.v);
    if (!parsed.success || parsed.data.proposal.target.ref.artifactId !== source.ref.artifactId
        || artifact.id !== source.ref.artifactId) return { ok: false, error: 'doc_edit_proposal_invalid' } as const;
    return { ok: true, proposal: parsed.data.proposal, artifact } as const;
}

/** Shared decision admission for execution and source-owned private attention, never inferred by Inbox. */
export async function admitArtifactEditProposalDecisionInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; authentication: SessionAccessAuthentication; discussionId: string;
}>, source: StoredArtifactEditProposal['source']) {
    const denied = admitPresentPerson(input);
    if (denied) return denied;
    const context = await resolveDiscussionContextInTx(tx, { accountId: input.actorAccountId,
        authentication: input.authentication, discussionId: input.discussionId });
    if (!context?.keyReadiness) return { ok: false, error: 'discussion_not_found' } as const;
    const read = await readArtifactForCallerInTx(tx, { actorAccountId: input.actorAccountId,
        authentication: input.authentication, artifactId: source.ref.artifactId });
    if (!read.ok) return read;
    if (!hasResourceAccessLevelV1(read.artifact.access, 'edit')) return { ok: false, error: 'doc_edit_proposal_edit_access_required' } as const;
    if (source.kind === 'canvas' && read.artifact.kindHint !== DESIGN_WORK_ARTIFACT_KIND_V1) {
        return { ok: false, error: 'doc_edit_proposal_invalid' } as const;
    }
    return read;
}

function prepareCanvasCandidate(stored: StoredArtifactEditProposal, input: ProposalActor & Omit<CanvasEditAcceptTransportInputV1, 'proposalRef'>):
PreparedArtifactEditProposalDecision | ProposalFailure {
    const { message, source } = stored;
    const { preparation, expectedRevision } = input;
    if (!preparation) return { ok: false, error: 'doc_edit_proposal_preparation_required' };
    const { ref, revision } = preparation.canvas;
    if (ref.artifactId !== source.ref.artifactId || ref.serverId !== input.proposalRef.discussion.serverId
        || revision.headerVersion !== expectedRevision.headerVersion || revision.bodyVersion !== expectedRevision.bodyVersion) {
        return { ok: false, error: 'doc_edit_proposal_invalid' };
    }
    if (message.content.t === 'plain') {
        const content = createStoredReadSchema(DiscussionCanvasEditProposalContentV1Schema).safeParse(message.content.v);
        if (!content.success || content.data.proposal.target.ref.artifactId !== source.ref.artifactId) {
            return { ok: false, error: 'doc_edit_proposal_invalid' };
        }
        const base = content.data.proposal.target.baseRevision;
        if (base.bodyVersion !== revision.bodyVersion) return { ok: false, error: 'version-mismatch' };
    } else if (message.replyTarget?.kind === 'canvas_node' && source.revision.bodyVersion !== revision.bodyVersion) {
        return { ok: false, error: 'version-mismatch' };
    }
    try {
        return { ok: true, artifactId: ref.artifactId, expectedRevision,
            body: { bytes: privacyKit.decodeBase64(preparation.body), expectedVersion: revision.bodyVersion } };
    } catch { return { ok: false, error: 'doc_edit_proposal_invalid' }; }
}

function prepareHostCandidate(stored: StoredDocEditProposal, input: ProposalActor & Readonly<{
    expectedRevision: ArtifactRevisionV1; preparation?: DocEditAcceptTransportInputV1['preparation'];
}>): PreparedArtifactEditProposalDecision | ProposalFailure {
    const preparation = input.preparation;
    if (!preparation) return { ok: false, error: 'doc_edit_proposal_preparation_required' };
    if (preparation.doc.ref.artifactId !== stored.source.ref.artifactId
        || preparation.doc.ref.serverId !== input.proposalRef.discussion.serverId
        || preparation.doc.revision.headerVersion !== input.expectedRevision.headerVersion
        || preparation.doc.revision.bodyVersion !== input.expectedRevision.bodyVersion) {
        return { ok: false, error: 'doc_edit_proposal_invalid' };
    }
    try {
        return { ok: true, artifactId: stored.source.ref.artifactId, expectedRevision: input.expectedRevision,
            body: { bytes: privacyKit.decodeBase64(preparation.body), expectedVersion: input.expectedRevision.bodyVersion } };
    } catch { return { ok: false, error: 'doc_edit_proposal_invalid' }; }
}

function plainPreparationMatches(prepared: PreparedArtifactEditProposalDecision, preparation: NonNullable<DocEditAcceptTransportInputV1['preparation']>): boolean {
    const body = ArtifactBodyEnvelopeV1Schema.safeParse(decodePlainArtifactStoredContent(preparation.body));
    const expected = ArtifactBodyEnvelopeV1Schema.parse(decodePlainArtifactStoredContent(privacyKit.encodeBase64(new Uint8Array(prepared.body.bytes))));
    return preparation.doc.ref.artifactId === prepared.artifactId
        && preparation.doc.revision.headerVersion === prepared.expectedRevision.headerVersion
        && preparation.doc.revision.bodyVersion === prepared.expectedRevision.bodyVersion
        && body.success && body.data.body === expected.body;
}

function prepareCandidate(candidate: Extract<ReturnType<typeof parsePlainCandidate>, { ok: true }>, expectedRevision: ArtifactRevisionV1, accountId: string): PreparedArtifactEditProposalDecision | ProposalFailure {
    const resource = projectPlainArtifactContent(candidate.artifact);
    if (!resource || !artifactSupportsProseCollaborationV1(resource) || typeof resource.body !== 'string') {
        return { ok: false, error: 'doc_edit_proposal_prose_required' };
    }
    // The passage may have moved in a later version; the edit is made from, and saved over, the version being read here.
    if (expectedRevision.headerVersion !== candidate.artifact.headerVersion
        || expectedRevision.bodyVersion !== candidate.artifact.bodyVersion) return { ok: false, error: 'version-mismatch' };
    try {
        const { body, acceptedRange } = prepareDocEditV1({ proposal: candidate.proposal, ref: candidate.proposal.target.ref,
            revision: { headerVersion: candidate.artifact.headerVersion, bodyVersion: candidate.artifact.bodyVersion }, source: resource.body });
        return { ok: true, artifactId: candidate.artifact.id, expectedRevision, acceptedRange,
            body: { bytes: privacyKit.decodeBase64(encodePlainArtifactStoredContent(createArtifactBodyEnvelopeV1(
                body, candidate.artifact.owner, { kind: 'person', accountId }))), expectedVersion: expectedRevision.bodyVersion } };
    } catch (error) {
        return { ok: false, error: error instanceof Error && error.message === 'version_mismatch' ? 'version-mismatch' : 'doc_edit_proposal_invalid' };
    }
}

/** Throwing after a lost disposition precondition forces the caller's containing inTx to roll back the body write. */
export class ArtifactEditProposalAtomicityError extends Error {
    constructor() { super('Proposal disposition did not settle in the Artifact transaction'); this.name = 'ArtifactEditProposalAtomicityError'; }
}

export type ArtifactEditProposalDecisionInput = ProposalActor & (
    (Readonly<{ kind?: 'doc'; decision: 'accept' }> & Omit<DocEditAcceptTransportInputV1, 'proposalRef'>)
    | (Readonly<{ kind: 'canvas'; decision: 'accept'; blob?: ArtifactBlobWriteInput }> & Omit<CanvasEditAcceptTransportInputV1, 'proposalRef'>)
    | Readonly<{ decision: 'decline'; kind?: 'doc' | 'canvas' }>
);

/** The canonical public service owns transaction recovery; nested domain callers reuse the same inTx variant. */
export async function decideArtifactEditProposal(input: ArtifactEditProposalDecisionInput): Promise<ArtifactEditProposalDecisionResult> {
    const denied = admitPresentPerson(input);
    if (denied) return denied;
    if (input.kind !== 'canvas' || input.decision !== 'accept' || !input.blob) {
        return inTx(tx => decideArtifactEditProposalInTx(tx, input), { transactionClass: 'artifact-doc-proposal-decision' });
    }
    if (!input.preparation) return { ok: false, error: 'doc_edit_proposal_preparation_required' };
    const { ref } = input.preparation.canvas;
    const access = await inReadSnapshot(tx => resolveArtifactAccessInTx(tx, { actorAccountId: input.actorAccountId,
        authentication: input.authentication, artifactId: ref.artifactId }));
    if (!access || !hasResourceAccessLevelV1(access.level, 'edit')) return { ok: false, error: 'doc_edit_proposal_edit_access_required' };
    const accountId = access.ownerAccountId ?? input.actorAccountId;
    let preparedBlob: PreparedArtifactBlobWrite | undefined;
    let committed = false;
    try {
        await cleanupRejectedArtifactBlobUploads(accountId);
        preparedBlob = await prepareArtifactBlobWrite({ accountId, owner: access.owner, artifactId: ref.artifactId, blob: input.blob }) ?? undefined;
        if (!preparedBlob) return { ok: false, error: 'doc_edit_proposal_invalid' };
        const { result, obsolete } = await inTx(async tx => {
            const result = await decideArtifactEditProposalInTx(tx, input, preparedBlob);
            return { result, obsolete: result.ok && result.artifactUpdate ? await captureArtifactOrphanBlobsInTx(tx, result.artifactId) : [] };
        }, { transactionClass: 'artifact-canvas-proposal-decision' });
        committed = result.ok && result.artifactUpdate?.didWrite === true;
        await cleanupArtifactOrphanBlobsAfterCommit(ref.artifactId, obsolete);
        return result;
    } finally {
        if (!committed) await discardAfterRefusal(() => discardArtifactBlobCandidate(preparedBlob));
    }
}

/** Person admission, full Artifact CAS and the exact message disposition commit or roll back together. */
export async function decideArtifactEditProposalInTx(tx: Tx, input: ArtifactEditProposalDecisionInput,
    preparedBlob?: PreparedArtifactBlobWrite): Promise<ArtifactEditProposalDecisionResult> {
    const denied = admitPresentPerson(input);
    if (denied) return denied;
    if (!DiscussionMessageRefV1Schema.safeParse(input.proposalRef).success) return { ok: false, error: 'doc_edit_proposal_invalid' };
    const source = await discoverArtifactEditProposalSourceInTx(tx, input.proposalRef);
    if (source) {
        // The Artifact owner selects the strongest quota intent and admits the
        // complete sorted union before either Artifact or proposal row locking.
        await acquireArtifactPublicationLocksInTx(tx, source.ref.artifactId, [input.actorAccountId,
            ...await resolveDiscussionAudienceInTx(tx, input.proposalRef.discussion.discussionId)]);
    } else {
        await acquireDiscussionMutationAccountsInTx(tx, { actorAccountId: input.actorAccountId,
            discussionId: input.proposalRef.discussion.discussionId });
    }
    const stored = await readArtifactEditProposalInTx(tx, input);
    if (!stored.ok) return stored;
    if ((stored.value.source.kind === 'canvas') !== (input.kind === 'canvas')) return { ok: false, error: 'discussion_invalid_reply_target' };
    if (stored.value.source.ref.artifactId !== source?.ref.artifactId) {
        throw new TransactionReplayRequiredError('transaction-account-audience-changed');
    }
    const doc = await admitArtifactEditProposalDecisionInTx(tx, { ...input,
        discussionId: input.proposalRef.discussion.discussionId }, stored.value.source);
    if (!doc.ok) return doc;
    const disposition = DocEditProposalDispositionV1Schema.safeParse(stored.value.message.docEditProposalDispositionV1);
    if (!disposition.success) return { ok: false, error: 'doc_edit_proposal_disposition_unavailable' };
    if (disposition.data.state !== 'open') return { ok: true, disposition: disposition.data };
    let artifactUpdate: Extract<UpdateArtifactResult, { ok: true }> | undefined;
    let next: SettledDisposition;
    const decidedBy = { accountId: input.actorAccountId, atMs: Date.now() };
    if (input.decision === 'accept') {
        let prepared: PreparedArtifactEditProposalDecision | ProposalFailure;
        if (input.kind === 'canvas') {
            prepared = prepareCanvasCandidate(stored.value, input);
        } else if (stored.value.source.kind === 'canvas') {
            return { ok: false, error: 'discussion_invalid_reply_target' };
        } else if (stored.value.message.content.t === 'plain') {
            const candidate = parsePlainCandidate(input, { ...stored.value, source: stored.value.source }, doc.artifact);
            if (!candidate.ok) return candidate;
            if (doc.artifact.encryptionMode === 'plain') {
                prepared = prepareCandidate(candidate, input.expectedRevision, input.actorAccountId);
                if (prepared.ok && input.preparation && (input.preparation.doc.ref.serverId !== input.proposalRef.discussion.serverId
                    || !plainPreparationMatches(prepared, input.preparation))) return { ok: false, error: 'doc_edit_proposal_invalid' };
            } else if (input.expectedRevision.headerVersion !== doc.artifact.headerVersion
                || input.expectedRevision.bodyVersion !== doc.artifact.bodyVersion) return { ok: false, error: 'version-mismatch' };
            else prepared = prepareHostCandidate({ ...stored.value, source: stored.value.source }, input);
        } else prepared = prepareHostCandidate({ ...stored.value, source: stored.value.source }, input);
        if (!prepared.ok) return prepared;
        const updated = await updateArtifactTx(tx, { actorUserId: input.actorAccountId, artifactId: prepared.artifactId,
            expectedRevision: prepared.expectedRevision, body: prepared.body, authentication: input.authentication,
            ...(input.kind === 'canvas' && input.blob ? { blob: input.blob, preparedBlob } : {}) });
        if (!updated.ok) return updated;
        if (!updated.body) throw new ArtifactEditProposalAtomicityError();
        artifactUpdate = updated;
        next = { state: 'accepted', acceptedRevision: { headerVersion: prepared.expectedRevision.headerVersion,
            bodyVersion: updated.body.version },
            ...(prepared.acceptedRange ? { acceptedRange: prepared.acceptedRange } : {}), decidedBy };
    } else next = { state: 'declined', decidedBy };
    if (!await setDocEditProposalDispositionInTx(tx, { proposalRef: input.proposalRef, expectedDisposition: 'open', disposition: next })) {
        throw new ArtifactEditProposalAtomicityError();
    }
    return artifactUpdate ? { ok: true, disposition: next, artifactUpdate, artifactId: doc.artifact.id }
        : { ok: true, disposition: next };
}
