import {
    readSessionStartupFailurePreview,
    type SessionRuntimeIssueV1,
} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { INPUT_STOPPED_BEFORE_READ } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { createProviderErrorV1, ProviderErrorCodeV1Schema } from '@happier-dev/protocol/providers/errors';
import { classifyProviderLimitEvidence } from '@happier-dev/plugin-sdk/connected-accounts';

import { projectNativeStartupFailureCauseMessage } from '@/agent/runtime/session/errors/nativeStartupFailureDetail';
import {
    INPUT_REFUSED_PREVIEW,
    INPUT_STOPPED_PREVIEW,
    presentNativeSessionSignInPreview,
    presentSessionTeamCredentialRefusalPreview,
    presentSessionRuntimeIssueSourcePreview,
} from '@/agent/runtime/session/errors/sessionRuntimeIssuePreview';
import { presentProviderCliRefusal } from '@/providers/lifecycle/presentProviderCliRefusal';

/** Publish recovery facts and host-authored guidance without forwarding native diagnostics. */
export function projectRuntimeIssueForServer({ inputRejected: refused, ...issue }: SessionRuntimeIssueV1): SessionRuntimeIssueV1 {
    // A known start reason explains a refused message; only its own reader sees that text.
    const inputRejected = projectNativeStartupFailureCauseMessage(issue.failureCause) ? undefined : refused;
    const providerCode = ProviderErrorCodeV1Schema.safeParse(issue.code);
    const providerCause = providerCode.success ? providerCode : ProviderErrorCodeV1Schema.safeParse(issue.failureCause?.code);
    const limit = issue.source === 'agent_session_error' ? classifyProviderLimitEvidence({ code: issue.code }) : null;
    const source = limit?.category === 'usage_limit' && limit.provenance.kind === 'structured' ? 'usage_limit' : issue.source;
    // Rebuild only the closed code's presentation: no native prose or binding context crosses this boundary.
    const staticPreview = (issue.teamCredential ? presentSessionTeamCredentialRefusalPreview(issue.teamCredential.reasonCode) : null)
        ?? (issue.code === INPUT_STOPPED_BEFORE_READ ? INPUT_STOPPED_PREVIEW : null)
        ?? readSessionStartupFailurePreview(issue.code, null, issue.failureCause)
        ?? presentNativeSessionSignInPreview(issue)
        ?? (providerCause.success ? presentProviderCliRefusal(createProviderErrorV1(providerCause.data)).slice(0, 2).join(' ') : null)
        ?? presentSessionRuntimeIssueSourcePreview(source, issue.failureCause, inputRejected);
    // Readers localize the closed line from this fact, so it travels only with that line.
    const refusal = inputRejected && staticPreview === INPUT_REFUSED_PREVIEW ? { inputRejected } : {};
    if (source === issue.source && !issue.agentProcessExitAfterSwitch && !issue.failureCause?.providerErrorMessage
        && (issue.sanitizedPreview === staticPreview || (!inputRejected && !issue.sanitizedPreview))) return { ...issue, ...refusal };
    const { agentProcessExitAfterSwitch: _nativeExit, failureCause, ...publicIssue } = issue;
    const projected = {
        ...publicIssue,
        source,
        ...refusal,
        ...(inputRejected || issue.sanitizedPreview || source !== issue.source ? { sanitizedPreview: staticPreview } : {}),
    };
    if (!failureCause) return projected;
    const { providerErrorMessage: _nativeMessage, ...publicCause } = failureCause;
    return { ...projected, failureCause: publicCause };
}
