import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isPluginError, isRecord } from '@happier-dev/plugin-sdk';
import { readJsonlFileBackwardPage } from '@happier-dev/plugin-sdk/sessions/file-stores';

import { resolveClaudeConfigDir } from '../environment.js';
import { resolveClaudeJsonlSessionFile } from '../surfaces/sessions/external/files.js';

const PAGE_BYTES = 256 * 1024;
/** Anthropic's own names, and those of Bedrock and Vertex. */
const CLAUDE_MODEL_NAME = /^(?:claude-|(?:[a-z-]+\.)?anthropic\.claude-|arn:)/u;

async function readLastAnswerModel(filePath: string, signal: AbortSignal | undefined): Promise<string | null> {
  let endOffsetBytes: number | null = null;
  while (true) {
    const page = await readJsonlFileBackwardPage({ filePath, endOffsetBytes, maxBytes: PAGE_BYTES, maxItems: PAGE_BYTES, signal });
    for (const { value } of [...page.items].reverse()) {
      const model = isRecord(value) && value.type === 'assistant' && value.isSidechain !== true && isRecord(value.message)
        ? value.message.model : null;
      if (typeof model === 'string' && model && model !== '<synthetic>') return model;
    }
    if (page.reachedStart) return null;
    endOffsetBytes = page.nextEndOffsetBytes;
  }
}

async function readUserSettings(configDir: string): Promise<Readonly<Record<string, unknown>>> {
  try {
    const settings: unknown = JSON.parse(await readFile(join(configDir, 'settings.json'), 'utf8'));
    return isRecord(settings) ? settings : {};
  } catch {
    return {};
  }
}

/**
 * Claude 2.1.358 reopens a conversation with the model of its last answer, also when only a Provider had that
 * model. Returns the model to name at the launch instead: the person's own default. Null leaves Claude alone.
 */
export async function resolveClaudeOwnModelAfterProvider(input: Readonly<{
  /** The conversation being reopened or forked; null for a new one. */
  providerSessionId: string | null;
  selectedModelId: string | null;
  launchEnv: Readonly<Record<string, string | undefined>>;
  signal?: AbortSignal;
}>): Promise<string | null> {
  // Claude follows this variable before the conversation's own model.
  if (!input.providerSessionId || input.selectedModelId || input.launchEnv.ANTHROPIC_MODEL) return null;
  const configDir = resolveClaudeConfigDir(input.launchEnv);
  const file = await resolveClaudeJsonlSessionFile({ source: { kind: 'claudeConfig', configDir }, env: input.launchEnv,
    remoteSessionId: input.providerSessionId, signal: input.signal });
  const lastModel = file && await readLastAnswerModel(file.filePath, input.signal).catch((error: unknown) => {
    if (!isPluginError(error) || error.code !== 'JSONL_RECORD_TOO_LARGE') throw error;
    input.signal?.throwIfAborted();
    return null;
  });
  if (!lastModel || CLAUDE_MODEL_NAME.test(lastModel)) return null;
  const { model, env } = await readUserSettings(configDir);
  if (typeof model === 'string' && model.trim()) return model.trim();
  // The person's own gateway names its models freely, so such a name can be theirs.
  return input.launchEnv.ANTHROPIC_BASE_URL || (isRecord(env) && env.ANTHROPIC_BASE_URL) ? null : 'default';
}
