#!/usr/bin/env node

/**
 * CLI entry point for happier command
 *
 * Simple argument parsing without any CLI framework dependencies
 */

import { isFamilyHelpRequest, isTopLevelHelpRequest, readCliProcessArgs } from './cli/processArgs';
import { isTopLevelVersionRequest, mayHaveUpdatedCli, printCliVersion } from './cli/version';
import type { MachineEffectInternalRecord } from './machines/setup/effectInternalProtocol';

const isCliDistIntegrityProbe = process.env.HAPPIER_CLI_DIST_INTEGRITY_PROBE === '1';

async function initializeCliHomeReleaseRing(): Promise<boolean> {
  try {
    const [{ setHappyHomeReleaseRing }, { readCliProcessReleaseRing }, { discardForeignAlphaRuntimeContext }] = await Promise.all([
      import('@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel'),
      import('./cli/runtime/publicReleaseChannel'),
      import('./configuration/resolveCliHappyHomeDir'),
    ]);
    const ring = readCliProcessReleaseRing();
    discardForeignAlphaRuntimeContext(process.env, ring);
    setHappyHomeReleaseRing(ring);
    return true;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return false;
  }
}

function runProgram(): void {
  if (!isCliDistIntegrityProbe && readCliProcessArgs()[0] === 'machine' && readCliProcessArgs()[1] === 'installation-public-key') {
    // The hosted bootstrap reads the same installation identity the daemon uses.
    void (async () => {
      const args = readCliProcessArgs();
      const fullInstallation = args.length === 3 && args[2] === '--format=installation';
      if (args.length !== 2 && !fullInstallation) throw new Error('installation_public_key_arguments_invalid');
      const { readOrCreateInstallationIdentity } = await import('./daemon/identity/store');
      const installation = await readOrCreateInstallationIdentity();
      const { readInstallationMlDsa65PublicKey } = await import('./daemon/identity/readInstallationMlDsa65PublicKey');
      if (fullInstallation) {
        const { readInstallationXWingPublicKey } = await import('./daemon/identity/readInstallationXWingPublicKey');
        const { MachineInstallationPublicFactsV1Schema } = await import('@happier-dev/protocol/machines/identity/machineInstallationBindingV1');
        const facts = MachineInstallationPublicFactsV1Schema.parse({
          installationId: installation.installationId,
          installationMlDsa65Pk: readInstallationMlDsa65PublicKey(installation),
          installationXWingPk: await readInstallationXWingPublicKey(installation),
        });
        process.stdout.write(`${JSON.stringify(facts)}\n`);
      } else {
        process.stdout.write(`${readInstallationMlDsa65PublicKey(installation)}\n`);
      }
    })().catch(() => { process.stderr.write('installation_public_key_unavailable\n'); process.exitCode = 1; });
  } else if (!isCliDistIntegrityProbe && readCliProcessArgs()[0] === 'machine' && readCliProcessArgs()[1] === 'effect-internal') {
    // The already admitted root process consumes only its closed stdin plan. It
    // must not initialize Account state, update itself or start another daemon.
    void (async () => {
      if (process.getuid?.() === 0 && !process.env.HAPPIER_HOME_DIR?.trim()) {
        // Older guest executables are scoped by their remote launcher. A direct
        // sudo invocation also needs its own state before imports resolve the invoker's home.
        const { mkdtempSync, rmSync, writeSync } = await import('node:fs');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const home = mkdtempSync(join(tmpdir(), 'happier-machine-effect-'));
        process.env.HAPPIER_HOME_DIR = home;
        process.once('exit', () => {
          try { rmSync(home, { recursive: true, force: true }); }
          catch { try { writeSync(2, 'machine_effect_home_cleanup_failed\n'); } catch { /* The result has already settled. */ } }
        });
      }
      const { enableCliCompileCache } = await import('./cli/compileCache');
      enableCliCompileCache({ quiet: true });
      const { runMachineSetupEffectInternal } = await import('./machines/setup/effectInternal');
      process.exitCode = await runMachineSetupEffectInternal(readCliProcessArgs().slice(2));
    })().catch(() => {
      // Even an unavailable module graph settles the private protocol without
      // exposing loader errors or announcing readiness to receive the plan.
      const record: MachineEffectInternalRecord = { type: 'result', result: {
        status: 'unavailable', reason: 'entry_unavailable', completedStepIds: [], daemonRestartRequired: false,
      } };
      process.stdout.write(JSON.stringify(record) + '\n');
      process.exitCode = 1;
    });
  } else if (!isCliDistIntegrityProbe && readCliProcessArgs()[0] === 'daemon' && readCliProcessArgs()[1] === 'database-worker' && readCliProcessArgs().length === 2) {
    // SQLite workers are restarted on demand. They only serve the parent's stdin protocol.
    void import('./cli/compileCache').then(({ enableCliCompileCache }) => {
      enableCliCompileCache({ quiet: true });
      return import('./plugins/runtime/context/daemonDatabaseWorkerEntry');
    }).then(async ({ runDaemonDatabaseWorkerChild }) => {
      await runDaemonDatabaseWorkerChild();
      process.exit(0);
    }).catch(() => { process.stderr.write('daemon_database_worker_unavailable\n'); process.exitCode = 1; });
  } else if (!isCliDistIntegrityProbe && readCliProcessArgs()[0] === 'self' && readCliProcessArgs()[1] === '__prepare-workspace-sync-engine') {
    void (async () => {
      const { normalizePublicReleaseRingId } = await import('@happier-dev/release-runtime/releaseRings');
      const args = readCliProcessArgs();
      const releaseChannel = normalizePublicReleaseRingId(args[2]);
      if (args.length !== 3 || !releaseChannel) throw new Error('workspace_sync_engine_channel_invalid');
      const { enableCliCompileCache } = await import('./cli/compileCache');
      enableCliCompileCache({ quiet: true });
      const { resolveWorkspaceSyncNativeRuntime } = await import('./workspaces/sync/workspaceSyncNativeRuntime');
      await resolveWorkspaceSyncNativeRuntime({ releaseChannel });
    })().catch(() => { process.stderr.write('workspace_sync_engine_prepare_failed\n'); process.exitCode = 1; });
  } else if (!isCliDistIntegrityProbe && readCliProcessArgs()[0] === 'workspace-effect') {
    // Native private pipe only; never enter Account/daemon/bootstrap under member UID.
    void import('./cli/compileCache').then(({ enableCliCompileCache }) => {
      enableCliCompileCache({ quiet: true });
      return import('./cli/commands/workspaceEffect');
    }).then(({ runWorkspaceEffectCommand }) =>
      runWorkspaceEffectCommand(readCliProcessArgs().slice(1)))
      .catch(() => { process.stderr.write('workspace_effect_unavailable\n'); process.exitCode = 1; });
  } else if (!isCliDistIntegrityProbe && readCliProcessArgs()[0] === 'computer-effect') {
    // Private native desktop child: no Account or daemon bootstrap under its selected uid.
    void import('./cli/compileCache').then(({ enableCliCompileCache }) => {
      enableCliCompileCache({ quiet: true });
      return import('./daemon/computer/memberRuntimeInternal');
    }).then(async ({ runMemberComputerRuntimeInternal }) => {
      if (readCliProcessArgs().length !== 1) throw new Error('computer_effect_operation_invalid');
      const controller = new AbortController();
      const stop = () => { controller.abort(); };
      process.once('SIGTERM', stop); process.once('SIGINT', stop);
      try { await runMemberComputerRuntimeInternal(process.stdin, process.stdout, controller.signal); }
      finally { process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop); }
    }).catch(() => { process.stderr.write('computer_effect_operation_failed\n'); process.exitCode = 1; });
  } else if (!isCliDistIntegrityProbe && readCliProcessArgs()[0] === 'filesystem-effect') {
    // Host-private native IO: never bootstrap an Account or daemon in this child.
    void import('./cli/compileCache').then(({ enableCliCompileCache }) => {
      enableCliCompileCache({ quiet: true });
      return import('./rpc/handlers/fileSystem/filesystemEffectInternal');
    }).then(async ({ runFilesystemEffectInternal }) => {
      if (readCliProcessArgs().length !== 1) throw new Error('filesystem_effect_operation_invalid');
      const controller = new AbortController();
      const stop = () => { controller.abort(); };
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
      try { await runFilesystemEffectInternal(process.stdin, process.stdout, controller.signal); }
      finally { process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop); }
    }).catch(() => { process.stderr.write('filesystem_effect_operation_failed\n'); process.exitCode = 1; });
  } else if (!isCliDistIntegrityProbe && readCliProcessArgs()[0] === 'member-review-effect') {
    void import('./agent/runtime/bridges/executionRun/memberReviewEffect').then(async ({ runMemberReviewEffect }) => {
      if (readCliProcessArgs().length !== 1) throw new Error('member_review_effect_invalid');
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
      try { await runMemberReviewEffect(process.stdin, process.stdout, controller.signal); }
      finally { process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop); }
    }).catch(() => { process.stderr.write('member_review_effect_failed\n'); process.exitCode = 1; });
  } else if (!isCliDistIntegrityProbe && readCliProcessArgs()[0] === 'agent-install-effect') {
    // Private native installer/resolver: never bootstrap Account or daemon state.
    void import('./cli/compileCache').then(({ enableCliCompileCache }) => {
      enableCliCompileCache({ quiet: true });
      return import('./capabilities/installJobs/memberInstallEffect');
    }).then(async ({ runMemberAgentInstallEffect }) => {
      if (readCliProcessArgs().length !== 1) throw new Error('agent_install_effect_invalid');
      const controller = new AbortController();
      const stop = () => { controller.abort(); };
      process.once('SIGTERM', stop); process.once('SIGINT', stop);
      try { await runMemberAgentInstallEffect(process.stdin, process.stdout, controller.signal); }
      finally { process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop); }
    }).catch(() => { process.stderr.write('agent_install_effect_failed\n'); process.exitCode = 1; });
  } else if (!isCliDistIntegrityProbe && readCliProcessArgs()[0] === 'agent-launch') {
    // The RunAs shim cannot enter Account/bootstrap initialization under the
    // Agent identity. Its static descriptor also reserves this internal command.
    void import('./cli/compileCache').then(({ enableCliCompileCache }) => {
      enableCliCompileCache({ quiet: true });
      return import('./cli/commands/agentLaunch');
    }).then(({ handleAgentLaunchCliCommand }) =>
      handleAgentLaunchCliCommand({ args: readCliProcessArgs(), rawArgv: process.argv, terminalRuntime: null }))
      .catch(() => { process.stderr.write('agent_launch_unavailable\n'); process.exitCode = 1; });
  } else {
    // A pending Promise alone does not keep Node alive. Keep the CLI process
    // referenced until async command dispatch (including install cleanup) settles.
    // One maximal-delay timeout references the loop without waking a long-lived command (daemon,
    // session host) every minute; it is cleared when dispatch settles.
    const cliLifetimeKeepAlive = isCliDistIntegrityProbe ? null : setTimeout(() => undefined, 2_147_483_647);
    // Enabled before the command graph compiles; `--version`/help stay on their tiny graph.
    const runBootstrap = () => import('./cli/compileCache').then(({ enableCliCompileCache }) => {
      if (!isCliDistIntegrityProbe) enableCliCompileCache();
      return import('./cli/bootstrap');
    }).then(async ({ runCliBootstrap }) => {
      if (!isCliDistIntegrityProbe) await runCliBootstrap(import.meta.url);
    });
    const dispatch = async () => {
      if (isCliDistIntegrityProbe) return runBootstrap();

      const args = readCliProcessArgs();
      const { enableCliCompileCache } = await import('./cli/compileCache');
      enableCliCompileCache({ quiet: true });

      if (isTopLevelHelpRequest(args)) {
        const { printRootHelp } = await import('./cli/rootHelp');
        return printRootHelp();
      }
      // Keep fast help and non-policy commands off `@happier-dev/protocol` before dispatch;
      // exact parity with `ORGANIZATION_POLICY_CLI_ROOT` is enforced by `w82CliColdStartTrim.cost.test.ts`.
      if (args[0] === 'policy') {
        try {
          const { ORGANIZATION_POLICY_CLI_ROOT } = await import('@happier-dev/protocol/actions/specs/organizationPolicyActionIdsV1');
          if (args[0] === ORGANIZATION_POLICY_CLI_ROOT) {
            const { installConsoleWriteErrorGuards, shouldInstallConsoleWriteErrorGuards } =
              await import('./utils/writeConsoleBestEffort');
            if (shouldInstallConsoleWriteErrorGuards({ processVersions: process.versions })) installConsoleWriteErrorGuards();
            const { runOrganizationPolicyCli } = await import('./cli/actions/adapters/organizationPolicy');
            await runOrganizationPolicyCli(args);
            return;
          }
        } catch (error) {
          const { isBenignConsoleWriteError } = await import('./utils/writeConsoleBestEffort');
          if (isBenignConsoleWriteError(error)) return;
          process.stderr.write('organization_policy_command_failed\n');
          process.exitCode = 1;
          return;
        }
      }
      if (args[0] === 'machine' && args[1] === 'repair-access') {
        // The local administrator can remove repair access after Home enrollment ends.
        const { runMachineRepairAccessCommand } = await import('./cli/commands/machine/repairAccess');
        process.exitCode = await runMachineRepairAccessCommand(args.slice(2));
        return;
      }
      if (isFamilyHelpRequest(args)) {
        const { tryPrintFamilyHelp } = await import('./cli/familyHelp');
        if (await tryPrintFamilyHelp(args)) return;
      }
      const { announceAgentStart, runOnWarmProcess } = await import('./terminal/lent/lender');
      announceAgentStart(args);
      const exitCode = await runOnWarmProcess(args);
      if (exitCode !== null) process.exit(exitCode);
      return runBootstrap();
    };
    void dispatch().catch((error) => {
        // Bootstrap's own failures retain its logger/formatting; a failed module
        // import must be reported without importing the same graph again.
        console.error(`Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
        if (process.env.DEBUG) console.error(error);
        process.exitCode = 1;
      })
      .finally(() => {
        if (cliLifetimeKeepAlive !== null) clearTimeout(cliLifetimeKeepAlive);
      });
  }
}

if (!isCliDistIntegrityProbe && isTopLevelVersionRequest(readCliProcessArgs()) && !mayHaveUpdatedCli()) {
  printCliVersion();
} else {
  // Private native commands can resolve member tools without importing Configuration.
  void initializeCliHomeReleaseRing().then((ready) => { if (ready) runProgram(); });
}
