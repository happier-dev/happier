import { spawn } from 'node:child_process';

import { HOME_CLAIM_CODE_COMMAND_ARGUMENT_V1, HOME_OWNER_CLAIM_COMMAND_ARGUMENT_V1 } from '@happier-dev/protocol/home/governance/claim';

import { readSelectedSourceRuntimeRecord } from '../runtime/shared/source_bundle_record.mjs';
import { isDirectSourceRuntimeMode, resolveDirectSourceRuntimeLaunch } from '../runtime/launch/directSourceRuntime.mjs';
import { resolveServerRuntimeLaunchSpec } from '../runtime/launch/resolveServerRuntimeLaunchSpec.mjs';
import { parseArgs } from '../utils/cli/args.mjs';
import { getRepoDir, resolveStackEnvPath } from '../utils/paths/paths.mjs';
import { applyServerLightEnvDefaults } from '../utils/server/apply_server_light_env_defaults.mjs';
import { applyRuntimeServerDatabaseEnv } from '../utils/server/apply_runtime_server_database_env.mjs';
import { withStackEnv } from './stack_environment.mjs';

export const STACK_HOME_USAGE = [
  '[stack home] usage:',
  '  hstack stack home <name> claim-owner --account=<accountId>   # make an Account owner of an ownerless Home',
  '  hstack stack home <name> print-claim-code                    # mint a one-time code to claim it from the app',
  '',
  'Runs the server\'s own deployment command against the Stack\'s selected server runtime and data;',
  'the running Home keeps serving. The server prints its JSON result and sets the exit code.',
].join('\n');

function resolveServerArguments(argv) {
  const { flags, kv } = parseArgs(argv);
  const action = argv.find(arg => !arg.startsWith('-') && arg !== '--');
  if (action === 'claim-owner') {
    const accountId = String(kv.get('--account') ?? '').trim();
    if (!accountId) throw new Error(`[stack home] claim-owner needs --account=<accountId>\n${STACK_HOME_USAGE}`);
    return [`${HOME_OWNER_CLAIM_COMMAND_ARGUMENT_V1}=${accountId}`];
  }
  if (action === 'print-claim-code') return [HOME_CLAIM_CODE_COMMAND_ARGUMENT_V1];
  if (flags.has('--help') || flags.has('-h')) return null;
  throw new Error(`[stack home] unknown action ${action ?? '<none>'}\n${STACK_HOME_USAGE}`);
}

/** Operator one-shot Home commands, run by the light server itself on this Stack's runtime and database. */
export async function runStackHomeCommand({ rootDir, stackName, argv }) {
  const serverArgs = resolveServerArguments(argv);
  if (!serverArgs) {
    console.log(STACK_HOME_USAGE);
    return;
  }
  const { baseDir } = resolveStackEnvPath(stackName);
  await withStackEnv({ stackName, reconcileDaemonRuntimeState: false, fn: async ({ env }) => {
    const serverComponent = env.HAPPIER_STACK_SERVER_COMPONENT ?? 'happier-server-light';
    if (serverComponent !== 'happier-server-light') {
      throw new Error('[stack home] Home commands support happier-server-light Stacks');
    }
    const sourceRuntimeLaunch = isDirectSourceRuntimeMode(env)
      ? resolveDirectSourceRuntimeLaunch({ repoDir: getRepoDir(rootDir, env),
        stackBaseDir: baseDir, component: 'server', serverComponent }).launch
      : await readSelectedSourceRuntimeRecord({ stackBaseDir: baseDir, component: 'server' });
    const launch = resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch, migrationsEnabled: false, env, stackBaseDir: baseDir });
    const serverEnv = { ...env };
    applyServerLightEnvDefaults({ baseEnv: env, serverEnv, baseDir });
    Object.assign(serverEnv, launch.env);
    applyRuntimeServerDatabaseEnv({ env: serverEnv, serverDir: launch.serverDir });
    // The running Home owns its migrations.
    serverEnv.HAPPIER_SQLITE_AUTO_MIGRATE = '0';
    serverEnv.RUN_MIGRATIONS = 'false';
    const child = spawn(launch.command, [...launch.args, ...serverArgs],
      { cwd: launch.serverDir, env: serverEnv, stdio: ['ignore', 'inherit', 'inherit'] });
    const [code, signal] = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (exitCode, exitSignal) => resolve([exitCode, exitSignal]));
    });
    process.exitCode = signal ? 1 : code ?? 1;
  } });
}
