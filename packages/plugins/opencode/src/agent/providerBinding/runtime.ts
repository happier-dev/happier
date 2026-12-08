import type { AgentSessionProviderBinding } from '@happier-dev/plugin-sdk/agents/runtime';

import { OPENCODE_CONFIG_CONTENT_ENV_KEY } from './adapter.js';
import { readOpenCodeConfigPart, type OpenCodeConfigPart } from '../runtime/server/opencodeConfigContent.js';

export function readOpenCodeProviderConfigPart(
  binding: AgentSessionProviderBinding | undefined,
  env: Readonly<Record<string, string>> | undefined,
): OpenCodeConfigPart | undefined {
  if (binding === undefined) return undefined;
  const content = env?.[OPENCODE_CONFIG_CONTENT_ENV_KEY];
  if (binding.materialization.kind !== 'spawnEnv' || content === undefined) {
    throw new Error('OpenCode Provider binding requires its prepared inline config');
  }
  return readOpenCodeConfigPart(content);
}
