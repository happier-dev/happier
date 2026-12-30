import { createFiniteExecutionRunHostRuntime, type AgentExecutionRunOpenRequest, type AgentExecutionRunRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { AgentExecutionRunEventV1Schema } from '@happier-dev/protocol/runtime/agentExecutionRunV1';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type { OpenedMemberFiniteReviewWork } from '@/daemon/executionRunRegistry';
import { redactTranscriptSecrets, registerSessionTranscriptSecret } from '@/api/session/client/transport/transcriptSecretRedaction';
import { runMemberAgentEffect } from '@/daemon/agentIsolation/runMemberNativeOperation';
import type { AgentIsolationMemberNativeIdentity } from '@/daemon/agentIsolation/agentIsolationNativeIdentity';
import type { ExecutionRunLaunchInput } from '@/daemon/agentRuntime/executionRunNativeOperation';
import type { HostAuthorizedPluginExecLaunch } from '@/plugins/runtime/invocation/services/exec';
import type { MemberReviewEffectRequest } from './memberReviewEffect';

type CreateReview = Extract<AgentExecutionRunOpenRequest, { kind: 'create' }>;
export type MemberReviewPreparationInput = Readonly<{
    cwd: string;
    runnerAgentTarget?: CreateReview['runnerAgentTarget'];
    launch?: ExecutionRunLaunchInput;
}>;
export type PreparedMemberReviewLaunch = Readonly<{
    launch: HostAuthorizedPluginExecLaunch;
    memberIdentity: AgentIsolationMemberNativeIdentity;
    operation: Omit<MemberReviewEffectRequest, 'request' | 'work'>;
}>;

type MemberReviewPrepare = (request: MemberReviewPreparationInput, signal: AbortSignal) =>
    Promise<PreparedMemberReviewLaunch | undefined>;

const preparations = new WeakMap<PluginServices['exec'], MemberReviewPrepare>();

export function bindMemberReviewLaunch(exec: PluginServices['exec'], prepare: MemberReviewPrepare): void {
    preparations.set(exec, prepare);
}

export function readMemberReviewLaunch(exec: PluginServices['exec']): MemberReviewPrepare | undefined {
    return preparations.get(exec);
}

export async function openMemberReview(
    exec: PluginServices['exec'], request: AgentExecutionRunOpenRequest, signal: AbortSignal,
    prepareWork?: (member: AgentIsolationMemberNativeIdentity) => Promise<OpenedMemberFiniteReviewWork>,
    declaration?: Exclude<AgentExecutionRunRuntimeFactory['memberProcess'], true | undefined>,
) {
    if (request.kind !== 'create') return undefined;
    const prepared = await readMemberReviewLaunch(exec)?.({
        cwd: request.cwd, runnerAgentTarget: request.runnerAgentTarget,
        launch: { env: request.launchEnvironment?.values },
    }, signal);
    if (!prepared) return undefined;
    for (const secret of prepared.launch.secretRedactionLease?.values() ?? []) registerSessionTranscriptSecret(secret);
    const { kind, runId, cwd, profile, input, runnerAgentTarget, modelSelection, configuration,
        providerBinding, runnerConnectedAccountMaterialization, runnerConnectedAccountPurposes } = request;
    const effort = configuration?.options[PROVIDER_REASONING_EFFORT_OPTION_ID];
    return createFiniteExecutionRunHostRuntime({
        request, signal,
        unsupportedSendDiagnostic: { code: 'agent_execution_run_follow_up_unsupported', severity: 'error' },
        mapFailure: error => isPluginError(error)
            ? { code: error.code, severity: 'error', message: error.message }
            : { code: 'agent_execution_run_failed', severity: 'error' },
        async execute({ signal: effectSignal, emit }) {
            let openedWork: OpenedMemberFiniteReviewWork | undefined;
            let checkpoint: Promise<boolean> | undefined;
            try {
                if (declaration?.needsSavedReviewWork(request, prepared.operation.registration.agentId, effectSignal)) {
                    if (!prepareWork) throw new PluginError({ code: 'review_work_unavailable',
                        message: 'The Review Run could not open its saved work.' });
                    openedWork = await prepareWork(prepared.memberIdentity);
                }
                effectSignal.throwIfAborted();
            } catch (error) {
                await openedWork?.close();
                await Promise.resolve().then(() => prepared.launch.release()).catch(() => undefined);
                throw error;
            }
            try {
                const terminal = await runMemberAgentEffect({
                    launch: prepared.launch, signal: effectSignal,
                    request: { ...prepared.operation, ...(openedWork ? { work: openedWork.work } : {}), request: {
                        kind, runId, cwd, profile, input: { text: input.text, structuredInput: input.structuredInput },
                        runnerAgentTarget, modelSelection,
                        configuration: configuration ? {
                            mode: configuration.mode, model: configuration.model, permissionIntent: configuration.permissionIntent,
                            workspaceWrites: configuration.workspaceWrites,
                            options: effort ? { [PROVIDER_REASONING_EFFORT_OPTION_ID]: effort } : {},
                        } : undefined,
                        providerBinding, runnerConnectedAccountMaterialization, runnerConnectedAccountPurposes,
                        ...(request.launchEnvironment?.unset ? { launchEnvironment: { values: {}, unset: request.launchEnvironment.unset } } : {}),
                    } } satisfies MemberReviewEffectRequest,
                    readRecord(raw) {
                        if (raw && typeof raw === 'object' && 'kind' in raw && raw.kind === 'review-work-prepared') {
                            if (!openedWork || !('runId' in raw) || raw.runId !== runId) throw new Error('Unexpected Review work notice');
                            checkpoint ??= openedWork.markPrepared().then(() => true, () => false);
                            return;
                        }
                        const { runId: receivedRunId, sequence: _sequence, emittedAtMs: _emittedAtMs, ...event } =
                            AgentExecutionRunEventV1Schema.parse(raw);
                        if (receivedRunId !== runId) throw new Error('Review record belongs to a different Run');
                        switch (event.kind) {
                            case 'run-complete':
                            case 'run-failed':
                            case 'run-cancelled': return event.diagnostic ? { ...event, diagnostic: redactTranscriptSecrets(event.diagnostic) } : event;
                            case 'output-delta':
                            case 'run-progress':
                            case 'checkpoint':
                            case 'usage-observed': emit(event); break;
                            case 'run-start': break;
                            default: throw new Error('Unexpected finite Review record');
                        }
                        return undefined;
                    },
                });
                if (checkpoint && !await checkpoint) {
                  if (terminal.kind === 'run-complete') return { status: 'failed', diagnostic: {
                      code: 'review_work_unavailable', severity: 'error', message: 'The Review Run could not save its checkpoint.',
                  } };
                  emit({ kind: 'output-delta', channel: 'reasoning', text: 'The Review Run could not save its checkpoint.\n' });
                }
                return { status: terminal.kind === 'run-complete' ? 'complete'
                  : terminal.kind === 'run-cancelled' ? 'cancelled' : 'failed', diagnostic: terminal.diagnostic };
            } finally {
                await openedWork?.close();
            }
        },
    });
}
