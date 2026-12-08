import type { AgentBackend } from '@/agent/core/AgentBackend';
import { runOneShotAgentTextPrompt } from '@/agent/executionRuns/runtime/runEphemeralExecutionRunTextPrompt';

import { buildCommitMessagePrompt } from './buildCommitMessagePrompt';
import { loadScmCommitMessageContext } from './loadScmCommitMessageContext';
import { parseCommitMessageModelOutput } from './parseCommitMessageModelOutput';

export async function runScmCommitMessageTask(params: Readonly<{
  workingDirectory: string;
  createBackend: () => AgentBackend;
  instructions?: string;
  scope?: unknown;
  maxFiles?: number;
  maxTotalDiffChars?: number;
}>): Promise<
  | { ok: true; result: { title: string; body: string; message: string; confidence?: number } }
  | { ok: false; errorCode: string; error: string }
> {
  const context = await loadScmCommitMessageContext({
    workingDirectory: params.workingDirectory,
    maxFiles: typeof params.maxFiles === 'number' ? params.maxFiles : 20,
    maxTotalDiffChars: typeof params.maxTotalDiffChars === 'number' ? params.maxTotalDiffChars : 60_000,
    scope: params.scope,
  });
  if (!context.ok) return context;

  const prompt = buildCommitMessagePrompt({
    snapshot: context.snapshot,
    diffsByPath: context.diffsByPath,
    instructions: params.instructions,
  });

  let text: string;
  try {
    text = await runOneShotAgentTextPrompt({ backend: params.createBackend(), prompt });
  } catch (error) {
    return { ok: false, errorCode: 'task_failed', error: error instanceof Error ? error.message : 'Task failed' };
  }

  const parsed = parseCommitMessageModelOutput(text);
  if (!parsed) return { ok: false, errorCode: 'invalid_output', error: 'Empty output' };

  return {
    ok: true,
    result: {
      title: parsed.title,
      body: typeof parsed.body === 'string' ? parsed.body : '',
      message: parsed.message ?? parsed.title,
      ...(typeof parsed.confidence === 'number' ? { confidence: parsed.confidence } : {}),
    },
  };
}
