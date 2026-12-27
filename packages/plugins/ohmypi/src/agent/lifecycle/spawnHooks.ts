import { isRecord } from '@happier-dev/plugin-sdk';
import type { PluginHookDecisionResult } from '@happier-dev/plugin-sdk/hooks';

import { OH_MY_PI_SESSION_FILE_STORE_DESCRIPTOR_V1 } from '../sessionFileStoreDescriptor.js';

export async function resolveOhMyPiDaemonSpawnPrerequisites(
  _event: unknown,
  _context?: unknown,
): Promise<PluginHookDecisionResult> {
  // Qualified account preparation and native model selection happen at open.
  return { decision: 'allow' };
}

export function augmentOhMyPiDaemonSpawnEnv(event: unknown): Record<string, string> {
  if (!isRecord(event)) return {};
  const payload = isRecord(event.payload) ? event.payload : event;
  const selection = payload.runtimeSelection;
  if (!isRecord(selection)) return {};
  const { agentDirEnvVar } = OH_MY_PI_SESSION_FILE_STORE_DESCRIPTOR_V1;
  const explicitHome = isRecord(selection.env) ? selection.env[agentDirEnvVar] : undefined;
  if (typeof explicitHome === 'string' && explicitHome.trim()) return {};

  const descriptor = selection.runtimeDescriptorV1;
  if (!isRecord(descriptor) || !isRecord(descriptor.agent)) return {};
  const { agentDir } = descriptor.agent;
  return typeof agentDir === 'string' && agentDir.trim() ? { [agentDirEnvVar]: agentDir } : {};
}
