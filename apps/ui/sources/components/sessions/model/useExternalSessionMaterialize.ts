import * as React from 'react';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

import {
    presentExternalSessionOperationActionError,
    tryAlertExternalSessionOperationActionFailure,
    type NativeImportMissingCliPresentation,
} from '@/components/sessions/external/progress/externalSessionOperationActionErrorPresentation';
import type { UseExternalSessionRuntimeResult } from '@/components/sessions/model/useExternalSessionRuntime';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { captureActiveServerAccountScopeCurrentness, captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { openNativeImportAttempt } from '@/sync/domains/session/external/nativeImportAttempt';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import type { ExternalSessionOperationProgressV1 } from '@happier-dev/protocol/sessions/external/operationV1';
import { startUiExternalSessionMaterialization } from '@/sync/ops/actions/externalSessionOperationUiAction';
import { t } from '@/text';

type UseExternalSessionMaterializeParams = Readonly<{
    sessionId: string;
    hasWriteAccess: boolean;
    externalSessionRuntime:
        Pick<
            UseExternalSessionRuntimeResult,
            'externalSessionLink' | 'sessionServerId'
        >;
}>;

type NativeImportSelection = Readonly<{
    targetAgent: PluginContributionIdentityV1;
    targetAgentLabel?: string;
    sourceMachineLabel?: string;
    onAgentCliMissing?: (presentation: NativeImportMissingCliPresentation) => void;
    onConverted(sessionId: string): void;
}>;

export type UseExternalSessionMaterializeResult = Readonly<{
    materializeInFlight: boolean;
    /**
     * Resolves to the operation the daemon started or converged on, so a caller can follow that exact
     * operation to settlement. When it returns `null`, a supplied missing-Agent presenter receives that refusal
     * and other failures are already shown.
     */
    requestMaterialize: (nativeImport?: NativeImportSelection) => Promise<ExternalSessionOperationProgressV1 | null>;
}>;

async function resolveNativeImportAccount(serverId: string | null): Promise<ServerAccountScopeLifetime | null> {
    if (!serverId) return captureActiveServerAccountScopeLifetime();
    const resolution = await resolveServerCredentialAccountScope(serverId);
    return resolution.kind === 'bound' ? captureServerCredentialAccountScopeLifetime(resolution) : null;
}

export function useExternalSessionMaterialize(
    params: UseExternalSessionMaterializeParams,
): UseExternalSessionMaterializeResult {
    // Presentation only starts and stops this owner's request lifetime: a subscription, so hiding or
    // showing the surface does not render the Session view that hosts it.
    const presentation = useLayoutPresentationSignal();
    const [materializeInFlight, setMaterializeInFlight] = React.useState(false);
    const mountedRef = React.useRef(true);
    const generationRef = React.useRef(0);
    const requestPromiseRef = React.useRef<Promise<ExternalSessionOperationProgressV1 | null> | null>(null);
    const idempotencyKeyRef = React.useRef<string | null>(null);
    const requestControllerRef = React.useRef<AbortController | null>(null);
    const normalizedSessionId = React.useMemo(
        () => normalizeSessionId(params.sessionId),
        [params.sessionId],
    );
    const materializeScopeKey = React.useMemo(() => {
        const link = params.externalSessionRuntime.externalSessionLink;
        if (!link) return normalizedSessionId;
        return JSON.stringify([
            normalizedSessionId,
            link.machineId,
            link.agentId,
            link.remoteSessionId,
            link.linkedAtMs ?? null,
        ]);
    }, [normalizedSessionId, params.externalSessionRuntime.externalSessionLink]);

    React.useEffect(() => {
        const begin = (presentationActive: boolean) => {
            mountedRef.current = presentationActive;
            const controller = new AbortController();
            requestControllerRef.current = controller;
            const retirement = captureActiveServerAccountScopeCurrentness().onRetire(() => controller.abort());
            generationRef.current += 1;
            requestPromiseRef.current = null;
            idempotencyKeyRef.current = null;
            setMaterializeInFlight(false);
            return () => {
                controller.abort();
                retirement.dispose();
                mountedRef.current = false;
                generationRef.current += 1;
                requestPromiseRef.current = null;
            };
        };
        let presented = presentation.get();
        let end = begin(presented);
        const unsubscribe = presentation.subscribe(() => {
            if (presentation.get() === presented) return;
            presented = presentation.get();
            end();
            end = begin(presented);
        });
        return () => {
            unsubscribe();
            end();
        };
    }, [materializeScopeKey, params.externalSessionRuntime.sessionServerId, presentation]);

    const requestMaterialize = React.useCallback((nativeImport?: NativeImportSelection): Promise<ExternalSessionOperationProgressV1 | null> => {
        const signal = requestControllerRef.current?.signal;
        if (!mountedRef.current || !signal || signal.aborted) return Promise.resolve(null);
        if (requestPromiseRef.current) {
            return requestPromiseRef.current;
        }
        if (!params.hasWriteAccess) {
            Modal.alert(t('common.error'), t('session.sharing.noEditPermission'));
            return Promise.resolve(null);
        }
        const link = params.externalSessionRuntime.externalSessionLink;
        if (!link) {
            return Promise.resolve(null);
        }

        const requestGeneration = generationRef.current;
        const accountCurrentness = captureActiveServerAccountScopeCurrentness();
        let nativeAccount: ServerAccountScopeLifetime | null = null;
        const isRequestCurrent = () => (
            mountedRef.current
            && !signal.aborted
            && generationRef.current === requestGeneration
            && accountCurrentness.isCurrent()
            && (nativeAccount === null || nativeAccount.isCurrent())
        );
        let requestPromise: Promise<ExternalSessionOperationProgressV1 | null> | null = null;
        requestPromise = (async () => {
            setMaterializeInFlight(true);
            try {
                if (!isRequestCurrent()) {
                    return null;
                }
                let attempt: ReturnType<typeof openNativeImportAttempt> | undefined;
                if (nativeImport) {
                    nativeAccount = await resolveNativeImportAccount(params.externalSessionRuntime.sessionServerId);
                    if (!isRequestCurrent()) return null;
                    if (!nativeAccount) {
                        Modal.alert(t('common.error'), t('externalSessions.operationActionErrorUnavailable'));
                        return null;
                    }
                    attempt = openNativeImportAttempt(
                        nativeAccount.scope, materializeScopeKey, buildQualifiedPluginContributionKey(nativeImport.targetAgent),
                    );
                    if (attempt.requiresConfirmation) {
                        const confirmed = await Modal.confirm(
                            t('externalSessions.operationStatusNeedsReview'),
                            t('externalSessions.nativeImportReconciliationBody'),
                            { cancelText: t('common.cancel'), confirmText: t('externalSessions.nativeImportConfirmAgain') },
                        );
                        if (!confirmed || !isRequestCurrent()) return null;
                    }
                }
                const idempotencyKey = attempt ? attempt.start() : (idempotencyKeyRef.current ??= randomUUID());
                if (idempotencyKey === null) return null;
                const receipt: { progress?: ExternalSessionOperationProgressV1 } = {};
                const result = await startUiExternalSessionMaterialization({
                    sessionId: normalizedSessionId,
                    idempotencyKey,
                    ...(nativeImport ? { targetAgent: nativeImport.targetAgent } : {}),
                    serverId: nativeAccount?.scope.serverId ?? params.externalSessionRuntime.sessionServerId,
                    expectedAccountId: nativeAccount?.scope.accountId,
                    signal,
                    captureProgress: progress => { receipt.progress = progress; },
                });
                if (!isRequestCurrent()) {
                    return null;
                }
                if (!result.ok) {
                    const { code } = result.error;
                    if (attempt && code === 'reconciliation_required') {
                        attempt.receive(idempotencyKey, code);
                        Modal.alert(t('externalSessions.operationStatusNeedsReview'), t('externalSessions.nativeImportReconciliationBody'));
                    } else {
                        if (code === 'native_import_no_identity') attempt?.receive(idempotencyKey, 'finished');
                        Modal.alert(t('common.error'), t(presentExternalSessionOperationActionError(code)));
                    }
                    return null;
                }
                if ('conversion' in result && nativeImport) {
                    attempt?.receive(idempotencyKey, 'finished');
                    nativeImport.onConverted(result.conversion.sessionId);
                    return null;
                }
                if (!receipt.progress) {
                    Modal.alert(t('common.error'), t('externalSessions.operationActionErrorUnavailable'));
                    return null;
                }
                if (!attempt && idempotencyKeyRef.current === idempotencyKey) {
                    idempotencyKeyRef.current = null;
                }
                return receipt.progress;
            } catch (error) {
                if (isRequestCurrent() && !tryAlertExternalSessionOperationActionFailure(error, nativeImport)) {
                    Modal.alert(
                        t('common.error'),
                        t('externalSessions.operationActionErrorUnavailable'),
                    );
                }
                return null;
            } finally {
                if (
                    requestPromiseRef.current === requestPromise
                    && mountedRef.current
                    && generationRef.current === requestGeneration
                ) {
                    requestPromiseRef.current = null;
                    setMaterializeInFlight(false);
                }
            }
        })();
        requestPromiseRef.current = requestPromise;
        return requestPromise;
    }, [
        materializeScopeKey,
        normalizedSessionId,
        params.externalSessionRuntime,
        params.hasWriteAccess,
    ]);

    return React.useMemo(() => ({
        materializeInFlight,
        requestMaterialize,
    }), [materializeInFlight, requestMaterialize]);
}
