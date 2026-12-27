import { checkDaemonStatePingAware } from '../daemon.mjs';
import { applyStackDaemonLifecycleScopeEnv } from '../utils/auth/stable_scope_id.mjs';
import { redactFailureDiagnostic } from '../utils/proc/proc.mjs';
import { listStackCliIdentities, resolveCliHomeDirForIdentity } from '../utils/stack/cli_identities.mjs';
import { readStackRuntimeDaemonDesiredState } from '../utils/stack/runtime_daemon_state.mjs';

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
    } else {
      skip(item.identity, item.reason);
    }
  }
  return running;
}

/** Restarts these named daemons, and says of each what became of it. */
export async function restartStackIdentityDaemons({
  stackName,
  identities = [],
  failures = [],
  env,
}, { startIdentityDaemonImpl }) {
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
  const outcomes = await Promise.all(identities.map(async (identity) => {
    try {
      const result = await startIdentityDaemonImpl(identity);
      if (result?.ok === false || result?.started === false) {
        return startRefusal(identity, result);
      }
      return { identity, kind: 'restored' };
    } catch (error) {
      return startRefusal(identity, error);
    }
  }));
  for (const item of outcomes) {
    let outcome;
    if (item.kind === 'restored') {
      started.push(item.identity);
      outcome = 'restored';
    } else {
      failures.push(item.failure);
      outcome = `refused (${item.failure.code ? `code=${item.failure.code} ` : ''}reason=${item.failure.reason})`;
      if (item.diagnostic && item.diagnostic !== item.failure.reason) outcome += `: ${item.diagnostic}`;
    }
    const line = `[stack] ${stackName}: identity daemon ${item.identity} ${outcome}`;
    if (outcome === 'restored') console.log(line);
    else console.warn(line);
  }
  return { started, failures };
}
