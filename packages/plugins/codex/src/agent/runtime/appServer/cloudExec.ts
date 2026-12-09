import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentSessionHostServices } from '@happier-dev/plugin-sdk/agents/runtime';
import { isPluginError } from '@happier-dev/plugin-sdk';

type Attachment = Parameters<NonNullable<AgentSessionHostServices['firstTurnAttachment']>>[0];

function readObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function createCodexCloudTurn(
  request: Attachment['request'],
  context: AgentSessionRuntimeContext,
  env: Readonly<Record<string, string>>,
): Attachment['turn'] {
  return async ({ providerSessionId, text, signal }) => {
    // The Rust resume parser otherwise treats an invalid UUID as prompt text.
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(providerSessionId)) {
      return { kind: 'refused', diagnostic: { code: 'provider_request_rejected', severity: 'error',
        message: 'A Codex Cloud thread requires its original UUID.' } };
    }
    const { exec } = context.services;
    const tool = await exec.systemTools.resolve({ toolId: 'codex-cli', purpose: 'Resume Codex Cloud thread', signal })
      .then(value => ({ kind: 'resolved' as const, value }), (error: unknown) => {
        if (!isPluginError(error)) throw error;
        return { kind: 'refused' as const, diagnostic: {
          code: error.code, severity: 'error' as const, message: error.message, details: error.details,
        } };
      });
    if (tool.kind === 'refused') return tool;
    const result = await exec.run({ executable: tool.value.executable, cwd: request.cwd, env,
      args: ['exec', '--cloud', '--json', '--skip-git-repo-check', 'resume', providerSessionId, '-'],
      stdin: new TextEncoder().encode(text),
    }, { signal, nativeLaunch: context.session.services.nativeLaunch });

    let threadId: string | null = null;
    let started = false;
    let completed = false;
    const messages: string[] = [];
    const decoder = new TextDecoder();
    for (const line of decoder.decode(result.stdout).split('\n')) {
      if (!line.trim()) continue;
      let event: Record<string, unknown> | null;
      try { event = readObject(JSON.parse(line)); } catch { continue; }
      if (event?.type === 'thread.started' && typeof event.thread_id === 'string') threadId = event.thread_id;
      if (event?.type === 'turn.started') started = true;
      if (event?.type === 'turn.completed') completed = true;
      if (event?.type === 'item.completed') {
        const item = readObject(event.item);
        if (item?.type === 'agent_message' && typeof item.text === 'string') messages.push(item.text);
      }
    }
    const failure = decoder.decode(result.stderr);
    const observed = result.termination.observed;
    if (threadId && failure.includes(`Cloud thread ${threadId} is waiting for approval or user input.`)) {
      return { kind: 'failed', providerSessionId: threadId, messages, diagnostic: {
        code: 'approval_context_unavailable', severity: 'error',
        message: 'Codex Cloud needs approval or input. Open the original thread in Codex to continue.',
      } };
    }
    if (threadId && completed && observed.kind === 'exit' && observed.exitCode === 0 && !result.stdoutTruncated) {
      return { kind: 'completed', providerSessionId: threadId, messages };
    }
    if (!threadId && observed.kind === 'exit' && /sign in with chatgpt/i.test(failure)) {
      return { kind: 'refused', diagnostic: { code: 'provider_endpoint_auth_required', severity: 'error',
        message: 'Sign in with a Cloud-enabled ChatGPT account in Codex.' } };
    }
    if (!threadId && observed.kind === 'exit' && failure.includes("unexpected argument '--cloud'")) {
      return { kind: 'refused', diagnostic: { code: 'agent_cli_update_required', severity: 'error',
        message: 'Update Codex to a version that supports Cloud exec.' } };
    }
    if (threadId && started) {
      return { kind: 'failed', providerSessionId: threadId, messages, diagnostic: {
        code: 'provider_request_rejected', severity: 'error',
        message: 'Codex Cloud did not confirm completion. Check the original thread before retrying.',
      } };
    }
    return { kind: 'unconfirmed', diagnostic: { code: 'custody_unknown', severity: 'error',
      message: 'Check the original Codex Cloud thread before sending this follow-up again.' } };
  };
}
