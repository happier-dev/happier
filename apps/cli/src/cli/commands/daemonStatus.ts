import { banner, kv, sectionTitle } from '@happier-dev/cli-common/output';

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
  const [{ default: chalk }, { inspectDaemonRunningStateAndCleanupStaleState }] = await Promise.all([
    import('chalk'),
    import('@/daemon/controlClientCore'),
  ]);
  console.log(`\n${banner('Happier daemon')}\n`);
  console.log(chalk.bold('\n🤖 Daemon Status'));
  try {
    const inspection = await inspectDaemonRunningStateAndCleanupStaleState();
    const state = 'state' in inspection
      ? inspection.state
      : inspection.status === 'not-running'
        ? null
        : await (await import('@/persistence')).readDaemonState();

    if (inspection.status === 'running') {
      const runningState = inspection.state;
      const [
        { configuration },
        { resolveActiveServerAuthReadiness },
        { formatRelayAccountIdentity },
        { readAccountIdFromToken },
      ] = await Promise.all([
        import('@/configuration'),
        import('@/auth/resolveActiveServerAuthReadiness'),
        import('@/auth/formatRelayAccountIdentity'),
        import('@/cloud/decodeJwtPayload'),
      ]);
      console.log(chalk.green('✓ Daemon is running'));
      const readiness = await resolveActiveServerAuthReadiness().catch(() => null);
      console.log(`  Connected to ${formatRelayAccountIdentity({
        serverUrl: configuration.publicServerUrl || configuration.serverUrl,
        accountLabel: readiness?.accountLabel ?? null,
        accountId: readiness?.credentials?.token ? readAccountIdFromToken(readiness.credentials.token) : null,
      })}`);
      console.log(`  PID: ${runningState.pid}`);
      console.log(`  Started: ${new Date(runningState.startedAt).toLocaleString()}`);
      console.log(`  CLI Version: ${runningState.startedWithCliVersion}`);
      if (runningState.startedWithRuntimeEntrypoint) {
        console.log(`  Runtime: ${runningState.startedWithRuntimeEntrypoint}`);
        console.log(`  Runtime Built: ${runningState.startedWithRuntimeBuiltAt ?? '(unverified)'}`);
      }
      if (runningState.httpPort) {
        console.log(`  HTTP Port: ${runningState.httpPort}`);
      }
      console.log(`  Machine RPCs: ${inspection.machineControlReady === true
        ? chalk.green('registered')
        : inspection.machineControlReady === false
          ? chalk.red('not registered — this daemon cannot serve machine RPCs')
          : chalk.gray('(unknown — readiness unconfirmed)')}`);
    } else if (inspection.status === 'starting') {
      console.log(chalk.yellow('⚠️  Daemon is starting or control status is unknown'));
      console.log(`  PID: ${'pid' in inspection ? inspection.pid : inspection.state.pid}`);
    } else if (state) {
      console.log(chalk.yellow('⚠️  Daemon state exists but process not running (stale)'));
    } else {
      console.log(chalk.red('❌ Daemon is not running'));
    }

    if (state) {
      const [{ configuration }, { redactDaemonStateForDisplay }] = await Promise.all([
        import('@/configuration'),
        import('@/ui/doctorRedaction'),
      ]);
      console.log(chalk.bold('\n📄 Daemon State:'));
      console.log(chalk.blue(`Location: ${configuration.daemonStateFile}`));
      console.log(chalk.gray(JSON.stringify(redactDaemonStateForDisplay(state), null, 2)));
    }
  } catch {
    console.log(chalk.red('❌ Error checking daemon status'));
  }
  console.log(chalk.green('\n✅ Doctor diagnosis complete!\n'));
  process.exit(0);
}
