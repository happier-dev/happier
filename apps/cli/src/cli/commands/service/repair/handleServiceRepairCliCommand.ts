import chalk from 'chalk';
import { renderHelpPage } from '@happier-dev/cli-common/output';

import type { BackgroundServiceRepairPlan } from '@/diagnostics/backgroundServiceRepair';
import { resolveDoctorRepairReport } from '@/diagnostics/doctorRepair';
import type { DoctorRepairReport } from '@/diagnostics/doctorRepair/types';
import { assertDaemonServiceModeSupported } from '@/daemon/service/assertDaemonServiceModeSupported';
import { resolveDaemonServiceCliRuntimeFromEnv, resolveDaemonServiceOwnerLabels, uninstallSelectedDaemonService } from '@/daemon/service/cli';
import { writeLegacyTerminalRetirementNotice } from '@/daemon/service/writeLegacyTerminalRetirementNotice';
import { happierHomeDirsMatch } from '@/daemon/ownership/happierHomeDirComparableKey';
import type { DoctorSnapshot } from '@/ui/doctorSnapshot';
import { formatReleaseChannel } from '@/ui/format/releaseChannel';
import { bold, muted } from '@/ui/format/styles';
import { configuration } from '@/configuration';
import { writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { isInteractiveTerminal } from '@/terminal/prompts/promptInput';

import { assertRepairPlanSystemUserAvailable, resolveBackgroundServiceRepairSystemUser } from './repairSystemUser';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

function printMigrationBanner(params: Readonly<{ report: DoctorRepairReport }>): void {
  const activeProfile = params.report.authProfiles.find((p) => p.isActive);
  const serverUrl = activeProfile?.serverUrl ?? null;
  const channel = params.report.currentCli.releaseChannel;
  console.log('');
  console.log(bold('Migrating Happier to the new background-service model'));
  if (serverUrl) {
    console.log(muted(`Current default server: ${serverUrl} · CLI channel: ${channel}`));
  } else {
    console.log(muted(`CLI channel: ${channel}`));
  }
  console.log(muted('Older background services can be converged into a single default-server-following service.'));
}

function resolveModeFromText(raw: string, source: string): 'user' | 'system' {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value === 'user' || value === 'system') return value;
  throw new Error(`Invalid ${source} value "${String(raw ?? '').trim()}" (expected user|system)`);
}
function parseRepairInvocation(argv: readonly string[]): Readonly<{
  execute: boolean;
  asJson: boolean;
  reportOnly: boolean;
  migrate: boolean;
  pluginRecovery: boolean;
  mode: 'user' | 'system';
  modeExplicit: boolean;
  systemUser: string;
  /**
   * `--server <selector>` / `--server=<selector>`: scope all findings to a
   * specific server profile. The selector is resolved using the same profile
   * lookup as other CLI server selectors (id, name, or relay URL). When set,
   * the report behaves as if the user had `happier server use <id>` first —
   * without mutating settings — so the absence of a profile, auth, machine
   * registration, automatic startup, or running daemon for that server all
   * surface as findings.
   */
  targetServerSelector: string | null;
}> {
  let mode: 'user' | 'system' | null = null;
  let systemUser = '';
  let targetServerSelector: string | null = null;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index] ?? '');
    if (arg === '--mode') {
      const next = String(argv[index + 1] ?? '');
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --mode (expected user|system)');
      }
      mode = resolveModeFromText(next, '--mode');
      index += 1;
      continue;
    }
    if (arg.startsWith('--mode=')) {
      mode = resolveModeFromText(arg.slice('--mode='.length), '--mode');
      continue;
    }
    if (arg === '--system-user') {
      const next = String(argv[index + 1] ?? '');
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --system-user');
      }
      systemUser = next.trim();
      index += 1;
      continue;
    }
    if (arg.startsWith('--system-user=')) {
      systemUser = arg.slice('--system-user='.length).trim();
      continue;
    }
    if (arg === '--server') {
      const next = String(argv[index + 1] ?? '');
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --server (expected a server profile id, name, or URL)');
      }
      targetServerSelector = next.trim();
      index += 1;
      continue;
    }
    if (arg.startsWith('--server=')) {
      targetServerSelector = arg.slice('--server='.length).trim() || null;
    }
  }

  return {
    execute: argv.includes('--yes'),
    asJson: argv.includes('--json'),
    reportOnly: argv.includes('--report-only'),
    migrate: argv.includes('--migrate'),
    pluginRecovery: argv.includes('--plugin-recovery'),
    mode: mode ?? (String(process.env.HAPPIER_DAEMON_SERVICE_MODE ?? '').trim().toLowerCase() === 'system' ? 'system' : 'user'),
    modeExplicit: mode !== null,
    systemUser: systemUser || String(process.env.HAPPIER_DAEMON_SERVICE_SYSTEM_USER ?? '').trim(),
    targetServerSelector,
  };
}

async function resolveRepairTargetServerId(selector: string | null): Promise<string | null> {
  const value = String(selector ?? '').trim();
  if (!value) return null;
  try {
    const { getServerProfile } = await import('@/server/serverProfiles');
    return (await getServerProfile(value)).id;
  } catch {
    // Preserve the absence-finding behavior introduced for `doctor repair
    // --server <id>`: when nothing matches, pass the raw selector through so
    // the report can render `server_profile_missing` for exactly what the
    // user typed.
    return value;
  }
}

function resolveCurrentPublicReleaseChannelLabel(): string | null {
  const value = String(configuration.publicReleaseRing ?? '').trim();
  if (!value) {
    return null;
  }
  return formatPublicReleaseChannelLabel(value);
}

function formatPublicReleaseChannelLabel(value: string | null | undefined): string | null {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return null;
  const normalized = formatReleaseChannel(trimmed, { colored: false });
  return normalized ? normalized.toLowerCase() : null;
}

function resolveDefaultFollowingMatchesSelectedReleaseChannel(params: Readonly<{
  plan: BackgroundServiceRepairPlan;
  selectedReleaseChannelLabel: string | null;
}>): boolean | null {
  const selected = formatPublicReleaseChannelLabel(params.selectedReleaseChannelLabel);
  if (!selected) return null;
  const candidates = params.plan.existingServices
    .filter((service) => service.targetMode === 'default-following')
    .map((service) => formatPublicReleaseChannelLabel(service.releaseChannel))
    .filter((value): value is string => Boolean(value));
  if (candidates.length === 0) return null;
  return candidates.some((candidate) => candidate === selected);
}

function buildDoctorRepairJsonSnapshot(snapshot: DoctorSnapshot | null): Readonly<{
  daemonStatus: DoctorSnapshot['daemonStatus'] | null;
  relays: readonly unknown[];
  daemonRunning: boolean | null;
  daemonPid: number | null;
  daemonServiceManaged: boolean | null;
  daemonStartedWithPublicReleaseChannel: string | null;
  daemonStartedWithCliVersion: string | null;
  daemonCurrentInvocationMatches: boolean | null;
}> {
  const daemon = snapshot?.daemonStatus?.daemon;
  const currentCliVersion = String(configuration.currentCliVersion ?? '').trim();
  const currentPublicReleaseChannel = resolveCurrentPublicReleaseChannelLabel();
  const versionMismatch = Boolean(
    currentCliVersion
    && daemon?.startedWithCliVersion
    && currentCliVersion !== daemon.startedWithCliVersion,
  );
  const releaseChannelMismatch = Boolean(
    currentPublicReleaseChannel
    && daemon?.startedWithPublicReleaseChannel
    && currentPublicReleaseChannel !== daemon.startedWithPublicReleaseChannel,
  );

  return {
    daemonStatus: snapshot?.daemonStatus ?? null,
    relays: snapshot?.localRelays?.relays
      ?? (snapshot as { relays?: { happier?: { relays?: readonly unknown[] } } } | null)?.relays?.happier?.relays
      ?? [],
    daemonRunning: typeof daemon?.running === 'boolean' ? daemon.running : null,
    daemonPid: daemon?.pid ?? null,
    daemonServiceManaged: daemon?.serviceManaged ?? null,
    daemonStartedWithPublicReleaseChannel: daemon?.startedWithPublicReleaseChannel ?? null,
    daemonStartedWithCliVersion: daemon?.startedWithCliVersion ?? null,
    daemonCurrentInvocationMatches: daemon?.running
      ? !versionMismatch && !releaseChannelMismatch
      : null,
  };
}

async function printPlannedServiceActions(plan: BackgroundServiceRepairPlan): Promise<void> {
  const { renderPlannedServiceActions } = await import('./sections/renderPlannedServiceRemovals');
  const lines = renderPlannedServiceActions(plan);
  if (lines.length > 0) console.log(['', ...lines].join('\n'));
}

function printServiceRepairHelp(commandPath: string): void {
  const command = `${commandPath} repair`;
  console.log(renderHelpPage({
    title: command,
    subtitle: 'Plan or apply automatic startup repairs',
    usage: [
      { label: command, description: 'Show the repair report, then walk through suggested fixes' },
      { label: `${command} --yes`, description: 'Apply the repairs that need no confirmation' },
      { label: `${command} --report-only`, description: 'Show the repair report without prompting' },
    ],
    sections: [{
      title: 'Options:',
      rows: [
        { label: '--json', description: 'Print the plan, or the applied result with --yes, as JSON' },
        { label: '--server <id|name|url>', description: 'Limit findings to one server profile' },
        { label: '--mode user|system', description: 'Prefer user or system automatic startup' },
        { label: '--system-user <name>', description: 'Run system automatic startup as this user' },
        { label: '--migrate', description: 'Apply the upgrade migration repairs' },
        { label: '--plugin-recovery', description: 'Explain how to start once without external plugins' },
      ],
    }],
  }));
}

export async function handleServiceRepairCliCommand(params: Readonly<{
  argv: readonly string[];
  commandPath: string;
}>): Promise<void> {
  if (params.argv.includes('--help') || params.argv.includes('-h')) {
    printServiceRepairHelp(params.commandPath);
    return;
  }
  const parsed = parseRepairInvocation(params.argv);
  const systemUser = resolveBackgroundServiceRepairSystemUser({
    preferredMode: parsed.mode,
    systemUser: parsed.systemUser,
  });
  // `--migrate` (explicit, discoverable) or `HAPPIER_INSTALLER_MIGRATION=1`
  // (legacy env hook used by the self-update + install-payload migration path)
  // both enable migration-scope auto-apply for the 0.2.3 convergence findings.
  const onMigration = parsed.migrate
    || String(process.env.HAPPIER_INSTALLER_MIGRATION ?? '').trim() === '1';
  const targetServerId = await resolveRepairTargetServerId(parsed.targetServerSelector);
  const runtimePreview = resolveDaemonServiceCliRuntimeFromEnv({
    mode: parsed.mode,
    systemUser,
  });
  assertDaemonServiceModeSupported(runtimePreview.platform, parsed.mode);
  if (parsed.modeExplicit && parsed.mode === 'system' && runtimePreview.platform === 'linux' && runtimePreview.uid !== 0) {
    throw new Error('Root privileges are required for system mode automatic startup repair');
  }
  const { report, plan, planMatchesTarget, snapshot, runtime } = await resolveDoctorRepairReport({
    preferredMode: parsed.mode,
    systemUser,
    onMigration,
    targetServerId,
  });
  // The legacy ownership-note block has been superseded: its information is now
  // conveyed (accurately, per finding) by the Currently running section and the
  // per-finding prompts. The JSON compat envelope keeps a `warning` field for
  // older installer shells that read it; we emit an empty string there.
  const ownershipWarningText: string | undefined = undefined;
  const repairSnapshotJson = buildDoctorRepairJsonSnapshot(snapshot);
  const currentCliReleaseChannel = resolveCurrentPublicReleaseChannelLabel();
  const defaultFollowingMatchesSelectedReleaseChannel = resolveDefaultFollowingMatchesSelectedReleaseChannel({
    plan,
    selectedReleaseChannelLabel: currentCliReleaseChannel,
  });
  const invocationContext = parsed.asJson ? undefined : {
    happierHomeDir: configuration.happyHomeDir,
  };
  const pluginRecoveryCommand = `${report.currentCli.invoker} daemon start --plugin-recovery`;
  if (parsed.pluginRecovery) {
    if (parsed.asJson) {
      await writeJsonStdout({
        ok: true,
        executed: false,
        report,
        schemaVersion: 2,
        defaultFollowingMatchesSelectedReleaseChannel,
        existingServices: plan.existingServices,
        actions: plan.actions,
        manualWarnings: plan.manualWarnings,
        warning: ownershipWarningText,
        pluginRecovery: {
          command: pluginRecoveryCommand,
          oneShot: true,
          preservesInstalledService: true,
        },
        ...repairSnapshotJson,
      }, { pretty: true });
      return;
    }

    if (onMigration) printMigrationBanner({ report });
    const { renderDoctorRepairReport } = await import('./renderDoctorRepairReport');
    console.log([
      ...renderDoctorRepairReport(report, { includeInteractiveFooter: parsed.reportOnly, invocationContext }),
      '',
      'Plugin recovery',
      'This one-shot recovery does not modify the installed background service.',
      'Stop any currently running daemon or background service first.',
      'Start a temporary daemon with externally installed plugin activation skipped:',
      `  ${pluginRecoveryCommand}`,
      'Then disable, remove, or inspect the affected plugin and restart the daemon normally.',
      'If the durable plugin registry record itself cannot be read, recovery renames it to',
      '<record>.invalid-<timestamp> and starts from an empty registry; the original file is kept',
      'and installed plugins have to be reinstalled or the record restored after repair.',
    ].join('\n'));
    return;
  }
  if (parsed.execute && !planMatchesTarget) {
    throw new Error('Target-scoped repair execution is only supported for the active server profile');
  }

  if (parsed.asJson && !parsed.execute) {
    await writeJsonStdout({
      ok: true,
      executed: false,
      report,
      schemaVersion: 2,
      defaultFollowingMatchesSelectedReleaseChannel,
      existingServices: plan.existingServices,
      actions: plan.actions,
      manualWarnings: plan.manualWarnings,
      warning: ownershipWarningText,
      ...repairSnapshotJson,
    }, { pretty: true });
    return;
  }

  if (!parsed.execute) {
    const { renderDoctorRepairReport } = await import('./renderDoctorRepairReport');
    if (onMigration) printMigrationBanner({ report });
    console.log(renderDoctorRepairReport(report, { includeInteractiveFooter: parsed.reportOnly, invocationContext }).join('\n'));
    if (parsed.reportOnly || !isInteractiveTerminal()) {
      await printPlannedServiceActions(plan);
      return;
    }

    const { runGuidedRepair } = await import('./runGuidedRepair');
    const shouldApply = await runGuidedRepair({
      findings: report.findings,
      removeInstalledService: async (entry) => {
        const installed = plan.existingServices.find((service) => service.path === entry.path);
        if (!installed) return false;
        await uninstallSelectedDaemonService(runtime, installed);
        return true;
      },
      currentCli: {
        releaseChannel: report.currentCli.releaseChannel,
        version: report.currentCli.version,
        invoker: report.currentCli.invoker,
      },
      confirmAutomaticStartupPlan: plan.actions.length > 0 ? async () => {
        await printPlannedServiceActions(plan);
        const { promptConfirmYesNo } = await import('@/terminal/prompts/promptConfirmYesNo');
        return promptConfirmYesNo(bold('Apply this automatic startup repair plan?'), { default: 'no' });
      } : undefined,
    });
    if (!shouldApply) {
      return;
    }
  }

  const unappliedFindings = parsed.execute ? report.findings.filter((finding) => !finding.autoApplyWithoutPrompt) : [];
  const planNeedsConfirmation = unappliedFindings.some((finding) =>
    finding.kind === 'channel_switch_recommended' || finding.kind.startsWith('automatic_startup_'));
  const installerApproved = parsed.execute && planNeedsConfirmation && !onMigration
    && (await import('@/daemon/service/installer')).resolveDaemonServiceInstallerStrategyFromEnv(process.env) === 'replace-all';
  const heldActions = planNeedsConfirmation && !onMigration && !installerApproved ? plan.actions : [];
  const approvedPlan = heldActions.length > 0 ? { ...plan, actions: [] } : plan;

  if (runtime.platform === 'linux' && runtime.uid !== 0 && approvedPlan.actions.some((action) =>
    action.kind === 'remove-service' ? action.service.mode === 'system' : action.mode === 'system')) {
    throw new Error('Root privileges are required to apply system mode automatic startup repair actions');
  }
  assertRepairPlanSystemUserAvailable({ plan: approvedPlan, systemUser });

  if (onMigration && parsed.execute && !parsed.asJson) {
    // `--migrate --yes` ran headlessly (self-update / install-payload promotion).
    // Print a banner so the user sees why these service actions are happening.
    printMigrationBanner({ report });
  }
  if (parsed.execute && !parsed.asJson) await printPlannedServiceActions(approvedPlan);

  if (!parsed.asJson) {
    const running = report.currentlyRunning[0];
    const serviceLabel = running?.startedBy === 'automatic-startup' ? running.serviceLabel : null;
    const owner = serviceLabel && approvedPlan.existingServices.find((service) =>
      service.installed && service.verification === 'verified'
      && service.releaseChannel === approvedPlan.currentReleaseChannel
      && service.happierHomeDir && happierHomeDirsMatch(service.happierHomeDir, runtime.happierHomeDir, runtime.platform)
      && resolveDaemonServiceOwnerLabels(service).includes(serviceLabel));
    if (owner && approvedPlan.actions.some((action) => action.kind === 'install-default-following-service'
      && action.releaseChannel === owner.releaseChannel
      && (action.enablement !== 'disabled' || action.preserveRunningWhenDisabled))
      && approvedPlan.actions.some((action) => action.kind === 'remove-service'
        ? action.service.installedPath === owner.path
        : owner.targetMode === 'default-following' && owner.serverId === 'default'
          && action.releaseChannel === owner.releaseChannel && action.mode === owner.mode)) {
      writeLegacyTerminalRetirementNotice(approvedPlan.currentReleaseChannel, running?.startedWithCliVersion);
    }
  }

  const { applyBackgroundServiceRepairPlan } = await import('@/diagnostics/backgroundServiceRepair');
  const result = await applyBackgroundServiceRepairPlan(approvedPlan, {
    platform: runtime.platform,
    systemUser,
    uid: runtime.uid,
    userHomeDir: runtime.userHomeDir,
    happierHomeDir: runtime.happierHomeDir,
  });
  const lingerNotice = result.lingerRefused
    ? (await import('@/daemon/service/userServiceLinger')).describeUserServiceLingerRefusal() : undefined;
  if (parsed.asJson) {
    await writeJsonStdout({
      ok: true,
      executed: true,
      report,
      schemaVersion: 2,
      defaultFollowingMatchesSelectedReleaseChannel,
      actions: approvedPlan.actions,
      executedActions: result.executedActions,
      ...(heldActions.length > 0 ? { heldActions } : {}),
      manualWarnings: plan.manualWarnings,
      warning: lingerNotice ?? ownershipWarningText,
      ...repairSnapshotJson,
    }, { pretty: true });
    return;
  }
  // Only print this summary when something was actually applied. A zero
  // count is misleading after an interactive walk where dispatched actions
  // (service restart, daemon takeover, etc.) ran outside the plan path.
  if (result.executedActions.length > 0) {
    console.log(chalk.green('✓'), `Applied ${result.executedActions.length} automatic startup repair action(s).`);
  }
  if (lingerNotice) console.log(lingerNotice);

  if (parsed.execute && plan.manualWarnings.length > 0) {
    console.log(['', ...plan.manualWarnings].join('\n'));
  }

  const outstandingFindings = unappliedFindings.filter((finding) =>
    finding.kind !== 'automatic_startup_foreign_home' && (
      !installerApproved
      || (finding.kind !== 'channel_switch_recommended' && !finding.kind.startsWith('automatic_startup_'))
    ));
  if (outstandingFindings.length > 0) {
    console.log('');
    const noun = outstandingFindings.length === 1 ? 'finding needs' : 'findings need';
    console.log(chalk.yellow(`${outstandingFindings.length} ${noun} interactive confirmation — run \`${readCliToolName()} doctor repair\` to address ${outstandingFindings.length === 1 ? 'it' : 'them'}.`));
    const { formatFindingHeader } = await import('./prompts/_copy');
    for (const finding of outstandingFindings) {
      for (const line of formatFindingHeader(finding)) console.log(line);
    }
    if (heldActions.length > 0) {
      console.log('The entire automatic startup plan was left pending because it needs confirmation.');
    }
  }
}
