import { buildQualifiedPluginContributionKey, computeCanonicalDomainSeparatedDigest, isPluginError, PluginError, projectPluginFailureText, type JsonValue } from '@happier-dev/plugin-sdk';
import { createFiniteExecutionRunHostRuntime, type AgentExecutionRunRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ReviewFindingsV2, ReviewStartInput } from '@happier-dev/plugin-sdk/reviews';
import { readReviewEngineOptionsV1 } from '@happier-dev/plugin-sdk/reviews';
import { buildAgentTargetKeyV2, type PluginCustomAgentDeclaration } from '@happier-dev/plugin-sdk/agents';
import { readProviderReasoningEffortSelection } from '@happier-dev/plugin-sdk/providers';
import { clawpatchFailure, runClawpatchReview, type RunClawpatchReviewInput } from './run.js';

const CLAWPATCH_RUNNERS = [
  { declaration: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    providerProtocols: ['openai-responses'] }, nativeName: 'codex' },
  { declaration: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    providerProtocols: ['anthropic'] }, nativeName: 'claude' },
] satisfies readonly {
  declaration: NonNullable<PluginCustomAgentDeclaration['runnerAgents']>[number];
  nativeName: 'codex' | 'claude';
}[];

export const CLAWPATCH_RUNNER_AGENTS = CLAWPATCH_RUNNERS.map(runner => runner.declaration);
const runnerNames = new Map(CLAWPATCH_RUNNERS.flatMap(({ declaration: { agentTarget }, nativeName }) => {
  const identity = agentTarget.identity;
  return [buildAgentTargetKeyV2(agentTarget), buildQualifiedPluginContributionKey(identity), identity.localId]
    .map(id => [id, nativeName] as const);
}));

export type ClawpatchReviewOptions = Pick<RunClawpatchReviewInput, 'provider' | 'model' | 'featureIds' | 'reviewAll' | 'jobs' | 'folder' | 'changedSince' | 'mode' | 'includeDirty' | 'excludeFolders' | 'limit'>;

export function resolveClawpatchReviewSelection(cwd: string, options: ClawpatchReviewOptions,
    requesterAccountId: string | undefined, reviewer?: Readonly<{ agentId?: string; modelId?: string }>) {
  const { featureIds, ...nativeOptions } = options;
  const provider = reviewer?.agentId === undefined ? options.provider : runnerNames.get(reviewer.agentId);
  if (reviewer?.agentId !== undefined && !provider) throw new PluginError({
    code: 'clawpatch_runner_unsupported', message: 'The selected runner is not supported by clawpatch.',
  });
  const model = reviewer?.modelId ?? options.model;
  return {
    cwd, ...nativeOptions, ...(featureIds?.length ? { featureIds } : {}), provider, model,
    // Only the admitted Account can continue durable native state.
    stateRelativePath: requesterAccountId
      ? `repositories/${computeCanonicalDomainSeparatedDigest('review-clawpatch.repository.v3',
        [requesterAccountId, cwd, provider ?? '', model ?? '', ...(options.mode === 'deslopify' ? [options.mode] : [])])}`
      : undefined,
  };
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

/** Native 0.8.4 accepts scalar dotted Codex overrides in an explicit config. */
function flattenCodexConfig(config: Readonly<Record<string, JsonValue>>, prefix = ''): Record<string, string | number | boolean | null> {
  return Object.fromEntries(Object.entries(config).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isJsonArray(value)) throw new Error('clawpatch cannot represent an array in Codex configuration');
    return value !== null && typeof value === 'object'
      ? Object.entries(flattenCodexConfig(value, path)) : [[path, value]];
  }));
}

/** The host admits scope and validates the profile's options once. This leaf
 * translates that admitted input into the native repository-only contract. */
export function createClawpatchExecutionRunFactory(): AgentExecutionRunRuntimeFactory {
  return Object.freeze({
    memberProcess: true,
    open(request, context) {
      if (request.kind !== 'create') throw new Error('clawpatch supports create only');
      return createFiniteExecutionRunHostRuntime({
        request, signal: context.signal,
        unsupportedSendDiagnostic: { code: 'clawpatch_follow_up_unsupported', severity: 'error', message: 'Start a new clawpatch round for another run.' },
        mapFailure: error => isPluginError(error) ? { code: error.code, severity: 'error', message: error.message } : clawpatchFailure(undefined),
        async execute({ signal, emit }) {
          const review = request.input.structuredInput as ReviewStartInput;
          const scope = review.scmReviewScope;
          if (review.scope !== 'repository' || scope?.scope !== 'repository' || scope.status !== 'supported' || !scope.worktreeRoot) {
            return { status: 'failed', diagnostic: { code: 'clawpatch_scope_unsupported', severity: 'error', message: 'clawpatch requires an admitted repository scope.' } };
          }
          // Options have already crossed the host profile-schema boundary.
          const options = (readReviewEngineOptionsV1(review, context.agent.id) ?? {}) as ClawpatchReviewOptions;
          const selection = resolveClawpatchReviewSelection(scope.worktreeRoot, options, context.requesterAccount?.accountId, {
            agentId: request.runnerAgentTarget ? buildAgentTargetKeyV2(request.runnerAgentTarget) : undefined,
            modelId: request.providerBinding?.model.id ?? request.modelSelection?.modelId,
          });
          const { provider } = selection;
          const materialization = request.providerBinding?.materialization ?? request.runnerConnectedAccountMaterialization;
          if (request.runnerConnectedAccountPurposes?.length && !materialization) return { status: 'failed', diagnostic: {
            code: 'clawpatch_runner_account_unsupported', severity: 'error', message: 'clawpatch cannot preserve the selected runner account. Choose another model access route.',
          } };
          const codexConfig = materialization?.kind === 'engineConfig'
            ? flattenCodexConfig({ model_provider: materialization.engineConfig.modelProvider!,
              ...materialization.engineConfig.config as Readonly<Record<string, JsonValue>> }) : undefined;
          const runner = await request.resolveRunnerExecutable?.(provider === 'codex' ? 'codex' : undefined);
          const result = await runClawpatchReview({ exec: context.services.exec, fs: context.services.fs, ...selection,
            reasoningEffort: readProviderReasoningEffortSelection(request.configuration?.options),
            codexConfig,
            instructions: review.instructions, signal,
            onCleanupFailure: () => emit({ kind: 'output-delta', channel: 'reasoning',
              text: 'clawpatch cleanup failed. The original review result is preserved.\n' }),
            unsetEnvKeys: request.launchEnvironment?.unset,
            environment: { ...request.launchEnvironment?.values, ...runner?.environment,
              ...(provider === 'claude' && runner ? { CLAWPATCH_CLAUDE_BIN: runner.command } : {}),
              // Native clawpatch enforces Claude >=2.1.169 for --safe-mode.
              // Host mode preserves the admitted home and subscription token.
              ...(provider === 'claude' ? { CLAWPATCH_CLAUDE_AUTH_CONTEXT: 'host' } : {}),
              // Native 0.8.4 map/review use read-only provider modes. Bind its
              // supported Codex override to the host's already-admitted Role.
              ...(request.configuration?.workspaceWrites && request.configuration.workspaceWrites !== 'allow' ? { CLAWPATCH_CODEX_SANDBOX: 'read-only' } : {}) },
            onProgress: progress => {
              if (!progress) {
                emit({ kind: 'run-progress' });
                return;
              }
              const { phase, index, total } = progress;
              emit({ kind: 'run-progress', reviewProgress: { kind: 'slice', phase, index, total } });
            },
          });
          if (result.status === 'failed' && result.findings.length === 0) return { status: 'failed',
            diagnostic: clawpatchFailure(result.errors.map(error => error.message).join('\n') || undefined, result.nativeFailureCode) };
          const coverage = result.status !== 'failed' ? result.coverage : undefined;
          const failureCoverage = coverage?.failed
            ? `${coverage.failed.toLocaleString()} / ${(coverage.reviewed + coverage.failed).toLocaleString()}`
            : undefined;
          const remaining = coverage ? coverage.mapped - coverage.reviewed : 0;
          const overview = coverage?.limited
            ? `Reviewed ${coverage.reviewed} of ${coverage.mapped} slices selected for this Hunt. ${remaining} ${remaining === 1 ? 'is' : 'are'} left.`
            : failureCoverage ? 'Native clawpatch repository review.' : coverage?.reviewed === 0
            ? `Nothing new to review: ${coverage.mapped === 0 ? 'no slices were mapped.' : `none of the ${coverage.mapped} slices changed since they were last reviewed.`}`
            : coverage && coverage.reviewed < coverage.mapped
              ? `Reviewed ${coverage.reviewed} of ${coverage.mapped} slices. The others have not changed since they were last reviewed.`
              : 'Native clawpatch repository review.';
          const output: ReviewFindingsV2 = {
            runRef: { runId: request.runId, callId: request.runId, backendId: 'clawpatch' },
            reviewOutcome: result.status === 'completed' ? 'complete' : result.status,
            summary: `${result.findings.length} clawpatch findings (${result.status})`,
            overviewMarkdown: [
              overview,
              ...(result.recoveredCount ? [`Recovered ${result.recoveredCount} open findings from unfinished Hunts.`] : []),
              ...(result.errors.length ? [`Some native clawpatch work could not finish.${failureCoverage ? ` (${failureCoverage})` : ''}`,
                ...result.errors.map(error => projectPluginFailureText(new Error(error.message)))] : []),
            ].join('\n\n'),
            findings: result.findings.map((finding, index) => {
              const evidence = result.findingEvidence[index]!;
              return { ...finding, extensions: { 'happier.review.clawpatch': {
                ...evidence, locations: evidence.locations.map(location => ({ ...location })),
              } } };
            }),
            questions: [], assumptions: [], generatedAtMs: Date.now(),
          };
          emit({ kind: 'output-delta', channel: 'assistant', text: JSON.stringify(output) });
          // Findings must reach host normalization/materialization even
          // when reviewOutcome is failed. Runtime failure skips that host path.
          return { status: 'complete' };
        },
      });
    },
  } satisfies AgentExecutionRunRuntimeFactory);
}
