import * as React from 'react';

import { createActionApprovalContinuationObserver, type ActionApprovalRegistration } from './actionApprovalContinuation';
import { useApprovalArtifact, type ApprovalArtifactRead } from './useApprovalArtifact';
import { readApprovalPreviewSummary } from './actionApprovalPresentation';
import { useInPlaceApprovalReview } from './ApprovalReviewInPlace';
import { isApprovalRequestV2InFlightStatus, isApprovalRequestV2TerminalStatus } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

type ContinuationObserver = ReturnType<typeof createActionApprovalContinuationObserver>;
type ContinuationSnapshot = ReturnType<ContinuationObserver['getSnapshot']>;
const IDLE_CONTINUATION_SNAPSHOT: ContinuationSnapshot = Object.freeze({ approval: null, settlement: null });
const subscribeNoop = () => () => {};
const readIdleSnapshot = () => IDLE_CONTINUATION_SNAPSHOT;

/** React projection of the canonical process-local Action result-custody observer. */
export function useActionApprovalContinuation(input: Readonly<{
    scopeKey: string;
    serverId: string;
    onExecuted: () => void;
}>) {
    const presentation = useLayoutPresentationSignal();
    const onExecutedRef = React.useRef(input.onExecuted);
    onExecutedRef.current = input.onExecuted;
    const mountedRef = React.useRef(true);
    const scopeKeyRef = React.useRef(input.scopeKey);
    const [observerEntry, setObserverEntry] = React.useState<Readonly<{
        scopeKey: string;
        observer: ContinuationObserver;
    }> | null>(null);
    const activeObserver = observerEntry && observerEntry.scopeKey === input.scopeKey ? observerEntry.observer : null;
    const observerRef = React.useRef<ContinuationObserver | null>(activeObserver);
    observerRef.current = activeObserver;
    const retiredObserverRef = React.useRef<ContinuationObserver | null>(activeObserver);
    scopeKeyRef.current = input.scopeKey;
    React.useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    React.useEffect(() => {
        if (retiredObserverRef.current && retiredObserverRef.current !== activeObserver) {
            retiredObserverRef.current.dispose();
        }
        retiredObserverRef.current = activeObserver;
    }, [activeObserver]);
    React.useEffect(() => {
        if (!activeObserver) return;
        observerRef.current = activeObserver;
        activeObserver.attachSignals();
        return () => {
            if (observerRef.current === activeObserver) observerRef.current = null;
            activeObserver.detachSignals();
        };
    }, [activeObserver]);
    const { scopeKey } = input;
    const requestApproval = React.useCallback((registration: ActionApprovalRegistration) => {
        // A callback handed out for an earlier Account or Home never opens its approval in the current one.
        if (!mountedRef.current || scopeKeyRef.current !== scopeKey) return;
        let target = observerRef.current;
        if (!target) {
            target = createActionApprovalContinuationObserver({
                onExecuted: () => onExecutedRef.current(),
            });
            observerRef.current = target;
            setObserverEntry({ scopeKey, observer: target });
        }
        target.requestApproval(registration);
    }, [scopeKey]);
    const onArtifactRead = React.useCallback(({ artifactId, artifact, invalidArtifact }: ApprovalArtifactRead) => {
        // Presented origins deliver after their UI has cleared custody. A suspended
        // origin has no render to commit, so consume the same read directly.
        const current = observerRef.current;
        if (!current || presentation.get()
            || current.getSnapshot().approval?.artifactId !== artifactId) return;
        current.observeArtifact(artifact, invalidArtifact);
        current.deliverSettlement();
    }, [presentation]);
    const { approval, settlement } = React.useSyncExternalStore(
        activeObserver ? activeObserver.subscribe : subscribeNoop,
        activeObserver ? activeObserver.getSnapshot : readIdleSnapshot,
        activeObserver ? activeObserver.getSnapshot : readIdleSnapshot,
    );
    const approvalId = approval?.artifactId ?? null;
    const language = usePreferredLanguage(approvalId !== null);
    const artifactScope = approval?.continuation?.scope;
    const approvalServerId = artifactScope?.serverId ?? input.serverId;
    const artifactBinding = useApprovalArtifact({ artifactId: approvalId,
        serverId: approvalId ? approvalServerId : null, scope: artifactScope,
        observeWhileUnfocused: approvalId !== null, onArtifactRead });
    const approvalStatus = artifactBinding.artifact?.header?.approvalStatus;
    const awaitingTypedBody = Boolean(approval?.continuation)
        && isApprovalRequestV2TerminalStatus(approvalStatus) && typeof artifactBinding.artifact?.body !== 'string';
    const approvalPending = approvalId !== null
        && (approvalStatus === undefined || isApprovalRequestV2InFlightStatus(approvalStatus) || awaitingTypedBody);
    React.useEffect(() => {
        activeObserver?.observeArtifact(artifactBinding.artifact, artifactBinding.invalidArtifact);
    }, [activeObserver, artifactBinding.artifact, artifactBinding.invalidArtifact]);
    React.useEffect(() => { activeObserver?.deliverSettlement(); }, [activeObserver, settlement]);
    const approvalSummary = React.useMemo(() => {
        const artifact = artifactBinding.artifact;
        if (!approvalId || !artifact || typeof artifact.body !== 'string') return null;
        const matched = approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body);
        return matched?.family === 'built_in' ? readApprovalPreviewSummary(matched.request.preview, matched.request) : null;
    }, [approvalId, artifactBinding.artifact, language]);
    const pendingApproval = React.useMemo(() => (
        approvalPending && approvalId && approvalServerId ? { artifactId: approvalId, serverId: approvalServerId } : null
    ), [approvalPending, approvalId, approvalServerId]);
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
        pendingApproval, requestApproval, openApproval };
}
