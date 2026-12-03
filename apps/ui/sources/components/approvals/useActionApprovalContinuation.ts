import * as React from 'react';

import { createActionApprovalContinuationObserver, type ActionApprovalRegistration } from './actionApprovalContinuation';
import { useApprovalArtifact, type ApprovalArtifactRead } from './useApprovalArtifact';
import { readApprovalPreviewSummary } from './actionApprovalPresentation';
import { useInPlaceApprovalReview } from './ApprovalReviewInPlace';
import { isApprovalRequestV2InFlightStatus, isApprovalRequestV2TerminalStatus } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

/** React projection of the canonical process-local Action result-custody observer. */
export function useActionApprovalContinuation(input: Readonly<{
    scopeKey: string;
    serverId: string;
    onExecuted: () => void;
}>) {
    const presentation = useLayoutPresentationSignal();
    const onExecutedRef = React.useRef(input.onExecuted);
    onExecutedRef.current = input.onExecuted;
    const observer = React.useMemo(() => createActionApprovalContinuationObserver({
        onExecuted: () => onExecutedRef.current(),
    }), [input.scopeKey]);
    const currentObserver = React.useRef<typeof observer | null>(observer);
    currentObserver.current = observer;
    const retiredObserver = React.useRef(observer);
    React.useEffect(() => {
        if (retiredObserver.current !== observer) retiredObserver.current.dispose();
        retiredObserver.current = observer;
    }, [observer]);
    React.useEffect(() => {
        currentObserver.current = observer;
        observer.attachSignals();
        return () => {
            if (currentObserver.current === observer) currentObserver.current = null;
            observer.detachSignals();
        };
    }, [observer]);
    const requestApproval = React.useCallback((registration: ActionApprovalRegistration) => {
        if (currentObserver.current !== observer) return;
        observer.requestApproval(registration);
    }, [observer]);
    const onArtifactRead = React.useCallback(({ artifactId, artifact, invalidArtifact }: ApprovalArtifactRead) => {
        // Presented origins deliver after their UI has cleared custody. A suspended
        // origin has no render to commit, so consume the same read directly.
        if (presentation.get() || currentObserver.current !== observer
            || observer.getSnapshot().approval?.artifactId !== artifactId) return;
        observer.observeArtifact(artifact, invalidArtifact);
        observer.deliverSettlement();
    }, [observer, presentation]);
    const { approval, settlement } = React.useSyncExternalStore(observer.subscribe, observer.getSnapshot, observer.getSnapshot);
    const approvalId = approval?.artifactId ?? null;
    const language = usePreferredLanguage(approvalId !== null);
    const artifactScope = approval?.continuation?.scope;
    const artifactBinding = useApprovalArtifact({ artifactId: approvalId,
        serverId: artifactScope?.serverId ?? input.serverId, scope: artifactScope,
        observeWhileUnfocused: approvalId !== null, onArtifactRead });
    const approvalStatus = artifactBinding.artifact?.header?.approvalStatus;
    const awaitingTypedBody = Boolean(approval?.continuation)
        && isApprovalRequestV2TerminalStatus(approvalStatus) && typeof artifactBinding.artifact?.body !== 'string';
    const approvalPending = approvalId !== null
        && (approvalStatus === undefined || isApprovalRequestV2InFlightStatus(approvalStatus) || awaitingTypedBody);
    React.useEffect(() => {
        observer.observeArtifact(artifactBinding.artifact, artifactBinding.invalidArtifact);
    }, [observer, artifactBinding.artifact, artifactBinding.invalidArtifact]);
    React.useEffect(() => { observer.deliverSettlement(); }, [observer, settlement]);
    const approvalSummary = React.useMemo(() => {
        const artifact = artifactBinding.artifact;
        if (!approvalId || !artifact || typeof artifact.body !== 'string') return null;
        const matched = approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body);
        return matched?.family === 'built_in' ? readApprovalPreviewSummary(matched.request.preview, matched.request) : null;
    }, [approvalId, artifactBinding.artifact, language]);
    const approvalServerId = artifactScope?.serverId ?? input.serverId;
    // Answered where it was asked (owner ruling 2026-10-30): Review opens the shared in-place review over
    // the flow, which withdraws when the approval settles or the flow unmounts. It never leaves the page.
    const [reviewRequestedId, setReviewRequestedId] = React.useState<string | null>(null);
    const { reopen } = useInPlaceApprovalReview({ approvalId, serverId: approvalServerId,
        approvalPending: approvalPending && reviewRequestedId === approvalId });
    const openApproval = React.useCallback(() => {
        if (!approvalId) return;
        setReviewRequestedId(approvalId);
        reopen();
    }, [approvalId, reopen]);
    return { ...artifactBinding, approvalId, approvalStatus, approvalPending, approvalSummary,
        requestApproval, openApproval };
}
