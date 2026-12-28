import { execFile } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import timers from 'node:timers/promises';
import { promisify } from 'node:util';
import { appendBoundedTail, redactFailureDiagnostic, runCaptureResult, spawnProc, killProcessTree } from '../proc/proc.mjs';
import { runDevTargetCommand } from './executor.mjs';
import { resolveDevTargetSshConfigFile } from './mutagen_runtime.mjs';
import { classifyDevTargetSshDiagnostic, resolveDevTargetSshDiagnostic, runDevTargetSshProcess } from './ssh_transport.mjs';
import { resolveRetryDelayMs } from './supervisor.mjs';
import { buildRemoteQaBrowserStopCommand, buildSshForwardArgs, buildSshWorkerArgs, posixQuote, resolveRemoteStackStatePaths, wrapRemoteScript } from './remote_commands.mjs';
import { observeSharedLoopback } from './forward_topology.mjs';
import { loadControlledRuntimeConfig } from './service_placement.mjs';
import { READY_MARKER, requestQaBrowserCdp, unavailableCdp, unusedPort, workerLoopbackOrigin } from './qa_browser.mjs';
import { QA_BROWSER_OWNER_STARTED_AT, requireSessionName, stopQaBrowsers } from './qa_browser_retirement.mjs';
import { normalizeStackRuntimeOwnerStartedAt } from '../stack/runtime_owner_incarnation.mjs';
import { readStackRuntimeStateFile } from '../stack/runtime_state.mjs';
import { resolveExplicitStackEnvFilePath, resolveStackEnvPath } from '../paths/paths.mjs';

const repoDir = fileURLToPath(new URL('../../../../../', import.meta.url));

/** The browser's own file and the script that starts and ends it, with everything these two load. */
async function listQaBrowserWorkerFiles() {
  const files = new Set(['./remote_execution_custody.sh', './qa_browser.mjs']
    .map(file => fileURLToPath(new URL(file, import.meta.url))));
  for (const file of files) {
    for (const [, path] of (await readFile(file, 'utf8')).matchAll(/(?:from '|import\(?'|new URL\('|BASH_SOURCE\[0\]%\/\*\}\/)([^'"]+\.(?:mjs|ts|sh))['"]/g)) {
      files.add(resolve(dirname(file), path));
    }
  }
  return [...files].map(file => relative(repoDir, file)).sort();
}

/** What receives it on the browser's computer. The folder is named after the content: written once per version, never changed. */
async function packQaBrowserWorker(target) {
  const files = await listQaBrowserWorkerFiles();
  const hash = createHash('sha256');
  for (const file of files) hash.update(file).update(await readFile(join(repoDir, file)));
  const folder = `${target.cliHomeDir.replace(/\/+$/, '')}/cache/qa-browser/${hash.digest('hex').slice(0, 16)}`;
  const { stdout } = await promisify(execFile)('tar', ['-cz', '-C', repoDir, ...files], { encoding: 'buffer', maxBuffer: Infinity });
  const to = posixQuote(folder);
  return { folder, input: stdout.toString('base64'),
    receive: `set -eo pipefail; if ! test -d ${to}; then mkdir -p ${to}.$$; base64 -d | tar -xz -C ${to}.$$; mv ${to}.$$ ${to}; fi` };
}

async function captureQaBrowserSsh(args, { env, capture, input: stdin }) {
  return await runDevTargetSshProcess({ command: 'ssh', args, env }, async input => {
    const result = await capture(input.command, input.args, { env: input.env, ...(stdin ? { input: stdin } : {}) });
    return { ...result, code: result.exitCode };
  });
}

// Home authentication adopts the canonical address advertised by the server.
// Preserve addresses, not just hostnames: temporary-port aliases stop working
// as soon as the authenticated Home descriptor replaces the entered address.
export function resolveQaBrowserUrl(url, extraUrls = [], stackInfo = null) {
  const explicitUrl = String(url ?? '').trim();
  url = explicitUrl || stackInfo?.urls?.uiUrl;
  if (!url) throw new Error('[dev-targets] browser start has no current UI endpoint; check stack info or provide --url');
  const page = new URL(url);
  if (!explicitUrl && stackInfo?.urls?.canonicalServerUrl) {
    page.searchParams.set('server', stackInfo.urls.canonicalServerUrl);
    page.searchParams.delete('serverUrl');
    url = page.href;
  }
  const urls = [page, ...extraUrls.map(value => new URL(value))];
  for (const key of ['server', 'serverUrl']) {
    const value = page.searchParams.get(key);
    if (value) urls.push(new URL(value));
  }
  for (const endpoint of urls) {
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
      throw new Error('[dev-targets] browser routes require HTTP(S) URLs without credentials');
    }
  }
  return url;
}

export async function stopStackQaBrowsers({ stackName, baseDir, sourceDir, env, ownerStartedAt }, { capture = runCaptureResult } = {}) {
  const local = await stopQaBrowsers({ stackName, envPath: resolveExplicitStackEnvFilePath(env), ownerStartedAt });
  if (env.HAPPIER_STACK_NO_DEV_TARGETS === '1') return { local, remote: [], warnings: [] };
  const loaded = await loadControlledRuntimeConfig({ stackName, sourceDir, initializeQaDaemonPlacement: false, env });
  // Browser placement is independent of service pins; a stopped Stack may
  // have browsers on any configured POSIX target and no runtime state at all.
  const targets = loaded.config.targets.filter(target => target.platform === 'posix');
  const results = await Promise.allSettled(targets.map(async target => {
    const sshConfig = resolveDevTargetSshConfigFile(target, { stackBaseDir: loaded.authority.producerStackBaseDir ?? baseDir, env });
    const { folder: repoDir, receive, input } = await packQaBrowserWorker(target);
    let result;
    try {
      result = await captureQaBrowserSsh(buildSshWorkerArgs(target, { tty: false,
        sshArgs: sshConfig ? ['-F', sshConfig] : [],
        remoteCommand: buildRemoteQaBrowserStopCommand({ ...target, repoDir }, { stackName, ownerStartedAt, receive }),
      }), { env, capture, input });
    } catch (error) {
      return { warning: { code: `browser_cleanup_unreachable:${target.name}`, target: target.name, retryable: true,
        error: redactFailureDiagnostic(error instanceof Error ? error.message : String(error), env) } };
    }
    // SSH transport loss cannot confirm disposable browser retirement, but it
    // must not prevent the reachable Stack resources from stopping.
    if (!result.ok && (result.exitCode === 255 || result.exitCode === 127 || result.exitCode == null)) {
      return { warning: { code: `browser_cleanup_unreachable:${target.name}`, target: target.name, retryable: true,
        error: redactFailureDiagnostic(result.err || result.error?.message || 'browser cleanup transport unavailable', env) } };
    }
    if (!result.ok) return { warning: { code: `browser_cleanup_incomplete:${target.name}`,
      target: target.name, retryable: true,
      error: redactFailureDiagnostic(result.err || String(result.exitCode), env) } };
    let observed;
    try { observed = JSON.parse(result.out.trim()); } catch { /* Missing confirmation is not retirement. */ }
    if (observed?.stackName !== stackName || !Array.isArray(observed.pids)
      || !observed.pids.every(pid => Number.isSafeInteger(pid) && pid > 1)) {
      return { warning: { code: `browser_cleanup_incomplete:${target.name}`,
        target: target.name, retryable: true, error: 'invalid browser cleanup confirmation' } };
    }
    return { target: target.name, ...observed };
  }));
  const settled = results.map((result, index) => result.status === 'fulfilled' ? result.value
    : { warning: { code: `browser_cleanup_incomplete:${targets[index].name}`, target: targets[index].name, retryable: true,
      error: redactFailureDiagnostic(result.reason instanceof Error ? result.reason.message : String(result.reason), env) } });
  return { local, remote: settled.filter(result => !result.warning),
    warnings: settled.filter(result => result.warning).map(result => result.warning) };
}

// Acquisition owns the only replacement. No consumer receives a failed handle,
// and the failed worker's cleanup settles before a new profile is allocated.
export async function runQaBrowserSession(input, boundaries = {}) {
  for (let attempt = 0; ; attempt++) {
    let admitted = false;
    try {
      await runQaBrowserAttempt({ ...input, onReady: value => {
        admitted = true;
        if (input.onReady) input.onReady(value);
        else process.stdout.write(`${JSON.stringify(value)}\n`);
      } }, boundaries);
      return;
    } catch (error) {
      if (admitted || attempt !== 0 || error.code !== 'qa-browser-cdp-unavailable') throw error;
      process.stderr.write('[dev-targets] retired unresponsive QA browser; acquiring its one replacement\n');
    }
  }
}

async function runQaBrowserAttempt({ target, stackName, stackBaseDir, sessionName, url, extraUrls = [], workerLoopbackUrl, trustCertPath, fakeAudio = false, gpu = false, extensionPath,
  env = process.env, onReady,
}, { signalSource = process, capture = runCaptureResult, spawnProcess = spawnProc,
  stopProcess = child => killProcessTree(child, 'SIGINT', { graceMs: 2_000 }),
  fetchImpl = fetch, WebSocketImpl = WebSocket,
} = {}) {
  requireSessionName(sessionName);
  if (!target || target.platform !== 'posix') throw new Error('[dev-targets] QA browser requires a selected remote POSIX host');
  const localStack = resolveStackEnvPath(stackName, env);
  const owner = await readStackRuntimeStateFile(join(localStack.baseDir, 'stack.runtime.json'));
  const ownerStartedAt = normalizeStackRuntimeOwnerStartedAt(owner?.startedAt);
  url = resolveQaBrowserUrl(url, extraUrls);
  const localOrigin = workerLoopbackOrigin(workerLoopbackUrl);
  if (localOrigin) {
    const page = new URL(url);
    const controllerUrls = [url, ...extraUrls, ...['server', 'serverUrl'].flatMap(key => page.searchParams.get(key) ? [page.searchParams.get(key)] : [])];
    if (controllerUrls.some(value => new URL(value).origin === localOrigin)) {
      throw new Error('[dev-targets] worker loopback listener must not replace a controller Home or Expo origin');
    }
  }
  let audioBytes;
  if (typeof fakeAudio === 'string') {
    try { audioBytes = await readFile(fakeAudio); }
    catch { throw new Error('[dev-targets] browser --fake-audio requires a readable WAV file'); }
  }
  let trustSpki = '';
  if (trustCertPath !== undefined) {
    try {
      const certificate = new X509Certificate(await readFile(trustCertPath));
      trustSpki = createHash('sha256').update(certificate.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
    } catch {
      throw new Error('[dev-targets] browser --trust-cert requires a readable certificate file');
    }
  }
  const sshConfigFile = resolveDevTargetSshConfigFile(target, { stackBaseDir, env });
  const sshArgs = sshConfigFile ? ['-F', sshConfigFile] : [];
  const sharedLoopback = await observeSharedLoopback({ target, sshArgs, env }, ({ args }) => captureQaBrowserSsh(args, { env, capture }));
  if (!sharedLoopback) {
    const probe = await captureQaBrowserSsh(buildSshWorkerArgs(target, { remoteCommand: 'true', tty: false,
      sshArgs }), { env, capture });
    if (!probe.ok) {
      const code = resolveDevTargetSshDiagnostic(probe);
      throw Object.assign(new Error(`[dev-targets] QA browser host ${target.name} is unavailable (${code}); controller-local browser fallback is disabled`), { code });
    }
  }
  const signalBus = new EventEmitter();
  const abort = new AbortController();
  const executionAbort = new AbortController();
  let worker;
  let closeRequested = false;
  let failure;
  const closeWorker = () => {
    if (!worker || closeRequested) return;
    closeRequested = true;
    // Keep custody's lifetime pipe open until the worker confirms cleanup by
    // exiting. Group cancellation would also kill agent-browser's close call.
    worker.stdin.write('close\n', error => {
      if (!error) return;
      failure ??= new Error(`[dev-targets] QA browser close request failed: ${error.message}`);
      executionAbort.abort();
    });
  };
  let cancelled = false;
  const signalListeners = new Map(['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => [signal, () => {
    cancelled = true; abort.abort(); closeWorker();
  }]));
  for (const [signal, listener] of signalListeners) signalSource.on(signal, listener);
  let tunnel;
  let readiness;
  let readyTask;
  let lifecycleFinished = false;
  let workerFinished = false;
  const paths = resolveRemoteStackStatePaths(target, { stackName, runtimeMode: 'controlled' });
  const workerEnv = { HAPPIER_STACK_STACK: stackName, HAPPIER_STACK_ENV_FILE: paths.stackEnvPath,
    HAPPIER_STACK_PROCESS_KIND: 'browser',
    ...(ownerStartedAt ? { [QA_BROWSER_OWNER_STARTED_AT]: ownerStartedAt } : {}),
    ...(extensionPath !== undefined ? { HAPPIER_STACK_QA_BROWSER_EXTENSION_PATH: extensionPath } : {}),
    ...(localOrigin ? { HAPPIER_STACK_QA_BROWSER_WORKER_LOOPBACK_URL: localOrigin } : {}) };
  const onLine = ({ line }) => {
    if (!line.startsWith(READY_MARKER)) { process.stderr.write(`${line}\n`); return; }
    if (readyTask) return;
    readyTask = (async () => {
      const ready = JSON.parse(line.slice(READY_MARKER.length));
      if (!Number.isInteger(ready.port) || ready.port < 1 || ready.port > 65535
        || !/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(ready.debuggerPath)) throw new Error('[dev-targets] malformed browser readiness');
      const localPort = sharedLoopback ? ready.port : await unusedPort();
      // This forward belongs to the lane browser, like its remote worker.
      // Inherited producer Stack markers must not make a Stack infra sweep
      // terminate an independently controlled QA browser session.
      const forwardArgs = sharedLoopback ? null : buildSshForwardArgs(target, {
        sshArgs,
        forwards: [{ direction: 'reverse-dynamic', listenHost: '127.0.0.1', listenPort: ready.proxyPort },
          { direction: 'local', listenPort: localPort, targetPort: ready.port }],
      });
      const forwardEnv = forwardArgs && { ...env, HAPPIER_STACK_STACK: stackName,
        HAPPIER_STACK_ENV_FILE: localStack.envPath,
        HAPPIER_STACK_PROCESS_KIND: 'browser', [QA_BROWSER_OWNER_STARTED_AT]: ownerStartedAt ?? undefined };
      const signal = abort.signal;
      let retryAttempt = 0;
      while (!workerFinished && !cancelled) {
        if (retryAttempt > 0) {
          try { await timers.setTimeout(resolveRetryDelayMs(retryAttempt), undefined, { signal }); }
          catch (error) { if (signal.aborted) break; throw error; }
        }
        if (workerFinished || cancelled) break;
        let diagnosticReason;
        let stderrTail = '';
        let phase = 'cdp-discovery';
        let forwardFailureRecord;
        const forward = forwardArgs && spawnProcess(`browser-forward:${sessionName}`, 'ssh', forwardArgs, forwardEnv,
          { silent: true, persistOutput: false, onLine: ({ stream, line }) => {
            if (stream !== 'stderr') return;
            diagnosticReason = classifyDevTargetSshDiagnostic(line) ?? diagnosticReason;
            stderrTail = appendBoundedTail(stderrTail, `[${new Date().toISOString()}] ${redactFailureDiagnostic(line, env)}\n`);
          } });
        tunnel = forward;
        const forwardFailure = result => {
          const code = resolveDevTargetSshDiagnostic({ ...result, diagnosticReason }) ?? 'ssh-connection-failed';
          if (!forwardFailureRecord) {
            forwardFailureRecord = { at: new Date().toISOString(), code, phase,
              exitCode: result?.code ?? null, signal: result?.signal ?? null, stderrTail: stderrTail.trim() };
            if (!workerFinished && !cancelled && !lifecycleFinished) {
              process.stderr.write(`[dev-targets] QA browser SSH forward failure: ${JSON.stringify(forwardFailureRecord)}\n`);
            }
          }
          return Object.assign(new Error(`[dev-targets] QA browser SSH forward exited (${result?.code ?? result?.signal}); unavailable: ${code}`),
            { code, forwardFailure: forwardFailureRecord });
        };
        const readinessAbort = new AbortController();
        const readinessSignal = AbortSignal.any([signal, readinessAbort.signal]);
        let readinessExit;
        // Match Playwright connectOverCDP's documented default connection window:
        // https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp
        // Bound the first probe, not the browser's later rendering lifetime.
        const firstProbeTimeout = readiness ? [] : [timers.setTimeout(30_000, undefined, { signal: readinessAbort.signal })
          .then(() => { throw unavailableCdp(); })];
        // HTTP can remain pending after its SSH stream disappears. Observe
        // transport completion throughout readiness, as during the live session.
        try {
          await Promise.race([
            (async () => {
              while (true) {
                readinessSignal.throwIfAborted();
                try {
                  const response = await fetchImpl(`http://127.0.0.1:${localPort}/json/version`, { signal: readinessSignal });
                  if (response.ok && (await response.json()).webSocketDebuggerUrl) break;
                } catch { /* Wait for the CDP listener before declaring readiness. */ }
                await timers.setTimeout(100, undefined, { signal: readinessSignal });
              }
              if (!readiness) {
                phase = 'cdp-attach';
                await requestQaBrowserCdp({ port: localPort, debuggerPath: ready.debuggerPath,
                  method: 'Browser.getVersion', signal: readinessSignal, WebSocketImpl });
              }
            })(),
            ...firstProbeTimeout,
            ...(forward ? [forward.completion.then(result => {
              readinessExit = result;
              throw forwardFailure(result);
            })] : []),
          ]);
        } catch (error) {
          if (workerFinished || cancelled) break;
          // Recovery can reach a still-held remote reverse listener before its
          // old SSH peer observes transport loss. Keep the established browser
          // lifetime and bindings while the same owner restores its forward.
          if (readiness && readinessExit && error.code !== 'ssh-authentication-failed') {
            process.stderr.write(`[dev-targets] QA browser SSH forward unavailable: ${error.code}; restoring its CDP and SOCKS listeners after retry wait\n`);
            retryAttempt++;
            continue;
          }
          if (!readiness && readinessExit && error.code !== 'ssh-authentication-failed') {
            throw Object.assign(unavailableCdp(), { cause: error });
          }
          throw error;
        } finally {
          readinessAbort.abort();
        }
        phase = 'ready';
        if (!readiness) {
          readiness = { stackName, sessionName, target: target.name, localFallback: false,
            cdpUrl: `ws://127.0.0.1:${localPort}${ready.debuggerPath}`, cdpHttpUrl: `http://127.0.0.1:${localPort}`,
            remotePid: ready.pid, profile: ready.profile,
            url };
          onReady(readiness);
        }
        if (!forward) return;
        retryAttempt = 0;
        // The worker/cancellation owns the lifetime. Do not wait for a live
        // forward to exit before finally can close it.
        const ended = await new Promise((resolve, reject) => {
          const onAbort = () => { signal.removeEventListener('abort', onAbort); resolve(null); };
          signal.addEventListener('abort', onAbort, { once: true });
          void forward.completion.then(result => {
            signal.removeEventListener('abort', onAbort); resolve(result);
          }, error => {
            signal.removeEventListener('abort', onAbort); reject(error);
          });
          if (signal.aborted) onAbort();
        });
        if (workerFinished || cancelled || lifecycleFinished) break;
        const error = forwardFailure(ended);
        if (error.code === 'ssh-authentication-failed') throw error;
        process.stderr.write(`[dev-targets] QA browser SSH forward unavailable: ${error.code}; restoring its CDP and SOCKS listeners after retry wait\n`);
        retryAttempt++;
      }
    })().catch(error => { if (!cancelled) failure = error; closeWorker(); });
  };
  try {
    const args = ['./apps/stack/scripts/utils/dev_targets/qa_browser.mjs', '--worker', sessionName, sharedLoopback ? 'direct' : 'remote'];
    if (trustSpki || fakeAudio || gpu) args.push(trustSpki);
    if (fakeAudio || gpu) args.push(fakeAudio ? (audioBytes ? 'file' : 'device') : '');
    if (gpu) args.push('gpu');
    if (cancelled) return;
    const { folder: toolingRepoDir, receive, input } = await packQaBrowserWorker(target);
    const sent = await captureQaBrowserSsh(buildSshWorkerArgs(target, { tty: false, sshArgs,
      remoteCommand: wrapRemoteScript(target, receive) }), { env, capture, input });
    if (!sent.ok) throw new Error(`[dev-targets] QA browser could not be sent to ${target.name}: ${sent.err || sent.exitCode}`);
    if (cancelled) return;
    const result = await runDevTargetCommand({ target, stackBaseDir, toolingRepoDir, commandArgs: ['node', ...args],
      environment: workerEnv, env, onLine, silent: true, controlStdin: true, signal: executionAbort.signal,
    }, { signalSource: signalBus,
      // Keep the remote executor real while sharing this owner's OS boundaries.
      runCaptureResult: ({ command, args, ...options }) => capture(command, args, options),
      spawnProcess: ({ label, command, args, env, tty, lifetimeStdin, onLine, silent }) => {
        worker = spawnProcess(label, command, args, env,
          { onLine, silent, ...(tty ? { stdio: 'inherit' } : lifetimeStdin
            // spawnProc already detaches this transport group. Its stdin
            // lifeline owns parent loss; foreground signal forwarding would
            // interrupt the graceful close request owned here.
            ? { stdio: ['pipe', 'pipe', 'pipe'] } : {}) });
        worker.stdin.on('error', error => {
          failure ??= new Error(`[dev-targets] QA browser control channel failed: ${error.message}`);
          executionAbort.abort();
        });
        if (cancelled || failure) closeWorker();
        else if (audioBytes) {
          // Reuse custody's lifetime control pipe: the controller path never
          // leaves this process, and the worker owns the copied WAV's cleanup.
          worker.stdin.write(`fake-audio:${audioBytes.toString('base64')}\n`, error => {
            if (!error) return;
            failure ??= new Error(`[dev-targets] QA browser audio transfer failed: ${error.message}`);
            executionAbort.abort();
          });
        }
        return worker;
      },
      stopProcess,
    });
    workerFinished = true;
    abort.abort();
    if (failure?.code === 'qa-browser-cdp-unavailable' && result.code !== 0) {
      throw new Error(`[dev-targets] QA browser retirement is unconfirmed (${result.code ?? result.signal}); replacement refused`);
    }
    if (failure) throw failure;
    if (result.code !== 0) throw new Error(`[dev-targets] remote QA browser worker failed (${result.code ?? result.signal})`);
    await readyTask;
    if (failure) throw failure;
    if (!cancelled) {
      const reason = readiness ? 'remote QA browser worker exited unexpectedly (0)' : 'QA browser exited before CDP readiness';
      throw Object.assign(new Error(`[dev-targets] ${reason} stack=${stackName} target=${target.name} session=${sessionName}; browser session ended; acquire a new browser`),
        { code: 'qa-browser-worker-exited', stackName, target: target.name, sessionName });
    }
  } finally {
    lifecycleFinished = true;
    abort.abort();
    for (const [signal, listener] of signalListeners) signalSource.off(signal, listener);
    if (tunnel) await stopProcess(tunnel);
  }
}
