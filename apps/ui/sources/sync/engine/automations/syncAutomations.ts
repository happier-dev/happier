import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type {
    AutomationDefinition,
    AutomationDefinitionRun,
    AutomationDefinitionUnavailableRow,
} from '@/sync/domains/automations/automationTypes';
import { createAutomationDefinitionSummary, createAutomationDefinitionFromDetail, markAutomationDefinitionContentUnavailable } from '@/sync/domains/automations/automationDefinitionProjection';
import {
    listAutomationDefinitions,
    listAutomationDefinitionDetails,
    type AutomationRequestContext,
} from '@/sync/api/automations/apiAutomations';
import { listAutomationDefinitionRuns } from '@/sync/api/automations/apiAutomationRuns';
import { resolveRuntimeFeatureDecisionOrThrow } from '@/sync/domains/features/featureDecisionInputs';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { runTasksWithLimit } from '@/sync/runtime/orchestration/runTasksWithLimit';
import { loadSyncTuning } from '@/sync/runtime/syncTuning';
import { AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS, type AutomationDefinitionListResponse } from '@happier-dev/protocol/automations/automationApiV3';
import {
    isAvailableE2eeAutomationAccountEncryptionV1,
    resolveValidatedAutomationAccountEncryptionV1,
} from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import {
    hasPrivateAutomationDefinitionDisplayCarrierV1,
    materializeAutomationDefinitionDisplaysV1,
    type AutomationDefinitionDisplayRowV1,
} from '@happier-dev/protocol/automations/automationDefinitionDisplayReaderV1';
import { fetchBorrowedAccountEncryptionCurrentness } from '@/sync/api/account/apiAccountEncryptionMode';
import { lendAccountEncryptionObservation } from '@/sync/http/accountEncryptionObservationBinding';
import { deriveAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { createAccountScopedCryptoMaterialSnapshotV1, type ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectAccountEncryptionIdentity } from '@happier-dev/sync-client';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { workflowTriggerDisplayNameV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';

async function openAutomationListDisplays<T extends AutomationDefinitionListResponse['automations'][number]>(params: Readonly<{
    credentials: AuthCredentials;
    requestContext?: AutomationRequestContext;
    readCurrentness?: (signal: AbortSignal) => ReturnType<typeof fetchBorrowedAccountEncryptionCurrentness>;
    serverId: string | null | undefined;
    serverUrl?: string;
    signal?: AbortSignal;
    automations: T[];
    shouldContinue: () => boolean;
}>): Promise<AutomationDefinitionDisplayRowV1<T>[]> {
    if (!params.automations.some(hasPrivateAutomationDefinitionDisplayCarrierV1)) return params.automations;
    // Opening stored displays is a read: it borrows the held Account observation
    // (pushed mode/key changes retire it) instead of a fresh read per sync.
    const requestContext = params.requestContext;
    const request = requestContext ? lendAccountEncryptionObservation(
        (path: string, init?: RequestInit) => requestContext.request(path, init, { includeAuth: false }),
        requestContext.request,
    ) : undefined;
    const retired = new AbortController();
    const retirement = requestContext?.accountLifetime?.onRetire(() => retired.abort());
    const cancellation = mergeAbortSignals([retired.signal, params.signal, requestContext?.invocationSignal]);
    const signal = cancellation.signal;
    let readPredecessorHistory: ReadAccountScopedPredecessorHistory | undefined;
    try {
        const currentness = params.readCurrentness?.(signal) ?? fetchBorrowedAccountEncryptionCurrentness(
            params.credentials, { request, readTransport: requestContext?.readTransport, signal },
        );
        const resolved = await resolveValidatedAutomationAccountEncryptionV1({
            signal,
            resolveAccountEncryptionCurrentness: () => currentness,
            resolveAccountEncryptionMaterial: async () => {
                const observed = await currentness;
                if (!observed.rotatedContentKeyFingerprint) {
                    return deriveAccountScopedCryptoMaterialSnapshot(params.credentials, params.serverId, true);
                }
                const storage = await resolveAccountScopedStorageContext(params.credentials, {
                    usage: 'identity', request, serverId: params.serverId, serverUrl: params.serverUrl, signal,
                    readIdentity: async () => projectAccountEncryptionIdentity(observed),
                });
                if (storage.mode !== 'e2ee' || !storage.material.contentRoot) return null;
                readPredecessorHistory = storage.readPredecessorHistory;
                return createAccountScopedCryptoMaterialSnapshotV1({
                    accountEncryptionMode: 'e2ee',
                    material: { type: 'contentRoot', contentRoot: storage.material.contentRoot },
                });
            },
        });
        if (!params.shouldContinue() || signal.aborted) return params.automations;
        if (resolved.kind !== 'available') {
            throw Object.assign(new Error('automation_stored_content_unavailable'), { code: 'automation_stored_content_unavailable' });
        }
        const encryption = isAvailableE2eeAutomationAccountEncryptionV1(resolved)
            ? { ...resolved, readPredecessorHistory } : resolved;
        const displays = await materializeAutomationDefinitionDisplaysV1(params.automations, encryption);
        return params.shouldContinue() && !signal.aborted ? displays : params.automations;
    } finally {
        cancellation.dispose();
        retirement?.dispose();
    }
}

/**
 * Exact demanded definition names, opened by the same private-display owner as Automation lists.
 * The trigger-set storage label is not a name anyone chose, so the shared name rule leaves it out.
 */
export async function readAutomationDefinitionDisplaysByIds(
    automationIds: readonly string[],
    options: Readonly<{ accountLifetime: ServerAccountScopeLifetime; signal?: AbortSignal }>,
): Promise<readonly Readonly<{ automationId: string; displayName: string }>[]> {
    const ids = [...new Set(automationIds)];
    const shouldContinue = () => options.accountLifetime.isCurrent() && !options.signal?.aborted;
    if (ids.length === 0 || !shouldContinue()) return [];
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const context = await captureLazyActionAccountContext(options.accountLifetime.scope.serverId, options.signal);
    try {
        if (!areServerAccountScopesEqual(context.accountLifetime.scope, options.accountLifetime.scope)) return [];
        const chunks: string[][] = [];
        for (let offset = 0; offset < ids.length; offset += AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS) {
            chunks.push(ids.slice(offset, offset + AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS));
        }
        const pages = new Array<AutomationDefinitionListResponse['automations']>(chunks.length);
        await runTasksWithLimit(
            chunks.map((chunk, chunkIndex) => async () => {
                if (!shouldContinue()) return;
                const page = await listAutomationDefinitions(context.credentials, {
                    automationIds: chunk,
                }, context);
                pages[chunkIndex] = page.automations;
            }),
            loadSyncTuning().automationDefinitionDetailHydrationConcurrencyLimit,
        );
        const rows: AutomationDefinitionListResponse['automations'] = [];
        for (const page of pages) {
            if (page) rows.push(...page);
        }
        if (!shouldContinue()) return [];
        const opened = await openAutomationListDisplays({ credentials: context.credentials, requestContext: context,
            serverId: context.serverId, serverUrl: context.endpointUrl, automations: rows, shouldContinue, signal: options.signal,
            readCurrentness: context.readBorrowedAccountEncryptionCurrentness });
        return shouldContinue() ? opened.flatMap(row => {
            if (row.displayUnavailable) return [];
            const displayName = workflowTriggerDisplayNameV1({ name: row.name });
            return displayName ? [{ automationId: row.id, displayName }] : [];
        }) : [];
    } finally { context.dispose(); }
}

/**
 * Narrow Automation refresh intent:
 * - `summariesOnly`: proven source-status change; omits Run-window refreshes.
 * - `runsOnly`: Run-level update (`automation-run-updated`); refreshes only demanded Run windows without definition fetches/decryption.
 */
export type AutomationRefreshOptions = Readonly<{
    summariesOnly?: true;
    runsOnly?: true;
    /** Targeted Automation id when a Run update identifies one; null means a direct Workflow Run without an Automation. */
    automationId?: string | null;
    /** Targeted Automation ids when a Run-summary page updates multiple Automations without definition changes. */
    automationIds?: readonly string[];
    /** Highest AccountChange cursor this refresh must cover. */
    maxCursor?: number;
}>;

export async function refreshDemandedAutomationRunWindows(params: {
    credentials: AuthCredentials | null | undefined;
    getDemandedAutomationRunIds: () => readonly string[];
    /** When provided, only refresh these Automation ids (still intersected with live demand). */
    targetAutomationIds?: readonly string[];
    refreshAutomationRunsWindow: (
        automationId: string,
        runs: AutomationDefinitionRun[],
        nextCursor: string | null,
    ) => void;
    runsLimit?: number;
    requestContext?: AutomationRequestContext;
    shouldContinue?: () => boolean;
    /** Skip feature-decision lookup when the caller already verified `workflows` is enabled. */
    skipFeatureDecisionCheck?: boolean;
}): Promise<void> {
    const shouldContinue = params.shouldContinue ?? (() => true);
    if (!params.credentials || !shouldContinue()) {
        return;
    }

    const demandedAutomationRunIds = Array.from(new Set(params.getDemandedAutomationRunIds()));
    if (demandedAutomationRunIds.length === 0) {
        return;
    }

    const idsToRefresh = params.targetAutomationIds !== undefined
        ? (() => {
            const targets = new Set(params.targetAutomationIds);
            return demandedAutomationRunIds.filter((automationId) => targets.has(automationId));
        })()
        : demandedAutomationRunIds;
    if (idsToRefresh.length === 0) {
        return;
    }

    if (!params.skipFeatureDecisionCheck) {
        const serverId = params.requestContext?.serverId ?? getActiveServerSnapshot().serverId;
        const automationsDecision = await resolveRuntimeFeatureDecisionOrThrow({
            featureId: 'workflows',
            serverId,
        });
        if (automationsDecision.state !== 'enabled' || !shouldContinue()) {
            return;
        }
    }

    const limit = params.runsLimit ?? 20;
    // Current presentation owns demand; cache retention never expands it.
    // Reuse the existing Automation request-concurrency owner for visible lists.
    await runTasksWithLimit(
        idsToRefresh.map((automationId) => async () => {
            if (!shouldContinue() || !params.getDemandedAutomationRunIds().includes(automationId)) return;
            const result = await listAutomationDefinitionRuns({
                credentials: params.credentials!,
                automationId,
                limit,
                ...(params.requestContext ? { requestContext: params.requestContext } : {}),
            });
            if (!shouldContinue()) return;
            params.refreshAutomationRunsWindow(automationId, result.runs, result.nextCursor);
        }),
        loadSyncTuning().automationDefinitionDetailHydrationConcurrencyLimit,
    );
}

export async function fetchAndApplyAutomations(params: {
    credentials: AuthCredentials | null | undefined;
    applyAutomations: (
        automations: AutomationDefinition[],
        nextCursor: string | null,
        options?: Readonly<{ includePrivateDefinitions?: boolean }>,
    ) => number | null;
    appendAutomations?: (
        expectedCursor: string,
        expectedTraversalToken: number,
        automations: AutomationDefinition[],
        nextCursor: string | null,
        options?: Readonly<{ includePrivateDefinitions?: boolean }>,
    ) => boolean;
    cursor?: string;
    /** Presented source readers replace the summary acquisition with this same private page. */
    includePrivateDefinitions?: boolean;
    traversalToken?: number;
    getDemandedAutomationRunIds?: () => readonly string[];
    /**
     * The list refresh restates the newest Run page for presented histories.
     * It is not the reader asking to start over, so it writes through
     * the projection owner that cannot rewind an in-progress traversal.
     */
    refreshAutomationRunsWindow?: (
        automationId: string,
        runs: AutomationDefinitionRun[],
        nextCursor: string | null,
    ) => void;
    runsLimit?: number;
    /** The incumbent Sync binding supplies both HTTP and feature identity. */
    requestContext?: AutomationRequestContext;
    shouldContinue?: () => boolean;
    /** A first-read continuation can consume the feature-admitted response. */
    onDefinitionsRead?: (page: AutomationDefinitionListResponse) => void;
}): Promise<{ nextCursor: string | null; traversalToken: number | null;
    /** Stored rows on the applied page this client could not read; the read owner keeps them visible. */
    unavailableAutomations?: readonly AutomationDefinitionUnavailableRow[] }> {
    const shouldContinue = params.shouldContinue ?? (() => true);
    if (!params.credentials) {
        return { nextCursor: null, traversalToken: null };
    }
    if (!shouldContinue()) return { nextCursor: null, traversalToken: null };

    const serverId = params.requestContext?.serverId ?? getActiveServerSnapshot().serverId;
    const automationsDecision = await resolveRuntimeFeatureDecisionOrThrow({
        featureId: 'workflows',
        serverId,
    });
    if (automationsDecision.state !== 'enabled') {
        return { nextCursor: null, traversalToken: null };
    }
    if (!shouldContinue()) return { nextCursor: null, traversalToken: null };

    const projectPage = async <T extends AutomationDefinitionListResponse['automations'][number]>(
        page: Readonly<{ automations: T[]; nextCursor: string | null;
            unavailableAutomations?: readonly AutomationDefinitionUnavailableRow[] }>, project: (value: T) => AutomationDefinition,
    ) => {
        if (!shouldContinue()) return { automations: [], nextCursor: null, unavailableAutomations: undefined };
        params.onDefinitionsRead?.(page);
        const opened = await openAutomationListDisplays({ credentials: params.credentials!, requestContext: params.requestContext,
            serverId, automations: page.automations, shouldContinue });
        const automations = opened.map(row => {
            const automation = project(row);
            return row.displayUnavailable ? markAutomationDefinitionContentUnavailable(automation) : automation;
        });
        return { automations, nextCursor: page.nextCursor, unavailableAutomations: page.unavailableAutomations };
    };
    const query = { ...(params.cursor ? { cursor: params.cursor } : {}) };
    const result = params.includePrivateDefinitions
        ? await projectPage(await listAutomationDefinitionDetails(params.credentials, query, params.requestContext, { hostedWorkflowSite: true }), createAutomationDefinitionFromDetail)
        : await projectPage(await listAutomationDefinitions(params.credentials, query, params.requestContext), createAutomationDefinitionSummary);
    if (!shouldContinue()) return { nextCursor: null, traversalToken: null };
    const automations = result.automations;
    if (!shouldContinue()) return { nextCursor: null, traversalToken: null };
    let traversalToken: number | null;
    if (params.cursor) {
        const appended = params.includePrivateDefinitions
            ? params.appendAutomations?.(
                params.cursor,
                params.traversalToken!,
                automations,
                result.nextCursor,
                { includePrivateDefinitions: true },
            )
            : params.appendAutomations?.(
                params.cursor,
                params.traversalToken!,
                automations,
                result.nextCursor,
            );
        if (params.traversalToken === undefined || !appended) {
            return { nextCursor: null, traversalToken: null };
        }
        traversalToken = result.nextCursor === null ? null : params.traversalToken;
    } else {
        traversalToken = params.includePrivateDefinitions
            ? params.applyAutomations(automations, result.nextCursor, { includePrivateDefinitions: true })
            : params.applyAutomations(automations, result.nextCursor);
    }

    const unavailable = result.unavailableAutomations ? { unavailableAutomations: result.unavailableAutomations } : {};
    if (params.cursor || !params.refreshAutomationRunsWindow || !params.getDemandedAutomationRunIds) {
        return { nextCursor: result.nextCursor, traversalToken, ...unavailable };
    }

    await refreshDemandedAutomationRunWindows({
        credentials: params.credentials,
        getDemandedAutomationRunIds: params.getDemandedAutomationRunIds,
        targetAutomationIds: automations.map((automation) => automation.id),
        refreshAutomationRunsWindow: params.refreshAutomationRunsWindow,
        runsLimit: params.runsLimit,
        requestContext: params.requestContext,
        shouldContinue,
        skipFeatureDecisionCheck: true,
    });
    return { nextCursor: result.nextCursor, traversalToken, ...unavailable };
}

export async function fetchAndApplyAutomationRuns(params: {
    credentials: AuthCredentials | null | undefined;
    automationId: string;
    limit?: number;
    cursor?: string;
    traversalToken?: number;
    setAutomationRuns: (
        automationId: string,
        runs: AutomationDefinitionRun[],
        nextCursor: string | null,
    ) => number | null;
    appendAutomationRuns: (
        automationId: string,
        expectedCursor: string,
        expectedTraversalToken: number,
        runs: AutomationDefinitionRun[],
        nextCursor: string | null,
    ) => boolean;
    /** The incumbent Sync binding supplies both HTTP and feature identity. */
    requestContext?: AutomationRequestContext;
    shouldContinue?: () => boolean;
}): Promise<{ nextCursor: string | null; traversalToken: number | null }> {
    const shouldContinue = params.shouldContinue ?? (() => true);
    if (!params.credentials) {
        return { nextCursor: null, traversalToken: null };
    }
    if (!shouldContinue()) return { nextCursor: null, traversalToken: null };

    const serverId = params.requestContext?.serverId ?? getActiveServerSnapshot().serverId;
    const automationsDecision = await resolveRuntimeFeatureDecisionOrThrow({
        featureId: 'workflows',
        serverId,
    });
    if (automationsDecision.state !== 'enabled') {
        return { nextCursor: null, traversalToken: null };
    }
    if (!shouldContinue()) return { nextCursor: null, traversalToken: null };

    const result = await listAutomationDefinitionRuns({
        credentials: params.credentials,
        automationId: params.automationId,
        limit: params.limit,
        cursor: params.cursor,
        ...(params.requestContext ? { requestContext: params.requestContext } : {}),
    });
    if (!shouldContinue()) return { nextCursor: null, traversalToken: null };
    let traversalToken: number | null;
    if (params.cursor) {
        if (params.traversalToken === undefined || !params.appendAutomationRuns(
            params.automationId,
            params.cursor,
            params.traversalToken,
            result.runs,
            result.nextCursor,
        )) {
            return { nextCursor: null, traversalToken: null };
        }
        traversalToken = result.nextCursor === null ? null : params.traversalToken;
    } else {
        traversalToken = params.setAutomationRuns(params.automationId, result.runs, result.nextCursor);
    }
    return { nextCursor: result.nextCursor, traversalToken };
}
