import { printDaemonHelp, shouldPrintDaemonHelp } from './daemonHelp';
import type { RestartSessionRunnerResultV1 } from '@happier-dev/protocol';
import { getReleaseRingPublicLabel, normalizePublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import type { DaemonRunningInspection, RestartAllDaemonSessionRunnersResult } from '@/daemon/controlClient';
import type { DaemonStopIncompleteError } from '@/daemon/controlClientCore';
import type { RestartDaemonAndWaitFailure } from '@/daemon/restartDaemonAndWait';

import type { CommandContext } from '@/cli/commandRegistry';
import { writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { createStepPrinter, errorFrame, kv, neutral, ok, sectionTitle, warn } from '@happier-dev/cli-common/output';
import { argvBeforeOptionTerminator, hasFlagValue, readFlagValueUnlessFlagToken } from './shared/argvFlags';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

const forcedDaemonStopMessage = 'Daemon did not respond and was force-stopped';
const missingIrohMessage = 'This Home is reached only over Iroh, and this computer’s Iroh component isn’t installed. The daemon downloads it when it starts: check your internet connection, then start it again.';
const signInUnusableMessage = () => `This computer has no valid sign-in for this Home. Run \`${readCliToolName()} auth login --force\` to sign in, then start the daemon again.`;
const pendingMachineControlMessage = 'This computer isn’t connected for Sessions yet. Its Home hasn’t confirmed Session controls are ready.';

function formatDaemonStopIncomplete(error: DaemonStopIncompleteError) {
  return {
    error: error.code,
    reason: error.reason,
    ...(error.pid === undefined ? {} : { pid: error.pid }),
    ...(error.survivors?.length ? { survivors: error.survivors } : {}),
    ...(error.incompleteSessions?.length ? { incompleteSessions: error.incompleteSessions } : {}),
    message: error.message,
  };
}

async function printDaemonJson(payload: unknown): Promise<void> {
  await writeJsonStdout(payload);
}

async function exitIfDaemonStartupOwnerUnverified(status: 'starting' | 'running', jsonRequested: boolean): Promise<void> {
  if (status === 'running') return;
  const { getDaemonStartupOwnerVerificationFailure } = await import('@/daemon/startup/acquireDaemonStartupLock');
  const failure = await getDaemonStartupOwnerVerificationFailure();
  if (!failure) return;
  if (jsonRequested) {
    await printDaemonJson({ ok: false, ...failure });
  } else {
    console.error(failure.message);
  }
  process.exit(1);
}

function flattenDaemonMessage(title: string, lines: readonly string[]): string {
  return [title, ...lines].join(' ').trim();
}

function printRestartAllSessionRunnersText(result: RestartAllDaemonSessionRunnersResult): void {
  console.log(ok('Session runner restart request completed'));
  console.log(`  ${kv('Requested:', String(result.requestedCount))}`);
  console.log(`  ${kv('Restarted:', String(result.restartedCount))}`);
  console.log(`  ${kv('Skipped:', String(result.skippedCount))}`);
  console.log(`  ${kv('Failed:', String(result.failedCount))}`);
}

function formatSessionRunnerRestartResultLine(result: RestartSessionRunnerResultV1): string {
  const reason = result.ok ? null : result.reasonCode;
  return `${result.sessionId}: ${result.status}${reason ? ` (${reason})` : ''}`;
}

function printRestartAllSessionRunnersFailure(result: RestartAllDaemonSessionRunnersResult, message: string): void {
  console.error(errorFrame(message, [
    `${kv('Session runners:', `${result.restartedCount} restarted, ` +
      `${result.skippedCount} skipped, ${result.failedCount} failed`)}`,
    ...result.results.map(formatSessionRunnerRestartResultLine),
  ]));
}


export async function handleDaemonControlCliCommand(context: CommandContext): Promise<void> {
  const args = context.args;
  const daemonSubcommand = args[1];

  if (daemonSubcommand === 'service') {
    if (args[2] === 'repair') {
      const { handleServiceRepairCliCommand } = await import('./service/repair/handleServiceRepairCliCommand');
      await handleServiceRepairCliCommand({
        argv: args.slice(2),
        commandPath: 'happier daemon service',
      });
      return;
    }
    const { runDaemonServiceCliCommand } = await import('@/daemon/service/cli');
    await runDaemonServiceCliCommand({ argv: args.slice(2) });
    return;
  }

  const optionArgs = argvBeforeOptionTerminator(args);
  if (shouldPrintDaemonHelp(optionArgs)) {
    printDaemonHelp();
    return;
  }

  if (daemonSubcommand === 'list') {
    const { listDaemonSessions } = await import('@/daemon/listDaemonSessions');
    const sessions = await listDaemonSessions();

    if (sessions.length === 0) {
      console.log(neutral(`This daemon has no tracked active sessions. Use \`${readCliToolName()} session list --active\` to list active sessions on the relay.`));
    } else {
      console.log(sectionTitle('Active sessions'));
      await writeJsonStdout(sessions, { pretty: true });
    }
    return;
  }

  if (daemonSubcommand === 'stop-session') {
    const sessionId = args[2];
    if (!sessionId) {
      console.error(errorFrame('Session ID required'));
      process.exit(1);
    }

    try {
      const { stopDaemonSession } = await import('@/daemon/controlClient');
      const result = await stopDaemonSession(sessionId, { stoppedByPerson: true });
      if (result.status === 'not_sent') {
        console.log(warn('No daemon running'));
        return;
      }
      console.log(result.status === 'stopped' ? ok('Session stopped') : warn('Failed to stop session'));
    } catch {
      console.log(warn('No daemon running'));
    }
    return;
  }

  if (daemonSubcommand === 'start') {
    const jsonRequested = args.includes('--json');
    const takeoverRequested = args.includes('--takeover');
    const pluginRecoveryRequested = args.includes('--plugin-recovery');
    const [
      { evaluateCurrentDaemonOwner },
      { isDaemonStartupSourceServiceManaged, resolveDaemonStartupSourceFromEnv },
      { resolveDaemonTakeoverDecision },
      { configuration },
    ] = await Promise.all([
      import('@/daemon/ownership/evaluateCurrentDaemonOwner'),
      import('@/daemon/ownership/daemonOwnershipMetadata'),
      import('@/daemon/ownership/resolveDaemonTakeoverDecision'),
      import('@/configuration'),
    ]);
    const ownership = await evaluateCurrentDaemonOwner();
    const startupSource = resolveDaemonStartupSourceFromEnv(process.env);
    if (ownership.kind === 'compatible') {
      await exitIfDaemonStartupOwnerUnverified(ownership.owner.status, jsonRequested);
      const { state } = ownership.owner;
      const homeRoute = state.homeRoute?.carrier === null ? state.homeRoute : undefined;
      const homeWait = homeRoute?.carrier === null
        ? await (await import('@/daemon/homeRouteStatus')).formatPublishedDaemonHomeRoute(homeRoute)
        : state.machineControlReady === false && ownership.owner.status === 'running' ? pendingMachineControlMessage : undefined;
      if (jsonRequested) {
        await printDaemonJson({
          ok: true,
          status: 'already_running',
          relay: configuration.serverUrl,
          relayId: configuration.activeServerId,
          ...(homeWait ? { homeRoute, message: homeWait } : {}),
        });
      } else {
        console.log(ok('Daemon already running'));
        console.log(`  ${kv('Home:', configuration.serverUrl)}`);
        if (homeWait) console.log(warn(homeWait));
      }
      process.exit(0);
    }
    if (!configuration.serverUrl) {
      const { describeNoActiveHome } = await import('@/server/serverProfiles');
      const message = await describeNoActiveHome();
      if (jsonRequested) await printDaemonJson({ ok: false, error: 'start_failed', message });
      else console.error(errorFrame(message, []));
      process.exit(1);
    }
    const takeoverDecision = resolveDaemonTakeoverDecision({
      ownership,
      takeoverRequested,
      startupSource,
    });

    if (takeoverDecision.kind === 'conflict') {
      const { renderDaemonOwnerConflict } = await import('@/daemon/ownership/renderDaemonOwnerConflict');
      const message = renderDaemonOwnerConflict({
        intent: 'daemon-start',
        owner: takeoverDecision.owner,
        reason: takeoverDecision.reason,
      });
      if (jsonRequested) {
        await printDaemonJson({
          ok: false,
          error: 'owner_conflict',
          message: flattenDaemonMessage(message.title, message.lines),
        });
      } else {
        console.error(errorFrame(message.title, [...message.lines]));
      }
      process.exit(1);
    }

    if (!isDaemonStartupSourceServiceManaged(startupSource) && startupSource !== 'self-restart') {
      const [
        { evaluateDaemonStartupServiceConflict, renderDaemonInstalledServiceConflict },
        { resolveDaemonServiceCliRuntimeFromEnv },
      ] = await Promise.all([
        import('@/daemon/ownership/daemonServiceInventory'),
        import('@/daemon/service/cli'),
      ]);
      const startupServiceConflict = await evaluateDaemonStartupServiceConflict({
        startupSource,
        runtime: resolveDaemonServiceCliRuntimeFromEnv({ processEnv: process.env }),
      });
      if (startupServiceConflict.kind === 'installed-background-service-conflict') {
        const message = renderDaemonInstalledServiceConflict({
          action: 'daemon-start',
          services: startupServiceConflict.services,
        });
        if (jsonRequested) {
          await printDaemonJson({
            ok: false,
            error: 'installed_background_service_conflict',
            message: flattenDaemonMessage(message.title, message.lines),
          });
        } else {
          console.error(errorFrame(message.title, [...message.lines]));
        }
        process.exit(1);
      }
    }

    if (takeoverDecision.kind === 'manual-owner-takeover' && !jsonRequested) {
      console.log(warn('Taking over the current manual relay runtime before starting a new relay...'));
    }

    const spawnOptions = takeoverRequested || pluginRecoveryRequested
      ? {
        env: {
          ...process.env,
          ...(takeoverRequested ? { HAPPIER_DAEMON_TAKEOVER: '1' } : {}),
          ...(pluginRecoveryRequested ? { HAPPIER_DAEMON_PLUGIN_RECOVERY: '1' } : {}),
        },
      }
      : {};
    const [
      { spawnDetachedDaemonStartSync },
      { readDaemonStartWaitPollMs, readDaemonStartWaitTimeoutMs },
      daemonWaitMod,
      { inspectDaemonRunningStateAndCleanupStaleState },
      { daemonWaitingForHomeMessage, formatPublishedDaemonHomeRoute, readDaemonStartBlockedByHome },
    ] = await Promise.all([
      import('@/daemon/runtime/spawnDetachedDaemonStartSync'),
      import('@/daemon/startupWaitDefaults'),
      import('@/daemon/waitForDaemonRunningWithinBudget'),
      import('@/daemon/controlClient'),
      import('@/daemon/homeRouteStatus'),
    ]);
    // Starting waits for the daemon's published Home machine-control readiness.
    const steps = createStepPrinter({ enabled: !jsonRequested });
    steps.start('Starting daemon');
    let started = false;
    let latestInspection: DaemonRunningInspection | undefined;
    let reportedHomeWait: string | undefined;
    let startProcessExited = () => false;
    try {
      const child = await spawnDetachedDaemonStartSync(spawnOptions);
      child.unref();
      startProcessExited = () => daemonWaitMod.hasObservableDaemonStartProcessExited(child);

      const timeoutMs = readDaemonStartWaitTimeoutMs();
      const pollMs = readDaemonStartWaitPollMs();
      started = await daemonWaitMod.waitForDaemonRunningWithinBudget({
        isRunning: async () => {
          latestInspection = await inspectDaemonRunningStateAndCleanupStaleState();
          return latestInspection.status === 'running' && latestInspection.machineControlReady === true;
        },
        shouldAbort: async () => {
          if (startProcessExited()) return true;
          if (!latestInspection) return false;
          if (readDaemonStartBlockedByHome(latestInspection)) return true;
          // This command can report a pending start while the daemon retries Home.
          const route = latestInspection.status === 'starting' && 'state' in latestInspection
            ? latestInspection.state.homeRoute : undefined;
          if (route?.carrier !== null) return false;
          if ('readinessRefusal' in route) return true;
          // A closed handshake can recover like an unreachable Home. Show the
          // published reason now and keep the usual startup checkpoint.
          if (!jsonRequested && reportedHomeWait === undefined
            && 'certificateReason' in route && route.certificateReason === 'handshake_closed') {
            reportedHomeWait = await formatPublishedDaemonHomeRoute(route);
            steps.info(`  ${reportedHomeWait}`);
          }
          return false;
        },
        // Source loading may outlast the checkpoint before ownership is published.
        // Once it is published, a pending Home connection returns at the checkpoint.
        isStillStarting: () => latestInspection?.status === 'not-running'
          && daemonWaitMod.hasObservableDaemonStartProcessRunning(child),
        timeoutMs,
        pollMs,
      });
    } catch (error) {
      steps.stop('x', 'Starting daemon');
      throw error;
    }
    if (started) steps.stop('✓', 'Started daemon');
    else steps.pause();

    if (started) {
      let account: string | undefined;
      try {
        const [{ readStoredCredentials }, { readAccountIdFromToken }] = await Promise.all([
          import('@/persistence'),
          import('@/cloud/decodeJwtPayload'),
        ]);
        const creds = await readStoredCredentials();
        account = (creds?.token ? readAccountIdFromToken(creds.token) : null) ?? undefined;
      } catch {
        // ignore
      }
      if (jsonRequested) {
        await printDaemonJson({
          ok: true,
          status: 'started',
          relay: configuration.serverUrl,
          relayId: configuration.activeServerId,
          ...(account ? { account } : {}),
        });
      } else {
        console.log(`  ${kv('Home:', configuration.serverUrl)}`);
        if (account) console.log(`  ${kv('Account:', account)}`);
      }
    } else {
      const { getLatestDaemonLog } = await import('@/ui/logger');
      const inspection = latestInspection ?? { status: 'not-running' as const };
      const latestDaemonLog = await getLatestDaemonLog().catch(() => null);
      if (inspection.status === 'starting' || inspection.status === 'running') {
        // A start process that already exited is not the one still starting.
        if (startProcessExited()) await exitIfDaemonStartupOwnerUnverified(inspection.status, jsonRequested);
        const publishedRoute = 'state' in inspection ? inspection.state?.homeRoute : undefined;
        const homeRoute = publishedRoute?.carrier === null ? publishedRoute : undefined;
        const homeWait = homeRoute
          ? await formatPublishedDaemonHomeRoute(homeRoute)
          : inspection.status === 'running' ? pendingMachineControlMessage : undefined;
        if (jsonRequested) {
          await printDaemonJson({
            ok: true,
            status: 'starting',
            relay: configuration.serverUrl,
            relayId: configuration.activeServerId,
            ...(homeWait ? { homeRoute, message: homeWait } : {}),
            ...(latestDaemonLog?.path ? { latestDaemonLogPath: latestDaemonLog.path } : {}),
          });
        } else {
          console.log(warn(homeWait ? daemonWaitingForHomeMessage : 'Daemon is still starting in the background'));
          console.log(`  ${kv('Home:', configuration.serverUrl)}`);
          if (homeWait && homeWait !== reportedHomeWait) console.log(`  ${homeWait}`);
          if (latestDaemonLog?.path) {
            console.log(`  ${kv('Latest daemon log:', latestDaemonLog.path)}`);
          }
        }
        process.exit(0);
      }

      const [{ resolveCurrentCliHomeTargetWithProfile }, { readMissingIrohForHome }] = await Promise.all([
        import('@/server/homeTarget'), import('@/daemon/startup/prepareDaemonMachineIrohRuntime')]);
      const missingIrohReason = startProcessExited()
        ? await resolveCurrentCliHomeTargetWithProfile()
          .then(async ({ profile }) => await readMissingIrohForHome(profile?.homeConnectionDescriptor)).catch(() => undefined)
        : undefined;
      const signInUnusable = startProcessExited() && !missingIrohReason
        ? await import('@/auth/resolveActiveServerAuthReadiness')
          .then(async ({ resolveActiveServerAuthReadiness }) => (await resolveActiveServerAuthReadiness()).unusableReason !== null)
          .catch(() => false)
        : false;
      const reason = missingIrohReason ?? (signInUnusable ? 'not_authenticated' : undefined);
      const detail = missingIrohReason ? missingIrohMessage : signInUnusable ? signInUnusableMessage() : undefined;
      if (jsonRequested) {
        await printDaemonJson({
          ok: false,
          error: 'start_failed',
          message: detail ? flattenDaemonMessage('Failed to start daemon.', [detail]) : 'Failed to start daemon',
          ...(reason ? { reason } : {}),
          ...(latestDaemonLog?.path ? { latestDaemonLogPath: latestDaemonLog.path } : {}),
        });
      } else {
        console.error(errorFrame('Failed to start daemon', detail ? [detail] : []));
        if (latestDaemonLog?.path) {
          console.error(`  ${kv('Latest daemon log:', latestDaemonLog.path)}`);
        }
      }
      process.exit(1);
    }
    process.exit(0);
  }

  if (daemonSubcommand === 'start-sync') {
    const pluginRecoveryRequested = args.includes('--plugin-recovery');
    const [
      { isDaemonStartupSourceServiceManaged, resolveDaemonStartupSourceFromEnv, resolveDaemonTakeoverRequestedFromEnv },
      {
        evaluateDaemonStartupServiceConflict,
        evaluateDefaultFollowingServiceStartup,
        renderDaemonInstalledServiceConflict,
        renderDefaultFollowingServiceStandingBy,
      },
      { resolveDaemonServiceCliRuntimeFromEnv },
      { configuration },
    ] = await Promise.all([
      import('@/daemon/ownership/daemonOwnershipMetadata'),
      import('@/daemon/ownership/daemonServiceInventory'),
      import('@/daemon/service/cli'),
      import('@/configuration'),
    ]);
    const startupSource = resolveDaemonStartupSourceFromEnv(process.env);
    const takeoverRequested = args.includes('--takeover') || resolveDaemonTakeoverRequestedFromEnv(process.env);
    // The default-following service never competes with this home's pinned service for the server
    // it follows: it stands by, and a clean exit keeps its service manager from respawning it.
    const defaultFollowingStartup = await evaluateDefaultFollowingServiceStartup({
      startupSource,
      processEnv: process.env,
      resolveRuntime: () => resolveDaemonServiceCliRuntimeFromEnv({ processEnv: process.env }),
    });
    if (defaultFollowingStartup.kind === 'yield-to-pinned-service') {
      const message = renderDefaultFollowingServiceStandingBy({
        serverId: configuration.activeServerId,
        services: defaultFollowingStartup.services,
      });
      console.log(ok(message.title));
      for (const line of message.lines) console.log(line);
      process.exit(0);
    }
    const [
      { evaluateCurrentDaemonOwner },
      { readStartingServiceTargetModeFromEnv, resolveDaemonTakeoverDecision },
    ] = await Promise.all([
      import('@/daemon/ownership/evaluateCurrentDaemonOwner'),
      import('@/daemon/ownership/resolveDaemonTakeoverDecision'),
    ]);
    const ownership = await evaluateCurrentDaemonOwner();
    const takeoverDecision = resolveDaemonTakeoverDecision({
      ownership,
      takeoverRequested,
      startupSource,
      serviceTargetMode: readStartingServiceTargetModeFromEnv(process.env),
    });
    if (
      ownership.kind === 'compatible'
      && startupSource !== 'self-restart'
      && takeoverDecision.kind !== 'default-following-owner-yield'
    ) {
      await exitIfDaemonStartupOwnerUnverified(ownership.owner.status, false);
      console.log(ok('Daemon already running'));
      console.log(`  ${kv('Home:', configuration.serverUrl)}`);
      process.exit(0);
    }

    if (takeoverDecision.kind === 'conflict') {
      const { renderDaemonOwnerConflict } = await import('@/daemon/ownership/renderDaemonOwnerConflict');
      const message = renderDaemonOwnerConflict({
        intent: 'daemon-start-sync',
        owner: takeoverDecision.owner,
        reason: takeoverDecision.reason,
      });
      console.error(errorFrame(message.title, [...message.lines]));
      process.exit(1);
    }

    if (!isDaemonStartupSourceServiceManaged(startupSource) && startupSource !== 'self-restart') {
      const startupServiceConflict = await evaluateDaemonStartupServiceConflict({
        startupSource,
        runtime: resolveDaemonServiceCliRuntimeFromEnv({ processEnv: process.env }),
      });
      if (startupServiceConflict.kind === 'installed-background-service-conflict') {
        const message = renderDaemonInstalledServiceConflict({
          action: 'daemon-start-sync',
          services: startupServiceConflict.services,
        });
        console.error(errorFrame(message.title, [...message.lines]));
        process.exit(1);
      }
    }

    if (takeoverDecision.kind === 'manual-owner-takeover') {
      console.log(warn('Taking over the current manual relay runtime before starting a new relay...'));
    }
    if (takeoverDecision.kind === 'default-following-owner-yield') {
      console.log(warn('This relay has its own background service: taking it over from the default background service...'));
    }

    const { startDaemon } = await import('@/daemon/startDaemon');
    await startDaemon({
      takeover: takeoverRequested,
      ...(pluginRecoveryRequested ? { pluginRecovery: true } : {}),
    });
    process.exit(0);
  }

  if (daemonSubcommand === 'stop') {
    const stopSessions = args.includes('--kill-sessions');
    const stopOptions = { stopSessions };
    const jsonRequested = args.includes('--json');
    const steps = createStepPrinter({ enabled: !jsonRequested });
    const reportStopError = async (error: unknown): Promise<never> => {
      const { isDaemonStopIncompleteError } = await import('@/daemon/controlClientCore');
      if (!jsonRequested || !isDaemonStopIncompleteError(error)) throw error;
      await printDaemonJson({ ok: false, ...formatDaemonStopIncomplete(error) });
      process.exit(1);
    };
    if (args.includes('--all')) {
      const ringArg = readFlagValueUnlessFlagToken(args, '--ring');
      const ringId = normalizePublicReleaseRingId(ringArg);
      if (hasFlagValue(args, '--ring') && !ringId) {
        throw new Error(`Invalid --ring value "${ringArg ?? ''}" (expected stable|preview|dev|alpha)`);
      }
      const ring = ringId ? getReleaseRingPublicLabel(ringId) : undefined;
      const target = ring ? `${ring} daemons` : 'all daemons';
      const { stopAllDaemonsBestEffort } = await import('@/daemon/multiDaemon');
      try {
        await steps.run(`Stopping ${target}`, () => stopAllDaemonsBestEffort(ring ? { ...stopOptions, ring } : stopOptions), (result) => result.status === 'stopped' ? `Stopped ${target}` : 'No daemons were running');
      } catch (error) {
        return await reportStopError(error);
      }
      process.exit(0);
    }
    const { hasAnyDaemonLifecycleArtifactSync, stopDaemon } = await import('@/daemon/controlClientCore');
    if (hasAnyDaemonLifecycleArtifactSync() || process.env.HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK === '1') {
      let skipOwnerEvaluation = false;
      if (process.env.HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK !== '1') {
        const {
          isLightweightDaemonServiceManaged,
          readLightweightDaemonStateSync,
          resolveLightweightActiveServerContext,
        } = await import('@/daemon/lightweightLocalState');
        const lightCtx = resolveLightweightActiveServerContext();
        if (lightCtx) {
          const lightState = readLightweightDaemonStateSync(lightCtx);
          if (lightState.ok && lightState.state && !isLightweightDaemonServiceManaged(lightState.state.startupSource, lightState.state.serviceLabel)) {
            skipOwnerEvaluation = true;
          }
        }
      }
      if (!skipOwnerEvaluation) {
        const { evaluateCurrentDaemonOwner } = await import('@/daemon/ownership/evaluateCurrentDaemonOwner');
        const ownership = await evaluateCurrentDaemonOwner();
        if (ownership.kind !== 'none' && ownership.owner.serviceManaged !== false) {
          const { renderDaemonOwnerConflict } = await import('@/daemon/ownership/renderDaemonOwnerConflict');
          const message = renderDaemonOwnerConflict({
            intent: 'daemon-stop',
            owner: ownership.owner,
          });
          console.error(errorFrame(message.title, [...message.lines]));
          process.exit(1);
        }
      }
    }
    let result: Awaited<ReturnType<typeof stopDaemon>>;
    try {
      result = await steps.run('Stopping daemon', () => stopDaemon({
        ...stopOptions,
        ...(context.signal ? { signal: context.signal } : {}),
      }), (result) => {
        if (result.status !== 'stopped') {
          const ended = result.endedSessionProcesses?.length ?? 0;
          return ended ? `No daemon was running; ended ${ended} left-behind Session process${ended === 1 ? '' : 'es'}` : 'No daemon was running';
        }
        return result.method === 'force' ? forcedDaemonStopMessage : 'Stopped daemon';
      });
    } catch (error) {
      return await reportStopError(error);
    }
    if (jsonRequested) await printDaemonJson({ ok: true, ...result });
    process.exit(0);
  }

  if (daemonSubcommand === 'restart-session-runners') {
    const jsonRequested = optionArgs.includes('--json');
    const hasSessionId = hasFlagValue(optionArgs, '--session-id');
    if (hasFlagValue(optionArgs, '--on-update')) {
      const value = readFlagValueUnlessFlagToken(optionArgs, '--on-update')?.toLowerCase();
      const conflict = hasSessionId ? '--session-id'
        : ['--dry-run', '--force-current-cli'].find(flag => optionArgs.includes(flag));
      let failure: { error: string; message: string } | null = null;
      if (value !== 'on' && value !== 'off') {
        failure = { error: 'invalid_on_update_value', message: '`--on-update` requires `on` or `off`.' };
      } else if (conflict) {
        failure = { error: 'on_update_conflicting_options', message: `--on-update only changes the setting and cannot be combined with ${conflict}.` };
      } else {
        try {
          const { updateSettings } = await import('@/persistence');
          await updateSettings(current => ({ ...current, restartSessionRunnersOnUpdate: value === 'on' }));
        } catch (error) {
          failure = { error: 'settings_update_failed', message: `Failed to save the setting: ${error instanceof Error ? error.message : String(error)}` };
        }
      }
      if (failure) {
        if (jsonRequested) await printDaemonJson({ ok: false, ...failure });
        else console.error(errorFrame('Automatic runner refresh setting failed', [failure.message]));
        process.exit(1);
      }
      if (jsonRequested) await printDaemonJson({ ok: true, restartSessionRunnersOnUpdate: value === 'on' });
      else console.log(ok(`Automatic session runner restart after updates: ${value}${value === 'on' ? ' (takes effect the next time the daemon starts)' : ''}`));
      process.exit(0);
    }
    const dryRun = optionArgs.includes('--dry-run');
    const mode = optionArgs.includes('--force-current-cli') ? 'force_current_cli' : 'if_stale';
    const sessionId = readFlagValueUnlessFlagToken(optionArgs, '--session-id');
    if (hasSessionId && sessionId === null) {
      const message = 'Session id is required after --session-id.';
      if (jsonRequested) await printDaemonJson({ ok: false, error: 'session_id_required', message });
      else console.error(errorFrame('Missing session id', [message]));
      process.exit(1);
    }

    const failureMessage = 'Failed to restart session runners';
    let succeeded: boolean;
    try {
      const { requestDaemonSessionRunnerRestart, restartAllDaemonSessionRunners } = await import('@/daemon/controlClient');
      if (sessionId) {
        const result = await requestDaemonSessionRunnerRestart({
          sessionId,
          mode,
          dryRun,
          reason: 'daemon_restart_session_runners_command',
        }, { signal: context.signal });
        succeeded = result.ok;
        if (jsonRequested) {
          await printDaemonJson({ kind: 'single', result });
        } else if (result.ok) {
          console.log(ok(`Session runner restart request completed (${result.status})`));
        } else {
          console.error(errorFrame(failureMessage, [formatSessionRunnerRestartResultLine(result)]));
        }
      } else {
        const result = await restartAllDaemonSessionRunners({
          mode,
          dryRun,
          reason: 'daemon_restart_session_runners_command',
        }, { signal: context.signal });
        succeeded = result.ok;
        if (jsonRequested) {
          await printDaemonJson({ kind: 'bulk', result });
        } else if (result.ok) {
          printRestartAllSessionRunnersText(result);
        } else {
          printRestartAllSessionRunnersFailure(result, failureMessage);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : failureMessage;
      if (jsonRequested) {
        await printDaemonJson({ ok: false, error: 'restart_session_runners_failed', message });
      } else {
        console.error(errorFrame(failureMessage, [message]));
      }
      process.exit(1);
    }
    process.exit(succeeded ? 0 : 1);
  }

  if (daemonSubcommand === 'restart') {
    const jsonRequested = args.includes('--json');
    const restartSessionRunners = args.includes('--restart-session-runners');
    const stopSessions = args.includes('--kill-sessions');
    if (restartSessionRunners && stopSessions) {
      const message = `\`${readCliToolName()} daemon restart --restart-session-runners\` cannot be combined with \`--kill-sessions\`.`;
      if (jsonRequested) {
        await printDaemonJson({
          ok: false,
          error: 'restart_session_runners_kill_sessions_conflict',
          message,
        });
      } else {
        console.error(errorFrame(message));
      }
      process.exit(1);
    }
    if (args.includes('--all')) {
      const message = `\`${readCliToolName()} daemon restart --all\` is not supported yet.`;
      if (jsonRequested) {
        await printDaemonJson({
          ok: false,
          error: 'restart_all_unsupported',
          message,
        });
      } else {
        console.error(errorFrame(message));
      }
      process.exit(1);
    }

    const [
      { evaluateCurrentDaemonOwner },
      { isDaemonStartupSourceServiceManaged, resolveDaemonStartupSourceFromEnv },
      { configuration },
      { buildDaemonTakeoverNotice, resolveDaemonTakeoverDecision },
    ] = await Promise.all([
      import('@/daemon/ownership/evaluateCurrentDaemonOwner'),
      import('@/daemon/ownership/daemonOwnershipMetadata'),
      import('@/configuration'),
      import('@/daemon/ownership/resolveDaemonTakeoverDecision'),
    ]);
    const ownership = await evaluateCurrentDaemonOwner();
    const takeoverRequested = args.includes('--takeover');
    const startupSource = resolveDaemonStartupSourceFromEnv(process.env);
    const takeoverDecision = resolveDaemonTakeoverDecision({
      ownership,
      takeoverRequested,
      startupSource,
      intent: 'daemon-restart',
    });
    if (takeoverDecision.kind === 'conflict') {
      const { renderDaemonOwnerConflict } = await import('@/daemon/ownership/renderDaemonOwnerConflict');
      const message = renderDaemonOwnerConflict({
        intent: 'daemon-restart',
        owner: takeoverDecision.owner,
        reason: takeoverDecision.reason,
      });
      if (jsonRequested) {
        await printDaemonJson({
          ok: false,
          error: 'owner_conflict',
          message: flattenDaemonMessage(message.title, message.lines),
        });
      } else {
        console.error(errorFrame(message.title, [...message.lines]));
      }
      process.exit(1);
    }

    const startupSourceForServiceConflict = startupSource === 'self-restart'
      ? 'manual'
      : startupSource;
    if (!isDaemonStartupSourceServiceManaged(startupSourceForServiceConflict)) {
      const [
        { resolveDaemonServiceCliRuntimeFromEnv },
        { evaluateDaemonStartupServiceConflict, renderDaemonInstalledServiceConflict },
      ] = await Promise.all([
        import('@/daemon/service/cli'),
        import('@/daemon/ownership/daemonServiceInventory'),
      ]);
      const serviceRuntime = resolveDaemonServiceCliRuntimeFromEnv({ processEnv: process.env });
      const startupServiceConflict = await evaluateDaemonStartupServiceConflict({
        startupSource: startupSourceForServiceConflict,
        runtime: serviceRuntime,
      });
      if (startupServiceConflict.kind === 'installed-background-service-conflict') {
        const message = renderDaemonInstalledServiceConflict({
          action: 'daemon-restart',
          services: startupServiceConflict.services,
        });
        if (jsonRequested) {
          await printDaemonJson({
            ok: false,
            error: 'installed_background_service_conflict',
            message: flattenDaemonMessage(message.title, message.lines),
          });
        } else {
          console.error(errorFrame(message.title, [...message.lines]));
        }
        process.exit(1);
      }
    }

    if (takeoverDecision.kind === 'manual-owner-takeover' && !jsonRequested) {
      const notice = buildDaemonTakeoverNotice({ action: 'restart' });
      console.log(warn(notice.title));
      for (const line of notice.lines) {
        console.log(`  ${line}`);
      }
    }

    const { restartDaemonAndWait } = await import('@/daemon/restartDaemonAndWait');
    const restartSteps = createStepPrinter({ enabled: !jsonRequested });
    restartSteps.start('Restarting daemon');
    let restartResult: Awaited<ReturnType<typeof restartDaemonAndWait>>;
    try {
      restartResult = await restartDaemonAndWait({
        stopSessions,
        takeover: takeoverRequested,
        signal: context.signal,
        ...(restartSessionRunners
          ? {
            restartSessionRunners: true,
            restartSessionRunnersMode: 'force_current_cli' as const,
          }
          : {}),
      });
    } catch (error) {
      restartSteps.stop('x', 'Restarting daemon');
      throw error;
    }
    const started = typeof restartResult === 'boolean' ? restartResult : restartResult.ok;
    if (started) restartSteps.stop('✓', 'Restarted daemon');
    else restartSteps.pause();
    const stopMethod = typeof restartResult === 'boolean' ? undefined : restartResult.stopMethod;
    if (!jsonRequested && stopMethod === 'force') console.log(warn(forcedDaemonStopMessage));
    const sessionRunnerRestart = typeof restartResult === 'boolean'
      ? undefined
      : restartResult.sessionRunnerRestart;

    if (started) {
      if (jsonRequested) {
        await printDaemonJson({
          ok: true,
          status: 'restarted',
          relay: configuration.serverUrl,
          relayId: configuration.activeServerId,
          ...(stopMethod ? { stopMethod } : {}),
          ...(sessionRunnerRestart ? { sessionRunnerRestart } : {}),
        });
      } else {
        console.log(`  ${kv('Home:', configuration.serverUrl)}`);
        if (sessionRunnerRestart) {
          console.log(
            `  ${kv('Session runners:', `${sessionRunnerRestart.restartedCount} restarted, ` +
              `${sessionRunnerRestart.skippedCount} skipped, ${sessionRunnerRestart.failedCount} failed`)}`,
          );
        }
      }
      process.exit(0);
    }

    const [{ getLatestDaemonLog }, { describeDaemonRestartFailure }] = await Promise.all([
      import('@/ui/logger'),
      import('@/daemon/describeDaemonRestartFailure'),
    ]);
    const latestDaemonLog = sessionRunnerRestart
      ? null
      : await getLatestDaemonLog().catch(() => null);
    const failureMessage = sessionRunnerRestart
      ? 'Session runner restart failed after daemon restart'
      : 'Failed to restart daemon';
    // A restart stops the running daemon first, so a failure can leave this machine with no daemon
    // at all. Report which half failed and the state the command is leaving behind rather than a
    // bare "Failed to restart daemon", which reads as "nothing happened" (`F-DAEMON-6`).
    const restartFailure: RestartDaemonAndWaitFailure | null =
      typeof restartResult === 'object' && restartResult.ok === false && 'failedPhase' in restartResult
        ? restartResult
        : null;
    const failureDetail = restartFailure
      ? describeDaemonRestartFailure(restartFailure, context.explicitServerSelection)
      : null;
    const homeWait = restartFailure?.homeRoute
      ? await (await import('@/daemon/homeRouteStatus')).formatPublishedDaemonHomeRoute(restartFailure.homeRoute) : undefined;
    if (jsonRequested) {
      await printDaemonJson({
        ok: false,
        error: sessionRunnerRestart ? 'session_runner_restart_failed_after_daemon_restart' : 'restart_failed',
        message: failureMessage,
        relay: configuration.serverUrl,
        relayId: configuration.activeServerId,
        ...(stopMethod ? { stopMethod } : {}),
        ...(restartFailure
          ? {
            failedPhase: restartFailure.failedPhase,
            daemonStatus: restartFailure.daemonStatusAfterFailure,
            ...(restartFailure.stopError ? { stopError: formatDaemonStopIncomplete(restartFailure.stopError) } : {}),
            ...(restartFailure.launchError === undefined ? {} : { launchError: restartFailure.launchError }),
            ...(failureDetail ? { recoveryCommand: failureDetail.recoveryCommand } : {}),
            ...(homeWait ? { homeRoute: restartFailure.homeRoute, homeConnection: homeWait } : {}),
          }
          : {}),
        ...(sessionRunnerRestart ? { sessionRunnerRestart } : {}),
        ...(latestDaemonLog?.path ? { latestDaemonLogPath: latestDaemonLog.path } : {}),
      });
    } else {
      if (sessionRunnerRestart) {
        printRestartAllSessionRunnersFailure(sessionRunnerRestart, 'Session runner restart failed after daemon restart');
      } else {
        console.error(errorFrame(failureMessage, failureDetail
          ? [
            `Failed while ${failureDetail.failedStep}.`,
            failureDetail.daemonState,
            ...(restartFailure?.stopError ? [restartFailure.stopError.message] : []),
            ...(restartFailure?.launchError ? [restartFailure.launchError] : []),
            ...(homeWait ? [homeWait] : []),
            failureDetail.nextStep,
          ]
          : []));
      }
      if (!sessionRunnerRestart && latestDaemonLog?.path) {
        console.error(`  ${kv('Latest daemon log:', latestDaemonLog.path)}`);
      }
    }
    process.exit(1);
  }

  if (daemonSubcommand === 'logs') {
    const { getLatestDaemonLog } = await import('@/ui/logger');
    const latest = await getLatestDaemonLog();
    if (!latest) {
      console.log(neutral('No daemon logs found'));
    } else {
      console.log(latest.path);
    }
    process.exit(0);
  }

  if (daemonSubcommand === 'install') {
    try {
      const { runDaemonServiceCliCommand } = await import('@/daemon/service/cli');
      await runDaemonServiceCliCommand({ argv: ['install', ...args.slice(2)] });
    } catch (error) {
      console.error(errorFrame(error instanceof Error ? error.message : 'Unknown error'));
      process.exit(1);
    }
    return;
  }

  if (daemonSubcommand === 'uninstall') {
    try {
      const { runDaemonServiceCliCommand } = await import('@/daemon/service/cli');
      await runDaemonServiceCliCommand({ argv: ['uninstall', ...args.slice(2)] });
    } catch (error) {
      console.error(errorFrame(error instanceof Error ? error.message : 'Unknown error'));
      process.exit(1);
    }
    return;
  }

  printDaemonHelp();
}
