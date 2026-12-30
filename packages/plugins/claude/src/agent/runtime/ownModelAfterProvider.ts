import { isPluginError, isRecord } from '@happier-dev/plugin-sdk';
import { readJsonlFileBackwardPage } from '@happier-dev/plugin-sdk/sessions/file-stores';

import type { ClaudeSettingSourceV2 } from '../../agentSettings/definition.js';
import { resolveClaudeConfigDir } from '../environment.js';
import { listClaudeSettingsFiles, readClaudeJsonFile, resolveClaudeProjectSettingsDirectories } from '../settings/nativeSettingsFiles.js';
import { resolveClaudeJsonlSessionFile } from '../surfaces/sessions/external/files.js';
import { readClaudeRuntimeString } from './shared/runtimeHelpers.js';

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

type ClaudeOwnModelSettingsInput = Readonly<{
  directory: string;
  launchEnv: Readonly<Record<string, string | undefined>>;
  settingSources?: readonly ClaudeSettingSourceV2[];
}>;

async function readClaudeOwnModelSettings(input: ClaudeOwnModelSettingsInput) {
  const projectDirectories = input.settingSources?.every(source => source === 'user')
    ? []
    : [...new Set([input.directory, ...await resolveClaudeProjectSettingsDirectories(input.directory).catch(() => [])])];
  const paths = listClaudeSettingsFiles({
    configDir: resolveClaudeConfigDir(input.launchEnv), projectDirectories, env: input.launchEnv,
    settingSources: input.settingSources,
  });
  let model: string | null = null;
  let environmentModel = readClaudeRuntimeString(input.launchEnv.ANTHROPIC_MODEL);
  let gateway = readClaudeRuntimeString(input.launchEnv.ANTHROPIC_BASE_URL);
  for (const settings of await Promise.all(paths.map(path => readClaudeJsonFile(path).catch(() => null)))) {
    model = readClaudeRuntimeString(settings?.model) ?? model;
    if (isRecord(settings?.env)) {
      environmentModel = readClaudeRuntimeString(settings.env.ANTHROPIC_MODEL) ?? environmentModel;
      gateway = readClaudeRuntimeString(settings.env.ANTHROPIC_BASE_URL) ?? gateway;
    }
  }
  return { model, environmentModel, gateway };
}

/** Claude's literal 'default' ignores a configured model. Pass the configured selector back to Claude. */
export async function resolveClaudeOwnModelDefault(input: ClaudeOwnModelSettingsInput): Promise<string> {
  const { model, environmentModel } = await readClaudeOwnModelSettings(input);
  return environmentModel ?? model ?? 'default';
}

/**
 * Claude 2.1.358 reopens a conversation with the model of its last answer. An explicit reset must take
 * precedence over that history. Without a choice, retain Claude's normal resume and the Provider fallback.
 */
export async function resolveClaudeResumeModelOverride(input: ClaudeOwnModelSettingsInput & Readonly<{
  /** The conversation being reopened or forked; null for a new one. */
  providerSessionId: string | null;
  selectedModelId: string | null;
  resetToDefault: boolean;
  signal?: AbortSignal;
}>): Promise<string | null> {
  if (!input.providerSessionId || input.selectedModelId) return null;
  if (input.resetToDefault) return await resolveClaudeOwnModelDefault(input);
  // Claude follows this variable before the conversation's own model.
  if (input.launchEnv.ANTHROPIC_MODEL) return null;
  const configDir = resolveClaudeConfigDir(input.launchEnv);
  const file = await resolveClaudeJsonlSessionFile({ source: { kind: 'claudeConfig', configDir }, env: input.launchEnv,
    remoteSessionId: input.providerSessionId, signal: input.signal });
  const lastModel = file && await readLastAnswerModel(file.filePath, input.signal).catch((error: unknown) => {
    if (!isPluginError(error) || error.code !== 'JSONL_RECORD_TOO_LARGE') throw error;
    input.signal?.throwIfAborted();
    return null;
  });
  if (!lastModel || CLAUDE_MODEL_NAME.test(lastModel)) return null;
  const { model, environmentModel, gateway } = await readClaudeOwnModelSettings(input);
  if (environmentModel) return null;
  if (model) return model;
  // The person's own gateway names its models freely, so such a name can be theirs.
  return gateway ? null : 'default';
}
