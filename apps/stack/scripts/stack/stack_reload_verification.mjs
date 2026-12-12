import { parseArgs } from '../utils/cli/args.mjs';
import { projectStackReloadVerification } from './reload_verdict.mjs';

/**
 * Run one retained-runtime CLI command and return its JSON envelope of `kind`.
 * The wrapper selects the Stack's auth home and daemon host. The child process
 * is the boundary `run` stands for; null means the command printed no envelope.
 */
export async function runRetainedRuntimeCli({ rootDir, stackName, args, kind, run, input, runtimeMode, timeoutMs }) {
  const { join } = await import('node:path');
  const runCli = run ?? (await import('../utils/proc/proc.mjs')).runCaptureResult;
  // Bare `--runtime` selects the built runtime snapshot; a source stack runs its retained source bundle.
  const runtimeFlag = runtimeMode === 'source-snapshot' ? '--runtime=source' : '--runtime';
  // `input` is the child's stdin (e.g. `--secrets-json-stdin`), never argv.
  const result = await runCli(process.execPath, [join(rootDir, 'scripts/stack.mjs'),
    'happier', stackName, runtimeFlag, '--', ...args, '--json'], { cwd: rootDir, env: process.env, ...(input == null ? {} : { input }),
    ...(timeoutMs == null ? {} : { timeoutMs }) });
  let found = null;
  for (const line of result.out.split(/\r?\n/)) {
    try {
      const envelope = JSON.parse(line);
      if (envelope?.kind === kind) found = result.ok === true ? envelope : { ...envelope, ok: false };
    } catch { /* The CLI owner may print preparation diagnostics before its envelope. */ }
  }
  return found;
}

/** Publish only typed evidence from the retained CLI, without messages or child logs. */
async function readAgentProbeFailure(phase, envelope) {
  const error = envelope?.error;
  const code = error?.code;
  const launchErrorCode = error?.details?.launchError?.code ?? error?.launchError?.code;
  let failureCause;
  if (error?.failureCause !== undefined) {
    const { ActionExecuteFailureSchema } = await import('@happier-dev/protocol/actions');
    const parsed = ActionExecuteFailureSchema.shape.failureCause.safeParse(error.failureCause);
    if (parsed.success) failureCause = parsed.data;
  }
  return { status: 'failed', phase, code: typeof code === 'string' ? code : null,
    ...(typeof launchErrorCode === 'string' ? { launchErrorCode } : {}),
    ...(failureCause === undefined ? {} : { failureCause }) };
}

/**
 * Start one real Agent child through the daemon's Session host, runner and
 * attach (the same `session create` path QA uses), then stop and archive it
 * through the canonical Session owners. No prompt is sent, so no model turn runs.
 */
export async function probeStackAgentStart({ rootDir, stackName, runtimeMode, machineId, run, remainingMs }) {
  const cli = (args, kind) => runRetainedRuntimeCli({ rootDir, stackName, args, kind, run, runtimeMode, timeoutMs: remainingMs?.() });
  // The inventory owner composes Machine and connected-account readiness.
  const inventory = await cli(['actions', 'invoke', 'agents.backends.list', '--input-json',
    JSON.stringify({ machineId, sessionCreateOnly: true })], 'actions_invoke');
  if (inventory?.ok !== true) return readAgentProbeFailure('inventory', inventory);
  const items = inventory.data?.items;
  const target = items?.find(item => item.enabled === true && item.readiness === 'ready');
  if (!target) {
    const unavailable = !items || items.some(item => item.enabled === true
      && (item.readiness === undefined || item.readiness === 'unknown'));
    const code = unavailable ? 'machine_agent_inventory_unavailable' : 'agent_cli_not_ready';
    return readAgentProbeFailure('inventory', { error: { code } });
  }
  const created = await cli(['session', 'create', '--backend', target.targetKey,
    '--machine-id', machineId, '--title', 'Stack readiness probe'], 'session_create');
  const sessionId = created?.ok === true ? created.data?.session?.id : null;
  if (typeof sessionId !== 'string' || !sessionId) return readAgentProbeFailure('create', created);
  const stopped = await cli(['session', 'stop', sessionId], 'session_stop');
  if (stopped?.ok !== true) return readAgentProbeFailure('stop', stopped);
  const archived = await cli(['session', 'archive', sessionId], 'session_archive');
  if (archived?.ok !== true) return readAgentProbeFailure('archive', archived);
  return { status: 'ready' };
}

/** The reload record this start wrote (source-runtime/reload.json): fresh only when written after `startedAt`.
 * Its per-component captures name the revision each prepared component came from. */
export async function readThisReloadRecord({ stackBaseDir, startedAt }) {
  if (!stackBaseDir) return null;
  const { readFile, stat } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const path = join(stackBaseDir, 'source-runtime', 'reload.json');
  try {
    const [record, info] = await Promise.all([readFile(path, 'utf8').then(JSON.parse), stat(path)]);
    return { status: record?.status ?? null, fresh: info.mtimeMs >= startedAt, sourceCaptures: record?.sourceCaptures ?? {} };
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

/** Start retains lifecycle/wait authority; verification observes its settled result. */
export async function runVerifiedStackStart({ rootDir, stackName, scriptPath, args }) {
  if (args.includes('--json')) throw new Error('[stack] --verify cannot be combined with the --json dry run');
  const { kv } = parseArgs(args);
  const requireSharedUi = kv.get('--ui') === 'export' && Boolean(kv.get('--rev'));
  const startedAt = Date.now();
  let check = 'baseline';
  let beforeManagedCli = null;
  let start;
  try {
    const { readStackInfoSnapshot } = await import('./stack_info_snapshot.mjs');
    // A broken incumbent cannot provide a baseline; start remains the repair owner.
    const before = await readStackInfoSnapshot({ rootDir, stackName }).catch(() => null);
    beforeManagedCli = before?.runtime?.managedCli ?? null;
    check = 'start';
    const { runStackScriptWithStackEnv } = await import('./run_script_with_stack_env.mjs');
    start = await runStackScriptWithStackEnv({ rootDir, stackName, scriptPath, args, background: true });
    check = 'observation';
    const info = await readStackInfoSnapshot({ rootDir, stackName });
    if (start?.readiness === 'pending') {
      return { ...projectStackReloadVerification({ info, beforeManagedCli, start }), durationMs: Date.now() - startedAt };
    }
    return await verifyStartedStack({ rootDir, stackName, info, beforeManagedCli, start, startedAt, requireSharedUi });
  } catch (error) {
    // Never expose command output, auth envelopes or environment values in a verdict.
    return { ...projectStackReloadVerification({ beforeManagedCli, start, failure: { check, error } }), durationMs: Date.now() - startedAt };
  }
}

/** The started Stack's probes, in order, each settling the verdict at the first check that fails. They run inside the
 * start's own readiness budget: a probe that never answers (a UI that never sends its first API request, a CLI that
 * never prints its envelope) settles NOT_READY at its check instead of holding the verify, and a QA green check's lock,
 * forever (P03-QA-TRAIN-2). */
export async function verifyStartedStack({ rootDir, stackName, info, beforeManagedCli, start, startedAt, run, smokeWebBoot, requireSharedUi = false }) {
  let check = 'daemon_tree';
  const { resolveBackgroundReadyTimeoutMs } = await import('./run_script_with_stack_env.mjs');
  const budgetMs = resolveBackgroundReadyTimeoutMs(process.env);
  const budget = AbortSignal.timeout(budgetMs);
  const deadline = Date.now() + budgetMs;
  const remainingMs = () => Math.max(1, deadline - Date.now());
  try {
    if (info?.runtime?.borrowedExpo?.failure) {
      check = 'borrowed_ui';
      throw Object.assign(new Error('Borrowed Expo restart failed'), info.runtime.borrowedExpo.failure);
    }
    if (info?.runtime?.borrowedExpo?.status === 'restarting') {
      check = 'borrowed_ui';
      const { resolveBorrowedExpoRuntime } = await import('../runtime/shared/borrowed_expo.mjs');
      const borrowed = await resolveBorrowedExpoRuntime({ rootDir, producerStackName: info.runtime.borrowedExpo.producerStackName,
        waitForRestart: true, signal: budget });
      if (borrowed.failure) throw Object.assign(new Error('Borrowed Expo restart failed'), borrowed.failure);
      const { readStackInfoSnapshot } = await import('./stack_info_snapshot.mjs');
      info = await readStackInfoSnapshot({ rootDir, stackName });
    }
    // Overlap independent reload-record, validity-env, auth-status CLI, and key-login HTTP probes
    // while preserving exact daemon_tree -> auth -> sign_in check attribution and error precedence.
    const runtimeMode = info?.runtime?.mode;
    const serverUrl = String(info?.urls?.canonicalServerUrl ?? info?.urls?.internalServerUrl ?? '').replace(/\/+$/, '');
    const [reloadResult, validityResult, statusResult, signInResult] = await Promise.allSettled([
      readThisReloadRecord({ stackBaseDir: info?.baseDir, startedAt }),
      info?.envPath
        ? import('../utils/env/read.mjs').then(async ({ readEnvObjectFromFile }) => (await readEnvObjectFromFile(info.envPath))?.HAPPIER_STACK_QA_TRAIN === '1')
        : Promise.resolve(false),
      runRetainedRuntimeCli({ rootDir, stackName, args: ['auth', 'status'], kind: 'auth_status', runtimeMode, run, timeoutMs: remainingMs() }),
      serverUrl
        ? import('./qa_bed.mjs').then(({ probeKeyLogin }) => probeKeyLogin(serverUrl))
        : Promise.resolve({ status: null }),
    ]);
    if (reloadResult.status === 'rejected') throw reloadResult.reason;
    if (validityResult.status === 'rejected') throw validityResult.reason;
    const reload = reloadResult.value;
    const enforceValidity = validityResult.value;
    check = 'auth';
    if (statusResult.status === 'rejected') throw statusResult.reason;
    // Keep the envelope private: only the owner's authenticated boolean is exposed.
    const status = statusResult.value;
    const auth = { authenticated: status?.ok === true && status.data?.authenticated === true };
    check = 'sign_in';
    if (signInResult.status === 'rejected') throw signInResult.reason;
    const signIn = signInResult.value;
    // Spawn the probe Agent only on an otherwise ready, signed-in runtime.
    const verdict = projectStackReloadVerification({ info, beforeManagedCli, start, auth, reload, signIn, enforceValidity, requireSharedUi });
    if (verdict.status === 'NOT_READY' && verdict.check !== 'agent') {
      return { ...verdict, durationMs: Date.now() - startedAt };
    }
    check = 'agent';
    const agent = await probeStackAgentStart({ rootDir, stackName, runtimeMode, machineId: status.data?.machineId, run, remainingMs });
    // Resolve all non-render failures before acquiring a managed browser.
    const agentVerdict = projectStackReloadVerification({ info, beforeManagedCli, start, auth, agent, reload, signIn, enforceValidity, requireSharedUi });
    if (agentVerdict.status === 'NOT_READY' && agentVerdict.check !== 'render') {
      return { ...agentVerdict, durationMs: Date.now() - startedAt };
    }
    let render;
    if (info.urls?.uiUrl) {
      check = 'render';
      const smoke = smokeWebBoot ?? (await import('../runtime/launch/smokeSourceRuntimeReload.mjs')).smokeSourceWebBoot;
      const cancellation = new AbortController();
      const cancel = () => cancellation.abort(new Error('[reload] verification interrupted'));
      process.once('SIGINT', cancel);
      process.once('SIGTERM', cancel);
      try {
        const api = await smoke({ repoDir: info.repo?.dir, stackName, url: info.urls.uiUrl, signal: AbortSignal.any([cancellation.signal, budget]), observeApiOrigin: enforceValidity });
        render = { status: 'ready', processStartedAt: info.runtime.borrowedExpo?.runtimeStartedAt ?? info.runtime.startedAt, ...api };
      } catch (error) {
        if (!budget.aborted || cancellation.signal.aborted) throw error;
        render = { status: 'timed_out' };
      } finally {
        process.removeListener('SIGINT', cancel);
        process.removeListener('SIGTERM', cancel);
      }
    }
    return { ...projectStackReloadVerification({ info, beforeManagedCli, start, auth, agent, render, reload, signIn, enforceValidity, requireSharedUi }),
      durationMs: Date.now() - startedAt };
  } catch (error) {
    // Never expose command output, auth envelopes or environment values in a verdict.
    return { ...projectStackReloadVerification({ beforeManagedCli, start, failure: { check, error } }), durationMs: Date.now() - startedAt };
  }
}
