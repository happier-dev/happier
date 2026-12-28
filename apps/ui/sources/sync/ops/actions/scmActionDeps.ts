import { buildFileDiffRequest } from '@/scm/diff/fetchUnifiedDiffForPath';
import { getActionSpec, requiresExplicitScmMachineTarget, isScmDiffSummaryRunAction } from '@happier-dev/protocol/actions/actionSpecs';
import { getScmRpcSideEffectClass, type ScmCommitCreateActionInput } from '@happier-dev/protocol/actions/scmGitActionSpecs';
import { SCM_HOSTING_REPOSITORY_RESOLVE_ADDRESS_ACTION_ID_V1, SCM_WORKTREE_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/scmActionIdsV1';
import { parseScmHostingRepositoryAddressV1, projectScmHostingRepositoryAddressV1, type ScmHostingRepositoryResolveAddressRequestV1 } from '@happier-dev/protocol/scm/repositoryClone';
import { ScmDiffSummaryResultClearInputSchema, ScmDiffSummaryResultResponseSchema } from '@happier-dev/protocol/scm/diffSummaryResult';
import { ScmWorktreeRemoveResponseSchema } from '@happier-dev/protocol/scm/worktrees';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import { executeScmDiffSummaryClear } from '@happier-dev/protocol/scm';
import { ScmComparisonCaptureOutputSchema, ScmReviewedMarkInputSchema, ScmReviewedUnmarkInputSchema, buildScmReviewedMarksKey, createScmReviewedMarksRecordPort, buildScmComparisonSourceKey, buildScmReviewScopeId, buildReviewUnits, ScmStatusSnapshotResponseSchema, ScmDiffFileResponseSchema, type ScmReviewedMarksSource } from '@happier-dev/protocol/scm';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { ScmComparison, ScmReviewedUnmarkInput } from '@happier-dev/protocol/scm';
import { RPC_METHODS, resolveSocketRpcSessionAuthorization } from '@happier-dev/protocol/rpc';
import { runMachineScmRpcWithFallback } from '@/sync/ops/scm/machineScm';
import { resolveSessionScmRequestTarget, runSessionScmRpc } from '@/sync/ops/sessionScm';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import type { SessionMachineControlTarget } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import type { LazyActionAccountContext } from './actionAccountContext';
import { createAccountKvJsonTransport } from '@/sync/ops/account/accountKvJsonTransport';
import { scmReviewComparisonMatchesSource } from '@/sync/domains/scm/diffSummary/selection';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { createUiAccountAction } from './accountActionDeps';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { ActionOperationAcceptedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACTION_OPERATION_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { ActionOperationGetV1ResponseSchema, readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';

/** Admission and schemas belong to Actions; repository policy belongs to SCM. */
export function createUiScmAction(
    account?: LazyActionAccountContext,
    options?: Readonly<{
        onDispatched?: () => void;
        readSessionTarget?: (sessionId: string, signal?: AbortSignal) => Promise<Readonly<{ target: SessionMachineControlTarget | null }>>;
    }>,
): NonNullable<ActionExecutorDeps['scmActionExecute']> {
    const requesterAction = account ? createUiAccountAction({ account }) : null;
    const writeReviewedMarks = async (evidence: ScmComparison | ScmReviewedMarksSource,
        selection: ScmReviewedUnmarkInput, reviewed: boolean, context: ActionExecutorContext) => {
        if (!account) return { success: false as const, errorCode: 'reviewed_marks_unavailable', error: 'Captured Account credentials are required for personal reviewed marks.' };
        try {
            const { encryption } = await account.resolveAccountEncryption();
            account.assertCurrent();
            const shouldContinue = () => { try { account.assertCurrent(); throwIfAborted(context.signal); return true; } catch { return false; } };
            const scope = 'id' in evidence ? { repositoryRootPath: evidence.repository.rootPath, source: evidence.source } : evidence;
            const transport = createAccountKvJsonTransport({ key: buildScmReviewedMarksKey(buildScmReviewScopeId(scope)), credentials: account.credentials,
                request: account.request, encryption, shouldContinue });
            const port = createScmReviewedMarksRecordPort('id' in evidence ? { comparison: evidence, transport } : { source: evidence, transport });
            const result = await ('reset' in selection ? port.clear() : 'changeKeys' in selection ? port.setReviewedKeys(selection.changeKeys, reviewed)
                : port.setReviewed(selection.changeRefs, reviewed));
            account.assertResultCurrent('write');
            return result;
        } catch (error) {
            return { success: false as const, errorCode: error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                ? error.code : 'reviewed_marks_unavailable', error: error instanceof Error ? error.message : 'Reviewed marks are unavailable' };
        }
    };
    return async ({ actionId, input, context, executeCanonicalAction }) => {
        throwIfAborted(context.signal);
        account?.assertCurrent();
        const method = getActionSpec(actionId).bindings?.rpcMethod;
        if (!method) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };

        // The canonical Action owner has already parsed this family's request schema.
        const { workspace, ...request } = input as Readonly<{
            cwd?: string; backendPreference?: unknown; destinationParentPath?: string; resultId?: string;
            workspace?: ScmCommitCreateActionInput['workspace'];
        }>;
        // Saved records retain their captured repository. Session transport proves the record's
        // Session scope; its current workspace is not the address of an earlier publication.
        const addressesSavedResult = actionId.startsWith('scm.diffSummary.') && typeof request.resultId === 'string';
        const serverId = account?.serverId ?? context.serverId;
        const accountId = account?.accountId ?? context.runtimeAccountId;
        const target = context.externalActionTarget;
        if (workspace && (target?.kind !== 'machine' || target.machineId !== workspace.controller.machineId || context.defaultSessionId)) {
            return { ok: false, errorCode: 'invalid_input', error: 'invalid_input' };
        }
        // A Session that just started, or that no page opened, isn't in the App yet; then its Home says where it works.
        const readUnopenedTarget = async (sessionId: string) => readMachineControlTargetForSession({ sessionId, serverId: serverId ?? '',
            ...(accountId ? { accountId } : {}) }) ? { target: null }
            : await options?.readSessionTarget?.(sessionId, context.signal).catch(error => {
                if (!(error instanceof SessionSnapshotReadError)) throw error;
                return { ok: false as const, errorCode: error.errorCode, error: error.errorCode };
            });
        const finish = (result: unknown) => {
            const effectClass = getActionSpec(actionId).sideEffectClass;
            account?.assertResultCurrent(effectClass);
            // Transport/admission failures are Action failures, not members of Git's
            // closed result vocabulary. Keep their code outside domain output parsing.
            if (getScmRpcSideEffectClass(method) === 'read' && result && typeof result === 'object' && 'actionErrorCode' in result
                && typeof result.actionErrorCode === 'string') {
                return readActionFailureEnvelope({ ...result, ok: false, errorCode: result.actionErrorCode,
                    error: 'error' in result && typeof result.error === 'string' ? result.error : result.actionErrorCode })!;
            }
            return result;
        };
        if (actionId === 'scm.diffSummary.reviewed.mark' || actionId === 'scm.diffSummary.reviewed.unmark') {
            if (!account) return { success: false, errorCode: 'reviewed_marks_unavailable', error: 'Captured Account credentials are required for personal reviewed marks.' };
            const selection = (actionId === 'scm.diffSummary.reviewed.mark' ? ScmReviewedMarkInputSchema : ScmReviewedUnmarkInputSchema).parse(input);
            const sessionId = target?.kind === 'session' ? target.sessionId : target?.kind === 'machine' ? undefined : context.defaultSessionId;
            if (!sessionId && target?.kind !== 'machine') return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
            if ('v' in selection && sessionId && selection.sessionId && selection.sessionId !== sessionId) {
                return { success: false, errorCode: 'reviewed_marks_unavailable', error: 'The captured comparison does not belong to the selected Session.' };
            }
            const read = <T extends Readonly<{ cwd: string }>>(readMethod: string, payload: T) => target?.kind === 'machine'
                ? runMachineScmRpcWithFallback(target.machineId, readMethod, payload, { serverId, accountId, signal: context.signal })
                : runSessionScmRpc(sessionId!, readMethod, addressesSavedResult ? payload : { ...payload, cwd: undefined }, serverId, context.signal, accountId);
            const evidence = await (async () => {
                if ('v' in selection && !selection.comparisonId) {
                    if (selection.source.kind !== 'workingTree') return null;
                    const response = ScmStatusSnapshotResponseSchema.safeParse(await read(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: selection.cwd }));
                    account.assertCurrent();
                    if (!response.success || !response.data.success || !response.data.snapshot) return null;
                    const snapshot = response.data.snapshot;
                    const repositoryRootPath = snapshot.repo.rootPath;
                    if (repositoryRootPath === null || repositoryRootPath !== selection.cwd) return null;
                    if ('reset' in selection) return { repositoryRootPath, source: selection.source, changeKeys: [] } satisfies ScmReviewedMarksSource;
                    const groups = await Promise.all(snapshot.entries.map(async entry => (await Promise.all(snapshot.capabilities.supportedDiffAreas.map(async area => {
                        const request = buildFileDiffRequest({ path: entry.path, diffArea: area, file: { oldPath: entry.previousPath ?? undefined } });
                        const diff = ScmDiffFileResponseSchema.safeParse(await read(RPC_METHODS.SCM_DIFF_FILE, { cwd: selection.cwd, ...request }));
                        account.assertCurrent();
                        if (!diff.success || !diff.data.success) throw new Error('Live change evidence is unavailable.');
                        const layer = area === 'both' ? 'combined' : area === 'included' ? 'staged' : entry.kind === 'untracked' ? 'untracked' : 'unstaged';
                        return buildReviewUnits(entry.path, layer, diff.data.diff ?? '').map(unit => unit.key);
                    }))).flat()));
                    return { repositoryRootPath, source: selection.source, changeKeys: groups.flat() } satisfies ScmReviewedMarksSource;
                }
                if ('v' in selection && selection.comparisonId) {
                    const captured = ScmComparisonCaptureOutputSchema.safeParse(await read(RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE, {
                        cwd: selection.cwd, comparisonId: selection.comparisonId, source: selection.source,
                        ...(sessionId ?? selection.sessionId ? { sessionId: sessionId ?? selection.sessionId } : {}),
                    }));
                    account.assertCurrent();
                    if (!captured.success || !captured.data.success || captured.data.comparison.id !== selection.comparisonId
                        || captured.data.comparison.repository.rootPath !== selection.cwd) return null;
                    const evidence = captured.data;
                    const retainedSelectors = { cwd: selection.cwd,
                        sessionId: evidence.comparison.source.kind === 'turnCheckpoint' ? evidence.comparison.source.sessionId : undefined,
                        turnId: evidence.metadata.turnId,
                        checkpointReceiptId: evidence.metadata.checkpointReceiptId, turnEvidenceMode: evidence.metadata.turnEvidenceMode };
                    const sourceMatches = selection.source.kind === 'turnCheckpoint'
                        ? buildScmComparisonSourceKey({ ...retainedSelectors, source: selection.source })
                            === buildScmComparisonSourceKey({ ...retainedSelectors, source: evidence.comparison.source })
                        : scmReviewComparisonMatchesSource(selection.source, evidence.comparison.source, evidence.comparison);
                    if (!sourceMatches) return null;
                    return captured.data.comparison;
                }
                if (!('resultId' in selection)) return null;
                const saved = ScmDiffSummaryResultResponseSchema.safeParse(await read(RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ,
                    { cwd: selection.cwd, resultId: selection.resultId }));
                account.assertCurrent();
                return saved.success && saved.data.success && saved.data.result.resultId === selection.resultId
                    && saved.data.result.output.comparison?.repository.rootPath === selection.cwd ? saved.data.result.output.comparison : null;
            })();
            if (!evidence) return { success: false, errorCode: 'reviewed_marks_unavailable', error: 'The selected change evidence is unavailable for this caller.' };
            return writeReviewedMarks(evidence, selection, actionId === 'scm.diffSummary.reviewed.mark', context);
        }
        if (actionId === SCM_HOSTING_REPOSITORY_RESOLVE_ADDRESS_ACTION_ID_V1 && context.surface === 'ui' && !target) {
            const [{ githubHostingProviderAdapter }, { parseScmRemoteUrl }] = await Promise.all([
                import('@happier-dev/plugins-scm-github/repository-directory'),
                import('@happier-dev/plugin-sdk/scm'),
            ]);
            throwIfAborted(context.signal);
            const { address } = input as ScmHostingRepositoryResolveAddressRequestV1;
            const remote = parseScmHostingRepositoryAddressV1(address, parseScmRemoteUrl);
            return finish(remote.kind === 'remote' ? projectScmHostingRepositoryAddressV1(remote,
                githubHostingProviderAdapter.detectRemote({ remoteName: null, remoteUrl: remote.url })) : remote);
        }
        const machineInventory = requiresExplicitScmMachineTarget(actionId);
        if (machineInventory && target?.kind !== 'machine') return { ok: false, errorCode: 'machine_not_selected', error: 'machine_not_selected' };
        if (isScmDiffSummaryRunAction(actionId) || actionId === SCM_WORKTREE_REMOVE_ACTION_ID_V1) {
            if (!requesterAction) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
            let requesterContext = context;
            let requesterInput = input;
            if (target?.kind === 'machine') {
                if (!target.machineId.trim() || !request.cwd?.trim()) return { ok: false, errorCode: 'invalid_input', error: 'invalid_input' };
            } else {
                const sessionId = target?.kind === 'session' ? target.sessionId : context.defaultSessionId;
                if (!sessionId) return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
                const opened = await readUnopenedTarget(sessionId);
                if (opened && 'ok' in opened) return opened;
                const resolved = resolveSessionScmRequestTarget(sessionId, method, addressesSavedResult ? request : { ...request, cwd: undefined }, serverId, accountId, opened?.target);
                if (!resolved.ok) return { ok: false, errorCode: resolved.failure.errorCode, error: resolved.failure.error };
                requesterContext = { ...context, defaultSessionId: sessionId, externalActionTarget: {
                    kind: 'machine', machineId: resolved.machineId, project: { machineId: resolved.machineId, directory: resolved.cwd },
                } };
                requesterInput = { ...request, cwd: resolved.cwd,
                    ...(actionId === 'scm.diffSummary.generate' || actionId === 'scm.diffSummary.draftPullRequest' ? { sessionId } : {}) };
            }
            options?.onDispatched?.();
            const result = await requesterAction({ actionId, input: requesterInput, context: requesterContext });
            if (actionId !== SCM_WORKTREE_REMOVE_ACTION_ID_V1 || !account) return result;
            const settleRemoval = async (result: unknown) => {
                const removal = ScmWorktreeRemoveResponseSchema.safeParse(result);
                if (!removal.success || !removal.data.success || !removal.data.removedWorkspace) return result;
                const forgotten = await createUiProjectAccountRowsClient(account).forgetWorkspace(removal.data.removedWorkspace, requesterContext);
                return forgotten.ok ? result : { ...removal.data, checkoutRowCleanupErrorCode: forgotten.errorCode };
            };
            const receipt = ActionOperationAcceptedResultSchema.safeParse(result);
            if (!receipt.success) return settleRemoval(result);
            const address = { serverId: account.serverId, machineId: receipt.data.machineId, operationId: receipt.data.operationId };
            const unavailable = { ok: false as const, errorCode: 'action_operation_unavailable', error: 'action_operation_unavailable' };
            const observed = await executeCanonicalAction(ACTION_OPERATION_GET_ACTION_ID_V1, address);
            if (!observed.ok) return observed;
            const found = ActionOperationGetV1ResponseSchema.safeParse(observed.result);
            if (!found.success || found.data.kind !== 'found') return unavailable;
            const alreadySettled = readActionOperationTerminalResultV1(found.data.operation);
            if (alreadySettled) return alreadySettled.ok ? settleRemoval(alreadySettled.result) : alreadySettled;
            if (found.data.operation.setupReview) {
                const { openActionOperationDetail } = await import('@/components/inbox/actionOperations/openActionOperationDetail');
                throwIfAborted(context.signal);
                account.assertCurrent();
                openActionOperationDetail({ serverId: address.serverId, snapshot: found.data.operation });
            }
            const settled = await executeCanonicalAction(ACTION_OPERATION_GET_ACTION_ID_V1, { ...address, waitForTerminal: true });
            if (!settled.ok) return settled;
            const completed = ActionOperationGetV1ResponseSchema.safeParse(settled.result);
            if (!completed.success || completed.data.kind !== 'found') return unavailable;
            actionOperationStore.mergeSnapshots({ serverId: address.serverId, snapshots: [completed.data.operation], snapshotComplete: true });
            const terminal = readActionOperationTerminalResultV1(completed.data.operation);
            return terminal?.ok ? settleRemoval(terminal.result) : terminal ?? unavailable;
        }
        if (target?.kind === 'machine') {
            const cwd = actionId === 'scm.repository.clone' ? request.destinationParentPath : request.cwd;
            if (!target.machineId.trim() || (!machineInventory && !cwd?.trim())) return { ok: false, errorCode: 'invalid_input', error: 'invalid_input' };
            if (actionId === 'scm.diffSummary.result.clear') {
                return executeScmDiffSummaryClear({ input: ScmDiffSummaryResultClearInputSchema.parse(input),
                    assertCurrent: () => { throwIfAborted(context.signal); account?.assertCurrent(); },
                    list: () => runMachineScmRpcWithFallback(target.machineId, RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST,
                        {}, { serverId, accountId, signal: context.signal }),
                    read: item => runMachineScmRpcWithFallback(target.machineId, RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ,
                        { cwd: item.cwd, resultId: item.resultId }, { serverId, accountId, signal: context.signal }),
                    delete: item => {
                        options?.onDispatched?.();
                        return runMachineScmRpcWithFallback(target.machineId, RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_DELETE,
                            { cwd: item.cwd, resultId: item.resultId, expectedRevision: item.expectedRevision }, { serverId, accountId, signal: context.signal });
                    },
                    clearReviewedMarks: (comparison, reset) => writeReviewedMarks(comparison, reset, false, context),
                });
            }
            options?.onDispatched?.();
            const result = await runMachineScmRpcWithFallback(target.machineId, method, request, {
                serverId, accountId, signal: context.signal,
                ...(workspace ? { workspace } : {}),
                ...(context.defaultSessionId && resolveSocketRpcSessionAuthorization(method)?.optionalSessionScope
                    ? { authorization: { kind: 'session.write', sessionId: context.defaultSessionId } } : {}),
            });
            return finish(result);
        }
        const sessionId = target?.kind === 'session' ? target.sessionId : context.defaultSessionId;
        if (!sessionId) return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
        // Live repository operations stay bound to the Session workspace. Saved result
        // operations address their record through the same Session-authorized transport.
        const sessionRequest = actionId === 'scm.repository.clone' || addressesSavedResult ? request : { ...request, cwd: undefined };
        const opened = await readUnopenedTarget(sessionId);
        if (opened && 'ok' in opened) return opened;
        options?.onDispatched?.();
        const result = await runSessionScmRpc(sessionId, method, sessionRequest, serverId, context.signal, accountId,
            actionId === 'scm.pullRequest.prepareWorktree' ? (resolved) => ({ ...resolved, sourcePath: resolved.cwd }) : undefined, opened?.target);
        return finish(result);
    };
}
