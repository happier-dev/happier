import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { access, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import timers from 'node:timers/promises';
import { appendBoundedTail, redactFailureDiagnostic, runCaptureResult, spawnProc, killProcessTree } from '../proc/proc.mjs';
import { runHostAdmittedTask } from '../proc/admission_client.mjs';
import { QA_BROWSER_ADMISSION_CLASS } from './command_resources.mjs';
import { runDevTargetCommand } from './executor.mjs';
import { resolveDevTargetSshConfigFile } from './mutagen_runtime.mjs';
import { classifyDevTargetSshDiagnostic, resolveDevTargetSshDiagnostic, runDevTargetSshProcess } from './ssh_transport.mjs';
import { resolveRetryDelayMs } from './supervisor.mjs';
import { buildRemoteQaBrowserStopCommand, buildSshForwardArgs, buildSshWorkerArgs, resolveRemoteStackStatePaths } from './remote_commands.mjs';
import { observeSharedLoopback } from './forward_topology.mjs';
import { loadControlledRuntimeConfig } from './service_placement.mjs';
import { getHappierTempRoot } from '../../../../../packages/cli-common/tempDirOwnership.mjs';
import { allocateRegisteredScratch, reclaimScratchBeforeAllocation, removeRegisteredScratch } from './registered_scratch.mjs';
import { QA_BROWSER_OWNER_STARTED_AT, requireSessionName, stopQaBrowsers } from './qa_browser_retirement.mjs';
import { normalizeStackRuntimeOwnerStartedAt } from '../stack/runtime_owner_incarnation.mjs';
import { readStackRuntimeStateFile } from '../stack/runtime_state.mjs';
export { stopQaBrowsers } from './qa_browser_retirement.mjs';
export { runQaBrowserSignin } from './qa_browser_signin.mjs';
import { resolveExplicitStackEnvFilePath, resolveStackEnvPath } from '../paths/paths.mjs';

const READY_MARKER = 'HSTACK_QA_BROWSER=';
// Chromium's PointerType::kPointerFineType=4 and HoverType::kHoverHoverType=2:
// third_party/blink/public/mojom/webpreferences/web_preferences.mojom.
const DESKTOP_BLINK_SETTINGS = '--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2';

async function captureQaBrowserSsh(args, { env, capture }) {
  return await runDevTargetSshProcess({ command: 'ssh', args, env }, async input => {
    const result = await capture(input.command, input.args, { env: input.env });
    return { ...result, code: result.exitCode };
  });
}

async function readQaBrowserEndpoint(profile) {
  const [portText, debuggerPath] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split('\n');
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !debuggerPath?.startsWith('/devtools/browser/')) {
    throw new Error('[dev-targets] browser did not expose a valid loopback CDP endpoint');
  }
  return { port, debuggerPath };
}

function unavailableCdp() {
  return Object.assign(new Error('[dev-targets] QA browser did not answer CDP during acquisition'), { code: 'qa-browser-cdp-unavailable' });
}

async function requestQaBrowserCdp({ port, debuggerPath, method, signal, WebSocketImpl = WebSocket }) {
  const socket = new WebSocketImpl(`ws://127.0.0.1:${port}${debuggerPath}`);
  let abort;
  try {
    return await new Promise((resolveResult, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) return abort();
      socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 1, method })), { once: true });
      socket.addEventListener('error', () => reject(unavailableCdp()), { once: true });
      socket.addEventListener('close', () => reject(unavailableCdp()), { once: true });
      socket.addEventListener('message', event => {
        try {
          const response = JSON.parse(event.data);
          if (response.id !== 1) return;
          if (response.error || !response.result) throw unavailableCdp();
          resolveResult(response.result);
        } catch { reject(unavailableCdp()); }
      });
    });
  } finally {
    signal.removeEventListener('abort', abort);
    socket.close();
  }
}

async function readQaBrowserExecutable(profile, signal) {
  const endpoint = await readQaBrowserEndpoint(profile);
  const result = await requestQaBrowserCdp({ ...endpoint, method: 'Browser.getBrowserCommandLine', signal });
  const executable = result.arguments?.[0];
  if (typeof executable !== 'string' || !isAbsolute(executable)) {
    throw new Error('[dev-targets] browser did not report its executable through CDP');
  }
  return executable;
}

async function cleanupQaBrowserProfile({ session, profile, env = process.env }, { capture = runCaptureResult } = {}) {
  const profilePath = resolve(profile);
  const parent = dirname(profilePath);
  const registered = parent === getHappierTempRoot();
  if ((!registered && parent !== resolve(tmpdir())) || !/^hstack-qa-browser-[a-zA-Z0-9]+$/.test(basename(profilePath))) {
    throw new Error('[dev-targets] browser cleanup requires its named temporary QA profile');
  }
  if (session) {
    requireSessionName(session);
    const result = await capture('agent-browser', ['--session', session, 'close'], {
      env: { ...env, AGENT_BROWSER_SESSION: session, AGENT_BROWSER_RESTORE_SAVE: 'never' },
    });
    if (!result.ok) throw new Error(`[dev-targets] QA browser cleanup failed; profile retained at ${profilePath}: ${result.err || result.exitCode}`);
  }
  removeRegisteredScratch(profilePath);
}


async function unusedPort() {
  return (await unusedPorts(1))[0];
}

async function unusedPorts(count) {
  const listeners = [];
  try {
    for (let index = 0; index < count; index++) {
      const listener = net.createServer();
      await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve); });
      listeners.push(listener);
    }
    return listeners.map(listener => listener.address().port);
  } finally {
    await Promise.all(listeners.map(listener => new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))));
  }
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

function workerLoopbackOrigin(value) {
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)
    || !url.port || url.username || url.password) {
    throw new Error('[dev-targets] browser --worker-loopback-url requires an explicit HTTP loopback listener port without credentials');
  }
  return url.origin;
}

export async function runQaBrowserWorker({ sessionName, proxy = false, trustSpki = '', fakeAudio = '', gpu = false,
  workerLoopbackUrl, input = process.stdin, env = process.env,
  writeReady = value => process.stdout.write(`${READY_MARKER}${JSON.stringify(value)}\n`),
}, { capture = runCaptureResult, signalSource = process, admit } = {}) {
  requireSessionName(sessionName);
  const localOrigin = workerLoopbackOrigin(workerLoopbackUrl ?? env.HAPPIER_STACK_QA_BROWSER_WORKER_LOOPBACK_URL);
  const extensionPath = env.HAPPIER_STACK_QA_BROWSER_EXTENSION_PATH;
  if (extensionPath !== undefined) {
    if (!isAbsolute(extensionPath)) throw new Error('[dev-targets] browser --extension requires an absolute worker directory');
    try { await access(join(extensionPath, 'manifest.json')); }
    catch { throw new Error('[dev-targets] browser --extension requires an unpacked extension with manifest.json on the worker'); }
  }
  let resolveClosed;
  const closed = new Promise(resolve => { resolveClosed = resolve; });
  // agent-browser detaches Chromium; signal listeners and an unresolved Promise
  // alone do not keep Node alive. This timer only holds the worker event loop;
  // it is neither a browser timeout nor a polling policy.
  const lifetime = setInterval(() => {}, 2_147_483_647);
  const lifetimeAbort = new AbortController();
  const close = reason => { resolveClosed(); lifetimeAbort.abort(new Error(reason)); };
  const controlEnded = () => close('control-eof');
  let resolveAudio;
  const audio = fakeAudio === 'file' ? new Promise(resolve => { resolveAudio = resolve; }) : null;
  const control = createInterface({ input });
  // Managed custody forwards this control pipe. Its EOF means the owner is
  // gone; ordinary payload stdin can still be closed from the outset.
  if (env.HAPPIER_REMOTE_EXEC_CONTROL_STDIN === '1') input.once('end', controlEnded);
  control.on('line', line => {
    if (line === 'close') close('controller-close');
    else if (resolveAudio && line.startsWith('fake-audio:')) resolveAudio(Buffer.from(line.slice('fake-audio:'.length), 'base64'));
  });
  const stops = new Map(['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => [signal, () => close(signal)]));
  for (const [signal, stop] of stops) signalSource.on(signal, stop);
  try {
    const open = browserEnv => runOwnedQaBrowser({ sessionName, proxy, trustSpki, fakeAudio, gpu, localOrigin, extensionPath,
      env: browserEnv, audio, closed, signal: lifetimeAbort.signal, writeReady, capture });
    if (!admit) return await open(env);

    // Loss of the controller must leave the queue immediately. Once granted,
    // use the same control signal to close Chromium under the live reservation.
    const queued = new AbortController();
    const cancelQueue = () => {
      const reason = lifetimeAbort.signal.reason;
      console.error(`[dev-targets] QA browser admission cancelled session=${sessionName} pid=${process.pid} reason=${reason.message}`);
      queued.abort(reason);
    };
    lifetimeAbort.signal.addEventListener('abort', cancelQueue, { once: true });
    try {
      await admit({ className: QA_BROWSER_ADMISSION_CLASS, env, signal: queued.signal, handleProcessSignals: false },
        async admittedEnv => {
          lifetimeAbort.signal.removeEventListener('abort', cancelQueue);
          if (!lifetimeAbort.signal.aborted) await open(admittedEnv);
          return 0;
        });
    } catch (error) {
      if (!queued.signal.aborted || (error !== queued.signal.reason && error?.cause !== queued.signal.reason)) throw error;
    } finally {
      lifetimeAbort.signal.removeEventListener('abort', cancelQueue);
    }
  } finally {
    clearInterval(lifetime);
    control.close();
    input.off('end', controlEnded);
    input.pause();
    for (const [signal, stop] of stops) signalSource.off(signal, stop);
  }
}

async function runOwnedQaBrowser({ sessionName, proxy, trustSpki, fakeAudio, gpu, localOrigin, extensionPath,
  env, audio, closed, signal, writeReady, capture }) {
  const headedArgs = gpu || extensionPath ? ['--headed'] : [];
  await reclaimScratchBeforeAllocation(tmpdir());
  const profile = allocateRegisteredScratch('hstack-qa-browser');
  // Keep the IPC identity bounded independently of the human-readable lane
  // name. agent-browser uses it in sun_path (103 usable bytes on macOS).
  // The per-worker nonce keeps concurrent acquisitions of one lane separate.
  const session = `hstack-${createHash('sha256').update(`${sessionName}-${randomUUID()}`).digest('hex').slice(0, 24)}`;
  const discoverySession = `hstack-discovery-${randomUUID()}`;
  const browserEnv = { ...env, AGENT_BROWSER_SESSION: session, AGENT_BROWSER_RESTORE_SAVE: 'never',
    HAPPIER_QA_BROWSER_PROFILE: profile,
    // Chromium's singleton socket is rooted in TMPDIR, independently of its
    // profile. Remote command scratch paths can exceed AF_UNIX's path limit.
    // Keep the owned profile/custody in place and use POSIX's short temp root
    // only for Chromium/agent-browser's own temporary IPC files.
    ...(process.platform === 'win32' ? {} : { TMPDIR: '/tmp' }),
    AGENT_BROWSER_IDLE_TIMEOUT_MS: '0' };
  let openedSession = null;
  let failure;
  try {
    const audioPath = audio ? join(profile, 'fake-audio.wav') : null;
    if (audio) {
      const wav = await Promise.race([audio, closed.then(() => null)]);
      if (wav === null || signal.aborted) return;
      await writeFile(audioPath, wav, { mode: 0o600 });
      if (signal.aborted) return;
    }
    const proxyPort = proxy ? await unusedPort() : null;
    // OpenSSH's reverse SOCKS route resolves destinations on the controller,
    // where the canonical Stack/Expo ingress already lives. Chromium must also
    // proxy loopback addresses; its default bypass would reach the worker instead.
    // A colocated daemon's explicitly observed peer listener is worker-local.
    // Bypass only that exact origin, retaining controller custody for Home/Expo.
    const launchArgs = ['--remote-debugging-port=0', '--no-sandbox',
      ...(gpu ? ['--disable-software-rasterizer'] : []),
      ...(trustSpki ? [`--ignore-certificate-errors-spki-list=${trustSpki}`] : []), ...(proxy ? [
      `--proxy-server=socks5://127.0.0.1:${proxyPort}`, `--proxy-bypass-list=<-loopback>${localOrigin ? `;${localOrigin}` : ''}`,
    ] : [])];
    if (signal.aborted) return;
    openedSession = discoverySession; // A failed open can still have created its own daemon.
    // agent-browser 0.34's --args parser splits commas even inside a switch.
    // Let its canonical detector select Chromium, observe that executable via
    // public CDP, then append the intact Blink switch at the executable boundary.
    // v0.34 acknowledges close before its daemon exits. A separate discovery
    // session keeps that daemon's later teardown away from the serving session.
    // Both launches stay in this worker's owned profile and cleanup lifecycle.
    const discoveryEnv = { ...browserEnv, AGENT_BROWSER_SESSION: discoverySession };
    const discovery = await capture('agent-browser', ['--session', discoverySession, '--profile', profile, ...headedArgs,
      '--args', [...launchArgs, '--enable-automation'].join(','), 'open', 'about:blank'], { env: discoveryEnv });
    if (!discovery.ok) throw new Error(`[dev-targets] QA browser launch failed: ${discovery.err || discovery.error?.message || discovery.exitCode}`);
    if (signal.aborted) return;
    let executable;
    try { executable = await readQaBrowserExecutable(profile, signal); }
    catch (error) { if (signal.aborted) return; throw error; }
    const discoveryClose = await capture('agent-browser', ['--session', discoverySession, 'close'], { env: discoveryEnv });
    if (!discoveryClose.ok) throw new Error(`[dev-targets] QA browser executable discovery cleanup failed: ${discoveryClose.err || discoveryClose.exitCode}`);
    openedSession = null;
    if (signal.aborted) return;
    const wrapper = join(profile, 'chromium-desktop');
    const quote = value => `'${value.replace(/'/g, `'"'"'`)}'`;
    // Keep file paths (including commas) out of agent-browser's --args parser.
    // Fake devices do not auto-grant microphone permission.
    const executableArgs = [DESKTOP_BLINK_SETTINGS,
      ...(['device', 'file'].includes(fakeAudio) ? ['--use-fake-device-for-media-stream'] : []),
      ...(audioPath ? [`--use-file-for-fake-audio-capture=${audioPath}`] : []),
    ];
    await writeFile(wrapper, `#!/bin/sh\nexec ${quote(executable)} "$@" ${executableArgs.map(quote).join(' ')}\n`, { mode: 0o700 });
    if (signal.aborted) return;
    openedSession = session;
    const launch = await capture('agent-browser', ['--session', session, '--profile', profile, ...headedArgs,
      ...(extensionPath ? ['--extension', extensionPath] : []),
      '--executable-path', wrapper, '--args', launchArgs.join(','), 'open', 'about:blank'], { env: browserEnv });
    if (!launch.ok) throw new Error(`[dev-targets] QA browser launch failed: ${launch.err || launch.error?.message || launch.exitCode}`);
    if (signal.aborted) return;
    const { port, debuggerPath } = await readQaBrowserEndpoint(profile);
    if (signal.aborted) return;
    writeReady({ port, debuggerPath, profile, session, pid: process.pid, proxyPort });
    await closed;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      await cleanupQaBrowserProfile({ session: openedSession, profile, env: browserEnv }, { capture });
    } catch (error) {
      if (!failure) throw error;
      // Preserve the originating launch/readiness error and retain the cleanup
      // diagnostic without replacing what the caller needs to act on.
      if (failure instanceof Error) failure.cause ??= error;
    }
  }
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
    let result;
    try {
      result = await captureQaBrowserSsh(buildSshWorkerArgs(target, { tty: false,
        sshArgs: sshConfig ? ['-F', sshConfig] : [],
        remoteCommand: buildRemoteQaBrowserStopCommand(target, { stackName, ownerStartedAt }),
      }), { env, capture });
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
        // Bound the admission probe, not the browser's later rendering lifetime.
        const admissionTimeout = readiness ? [] : [timers.setTimeout(30_000, undefined, { signal: readinessAbort.signal })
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
            ...admissionTimeout,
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
    // Remote SSH workers do not inherit the controller's NODE_OPTIONS.
    // Select the same authored Stack runtime before linking the worker graph.
    const args = ['--import=./apps/stack/bin/localSourceRuntimeBootstrap.mjs',
      './apps/stack/scripts/utils/dev_targets/qa_browser.mjs', '--worker', sessionName, sharedLoopback ? 'direct' : 'remote'];
    if (trustSpki || fakeAudio || gpu) args.push(trustSpki);
    if (fakeAudio || gpu) args.push(fakeAudio ? (audioBytes ? 'file' : 'device') : '');
    if (gpu) args.push('gpu');
    if (cancelled) return;
    const result = await runDevTargetCommand({ target, stackBaseDir, commandArgs: ['node', ...args],
      environment: workerEnv, env, onLine, silent: true, controlStdin: true, signal: executionAbort.signal, workspacePreparation: 'skip', dependencyAdmission: 'skip', provenance: 'skip',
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

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--worker') {
  await runQaBrowserWorker({ sessionName: process.argv[3], proxy: process.argv[4] === 'remote', trustSpki: process.argv[5], fakeAudio: process.argv[6], gpu: process.argv[7] === 'gpu' },
    { admit: runHostAdmittedTask });
}
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--cleanup') {
  requireSessionName(process.argv[3]);
  await cleanupQaBrowserProfile({ session: process.argv[3], profile: process.argv[4] });
}
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--stop-stack') {
  process.stdout.write(JSON.stringify(await stopQaBrowsers({ stackName: process.argv[3], envPath: process.argv[4] })) + '\n');
}
