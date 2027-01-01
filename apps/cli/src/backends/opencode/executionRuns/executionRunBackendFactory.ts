import { normalizeOpenCodeBackendMode } from '@happier-dev/agents';

import { createOpenCodeBackend } from '@/backends/opencode/acp/backend';
import { permissionModeForExecutionRunPolicy } from '@/agent/executionRuns/policy/permissionModeForExecutionRunPolicy';
import type { ExecutionRunBackendFactory } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { createOpenCodeServerExecutionRunBackend } from './createOpenCodeServerExecutionRunBackend';

function resolveOpenCodeExecutionRunBackendMode(args: Readonly<{
  env: NodeJS.ProcessEnv | undefined;
  accountSettings?: Readonly<Record<string, unknown>> | null;
}>): 'server' | 'acp' {
  const raw = typeof args.env?.HAPPIER_OPENCODE_BACKEND_MODE === 'string'
    ? args.env.HAPPIER_OPENCODE_BACKEND_MODE.trim().toLowerCase()
    : '';
  if (raw === 'acp') return 'acp';
  if (args.accountSettings) {
    return normalizeOpenCodeBackendMode(args.accountSettings.opencodeBackendMode);
  }
  return 'server';
}

export const executionRunBackendFactory: ExecutionRunBackendFactory = (opts) => {
  const env = opts.isolation?.env;
  const permissionMode = permissionModeForExecutionRunPolicy(opts.permissionMode);

  if (resolveOpenCodeExecutionRunBackendMode({ env, accountSettings: opts.accountSettings }) === 'acp') {
    return createOpenCodeBackend({
      cwd: opts.cwd,
      env,
      ...(opts.isolation?.unsetEnv?.length ? { unsetEnv: opts.isolation.unsetEnv } : {}),
      permissionHandler: opts.permissionHandler,
      permissionMode,
    });
  }

  return createOpenCodeServerExecutionRunBackend({
    cwd: opts.cwd,
    env,
    modelId: opts.modelId,
    sessionConfigOptionOverrides: opts.sessionConfigOptionOverrides,
    ...(opts.sendSessionEvent ? { sendSessionEvent: opts.sendSessionEvent } : {}),
    permissionHandler: opts.permissionHandler,
    permissionMode,
  });
};
