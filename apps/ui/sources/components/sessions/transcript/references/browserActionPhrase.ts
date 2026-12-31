import type { ToolCall } from '@happier-dev/session-core/messages';
import { resolveToolStatusIndicatorKind } from '@happier-dev/session-core/tools';
import { BrowserAutomationActionResultV1Schema, BrowserAutomationInterruptedResultV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { SecretFillSettlementV1 } from '@happier-dev/protocol/computer/v1';

import { t } from '@/text';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import { readConfidentialFillSettlement, resolveConfidentialFillOutcome } from '@/components/approvals/confidentialSecretApprovalModel';
import { formatApprovalStatusLabel } from '@/components/approvals/approvalStatusLabel';
import { readBrowserOpenAcceptance } from '@/sync/domains/browser/firstUse/browserFirstUse';

import { isRecord, readHappierActionToolResultCandidates } from './happierActionToolResult';
import { isBrowserActionId, type TranscriptBrowserActionReference } from './transcriptBrowserActionReference';

export type BrowserCallOutcome = 'pending' | 'completed' | 'failed' | 'stopped' | 'unknown';

/**
 * A call that created an approval request reads that exact retained receipt. Approval alone is still
 * waiting; only its executed result can finish the call, through the existing tool status owner.
 */
export function readBrowserCallOutcome(tool: ToolCall, approvalRequests?: readonly OpenApprovalArtifactForSession[]): BrowserCallOutcome {
    const status = resolveToolStatusIndicatorKind(tool);
    switch (status) {
        case 'error':
        case 'permission_blocked':
            return 'failed';
        case 'stopped':
        case 'completed':
            // A bare interruption also looks stopped to the generic indicator. Its receipt can say the outcome is unknown.
            if (tool.state !== 'completed') return status;
            for (const candidate of readHappierActionToolResultCandidates(tool.result)) {
                const result = isRecord(candidate) && candidate.ok === true ? candidate.result : candidate;
                if (BrowserAutomationInterruptedResultV1Schema.safeParse(result).success) return 'unknown';
                const automation = BrowserAutomationActionResultV1Schema.safeParse(result);
                if (automation.success) {
                    switch (automation.data.status) {
                        case 'succeeded': return status;
                        case 'interrupted':
                        case 'canceled': return 'stopped';
                        default: return 'failed';
                    }
                }
                if (isRecord(result) && result.status === 'failed') return 'failed';
                const created = readApprovalRequestCreated(candidate);
                if (!created) continue;
                const approval = readCreatedApproval(tool, approvalRequests);
                if (!approval) return 'pending';
                const fill = readConfidentialFillSettlement(approval);
                if (fill) return FILL_OUTCOMES[fill.status];
                if (approval.status === 'rejected' || approval.status === 'canceled' || approval.execution?.ok === false) return 'failed';
                if (approval.status !== 'executed' || approval.execution?.ok !== true || readBrowserOpenAcceptance(approval)) return 'pending';
                return readBrowserCallOutcome({ ...tool, result: approval.execution.result });
            }
            return status;
        default:
            return 'pending';
    }
}

/** The Action executor's answer when the call waits for a person: the bare result or its `{ ok, result }` envelope. */
function readApprovalRequestCreated(candidate: unknown): Record<string, unknown> | null {
    if (!isRecord(candidate)) return null;
    if (candidate.kind === 'approval_request_created') return candidate;
    return isRecord(candidate.result) && candidate.result.kind === 'approval_request_created' ? candidate.result : null;
}

const FILL_OUTCOMES = { filled: 'completed', refused: 'failed', canceled: 'stopped', unknown: 'unknown' } as const satisfies
    Record<SecretFillSettlementV1['status'], BrowserCallOutcome>;

/** The approval request this call's own result names. */
function readCreatedApproval(tool: ToolCall, approvalRequests: readonly OpenApprovalArtifactForSession[] | undefined): ApprovalRequest | undefined {
    for (const candidate of readHappierActionToolResultCandidates(tool.result)) {
        const created = readApprovalRequestCreated(candidate);
        if (created) return approvalRequests?.find((request) => request.artifact.id === created.artifactId)?.approval;
    }
    return undefined;
}

/**
 * What became of a credential entry, in the approval page's own words and never the value. The row's title
 * already names the step, so a request this App cannot read adds no line.
 */
function describeCredentialEntry(tool: ToolCall, approvalRequests: readonly OpenApprovalArtifactForSession[] | undefined): string | null {
    const approval = readCreatedApproval(tool, approvalRequests);
    if (!approval) return readBrowserCallOutcome(tool, approvalRequests) === 'failed' ? formatApprovalStatusLabel('not_entered') : null;
    if (approval.status === 'open') return t('approvals.waitingForYou');
    const fill = readConfidentialFillSettlement(approval);
    if (fill) return resolveConfidentialFillOutcome(fill).title;
    return formatApprovalStatusLabel(approval.status === 'failed' ? 'not_entered' : approval.status);
}

/** The line under a browser call: what happened to it, read from its own result and receipt. */
export function describeBrowserCall(reference: TranscriptBrowserActionReference, tool: ToolCall,
    approvalRequests?: readonly OpenApprovalArtifactForSession[]): string | null {
    return reference.verb === 'credential'
        ? describeCredentialEntry(tool, approvalRequests)
        : describeBrowserAction(reference, readBrowserCallOutcome(tool, approvalRequests));
}

/** Browser tool receipts remain available to the originating row after they settle. */
export function presentsSettledBrowserToolApproval(approval: ApprovalRequest): boolean {
    if (!isBrowserActionId(approval.actionId)) return false;
    // A declined request never runs; its row still says that the person said no.
    if (approval.status === 'rejected' || approval.status === 'canceled') return true;
    if (!approval.execution) return false;
    if (approval.origin?.kind === 'transcript_tool_call' || approval.status === 'executed') return true;
    // Without a tool origin only the delivered host result can retain the failure.
    return approval.status === 'failed' && approval.v === 2
        && (approval.delivery?.status === 'accepted' || approval.delivery?.status === 'alreadyAccepted');
}

/**
 * What the agent did in the browser, in words, in the tense of the call's outcome: the ask in the present
 * while it waits (for approval or for the page), the deed in the past once done, and the existing
 * "Couldn't finish" line around the ask when it failed. Never a past tense before there is an outcome.
 */
export function describeBrowserAction(reference: TranscriptBrowserActionReference, outcome: BrowserCallOutcome): string {
    if (outcome === 'completed') return describe(reference, PAST);
    const asked = describe(reference, PRESENT);
    switch (outcome) {
        case 'failed': return t('approvals.failureNamed', { action: asked });
        case 'stopped': return `${asked} · ${t('machineGuard.session.stopped')}`;
        case 'unknown': return `${asked} · ${t('automations.detail.runMeta.dispatchState.outcomeUnknown')}`;
        default: return asked;
    }
}

type Phrases = typeof PAST;

const PAST = {
    opened: (page: string) => t('browserTool.opened', { page }),
    openedPage: () => t('browserTool.openedPage'),
    reloaded: () => t('browserTool.reloaded'),
    wentBack: () => t('browserTool.wentBack'),
    wentForward: () => t('browserTool.wentForward'),
    clicked: (target: string) => t('browserTool.clicked', { target }),
    openedLink: (target: string) => t('browserTool.openedLink', { target }),
    clickedPage: () => t('browserTool.clickedPage'),
    typedInto: (target: string) => t('browserTool.typedInto', { target }),
    typed: () => t('browserTool.typed'),
    filledIn: (target: string) => t('browserTool.filledIn', { target }),
    filled: () => t('browserTool.filled'),
    pressed: (key: string) => t('browserTool.pressed', { key }),
    pressedKey: () => t('browserTool.pressedKey'),
    scrolled: () => t('browserTool.scrolled'),
    pointedAt: (target: string) => t('browserTool.pointedAt', { target }),
    pointed: () => t('browserTool.pointed'),
    choseIn: (target: string) => t('browserTool.choseIn', { target }),
    chose: () => t('browserTool.chose'),
    uploadedTo: (target: string) => t('browserTool.uploadedTo', { target }),
    uploaded: () => t('browserTool.uploaded'),
    dragged: (target: string) => t('browserTool.dragged', { target }),
    draggedPage: () => t('browserTool.draggedPage'),
    looked: () => t('browserTool.looked'),
    screenshot: () => t('browserTool.screenshot'),
    recordingStarted: () => t('browserTool.recordingStarted'),
    recordingStopped: () => t('browserTool.recordingStopped'),
    other: () => t('browserTool.other'),
};

const PRESENT: Phrases = {
    opened: (page) => t('browserTool.present.opened', { page }),
    openedPage: () => t('browserTool.present.openedPage'),
    reloaded: () => t('browserTool.present.reloaded'),
    wentBack: () => t('browserTool.present.wentBack'),
    wentForward: () => t('browserTool.present.wentForward'),
    clicked: (target) => t('browserTool.present.clicked', { target }),
    openedLink: (target) => t('browserTool.present.openedLink', { target }),
    clickedPage: () => t('browserTool.present.clickedPage'),
    typedInto: (target) => t('browserTool.present.typedInto', { target }),
    typed: () => t('browserTool.present.typed'),
    filledIn: (target) => t('browserTool.present.filledIn', { target }),
    filled: () => t('browserTool.present.filled'),
    pressed: (key) => t('browserTool.present.pressed', { key }),
    pressedKey: () => t('browserTool.present.pressedKey'),
    scrolled: () => t('browserTool.present.scrolled'),
    pointedAt: (target) => t('browserTool.present.pointedAt', { target }),
    pointed: () => t('browserTool.present.pointed'),
    choseIn: (target) => t('browserTool.present.choseIn', { target }),
    chose: () => t('browserTool.present.chose'),
    uploadedTo: (target) => t('browserTool.present.uploadedTo', { target }),
    uploaded: () => t('browserTool.present.uploaded'),
    dragged: (target) => t('browserTool.present.dragged', { target }),
    draggedPage: () => t('browserTool.present.draggedPage'),
    looked: () => t('browserTool.present.looked'),
    screenshot: () => t('browserTool.present.screenshot'),
    recordingStarted: () => t('browserTool.present.recordingStarted'),
    recordingStopped: () => t('browserTool.present.recordingStopped'),
    other: () => t('browserTool.present.other'),
};

function describe(reference: TranscriptBrowserActionReference, say: Phrases): string {
    const target = reference.targetLabel;
    switch (reference.verb) {
        case 'open':
            return reference.pageLabel ? say.opened(reference.pageLabel) : say.openedPage();
        case 'reload':
            return say.reloaded();
        case 'back':
            return say.wentBack();
        case 'forward':
            return say.wentForward();
        case 'click':
            return !target ? say.clickedPage() : reference.targetIsLink ? say.openedLink(target) : say.clicked(target);
        case 'type':
            return target ? say.typedInto(target) : say.typed();
        case 'fill':
            return target ? say.filledIn(target) : say.filled();
        // Its line is `describeCredentialEntry`; alone it is a field that is filled in.
        case 'credential':
            return say.filled();
        case 'press':
            return reference.keyLabel ? say.pressed(reference.keyLabel) : say.pressedKey();
        case 'scroll':
            return say.scrolled();
        case 'point':
            return target ? say.pointedAt(target) : say.pointed();
        case 'select':
            return target ? say.choseIn(target) : say.chose();
        case 'upload':
            return target ? say.uploadedTo(target) : say.uploaded();
        case 'drag':
            return target ? say.dragged(target) : say.draggedPage();
        case 'look':
            return say.looked();
        case 'screenshot':
            return say.screenshot();
        case 'recordingStarted':
            return say.recordingStarted();
        case 'recordingStopped':
            return say.recordingStopped();
        case 'other':
            return say.other();
    }
}
