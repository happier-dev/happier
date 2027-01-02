import { formatRelayAccountIdentity } from '@/auth/formatRelayAccountIdentity';
import { banner, kv, sectionTitle } from '@happier-dev/cli-common/output';

import { writeJsonStdout } from '@/cli/output/jsonEnvelope';

import { printDaemonHelp, shouldPrintDaemonHelp } from './daemonHelp';

async function tryReadLightweightDaemonStatusSnapshot(): Promise<unknown | null> {
  const {
    hasInstalledDaemonServiceHintSync,
    hasStoredCredentialsFileSync,
    isLightweightDaemonServiceManaged,
    readLightweightDaemonStateSync,
    readLightweightMachineRegistrationSync,
    resolveLightweightActiveServerContext,
  } = await import('@/daemon/lightweightLocalState');
  const ctx = resolveLightweightActiveServerContext();
  if (!ctx) return null;
  if (hasStoredCredentialsFileSync(ctx)) return null;
  if (hasInstalledDaemonServiceHintSync(ctx.happyHomeDir)) return null;

  const stateResult = readLightweightDaemonStateSync(ctx);
  if (!stateResult.ok) return null;
  const registrationResult = readLightweightMachineRegistrationSync(ctx);
  if (!registrationResult.ok) return null;

  const daemonState = stateResult.state;
  const pid = typeof daemonState?.pid === 'number' ? daemonState.pid : null;
  const daemonServiceLabel = typeof daemonState?.serviceLabel === 'string' ? daemonState.serviceLabel : null;
  const daemonServiceManaged = isLightweightDaemonServiceManaged(daemonState?.startupSource, daemonServiceLabel);
  if (daemonServiceManaged && daemonServiceLabel !== null) {
    // A service-managed daemon needs full service installation verification.
    return null;
  }

  const { running: daemonRunning, healthy: daemonHealthy } = daemonState
    ? await (await import('@/daemon/controlLiveness')).readPublishedDaemonRunState(daemonState, ctx.daemonLockFile)
    : { running: false, healthy: false };

  const localServerUrl = ctx.apiServerUrl !== ctx.serverUrl ? ctx.apiServerUrl : null;
  const rawComparableInput = ctx.publicServerUrl || ctx.serverUrl;
  let comparableKey: string | null = null;
  if (rawComparableInput) {
    try {
      const { createServerAddressComparableKey } = await import('@happier-dev/protocol/server/urls/serverUrlComparableKey');
      comparableKey = createServerAddressComparableKey(rawComparableInput);
    } catch {
      comparableKey = null;
    }
  }

  const { machineId, machineRegistrationState, machineRegistered } = registrationResult.registration;
  const homeRoute = daemonRunning && daemonState?.homeRoute
    ? (await import('@/daemon/homeRouteStatus')).readPublishedDaemonHomeRoute(daemonState.homeRoute)
    : undefined;
  return {
    server: {
      activeServerId: ctx.activeServerId,
      serverUrl: ctx.serverUrl,
      localServerUrl,
      publicServerUrl: ctx.publicServerUrl,
      webappUrl: ctx.webappUrl,
      comparableKey,
    },
    daemon: {
      running: daemonRunning,
      healthy: daemonHealthy,
      pid,
      httpPort: typeof daemonState?.httpPort === 'number' && daemonState.httpPort > 0 ? daemonState.httpPort : null,
      startedWithCliVersion: typeof daemonState?.startedWithCliVersion === 'string'
        ? daemonState.startedWithCliVersion
        : undefined,
      startedWithPublicReleaseChannel: daemonState?.startedWithPublicReleaseChannel ?? null,
      runtimeId: typeof daemonState?.runtimeId === 'string' ? daemonState.runtimeId : undefined,
      startupSource: typeof daemonState?.startupSource === 'string' ? daemonState.startupSource : undefined,
      serviceManaged: daemonServiceManaged,
      serviceLabel: daemonServiceLabel,
      ...(homeRoute ? { homeRoute } : {}),
    },
    service: {
      installed: false,
      autostart: null,
      running: false,
    },
    auth: {
      authenticated: false,
      credentialState: 'missing',
      machineRegistered,
      machineRegistrationState,
      machineId,
      needsAuth: true,
      accountId: null,
      accountLabel: null,
    },
  };
}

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
      const [{ configuration }, { createServerAddressComparableKey }] = await Promise.all([
        import('@/configuration'),
        import('@happier-dev/protocol/server/urls/serverUrlComparableKey'),
      ]);
      const activeRelayUrl = configuration.publicServerUrl || configuration.serverUrl;
      const activeComparableKey = (() => {
        try {
          return createServerAddressComparableKey(activeRelayUrl);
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
    const fastSnapshot = await tryReadLightweightDaemonStatusSnapshot();
    if (fastSnapshot !== null) {
      await writeJsonStdout(fastSnapshot);
      process.exit(0);
    }
    const [{ ensureDefaultTlsCaCertificates }, { readDaemonStatusSnapshot }] = await Promise.all([
      import('@/cli/bootstrap'),
      import('@/daemon/statusSnapshot'),
    ]);
    ensureDefaultTlsCaCertificates();
    const snapshot = await readDaemonStatusSnapshot();
    await writeJsonStdout(snapshot);
    process.exit(0);
  }

  if (statuses) {
    const { configuration } = await import('@/configuration');
    for (const entry of statuses) {
      const state = entry.daemon.presence === 'unverified' ? 'unverified (authenticated control unavailable)' : entry.daemon.running ? `running (pid ${entry.daemon.pid ?? '—'})` : 'not running';
      console.log(sectionTitle(`${entry.name} (${entry.serverId})${entry.serverId === configuration.activeServerId ? ' · active Home' : ''}`));
      if (entry.serverUrl) console.log(`  ${kv('Relay:', entry.serverUrl)}`);
      console.log(`  ${kv('Daemon:', state)}`);
      if (entry.daemon.staleStateFile) console.log(`  ${kv('Note:', `stale state file: ${entry.daemonStatePath}`)}`);
      console.log('');
    }
    process.exit(0);
  }
  const [{ default: chalk }, { inspectDaemonRunningStateAndCleanupStaleState, unregisteredMachineMessage }] = await Promise.all([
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

    const lightStateMod = state ? await import('@/daemon/lightweightLocalState') : null;
    const lightCtx = lightStateMod?.resolveLightweightActiveServerContext() ?? null;

    const routeStatus = state?.homeRoute && (inspection.status === 'starting' || inspection.status === 'running')
      ? await import('@/daemon/homeRouteStatus') : undefined;
    const homeRoute = routeStatus?.readPublishedDaemonHomeRoute(state?.homeRoute);

    if (inspection.status === 'running') {
      const runningState = inspection.state;
      const hasStoredCreds = lightCtx && lightStateMod ? lightStateMod.hasStoredCredentialsFileSync(lightCtx) : true;
      let serverUrl: string;
      let accountLabel: string | null = null;
      let accountId: string | null = null;
      let machineRpcRefusal: string | undefined;
      if (lightCtx && !hasStoredCreds) {
        serverUrl = lightCtx.publicServerUrl || lightCtx.serverUrl;
      } else {
        const [
          { configuration },
          { resolveActiveServerAuthReadiness },
          { readAccountIdFromToken },
        ] = await Promise.all([
          import('@/configuration'),
          import('@/auth/resolveActiveServerAuthReadiness'),
          import('@/cloud/decodeJwtPayload'),
        ]);
        serverUrl = configuration.publicServerUrl || configuration.serverUrl;
        const readiness = await resolveActiveServerAuthReadiness().catch(() => null);
        accountLabel = readiness?.accountLabel ?? null;
        accountId = readiness?.credentials?.token ? readAccountIdFromToken(readiness.credentials.token) : null;
        if (inspection.machineControlReady === false && readiness) {
          const [{ readUnregisteredHomeCompatibility }, { resolveServerHttpBaseUrl }, { OLDER_HOME_MESSAGE }] = await Promise.all([
            import('@/daemon/homeRouteStatus'),
            import('@/api/client/serverHttpBaseUrl'),
            import('@/features/serverFeaturesClient'),
          ]);
          const reason = await readUnregisteredHomeCompatibility({
            serverUrl: resolveServerHttpBaseUrl(), authenticated: readiness.authenticated,
            homeRoute, signInRefusal: readiness.machineRegistrationReason,
          });
          if (reason) machineRpcRefusal = OLDER_HOME_MESSAGE;
        }
      }
      console.log(chalk.green('✓ Daemon is running'));
      console.log(`  Configured Home: ${formatRelayAccountIdentity({
        serverUrl,
        accountLabel,
        accountId,
      })}`);
      console.log(`  PID: ${runningState.pid}`);
      console.log(`  Started: ${new Date(runningState.startedAt).toLocaleString()}`);
      console.log(`  CLI Version: ${runningState.startedWithCliVersion}`);
      if (runningState.startedWithRuntimeEntrypoint) {
        console.log(`  Runtime: ${runningState.startedWithRuntimeEntrypoint}`);
        console.log(`  Runtime Built: ${runningState.startedWithRuntimeBuiltAt ?? '(unknown)'}`);
      }
      if (runningState.httpPort) {
        console.log(`  HTTP Port: ${runningState.httpPort}`);
      }
      console.log(`  Machine RPCs: ${inspection.machineControlReady === true
        ? chalk.green('registered')
        : inspection.machineControlReady === false
          ? chalk.red(machineRpcRefusal ?? unregisteredMachineMessage)
          : chalk.gray('(unknown — readiness unconfirmed)')}`);
    } else if (inspection.status === 'starting') {
      console.log(chalk.yellow('processPresent' in inspection && inspection.processPresent && homeRoute?.carrier === null && routeStatus
        ? routeStatus.daemonWaitingForHomeMessage
        : '⚠️  Daemon is starting or control status is unknown'));
      console.log(`  PID: ${'pid' in inspection ? inspection.pid : inspection.state.pid}`);
    } else if (state) {
      console.log(chalk.yellow('⚠️  Daemon state exists but process not running (stale)'));
    } else {
      console.log(chalk.red('❌ Daemon is not running'));
    }

    if (routeStatus && homeRoute) {
      console.log(`  Home connection: ${await routeStatus.formatPublishedDaemonHomeRoute(homeRoute)}`);
    }

    if (state) {
      const lightRedacted = lightStateMod?.redactDaemonStateForDisplayLightweight(state) ?? null;
      let daemonStateLocation: string;
      let redactedState: Record<string, unknown>;
      if (lightCtx && lightRedacted !== null) {
        daemonStateLocation = lightCtx.daemonStateFile;
        redactedState = lightRedacted;
      } else {
        const [{ configuration }, { redactDaemonStateForDisplay }] = await Promise.all([
          import('@/configuration'),
          import('@/ui/doctorRedaction'),
        ]);
        daemonStateLocation = configuration.daemonStateFile;
        redactedState = redactDaemonStateForDisplay(state);
      }
      console.log(chalk.bold('\n📄 Daemon State:'));
      console.log(chalk.blue(`Location: ${daemonStateLocation}`));
      console.log(chalk.gray(JSON.stringify(redactedState, null, 2)));
    }
  } catch {
    console.log(chalk.red('❌ Error checking daemon status'));
  }
  console.log(chalk.green('\n✅ Doctor diagnosis complete!\n'));
  process.exit(0);
}
