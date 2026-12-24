import { buildHappyCliSubprocessLaunchSpec, type HappyCliSubprocessLaunchOptions } from '@/utils/spawnHappyCLI';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import { createAllowedEnvKeySet, isAllowedEnvKey } from '@/utils/env/envKeyAllowlist';
import { buildScopedProcessEnv } from '@/utils/processEnv/buildScopedProcessEnv';
import { finalizeSessionChildEnvironment, LEGACY_CGROUP_SELF_MIGRATION_ENV_KEY } from '@/session/runtime/control/finalizeSessionChildEnvironment';
import { selectTrustedSessionControlEnvironment } from '@/session/runtime/control/sessionControlEnvironment';
import { resolveStackProcessKindOverrideForSessionSpawn } from '@/daemon/spawn/resolveStackProcessKindOverrideForSessionSpawn';
import { buildSystemdScopedHappyCliLaunchSpec } from '../linux/linuxProcessLaunchScope';
import { PROCESS_OWNER_ENV_KEY, readHostProcessOwnerTag, withHostProcessOwnerEnvironment, withProcessOwnerEnvironment } from '@/processes/ownerTag';
import { createHappierLinuxScopeName } from '../linux/systemdUserResourceGovernor';

type TmuxSpawnAgentId = CatalogAgentId | 'acp-catalog';

export function buildTmuxWindowEnv(
  daemonEnv: NodeJS.ProcessEnv,
  extraEnv: Record<string, string>,
  platform: NodeJS.Platform = process.platform,
  unsetEnvKeys?: readonly string[],
): Record<string, string> {
  const essentialKeys = [
    'PATH',
    'HOME',
    'SHELL',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TERM',
    'TMPDIR',
    'TSX_TSCONFIG_PATH',
    'USER',
    'LOGNAME',
    'DBUS_SESSION_BUS_ADDRESS',
    'XDG_RUNTIME_DIR',
  ] as const;

  const allowedKeys = createAllowedEnvKeySet(essentialKeys, platform);
  const filteredDaemonEnv = Object.fromEntries(
    Object.entries(daemonEnv)
      .filter(([key, value]) => (
        isAllowedEnvKey(key, allowedKeys, platform)
        && typeof value === 'string'
        && value.length > 0
      )),
  ) as Record<string, string>;

  const merged = buildScopedProcessEnv({
    baseEnv: filteredDaemonEnv,
    explicitEnv: extraEnv,
    unsetEnvKeys,
  });
  const stackProcessKindOverride = resolveStackProcessKindOverrideForSessionSpawn(daemonEnv);
  return finalizeSessionChildEnvironment({
    environment: merged,
    canonicalSessionControlEnvironment: selectTrustedSessionControlEnvironment(extraEnv),
    stackProcessKind:
      stackProcessKindOverride.HAPPIER_STACK_PROCESS_KIND === 'session' ? 'session' : null,
  }) as Record<string, string>;
}

export async function buildTmuxSpawnConfig(params: {
  startingMode?: 'terminal' | 'remote';
  agent: TmuxSpawnAgentId;
  directory: string;
  extraEnv: Record<string, string>;
  tmuxCommandEnv?: Record<string, string>;
  unsetEnvKeys?: readonly string[];
  extraArgs?: string[];
  launchOptions?: HappyCliSubprocessLaunchOptions;
  memoryHighBytes?: number | null;
  sessionId?: string;
  happierHomeDir?: string;
}): Promise<{
  commandTokens: string[];
  tmuxEnv: Record<string, string>;
  tmuxCommandEnv: Record<string, string>;
  directory: string;
  unsetEnvKeys: readonly string[];
  linuxLaunchUnit?: string;
}> {
  const args = [
    params.agent,
    '--happy-starting-mode',
    params.startingMode ?? 'remote',
    '--started-by',
    'daemon',
    ...(params.extraArgs ?? []),
  ];

  const launchSpec = buildHappyCliSubprocessLaunchSpec(args, params.launchOptions);
  const stampOwner = (environment: Record<string, string>) => params.sessionId
    ? withProcessOwnerEnvironment(environment, { kind: 'session', sessionId: params.sessionId }, params.happierHomeDir)
    : process.platform === 'linux'
      ? withHostProcessOwnerEnvironment(environment, readHostProcessOwnerTag(process.env))
      : environment;
  const unsetEnvKeys = [...new Set([...(params.unsetEnvKeys ?? []), LEGACY_CGROUP_SELF_MIGRATION_ENV_KEY])].filter(key =>
    !(params.sessionId || process.platform === 'linux') || key.toUpperCase() !== PROCESS_OWNER_ENV_KEY);
  const initialTmuxEnv = buildTmuxWindowEnv(
    process.env,
    stampOwner({ ...params.extraEnv, ...(launchSpec.env ?? {}) }),
    process.platform,
    unsetEnvKeys,
  );
  const scopedLaunchSpec = process.platform === 'linux'
    ? await buildSystemdScopedHappyCliLaunchSpec({
      launchSpec: { ...launchSpec, env: initialTmuxEnv },
      // The daemon asks systemd. The Session's own environment may withhold the user bus.
      environment: process.env,
      unit: createHappierLinuxScopeName(initialTmuxEnv.HAPPIER_PROCESS_OWNER),
      memoryHighBytes: params.memoryHighBytes,
    })
    : null;
  const effectiveLaunchSpec = scopedLaunchSpec ?? launchSpec;
  const commandTokens = [effectiveLaunchSpec.filePath, ...effectiveLaunchSpec.args];
  const tmuxEnv = buildTmuxWindowEnv(
    process.env,
    stampOwner({ ...params.extraEnv, ...(effectiveLaunchSpec.env ?? {}) }),
    process.platform,
    unsetEnvKeys,
  );

  const tmuxCommandEnv: Record<string, string> = { ...(params.tmuxCommandEnv ?? {}) };
  const tmuxTmpDir = tmuxCommandEnv.TMUX_TMPDIR;
  if (typeof tmuxTmpDir !== 'string' || tmuxTmpDir.length === 0) {
    delete tmuxCommandEnv.TMUX_TMPDIR;
  }

  return {
    commandTokens,
    ...(scopedLaunchSpec?.linuxLaunchUnit ? { linuxLaunchUnit: scopedLaunchSpec.linuxLaunchUnit } : {}),
    tmuxEnv,
    tmuxCommandEnv,
    directory: params.directory,
    unsetEnvKeys,
  };
}
