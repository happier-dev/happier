import { projectPluginFailureText } from '@happier-dev/plugin-sdk';
import { createFiniteExecutionRunHostRuntime, type AgentExecutionRunRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ReviewFindingsV2, ReviewStartInput } from '@happier-dev/plugin-sdk/reviews';
import { readReviewEngineOptionsV1 } from '@happier-dev/plugin-sdk/reviews';
import { normalizeRoborevReview, RoborevReviewError, type RoborevReviewResult } from './document.js';
import { runRoborevReview } from './run.js';
import type { RoborevReviewOptions } from './profile.js';
import { ROBOREV_EXPLICIT_RUNNER_REFUSAL, roborevRunnerAccess } from './access.js';
import { buildAgentTargetKeyV2, type PluginCustomAgentDeclaration } from '@happier-dev/plugin-sdk/agents';
import { readProviderReasoningEffortSelection } from '@happier-dev/plugin-sdk/providers';

const ROBOREV_RUNNERS = [
  { declaration: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    providerProtocols: ['openai-responses'] }, nativeName: 'codex' },
  { declaration: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    providerProtocols: ['anthropic'], connectedAccountPurposes: ['model_upstream'] }, nativeName: 'claude-code' },
] satisfies readonly {
  declaration: NonNullable<PluginCustomAgentDeclaration['runnerAgents']>[number];
  nativeName: 'codex' | 'claude-code';
}[];

export const ROBOREV_RUNNER_AGENTS = ROBOREV_RUNNERS.map(runner => runner.declaration);
const runnerNames = new Map(ROBOREV_RUNNERS.map(runner => [buildAgentTargetKeyV2(runner.declaration.agentTarget), runner.nativeName]));

const EVIDENCE_NAMESPACE = 'happier.review.roborev';

function reviewResult(result: RoborevReviewResult) {
  const panel = { verdict: result.verdict, members: result.members.map(member => ({ ...member })) };
  const findings = result.findings.map((finding, index) => {
    const evidence = result.findingEvidence[index]!;
    return { ...finding, extensions: { [EVIDENCE_NAMESPACE]: {
      ...panel, kind: evidence.kind, topic: evidence.topic, sources: [...evidence.sources], sourceLabels: [...evidence.sourceLabels],
    } } };
  });
  return { summary: result.summary, reviewOutcome: result.outcome, findings,
    ...(panel.verdict !== null || panel.members.length > 0 ? { extensions: { [EVIDENCE_NAMESPACE]: panel } } : {}) };
}

export function createRoborevExecutionRunFactory(): AgentExecutionRunRuntimeFactory {
  return Object.freeze({
    readSavedReview(document: string) {
      const saved: unknown = JSON.parse(document);
      // The content profile exports one stored document per review row.
      const result = normalizeRoborevReview(saved && typeof saved === 'object' && 'document' in saved
        ? { ...saved, structured_output: saved.document } : saved);
      return reviewResult(result);
    },
    open(request, context) {
      if (request.kind !== 'create') throw new Error('roborev supports create only');
      return createFiniteExecutionRunHostRuntime({
        request, signal: context.signal,
        unsupportedSendDiagnostic: { code: 'roborev_follow_up_unsupported', severity: 'error', message: 'Start a new review round to review again.' },
        mapFailure(error) {
          if (error instanceof RoborevReviewError && error.termination?.observed.kind === 'failed') {
            return error.termination.observed.diagnostic;
          }
          if (error instanceof RoborevReviewError && error.code === 'roborev_panel_no_usable_output') {
            return { code: error.code, severity: 'error',
              message: 'No reviewer in the native RoboRev panel produced usable output. Check the panel’s Agent sign-ins and configuration on this Machine.' };
          }
          const reason = error instanceof RoborevReviewError && error.reason ? projectPluginFailureText(new Error(error.reason)) : undefined;
          if (error instanceof RoborevReviewError && error.phase === 'review') {
            return { code: error.code, severity: 'error',
              message: `RoboRev could not start this review${reason ? `: ${reason}` : ''}. If the commits are not on this Machine yet, fetch the branch or pull request first, then try again.` };
          }
          if (error instanceof RoborevReviewError && reason) return { code: error.code, severity: 'error', message: `RoboRev could not finish: ${reason}` };
          return { code: error instanceof RoborevReviewError ? error.code : 'roborev_review_failed', severity: 'error',
            message: 'roborev could not finish. Check the native review installation and repository configuration.' };
        },
        async execute({ signal, emit }) {
          // ReviewProfile owns input, scope and profile-options admission. This
          // adapter translates the admitted value; it does not re-parse it.
          const input = request.input.structuredInput as ReviewStartInput;
          const options = readReviewEngineOptionsV1(input, context.agent.id) as RoborevReviewOptions | undefined;
          const scope = input.scmReviewScope;
          const comparison = scope?.comparison;
          const range = scope?.revisionRange;
          if (input.scope === 'repository') return { status: 'failed', diagnostic: {
            code: 'roborev_scope_unsupported', severity: 'error', message: 'The native reviewer supports changes rather than repository-wide reviews.',
          } };
          if ([input.selectedPaths, input.selectedFiles].some(paths => Array.isArray(paths) && paths.length > 0)) return { status: 'failed', diagnostic: {
            code: 'roborev_scope_unsupported', severity: 'error', message: 'The native reviewer cannot restrict a review to selected files. Choose another reviewer for this selection.',
          } };
          // Session and working-tree captures end in a tree. Native --sha ranges need commits, so only the
          // changes the checkout holds now can be reviewed, as --dirty.
          const source = comparison?.source;
          const checkout = scope?.checkout;
          const unstagedOnlyWithStagedChanges = source?.kind === 'workingTree' && source.area === 'pending'
            && checkout?.status === 'working_tree' && checkout.hasStagedChanges === true;
          const dirtyCheckout = source?.kind === 'workingTree' && checkout?.status === 'working_tree' && !unstagedOnlyWithStagedChanges;
          if (!dirtyCheckout && (source?.kind === 'workingTree' || source?.kind === 'session')) return { status: 'failed', diagnostic: {
            code: 'roborev_scope_unsupported', severity: 'error', message: source.kind === 'session'
              ? 'RoboRev cannot review a Session\'s changes. Choose Pending changes, or another reviewer.'
              : source.area === 'included' || unstagedOnlyWithStagedChanges
                ? 'RoboRev reviews staged and unstaged changes together. Choose Pending changes, or another reviewer.'
                : 'These files changed after the comparison was captured. Start the review again.',
          } };
          let scopeArgs: string[];
          if (dirtyCheckout) scopeArgs = ['--dirty'];
          else if (range) scopeArgs = ['--sha', `${range.baseOid}..${range.headOid}`];
          else if (comparison?.source.kind === 'commit' && !comparison.source.parent && comparison.endpoints.after) {
            // Native single-commit review also handles a root commit, whose
            // captured before endpoint is the empty tree rather than a commit.
            scopeArgs = ['--sha', comparison.endpoints.after];
          }
          else if (comparison?.endpoints.before && comparison.endpoints.after) {
            scopeArgs = ['--sha', `${comparison.endpoints.before}..${comparison.endpoints.after}`];
          } else if (comparison) {
            // Native review cannot consume an absent captured endpoint or a
            // checkpoint body. Never substitute the currently checked-out HEAD.
            return { status: 'failed', diagnostic: { code: 'roborev_scope_unsupported', severity: 'error', message: 'The native reviewer requires committed endpoints or uncommitted working-tree changes.' } };
          } else if (input.changeType === 'uncommitted') scopeArgs = ['--dirty'];
          else if (input.changeType === 'committed' && scope?.baseRef.ref) scopeArgs = ['--sha', `${scope.baseRef.ref}..HEAD`];
          else return { status: 'failed', diagnostic: { code: 'roborev_scope_unsupported', severity: 'error', message: 'Select uncommitted changes or an admitted committed comparison.' } };
          const runnerKey = request.runnerAgentTarget ? buildAgentTargetKeyV2(request.runnerAgentTarget) : null;
          const agent = runnerKey === null ? options?.agent : runnerNames.get(runnerKey);
          if (runnerKey !== null && !agent) return { status: 'failed', diagnostic: {
            code: 'roborev_runner_unsupported', severity: 'error', message: 'The selected runner is not supported by roborev.',
          } };
          const panel = options?.panel ?? ROBOREV_EXPLICIT_RUNNER_REFUSAL.allowValue;
          const access = roborevRunnerAccess(request, agent ?? 'codex', panel);
          if (access.status === 'unsupported') return { status: 'failed', diagnostic: { code: access.code, severity: 'error', message: access.message } };
          const runner = await request.resolveRunnerExecutable?.();
          const runnerConfig = runner
            ? `${agent === 'claude-code' ? 'claude_code_cmd' : 'codex_cmd'} = ${JSON.stringify(runner.command)}\n`
            : '';
          const effort = readProviderReasoningEffortSelection(request.configuration?.options) ?? options?.reasoning;
          const result = await runRoborevReview(context.services, {
            runId: request.runId, cwd: request.cwd, executable: { kind: 'managedDependency', id: 'review-executable' }, signal,
            instructions: input.instructions,
            env: access.env, unsetEnvKeys: request.launchEnvironment?.unset, configuration: runnerConfig + access.config,
            secretConfiguration: 'secretConfig' in access ? access.secretConfig : undefined,
            reviewArgs: [...scopeArgs, '--panel', panel, '--type', options?.reviewType ?? 'exhaustive',
              ...(agent ? ['--agent', agent] : []), ...(effort ? ['--reasoning', effort] : []),
              ...(access.model ? ['--model', access.model] : [])],
            onProgress: () => emit({ kind: 'run-progress' }),
            onCleanupFailure: phase => emit({ kind: 'output-delta', channel: 'reasoning',
              text: `Native reviewer cleanup failed while ${phase === 'cancel' ? 'cancelling the job' : phase === 'stop' ? 'stopping the daemon' : 'removing its private settings, which hold your API key'}.\n` }),
          });
          const output: ReviewFindingsV2 = {
            runRef: { runId: request.runId, callId: `roborev:${request.runId}`, backendId: 'roborev' },
            ...(comparison ? { comparisonId: comparison.id } : {}),
            ...reviewResult(result),
            overviewMarkdown: result.summary,
            questions: [], assumptions: [], generatedAtMs: Date.now(),
          };
          emit({ kind: 'output-delta', channel: 'assistant', text: JSON.stringify(output) });
          // A valid document completes transport even when inspection was
          // partial or failed. The host profile owns reviewOutcome and must
          // receive the document to preserve supported findings.
          return { status: 'complete' };
        },
      });
    },
  } satisfies AgentExecutionRunRuntimeFactory);
}
