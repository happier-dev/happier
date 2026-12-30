import { glob, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { findExistingStackCredentialPath } from '../utils/auth/credentials_paths.mjs';
import { parseArgs } from '../utils/cli/args.mjs';
import { printResult, wantsHelp } from '../utils/cli/cli.mjs';
import { isTty, promptSelect, withRl } from '../utils/cli/wizard.mjs';
import { getComponentDir, getRepoDir, resolveStackBaseDir, resolveStackEnvPath } from '../utils/paths/paths.mjs';
import { isPidAlive } from '../utils/proc/pids.mjs';
import { redactFailureDiagnostic, run } from '../utils/proc/proc.mjs';
import { resolveServerUrls } from '../utils/server/urls.mjs';
import { parseCliIdentityOrThrow, resolveCliHomeDirForIdentity } from '../utils/stack/cli_identities.mjs';
import { recordStackRuntimeDaemonDesiredState, syncStackRuntimeDaemonPidFromDaemonState } from '../utils/stack/runtime_daemon_state.mjs';
import { withStackDaemonLifecycleLock } from '../utils/stack/daemon_lifecycle_lock.mjs';
import { withStackEnv } from './stack_environment.mjs';
import { banner, cmd as cmdFmt, sectionTitle } from '../utils/ui/layout.mjs';
import { cyan, green } from '../utils/ui/ansi.mjs';
import { resolveStackRuntimeLaunchContext } from '../runtime/launch/resolveStackRuntimeLaunchContext.mjs';
import {
  applyCliRuntimeLaunchProvenanceEnv,
  resolveCliRuntimeLaunchProvenance,
  resolveCliRuntimeLaunchSpec,
} from '../runtime/launch/resolveCliRuntimeLaunchSpec.mjs';
import { applyStackActiveServerScopeEnv } from '../utils/auth/stable_scope_id.mjs';
import { loadDevTargetsConfig } from '../utils/dev_targets/config.mjs';
import { resolveObservedDevTargetService } from '../utils/dev_targets/service_placement.mjs';
import { runRemoteStackOperation } from './remote_stack_operation.mjs';

/** A stopped computer's Sessions stay in its Session host, which records itself under the computer's home. */
async function describeRunningSessionHosts({ cliHomeDir, stackName, identity }) {
  const pids = [];
  for await (const path of glob('servers/*/session-rpc/session-host-*.json', { cwd: cliHomeDir })) {
    const pid = Number(/session-host-(\d+)\.json$/.exec(path)?.[1]);
    if (isPidAlive(pid)) pids.push(pid);
  }
  if (pids.length === 0) return '';
  const command = `hstack stack daemon ${stackName} stop --identity=${identity} --retire`;
  return `The Session host is still running (PID ${pids.join(', ')}). It keeps this computer's Sessions for the next start.`
    + (identity === 'default' ? '' : `\nTo end them too, run: ${command}`);
}

export async function resolveStackDaemonCommandContext({
  rootDir,
  stackName,
  env,
  identity,
  argv = [],
  activeRuntimeState = null,
}) {
  const purpose = argv.includes('start') || argv.includes('restart') ? 'daemon-start'
    : argv.includes('stop') ? 'stop'
    : argv.includes('status') ? 'status' : 'cli';
  const runtimeLaunchContext = await resolveStackRuntimeLaunchContext({ argv, env, activeRuntimeState,
    rootDir, purpose, sourceCapturedAfter: parseArgs(argv).kv.get('--source-after') });
  const { snapshot, sourceRuntime, sourceRuntimeLaunchUpdate } = runtimeLaunchContext;
  const cliLaunchSpec = runtimeLaunchContext.cliLaunchSpec
    ?? (snapshot ? await resolveCliRuntimeLaunchSpec({ snapshot }) : null);
  const cliDir = cliLaunchSpec?.cliDir ?? getComponentDir(rootDir, 'happier-cli', env);
  const cliBin = join(cliDir, 'bin', 'happier.mjs');
  const cliEntrypoint = cliLaunchSpec?.entrypoint ?? '';
  const cliNodeEntrypoint = cliLaunchSpec?.nodeEntrypoint ?? '';
  const cliCommand = cliLaunchSpec?.command ?? '';
  const cliCommandArgs = cliLaunchSpec?.args ?? [];
  const runtimeProvenance = resolveCliRuntimeLaunchProvenance(cliLaunchSpec);
  const baseCliHomeDir = (env.HAPPIER_STACK_CLI_HOME_DIR ?? join(resolveStackEnvPath(stackName).baseDir, 'cli')).toString();
  const cliHomeDir = resolveCliHomeDirForIdentity({ cliHomeDir: baseCliHomeDir, identity });

  const runtimePath = (env.HAPPIER_STACK_RUNTIME_STATE_PATH ?? '').toString().trim();
  const urls = await resolveServerUrls({ env, allowEnable: false });
  const internalServerUrl = urls.internalServerUrl;
  const publicServerUrl = urls.publicServerUrl;
  const envForIdentity = applyCliRuntimeLaunchProvenanceEnv({
    cliLaunchSpec,
    env: {
      ...env,
      HAPPIER_STACK_CLI_IDENTITY: identity,
      ...(identity !== 'default'
        ? {
            HAPPIER_STACK_MIGRATE_CREDENTIALS: '0',
            HAPPIER_STACK_AUTO_AUTH_SEED: '0',
          }
        : {}),
    },
  });
  const scopedEnvForIdentity = applyStackActiveServerScopeEnv({
    env: envForIdentity,
    stackName,
    cliIdentity: identity,
  });

  await mkdir(cliHomeDir, { recursive: true }).catch(() => {});

  return {
    cliBin,
    cliEntrypoint,
    cliNodeEntrypoint,
    cliCommand,
    cliCommandArgs,
    runtimeProvenance,
    cliHomeDir,
    runtimePath,
    internalServerUrl,
    publicServerUrl,
    envForIdentity,
    scopedEnvForIdentity,
    sourceRuntimeLaunchUpdate,
    sourceRuntimeUnavailable: sourceRuntime === true && !cliLaunchSpec,
  };
}

async function startStackDaemonIdentity({ context, stackName, identity, restart = false,
  forRetirement = false }) {
  const { cliBin, cliEntrypoint, cliNodeEntrypoint, cliCommand, cliCommandArgs, cliHomeDir,
    internalServerUrl, publicServerUrl, runtimePath, envForIdentity, runtimeProvenance,
    sourceRuntimeLaunchUpdate } = context;
  const { startLocalDaemonWithAuth } = await import('../daemon.mjs');
  await recordStackRuntimeDaemonDesiredState(runtimePath, 'running', { cliIdentity: identity });
  return await startLocalDaemonWithAuth({
    cliBin,
    cliEntrypoint,
    cliNodeEntrypoint,
    cliCommand,
    cliCommandArgs,
    cliHomeDir,
    internalServerUrl,
    publicServerUrl,
    runtimeStatePath: runtimePath,
    isShuttingDown: () => false,
    forceRestart: !forRetirement && (restart || Boolean(sourceRuntimeLaunchUpdate)),
    includeStatus: !forRetirement,
    env: envForIdentity,
    stackName,
    cliIdentity: identity,
    ...runtimeProvenance,
    sourceRuntimeLaunchUpdate,
    preserveSessionsOnRestart: !forRetirement && Boolean(sourceRuntimeLaunchUpdate),
    ...(forRetirement ? { ensureRunningOnly: true, allowSignInRequired: true, progressToStderr: true } : {}),
  });
}

export async function runStackDaemonCommand({ rootDir, stackName, argv, json, emitResult = true, env = {} }) {
  const { flags, kv } = parseArgs(argv);
  const wantsHelpFlag = wantsHelp(argv, { flags });

  const positionals = argv.filter((a) => a && a !== '--' && !a.startsWith('--'));
  const action = (positionals[0] ?? 'status').toString().trim();
  const identity = parseCliIdentityOrThrow((kv.get('--identity') ?? '').trim());
  const noOpen = flags.has('--no-open') || flags.has('--no-browser') || flags.has('--no-browser-open');
  const retire = flags.has('--retire');

  if (wantsHelpFlag || !action || action === 'help') {
    printResult({
      json,
      data: { ok: true, stackName, commands: ['start', 'stop', 'restart', 'status'], flags: ['--identity=<name>', '--runtime=source', '--retire'] },
      text: [
        banner('stack daemon', { subtitle: `Manage the happier-cli daemon for stack ${cyan(stackName || 'main')}.` }),
        '',
        sectionTitle('usage:'),
        `  ${cyan('hstack stack daemon')} <name> status [--identity=<name>] [--json]`,
        `  ${cyan('hstack stack daemon')} <name> start [--identity=<name>] [--json]`,
        `  ${cyan('hstack stack daemon')} <name> stop [--identity=<name>] [--retire] [--json]`,
        '  --retire ends hosted Sessions before shutdown and requires a named identity.',
        `  ${cyan('hstack stack daemon')} <name> restart [--runtime=source] [--identity=<name>] [--json]`,
        '  Commands follow the observed daemon host and preserve Session runners without restarting the server or UI. Revision-pinned Stacks relaunch their selected daemon. Live source Stacks prepare current daemon and plugin code.',
        '',
        sectionTitle('example:'),
        `  ${cmdFmt(`hstack stack daemon ${stackName || 'main'} restart`)}`,
        `  ${cmdFmt(`hstack stack daemon ${stackName || 'main'} start --identity=account-b`)}`,
      ].join('\n'),
    });
    return;
  }

  if (!['start', 'stop', 'restart', 'status'].includes(action)) {
    printResult({
      json,
      data: { ok: false, error: 'invalid_daemon_subcommand', stackName, action },
      text: [
        `[stack] invalid daemon subcommand: ${action}`,
        '',
        'usage:',
        '  hstack stack daemon <name> start|stop|restart|status [--json]',
      ].join('\n'),
    });
    process.exit(1);
  }

  const retirementError = retire && (action !== 'stop' ? 'retire_requires_stop'
    : identity === 'default' && 'retire_requires_named_identity');
  const res = retirementError
    ? { ok: false, retired: false, error: retirementError, action, cliIdentity: identity }
    : await withStackEnv({
    stackName,
    includeRuntimeRelay: true,
    extraEnv: env,
    fn: async ({ env, runtimeState }) => {
      if (env.HAPPIER_DEV_TARGET_EXECUTION !== '1') {
        const { config } = await loadDevTargetsConfig({ stackName, env });
        const placed = resolveObservedDevTargetService({ config, runtimeState, service: 'daemon' });
        if (placed) {
          const exitCode = await runRemoteStackOperation({ rootDir, stackName, placed, operation: 'daemon',
            passthrough: argv, env, relayResult: retire });
          return { delegated: true, exitCode };
        }
      }
      const resolveContext = commandArgv => resolveStackDaemonCommandContext({
        rootDir, stackName, env, identity, argv: commandArgv, activeRuntimeState: runtimeState,
      });
      const context = await resolveContext(positionals.length ? argv : [action, ...argv]);
      const {
        cliBin,
        cliEntrypoint,
        cliNodeEntrypoint,
        cliCommand,
        cliCommandArgs,
        cliHomeDir,
        runtimePath,
        internalServerUrl,
        publicServerUrl,
        envForIdentity,
        scopedEnvForIdentity,
        sourceRuntimeUnavailable,
      } = context;

      const stopIdentity = async () => {
        const { stopLocalDaemon } = await import('../daemon.mjs');
        // Publish desire before retirement. Join the existing launch lock so a
        // start already in flight cannot outlive a completed explicit stop.
        await recordStackRuntimeDaemonDesiredState(runtimePath, 'stopped', { cliIdentity: identity });
        await withStackDaemonLifecycleLock({ cliHomeDir, internalServerUrl, stackName }, () => stopLocalDaemon({
          cliBin,
          cliEntrypoint,
          cliNodeEntrypoint,
          cliCommand,
          cliCommandArgs,
          internalServerUrl,
          publicServerUrl,
          cliHomeDir,
          runtimeStatePath: runtimePath,
          env: envForIdentity,
          stackName,
          cliIdentity: identity,
          runtimeArgv: argv,
        }));
      };

      if (retire) {
        const { retireDaemonIdentity } = await import('./retire_daemon_identity.mjs');
        const outcome = await retireDaemonIdentity({
          cliHomeDir, internalServerUrl, stackName, env: envForIdentity, identity, runtimePath,
          stopIdentity,
          startIdentity: async () => {
            try {
              const startContext = await resolveContext(['start', ...argv.filter(arg => arg !== 'stop' && arg !== '--retire')]);
              const started = await startStackDaemonIdentity({ context: startContext, stackName, identity,
                forRetirement: true });
              return started?.ok === false
                ? { ok: false, error: 'daemon_start_failed', reason: redactFailureDiagnostic(started.reason, env) }
                : { ok: true, started: started?.started === true };
            } catch (error) {
              return { ok: false, error: 'daemon_start_failed',
                reason: error?.code ?? redactFailureDiagnostic(error?.message, env) };
            }
          },
        });
        return { action, cliIdentity: identity, cliHomeDir, ...outcome };
      }

      if (action === 'start' || action === 'restart') {
        // UX: if this identity is not authenticated yet and we're in a real TTY, offer to run the
        // guided login flow inline (instead of failing or asking for a second terminal).
        //
        // Important: never prompt in --json mode (automation must not hang).
        const hasCreds = Boolean(findExistingStackCredentialPath({
          cliHomeDir,
          serverUrl: internalServerUrl,
          env: scopedEnvForIdentity,
        }));

        if (!hasCreds) {
          if (json) {
            const loginCmd = `hstack stack auth ${stackName} login${identity !== 'default' ? ` --identity=${identity} --no-open` : ''}`;
            return { ok: false, action, error: 'auth_required', cliIdentity: identity, cliHomeDir, loginCmd };
          }

          if (isTty()) {
            const choice = await withRl(async (rl) => {
              return await promptSelect(rl, {
                title:
                  `Daemon identity "${identity}" is not authenticated yet.\n` +
                  `Authenticate now? (recommended)\n`,
                options: [
                  { label: 'yes (run guided login now)', value: 'yes' },
                  { label: 'no (show command and exit)', value: 'no' },
                ],
                defaultIndex: 0,
              });
            });

            if (choice === 'yes') {
              const authArgs = [
                'login',
                ...(identity !== 'default' ? [`--identity=${identity}`] : []),
                ...(identity !== 'default' || noOpen ? ['--no-open'] : []),
              ];
              await run(process.execPath, [join(rootDir, 'scripts', 'auth.mjs'), ...authArgs], {
                cwd: rootDir,
                env: scopedEnvForIdentity,
                stdio: 'inherit',
              });
            } else {
              const loginCmd = `hstack stack auth ${stackName} login${identity !== 'default' ? ` --identity=${identity} --no-open` : ''}`;
              throw new Error(`[stack] daemon auth required. Run:\n${loginCmd}`);
            }
          }
        }

        const startResult = await startStackDaemonIdentity({ context, stackName, identity,
          restart: action === 'restart' });
        if (startResult?.ok === false) {
          return {
            ok: false,
            action,
            error: 'daemon_start_failed',
            reason: startResult.reason || startResult.startOutput || startResult.excerpt || `Failed to start daemon (exit=${startResult.exitCode ?? 'unknown'})`,
            cliIdentity: identity,
            cliHomeDir,
          };
        }

        return { ok: true, action, cliIdentity: identity, cliHomeDir, status: startResult.status?.trim() ?? '',
          ...(startResult?.started === false ? { started: false, reason: startResult.reason } : {}) };
      }

      const { checkDaemonState, daemonStatusSummary } = await import('../daemon.mjs');
      if (action === 'stop') {
        await stopIdentity();
        const status = await daemonStatusSummary({
          sourceRuntimeUnavailable,
          cliBin,
          cliEntrypoint,
          cliNodeEntrypoint,
          cliCommand,
          cliCommandArgs,
          cliHomeDir,
          internalServerUrl,
          publicServerUrl,
          env: envForIdentity,
          stackName,
          cliIdentity: identity,
        }).catch(() => '');
        const sessionHosts = await describeRunningSessionHosts({ cliHomeDir, stackName, identity });
        return { ok: true, action, cliIdentity: identity, cliHomeDir,
          status: [status.trim(), sessionHosts].filter(Boolean).join('\n\n') || null };
      }

      const status = await daemonStatusSummary({
        sourceRuntimeUnavailable,
        cliBin,
        cliEntrypoint,
        cliNodeEntrypoint,
        cliCommand,
        cliCommandArgs,
        cliHomeDir,
        internalServerUrl,
        publicServerUrl,
        env: envForIdentity,
        stackName,
        cliIdentity: identity,
      });

      // Best-effort: when someone runs `status`, persist the observed PID so the TUI can show
      // "running" even if the daemon was started outside of stack orchestration.
      await syncStackRuntimeDaemonPidFromDaemonState(
        {
          runtimeStatePath: runtimePath,
          cliHomeDir,
          internalServerUrl,
          env: envForIdentity,
        },
        { checkDaemonStateImpl: checkDaemonState },
      ).catch(() => {});

      return { ok: true, action, cliIdentity: identity, cliHomeDir, status: status.trim() };
    },
  });

  if (res?.delegated) {
    if (res.exitCode) process.exitCode = res.exitCode;
    return;
  }

  if (res?.ok === false && emitResult) process.exitCode = 1;

  if (!emitResult) return res;

  if (json && emitResult) {
    printResult({ json, data: { stackName, ...res } });
    return;
  }

  const sessionLines = (res?.sessionResults ?? []).map(({ sessionId, result }) =>
    `  ${sessionId}: ${result.status}${result.reason ? ` (${result.reason})` : ''}`);
  if (res?.retired === false) {
    const detail = res.reason ? `: ${res.reason}` : res.httpStatus ? ` (HTTP ${res.httpStatus})` : '';
    console.error([
      `[stack] Retirement incomplete (${res.error})${detail}`,
      ...sessionLines,
      ...(res.stopCmd ? [`The daemon may still be running. Run: ${res.stopCmd}`] : []),
    ].join('\n'));
    return;
  }

  if (res?.ok === false) {
    console.error(`[stack] ${res.reason || res.error}${res.loginCmd ? `\nRun: ${res.loginCmd}` : ''}`);
    return;
  }

  if (res?.status) {
    console.log('');
    console.log(sectionTitle('Daemon'));
    console.log([res.status, ...sessionLines].join('\n'));
    return;
  }

  console.log(`${green('✓')} daemon command completed`);
}
