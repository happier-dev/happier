import { resolveGitHubReleaseToken as resolveBinaryUpdateToken } from '@happier-dev/release-runtime/github';
import { usage } from './self/help';
import chalk from 'chalk';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import packageJson from '../../../package.json' with { type: 'json' };
import { configuration } from '@/configuration';
import { resolveCliHappyHomeDir } from '@/configuration/resolveCliHappyHomeDir';
import type { CommandContext } from '@/cli/commandRegistry';
import {
  FIRST_PARTY_COMPONENT_IDS,
  ManagedCliUpdateError,
  assertManagedGuestCliVersion,
  describeCliPayloadDowngrade,
  installVersionedPayload,
  prepareFirstPartyComponentPayloadFromGitHubRelease,
  resolveFirstPartyComponentRelease,
  resolveManagedCliReleaseChannelSync,
  resolveManagedCliToolNameForRing,
  resolveInstalledFirstPartyComponentPaths,
  runManagedCliUpdate,
  readInstalledVersionMarkersSync,
  resolveFirstPartyInstallLayout,
  selectInstalledCliReleaseChannel,
} from '@happier-dev/cli-common/firstPartyRuntime';
import type { FirstPartyComponentId } from '@happier-dev/cli-common/firstPartyRuntime';
import { cmd, createStepPrinter, fail } from '@happier-dev/cli-common/output';
import {
  compareVersions,
  doesVersionMatchReleaseRing,
  readCachedCliUpdateState,
  readNpmDistTagVersion,
  recordCliUpdateCheck,
  resolveNpmPackageNameOverride,
} from '@happier-dev/cli-common/update';
import {
  normalizePublicReleaseRingId,
  resolveNpmDistTagForChannel,
  resolvePublicReleaseRingLabelForId,
  type PublicReleaseRingId,
} from '@happier-dev/release-runtime/releaseRings';
import { resolveRunningCliPackageManagerOrigin } from '@/cli/runtime/update/cliUpdateFacts';
import type { ServiceDaemonsRestartAfterUpdate } from '@/cli/runtime/update/restartServiceDaemonAfterUpdate';
import { reportUpdaterAdmission } from '@/cli/runtime/update/updaterAdmission';

type SelfChannel = PublicReleaseRingId;




function isSafeNpmNameSegment(value: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(value);
}

function isSafeUpdateTarget(value: string): boolean {
  // Accept npm dist-tags and exact semver-like versions only.
  return /^(?:latest|next|[A-Za-z0-9][A-Za-z0-9._-]*|v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/.test(value);
}

export function packageJsonPathForNodeModules({ rootDir, packageName }: { rootDir: string; packageName: string }): string | null {
  const name = String(packageName ?? '').trim();
  if (!name) return null;
  const parts = name.split('/');
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) return null;

  if (name.startsWith('@')) {
    if (parts.length !== 2) return null;
    const [scope, pkg] = parts;
    if (!scope?.startsWith('@')) return null;
    if (!isSafeNpmNameSegment(scope.slice(1))) return null;
    if (!isSafeNpmNameSegment(pkg ?? '')) return null;
  } else {
    if (parts.length !== 1) return null;
    if (!isSafeNpmNameSegment(parts[0] ?? '')) return null;
  }

  return join(rootDir, 'node_modules', ...parts, 'package.json');
}

function readPackageJsonVersion(path: string): string | null {
  try {
    if (!existsSync(path)) return null;
    const raw = readFileSync(path, 'utf-8');
    const parsed = JSON.parse(raw);
    const v = String(parsed?.version ?? '').trim();
    return v || null;
  } catch {
    return null;
  }
}

function resolveSelfReleaseChannel(params: Readonly<{
  args: readonly string[];
  rawArgv?: readonly string[];
  invokedPath?: string | null;
}>): ReturnType<typeof resolveManagedCliReleaseChannelSync> {
  return resolveManagedCliReleaseChannelSync({
    args: params.args,
    argv: params.rawArgv ?? process.argv,
    invokedPath: params.invokedPath ?? process.argv[1] ?? '',
    processEnv: process.env,
  });
}

export function parseSelfChannel(args: string[], invokedPath = process.argv[1] ?? ''): SelfChannel {
  return resolveSelfReleaseChannel({ args, invokedPath }).ringId;
}

export function computeSelfUpdateSpec(params: Readonly<{ packageName: string; channel: SelfChannel; to: string }>): string {
  const pkg = String(params.packageName ?? '').trim();
  const to = String(params.to ?? '').trim();
  if (to) {
    if (!isSafeUpdateTarget(to)) {
      throw new Error(`Invalid --to value: ${to}`);
    }
    return `${pkg}@${to}`;
  }
  return `${pkg}@${resolveNpmDistTagForChannel(params.channel)}`;
}

export function detectInstallSource(path: string): 'npm' | 'binary' {
  const raw = String(path ?? '').trim();
  const normalized = raw.replace(/\\/g, '/');
  if (normalized.includes('/node_modules/')) return 'npm';
  return 'binary';
}

export function resolveSelfUpdateCommandForRing(ring: SelfChannel): string {
  return `${resolveManagedCliToolNameForRing(ring)} self update`;
}

function resolveBinaryUpdateRepo(env: NodeJS.ProcessEnv): string {
  const raw = String(env.HAPPIER_GITHUB_REPO ?? '').trim();
  return raw || 'happier-dev/happier';
}


function npmUpgradeCommand(params: Readonly<{ packageName: string; channel: SelfChannel; to: string }>): string {
  const pkg = String(params.packageName ?? '').trim();
  const to = String(params.to ?? '').trim();
  if (to) return `npm install -g ${pkg}@${to}`;
  return `npm install -g ${pkg}@${resolveNpmDistTagForChannel(params.channel)}`;
}

function resolveUpdatePackageName(): string {
  return resolveNpmPackageNameOverride({
    envValue: process.env.HAPPIER_CLI_UPDATE_PACKAGE_NAME,
    fallback: String(packageJson.name ?? '').trim(),
  });
}

function shouldSkipInstallPayloadMigration(processEnv: NodeJS.ProcessEnv): boolean {
  const raw = String(processEnv.HAPPIER_CLI_SKIP_INSTALL_PAYLOAD_MIGRATION ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

async function runSelfUpdateStep<T>(
  steps: ReturnType<typeof createStepPrinter>,
  label: string,
  fn: () => Promise<T>,
): Promise<T> {
  steps.start(label);
  try {
    const result = await fn();
    steps.stop('✓', label);
    return result;
  } catch (error) {
    steps.stop('x', label);
    throw error;
  }
}

async function recordBinaryUpdateCheck(happierHomeDir: string, channel: SelfChannel, current: string | null, resolvedLatest?: string): Promise<void> {
  const latest = resolvedLatest ?? (await resolveFirstPartyComponentRelease({
    componentId: 'happier-cli',
    channel,
    githubRepo: resolveBinaryUpdateRepo(process.env),
    githubToken: resolveBinaryUpdateToken(process.env),
    userAgent: 'happier-cli',
  })).versionId;
  recordCliUpdateCheck({
    happierHomeDir,
    publicReleaseRing: channel,
    latest,
    current,
    runtimeVersion: null,
    invokerVersion: configuration.currentCliVersion,
  });
}

async function cmdCheck(argv: string[], rawArgv: readonly string[] = process.argv): Promise<void> {
  const channel = resolveSelfReleaseChannel({ args: argv, rawArgv }).ringId;
  const happierHomeDir = resolveCliHappyHomeDir(process.env, channel);
  const quiet = argv.includes('--quiet');
  const installSource = detectInstallSource(process.argv[1] ?? '');

  if (installSource === 'binary') {
    const { currentVersionId: current } = readInstalledVersionMarkersSync(resolveFirstPartyInstallLayout({
      componentId: 'happier-cli', channel, processEnv: process.env,
    }));
    await recordBinaryUpdateCheck(happierHomeDir, channel, current);
    if (quiet) return;
    if (!current) {
      console.log(chalk.gray('The ' + resolvePublicReleaseRingLabelForId(channel) + ' CLI is not installed.'));
      return;
    }
    printCheckResult({ happierHomeDir, channel, current });
    return;
  }
  const distTag = resolveNpmDistTagForChannel(channel);
  const pkgName = resolveUpdatePackageName();

  const suffix = resolvePublicReleaseRingLabelForId(channel);
  const runtimeDir = join(happierHomeDir, suffix === 'stable' ? 'runtime' : `runtime.${suffix}`);
  const runtimePkgJson = packageJsonPathForNodeModules({ rootDir: runtimeDir, packageName: pkgName });
  const runtimeVersion = runtimePkgJson ? readPackageJsonVersion(runtimePkgJson) : null;
  const invokerVersion = configuration.currentCliVersion;
  const current = runtimeVersion || invokerVersion || null;

  // Rejects cross-channel results itself; preview and dev use separate npm dist-tags.
  recordCliUpdateCheck({
    happierHomeDir,
    publicReleaseRing: channel,
    latest: readNpmDistTagVersion({ packageName: pkgName, distTag, cwd: process.cwd(), env: process.env }),
    current,
    runtimeVersion,
    invokerVersion,
  });
  if (quiet) return;
  printCheckResult({ happierHomeDir, channel, current, unknownMessage: 'Unable to determine latest version (npm view failed).' });
}

function printCheckResult(params: Readonly<{ happierHomeDir: string; channel: SelfChannel; current: string | null; unknownMessage?: string }>): void {
  const state = params.current
    ? readCachedCliUpdateState({ happierHomeDir: params.happierHomeDir, publicReleaseRing: params.channel, currentVersion: params.current })
    : null;
  if (!state?.latestVersion && params.unknownMessage) {
    console.log(chalk.gray(params.unknownMessage));
    return;
  }
  if (state?.updateAvailable && state.latestVersion) {
    console.log(chalk.yellow(`Update available: ${params.current ?? 'current'} → ${state.latestVersion}`));
    console.log(chalk.gray('Run:'), chalk.cyan(resolveSelfUpdateCommandForRing(params.channel)));
    return;
  }
  console.log(chalk.green('Up to date.'));
}

async function cmdUpdate(argv: string[], rawArgv: readonly string[] = process.argv): Promise<void> {
  const channel = resolveSelfReleaseChannel({ args: argv, rawArgv }).ringId;
  const steps = createStepPrinter({ enabled: true });
  const toArg = (() => {
    const i = argv.indexOf('--to');
    if (i >= 0) return argv[i + 1] ?? '';
    const eq = argv.find((a) => a.startsWith('--to='));
    return eq ? eq.slice('--to='.length) : '';
  })();

  const effective = (() => {
    const raw = String(toArg ?? '').trim();
    if (raw === 'latest') return { channel: 'stable' as const, targetVersion: undefined };
    if (raw === 'next') return { channel: 'preview' as const, targetVersion: undefined };
    const v = raw.startsWith('v') ? raw.slice(1) : raw;
    return { channel, targetVersion: v || undefined };
  })();
  // Asked before anything is looked up, stopped or downloaded, for every kind of installation.
  const downgrade = effective.targetVersion ? describeCliPayloadDowngrade({
    installedVersion: configuration.currentCliVersion,
    candidateVersion: effective.targetVersion,
    explicitlyRequested: true,
  }) : null;
  if (downgrade?.keepInstalled) throw new Error(downgrade.message);

  const installSource = detectInstallSource(process.argv[1] ?? '');
  if (installSource === 'npm') {
    const pkgName = resolveUpdatePackageName();
    const upgrade = npmUpgradeCommand({ packageName: pkgName, channel, to: toArg });
    console.log(chalk.yellow('Detected npm-based install; in-place runtime update is disabled.'));
    console.log(chalk.gray('Run instead:'), chalk.cyan(upgrade));
    reportUpdaterAdmission({ admitted: false, code: 'cli_not_managed', message: `This Happier CLI was installed with npm. Update it with: ${upgrade}` });
    return;
  }

  const origin = resolveRunningCliPackageManagerOrigin({
    invokedPath: process.argv[1] ?? '',
    execPath: process.execPath,
    npmPackageName: resolveUpdatePackageName(),
  });
  if (origin?.kind === 'brew') {
    console.log(chalk.yellow('Detected a Homebrew install; Homebrew updates it.'));
    console.log(chalk.gray('Run instead:'), chalk.cyan(origin.updateCommand));
    reportUpdaterAdmission({ admitted: false, code: 'cli_not_managed', message: `This Happier CLI was installed with Homebrew. Update it with: ${origin.updateCommand}` });
    return;
  }
  const happierHomeDir = resolveCliHappyHomeDir(process.env, effective.channel);
  const processEnv = { ...process.env, HAPPIER_HOME_DIR: happierHomeDir };

  const [
    { assertWindowsCliUpdateIsOutsideManagedProcessTree, quiesceInstalledCliWindowsPayloadOwners, resolvePayloadOwnerStopTimeoutMs },
    { planServiceDaemonsRestartAfterUpdate },
    { evaluateCurrentDaemonOwner },
    { resolveCliVersionFromBinary },
  ] = await Promise.all([
    import('@/cli/runtime/update/quiesceInstalledCliWindowsPayloadOwners'),
    import('@/cli/runtime/update/restartServiceDaemonAfterUpdate'),
    import('@/daemon/ownership/evaluateCurrentDaemonOwner'),
    import('@/daemon/service/resolveCliVersionFromBinary'),
  ]);

  await assertWindowsCliUpdateIsOutsideManagedProcessTree();

  // Observed before anything changes: on Windows the update stops the payload's processes, and only
  // this observation still knows which service daemons were running and must come back (S-8). The
  // Windows quiesce stops every server's daemon, so every one of them comes back (R15).
  const serviceRestart = await planServiceDaemonsRestartAfterUpdate({
    channel: effective.channel,
    ownerBeforeUpdate: await evaluateCurrentDaemonOwner(),
    includeOtherServices: process.platform === 'win32',
    processEnv,
  });
  const restartPlan = serviceRestart.plan;

  // The one CLI update transaction (plan R13 f), on every OS the release publishes (S-5).
  const result = await runSelfUpdateStep(steps, 'Downloading, verifying and installing', async () => await runManagedCliUpdate({
    channel: effective.channel,
    processEnv,
    // A daemon that started this run (remote `cli.update.v1`) answers its task only after this.
    onAdmitted: () => reportUpdaterAdmission({ admitted: true }),
    targetVersion: effective.targetVersion,
    preparePayload: async (params) => await prepareFirstPartyComponentPayloadFromGitHubRelease({
      ...params,
      githubRepo: resolveBinaryUpdateRepo(process.env),
      githubToken: resolveBinaryUpdateToken(process.env),
      userAgent: 'happier-cli',
      minisignPubkeyFile: String(process.env.HAPPIER_MINISIGN_PUBKEY ?? '').trim() || undefined,
    }),
    readVersion: async (command) => resolveCliVersionFromBinary({
      binaryPath: command,
      platform: process.platform,
      timeoutMs: resolvePayloadOwnerStopTimeoutMs(processEnv),
    }),
    beforeActivate: process.platform === 'win32'
      ? async () => await quiesceInstalledCliWindowsPayloadOwners({ channel: effective.channel, processEnv })
      : undefined,
    restartServiceDaemon: serviceRestart.restart,
  }));
  if (result.outcome !== 'succeeded') {
    throw new Error(result.message);
  }

  // The step reports its own failure. Activation has already succeeded.
  await runSelfUpdateStep(steps, 'Refreshing update cache', () => recordBinaryUpdateCheck(
    happierHomeDir,
    effective.channel,
    result.targetVersion,
    effective.targetVersion ? undefined : result.targetVersion,
  )).catch(() => {});
  const updatedToolName = resolveManagedCliToolNameForRing(effective.channel);
  console.log(chalk.green(result.changed
    ? `✓ Updated ${updatedToolName} to ${result.targetVersion}`
    : `✓ ${updatedToolName} is already ${result.targetVersion}`));
  if (result.restarted && restartPlan.kind === 'restart') {
    console.log(chalk.green(`✓ The background service now runs ${result.targetVersion}`));
  }
  if (restartPlan.kind === 'unmanaged') {
    console.log(chalk.yellow(restartPlan.message));
  }
  const { maybeRunVersionGatedRuntimeMigration } = await import('./self/maybeRunVersionGatedRuntimeMigration');
  const migrationRan = await maybeRunVersionGatedRuntimeMigration({
    fromVersion: result.previousVersion,
    toVersion: result.targetVersion,
    hadLegacyCurrentInstallWithoutVersionMarkers: result.hadLegacyCurrentInstallWithoutVersionMarkers,
    argv: ['repair'],
    commandPath: `${updatedToolName} self migrate`,
  });
  const { maybeRunDoctorRepair } = await import('./self/maybeRunDoctorRepair');
  await maybeRunDoctorRepair({
    migrationRan,
    channel: effective.channel,
  });
}

function resolveInternalInstallPayloadArgValue(argv: string[], flagName: string): string {
  const positionalIndex = argv.indexOf(flagName);
  if (positionalIndex >= 0) {
    return String(argv[positionalIndex + 1] ?? '').trim();
  }
  const equalsArg = argv.find((arg) => arg.startsWith(`${flagName}=`));
  return String(equalsArg?.slice(flagName.length + 1) ?? '').trim();
}

function parseFirstPartyComponentId(value: string): FirstPartyComponentId {
  if ((FIRST_PARTY_COMPONENT_IDS as readonly string[]).includes(value)) {
    return value as FirstPartyComponentId;
  }
  throw new Error(`Unknown first-party component: ${value}`);
}

async function cmdInternalInstallPayload(argv: string[], rawArgv: readonly string[] = process.argv): Promise<void> {
  const componentId = parseFirstPartyComponentId(resolveInternalInstallPayloadArgValue(argv, '--component'));
  const payloadRoot = resolveInternalInstallPayloadArgValue(argv, '--payload-root');
  const versionId = resolveInternalInstallPayloadArgValue(argv, '--version');
  const channel = normalizePublicReleaseRingId(resolveInternalInstallPayloadArgValue(argv, '--channel'))
    || resolveSelfReleaseChannel({ args: argv, rawArgv }).ringId;

  if (!payloadRoot) {
    throw new Error('--payload-root is required');
  }
  if (!versionId) {
    throw new Error('--version is required');
  }

  const managedGuest = argv.includes('--managed-guest');
  if (managedGuest && componentId !== 'happier-cli') {
    throw new Error('--managed-guest requires --component happier-cli');
  }
  if (componentId === 'happier-cli') {
    const installTarget = { componentId, channel, processEnv: process.env };
    let installedVersion: string | undefined;
    try {
      const installedPaths = resolveInstalledFirstPartyComponentPaths(installTarget);
      const binaryPath = installedPaths.resolvedBinaryPath ?? installedPaths.binaryPath;
      // lstat also sees dangling binaries/current pointers: they are unreadable installs, not absence.
      const installed = lstatSync(binaryPath, { throwIfNoEntry: false })
        ?? lstatSync(installedPaths.currentPath, { throwIfNoEntry: false });
      if (installed && !managedGuest) {
        const { currentVersionId } = readInstalledVersionMarkersSync(resolveFirstPartyInstallLayout(installTarget));
        if (currentVersionId && doesVersionMatchReleaseRing(currentVersionId, channel)) installedVersion = currentVersionId;
      }
      if (installed && !installedVersion) {
        const [{ resolveCliVersionFromBinary }, { resolvePayloadOwnerStopTimeoutMs }] = await Promise.all([
          import('@/daemon/service/resolveCliVersionFromBinary'),
          import('@/cli/runtime/update/quiesceInstalledCliWindowsPayloadOwners'),
        ]);
        installedVersion = resolveCliVersionFromBinary({
          binaryPath,
          platform: process.platform,
          timeoutMs: resolvePayloadOwnerStopTimeoutMs(process.env),
        }) ?? undefined;
        if (managedGuest && !installedVersion) throw new Error('The installed CLI did not report a version.');
      }
    } catch (error) {
      // An ordinary installation can repair an executable whose version could not be read.
      if (managedGuest) {
        const { SystemTaskExecutionError } = await import('@happier-dev/cli-common/systemTasks');
        throw new SystemTaskExecutionError('guest_cli_version_unavailable',
          'The installed guest CLI version could not be read; installation was not changed.', { cause: error });
      }
    }
    if (managedGuest) {
      assertManagedGuestCliVersion({ candidateVersion: packageJson.version, installedVersion });
    } else {
      const downgrade = describeCliPayloadDowngrade({
        installedVersion: installedVersion ?? null,
        candidateVersion: doesVersionMatchReleaseRing(versionId, channel) ? versionId : packageJson.version,
        explicitlyRequested: argv.includes('--version-explicit'),
      });
      if (downgrade) {
        if (downgrade.keepInstalled && channel !== 'alpha') {
          await selectInstalledCliReleaseChannel({ releaseChannel: channel, processEnv: process.env });
        }
        console.log(downgrade.message);
        if (downgrade.keepInstalled) return;
      }
    }
  }

  // The Windows quiesce stops every service daemon of the payload; each one observed running before
  // it comes back once the payload is promoted (R15). A daemon that does not come back is named and
  // never fails the promotion.
  let quiescedServiceRestart: ServiceDaemonsRestartAfterUpdate | undefined;
  let beforeActivate: (() => Promise<void>) | undefined;
  if (componentId === 'happier-cli' && process.platform === 'win32') {
    const [{ assertWindowsCliUpdateIsOutsideManagedProcessTree, quiesceInstalledCliWindowsPayloadOwners },
      { planServiceDaemonsRestartAfterUpdate }, { evaluateCurrentDaemonOwner }] = await Promise.all([
      import('@/cli/runtime/update/quiesceInstalledCliWindowsPayloadOwners'),
      import('@/cli/runtime/update/restartServiceDaemonAfterUpdate'),
      import('@/daemon/ownership/evaluateCurrentDaemonOwner'),
    ]);
    await assertWindowsCliUpdateIsOutsideManagedProcessTree();
    quiescedServiceRestart = await planServiceDaemonsRestartAfterUpdate({
      channel,
      ownerBeforeUpdate: await evaluateCurrentDaemonOwner(),
      includeOtherServices: true,
      processEnv: process.env,
    });
    beforeActivate = () => quiesceInstalledCliWindowsPayloadOwners({ channel, processEnv: process.env });
  }

  // Promotion moves this running payload. Load the follow-up while its modules
  // still exist at their original paths; run it against the promoted install.
  const migration = componentId === 'happier-cli' && !shouldSkipInstallPayloadMigration(process.env)
    ? await import('./self/maybeRunVersionGatedRuntimeMigration')
    : undefined;

  const promotion = await installVersionedPayload({
    componentId,
    channel,
    payloadRoot,
    payloadRootAlreadyFiltered: true,
    processEnv: process.env,
    versionId,
    // The official installers run this for the channel the user asked them to install, and that
    // choice is what makes a channel the default `happier` command (install.sh / install.ps1).
    selectAsDefaultReleaseChannel: true,
    ...(beforeActivate ? { beforeActivate } : {}),
  });

  if (quiescedServiceRestart?.restart) {
    try {
      await quiescedServiceRestart.restart({ expectedVersion: promotion.currentVersionId, phase: 'activated' });
    } catch (error) {
      process.stderr.write(`The background service did not come back after the update (${error instanceof Error ? error.message : String(error)}). Start it with: ${resolveManagedCliToolNameForRing(channel)} service restart\n`);
    }
  }

  if (migration) {
    const installedPaths = resolveInstalledFirstPartyComponentPaths({
      componentId: 'happier-cli',
      channel,
      processEnv: process.env,
    });
    await migration.maybeRunVersionGatedRuntimeMigration({
      fromVersion: promotion.previousVersionId,
      toVersion: promotion.currentVersionId,
      hadLegacyCurrentInstallWithoutVersionMarkers: promotion.hadLegacyCurrentInstallWithoutVersionMarkers,
      argv: ['repair'],
      installedRuntimeNodePath: installedPaths.binaryPath,
      commandPath: `${resolveManagedCliToolNameForRing(channel)} self migrate`,
    });
  }
  // The App converts what 0.2 kept in Account Settings, at its first opening.
  if (componentId === 'happier-cli' && !managedGuest && promotion.previousVersionId
    && compareVersions(promotion.previousVersionId, '0.3.0-0') < 0 && compareVersions(promotion.currentVersionId, '0.3.0-0') >= 0) {
    console.log('Open the Happier App once to finish the upgrade, so your Presets and schedules go on.');
  }
}

export async function handleSelfCliCommand(context: CommandContext): Promise<void> {
  try {
    const argv = context.args.slice(1);
    const sub = argv[0] ?? 'help';
    if (sub === 'help' || argv.includes('--help') || argv.includes('-h')) {
      console.log(usage());
      process.exitCode = 0;
      return;
    }
    if (sub === 'check') {
      await cmdCheck(argv.slice(1), context.rawArgv);
      process.exitCode = 0;
      return;
    }
    if (sub === 'update') {
      await cmdUpdate(argv.slice(1), context.rawArgv);
      process.exitCode = 0;
      return;
    }
    if (sub === '__install-payload') {
      await cmdInternalInstallPayload(argv.slice(1), context.rawArgv);
      process.exitCode = 0;
      return;
    }
    if (sub === 'migrate') {
      const { handleSelfMigrateCommand } = await import('./self/handleSelfMigrateCommand');
      await handleSelfMigrateCommand(argv.slice(1));
      process.exitCode = 0;
      return;
    }
    if (sub === 'release-channel') {
      const { handleSelfReleaseChannelCommand } = await import('./self/handleSelfReleaseChannelCommand');
      await handleSelfReleaseChannelCommand(argv.slice(1));
      process.exitCode = 0;
      return;
    }
    console.error(fail(`Unknown self subcommand: ${sub}`));
    console.log(usage());
    process.exit(1);
  } catch (error) {
    // A detached updater that ends before admission tells the daemon waiting for it (no-op otherwise).
    reportUpdaterAdmission({
      admitted: false,
      code: error instanceof ManagedCliUpdateError && error.code === 'cli_update_in_progress' ? 'cli_update_in_progress' : 'cli_update_failed',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
    console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error');
    if (process.env.DEBUG) {
      console.error(error);
    }
    process.exit(1);
  }
}
