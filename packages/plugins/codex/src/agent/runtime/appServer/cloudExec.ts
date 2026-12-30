import { isPluginError, PluginError, redactBugReportSensitiveText, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
  type createCloudTurnRuntime,
  describeCloudInputCustodyUnknown,
  publishAgentSessionInputCustody,
  type AgentSessionOpenRequest,
  type AgentSessionRuntime,
  type AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isSuccessfulProcessResult, type PluginProcessHandle } from '@happier-dev/plugin-sdk/exec';

import { CODEX_CLOUD_EXEC_ENVIRONMENT_FLAG, CODEX_CLOUD_EXEC_FLAG, CODEX_CLOUD_EXEC_FLAGS } from '../../cli/cloudExecOptions.js';
import { readAgentCloudOriginRepository } from '@happier-dev/plugin-sdk/manifest';
import { CODEX_CLOUD_DEFAULT_REPOSITORY_ORIGIN } from '../../../protocol/cloudRepository.js';
import { readCodexCloudThreadId } from '../../../protocol/runtimeDescriptorV1.js';
import { isExecLaunchRefusal } from './runtime.js';


type CloudSessionTarget =
  | { kind: 'new'; savedEnvironmentId?: string }
  | { kind: 'retained'; providerSessionId: string };

export async function requireCodexCloudGitHubOrigin(
  request: AgentSessionOpenRequest,
  context: AgentSessionRuntimeContext,
  env: Readonly<Record<string, string>>,
): Promise<void> {
  // Match Codex's project discovery in the same cwd and native identity.
  const { exec } = context.services;
  const git = await exec.systemTools.resolve({
    toolId: 'git',
    purpose: 'Read the GitHub origin for a Codex Cloud session',
    cwd: request.cwd,
    signal: context.signal,
  });
  const result = await exec.run({
    executable: git.executable,
    cwd: request.cwd,
    env,
    args: ['remote', 'get-url', 'origin'],
  }, { signal: context.signal, nativeLaunch: context.session.services.nativeLaunch });
  context.signal.throwIfAborted();
  if (isSuccessfulProcessResult(result) && !result.stdoutTruncated
    && readAgentCloudOriginRepository(new TextDecoder().decode(result.stdout), CODEX_CLOUD_DEFAULT_REPOSITORY_ORIGIN) !== null) {
    return;
  }
  throw new PluginError({
    code: 'codex_cloud_github_origin_required', retryable: false,
    message: 'Codex Cloud needs a GitHub.com origin on the selected checkout. Choose a GitHub checkout or enter a saved environment ID.',
  });
}

function diagnostic(code: string, message: string): PluginDiagnosticData {
  return { code, message, severity: 'error' };
}

function readObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readEvent(line: string): Record<string, unknown> | null {
  try {
    return readObject(JSON.parse(line));
  } catch {
    return null;
  }
}

function readPreSubmitFailure(stderr: string): PluginDiagnosticData | null {
  if (CODEX_CLOUD_EXEC_FLAGS.some(flag => stderr.includes(`unexpected argument '${flag}'`))) {
    return diagnostic('agent_cli_update_required', 'Update Codex to a version that supports Cloud exec and saved environments.');
  }
  if (/sign in with chatgpt/i.test(stderr)) {
    return diagnostic('provider_endpoint_auth_required', 'Sign in with a Cloud-enabled ChatGPT account in Codex.');
  }
  if (stderr.includes('remote thread already has an active turn')) {
    return diagnostic('turn_in_progress', 'This thread already has an active turn. Open it in Codex to check its status.');
  }
  return null;
}

export function createCodexCloudSession(
  request: AgentSessionOpenRequest,
  context: AgentSessionRuntimeContext,
  env: Readonly<Record<string, string>>,
  turn: ReturnType<typeof createCloudTurnRuntime>,
  initialTarget: CloudSessionTarget,
): AgentSessionRuntime {
  let target = initialTarget;
  const { emit } = turn;
  const { explicitTurnCancellationSupported, ...runtime } = turn.runtime;
  const supportsInterrupt = context.services.exec.supportsProcessInterrupt === true;
  let active: { turnId: string; child: PluginProcessHandle; interrupt?: Promise<boolean> } | undefined;

  return {
    ...(request.runtimeDescriptorV1 ? { runtimeDescriptorV1: request.runtimeDescriptorV1 } : {}),
    ...runtime,
    ...(supportsInterrupt ? {} : { explicitTurnCancellationSupported }),
    async cancel({ turnId }) {
      if (!supportsInterrupt) return { status: 'unsupported' };
      const observer = active;
      if (!observer || observer.turnId !== turnId) return { status: 'notRunning' };
      const attempt = observer.interrupt ??= observer.child.interrupt?.().catch(() => false) ?? Promise.resolve(false);
      if (await attempt) return { status: 'requested', turnId, outcomeReportedByRuntime: true };
      if (observer.interrupt === attempt) observer.interrupt = undefined;
      return { status: 'unavailable', diagnostic: diagnostic('codex_cloud_interrupt_unavailable',
        'Happier could not interrupt this turn. Open the original thread in Codex to stop it.') };
    },
    async send(input, options) {
      const signal = turn.signalFor(options?.signal);
      const { turnId } = input.delivery;
      const reject = (issue: PluginDiagnosticData) => turn.reject(input, issue);
      const refusal = turn.readTurnRefusal(input, signal,
        diagnostic('provider_request_rejected', 'Codex Cloud requires ordinary text under the original conversation policy.'));
      if (refusal) return reject(refusal);
      const { exec, logger } = context.services;
      let tool: Awaited<ReturnType<typeof exec.systemTools.resolve>>;
      try {
        tool = await exec.systemTools.resolve({ toolId: 'codex-cli', purpose: 'Send a Codex Cloud turn', signal });
      } catch (error) {
        return reject(isPluginError(error)
          ? { code: error.code, severity: 'error', message: error.message, details: error.details }
          : diagnostic('agent_startup_transport_failed', 'The Codex CLI could not be resolved.'));
      }
      if (signal.aborted) {
        return reject(diagnostic('provider_request_rejected', 'Codex Cloud submission was cancelled before launch.'));
      }

      const selectedTarget = target;
      const selector = selectedTarget.kind === 'retained'
        ? ['resume', selectedTarget.providerSessionId]
        : selectedTarget.savedEnvironmentId === undefined
          ? [] : [CODEX_CLOUD_EXEC_ENVIRONMENT_FLAG, selectedTarget.savedEnvironmentId];
      let observedThreadId: string | null = null;
      let mismatched = false;
      let accepted = false;
      let terminal = false;
      let observer: NonNullable<typeof active> | undefined;
      const clearActive = () => {
        if (observer && active === observer) active = undefined;
      };
      const accept = () => {
        if (accepted) return;
        accepted = true;
        publishAgentSessionInputCustody(input, { kind: 'accepted' }, emit);
        emit({ kind: 'turn-start', startedBy: 'host', turnId });
      };

      const consumeLine = (line: string) => {
        const event = readEvent(line);
        if (!event || mismatched || terminal) return;
        if (event.type === 'thread.started') {
          const id = readCodexCloudThreadId(event.thread_id);
          if (!id || (selectedTarget.kind === 'retained' && id !== selectedTarget.providerSessionId)
            || (observedThreadId !== null && id !== observedThreadId)) {
            mismatched = true;
            clearActive();
            return;
          }
          if (observedThreadId === null) {
            observedThreadId = id;
            target = { kind: 'retained', providerSessionId: id };
            emit({ kind: 'provider-session-id', providerSessionId: id });
          }
          return;
        }
        const item = readObject(event.item);
        const completedMessage = event.type === 'item.completed' && item?.type === 'agent_message'
          && typeof item.id === 'string' && typeof item.text === 'string' ? { id: item.id, text: item.text } : null;
        // Codex scopes turn notifications and assistant messages to this
        // child's TurnStart response. The JSONL stream also carries diagnostic
        // items that can appear without a correlated turn.
        if (!observedThreadId || (event.type !== 'turn.started' && event.type !== 'turn.completed'
          && event.type !== 'turn.failed' && !completedMessage)) return;
        if (event.type === 'turn.started' && supportsInterrupt && observer?.child.interrupt) active = observer;
        if (event.type === 'turn.completed' || event.type === 'turn.failed') clearActive();
        accept();
        if (completedMessage) {
          emit({ kind: 'transcript-message-committed', role: 'assistant', turnId, messageId: `${turnId}:${completedMessage.id}`, text: completedMessage.text });
        } else if (event.type === 'turn.completed') {
          terminal = true;
          emit({ kind: 'turn-complete', turnId });
        } else if (event.type === 'turn.failed') {
          terminal = true;
          const reason = readObject(event.error)?.message;
          const message = typeof reason === 'string' ? redactBugReportSensitiveText(reason).trim() : '';
          if (message) emit({ kind: 'transcript-message-committed', role: 'assistant',
            turnId, messageId: `${turnId}:cloud-failure`, text: message });
          emit({ kind: 'turn-failed', turnId,
            diagnostic: diagnostic('provider_request_rejected', message || 'The Codex Cloud turn failed. Open the thread in Codex for details.') });
        }
      };
      let failure: PluginDiagnosticData | null = null;
      try {
        const child = await exec.spawn({
          executable: tool.executable,
          cwd: request.cwd,
          env,
          args: ['exec', CODEX_CLOUD_EXEC_FLAG, '--json', '--skip-git-repo-check', ...selector, '-'],
          stdin: new TextEncoder().encode(input.input.text),
        }, { signal, nativeLaunch: context.session.services.nativeLaunch });
        observer = { turnId, child };
        const decoder = new TextDecoder();
        let pending = '';
        const consume = (text: string) => {
          pending += text;
          let start = 0;
          let end = pending.indexOf('\n');
          while (end !== -1) {
            consumeLine(pending.slice(start, end));
            start = end + 1;
            end = pending.indexOf('\n', start);
          }
          pending = pending.slice(start);
        };
        const subscription = child.onOutput(chunk => {
          if (chunk.stream === 'stdout') consume(decoder.decode(chunk.data, { stream: true }));
        });
        try {
          const output = child.wait();
          // Signal exit ends the observer even if an inherited pipe is still open.
          const result = await Promise.race([
            output,
            child.waitForExit().then(({ observed }) => observed.kind === 'exit' ? output : null),
          ]);
          consume(decoder.decode() + '\n');
          if (result?.termination.observed.kind === 'exit' && result.termination.observed.exitCode !== 0) {
            const stderr = new TextDecoder().decode(result.stderr);
            if (!accepted && !mismatched) {
              const refusal = readPreSubmitFailure(stderr);
              if (refusal) return reject(refusal);
            }
            if (observedThreadId && !mismatched && stderr.includes(`Cloud thread ${observedThreadId} is waiting for approval or user input.`)) {
              // The tagged CLI emits this only after a successful TurnStart for this thread.
              accept();
              failure = diagnostic('approval_context_unavailable', 'Codex Cloud needs approval or input. Open the original thread in Codex to continue.');
            }
          }
        } finally {
          clearActive();
          subscription.dispose();
          // Exec retains custody if it cannot complete cleanup. Preserve the observed turn result.
          void child.dispose().catch(() => logger?.warn('Codex Cloud observer cleanup failed.'));
        }
      } catch (error) {
        if (isExecLaunchRefusal(error)) {
          return reject({ code: error.code, severity: 'error', message: error.message, details: error.details });
        }
        // A transport error alone cannot tell whether Codex accepted the prompt.
      }

      if (!terminal) {
        if (accepted) {
          // Codex 0.180.0 sends turn/interrupt, but Interrupted has no JSONL end row.
          const observedIssue = observer?.interrupt
            ? diagnostic('outcome_unknown', 'The turn’s outcome is unknown. Check the original thread in Codex, where you can stop it if it is still running.')
            : diagnostic('codex_cloud_observation_lost',
              'Live updates from Codex Cloud stopped. Check the original thread in Codex for status.');
          emit({ kind: 'turn-failed', turnId, diagnostic: failure ?? observedIssue });
        } else {
          const issue = failure ?? diagnostic('custody_unknown', 'Check Codex Cloud before sending this message again.');
          publishAgentSessionInputCustody(input, { kind: 'unknown',
            diagnostic: describeCloudInputCustodyUnknown(issue, target.kind === 'retained', 'Codex Cloud') }, emit);
        }
      }
      return { status: 'admitted' };
    },
  };
}
