import { getBuiltInAcpConfig } from '@happier-dev/agents';
import { runCommandCapture } from '@happier-dev/cli-common/process';

import { resolveAcpCatalogTransportHandler } from '@/agent/acp/catalog/transport/resolveAcpCatalogTransportHandler';
import type { DaemonSpawnHooks } from '@/daemon/spawnHooks';
import { buildMissingProviderCliCommandErrorMessage } from '@/runtime/managedTools/requireProviderCliCommand';
import { resolveProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { AGY_BACKGROUND_PROBE_ENV } from '../acp/agyAcpLaunch';
import { AGY_CLI_RELEASES } from '../cliReleases';

export const agyDaemonSpawnHooks: DaemonSpawnHooks = {
  validateSpawn: async ({ directory, environmentVariables }) => {
    const env = { ...process.env, ...environmentVariables };
    const launch = resolveProviderCliLaunchSpec('agy', { processEnv: env });
    if (!launch) {
      return { ok: false, errorMessage: buildMissingProviderCliCommandErrorMessage('agy', { processEnv: env }) };
    }
    const config = getBuiltInAcpConfig('agy');
    if (!config) throw new Error('Missing built-in Antigravity ACP configuration');
    const probe = await runCommandCapture({
      cmd: launch.command,
      args: [...launch.args, ...config.launcher.args, '--help'],
      cwd: directory,
      env: { ...env, ...AGY_BACKGROUND_PROBE_ENV },
      timeoutMs: resolveAcpCatalogTransportHandler(config.transportProfile, 'agy').getInitTimeout(),
    });
    if (probe.kind === 'exited' && probe.status === 0) {
      // Some installations print help to stderr, and Homebrew's wrapper execs the
      // `antigravity` binary without overriding argv[0]. Generic top-level help is not ACP support.
      if (/^Usage:\s+(?:agy|antigravity)(?:\.exe)?\s+acp(?:\s|$)/mi.test(probe.stdout + '\n' + probe.stderr)) return { ok: true };
    }
    return {
      ok: false,
      reasonCode: 'agy_native_acp_unavailable',
      errorMessage: `The installed Antigravity CLI could not run agy acp --help. Use Antigravity CLI ${AGY_CLI_RELEASES.sessions} or newer (agy update).`,
    };
  },
};
