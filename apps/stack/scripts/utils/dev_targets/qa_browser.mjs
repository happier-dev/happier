// The browser's half on its computer. The session (qa_browser_session.mjs) sends this file with what it
// imports, so it must not import an installed package or the rest of the Stack.
import { createHash, randomUUID } from 'node:crypto';
import { access, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { runCaptureResult } from '../proc/proc.mjs';
import { getHappierTempRoot } from '../../../../../packages/cli-common/tempDirOwnership.mjs';
import { allocateRegisteredScratch, reclaimScratchBeforeAllocation, removeRegisteredScratch } from './registered_scratch.mjs';
import { requireSessionName, stopQaBrowsers } from './qa_browser_retirement.mjs';

export const READY_MARKER = 'HSTACK_QA_BROWSER=';
// Chromium's PointerType::kPointerFineType=4 and HoverType::kHoverHoverType=2:
// third_party/blink/public/mojom/webpreferences/web_preferences.mojom.
const DESKTOP_BLINK_SETTINGS = '--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2';

async function readQaBrowserEndpoint(profile) {
  const [portText, debuggerPath] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split('\n');
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !debuggerPath?.startsWith('/devtools/browser/')) {
    throw new Error('[dev-targets] browser did not expose a valid loopback CDP endpoint');
  }
  return { port, debuggerPath };
}

export function unavailableCdp() {
  return Object.assign(new Error('[dev-targets] QA browser did not answer CDP during acquisition'), { code: 'qa-browser-cdp-unavailable' });
}

export async function requestQaBrowserCdp({ port, debuggerPath, method, signal, WebSocketImpl = WebSocket }) {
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

export async function unusedPort() {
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

export function workerLoopbackOrigin(value) {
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
}, { capture = runCaptureResult, signalSource = process } = {}) {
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
    return await runOwnedQaBrowser({ sessionName, proxy, trustSpki, fakeAudio, gpu, localOrigin, extensionPath,
      env, audio, closed, signal: lifetimeAbort.signal, writeReady, capture });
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
    // The sandbox stays on. On a computer that has none for it, Chromium refuses to start and says so.
    const launchArgs = ['--remote-debugging-port=0',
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

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--worker') {
  await runQaBrowserWorker({ sessionName: process.argv[3], proxy: process.argv[4] === 'remote', trustSpki: process.argv[5], fakeAudio: process.argv[6], gpu: process.argv[7] === 'gpu' });
}
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--cleanup') {
  requireSessionName(process.argv[3]);
  await cleanupQaBrowserProfile({ session: process.argv[3], profile: process.argv[4] });
}
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--stop-stack') {
  process.stdout.write(JSON.stringify(await stopQaBrowsers({ stackName: process.argv[3], envPath: process.argv[4] })) + '\n');
}
