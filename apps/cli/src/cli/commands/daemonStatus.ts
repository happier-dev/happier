import { kv, sectionTitle } from '@happier-dev/cli-common/output';

import { writeJsonStdout } from '@/cli/output/jsonEnvelope';

import { printDaemonHelp, shouldPrintDaemonHelp } from './daemonHelp';

export async function handleDaemonStatusCommand(args: readonly string[]): Promise<void> {
  if (shouldPrintDaemonHelp(args)) {
    printDaemonHelp();
    return;
  }
  const desktopBundleFlag = args.findIndex((arg) => arg === '--desktop-bundle-id');
  if (desktopBundleFlag !== -1) {
    const { recordDesktopDaemonServiceUse } = await import('@/daemon/service/cli');
    await recordDesktopDaemonServiceUse(args[desktopBundleFlag + 1] ?? '');
  }
  const statuses = args.includes('--all') ? await (await import('@/daemon/multiDaemon')).listDaemonStatusesForAllKnownServers() : null;
  if (args.includes('--json')) {
    if (statuses) {
      const [{ configuration }, { createServerUrlComparableKey }] = await Promise.all([
        import('@/configuration'),
        import('@happier-dev/protocol/server/urls/serverUrlComparableKey'),
      ]);
      const activeRelayUrl = configuration.publicServerUrl || configuration.serverUrl;
      const activeComparableKey = (() => {
        try {
          return createServerUrlComparableKey(activeRelayUrl);
        } catch {
          return null;
        }
      })();
      // `listDaemonStatusesForAllKnownServers` owns which service serves each server.
      const entries = statuses.map((entry) => {
        return {
          serverId: entry.serverId,
          name: entry.name,
          serverUrl: entry.serverUrl,
          daemonStatePath: entry.daemonStatePath,
          comparableKey: entry.comparableKey,
          ...(entry.auth ? { auth: entry.auth } : {}),
          ...(entry.drift ? { drift: { ...entry.drift, activeRelayUrl: activeRelayUrl } } : {}),
          service: {
            installed: entry.service.installed,
            running: typeof entry.service.running === 'boolean'
              ? entry.service.running
              : entry.service.installed && entry.daemon.running,
            platform: entry.service.platform ?? null,
            installedPath: entry.service.installedPath ?? null,
          },
          daemon: {
            installed: entry.service.installed,
            running: entry.daemon.running,
            presence: entry.daemon.presence,
            pid: entry.daemon.pid,
            httpPort: entry.daemon.httpPort ?? null,
            staleStateFile: Boolean(entry.daemon.staleStateFile),
          },
        };
      });
      await writeJsonStdout({
        active: {
          serverId: configuration.activeServerId,
          relayUrl: activeRelayUrl,
          comparableKey: activeComparableKey,
        },
        entries,
      });
      process.exit(0);
    }
    const snapshot = await (await import('@/daemon/statusSnapshot')).readDaemonStatusSnapshot();
    await writeJsonStdout(snapshot);
    process.exit(0);
  }

  if (statuses) {
    for (const entry of statuses) {
      const state = entry.daemon.presence === 'unverified' ? 'unverified (authenticated control unavailable)' : entry.daemon.running ? `running (pid ${entry.daemon.pid ?? '—'})` : 'not running';
      console.log(sectionTitle(`${entry.name} (${entry.serverId})`));
      if (entry.serverUrl) console.log(`  ${kv('Relay:', entry.serverUrl)}`);
      console.log(`  ${kv('Daemon:', state)}`);
      if (entry.daemon.staleStateFile) console.log(`  ${kv('Note:', `stale state file: ${entry.daemonStatePath}`)}`);
      console.log('');
    }
    process.exit(0);
  }
  const { runDoctorCommand } = await import('@/ui/doctor');
  await runDoctorCommand('daemon');
  process.exit(0);
}
