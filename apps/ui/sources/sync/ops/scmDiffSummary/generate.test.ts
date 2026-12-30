import { describe, expect, it, vi } from 'vitest';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createActionExecutor} from '@happier-dev/protocol/actions/actionExecutor';
import { ExecutionRunGetResponseSchema, type ExecutionRunPublicState} from '@happier-dev/protocol/execution/runs/responseSchemas';
import { type ActionExecutorDeps} from '@happier-dev/protocol/actions/executor/types';
import { type ScmComparison} from '@happier-dev/protocol/scm/comparison';
import { type ScmDiffSummaryGenerateInput, type ScmDiffSummaryGenerateOutput, type ScmDiffSummaryGenerateSuccess} from '@happier-dev/protocol/scm/diffSummary';
import { type TurnChangeSet } from '@happier-dev/protocol/sessions/changes/types';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES, RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { getScmDiffSummaryOperationState, type ScmDiffSummaryGenerateRpc } from './generate';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { answerScmRunMachineCustodyForTests, createScmDiffSummaryOperationsWithTransport as createScmDiffSummaryOperations } from '@/dev/testkit/harness/scmActionTransport';
import { getPreferredLanguage } from '@/text';
import { createUiScmAction } from '@/sync/ops/actions/scmActionDeps';
import { encodeScmDiffSummaryModelOverride, SCM_DIFF_SUMMARY_SETTING_KEYS } from '@happier-dev/protocol/actions/settings/scmDiffSummarySettings';
import { settingsParse } from '@/sync/domains/settings/settings';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { selectSessionScmWalkthroughKey } from '@/sync/domains/scm/diffSummary/selection';
import type { CapabilitiesDescribeResponse } from '@happier-dev/protocol/capabilities';
import { RpcError } from '@happier-dev/protocol/rpcErrors';

// Execution-run RPCs are network boundaries; keep all domain and envelope logic real.
vi.mock('@/sync/ops/sessionExecutionRuns', () => ({
    sessionExecutionRunGet: vi.fn(),
}));

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(machineRpc);
});
const { createUiExecutionRunActionDeps } = await import('@/sync/ops/actions/executionRunActionDeps');

const input = { cwd: '/repo', source: { kind: 'turnCheckpoint' }, turnId: 'turn_1', checkpointReceiptId: 'receipt_1' } satisfies ScmDiffSummaryGenerateInput;
const backendTarget = { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } as const;
const turnChangeSet = {
    sessionId: 'session_1', turnId: 'turn_1', seqRange: { startSeqInclusive: 1, endSeqInclusive: 2 }, status: 'completed',
    files: [{ filePath: 'src/a.ts', changeKind: 'modified', source: 'scm_checkpoint', confidence: 'exact', provider: 'checkpoint', unifiedDiff: 'fabricated client bytes' }],
    provider: 'checkpoint', derivedAt: 100,
    repositoryCheckpoint: { version: 1, scopeId: 'scope-1', baseRefSource: 'turn_start', contentConfidence: 'exact', attributionScope: 'shared_worktree',
        receipts: [{ id: 'checkpoint.diff_computed', ref: 'refs/happier/checkpoints/1' }] },
} satisfies TurnChangeSet;
const comparison = {
    id: 'comparison_1', source: input.source, repository: { rootPath: '/repo' }, endpoints: { before: 'before', after: 'after' },
    inventory: { state: 'complete', files: [], reasons: [] },
} satisfies ScmComparison;
const pending = {
    success: true, sourceKey: comparison.id, metadata: { source: input.source, sourceKey: comparison.id }, comparison,
    requestedOutputs: ['summary'], outputs: { summary: { state: 'pending' } },
    analysis: { suppliedChangeRefs: [], analysedChangeRefs: [], remainingChangeRefs: [] }, runId: 'run_1', resultId: 'result_1', revision: 0,
} satisfies ScmDiffSummaryGenerateSuccess;
const complete = { ...pending, outputs: { summary: { state: 'complete', value: { summaryMarkdown: 'Host summary', risks: ['No tests were run.'] } } } } satisfies ScmDiffSummaryGenerateSuccess;
const run = {
    runId: 'run_1', callId: 'call_1', sidechainId: 'sidechain_1', intent: 'scm_diff_summary', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 100,
} satisfies ExecutionRunPublicState;
const params = { sessionId: 'session_1', backendTarget, input, turnChangeSet };
const finalCheckpointParams = { ...params,
    input: { ...input, checkpointReceiptId: 'checkpoint.finalized' },
    turnChangeSet: { ...turnChangeSet, repositoryCheckpoint: { ...turnChangeSet.repositoryCheckpoint,
        startRef: 'refs/happier/checkpoints/start', finalRef: 'refs/happier/checkpoints/final',
        receipts: [{ id: 'checkpoint.finalized', phase: 'turn-final', ref: 'refs/happier/checkpoints/final' }],
    } },
    settings: { 'scm.diffSummary.prefetch': true },
} satisfies Parameters<ReturnType<typeof createScmDiffSummaryOperations>['prefetch']>[0];

describe('SCM diff summary operations', () => {
    it.each([
        { transportCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE, errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE },
        { transportCode: 'SOCKET_RPC_ABORTED', errorCode: 'COMMAND_CANCELLED' },
    ])('carries a captured-file $transportCode outcome through the real SCM Action and output parser', async ({ transportCode, errorCode }) => {
        machineRpc.mockRejectedValueOnce(new RpcError('Read stopped.', transportCode));
        const actionExecutor = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({
            scmActionExecute: createUiScmAction(),
        })));
        const ops = createScmDiffSummaryOperations({ actionExecutor });
        expect(await ops.readCapturedFile({ machineId: 'machine', input: { cwd: '/repo', comparisonId: 'a'.repeat(64),
            source: { kind: 'workingTree' }, path: 'a.ts' } }))
            .toMatchObject({ success: false, errorCode });
    });
    it('preserves a captured-file Action refusal code instead of dropping it during output parsing', async () => {
        const ops = createScmDiffSummaryOperations({ actionExecutor: createFrontDoorActionExecute({
            execute: async () => ({ ok: false, errorCode: 'target_unavailable', error: 'Machine unavailable.' }),
        }) });
        expect(await ops.readCapturedFile({ machineId: 'machine', input: { cwd: '/repo', comparisonId: 'a'.repeat(64),
            source: { kind: 'workingTree' }, path: 'a.ts' } }))
            .toMatchObject({ success: false, errorCode: 'target_unavailable' });
    });
    it('preserves an absent Session target refusal through real capture Action validation', async () => {
        const actionExecutor = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({ scmActionExecute: createUiScmAction() })));
        const ops = createScmDiffSummaryOperations({ actionExecutor });
        expect(await ops.captureComparison({ sessionId: 'unresolved-session', input: { cwd: '/repo',
            source: { kind: 'turnCheckpoint', sessionId: 'unresolved-session', turnId: 'turn-2', evidenceMode: 'reconciled' },
        } })).toMatchObject({ success: false, errorCode: RPC_ERROR_CODES.SESSION_MACHINE_CONTROL_UNAVAILABLE });
        const { createScmDiffSummaryResultOperations } = await import('./results');
        const results = createScmDiffSummaryResultOperations({ sessionId: 'unresolved-session', shouldContinue: () => true, actionExecutor });
        expect(await results.read({ cwd: '/repo', resultId: 'saved-result' }))
            .toMatchObject({ success: false, errorCode: RPC_ERROR_CODES.SESSION_MACHINE_CONTROL_UNAVAILABLE });
        const { runSessionScmRpc } = await import('@/sync/ops/sessionScm');
        const git = await runSessionScmRpc('unresolved-session', RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: '/repo' });
        expect(git).toMatchObject({ success: false, errorCode: 'BACKEND_UNAVAILABLE' });
        expect(git).not.toHaveProperty('ok');
    });
    it.each([
        { error: new Error('Machine connection closed'), errorCode: 'REPOSITORY_REFRESH_FAILED' },
        { error: Object.assign(new Error(RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE), {
            rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        }), errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE },
    ])('preserves a named-Turn capture transport refusal as $errorCode instead of invalid Action output', async ({ error, errorCode }) => {
        machineRpc.mockRejectedValueOnce(error);
        const actionExecutor = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({
            scmActionExecute: createUiScmAction(),
        })));
        const ops = createScmDiffSummaryOperations({ actionExecutor });
        expect(await ops.captureComparison({ machineId: 'machine', input: { cwd: '/repo',
            source: { kind: 'turnCheckpoint', sessionId: 'session', turnId: 'turn-2', evidenceMode: 'reconciled' },
        } })).toMatchObject({ success: false, errorCode });
    });
    it.each([
        ['invalid_parameters', 'invalidRequest', 'walkthrough.generationFailure.invalidRequest', 'reviewRequest'],
        ['MODEL_UNAVAILABLE', 'modelUnavailable', 'walkthrough.generationFailure.modelUnavailable', 'chooseModel'],
        ['target_unavailable', 'machineUnavailable', 'walkthrough.generationFailure.machineUnavailable', 'reconnectMachine'],
    ] as const)('retains the Machine refusal %s through Action admission and the generation view model', async (errorCode, reason, messageKey, nextAction) => {
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const homeId = 'srv_scm_refusal';
        const serverId = await homes.addHome({ name: 'SCM refusal', serverUrl: 'https://scm-refusal.test',
            serverIdentityId: homeId, accountId: 'requester', currentAccount: true });
        answerScmRunMachineCustodyForTests(homes, serverId, 'scm.diffSummary.generate',
            { homeId, accountId: 'requester', machineId: 'machine', installationId: 'installation' });
        const path = '/v1/actions/scm.diffSummary.generate';
        homes.answer(serverId, path, { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, actionId: 'scm.diffSummary.generate', requestId: request.envelope.requestId,
                execution: { ok: false, errorCode, error: errorCode } } };
        } });
        const account = await captureLazyActionAccountContext(serverId);
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const actionExecutor = createFrontDoorActionExecute(createDefaultActionExecutor({ presentUserActionConfirmation: async () => true }));
        const ops = createScmDiffSummaryOperations({ actionExecutor });
        try {
            const result = await ops.generateFromUserAction({ ...params, sessionId: undefined, machineId: 'machine',
                scope: account.accountLifetime.scope });
            expect(result).toMatchObject({ ok: false, errorCode, viewModel: { status: 'failed',
                error: { code: errorCode, reason, messageKey, nextAction, nextActionKey: expect.any(String) } } });
            expect(homes.requestsFor(path)).toHaveLength(1);
        } finally { account.dispose(); await homes.reset(); }
    });
    it('publishes canonical starting state before the generation Action settles', async () => {
        let resolve!: (output: ScmDiffSummaryGenerateOutput) => void;
        const ops = createScmDiffSummaryOperations({ generateSummary: () => new Promise(done => { resolve = done; }), nowMs: () => 123 });
        const admission = ops.generateFromUserAction({ ...params, key: 'admitting' });
        await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
        expect(getScmDiffSummaryOperationState(ops.getState(), 'admitting')).toMatchObject({ status: 'starting', executionRunId: null });
        resolve(pending);
        expect(await admission).toMatchObject({ ok: true, runId: 'run_1', viewModel: { status: 'running' } });
    });

    it('projects uncertain admission through strict Action output and saved-result restoration without offering an implicit retry', async () => {
        const { runId: _run, ...noRun } = pending;
        const output = { ...noRun, admission: 'outcomeUnknown' as const };
        const generate = vi.fn(async () => output);
        const ops = createScmDiffSummaryOperations({ generateSummary: generate });
        const response = await ops.generateFromUserAction(params);
        expect(response).toMatchObject({ ok: true, runId: null, viewModel: { status: 'unknown', admission: 'outcomeUnknown',
            resultId: pending.resultId, revision: 0, canRetry: false, executionRunId: null } });
        const reopened = createScmDiffSummaryOperations();
        const key = reopened.loadSavedResult({ cwd: '/repo', sessionId: params.sessionId, scope: { serverId: 'home', accountId: 'account' }, result: {
            resultId: pending.resultId, revision: 0, canUndo: false, output,
        } });
        expect(key && getScmDiffSummaryOperationState(reopened.getState(), key)).toMatchObject({ status: 'unknown', admission: 'outcomeUnknown', canRetry: false });
        reopened.applySavedResult(key!, { resultId: pending.resultId, revision: 1, canUndo: false, output: { ...pending, revision: 1 } });
        expect(getScmDiffSummaryOperationState(reopened.getState(), key!)).toMatchObject({ status: 'running', admission: null, executionRunId: pending.runId });
        expect(generate).toHaveBeenCalledTimes(1);
    });

    it('restores a refused admission into its existing request entry and preserves the latest failure', async () => {
        const failure = { ...pending, success: false as const, errorCode: 'SUMMARY_FAILED' as const,
            error: 'Start was refused', outputs: { summary: { state: 'failed' as const, reason: 'Start was refused' } } };
        const ops = createScmDiffSummaryOperations({ generateSummary: async () => failure });
        const scope = { serverId: 'home', accountId: 'account' };
        const admitted = await ops.generateFromUserAction({ ...params, scope });
        const key = ops.loadSavedResult({ cwd: '/repo', sessionId: params.sessionId, scope,
            result: { resultId: failure.resultId, revision: failure.revision, canUndo: false, output: failure } });
        expect(key).toBe(admitted.key);
        expect(Object.keys(ops.getState().entriesByKey)).toEqual([admitted.key]);
        expect(getScmDiffSummaryOperationState(ops.getState(), key!)).toMatchObject({ status: 'failed',
            savedResult: { resultId: failure.resultId }, error: { code: 'SUMMARY_FAILED', message: 'Start was refused', reason: 'generationFailed' } });
    });

    it('observes Machine output through the shared Run Action and caller-owned wait lifecycle', async () => {
        const response = ExecutionRunGetResponseSchema.parse({ run,
            structuredMeta: { kind: 'scm_diff_summary.v1', payload: complete } });
        machineRpc.mockImplementation(async (request) => {
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return { protocolVersion: 1,
                capabilities: [{ id: 'tool.executionRuns', kind: 'tool', protocol: {
                    version: 2, available: true, features: { detachedScope: true },
                } }], checklists: {},
            } satisfies CapabilitiesDescribeResponse;
            if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) return response;
            throw new Error(`Unregistered Run method: ${String(request.method)}`);
        });
        const scope = { serverId: 'native-home', accountId: 'native-account' };
        // Only external Machine RPC is substituted; Action and transport selection stay real.
        const actionExecutor = createFrontDoorActionExecute(createActionExecutor({
            ...createUiExecutionRunActionDeps(scope),
        } satisfies Partial<ActionExecutorDeps> as unknown as ActionExecutorDeps));
        const ops = createScmDiffSummaryOperations({ actionExecutor });
        const key = ops.loadSavedResult({ cwd: '/repo', machineId: 'native-machine', scope,
            result: { resultId: 'result_1', revision: 0, canUndo: false, output: pending } })!;
        const controller = new AbortController();
        const waitForOutput = { kind: 'review_walkthrough' as const, comparisonId: comparison.id, resultId: 'result_1', afterRevision: 0 };
        const refreshed = await ops.refreshRun({ machineId: 'native-machine', scope, key, runId: run.runId,
            waitForOutput, waitForInputId: 'native-input', signal: controller.signal });
        expect(refreshed.ok, refreshed.ok ? undefined : refreshed.error).toBe(true);
        expect(refreshed.viewModel.summaryMarkdown).toBe('Host summary');
        expect(machineRpc).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'native-machine', serverId: scope.serverId,
            method: SESSION_RPC_METHODS.EXECUTION_RUN_GET, operationTimeoutMs: null, signal: controller.signal,
            payload: { runId: run.runId, includeStructured: true, includeLatestToolResult: false, waitForInputId: 'native-input', waitForOutput } }));
    });
    it('sends the opt-in investigation preference through real Action admission while retaining explicit caller intent', async () => {
        const requests: ScmDiffSummaryGenerateInput[] = [];
        const ops = createScmDiffSummaryOperations({ generateSummary: async (_sessionId, request) => { requests.push(request); return pending; } });
        await ops.generateFromUserAction(params);
        await ops.generateFromUserAction({ ...params, settings: { 'scm.diffSummary.investigateSurroundingFiles': true } });
        await ops.generateFromUserAction({ ...params, input: { ...input, investigateSurroundingFiles: false },
            settings: { 'scm.diffSummary.investigateSurroundingFiles': true } });
        expect(requests.map(request => request.investigateSurroundingFiles)).toEqual([false, true, false]);
    });
    it('drafts a pull request description through its own Action, never the ordinary generate Action', async () => {
        const generate = vi.fn<ScmDiffSummaryGenerateRpc>(async () => pending);
        const draft = vi.fn<ScmDiffSummaryGenerateRpc>(async () => pending);
        const ops = createScmDiffSummaryOperations({ generateSummary: generate, draftPullRequest: draft });
        const branch = { cwd: '/repo', source: { kind: 'branch', head: 'feature', base: 'main' }, outputs: ['summary'] } satisfies ScmDiffSummaryGenerateInput;
        await ops.generateFromUserAction({ sessionId: 'session_1', input: { ...branch, pullRequestDraft: {} } });
        expect(draft).toHaveBeenCalledTimes(1);
        expect(draft.mock.calls[0]?.[1]).toMatchObject({ source: branch.source, pullRequestDraft: {} });
        expect(generate).not.toHaveBeenCalled();
        await ops.generateFromUserAction({ sessionId: 'session_1', input: branch });
        expect(generate).toHaveBeenCalledTimes(1);
        expect(draft).toHaveBeenCalledTimes(1);
    });
    it('sends the resolved prose language through real Action admission and separates its request', async () => {
        const requests: ScmDiffSummaryGenerateInput[] = [];
        const ops = createScmDiffSummaryOperations({ generateSummary: async (_sessionId, request) => { requests.push(request); return pending; } });
        const french = await ops.generateFromUserAction({ ...params, settings: { 'scm.diffSummary.outputLanguage': 'fr' } });
        const german = await ops.generateFromUserAction({ ...params, settings: { 'scm.diffSummary.outputLanguage': 'de' } });
        await ops.generateFromUserAction(params);
        expect(requests.map(request => request.outputLanguage)).toEqual(['fr', 'de', getPreferredLanguage()]);
        expect(french.key).not.toBe(german.key);
    });
    it('keeps workspace-native saved results separate from Sessions, Machines and Homes', () => {
        const ops = createScmDiffSummaryOperations();
        const scope = { serverId: 'home', accountId: 'account' };
        const result = { resultId: 'result_1', revision: 3, canUndo: true, output: { ...complete, revision: 3,
            comparison: { ...comparison, source: { kind: 'workingTree' as const } } } };
        const workspace = ops.loadSavedResult({ cwd: '/repo', machineId: 'machine', scope, result });
        const otherMachine = ops.loadSavedResult({ cwd: '/repo', machineId: 'other-machine', scope, result });
        const otherHome = ops.loadSavedResult({ cwd: '/repo', machineId: 'machine', scope: { ...scope, serverId: 'other-home' }, result });
        const session = ops.loadSavedResult({ cwd: '/repo', sessionId: 'machine', scope, result });
        expect(new Set([workspace, otherMachine, otherHome, session]).size).toBe(4);
        expect(ops.getState().entriesByKey[workspace!]).toMatchObject({ sessionId: null, machineId: 'machine' });
        ops.applySavedResult(workspace!, { ...result, revision: 4, output: { ...result.output, revision: 4 } });
        expect(getScmDiffSummaryOperationState(ops.getState(), otherMachine!).revision).toBe(3);
        expect(getScmDiffSummaryOperationState(ops.getState(), workspace!).revision).toBe(4);
    });
    it.each([false, true])('shows the saved proposal when restoration beats Start (terminal before Start: %s)', async (terminalBeforeStart) => {
        const scope = { serverId: 'home', accountId: 'account' };
        const source = { kind: 'workingTree' } as const;
        const captured = { ...comparison, source };
        const initial = { ...pending, comparison: captured, metadata: { ...pending.metadata, source },
            requestedOutputs: ['commitPlan'], outputs: { commitPlan: { state: 'pending' } } } satisfies ScmDiffSummaryGenerateSuccess;
        const finished = { ...initial, revision: 2, outputs: { commitPlan: { state: 'complete',
            value: { groups: [], leftOutChangeRefs: [] } } } } satisfies ScmDiffSummaryGenerateSuccess;
        const receipt = createDeferred<ScmDiffSummaryGenerateOutput>();
        const ops = createScmDiffSummaryOperations({ generateSummary: () => receipt.promise, nowMs: () => 10 });
        const generation = ops.generateFromUserAction({ sessionId: 'session_1', scope,
            input: { cwd: '/repo', source, outputs: ['commitPlan'] } });
        const load = (output: ScmDiffSummaryGenerateSuccess) => ops.loadSavedResult({ cwd: '/repo', sessionId: 'session_1', scope, savedAtMs: 20,
            result: { resultId: output.resultId!, revision: output.revision!, canUndo: false, output } });
        load(terminalBeforeStart ? finished : initial);
        receipt.resolve(initial);
        const generated = await generation;
        if (!terminalBeforeStart) load(finished);

        const state = ops.getState();
        const selected = selectSessionScmWalkthroughKey(state, 'session_1', source, 'commitPlan', serverAccountScopeKeySuffix(scope));
        expect(selected).toBe(generated.key);
        expect(Object.keys(state.entriesByKey)).toEqual([generated.key]);
        expect(getScmDiffSummaryOperationState(state, selected!, 'commitPlan')).toMatchObject({
            resultId: initial.resultId, revision: 2, status: 'succeeded', outputs: { commitPlan: { state: 'complete' } },
        });
    });
    it('keeps a saved result separate when another comparison returns no result ID', async () => {
        const scope = { serverId: 'home', accountId: 'account' };
        const { resultId, revision, ...receipt } = complete;
        const captured = { ...comparison, id: 'comparison_2' };
        const generatedOutput: ScmDiffSummaryGenerateSuccess = { ...receipt, comparison: captured,
            sourceKey: captured.id, metadata: { ...receipt.metadata, sourceKey: captured.id },
            outputs: { summary: { state: 'complete', value: { summaryMarkdown: 'New comparison summary' } } } };
        const ops = createScmDiffSummaryOperations({ generateSummary: async () => generatedOutput });
        const savedKey = ops.loadSavedResult({ cwd: '/repo', sessionId: params.sessionId, scope,
            result: { resultId, revision, canUndo: false, output: complete } });
        if (!savedKey) throw new Error('The saved result was not loaded');
        const saved = getScmDiffSummaryOperationState(ops.getState(), savedKey);

        const generated = await ops.generateFromUserAction({ ...params, scope });

        expect(generated).toMatchObject({ ok: true, key: expect.any(String) });
        expect(generated.key).not.toBe(savedKey);
        const state = ops.getState();
        expect(getScmDiffSummaryOperationState(state, savedKey)).toEqual(saved);
        expect(generated.resultId).toBeUndefined();
        expect(getScmDiffSummaryOperationState(state, generated.key)).toMatchObject({
            comparison: captured, resultId: null, savedResult: null, outputs: generatedOutput.outputs,
        });
    });
    it('passes the explicitly chosen text model on to generation', async () => {
        const generate = vi.fn<ScmDiffSummaryGenerateRpc>(async () => pending);
        const ops = createScmDiffSummaryOperations({ generateSummary: generate });
        const modelSelection = { agentTargetKey: buildBackendTargetKeyV2(backendTarget),
            providerConnectionId: null, modelId: 'unsupported-model' };
        const settings = settingsParse({ [SCM_DIFF_SUMMARY_SETTING_KEYS.runner]: { v: 1, modelSelection } });
        const catalogId = encodeScmDiffSummaryModelOverride({ modelSelection, modelId: modelSelection.modelId });
        const result = await ops.generateFromUserAction({ ...params, settings,
            catalogProfiles: [{ catalogId, title: 'Text model', structuredOutput: 'unsupported' }],
        });
        expect(result).toMatchObject({ ok: true });
        expect(generate.mock.calls[0]?.[1]).toMatchObject({ modelSelector: { modelId: modelSelection.modelId } });
    });
    it('consumes the shared picker preference as a canonical model selector rather than a raw backend key', async () => {
        const generate = vi.fn<ScmDiffSummaryGenerateRpc>(async () => pending);
        const ops = createScmDiffSummaryOperations({ generateSummary: generate });
        const modelSelection = { agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: null, modelId: 'catalog-model' };
        const settings = settingsParse({ [SCM_DIFF_SUMMARY_SETTING_KEYS.runner]: {
            v: 1, modelSelection, connectedServices: null,
        } });
        await ops.generateFromUserAction({ ...params, settings });
        expect(generate.mock.calls[0]?.[1]?.modelSelector).toMatchObject({ backendTargetKey: modelSelection.agentTargetKey,
            modelId: 'catalog-model', modelSelection, connectedServices: null });

        const runnerChoice = { v: 1, mode: 'auto' } as const;
        await ops.generateFromUserAction({ ...params, settings, intent: 'regenerate', input: { ...params.input, runnerChoice } });
        expect(generate.mock.calls[1]?.[1]).toMatchObject({ runnerChoice });
        expect(generate.mock.calls[1]?.[1]).not.toHaveProperty('modelSelector');
    });
    it('leaves an unset Account preference to executable host defaults without pinning the displayed catalog candidate', async () => {
        const generate = vi.fn<ScmDiffSummaryGenerateRpc>(async () => pending);
        const ops = createScmDiffSummaryOperations({ generateSummary: generate });
        const settings = settingsParse({ [SCM_DIFF_SUMMARY_SETTING_KEYS.runner]: { v: 1, mode: 'auto' } });
        await ops.generateFromUserAction({ ...params, settings });
        expect(generate.mock.calls[0]?.[1]).not.toHaveProperty('modelSelector');
    });
    it.each([false, true])('deletes only the owning Account result, including a refused admission before saved hydration (%s)', async refusedAdmission => {
        const output = refusedAdmission ? { ...complete, revision: 3, success: false as const, errorCode: 'SUMMARY_FAILED' as const,
            error: 'Start was refused', outputs: { summary: { state: 'failed' as const, reason: 'Start was refused' } } }
            : { ...complete, revision: 3 };
        const generate = vi.fn<ScmDiffSummaryGenerateRpc>(async () => output);
        const ops = createScmDiffSummaryOperations({ generateSummary: generate });
        const scope = { serverId: 'home', accountId: 'account' };
        const result = { resultId: 'result_1', revision: 3, canUndo: true, output };
        const key = refusedAdmission ? (await ops.generateFromUserAction({ ...params, scope })).key
            : ops.loadSavedResult({ cwd: '/repo', sessionId: 'session_1', scope, result });
        expect(key).not.toBeNull();
        expect(getScmDiffSummaryOperationState(ops.getState(), key!)).toMatchObject({ resultId: 'result_1', revision: 3,
            savedResult: refusedAdmission ? null : result });
        expect(generate).toHaveBeenCalledTimes(refusedAdmission ? 1 : 0);
        const otherScope = { serverId: 'home', accountId: 'other-account' };
        const otherKey = ops.loadSavedResult({ cwd: '/repo', sessionId: 'session_1', scope: otherScope, result });
        ops.deleteSavedResults(scope, ['result_1']);
        expect(ops.getState().entriesByKey[key!]).toBeUndefined();
        expect(ops.getState().entriesByKey[otherKey!]).toBeDefined();
        ops.retireScope(scope);
        expect(Object.keys(ops.getState().entriesByKey)).toEqual([otherKey]);
    });
    it.each([false, true])('does not notify readers for identical saved-result echoes but publishes same-revision progress (failed: %s)', failed => {
        const ops = createScmDiffSummaryOperations();
        const scope = { serverId: 'home', accountId: 'account' };
        const output = failed ? { ...complete, revision: 3, success: false as const, errorCode: 'SUMMARY_FAILED' as const,
            error: 'Start was refused', outputs: { summary: { state: 'failed' as const, reason: 'Start was refused' } } }
            : { ...complete, revision: 3 };
        const result = { resultId: 'result_1', revision: 3, canUndo: true, output };
        const key = ops.loadSavedResult({ cwd: '/repo', sessionId: 'session_1', scope, result })!;
        const original = ops.getState();
        const notifications = vi.fn();
        const unsubscribe = ops.subscribe(notifications);
        try {
            for (let index = 0; index < 10; index += 1) ops.applySavedResult(key, structuredClone(result));
            expect(notifications).not.toHaveBeenCalled();
            expect(ops.getState()).toBe(original);
            ops.applySavedResult(key, { ...result, canUndo: false });
            expect(notifications).toHaveBeenCalledTimes(1);
            expect(getScmDiffSummaryOperationState(ops.getState(), key).savedResult?.canUndo).toBe(false);
            ops.applySavedResult(key, { ...result, revision: 4, output: { ...result.output, revision: 4 } });
            expect(notifications).toHaveBeenCalledTimes(2);
            expect(getScmDiffSummaryOperationState(ops.getState(), key).revision).toBe(4);
        } finally {
            unsubscribe();
        }
    });
    it('notifies only the changed Account and host while preserving deletion, retirement and global consumers', () => {
        const ops = createScmDiffSummaryOperations();
        const scope = { serverId: 'home', accountId: 'account' };
        const otherScope = { serverId: 'home', accountId: 'other-account' };
        const result = { resultId: complete.resultId, revision: 0, canUndo: false, output: complete };
        const firstKey = ops.loadSavedResult({ cwd: '/repo', machineId: 'machine', scope, result })!;
        const secondResult = { ...result, resultId: 'other-checkout', output: { ...complete, resultId: 'other-checkout',
            comparison: { ...comparison, repository: { rootPath: '/other-repo' } } } };
        const secondKey = ops.loadSavedResult({ cwd: '/other-repo', machineId: 'machine', scope, result: secondResult })!;
        const otherKey = ops.loadSavedResult({ cwd: '/repo', machineId: 'machine', scope: otherScope, result })!;
        const first = vi.fn();
        const second = vi.fn();
        const other = vi.fn();
        const global = vi.fn();
        const unbind = [ops.subscribeHost({ machineId: 'machine', cwd: '/repo' }, serverAccountScopeKeySuffix(scope), first),
            ops.subscribeHost({ machineId: 'machine', cwd: '/other-repo' }, serverAccountScopeKeySuffix(scope), second),
            ops.subscribeHost({ machineId: 'machine', cwd: '/repo' }, serverAccountScopeKeySuffix(otherScope), other), ops.subscribe(global)];
        try {
            ops.applySavedResult(firstKey, { ...result, canUndo: true });
            expect(first).toHaveBeenCalledTimes(1);
            expect(second).not.toHaveBeenCalled();
            expect(other).not.toHaveBeenCalled();
            ops.applySavedResult(secondKey, { ...secondResult, canUndo: true });
            expect(second).toHaveBeenCalledTimes(1);
            ops.applySavedResult(otherKey, { ...result, canUndo: true });
            expect(other).toHaveBeenCalledTimes(1);
            ops.deleteSavedResults(scope, [result.resultId]);
            expect(first).toHaveBeenCalledTimes(2);
            expect(ops.getState().entriesByKey[firstKey]).toBeUndefined();
            ops.retireScope(scope);
            expect(second).toHaveBeenCalledTimes(2);
            expect(other).toHaveBeenCalledTimes(1);
            expect(ops.getState().entriesByKey[otherKey]).toBeDefined();
            expect(global).toHaveBeenCalledTimes(5);
        } finally { for (const unsubscribe of unbind) unsubscribe(); }
    });

    it('publishes only changed Run facts and retains unchanged captured evidence and output identities', async () => {
        let clock = 100;
        const output = { ...complete, requestedOutputs: ['summary', 'walkthrough'], outputs: { ...complete.outputs, walkthrough: { state: 'complete', value: {
            title: 'Unchanged walkthrough', intro: '', stops: [], otherChangeRefs: [],
        } } } } satisfies ScmDiffSummaryGenerateSuccess;
        const regenerating = { ...output, revision: 3, outputs: {
            summary: { state: 'pending' }, walkthrough: { state: 'pending' },
        } } satisfies ScmDiffSummaryGenerateSuccess;
        let snapshot = ExecutionRunGetResponseSchema.parse({ run, structuredMeta: { kind: 'scm_diff_summary.v1', payload: output } });
        const get = vi.fn(async () => structuredClone(snapshot));
        const ops = createScmDiffSummaryOperations({ generateSummary: async () => regenerating, getExecutionRun: get, nowMs: () => ++clock });
        const key = ops.loadSavedResult({ cwd: '/repo', sessionId: 'session_1', scope: { serverId: 'home', accountId: 'account' },
            result: { resultId: output.resultId, revision: output.revision, canUndo: false, output } })!;
        const refresh = () => ops.refreshRun({ key, sessionId: 'session_1', runId: run.runId });
        await refresh();
        const original = ops.getState();
        const entry = original.entriesByKey[key]!;
        const originalOutputs = getScmDiffSummaryOperationState(original, key).outputs;
        const notifications = vi.fn();
        const unsubscribe = ops.subscribe(notifications);
        try {
            for (let index = 0; index < 10; index += 1) await refresh();
            expect(notifications).toHaveBeenCalledTimes(0);
            expect(ops.getState()).toBe(original);

            snapshot = ExecutionRunGetResponseSchema.parse({ ...snapshot, run: { ...run, status: 'succeeded', finishedAtMs: 200 } });
            await refresh();
            expect(notifications).toHaveBeenCalledTimes(1);
            const settled = ops.getState().entriesByKey[key]!;
            expect(settled.latestRun?.status).toBe('succeeded');
            expect(settled.latestOutput).toBe(entry.latestOutput);
            expect(settled.finalSummary).toBe(entry.finalSummary);
            expect(getScmDiffSummaryOperationState(ops.getState(), key).outputs).toBe(originalOutputs);

            snapshot = ExecutionRunGetResponseSchema.parse({ ...snapshot, structuredMeta: { kind: 'scm_diff_summary.v1', payload: {
                ...output, revision: 1, outputs: { ...output.outputs, summary: { state: 'complete', value: { summaryMarkdown: 'Changed summary' } } },
            } } });
            await refresh();
            expect(notifications).toHaveBeenCalledTimes(2);
            const changed = ops.getState().entriesByKey[key]!;
            expect(changed.latestOutput?.comparison).toBe(entry.latestOutput?.comparison);
            expect(changed.latestOutput?.analysis).toBe(entry.latestOutput?.analysis);
            expect(changed.latestOutput?.outputs?.walkthrough).toBe(entry.latestOutput?.outputs?.walkthrough);
            expect(getScmDiffSummaryOperationState(ops.getState(), key).summaryMarkdown).toBe('Changed summary');

            // The binding reads the saved owner before its Run. That ingress must
            // preserve the same unchanged facts when only the summary was edited.
            ops.applySavedResult(key, structuredClone({ resultId: output.resultId, revision: 2, canUndo: true,
                output: { ...output, revision: 2, outputs: { ...output.outputs,
                    summary: { state: 'complete', value: { summaryMarkdown: 'Saved edit' } } } } }));
            expect(notifications).toHaveBeenCalledTimes(3);
            const saved = ops.getState().entriesByKey[key]!;
            expect(saved.latestOutput?.comparison).toBe(entry.latestOutput?.comparison);
            expect(saved.latestOutput?.outputs?.walkthrough).toBe(entry.latestOutput?.outputs?.walkthrough);
            expect(getScmDiffSummaryOperationState(ops.getState(), key).summaryMarkdown).toBe('Saved edit');

            // A same-comparison regeneration displays old values without putting
            // them into the latest wire output. That projection is also stable.
            expect(await ops.generateFromUserAction({ ...params, key, intent: 'regenerate',
                input: { ...input, outputs: ['summary', 'walkthrough'] } })).toMatchObject({ ok: true });
            snapshot = ExecutionRunGetResponseSchema.parse({ run, structuredMeta: { kind: 'scm_diff_summary.v1', payload: regenerating } });
            await refresh();
            const retained = getScmDiffSummaryOperationState(ops.getState(), key).outputs;
            expect(retained?.summary?.value?.summaryMarkdown).toBe('Saved edit');
            expect(retained?.walkthrough?.value).toBe(saved.latestOutput?.outputs?.walkthrough?.value);
            expect(ops.getState().entriesByKey[key]?.latestOutput?.outputs?.summary).not.toHaveProperty('value');
            expect(getScmDiffSummaryOperationState(ops.getState(), key).outputs).toBe(retained);
            notifications.mockClear();
            for (let index = 0; index < 10; index += 1) await refresh();
            expect(notifications).toHaveBeenCalledTimes(0);
            snapshot = ExecutionRunGetResponseSchema.parse({ ...snapshot, run: { ...run, status: 'succeeded', finishedAtMs: 300 } });
            await refresh();
            expect(notifications).toHaveBeenCalledTimes(1);
            expect(getScmDiffSummaryOperationState(ops.getState(), key).outputs).toBe(retained);
        } finally {
            unsubscribe();
        }
    });
    it('keeps the actual late generation receipt without publishing into a retired Account', async () => {
        let current = true;
        let resolve!: (output: ScmDiffSummaryGenerateOutput) => void;
        const scope = { serverId: 'retired-home', accountId: 'retired-account' };
        const ops = createScmDiffSummaryOperations({ generateSummary: () => new Promise((done) => { resolve = done; }) });
        const admission = ops.generateFromUserAction({ ...params, scope, shouldContinue: () => current });
        await vi.waitFor(() => expect(resolve).toBeTypeOf('function'));
        current = false;
        ops.retireScope(scope);
        const retiredState = ops.getState();
        resolve(pending);
        expect(await admission).toMatchObject({ ok: true, runId: pending.runId });
        expect(ops.getState()).toEqual(retiredState);
    });
    it('captures Files evidence independently of disabled narration without admitting a model run', async () => {
        // The capture producer keeps top-level turn selectors in metadata, not in source.
        const metadata = { ...pending.metadata, turnId: input.turnId, checkpointReceiptId: input.checkpointReceiptId, turnEvidenceMode: 'reconciled' as const };
        const capture = vi.fn(async () => ({ success: true as const, comparison, metadata }));
        const generate = vi.fn<ScmDiffSummaryGenerateRpc>(async () => pending);
        const ops = createScmDiffSummaryOperations({ captureComparison: capture, generateSummary: generate });
        const result = await ops.captureComparison({ sessionId: 'session_1', input, serverId: ' server_1 ' });
        expect(result).toEqual({ success: true, comparison, metadata });
        expect(capture).toHaveBeenCalledWith('session_1', { ...input, sessionId: 'session_1', projection: { kind: 'index' } }, { serverId: 'server_1' });
        expect(generate).not.toHaveBeenCalled();
        expect(ops.getState()).toEqual({ entriesByKey: {} });
    });
    it('withdraws late captured evidence when its Account or Session lifetime retires', async () => {
        let current = true;
        let release!: () => void;
        const waiting = new Promise<void>((resolve) => { release = resolve; });
        const capture = vi.fn(async () => { await waiting; return { success: true as const, comparison, metadata: pending.metadata }; });
        const ops = createScmDiffSummaryOperations({ captureComparison: capture });
        const scope = { serverId: 'home-a', accountId: 'account-a' };
        const controller = new AbortController();
        const request = { sessionId: 'session_1', input, scope, signal: controller.signal, shouldContinue: () => current };
        const result = ops.captureComparison(request);
        await vi.waitFor(() => expect(capture).toHaveBeenCalled());
        current = false;
        controller.abort();
        release();
        await expect(result).resolves.toMatchObject({ success: false, errorCode: 'SCM_DIFF_SUMMARY_SCOPE_RETIRED' });
        expect(capture).toHaveBeenCalledWith('session_1', { ...input, sessionId: 'session_1', projection: { kind: 'index' } }, { scope, signal: controller.signal });
        capture.mockClear();
        await expect(ops.captureComparison(request)).resolves.toMatchObject({ success: false, errorCode: 'SCM_DIFF_SUMMARY_SCOPE_RETIRED' });
        expect(capture).not.toHaveBeenCalled();
    });
    it('calls the authenticated generate Action and exposes inventory before prose without forwarding client evidence', async () => {
        const generate = vi.fn<ScmDiffSummaryGenerateRpc>(async () => pending);
        const ops = createScmDiffSummaryOperations({ generateSummary: generate, nowMs: () => 100 });
        const result = await ops.generateFromUserAction({ ...params, key: 'summary-key', serverId: ' server_1 ' });
        expect(generate).toHaveBeenCalledWith('session_1', expect.objectContaining({
            ...input, sessionId: 'session_1',
            outputLanguage: getPreferredLanguage(),
        }), { serverId: 'server_1' });
        // With no saved or requested model, the host owns executable defaults
        // and the attached parent's applied route.
        expect(generate.mock.calls[0]?.[1]).not.toHaveProperty('modelSelector');
        expect(result).toMatchObject({ ok: true, runId: 'run_1', viewModel: {
            status: 'running', executionRunId: 'run_1', comparison, outputs: pending.outputs, resultId: 'result_1', summaryMarkdown: null,
        } });
    });

    it.each([
        { modelId: 'model_b' },
        { modelId: 'model_a', connectedServices: { v: 2 as const, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'group' as const, groupId: 'codex-pool' },
        } } },
    ])('preserves caller model selection and includes it in analysis identity (%j)', async secondSelector => {
        const generate = vi.fn<ScmDiffSummaryGenerateRpc>(async () => pending);
        const ops = createScmDiffSummaryOperations({ generateSummary: generate });
        const settings = settingsParse({ [SCM_DIFF_SUMMARY_SETTING_KEYS.runner]: {
            v: 1, modelSelection: { agentTargetKey: buildBackendTargetKeyV2(backendTarget), providerConnectionId: null, modelId: 'stored-model' },
            connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
                source: 'connected', selection: 'group', groupId: 'codex-pool',
            } } },
        } });
        const first = await ops.generateFromUserAction({ ...params, settings,
            input: { ...input, modelSelector: { profileId: 'chosen', modelId: 'model_a', connectedServices: null } } });
        const second = await ops.generateFromUserAction({ ...params, settings, input: { ...input, modelSelector: { profileId: 'chosen', ...secondSelector } } });
        expect(first.key).not.toBe(second.key);
        expect(generate.mock.calls[0]?.[1]).toMatchObject({ modelSelector: { profileId: 'chosen', modelId: 'model_a', backendTargetKey: buildBackendTargetKeyV2(backendTarget), connectedServices: null } });
    });

    it('decodes retained run publication through the protocol envelope without waiting for run termination', async () => {
        let duplicatePayloadBytes = 0;
        const get = vi.fn(async (_sessionId: string, request: import('@happier-dev/protocol/execution/runs/responseSchemas').ExecutionRunGetRequest) => {
            // The Run transport includes this duplicate legacy body unless explicitly omitted.
            const latestToolResult = request.includeLatestToolResult === false ? undefined : complete;
            duplicatePayloadBytes += latestToolResult ? new TextEncoder().encode(JSON.stringify(latestToolResult)).byteLength : 0;
            return { run, structuredMeta: { kind: 'scm_diff_summary.v1', payload: complete },
                ...(latestToolResult ? { latestToolResult } : {}) };
        });
        const ops = createScmDiffSummaryOperations({ generateSummary: async () => pending, getExecutionRun: get });
        const admitted = await ops.generateFromUserAction(params);
        const refreshed = await ops.refreshRun({ key: admitted.key, sessionId: 'session_1', runId: 'run_1' });
        expect(duplicatePayloadBytes).toBe(0);
        expect(get).toHaveBeenCalledWith('session_1', { runId: 'run_1', includeStructured: true, includeLatestToolResult: false });
        expect(refreshed.viewModel).toMatchObject({ status: 'succeeded', summaryMarkdown: 'Host summary', risks: ['No tests were run.'], latestRun: { status: 'running' } });
    });

    it.each([pending, complete])('does not turn a Run observation refusal into a generation failure', async output => {
        const ops = createScmDiffSummaryOperations({ generateSummary: async () => output,
            getExecutionRun: async () => ({ ok: false, errorCode: 'RPC_METHOD_NOT_AVAILABLE', error: 'RPC method not available' }) });
        const admitted = await ops.generateFromUserAction(params);
        const refreshed = await ops.refreshRun({ key: admitted.key, sessionId: 'session_1', runId: 'run_1' });
        expect(refreshed).toMatchObject({ ok: false, errorCode: 'RPC_METHOD_NOT_AVAILABLE' });
        expect(refreshed.viewModel).toEqual(admitted.viewModel);
    });

    it('retains authenticated comparison evidence when model admission fails', async () => {
        const failure = { ...pending, success: false, error: 'Model unavailable', errorCode: 'MODEL_UNAVAILABLE', outputs: { summary: { state: 'failed' } } } satisfies ScmDiffSummaryGenerateOutput;
        const ops = createScmDiffSummaryOperations({ generateSummary: async () => failure });
        expect(await ops.generateFromUserAction(params)).toMatchObject({ ok: false, errorCode: 'MODEL_UNAVAILABLE', viewModel: { status: 'failed', comparison, outputs: failure.outputs } });
    });

    it('rejects malformed structured publication without discarding the captured inventory', async () => {
        const get = vi.fn(async () => ({ run, structuredMeta: { kind: 'scm_diff_summary.v1', payload: { ...complete, comparison: { ...comparison, id: 'wrong' } } } }));
        const ops = createScmDiffSummaryOperations({ generateSummary: async () => pending, getExecutionRun: get });
        const admitted = await ops.generateFromUserAction(params);
        await ops.refreshRun({ key: admitted.key, sessionId: 'session_1', runId: 'run_1' });
        expect(getScmDiffSummaryOperationState(ops.getState(), admitted.key)).toMatchObject({ status: 'running', comparison, summaryMarkdown: null });
    });

    it('asks the host again before reusing completed evidence and never returns summary as walkthrough', async () => {
        const generate = vi.fn<ScmDiffSummaryGenerateRpc>(async () => pending);
        const ops = createScmDiffSummaryOperations({ generateSummary: generate, getExecutionRun: async () => ({ run, structuredMeta: { kind: 'scm_diff_summary.v1', payload: complete } }) });
        const first = await ops.generateFromUserAction(params);
        await ops.generateFromUserAction({ ...params, key: 'pending-again' });
        expect(generate).toHaveBeenCalledTimes(2);
        await ops.refreshRun({ key: first.key, sessionId: 'session_1', runId: 'run_1' });
        const nextComparison = { ...comparison, id: 'comparison_2', endpoints: { before: 'before', after: 'new_after' } };
        generate.mockResolvedValueOnce({ ...pending, comparison: nextComparison, sourceKey: nextComparison.id, metadata: { ...pending.metadata, sourceKey: nextComparison.id } });
        const refreshed = await ops.generateFromUserAction({ ...params, key: 'cached' });
        expect(refreshed.viewModel).toMatchObject({ status: 'running', comparison: nextComparison, summaryMarkdown: null });
        expect(generate).toHaveBeenCalledTimes(3);
        await ops.generateFromUserAction({ ...params, input: { ...input, outputs: ['walkthrough'] } });
        expect(generate).toHaveBeenCalledTimes(4);
    });

    it('keeps generator selectors distinct and regenerates with canonical bypass policy', async () => {
        const generate = vi.fn<ScmDiffSummaryGenerateRpc>(async () => complete);
        const ops = createScmDiffSummaryOperations({ generateSummary: generate });
        await ops.generateFromUserAction({ ...params, resolvedSelector: { catalogId: 'profile:first' } });
        await ops.generateFromUserAction({ ...params, turnChangeSet: { ...turnChangeSet, repositoryCheckpoint: { ...turnChangeSet.repositoryCheckpoint, receipts: [{ id: 'checkpoint.diff_computed', ref: 'refs/happier/checkpoints/2' }] } }, resolvedSelector: { catalogId: 'profile:first' } });
        await ops.generateFromUserAction({ ...params, resolvedSelector: { catalogId: 'profile:second' } });
        await ops.generateFromUserAction({ ...params, intent: 'regenerate', resolvedSelector: { catalogId: 'profile:first' } });
        expect(generate).toHaveBeenCalledTimes(4);
        expect(generate.mock.calls[3]?.[1]).toMatchObject({ cachePolicy: { mode: 'bypass' } });
    });

    it('presents the generation owner refusal and uses opt-in durable-checkpoint-only prefetch', async () => {
        const generate = vi.fn<ScmDiffSummaryGenerateRpc>(async () => pending);
        generate.mockResolvedValueOnce({ success: false, errorCode: 'SCM_DIFF_SUMMARY_DISABLED', error: 'Explain changes is off' });
        generate.mockResolvedValueOnce({ success: false, errorCode: 'SCM_DIFF_SUMMARY_DISABLED', error: 'Explain changes is off' });
        const ops = createScmDiffSummaryOperations({ generateSummary: generate });
        // A person's own Start is refused like every other admission, retained as the typed failure the view presents ...
        expect(await ops.generateFromUserAction({ ...params, settings: { 'scm.diffSummary.enabled': false } })).toMatchObject({
            ok: false, errorCode: 'SCM_DIFF_SUMMARY_DISABLED',
            viewModel: { status: 'failed', error: { reason: 'disabled', nextAction: 'enableExplain' } },
        });
        expect(generate).toHaveBeenCalledTimes(1);
        // Prefetch shares host admission even when the client projection says disabled.
        const quiet = await ops.prefetch({ ...finalCheckpointParams, key: 'background-key', settings: { 'scm.diffSummary.enabled': false, 'scm.diffSummary.prefetch': true } });
        expect(quiet).toMatchObject({ ok: false, errorCode: 'SCM_DIFF_SUMMARY_DISABLED' });
        expect(generate).toHaveBeenCalledTimes(2);
        expect(Object.keys(ops.getState().entriesByKey)).toHaveLength(2);
        expect(await ops.prefetch(params)).toMatchObject({ ok: false, errorCode: 'SCM_DIFF_SUMMARY_PREFETCH_DISABLED' });
        expect(await ops.prefetch({ ...params, input: { cwd: '/repo', source: { kind: 'workingTree' } }, settings: { 'scm.diffSummary.prefetch': true } })).toMatchObject({ ok: false, errorCode: 'SCM_DIFF_SUMMARY_PREFETCH_SOURCE_UNSUPPORTED' });
        expect(generate).toHaveBeenCalledTimes(2);
        expect((await ops.prefetch(finalCheckpointParams)).ok).toBe(true);
    });

    it('admits a durable completed checkpoint only once across concurrent delivery and replay, with Account-scoped identity', async () => {
        let resolve!: (output: ScmDiffSummaryGenerateOutput) => void;
        const generate = vi.fn<ScmDiffSummaryGenerateRpc>(() => new Promise((done) => { resolve = done; }));
        const ops = createScmDiffSummaryOperations({ generateSummary: generate });
        const scoped = { ...finalCheckpointParams, scope: { serverId: 'home', accountId: 'account_a' } };
        const first = ops.prefetch(scoped);
        const concurrent = ops.prefetch(scoped);
        await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
        resolve(pending);
        const admitted = await first;
        expect(await concurrent).toEqual(admitted);
        expect(await ops.prefetch(scoped)).toMatchObject({ ok: true, key: admitted.key, runId: 'run_1' });
        expect(generate).toHaveBeenCalledTimes(1);
        const otherAccount = ops.prefetch({ ...scoped, scope: { serverId: 'home', accountId: 'account_b' } });
        await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
        resolve(pending);
        await otherAccount;
    });

    it('never prefetches interrupted turns, provider-only evidence, or arbitrary checkpoint receipts', async () => {
        const generate = vi.fn<ScmDiffSummaryGenerateRpc>(async () => pending);
        const ops = createScmDiffSummaryOperations({ generateSummary: generate });
        const invalid = [
            { ...finalCheckpointParams, turnChangeSet: { ...finalCheckpointParams.turnChangeSet, status: 'interrupted' as const } },
            { ...finalCheckpointParams, turnChangeSet: { ...turnChangeSet, repositoryCheckpoint: undefined } },
            { ...params, settings: finalCheckpointParams.settings },
            { ...finalCheckpointParams, turnChangeSet: { ...finalCheckpointParams.turnChangeSet, repositoryCheckpoint: {
                ...finalCheckpointParams.turnChangeSet.repositoryCheckpoint, receipts: [{ id: 'checkpoint.captured' as const, phase: 'turn-start' as const, ref: 'refs/happier/checkpoints/start' }],
            } } },
        ];
        for (const candidate of invalid) expect(await ops.prefetch(candidate)).toMatchObject({ ok: false, errorCode: 'SCM_DIFF_SUMMARY_PREFETCH_SOURCE_UNSUPPORTED' });
        expect(generate).not.toHaveBeenCalled();
    });
});
