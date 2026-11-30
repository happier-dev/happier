import type { AdmittedActionInputById } from '@happier-dev/protocol/actions/actionSpecs';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import type { ExecutionRunError } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { DEPLOYMENT_SUGGESTIONS_CATALOG_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    DEPLOY_SUGGESTION_INSTRUCTIONS_V1,
    DeploySuggestionCatalogV1Schema,
    DeploySuggestionInputV1Schema,
    DeploySuggestionV1Schema,
    validateDeploySuggestionV1,
    type DeploySuggestionCatalogV1,
    type DeploySuggestionCheckResultV1,
} from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';
import type { LlmTaskRunnerChoiceV1, LlmTaskRunnerConfigV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';
import type { LlmTaskRunnerResolutionV1, LlmTaskRunnerUnavailableAgentV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerSelection';
import { normalizeInteractionTransientQuestionsV1, type InteractionTransientQuestionAnswerV1 } from '@happier-dev/protocol/plugins/interactions/transientV1';

import { waitForRegistrySourcesOfKind } from '@/registries/pluginRegistrySources';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { getMachineSentenceName, isMachineDisplayHydrating } from '@/utils/sessions/machineDisplayNames';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readRegisteredStorageState, subscribeRegisteredStorageMachineUpdates } from '@/sync/domains/state/storageStateReaderBridge';
import { resolveWorkspaceLlmTaskRunner, runLlmTaskInWorkspace, type LlmTaskHostV1, type LlmTaskRunStop } from './runLlmTaskInWorkspace';

const executeAction = createFrontDoorActionExecute();

export type DeploySuggestionProgress =
    | Readonly<{ kind: 'catalog'; counts: Readonly<Record<'starters' | 'apps' | 'targets' | 'machines' | 'stores', number>> }>
    | Readonly<{ kind: 'runner'; machineId: string; label: string; agentTargetKey: string; agentTitle?: string }>
    | Readonly<{ kind: 'run'; machineId: string; label: string; agentTargetKey: string; agentTitle?: string; runId: string }>;

export type DeploySuggestionUnavailableMachine = Readonly<{
    machineId: string;
    /** Absent while the Machine owner has no name for it yet; the step reads the settled name from that owner. */
    label?: string;
    online: boolean;
    reason: Extract<LlmTaskRunnerResolutionV1, { ok: false }>['reason'] | 'offline' | 'home_directory_unavailable';
    unavailableAgents: readonly LlmTaskRunnerUnavailableAgentV1[];
}>;

export type DeploySuggestionOutcome =
    // `questions`, when the agent also asked: the dialog asks them before these cards (PLAN §4 steps 2 → 3).
    | Readonly<{ kind: 'recommendations'; catalog: DeploySuggestionCatalogV1;
        recommendations: DeploySuggestionCheckResultV1['recommendations']; dropped: DeploySuggestionCheckResultV1['dropped'];
        questions?: ReturnType<typeof normalizeInteractionTransientQuestionsV1> }>
    // Canonical questions (author defaults filled once), the form the step presents.
    | Readonly<{ kind: 'questions'; catalog: DeploySuggestionCatalogV1; questions: ReturnType<typeof normalizeInteractionTransientQuestionsV1> }>
    | Readonly<{ kind: 'nothing'; catalog: DeploySuggestionCatalogV1; dropped: DeploySuggestionCheckResultV1['dropped'];
        droppedQuestions: NonNullable<DeploySuggestionCheckResultV1['droppedQuestions']> }>
    | Readonly<{ kind: 'noAgent'; machines: readonly DeploySuggestionUnavailableMachine[] }>
    /** Where it failed: before any agent ran (`setup`), or in the agent's Run (`run`, with the Run's typed error when it settled). */
    | Readonly<{ kind: 'failed'; code: string; stage: 'setup' }>
    /** `runner`: the explicit runner the Run used, so the failure can offer that Agent's other routes (usage limit). */
    | Readonly<{ kind: 'failed'; code: string; stage: 'run'; runError?: ExecutionRunError; runner: LlmTaskRunnerConfigV1; runId?: string }>
    | Readonly<{ kind: 'stopRefused'; code: string }>
    | Readonly<{ kind: 'stopped' }>;

/** Read the requested projection from the suggestion catalog owner. */
export async function readDeploySuggestionCatalog(params: Readonly<{
    serverId: string;
    signal?: AbortSignal;
    input?: AdmittedActionInputById[typeof DEPLOYMENT_SUGGESTIONS_CATALOG_ACTION_ID_V1];
}>): Promise<Readonly<{ kind: 'catalog'; catalog: DeploySuggestionCatalogV1 }> | Readonly<{ kind: 'failed'; code: string }>> {
    const listed = await executeAction(DEPLOYMENT_SUGGESTIONS_CATALOG_ACTION_ID_V1, params.input ?? {}, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, serverId: params.serverId, ...(params.signal ? { signal: params.signal } : {}) });
    if (!listed.ok) return { kind: 'failed', code: listed.errorCode };
    const parsed = DeploySuggestionCatalogV1Schema.safeParse(listed.result);
    return parsed.success ? { kind: 'catalog', catalog: parsed.data } : { kind: 'failed', code: 'invalid_action_output' };
}

/**
 * The home folder of a Machine whose record sync is still opening, once its owner has opened it (or settled it as
 * unreadable, which has none). Stop ends the wait; there is no timer, the opening always settles.
 */
function readOpenedMachineHomeDir(serverId: string, machineId: string, signal?: AbortSignal): Promise<string | null> {
    const read = (): string | null | undefined => {
        const state = readRegisteredStorageState();
        const machine = state ? resolveServerScopedMachine(state, serverId, machineId) : null;
        if (machine && isMachineDisplayHydrating(machine)) return undefined;
        const homeDir = machine?.metadata?.homeDir;
        return typeof homeDir === 'string' && homeDir ? homeDir : null;
    };
    const now = read();
    if (now !== undefined || signal?.aborted) return Promise.resolve(now ?? null);
    return new Promise(resolve => {
        const settle = () => {
            const next = signal?.aborted ? null : read();
            if (next === undefined) return;
            stop?.();
            signal?.removeEventListener('abort', settle);
            resolve(next);
        };
        const stop = subscribeRegisteredStorageMachineUpdates((_serverId, machineIds) => {
            if (machineIds.includes(machineId)) settle();
        });
        if (!stop) { resolve(null); return; }
        signal?.addEventListener('abort', settle);
    });
}

/** One snapshot and one accepted task; answers reuse the snapshot supplied by the dialog. */
export async function suggestDeploySetup(params: Readonly<{
    serverId: string;
    description: string;
    note?: string;
    answers?: Readonly<Record<string, InteractionTransientQuestionAnswerV1>>;
    catalog?: DeploySuggestionCatalogV1;
    choice?: LlmTaskRunnerChoiceV1 | null;
    /** Contextual title carried onto the underlying execution.run.start operation when surfaced unconsumed. */
    operationTitle?: string;
    onProgress?: (progress: DeploySuggestionProgress) => void;
    onStopReady?: (stop: LlmTaskRunStop) => void;
    signal?: AbortSignal;
}>): Promise<DeploySuggestionOutcome> {
    try {
        if (params.signal?.aborted) return { kind: 'stopped' };
        let catalog = params.catalog;
        if (!catalog) {
            // A Machine still owing its registry sources may carry the only starters: read once one is known or they settle.
            await waitForRegistrySourcesOfKind('starter', params.signal);
            if (params.signal?.aborted) return { kind: 'stopped' };
            const listed = await readDeploySuggestionCatalog(params);
            if (params.signal?.aborted) return { kind: 'stopped' };
            if (listed.kind === 'failed') return { ...listed, stage: 'setup' };
            catalog = listed.catalog;
        }
        params.onProgress?.({ kind: 'catalog', counts: { starters: catalog.starters.length, apps: catalog.apps.length,
            targets: catalog.targets.length, machines: catalog.machines.length, stores: catalog.stores.length } });
        const input = DeploySuggestionInputV1Schema.safeParse({ description: params.description, catalog,
            ...(params.note === undefined ? {} : { note: params.note }), ...(params.answers === undefined ? {} : { answers: params.answers }) });
        if (!input.success) return { kind: 'failed', code: 'invalid_parameters', stage: 'setup' };

        if (catalog.machines.length === 0) {
            const inventoryIssue = catalog.issues?.find(issue => issue.section === 'machines');
            if (inventoryIssue) return { kind: 'failed', code: inventoryIssue.code, stage: 'setup' };
        }
        if (params.signal?.aborted) return { kind: 'stopped' };
        type MachineProbeResult =
            | Readonly<{ kind: 'ready'; machine: (typeof catalog.machines)[number] & Readonly<{ homeDir: string }>; host: LlmTaskHostV1;
                resolved: Extract<Awaited<ReturnType<typeof resolveWorkspaceLlmTaskRunner>>, { ok: true }> }>
            | Readonly<{ kind: 'unavailable'; entry: DeploySuggestionUnavailableMachine }>
            | Readonly<{ kind: 'failed'; code: string }>
            | Readonly<{ kind: 'stopped' }>
            | Readonly<{ kind: 'error'; error: unknown }>;

        // Overlap homeDir hydration + runner resolution across all online machines in 1 parallel batch,
        // then pick the first eligible machine in original catalog order.
        const probes = await Promise.all(catalog.machines.map(async (listed): Promise<MachineProbeResult> => {
            try {
                if (params.signal?.aborted) return { kind: 'stopped' };
                // A row read while its record was still opening carries no name and no home yet: that is not "unavailable".
                const homeDir = listed.homeDir ?? (listed.online && listed.label === undefined
                    ? await readOpenedMachineHomeDir(params.serverId, listed.machineId, params.signal) : null);
                if (params.signal?.aborted) return { kind: 'stopped' };
                const machine = homeDir ? { ...listed, homeDir } : listed;
                if (!machine.online || !machine.homeDir) {
                    return { kind: 'unavailable', entry: { machineId: machine.machineId, ...(machine.label ? { label: machine.label } : {}),
                        online: machine.online, reason: machine.online ? 'home_directory_unavailable' : 'offline', unavailableAgents: [] } };
                }
                // A no-tools task needs no project folder: the Machine's home always exists (its new-project parent may not).
                const host: LlmTaskHostV1 = { kind: 'workspace', workspace: { serverId: params.serverId,
                    machineId: machine.machineId, rootPath: machine.homeDir } };
                const resolved = await resolveWorkspaceLlmTaskRunner(host, params.choice ?? null, 'deploy_suggestion');
                if (params.signal?.aborted) return { kind: 'stopped' };
                if (!resolved.ok) {
                    if (resolved.errorCode !== 'LLM_TASK_RUNNER_UNAVAILABLE' || !resolved.reason) {
                        return { kind: 'failed', code: resolved.errorCode ?? 'runner_unavailable' };
                    }
                    return { kind: 'unavailable', entry: { machineId: machine.machineId, ...(machine.label ? { label: machine.label } : {}),
                        online: true, reason: resolved.reason, unavailableAgents: resolved.unavailableAgents ?? [] } };
                }
                return { kind: 'ready', machine: { ...machine, homeDir: machine.homeDir }, host, resolved };
            } catch (error) {
                return { kind: 'error', error };
            }
        }));
        if (params.signal?.aborted) return { kind: 'stopped' };

        const unavailable: DeploySuggestionUnavailableMachine[] = [];
        for (const probe of probes) {
            if (probe.kind === 'stopped') return { kind: 'stopped' };
            if (probe.kind === 'error') throw probe.error;
            if (probe.kind === 'failed') return { kind: 'failed', code: probe.code, stage: 'setup' };
            if (probe.kind === 'unavailable') {
                unavailable.push(probe.entry);
                continue;
            }
            const { machine, host, resolved } = probe;
            // The runner is named inside sentences ("Runs on …"); a Machine without a name yet reads as the owner's "this machine".
            const runner = { machineId: machine.machineId, label: machine.label ?? getMachineSentenceName(null),
                agentTargetKey: resolved.runner.modelSelection.agentTargetKey,
                ...(resolved.title ? { agentTitle: resolved.title } : {}) };
            params.onProgress?.({ kind: 'runner', ...runner });
            const run = await runLlmTaskInWorkspace({ host, choice: params.choice ?? null, resolvedRunner: resolved.runner,
                task: 'deploy_suggestion', intent: 'task', instructions: DEPLOY_SUGGESTION_INSTRUCTIONS_V1,
                continueObservationAfterTimeout: true,
                ...(params.operationTitle ? { operationTitle: params.operationTitle } : {}),
                intentInput: { input: input.data, resultSchema: zodSchemaToJsonSchemaObject(DeploySuggestionV1Schema, { target: 'draft-7' }) },
                ...(params.signal ? { signal: params.signal } : {}),
                ...(params.onStopReady ? { onStopReady: params.onStopReady } : {}),
                onStarted: (runId) => params.onProgress?.({ kind: 'run', ...runner, runId }),
            });
            if (!run.ok && run.stopRefused) return { kind: 'stopRefused', code: run.errorCode ?? 'execution_run_failed' };
            if (!run.ok) return params.signal?.aborted && run.errorCode === 'cancelled' && !run.runError
                ? { kind: 'stopped' } : { kind: 'failed', code: run.errorCode ?? 'execution_run_failed', stage: 'run',
                    runner: resolved.runner, ...(run.runError ? { runError: run.runError } : {}),
                    ...(run.runId ? { runId: run.runId } : {}) };
            // The check's own validator, against the exact catalog this run was given (the check Action reads a fresh one).
            const result = validateDeploySuggestionV1(run.terminal.latestToolResult ?? run.terminal.structuredMeta?.payload, catalog);
            const questions = result.questions ? normalizeInteractionTransientQuestionsV1(result.questions) : null;
            if (result.recommendations.length) return { kind: 'recommendations', catalog,
                recommendations: result.recommendations, dropped: result.dropped, ...(questions ? { questions } : {}) };
            if (questions) return { kind: 'questions', catalog, questions };
            return { kind: 'nothing', catalog, dropped: result.dropped, droppedQuestions: result.droppedQuestions ?? [] };
        }
        return { kind: 'noAgent', machines: unavailable };
    } catch (error) {
        if (params.signal?.aborted) return { kind: 'stopped' };
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        return { kind: 'failed', code: typeof code === 'string' ? code : 'suggestion_failed', stage: 'setup' };
    }
}
