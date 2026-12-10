import { isPluginError, PluginError, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
  publishAgentSessionInputCustody,
  type AgentSessionOpenRequest,
  type AgentSessionRuntime,
  type AgentSessionRuntimeContext,
  type AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isSuccessfulProcessResult } from '@happier-dev/plugin-sdk/exec';

import { CODEX_CLOUD_EXEC_ENVIRONMENT_FLAG, CODEX_CLOUD_EXEC_FLAG, CODEX_CLOUD_EXEC_FLAGS } from '../../cli/cloudExecOptions.js';
import { readCodexCloudThreadId } from '../../../protocol/runtimeDescriptorV1.js';
import { isExecLaunchRefusal } from './runtime.js';

type RuntimeEventInput<Event = AgentSessionRuntimeEvent> = Event extends AgentSessionRuntimeEvent
  ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'> : never;

type CloudSessionTarget =
  | { kind: 'new'; savedEnvironmentId?: string }
  | { kind: 'retained'; providerSessionId: string };

const originPorts = new Map([['git', '9418'], ['http', '80'], ['https', '443'], ['ssh', '22']]);

function isCodexGitHubOrigin(value: string): boolean {
  // Match Codex's raw remote grammar. URL decoding or path normalization can
  // accept an origin for which Codex would fall back to a project-less thread.
  const origin = value.trim().replace(/\/+$/, '').replace(/\.git$/, '');
  const url = /^(git|https?|ssh):\/\/([^/?#]+)\/([^?#]+)/.exec(origin);
  const scp = url ? null : /^(?:[^/:]+@)?(github\.com):([^?#]+)$/i.exec(origin);
  if (!url && !scp) return false;
  const [, scheme = '', authority, urlPath] = url ?? [];
  const host = (authority?.split('@').at(-1) ?? scp?.[1])?.trim().toLowerCase();
  if (host !== 'github.com' && host !== `github.com:${originPorts.get(scheme)}`
    && !(scheme === 'ssh' && host === 'ssh.github.com:443')) return false;
  const path = (urlPath ?? scp?.[2] ?? '').trim().replace(/\/+$/, '').replace(/\.git$/, '');
  const parts = path.split('/').filter(Boolean);
  return parts.length === 2 && parts.every(part => /^[a-z\d_.-]+$/i.test(part) && part !== '.' && part !== '..');
}

export async function requireCodexCloudGitHubOrigin(
  request: AgentSessionOpenRequest,
  context: AgentSessionRuntimeContext,
  env: Readonly<Record<string, string>>,
): Promise<void> {
  // Match Codex's project discovery in the same cwd and native identity.
  const result = await context.services.exec.run({
    executable: { provider: 'path', command: 'git' },
    cwd: request.cwd,
    env,
    args: ['remote', 'get-url', 'origin'],
  }, { signal: context.signal, nativeLaunch: context.session.services.nativeLaunch });
  context.signal.throwIfAborted();
  if (isSuccessfulProcessResult(result) && !result.stdoutTruncated
    && isCodexGitHubOrigin(new TextDecoder().decode(result.stdout))) {
    return;
  }
  throw new PluginError({
    code: 'codex_cloud_github_origin_required', retryable: false,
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
  initialTarget: CloudSessionTarget,
): AgentSessionRuntime {
  let target = initialTarget;
  const lifetime = new AbortController();
  const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
  let sequence = 0;
  const emit = (event: RuntimeEventInput) => {
    const published = { ...event, sequence: ++sequence, sessionId: request.sessionId, emittedAtMs: Date.now() };
    for (const listener of listeners) listener(published);
  };

  return {
    ...(request.runtimeDescriptorV1 ? { runtimeDescriptorV1: request.runtimeDescriptorV1 } : {}),
    nativeGoalControlsSupported: false,
    inFlightSteerSupported: false,
    skillsDelivered: false,
    functionToolsDelivered: false,
    runtimeCapabilities: {
      localControl: null,
      sessionStorage: null,
      tools: null,
      handoff: null,
      executionRun: { supported: false },
      backend: { session: { media: { acceptsImageInput: { supported: false } } } },
      sessionCapabilities: {
        sessionListing: 'unsupported',
        sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' },
        sessionRollback: { conversation: 'unsupported' },
        compaction: null,
        usageReporting: 'unsupported',
      },
    },
    watch(listener) {
      listeners.add(listener);
      return { dispose() { listeners.delete(listener); } };
    },
    dispose() {
      lifetime.abort();
    },
    async cancel() {
      return { status: 'unsupported' };
    },
    async updateConfiguration() {
      return {
        status: 'unsupported',
        diagnostic: diagnostic('codex_configuration_unsupported', 'Codex Cloud uses the configuration of its original conversation.'),
      };
    },
    async send(input, options) {
      const signal = AbortSignal.any([context.signal, lifetime.signal, ...(options?.signal ? [options.signal] : [])]);
      const { turnId } = input.delivery;
      const reject = (issue: PluginDiagnosticData) => {
        publishAgentSessionInputCustody(input, { kind: 'rejected', diagnostic: issue, retryable: false }, emit);
        return { status: 'rejected' as const, diagnostic: issue, retryable: false };
      };
      if (signal.aborted || input.delivery.kind === 'steer' || input.causalPermissionAuthority
        || input.input.structuredInput !== undefined || input.input.outputSchema !== undefined || !input.input.text.trim()) {
        return reject(diagnostic('provider_request_rejected', 'Codex Cloud requires ordinary text under the original conversation policy.'));
      }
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
        accept();
        if (completedMessage) {
          emit({ kind: 'transcript-message-committed', role: 'assistant', turnId, messageId: `${turnId}:${completedMessage.id}`, text: completedMessage.text });
        } else if (event.type === 'turn.completed') {
          terminal = true;
          emit({ kind: 'turn-complete', turnId });
        } else if (event.type === 'turn.failed') {
          terminal = true;
          emit({ kind: 'turn-failed', turnId, diagnostic: diagnostic('provider_request_rejected', 'The Codex Cloud turn failed. Open the thread in Codex for details.') });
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
          emit({ kind: 'turn-failed', turnId, diagnostic: failure ?? diagnostic('codex_cloud_observation_lost',
            'Live updates from Codex Cloud stopped. Check the original thread in Codex for status.') });
        } else {
          publishAgentSessionInputCustody(input, { kind: 'unknown', diagnostic: failure ?? diagnostic('custody_unknown',
            'Check Codex Cloud before sending this message again.') }, emit);
        }
      }
      return { status: 'admitted' };
    },
  };
}
