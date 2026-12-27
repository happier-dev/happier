import { dirname, join } from 'node:path';
import { readJsonIfExists, writeJsonAtomic } from '../utils/fs/json.mjs';
import { checkDaemonStatePingAware } from '../daemon.mjs';
import { applyStackDaemonLifecycleScopeEnv } from '../utils/auth/stable_scope_id.mjs';
import { getRootDir } from '../utils/paths/paths.mjs';
import { redactFailureDiagnostic } from '../utils/proc/proc.mjs';
import { listStackCliIdentities, resolveCliHomeDirForIdentity } from '../utils/stack/cli_identities.mjs';
import { readStackRuntimeDaemonDesiredState } from '../utils/stack/runtime_daemon_state.mjs';

/** A daemon only the previous reload started, that ran no work since: nobody uses it. */
const UNUSED_SINCE_RELOAD = 'unused_since_reload';
/** A shared checkout reloads every few minutes, so one unused stretch between two reloads says
 * nothing. A test computer without work for this long belongs to somebody who has left. */
const UNUSED_STOP_MS = 6 * 60 * 60 * 1000;

function typedReason(value, fallback = 'daemon_start_failed') {
  const candidate = String(value ?? '').trim();
  return /^[a-zA-Z][a-zA-Z0-9_:-]{1,80}$/.test(candidate) ? candidate : fallback;
}

export async function readRunningStackIdentityDaemons({
  runtimeState,
  cliHomeDir,
  stackName,
  serverUrl,
  env,
  skipped = [],
  failures = [],
} = {}, {
  checkDaemonStateImpl = checkDaemonStatePingAware,
  shouldRefresh,
} = {}) {
  const identities = (await listStackCliIdentities({ cliHomeDir, runtimeState }))
    .filter((identity) => identity !== 'default');
  const running = [];
  const skip = (identity, reason) => {
    skipped.push({ identity, reason });
    console.warn(`[stack] ${stackName}: identity daemon ${identity} skipped (reason=${reason})`);
  };
  const outcomes = await Promise.all(identities.map(async (identity) => {
    if (readStackRuntimeDaemonDesiredState(runtimeState, { cliIdentity: identity }) !== 'running') {
      return { identity, kind: 'skip', reason: 'owner_stopped' };
    }
    try {
      const observation = await checkDaemonStateImpl(resolveCliHomeDirForIdentity({ cliHomeDir, identity }), {
        stackName,
        serverUrl,
        env: applyStackDaemonLifecycleScopeEnv({
          env: { ...env, HAPPIER_STACK_CLI_IDENTITY: identity }, stackName, cliIdentity: identity,
        }),
      });
      if (observation?.status === 'unreachable') {
        return { identity, kind: 'refused', reason: typedReason(observation.reason, 'unreachable') };
      }
      if (observation?.status === 'running') {
        if (shouldRefresh && !await shouldRefresh(observation)) return null;
        if (observation.startupSource === 'self-restart' && observation.workObserved === false) {
          return { identity, kind: 'skip', reason: UNUSED_SINCE_RELOAD };
        }
        return { identity, kind: 'running' };
      }
      // A stale PID or an absent daemon does not establish a participant to refresh.
      return { identity, kind: 'skip', reason: typedReason(observation?.status ?? 'not_running') };
    } catch (error) {
      return { identity, kind: 'refused', reason: typedReason(error?.code ?? error?.reason, 'unreachable') };
    }
  }));
  for (const item of outcomes) {
    if (!item) continue;
    if (item.kind === 'running') {
      running.push(item.identity);
    } else if (item.kind === 'refused') {
      failures.push({ identity: item.identity, reason: item.reason });
      console.warn(`[stack] ${stackName}: identity daemon ${item.identity} refused (reason=${item.reason})`);
    } else if (item.reason === UNUSED_SINCE_RELOAD) {
      skipped.push({ identity: item.identity, reason: item.reason });
    } else {
      skip(item.identity, item.reason);
    }
  }
  return running;
}

export async function restartStackIdentityDaemons({
  rootDir = dirname(getRootDir(import.meta.url)),
  stackName,
  identities = [],
  skipped = [],
  failures = [],
  stackBaseDir,
  env,
} = {}, {
  startIdentityDaemonImpl = async (identity) => {
    const { runStackDaemonCommand } = await import('./stack_daemon_command.mjs');
    return await runStackDaemonCommand({
      rootDir,
      stackName,
      argv: [
        'restart',
        '--if-source-stale',
        ...(String(env?.HAPPIER_STACK_RUNTIME_MODE ?? '').trim() === 'source' ? ['--runtime=source'] : []),
        `--identity=${identity}`,
      ],
      json: true,
      emitResult: false,
      env,
    });
  },
  // The ordinary stop records the daemon as stopped, so later reloads leave it off until someone starts it.
  stopIdentityDaemonImpl = async (identity) => {
    const { runStackDaemonCommand } = await import('./stack_daemon_command.mjs');
    return await runStackDaemonCommand({
      rootDir, stackName, argv: ['stop', `--identity=${identity}`], json: true, emitResult: false, env,
    });
  },
  now = Date.now,
} = {}) {
  const recordPath = stackBaseDir ? join(stackBaseDir, 'source-runtime/reload.json') : null;
  const known = (recordPath && await readJsonIfExists(recordPath).catch(() => null))?.identityRestore?.unusedSince ?? {};
  const unusedSince = {};
  for (const item of skipped.filter(({ reason }) => reason === UNUSED_SINCE_RELOAD)) {
    unusedSince[item.identity] = known[item.identity] ?? now();
    if (now() - unusedSince[item.identity] >= UNUSED_STOP_MS) continue;
    skipped.splice(skipped.indexOf(item), 1);
    identities = [...identities, item.identity];
  }
  const started = [];
  const refusal = (identity, value) => ({
    identity,
    ...(value?.code ? { code: typedReason(value.code) } : {}),
    reason: typedReason(value?.reason ?? value?.error ?? value?.code),
  });
  const startRefusal = (identity, value) => {
    const failure = refusal(identity, value);
    const diagnostic = redactFailureDiagnostic(value?.reason ?? value?.message, env).replace(/\s*[\r\n]+\s*/g, ' ');
    return { kind: 'refused', identity, failure, diagnostic };
  };
  const stops = skipped.filter(item => item.reason === UNUSED_SINCE_RELOAD).map(async ({ identity }) => {
    try {
      const result = await stopIdentityDaemonImpl(identity);
      return result?.ok === false ? { identity, kind: 'refused', failure: refusal(identity, result) } : { identity, kind: 'stopped' };
    } catch (error) {
      return { identity, kind: 'refused', failure: refusal(identity, error) };
    }
  });
  const outcomes = await Promise.all([...stops, ...identities.map(async (identity) => {
    try {
      const result = await startIdentityDaemonImpl(identity);
      if (result?.ok === false || result?.started === false) {
        if (result?.reason === 'daemon-stopped-by-owner' || result?.reason === 'already_selected') {
          return { identity, kind: 'skipped', reason: result.reason };
        }
        return startRefusal(identity, result);
      }
      return { identity, kind: 'restored' };
    } catch (error) {
      return startRefusal(identity, error);
    }
  })]);
  for (const item of outcomes) {
    let outcome;
    if (item.kind === 'restored') {
      started.push(item.identity);
      outcome = 'restored';
    } else if (item.kind === 'stopped') {
      outcome = 'stopped: nobody used it for six hours (start it again when needed)';
    } else if (item.kind === 'skipped') {
      skipped.push({ identity: item.identity, reason: item.reason });
      outcome = `skipped (reason=${item.reason})`;
    } else {
      failures.push(item.failure);
      outcome = `refused (${item.failure.code ? `code=${item.failure.code} ` : ''}reason=${item.failure.reason})`;
      if (item.diagnostic && item.diagnostic !== item.failure.reason) outcome += `: ${item.diagnostic}`;
    }
    const line = `[stack] ${stackName}: identity daemon ${item.identity} ${outcome}`;
    if (outcome === 'restored') console.log(line);
    else console.warn(line);
  }
  const result = { started, failures };
  // Diagnostics extend the existing reload record, never its readiness decision.
  if (recordPath && (identities.length || skipped.length || failures.length)) {
    try {
      const previous = await readJsonIfExists(recordPath);
      await writeJsonAtomic(recordPath, { ...previous, identityRestore: { ...result, skipped, unusedSince } });
    } catch (error) {
      console.warn(`[stack] ${stackName}: identity restore status publication failed (code=${typedReason(error?.code)})`);
    }
  }
  return result;
}
