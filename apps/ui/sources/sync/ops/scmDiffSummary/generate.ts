import { EXECUTION_RUN_KIND_BY_INTENT } from '@happier-dev/protocol/execution/runs/startRequest';
import type {
    BackendTargetRefV2} from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type {
    ExecutionRunGetRequest,
    ExecutionRunGetResponse,
    ExecutionRunPublicState} from '@happier-dev/protocol/execution/runs/responseSchemas';
import type {
    ScmDiffSummaryGenerateInput,
    ScmDiffSummaryGenerateOutput,
    ScmDiffSummaryOutputKind,
    ScmComparisonCaptureInput,
    ScmComparisonCaptureOutput} from '@happier-dev/protocol/scm/diffSummary';
import type {
    TurnChangeSet} from '@happier-dev/protocol/sessions/changes/types';
import type {
    ScmDiffSummaryResult,
} from '@happier-dev/protocol/scm/diffSummaryResult';
import { SCM_DIFF_SUMMARY_CACHE_SCHEMA_VERSION, ScmComparisonCaptureOutputSchema, ScmDiffSummaryGenerateOutputSchema } from '@happier-dev/protocol/scm';
import { ScmDiffFileResponseSchema, type ScmDiffFileResponse } from '@happier-dev/protocol/scm';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import type { ScmComparisonSource, ScmComparisonFile } from '@happier-dev/protocol/scm/comparison';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';

import {
    SCM_DIFF_SUMMARY_GENERATE_ACTION_ID,
    applyScmDiffSummaryEvent,
    buildScmDiffSummaryRequestKey,
    createInitialScmDiffSummaryState,
    selectScmDiffSummaryViewModel,
    type ScmDiffSummaryEntry,
    type ScmDiffSummaryOperationIntent,
    type ScmDiffSummaryState,
    type ScmDiffSummaryViewModel,
    type CapturedScmRead,
} from '@/sync/domains/scm/diffSummary/state';
import type { ScmDiffSummaryHost } from './results';
import { tryBuildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import type { ScmReviewComparisonSelector } from '@/sync/domains/scm/diffSummary/selection';
import { invokeUiScmAction, readUiScmActionFailure, type UiScmActionFailure, type UiScmActionExecutor } from '@/sync/ops/scm/scmActionInvocation';
import { sessionExecutionRunGet } from '@/sync/ops/sessionExecutionRuns';
import { getPreferredLanguage, t } from '@/text';
import { readServerAccountScopeOwnerLifetime, serverAccountScopeKeySuffix, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    readScmDiffSummaryRunnerChoice,
    resolveScmDiffSummarySettings,
    type ScmDiffSummaryCatalogProfile,
} from '@/settings/scmDiffSummary/settings';

export type ScmDiffSummaryGenerateRpc = (
    sessionId: string,
    request: ScmDiffSummaryGenerateInput,
    opts?: Readonly<{ serverId?: string | null; scope?: ServerAccountScope; signal?: AbortSignal }>,
) => Promise<ScmDiffSummaryGenerateOutput | { success: false; error: string; errorCode?: string }>;

export type CapturedScmFileResponse = ScmDiffFileResponse | UiScmActionFailure | Readonly<{ success: false; error?: string; errorCode: string }>;

export type ScmComparisonCaptureResult = ScmComparisonCaptureOutput | (Partial<UiScmActionFailure> & Readonly<{ success: false; error: string }>);
export type ScmComparisonCaptureRpc = (
    sessionId: string,
    request: ScmComparisonCaptureInput,
    opts?: Readonly<{ serverId?: string | null; scope?: ServerAccountScope; signal?: AbortSignal }>,
) => Promise<ScmComparisonCaptureResult>;

export type ScmComparisonReadHost = ScmDiffSummaryHost & Readonly<{ workspace?: WorkspaceScopeBase['workspace'] }>;

export function capturedScmWorkspaceKey(host: ScmComparisonReadHost | null): string | null {
    if (!host?.workspace) return null;
    const { workspace } = host;
    return tryBuildWorkspaceCacheKey({
        workspace, serverId: workspace.serverId, machineId: workspace.controller.machineId, rootPath: workspace.rootPath,
    });
}

export type CaptureScmComparisonParams<Input = ScmComparisonCaptureInput> = ScmComparisonReadHost & Readonly<{
    /** Retained comparison owner when evidence is read from a different Machine. */
    comparisonSessionId?: string;
    serverId?: string | null;
    scope?: ServerAccountScope;
    signal?: AbortSignal;
    shouldContinue?: () => boolean;
    input: Input;
}>;

export type ScmDiffSummaryGetExecutionRun = (
    sessionId: string,
    request: ExecutionRunGetRequest,
    opts?: Readonly<{ serverId?: string | null; scope?: ServerAccountScope; signal?: AbortSignal }>,
) => Promise<ExecutionRunGetResponse | { ok: false; error: string; errorCode?: string }>;

export type ScmDiffSummaryOperationsDeps = Readonly<{
    actionExecutor?: UiScmActionExecutor;
    getExecutionRun?: ScmDiffSummaryGetExecutionRun;
    nowMs?: () => number;
}>;

export type GenerateScmDiffSummaryParams = ScmDiffSummaryHost & Readonly<{
    key?: string;
    serverId?: string | null;
    scope?: ServerAccountScope;
    signal?: AbortSignal;
    shouldContinue?: () => boolean;
    isAccountCurrent?: () => boolean;
    /** Omitted lets host admission resolve the applied Session or executable default model. */
    backendTarget?: BackendTargetRefV2;
    input: ScmDiffSummaryGenerateInput;
    turnChangeSet?: TurnChangeSet;
    intent?: ScmDiffSummaryOperationIntent;
    settings?: Readonly<Record<string, unknown>>;
    catalogProfiles?: readonly ScmDiffSummaryCatalogProfile[];
    resolvedSelector?: Readonly<{ catalogId: string }>;
}>;

export type RefreshScmDiffSummaryRunParams = ScmDiffSummaryHost & Readonly<{
    key: string;
    serverId?: string | null;
    runId: string;
    progressMarkdown?: string | null;
    scope?: ServerAccountScope;
    signal?: AbortSignal;
    shouldContinue?: () => boolean;
    waitForOutput?: ExecutionRunGetRequest['waitForOutput'];
    waitForInputId?: string;
}>;

export type ScmDiffSummaryOperationResult = Readonly<{
    /** Saved result identity from this operation's acknowledgement, without last-known display fallback. */
    resultId?: string;
}> & (
    | Readonly<{ ok: true; key: string; runId: string | null; state: ScmDiffSummaryState; viewModel: ScmDiffSummaryViewModel }>
    | Readonly<{ ok: false; key: string; error: string; errorCode?: string; state: ScmDiffSummaryState; viewModel: ScmDiffSummaryViewModel }>);

type OperationError = Readonly<{ ok: false; error: string; errorCode?: string }>;

function readServerOptions(serverId: string | null | undefined): Readonly<{ serverId: string }> | undefined {
    const normalized = typeof serverId === 'string' ? serverId.trim() : '';
    return normalized ? { serverId: normalized } : undefined;
}

function readOperationError(value: unknown): OperationError | null {
    if (!value || typeof value !== 'object') return null;
    const record = value as Readonly<Record<string, unknown>>;
    if ((record.ok !== false && record.success !== false) || typeof record.error !== 'string') return null;
    return {
        ok: false,
        error: record.error,
        ...(typeof record.errorCode === 'string' ? { errorCode: record.errorCode } : {}),
    };
}

function readRunResponse(value: unknown): ExecutionRunGetResponse | null {
    if (!value || typeof value !== 'object') return null;
    const run = (value as Readonly<Record<string, unknown>>).run;
    if (!run || typeof run !== 'object' || typeof (run as Readonly<Record<string, unknown>>).runId !== 'string') {
        return null;
    }
    return value as ExecutionRunGetResponse;
}

function readStructuredOutput(response: ExecutionRunGetResponse): ScmDiffSummaryGenerateOutput | null {
    const latestToolResult = ScmDiffSummaryGenerateOutputSchema.safeParse(response.latestToolResult);
    if (latestToolResult.success) return latestToolResult.data;
    if (response.structuredMeta?.kind === EXECUTION_RUN_KIND_BY_INTENT.scm_diff_summary) {
        const payload = response.structuredMeta.payload;
        const parsed = ScmDiffSummaryGenerateOutputSchema.safeParse(payload);
        if (parsed.success) return parsed.data;
    }
    return null;
}

function readNonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function resolveSelectorCatalogId(params: GenerateScmDiffSummaryParams): string {
    const resolvedSettings = resolveScmDiffSummarySettings({
        storedSettings: params.settings ?? {},
        catalogProfiles: params.catalogProfiles ?? [],
    });
    if (resolvedSettings.modelOverride) return resolvedSettings.modelOverride.catalogId;

    const explicit = readNonEmptyString(params.resolvedSelector?.catalogId);
    if (explicit) return explicit;

    return params.backendTarget ? buildBackendTargetKeyV2(params.backendTarget) : 'default';
}

function buildRequestKey(params: GenerateScmDiffSummaryParams): string {
    const key = buildScmDiffSummaryRequestKey({
        sessionId: params.sessionId ?? null, ...(params.machineId ? { machineId: params.machineId } : {}),
        input: buildGenerateRequest(params),
        summarySchemaVersion: SCM_DIFF_SUMMARY_CACHE_SCHEMA_VERSION,
        resolvedSelector: { catalogId: resolveSelectorCatalogId(params) },
    });
    return params.scope ? `${serverAccountScopeKeySuffix(params.scope)}|${key}` : key;
}

function savedResultEntryKey(scopeKey: string, host: ScmDiffSummaryHost, cwd: string, resultId: string): string {
    return JSON.stringify([scopeKey, host.sessionId ?? null, host.machineId ?? null, cwd, 'saved', resultId]);
}

function hasDurableCheckpointHint(params: GenerateScmDiffSummaryParams): boolean {
    if (params.input.source.kind !== 'turnCheckpoint') return false;
    const checkpointReceiptId = (params.input.source.checkpointReceiptId ?? params.input.checkpointReceiptId)?.trim();
    const turn = params.turnChangeSet;
    const receipt = readCompletedScmDiffSummaryCheckpointReceipt(turn);
    return Boolean(receipt && turn && checkpointReceiptId === receipt.id
        && turn.sessionId === params.sessionId
        && (params.input.source.turnId ?? params.input.turnId) === turn.turnId);
}

/** Only a completed turn's durable final receipt can authorize automatic analysis. */
export function readCompletedScmDiffSummaryCheckpointReceipt(turn: TurnChangeSet | undefined): NonNullable<TurnChangeSet['repositoryCheckpoint']>['receipts'][number] | null {
    const checkpoint = turn?.repositoryCheckpoint;
    if (turn?.status !== 'completed' || !checkpoint || checkpoint.unavailableReason || !checkpoint.startRef?.trim() || !checkpoint.finalRef?.trim()) return null;
    return checkpoint.receipts.find((receipt) => receipt.id === 'checkpoint.finalized'
        && receipt.phase === 'turn-final' && receipt.ref?.trim() === checkpoint.finalRef?.trim()) ?? null;
}

function buildGenerateRequest(params: GenerateScmDiffSummaryParams): ScmDiffSummaryGenerateInput {
    const settings = resolveScmDiffSummarySettings({ storedSettings: params.settings ?? {}, catalogProfiles: params.catalogProfiles ?? [], uiLocale: getPreferredLanguage() });
    const override = settings.modelOverride?.catalogId;
    const outputLanguage = params.input.outputLanguage ?? settings.outputLanguage;
    const { modelSelector: requestedSelector, ...input } = params.input;
    const inheritsModel = !input.runnerChoice && (override || readScmDiffSummaryRunnerChoice(params.settings ?? {}));
    return {
        ...input,
        ...(outputLanguage ? { outputLanguage } : {}),
        investigateSurroundingFiles: params.input.investigateSurroundingFiles ?? settings.investigateSurroundingFiles,
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
        // Explicit Auto and an unset preference leave model selection to the host.
        ...(requestedSelector || inheritsModel ? { modelSelector: {
            ...(params.backendTarget ? { backendTargetKey: buildBackendTargetKeyV2(params.backendTarget) } : {}),
            ...(requestedSelector ?? settings.modelOverride?.modelSelector ?? (override?.startsWith('profile:') ? { profileId: override.slice('profile:'.length) } : override ? { backendTargetKey: override } : {})),
        } } : {}),
        ...(params.intent === 'regenerate' ? { cachePolicy: { mode: 'bypass' } } : {}),
    };
}

export function capturedScmFileReadKey(scope: ServerAccountScope | null, host: ScmComparisonReadHost | null,
    cwd: string, comparisonId: string | undefined, comparisonSessionId?: string): string {
    return JSON.stringify([scope?.serverId, scope?.accountId, host?.sessionId ?? comparisonSessionId,
        host?.sessionId ? undefined : host?.machineId, cwd, comparisonId, capturedScmWorkspaceKey(host)]);
}

export function createScmDiffSummaryOperations(deps: ScmDiffSummaryOperationsDeps = {}) {
    const actionContext = (params: CaptureScmComparisonParams | GenerateScmDiffSummaryParams | RefreshScmDiffSummaryRunParams) => ({
        ...(params.sessionId ? { defaultSessionId: params.sessionId, externalActionTarget: { kind: 'session' as const, sessionId: params.sessionId } }
            : { externalActionTarget: { kind: 'machine' as const, machineId: params.machineId! },
                executionRunTargetMachineId: params.machineId }),
        ...(params.scope ? { serverId: params.scope.serverId, expectedAccountId: params.scope.accountId }
            : params.serverId ? { serverId: params.serverId } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
    });
    const getExecutionRun = deps.getExecutionRun ?? sessionExecutionRunGet;
    const nowMs = deps.nowMs ?? Date.now;
    let state = createInitialScmDiffSummaryState();
    const openingCapturedFiles = new Map<string, { isCurrent: () => boolean; request: Promise<CapturedScmFileResponse> }>();
    const prefetchByRequestKey = new Map<string, Promise<ScmDiffSummaryOperationResult>>();
    const listeners = new Set<() => void>();
    const hostListeners = new Map<string, Set<() => void>>();

    const hostSubscriptionKey = (scopeKey: string | undefined, host: Readonly<{ sessionId: string | null; machineId?: string; cwd?: string }>) =>
        JSON.stringify(host.sessionId !== null ? [scopeKey, 'session', host.sessionId]
            : [scopeKey, 'machine', host.machineId, host.cwd]);
    const entrySubscriptionKey = (entry: ScmDiffSummaryEntry) => hostSubscriptionKey(entry.scopeKey,
        { sessionId: entry.sessionId, machineId: entry.machineId, cwd: entry.input.cwd });

    const setState = (next: ScmDiffSummaryState, changedKeys: readonly string[], capturedHosts: readonly string[] = []) => {
        if (Object.is(next, state)) return;
        const previous = state;
        state = next;
        const changedHosts = new Set(capturedHosts);
        if (hostListeners.size > 0) for (const key of changedKeys) {
            const before = previous.entriesByKey[key];
            const after = next.entriesByKey[key];
            if (before === after) continue;
            if (before) changedHosts.add(entrySubscriptionKey(before));
            if (after) changedHosts.add(entrySubscriptionKey(after));
        }
        for (const listener of listeners) listener();
        for (const host of changedHosts) for (const listener of hostListeners.get(host) ?? []) listener();
    };

    const getState = () => state;
    const subscribe = (listener: () => void) => {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    };

    const subscribeHost = (host: Readonly<{ sessionId: string }> | Readonly<{ machineId: string; cwd: string }>,
        scopeKey: string, listener: () => void) => {
        const key = hostSubscriptionKey(scopeKey, 'sessionId' in host ? host : { ...host, sessionId: null });
        let subscriptions = hostListeners.get(key);
        if (!subscriptions) { subscriptions = new Set(); hostListeners.set(key, subscriptions); }
        subscriptions.add(listener);
        return () => {
            subscriptions.delete(listener);
            if (subscriptions.size === 0) hostListeners.delete(key);
        };
    };

    const captureComparison = async (params: CaptureScmComparisonParams): Promise<ScmComparisonCaptureResult> => {
        const current = () => !params.signal?.aborted && params.shouldContinue?.() !== false;
        const retired = (): ScmComparisonCaptureResult => ({ success: false,
            error: 'The captured Account or Session retired.', errorCode: 'SCM_DIFF_SUMMARY_SCOPE_RETIRED' });
        if (!current()) return retired();
        const sessionId = params.sessionId ?? params.comparisonSessionId;
        const request = { ...params.input, projection: params.input.projection ?? { kind: 'index' as const },
            ...(params.workspace ? { workspace: params.workspace } : {}),
            ...(sessionId ? { sessionId } : {}) };
        const result = await invokeUiScmAction({ actionId: 'scm.diffSummary.capture', input: request,
            schema: ScmComparisonCaptureOutputSchema, context: actionContext(params), executor: deps.actionExecutor,
            shouldContinue: current });
        if (!current()) return retired();
        const refusal = readUiScmActionFailure(result);
        if (refusal) { const { ok: _ok, ...failure } = refusal; return { ...failure, success: false }; }
        const parsed = ScmComparisonCaptureOutputSchema.safeParse(result);
        if (parsed.success) return parsed.data;
        const error = readOperationError(result);
        return { success: false, error: error?.error ?? 'Unsupported SCM comparison capture response', ...(error?.errorCode ? { errorCode: error.errorCode } : {}) };
    };

    const readCapturedFile = async (params: CaptureScmComparisonParams<Readonly<{
        cwd: string; comparisonId: string; source: ScmComparisonSource; path: string;
    }>>): Promise<CapturedScmFileResponse> => {
        const current = () => !params.signal?.aborted && params.shouldContinue?.() !== false;
        const sessionId = params.sessionId ?? params.comparisonSessionId;
        const result = await invokeUiScmAction({ actionId: 'scm.diff.file',
            input: { cwd: params.input.cwd, ...(params.workspace ? { workspace: params.workspace } : {}),
                captured: { comparisonId: params.input.comparisonId,
                source: params.input.source, path: params.input.path,
                ...(sessionId ? { sessionId } : {}) } },
            schema: ScmDiffFileResponseSchema, context: actionContext(params), executor: deps.actionExecutor,
            shouldContinue: current });
        if (!result.success && result.errorCode === SCM_OPERATION_ERROR_CODES.TOO_LARGE) {
            return { ...result, error: t('files.fileTooLargeToPreview') };
        }
        const refusal = readUiScmActionFailure(result);
        if (refusal) { const { ok: _ok, ...failure } = refusal; return { ...failure, success: false }; }
        const parsed = ScmDiffFileResponseSchema.safeParse(result);
        if (parsed.success) return parsed.data;
        const failure = readOperationError(result);
        return { success: false, error: failure?.error ?? 'Captured file evidence is unavailable',
            errorCode: failure?.errorCode ?? 'invalid_action_output' };
    };

    // Cards share the outstanding read even if one unmounts before its reply.
    const openCapturedFile = (lifetime: ServerAccountScopeLifetime, params: CaptureScmComparisonParams<Readonly<{
        cwd: string; comparisonId: string; source: ScmComparisonSource; path: string;
    }>>, deferredFile: ScmComparisonFile): Promise<CapturedScmFileResponse> => {
        const owner = readServerAccountScopeOwnerLifetime(lifetime);
        const { cwd, comparisonId, path } = params.input;
        const key = capturedScmFileReadKey(owner.scope, params, cwd, comparisonId, params.comparisonSessionId);
        const unavailable = { success: false as const, errorCode: 'result_unavailable' };
        if (!owner.isCurrent()) return Promise.resolve(unavailable);
        const existing = state.capturedFilesByKey?.[key]?.files.get(path);
        if (existing?.evidence.state === 'available') return Promise.resolve({ success: true, diff: existing.evidence.unifiedDiff, capturedFile: existing });
        const operationKey = JSON.stringify([key, path]);
        const pending = openingCapturedFiles.get(operationKey);
        if (pending?.isCurrent()) return pending.request;
        const request = readCapturedFile({ ...params, scope: owner.scope, signal: undefined, shouldContinue: owner.isCurrent })
            .then((result) => {
                if (!owner.isCurrent()) return unavailable;
                if (!result.success) return result;
                if (result.capturedFile?.path === path) {
                    retainCapturedFile(lifetime, { ...params, cwd }, key, result.capturedFile);
                } else if (!result.capturedFile && typeof result.diff === 'string') {
                    retainCapturedFile(lifetime, { ...params, cwd }, key,
                        { ...deferredFile, evidence: { state: 'available', unifiedDiff: result.diff } });
                } else {
                    return unavailable;
                }
                return result;
            })
            .finally(() => {
                if (openingCapturedFiles.get(operationKey)?.request === request) openingCapturedFiles.delete(operationKey);
            });
        openingCapturedFiles.set(operationKey, { isCurrent: owner.isCurrent, request });
        return request;
    };

    const generateFromUserAction = async (params: GenerateScmDiffSummaryParams): Promise<ScmDiffSummaryOperationResult> => {
        // Capture the effective language once for admission and publication.
        params = { ...params, input: buildGenerateRequest(params) };
        const key = params.key ?? buildRequestKey(params);
        const current = () => !params.signal?.aborted && params.shouldContinue?.() !== false;
        const retired = (): ScmDiffSummaryOperationResult => ({
            ok: false, key, error: 'The captured Account or Session retired.',
            errorCode: 'SCM_DIFF_SUMMARY_SCOPE_RETIRED', state, viewModel: selectScmDiffSummaryViewModel(state, key),
        });
        if (!current()) return retired();
        const intent = params.intent ?? 'generate';
        const requestedAtMs = nowMs();
        setState(applyScmDiffSummaryEvent(state, {
            type: 'request_started', key,
            sessionId: params.sessionId ?? null, ...(params.machineId ? { machineId: params.machineId } : {}),
            scopeKey: params.scope ? serverAccountScopeKeySuffix(params.scope) : undefined,
            actionId: SCM_DIFF_SUMMARY_GENERATE_ACTION_ID, input: params.input,
            runId: null, requestedAtMs, intent,
        }), [key]);
        const startedEntry = state.entriesByKey[key];
        const generated = await invokeUiScmAction({ actionId: params.input.pullRequestDraft ? 'scm.diffSummary.draftPullRequest' : 'scm.diffSummary.generate', input: buildGenerateRequest(params),
            schema: ScmDiffSummaryGenerateOutputSchema, context: actionContext(params), executor: deps.actionExecutor,
            shouldContinue: current });
        const parsed = ScmDiffSummaryGenerateOutputSchema.safeParse(generated);
        const output = parsed.success ? parsed.data : null;
        const viewCurrent = current();
        const ownsEntry = state.entriesByKey[key] === startedEntry;
        if (!output || (!output.success && !viewCurrent && !output.resultId)) {
            const error = readOperationError(generated) ?? { ok: false, error: 'Unsupported diff-summary generate response' };
            if (ownsEntry && (viewCurrent || params.isAccountCurrent?.() === true)) {
                setState(applyScmDiffSummaryEvent(state, {
                    type: 'request_failed',
                    key,
                    sessionId: params.sessionId ?? null, ...(params.machineId ? { machineId: params.machineId } : {}),
                    scopeKey: params.scope ? serverAccountScopeKeySuffix(params.scope) : undefined,
                    actionId: SCM_DIFF_SUMMARY_GENERATE_ACTION_ID,
                    input: params.input,
                    error: error.error,
                    ...(error.errorCode ? { errorCode: error.errorCode } : {}),
                    failedAtMs: nowMs(),
                    intent,
                }), [key]);
            }
            return { ok: false, key, error: error.error, ...(error.errorCode ? { errorCode: error.errorCode } : {}), state,
                viewModel: selectScmDiffSummaryViewModel(state, key) };
        }
        // A retired view or an entry already updated by recovery keeps its own state.
        if (!viewCurrent || !ownsEntry) {
            const viewModel = selectScmDiffSummaryViewModel(state, key);
            return output.success
                ? { ok: true, key, resultId: output.resultId, runId: output.runId ?? null, state, viewModel }
                : { ok: false, key, resultId: output.resultId, error: output.error, errorCode: output.errorCode, state, viewModel };
        }

        const scopeKey = params.scope ? serverAccountScopeKeySuffix(params.scope) : undefined;
        let next = applyScmDiffSummaryEvent(state, {
            type: 'request_started',
            key,
            sessionId: params.sessionId ?? null, ...(params.machineId ? { machineId: params.machineId } : {}),
            scopeKey,
            actionId: SCM_DIFF_SUMMARY_GENERATE_ACTION_ID,
            input: params.input,
            runId: output.runId ?? null,
            structuredOutput: output,
            requestedAtMs,
            intent,
        });
        const restoredKey = scopeKey && output.comparison && output.resultId
            ? savedResultEntryKey(scopeKey, params, params.input.cwd, output.resultId)
            : null;
        const restored = restoredKey && restoredKey !== key ? next.entriesByKey[restoredKey] : undefined;
        // A saved-result hint can arrive before Start assigns its receipt to the request.
        if (restored?.savedResult) {
            if (output.success || (output.revision !== undefined && restored.savedResult.revision > output.revision)) {
                next = applyScmDiffSummaryEvent(next, {
                    type: 'saved_result', key, result: restored.savedResult, observedAtMs: restored.observedAtMs ?? nowMs(),
                });
            }
            const entriesByKey = { ...next.entriesByKey };
            delete entriesByKey[restored.key];
            next = { ...next, entriesByKey };
        }
        setState(next, restored ? [key, restored.key] : [key]);
        if (!output.success) {
            return { ok: false, key, resultId: output.resultId, error: output.error, errorCode: output.errorCode, state, viewModel: selectScmDiffSummaryViewModel(state, key) };
        }
        return {
            ok: true,
            key,
            resultId: output.resultId,
            runId: output.runId ?? null,
            state,
            viewModel: selectScmDiffSummaryViewModel(state, key),
        };
    };

    const prefetch = async (params: ScmDiffSummaryHost & Omit<GenerateScmDiffSummaryParams, 'intent'>): Promise<ScmDiffSummaryOperationResult> => {
        const key = params.key ?? buildRequestKey(params);
        const resolvedSettings = resolveScmDiffSummarySettings({
            storedSettings: params.settings ?? {},
            catalogProfiles: params.catalogProfiles ?? [],
        });
        if (!resolvedSettings.prefetch) {
            return {
                ok: false,
                key,
                error: 'SCM diff summary prefetch is disabled',
                errorCode: 'SCM_DIFF_SUMMARY_PREFETCH_DISABLED',
                state,
                viewModel: selectScmDiffSummaryViewModel(state, key),
            };
        }
        if (!hasDurableCheckpointHint(params)) {
            return {
                ok: false, key, error: 'SCM diff summary prefetch requires a durable checkpoint comparison',
                errorCode: 'SCM_DIFF_SUMMARY_PREFETCH_SOURCE_UNSUPPORTED', state,
                viewModel: selectScmDiffSummaryViewModel(state, key),
            };
        }
        if (params.signal?.aborted || params.shouldContinue?.() === false) {
            return { ok: false, key, error: 'The captured Account or Session retired.', errorCode: 'SCM_DIFF_SUMMARY_SCOPE_RETIRED', state,
                viewModel: selectScmDiffSummaryViewModel(state, key) };
        }
        const inFlight = prefetchByRequestKey.get(key);
        if (inFlight) return inFlight;
        const entry = state.entriesByKey[key];
        if (entry) {
            const viewModel = selectScmDiffSummaryViewModel(state, key);
            return entry.error
                ? { ok: false, key, error: entry.error.message, errorCode: entry.error.code, state, viewModel }
                : { ok: true, key, runId: entry.executionRunId, state, viewModel };
        }
        // Socket delivery, catch-up and remounts share the existing request identity.
        // A failed admission remains explicit state; only a user action retries it.
        const request = generateFromUserAction({ ...params, intent: 'generate' });
        prefetchByRequestKey.set(key, request);
        try { return await request; }
        finally { if (prefetchByRequestKey.get(key) === request) prefetchByRequestKey.delete(key); }
    };

    const refreshRun = async (params: RefreshScmDiffSummaryRunParams): Promise<ScmDiffSummaryOperationResult> => {
        const current = () => !params.signal?.aborted && params.shouldContinue?.() !== false;
        const retired = (): ScmDiffSummaryOperationResult => ({ ok: false, key: params.key,
            error: 'The captured Account or Session retired.', errorCode: 'SCM_DIFF_SUMMARY_SCOPE_RETIRED',
            state, viewModel: selectScmDiffSummaryViewModel(state, params.key) });
        if (!current()) return retired();
        const serverOptions = params.scope || params.signal
            ? { ...readServerOptions(params.serverId), ...(params.scope ? { scope: params.scope } : {}), ...(params.signal ? { signal: params.signal } : {}) }
            : readServerOptions(params.serverId);
        const request: ExecutionRunGetRequest = { runId: params.runId, includeStructured: true, includeLatestToolResult: false,
            ...(params.waitForOutput ? { waitForOutput: params.waitForOutput } : {}),
            ...(params.waitForInputId ? { waitForInputId: params.waitForInputId } : {}) };
        const response = params.machineId !== undefined
            ? await invokeUiScmAction({ actionId: 'execution.run.get', input: { sessionId: null, ...request },
                schema: ExecutionRunGetResponseSchema, context: actionContext(params), executor: deps.actionExecutor,
                shouldContinue: current })
            : serverOptions ? await getExecutionRun(params.sessionId, request, serverOptions)
                : await getExecutionRun(params.sessionId, request);
        if (!current()) return retired();
        const error = readOperationError(response);
        if (error) {
            // An observation refusal says nothing about generation or publication. In particular an
            // ended Session may no longer serve Run RPCs while its machine's saved result remains readable.
            return {
                ok: false,
                key: params.key,
                error: error.error,
                ...(error.errorCode ? { errorCode: error.errorCode } : {}),
                state,
                viewModel: selectScmDiffSummaryViewModel(state, params.key),
            };
        }
        const runResponse = readRunResponse(response);
        if (!runResponse) {
            return {
                ok: false,
                key: params.key,
                error: 'Unsupported diff-summary execution-run get response',
                state,
                viewModel: selectScmDiffSummaryViewModel(state, params.key),
            };
        }
        const run = runResponse.run as ExecutionRunPublicState;
        const structuredOutput = readStructuredOutput(runResponse);
        setState(applyScmDiffSummaryEvent(state, {
            type: 'run_snapshot',
            key: params.key,
            run,
            structuredOutput,
            progressMarkdown: params.progressMarkdown ?? null,
            observedAtMs: nowMs(),
        }), [params.key]);
        return {
            ok: true,
            key: params.key,
            runId: run.runId,
            state,
            viewModel: selectScmDiffSummaryViewModel(state, params.key),
        };
    };

    const retireScope = (scope: ServerAccountScope) => {
        const scopeKey = serverAccountScopeKeySuffix(scope);
        const removedKeys = Object.keys(state.entriesByKey).filter(key => state.entriesByKey[key]?.scopeKey === scopeKey);
        const captured = [...Object.values(state.capturedReadsByKey ?? {}), ...Object.values(state.capturedFilesByKey ?? {}),
            ...Object.values(state.reviewComparisonsByHostKey ?? {})]
            .filter(entry => entry.scopeKey === scopeKey);
        if (removedKeys.length === 0 && captured.length === 0) return;
        setState({ ...state,
            entriesByKey: Object.fromEntries(Object.entries(state.entriesByKey).filter(([, entry]) => entry.scopeKey !== scopeKey)),
            capturedReadsByKey: Object.fromEntries(Object.entries(state.capturedReadsByKey ?? {}).filter(([, entry]) => entry.scopeKey !== scopeKey)),
            capturedFilesByKey: Object.fromEntries(Object.entries(state.capturedFilesByKey ?? {}).filter(([, entry]) => entry.scopeKey !== scopeKey)),
            reviewComparisonsByHostKey: Object.fromEntries(Object.entries(state.reviewComparisonsByHostKey ?? {}).filter(([, entry]) => entry.scopeKey !== scopeKey)),
        }, removedKeys, captured.map(entry => entry.hostKey));
    };

    const retainCapturedFile = (lifetime: ServerAccountScopeLifetime, host: ScmDiffSummaryHost & Readonly<{ cwd: string }>, key: string, file: ScmComparisonFile) => {
        const owner = readServerAccountScopeOwnerLifetime(lifetime);
        if (!owner.isCurrent()) return;
        const previous = state.capturedFilesByKey?.[key];
        if (!previous) owner.onRetire(() => retireScope(owner.scope));
        const scopeKey = serverAccountScopeKeySuffix(owner.scope);
        const hostKey = hostSubscriptionKey(scopeKey, { ...host, sessionId: host.sessionId ?? null });
        setState({ ...state, capturedFilesByKey: { ...state.capturedFilesByKey,
            [key]: { scopeKey, hostKey, files: new Map(previous?.files).set(file.path, file) } } }, [], [hostKey]);
    };

    return {
        getState,
        subscribe,
        subscribeHost,
        captureComparison,
        readCapturedFile,
        generateFromUserAction,
        prefetch,
        refreshRun,
        getReviewComparison: (scope: ServerAccountScope, sessionId: string) => state.reviewComparisonsByHostKey?.[
            hostSubscriptionKey(serverAccountScopeKeySuffix(scope), { sessionId })]?.comparison ?? null,
        retainReviewComparison: (lifetime: ServerAccountScopeLifetime, sessionId: string, comparison: ScmReviewComparisonSelector) => {
            const owner = readServerAccountScopeOwnerLifetime(lifetime);
            if (!owner.isCurrent()) return;
            const scopeKey = serverAccountScopeKeySuffix(owner.scope);
            const hostKey = hostSubscriptionKey(scopeKey, { sessionId });
            const previous = state.reviewComparisonsByHostKey?.[hostKey];
            if (previous && JSON.stringify(previous.comparison) === JSON.stringify(comparison)) return;
            if (!previous) owner.onRetire(() => retireScope(owner.scope));
            setState({ ...state, reviewComparisonsByHostKey: { ...state.reviewComparisonsByHostKey,
                [hostKey]: { scopeKey, hostKey, comparison } } }, [], [hostKey]);
        },
        retainCapturedRead: (lifetime: ServerAccountScopeLifetime, host: ScmDiffSummaryHost & Readonly<{ cwd: string }>, key: string,
            update: (previous: CapturedScmRead | null) => CapturedScmRead | null) => {
            const owner = readServerAccountScopeOwnerLifetime(lifetime);
            if (!owner.isCurrent()) return;
            const previous = state.capturedReadsByKey?.[key]?.value ?? null;
            const value = update(previous);
            if (!value || value === previous) return;
            if (!previous) owner.onRetire(() => retireScope(owner.scope));
            const scopeKey = serverAccountScopeKeySuffix(owner.scope);
            const hostKey = hostSubscriptionKey(scopeKey, { ...host, sessionId: host.sessionId ?? null });
            setState({ ...state, capturedReadsByKey: { ...state.capturedReadsByKey,
                [key]: { scopeKey, hostKey, value } } }, [], [hostKey]);
        },
        retainCapturedFile,
        openCapturedFile,
        loadSavedResult: (params: ScmDiffSummaryHost & Readonly<{ scope: ServerAccountScope; cwd: string; result: ScmDiffSummaryResult;
            /** Inventory recency, so independent output readers cannot reorder saved results by load time. */
            savedAtMs?: number }>): string | null => {
            const output = params.result.output;
            // A refused Start still owns its captured evidence and receipt. Restore it so
            // the next explicit request uses regeneration rather than cached admission.
            if (!output.comparison) return null;
            const scopeKey = serverAccountScopeKeySuffix(params.scope);
            const existing = Object.values(state.entriesByKey).find((entry) => entry.scopeKey === scopeKey
                && entry.sessionId === (params.sessionId ?? null) && entry.machineId === params.machineId && entry.input.cwd === params.cwd && (entry.savedResult?.resultId ?? entry.latestOutput?.resultId) === params.result.resultId);
            const key = existing?.key ?? savedResultEntryKey(scopeKey, params, params.cwd, params.result.resultId);
            let next = state;
            if (!existing) next = applyScmDiffSummaryEvent(next, { type: 'request_started', key, scopeKey,
                sessionId: params.sessionId ?? null, ...(params.machineId ? { machineId: params.machineId } : {}), actionId: SCM_DIFF_SUMMARY_GENERATE_ACTION_ID,
                input: { cwd: params.cwd, source: output.comparison.source, outputs: output.requestedOutputs ?? ['walkthrough'] },
                runId: output.runId ?? null, structuredOutput: output, requestedAtMs: params.savedAtMs ?? nowMs(), intent: 'generate' });
            setState(applyScmDiffSummaryEvent(next, { type: 'saved_result', key, result: params.result, observedAtMs: nowMs() }), [key]);
            return key;
        },
        applySavedResult: (key: string, result: ScmDiffSummaryResult) => {
            setState(applyScmDiffSummaryEvent(state, { type: 'saved_result', key, result, observedAtMs: nowMs() }), [key]);
        },
        deleteSavedResults: (scope: ServerAccountScope, resultIds: readonly string[]) => {
            const scopeKey = serverAccountScopeKeySuffix(scope);
            const ids = new Set(resultIds);
            const removedKeys: string[] = [];
            const entries = Object.entries(state.entriesByKey).filter(([key, entry]) => {
                const resultId = entry.savedResult?.resultId ?? entry.latestOutput?.resultId;
                if (entry.scopeKey !== scopeKey || !resultId || !ids.has(resultId)) return true;
                removedKeys.push(key);
                return false;
            });
            if (removedKeys.length > 0) setState({ ...state, entriesByKey: Object.fromEntries(entries) }, removedKeys);
        },
        retireScope,
    } as const;
}

const defaultOperations = createScmDiffSummaryOperations();

export const generateScmDiffSummaryFromUserAction = defaultOperations.generateFromUserAction;
export const captureScmComparisonForSession = defaultOperations.captureComparison;
export const readCapturedScmFileForSession = defaultOperations.readCapturedFile;
export const openCapturedScmFile = defaultOperations.openCapturedFile;
export const refreshScmDiffSummaryRun = defaultOperations.refreshRun;
export const applySavedScmDiffSummaryResult = defaultOperations.applySavedResult;
export const loadSavedScmDiffSummaryResult = defaultOperations.loadSavedResult;
export const deleteSavedScmDiffSummaryResults = defaultOperations.deleteSavedResults;
export const retireScmDiffSummaryScope = defaultOperations.retireScope;
export const prefetchScmDiffSummary = defaultOperations.prefetch;
export const getScmDiffSummaryState = defaultOperations.getState;
export const retainCapturedScmRead = defaultOperations.retainCapturedRead;
export const retainCapturedScmFile = defaultOperations.retainCapturedFile;
export const getScmReviewComparison = defaultOperations.getReviewComparison;
export const retainScmReviewComparison = defaultOperations.retainReviewComparison;
export const subscribeScmDiffSummaryState = defaultOperations.subscribe;
export const subscribeScmDiffSummaryHostState = defaultOperations.subscribeHost;

export function getScmDiffSummaryOperationState(state: ScmDiffSummaryState, key: string, output?: ScmDiffSummaryOutputKind): ScmDiffSummaryViewModel {
    return selectScmDiffSummaryViewModel(state, key, output);
}
