import type {
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntime,
  AgentExecutionRunRuntimeFactory,
  AgentRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { createFiniteExecutionRunHostRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { readReviewEngineOptionsV1, type ReviewStartInput } from '@happier-dev/plugin-sdk/reviews';

import { createCodeRabbitAgentOutput } from './agentOutput.js';
import { preflightCodeRabbitReviewScope } from './scopePreflight.js';
import { CODERABBIT_SYSTEM_TOOL_ID } from './systemTool.js';
import { codeRabbitHomeEnvironment } from '../../connectedAccount.js';

type CodeRabbitReviewOptions = Readonly<{
  gate?: string;
  configFiles?: readonly string[];
}>;

function createRuntime(
  request: Extract<AgentExecutionRunOpenRequest, { kind: 'create' }>,
  context: AgentRuntimeContext,
): AgentExecutionRunRuntime {
  return createFiniteExecutionRunHostRuntime({
    request,
    signal: context.signal,
    unsupportedSendDiagnostic: {
      code: 'coderabbit_follow_up_unsupported', severity: 'error', message: 'CodeRabbit execution runs are single-shot',
    },
    mapFailure: (error) => ({
      // Process exceptions can contain host paths or authentication output; native typed events carry safe review causes below.
      code: isPluginError(error) ? error.code : 'action_failed', severity: 'error', message: 'CodeRabbit could not execute. Check the CLI installation and authentication on this machine.',
    }),
    async execute({ signal, emit }) {
      if (context.services.availability('exec').status !== 'available') {
        throw new Error('CodeRabbit execution requires the host process service');
      }
      const reviewInput = request.input.structuredInput as ReviewStartInput;
      const preflight = preflightCodeRabbitReviewScope({
        cwd: request.cwd, reviewInput, scope: reviewInput?.scmReviewScope, signal,
      });
      if (!preflight.ok) {
        return { status: 'failed', diagnostic: { code: 'coderabbit_scope_unsupported', severity: 'error', message: preflight.error } };
      }
      const engineConfig = readReviewEngineOptionsV1(reviewInput, context.agent.id) as CodeRabbitReviewOptions | undefined;
      const args = ['review', '--agent', '--dir', reviewInput.scmReviewScope?.worktreeRoot ?? request.cwd];
      if (preflight.changeType === 'committed') args.push('--committed');
      if (preflight.changeType === 'uncommitted') args.push('--uncommitted', '--include-untracked');
      if (preflight.base) args.push(preflight.base.kind === 'commit' ? '--base-commit' : '--base', preflight.base.ref);
      if (engineConfig?.gate) args.push('--gate', engineConfig.gate);
      if (engineConfig?.configFiles?.length) args.push('--config', ...engineConfig.configFiles);

      const output = createCodeRabbitAgentOutput(text => emit({ kind: 'output-delta', channel: 'assistant', text }));
      const child = await context.services.exec.spawn({
        executable: { kind: 'systemTool', id: CODERABBIT_SYSTEM_TOOL_ID }, args,
        cwd: { root: 'workspace', relativePath: '' },
        ...(request.launchEnvironment ? {
          env: {
            ...request.launchEnvironment.values,
            ...(request.launchEnvironment.values.HOME ? codeRabbitHomeEnvironment(request.launchEnvironment.values.HOME) : {}),
          },
          unsetEnvKeys: request.launchEnvironment.unset,
        } : {}),
      }, { signal });
      const subscription = child.onOutput(chunk => {
        if (chunk.stream === 'stdout') output.write(chunk.data);
      });
      try {
        const result = await child.wait();
        if (signal.aborted) return { status: 'cancelled' };
        const observed = result.termination.observed;
        const folded = output.finish(observed.kind === 'exit' ? observed.exitCode : null,
          observed.kind === 'failed' ? observed.diagnostic : undefined);
        // A valid review document carries its own complete/partial/failed outcome.
        // Let the host normalize and materialize it even when the vendor exited unsuccessfully.
        if (folded.hasReviewResult) return {
          status: 'complete',
          ...(folded.partialDiagnostic ? { diagnostic: folded.partialDiagnostic } : {}),
        };
        if (observed.kind === 'failed') return { status: 'failed', diagnostic: observed.diagnostic };
        return { status: 'failed', diagnostic: folded.diagnostic };
      } finally {
        subscription.dispose();
        try { await child.dispose(); }
        catch { emit({ kind: 'output-delta', channel: 'reasoning',
          text: 'CodeRabbit process cleanup failed. The original review result is preserved.\n' }); }
      }
    },
  });
}

export function createCodeRabbitExecutionRunFactory(): AgentExecutionRunRuntimeFactory {
  const factory: AgentExecutionRunRuntimeFactory = {
    open(request: AgentExecutionRunOpenRequest, context: AgentRuntimeContext) {
      if (request.kind !== 'create') throw new Error('CodeRabbit execution runs support create only');
      return createRuntime(request, context);
    },
  };
  return Object.freeze(factory);
}
