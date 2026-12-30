import * as React from 'react';
import type { ScmComparison } from '@happier-dev/protocol/scm/comparison';
import type { ScmReviewedMarksRecord, ScmReviewedMarksSelection, ScmReviewedMarksSource, ScmReviewedUnmarkInput } from '@happier-dev/protocol/scm/reviewedMarks';
import { buildScmReviewScopeId } from '@happier-dev/protocol/scm/comparisonOccurrences';

import { useOptionalAuth } from '@/auth/context/AuthContext';
import { t } from '@/text';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerSnapshot, readActiveServerTransportFields } from '@/sync/domains/server/serverRuntime';
import { isServerRuntimeTransportPublished } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';
import { captureAccountEncryptionObservationForHome } from '@/sync/http/accountEncryptionObservationBinding';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import type { ScmComparisonReadHost } from '@/sync/ops/scmDiffSummary/generate';
import { createScmReviewedMarksOperations } from '@/sync/ops/scmDiffSummary/reviewedMarks';
import { createScmDiffSummaryResultOperations, type ScmDiffSummaryHost } from '@/sync/ops/scmDiffSummary/results';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { LayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ScmReviewedMarksRecordSource } from '@/sync/domains/scm/diffSummary/reviewedMarks';

type ReviewedMarksView = Readonly<{
    comparison: ScmComparison;
    host: ScmDiffSummaryHost;
    isCurrent: () => boolean;
}>;

export type ScmReviewedMarks = Readonly<{
    record: ScmReviewedMarksRecord | null;
    /** Keyed reading owners observe record changes without waking the screen's status consumer. */
    recordSource?: ScmReviewedMarksRecordSource;
    /** True until the first read settles, so a consumer can reserve the room of what the marks will say instead of moving content when they arrive. */
    pending: boolean;
    /** Null while marks can be written; the record remains readable when its host is unavailable. */
    unavailableReason: string | null;
    /** A sibling reader can submit its own displayed evidence and retained Action target. */
    setReviewed: (refs: readonly string[], reviewed: boolean, view?: ReviewedMarksView) => void;
    setReviewedKeys: (keys: readonly string[], reviewed: boolean) => void;
    clear: () => void;
}>;

const UNAVAILABLE: ScmReviewedMarks = { record: null, pending: false, unavailableReason: 'reviewed_marks_unavailable', setReviewed: () => {}, setReviewedKeys: () => {}, clear: () => {} };

/**
 * The person's explicit marks for one content scope, bound to the mounted view and the signed-in
 * Account on the active Home (account KV through its existing per-key CAS and prefix push). The
 * operations retire with the view, the Account or the Home; nothing is marked except on intent.
 */
export function useScmReviewedMarks(params: Readonly<{
    comparison: ScmComparison | null; source?: ScmReviewedMarksSource; serverId: string | null;
    host: ScmComparisonReadHost | null;
    /** Retained capture namespace, independent of its Machine execution target. */
    comparisonSessionId?: string;
    writeUnavailableReason?: string | null;
    observation?: 'keyed';
    readDemand?: LayoutPresentationSignal;
}>): ScmReviewedMarks {
    const { readDemand } = params;
    const credentials = useOptionalAuth()?.credentials ?? null;
    const server = useActiveServerSnapshot(credentials !== null);
    const { runtimeOrigin, homeCarrier, certificateEndpoint } = readActiveServerTransportFields();
    const execution = useMountedActionExecution(params.serverId ?? server.serverId, { retainInvocation: true });
    // Reviewed marks use a Session or Machine target. A managed capture cannot reuse its controller's marks scope.
    const managedWorkspace = params.host?.workspace;
    const marksHost = managedWorkspace ? null : params.host;
    const selection: ScmReviewedMarksSelection | null = managedWorkspace ? null
        : params.comparison ? { comparison: params.comparison } : params.source ? { source: params.source } : null;
    const selectionRef = React.useRef(selection);
    selectionRef.current = selection;
    const writeTarget = React.useRef({ host: marksHost, unavailableReason: params.writeUnavailableReason, comparisonSessionId: params.comparisonSessionId });
    writeTarget.current = { host: marksHost, unavailableReason: params.writeUnavailableReason, comparisonSessionId: params.comparisonSessionId };
    const executeRef = React.useRef(execution.execute);
    executeRef.current = execution.execute;
    const scopeId = selection ? buildScmReviewScopeId(selection.comparison
        ? { repositoryRootPath: selection.comparison.repository.rootPath, source: selection.comparison.source } : selection.source) : null;
    const sameHome = params.serverId === null || params.serverId === server.serverId;
    const [published, setPublished] = React.useState<Readonly<{
        scopeId: string; credentials: typeof credentials; serverId: typeof server.serverId;
        serverUrl: typeof server.serverUrl; generation: number; current: () => boolean; marks: ScmReviewedMarks;
    }> | null>(null);

    React.useEffect(() => {
        const selected = selectionRef.current;
        if (!selected || !scopeId || !credentials || !sameHome || !server.serverUrl || !server.serverId
            || !isServerRuntimeTransportPublished(server)) {
            setPublished(null);
            return;
        }
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime || lifetime.scope.serverId !== server.serverId) {
            setPublished(null);
            return;
        }
        let stopped = false;
        const shouldContinue = () => {
            const current = getActiveServerSnapshot();
            const transport = readActiveServerTransportFields();
            return !stopped && lifetime.isCurrent() && current.serverId === server.serverId
                && current.serverUrl === server.serverUrl && current.generation === server.generation
                && transport.homeCarrier === homeCarrier && transport.certificateEndpoint === certificateEndpoint;
        };
        const accountEncryptionObservation = captureAccountEncryptionObservationForHome({
            serverId: server.serverId,
            endpointUrl: server.serverUrl,
            credentials,
            isCurrent: shouldContinue,
        });
        const request = createServerFetchAtEndpoint({
            endpointUrl: server.serverUrl,
            serverId: server.serverId,
            runtimeOrigin, homeCarrier, certificateEndpoint,
            credentials,
            isCurrent: shouldContinue,
            ...(accountEncryptionObservation ? { accountEncryptionObservation } : {}),
        });
        const dispatch = async (input: ScmReviewedUnmarkInput, reviewed: boolean, view?: ReviewedMarksView) => {
            const target = writeTarget.current;
            const host = view?.host ?? target.host;
            const comparisonSessionId = view ? undefined : target.comparisonSessionId;
            const isCurrent = () => shouldContinue() && (view ? view.isCurrent()
                : writeTarget.current.host?.sessionId === host?.sessionId
                    && writeTarget.current.host?.machineId === host?.machineId && !writeTarget.current.unavailableReason);
            if (!host || !isCurrent()) return {
                success: false as const, errorCode: 'reviewed_marks_unavailable', error: target.unavailableReason ?? 'The review host is unavailable.',
            };
            return createScmDiffSummaryResultOperations({ ...host, serverId: server.serverId,
                actionExecutor: createFrontDoorActionExecute({ execute: (actionId, actionInput, context) => executeRef.current(actionId, actionInput, {
                    ...(context?.defaultSessionId ? { defaultSessionId: context.defaultSessionId } : {}),
                    ...(context?.externalActionTarget ? { externalActionTarget: context.externalActionTarget } : {}),
                    ...(context?.actionRequestId ? { actionRequestId: context.actionRequestId } : {}),
                }) }),
                accountId: lifetime.scope.accountId, shouldContinue: isCurrent,
            }).setReviewed({ ...input, ...(comparisonSessionId ? { sessionId: comparisonSessionId } : {}) }, reviewed);
        };
        const operations = createScmReviewedMarksOperations({ ...selected, credentials, request, shouldContinue, readDemand,
            setReviewedAction: dispatch,
            getSelection: () => {
                const current = selectionRef.current;
                if (!current) throw new Error('The displayed review scope is unavailable');
                return current;
            },
        });
        const canWrite = () => Boolean(writeTarget.current.host && !writeTarget.current.unavailableReason && shouldContinue());
        const setReviewed: ScmReviewedMarks['setReviewed'] = (refs, reviewed, view) => {
            if (view) {
                if (shouldContinue() && view.isCurrent()) void operations.setReviewed(refs, reviewed, {
                    comparison: view.comparison, setReviewedAction: (input, intent) => dispatch(input, intent, view),
                });
            } else if (canWrite()) void operations.setReviewed(refs, reviewed);
        };
        const setReviewedKeys = (keys: readonly string[], reviewed: boolean) => { if (canWrite()) void operations.setReviewedKeys(keys, reviewed); };
        const clear = () => { if (canWrite()) void operations.clear(); };
        const publish = () => {
            const snapshot = operations.getSnapshot();
            const unavailableReason = snapshot.status === 'ready' || snapshot.status === 'idle' ? null
                : snapshot.currentnessReason === 'unreachable' ? t('settingsPlugins.targetSelection.unreachableThisHome')
                : snapshot.errorCode ?? 'reviewed_marks_unavailable';
            setPublished({ scopeId, credentials, serverId: server.serverId, serverUrl: server.serverUrl, generation: server.generation,
                current: shouldContinue, marks: {
                get record() { return operations.recordSource.getSnapshot(); },
                recordSource: operations.recordSource,
                pending: snapshot.status === 'idle',
                unavailableReason,
                setReviewed,
                setReviewedKeys,
                clear,
            } });
        };
        const unsubscribe = params.observation === 'keyed' ? operations.subscribeStatus(publish) : operations.subscribe(publish);
        publish();
        operations.readWhenPresented();
        return () => {
            stopped = true;
            unsubscribe();
            operations.retire();
        };
        // Evidence changes update the intent ref; scope, Account, Home and transport changes retire observation.
    }, [scopeId, credentials, homeCarrier, certificateEndpoint, sameHome, server.carrier, server.generation, server.runtimeOrigin, server.serverId, server.serverUrl, params.observation, readDemand]);

    const observed = published && sameHome && published.scopeId === scopeId && published.credentials === credentials
        && published.serverId === server.serverId && published.serverUrl === server.serverUrl
        && published.generation === server.generation && published.current() ? published.marks : UNAVAILABLE;
    const unavailableReason = observed.unavailableReason ?? params.writeUnavailableReason
        ?? (marksHost ? null : 'reviewed_marks_unavailable');
    return React.useMemo(() => unavailableReason === observed.unavailableReason ? observed : {
        ...observed, get record() { return observed.record; }, unavailableReason,
    },
        [observed, unavailableReason]);
}
