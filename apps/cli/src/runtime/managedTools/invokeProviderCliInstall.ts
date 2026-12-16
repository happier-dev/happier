import type { AgentId, ProviderCliRuntimeInstallPlatform } from '@happier-dev/agents';
import { runCommandCapture } from '@happier-dev/cli-common/process';
import {
  installProviderCli as installProviderCliDefault,
  resolvePlatformFromNodePlatform,
  type InstallProviderCliResult,
  type ProviderCliCommandResolution,
  type ProviderCliInstallIntent,
} from '@happier-dev/cli-common/providers';

import { killProcessTree } from '@/agent/runtime/process/killProcessTree';

const installProviderCliWithOwnedProcesses: typeof installProviderCliDefault = (input) => installProviderCliDefault({
  ...input,
  deps: {
    ...input.deps,
    runCommand: (command) => runCommandCapture({ ...command, terminateOnStop: (child) => killProcessTree(child) }),
  },
});

export type ProviderCliInstallInvocationParams = Readonly<{
  dryRun?: boolean;
  skipIfInstalled?: boolean;
  platform?: string;
  allowVendorRecipeExecution?: boolean;
  intent?: ProviderCliInstallIntent;
  updateTarget?: ProviderCliCommandResolution | null;
}>;

export type ProviderCliInstallInvocationResult =
  | Readonly<{
      ok: true;
      plan: NonNullable<Extract<InstallProviderCliResult, { ok: true }>['plan']>;
      alreadyInstalled: boolean;
      logPath: string | null;
    }>
  | Readonly<{
      ok: false;
      errorCode:
        | 'unsupported-platform'
        | 'install-not-available'
        | 'install-confirmation-required'
        | 'install-failed'
        | 'archive-expanded-byte-limit'
        | 'update-not-available';
      errorMessage: string;
      logPath: string | null;
    }>;

function resolveProviderCliInstallPlatform(params: Readonly<{
  platform?: string;
  nodePlatform: string;
}>): ProviderCliRuntimeInstallPlatform | null {
  const rawPlatform = typeof params.platform === 'string' ? params.platform.trim() : '';
  if (rawPlatform === 'darwin' || rawPlatform === 'linux' || rawPlatform === 'win32') return rawPlatform;
  return resolvePlatformFromNodePlatform(params.nodePlatform);
}

export async function invokeProviderCliInstall(params: Readonly<{
  agentId: AgentId;
  params?: ProviderCliInstallInvocationParams;
  env?: NodeJS.ProcessEnv;
  nodePlatform?: string;
  installProviderCli?: typeof installProviderCliDefault;
  signal?: AbortSignal;
}>): Promise<ProviderCliInstallInvocationResult> {
  const nodePlatform = params.nodePlatform ?? process.platform;
  const platform = resolveProviderCliInstallPlatform({
    platform: params.params?.platform,
    nodePlatform,
  });
  if (!platform) {
    return {
      ok: false,
      errorCode: 'unsupported-platform',
      errorMessage: `Unsupported platform: ${nodePlatform}`,
      logPath: null,
    };
  }

  const installProviderCli = params.installProviderCli ?? installProviderCliWithOwnedProcesses;
  const dryRun = Boolean(params.params?.dryRun);
  const skipIfInstalled = typeof params.params?.skipIfInstalled === 'boolean' ? params.params.skipIfInstalled : true;
  const allowVendorRecipeExecution =
    typeof params.params?.allowVendorRecipeExecution === 'boolean'
      ? params.params.allowVendorRecipeExecution
      : !dryRun;
  const intent = params.params?.intent === 'update' ? 'update' : null;
  const result = await installProviderCli({
    providerId: params.agentId,
    platform,
    dryRun,
    skipIfInstalled,
    allowVendorRecipeExecution,
    env: params.env ?? process.env,
    ...(params.signal ? { signal: params.signal } : {}),
    ...(intent ? { intent, updateTarget: params.params?.updateTarget ?? null } : {}),
  });

  if (!result.ok) {
    return {
      ok: false,
      errorCode:
        result.errorCode === 'no-recipe'
          ? 'install-not-available'
          : result.errorCode === 'vendor-recipe-disallowed'
            ? 'install-confirmation-required'
            : result.errorCode === 'update-not-available' || result.errorCode === 'archive-expanded-byte-limit'
              ? result.errorCode
              : 'install-failed',
      errorMessage: result.errorMessage,
      logPath: result.logPath ?? null,
    };
  }

  return {
    ok: true,
    plan: result.plan,
    alreadyInstalled: result.alreadyInstalled,
    logPath: result.logPath ?? null,
  };
}
