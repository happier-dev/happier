import { BrowserAutomationActionResultV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import type { ApprovalSettledPresentation, OpenApprovalArtifactForSession, OpenApprovalAttentionArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import { presentsSettledResourceProposal } from '@/components/approvals/resourceProposal/readResourceProposalApproval';
import { readBrowserOpenAcceptance } from '@/sync/domains/browser/firstUse/browserFirstUse';
import { readCapabilityEnableApproval } from '@/components/sessions/capabilities/capabilityEnableApprovalModel';
import { readPetImportConfirmationV1 } from '@happier-dev/protocol/pets/importActionV1';
import { readSessionReplyTimeoutFailureDetailsV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readApprovalExecutionFailure } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { presentsApprovalVisualTranscriptOccurrence } from '@/components/approvals/approvalVisualTranscriptOccurrence';
import { readApprovedSavedSkillResult } from '@/components/tools/renderers/system/savedSkillResultModel';
import { readDeclinedApprovalCheckRunId } from '@/components/approvals/ApprovalAutomaticChecks';
import { presentsSettledBrowserToolApproval } from '@/components/sessions/transcript/references/browserActionPhrase';
import { isLeftBehindAtItsCall, isLeftBehindWithoutCall } from '@/components/approvals/approvalLeftBehind';
import { isApprovalResultUndelivered, readApprovalResultDelivery } from '@/components/approvals/approvalResultDelivery';

export const presentsSettledPetImportApproval: ApprovalSettledPresentation =
    (approval) => readPetImportConfirmationV1(approval)?.outcome?.kind === 'added';

/** A host result without a tool origin carries the approval's exact Artifact id. */
export const presentsDeliveredApprovalReceipt: ApprovalSettledPresentation =
    (approval) => presentsSettledPetImportApproval(approval)
        // An Agent that names no call still leaves its proposal's receipt or declined line, with the way back.
        || presentsSettledResourceProposal(approval)
        || (approval.status === 'failed' && presentsSettledBrowserToolApproval(approval));

/**
 * Approval bodies that keep rendering in the transcript after a decision (plan 60 AGW-8: a resource
 * proposal's receipt or declined line). Each entry is contributed by its body owner; module-stable so
 * the transcript projection keeps its selector identity.
 */
export const TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS: readonly ApprovalSettledPresentation[] = [
    // The Ask card is the visual's one transcript occurrence after replay; keep its live Artifact outcome here.
    presentsApprovalVisualTranscriptOccurrence,
    (approval) => readApprovedSavedSkillResult(approval) !== null,
    presentsSettledResourceProposal,
    // A successful pet import settles here with Undo. Refusals stay with composer attention.
    presentsSettledPetImportApproval,
    // An Agent's enable request settles into its one line with Undo (P8 U8.5).
    (approval) => readCapabilityEnableApproval(approval) !== null,
    // An approved Browser open stays while its operation is still preparing, connecting or failed.
    (approval) => readBrowserOpenAcceptance(approval) !== null,
    presentsSettledBrowserToolApproval,
    // The Session's delivered refusal links to the recorded failed check.
    (approval) => readDeclinedApprovalCheckRunId(approval) !== null,
    // A declined request keeps its review at its originating call; failures retain their attention owner.
    (approval) => (approval.status === 'rejected' || approval.status === 'canceled')
        && approval.origin?.kind === 'transcript_tool_call',
    // An app-approved call whose result did not reach its Session keeps its receipt at the call: held, not sent, or unsure.
    (approval) => approval.origin?.kind === 'transcript_tool_call' && isApprovalResultUndelivered(readApprovalResultDelivery(approval)),
    // What the App that answered left undone keeps its next step at the call.
    isLeftBehindAtItsCall,
];

/** Settled requests that remain actionable attention above the composer instead of moving rows. */
export const COMPOSER_SETTLED_APPROVAL_PRESENTATIONS: readonly ApprovalSettledPresentation[] = [
    (approval) => {
        const failure = readApprovalExecutionFailure(approval);
        // A message whose answer took too long arrived: it stands in its Session, where the answer comes too.
        return failure !== null && readSessionReplyTimeoutFailureDetailsV1(failure) === undefined;
    },
    isLeftBehindWithoutCall,
];

/** Both projections are scoped to this Session. Only retire failures retained in its transcript. */
export function selectComposerApprovalAttention(
    attention: readonly OpenApprovalAttentionArtifactForSession[],
    transcript: readonly OpenApprovalArtifactForSession[],
): readonly OpenApprovalAttentionArtifactForSession[] {
    if (!attention.some(({ approval }) => approval.status === 'failed')) return attention;
    const retained = new Set<string>();
    const latestSuccess = new Map<string, number>();
    for (const { artifact, approval } of transcript) {
        if (!presentsSettledBrowserToolApproval(approval)) continue;
        if (approval.status === 'failed') retained.add(artifact.id);
        // An approved click can still be interrupted or waiting for the page.
        if (approval.status !== 'executed' || !approval.execution?.ok
            || (approval.v === 2 && approval.execution.effectAttempted === false)
            || BrowserAutomationActionResultV1Schema.safeParse(approval.execution.result).data?.status !== 'succeeded') continue;
        latestSuccess.set(approval.actionId, Math.max(latestSuccess.get(approval.actionId) ?? -Infinity, approval.createdAtMs));
    }
    if (!latestSuccess.size) return attention;
    return attention.filter(({ artifact, approval }) => 'kind' in approval || !retained.has(artifact.id)
        || (latestSuccess.get(approval.actionId) ?? -Infinity) <= approval.createdAtMs);
}
