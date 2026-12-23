import { existsSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { run, runCapture } from '../proc/proc.mjs';
import { preferStackLocalhostUrl } from '../paths/localhost_host.mjs';
import { getComponentDir, resolveStackEnvPath } from '../paths/paths.mjs';
import { getExpoStatePaths, isStateProcessRunning, looksLikeExpoMetro } from '../expo/expo.mjs';
import { resolveLocalhostHost } from '../paths/localhost_host.mjs';
import {
  getStackRuntimeStatePath,
  isStackRuntimeProcessTrusted,
  readStackRuntimeStateFile,
} from '../stack/runtime_state.mjs';
import { readEnvObjectFromFile } from '../env/read.mjs';
import { omitServerOnlyEnv } from '@happier-dev/cli-common/daemonEnvironment';
import { getWebappUrlEnvOverride, resolveServerUrls, resolveStackServerEndpoint } from '../server/urls.mjs';
import { resolveStackRuntimeLaunchContext } from '../../runtime/launch/resolveStackRuntimeLaunchContext.mjs';
import { resolveCliEntrypoint } from '../../runtime/launch/resolveCliEntrypoint.mjs';
import { buildBorrowedExpoWebappUrl, isBorrowedExpoConsumer, resolveBorrowedExpoRuntime } from '../../runtime/shared/borrowed_expo.mjs';
import {
  applyCliRuntimeLaunchProvenanceEnv,
  resolveCliRuntimeLaunchSpec,
} from '../../runtime/launch/resolveCliRuntimeLaunchSpec.mjs';
import { applyStackCredentialScopeEnv } from './credentials_paths.mjs';
import { STACK_LISTENER_OBSERVATION_TIMEOUT_MS } from '../server/listener_ownership.mjs';

function extractEnvVar(cmd, key) {
  const re = new RegExp(`${key}="([^"]+)"`);
  const m = String(cmd ?? '').match(re);
  return m?.[1] ? String(m[1]) : '';
}

async function resolveRuntimeExpoWebappUrlForAuth({ rootDir, stackName, env = process.env }) {
  try {
    const { envPath } = resolveStackEnvPath(stackName, env);
    const stackEnv = await readEnvObjectFromFile(envPath);
    const componentEnv = { ...env, ...stackEnv };
    const producerStackName = componentEnv.HAPPIER_STACK_EXPO_SOURCE_STACK;
    if (isBorrowedExpoConsumer({ consumerStackName: stackName, producerStackName })) {
      const borrowedExpo = await resolveBorrowedExpoRuntime({ rootDir, producerStackName, env: componentEnv });
      if (!borrowedExpo?.running) return '';
      return buildBorrowedExpoWebappUrl({
        consumerHost: resolveLocalhostHost({ stackMode: true, stackName }),
        expoPort: borrowedExpo.port,
      }) || '';
    }
    const runtimeStatePath = getStackRuntimeStatePath(stackName);
    const st = await readStackRuntimeStateFile(runtimeStatePath);
    const ownerPid = Number(st?.ownerPid);
    const ownerTrusted = await isStackRuntimeProcessTrusted(ownerPid, { key: 'ownerPid', stackName });
    if (!ownerTrusted) return '';
    const expoPid = Number(st?.processes?.expoPid);
    if (
      Number.isFinite(expoPid) &&
      expoPid > 1 &&
      !(await isStackRuntimeProcessTrusted(expoPid, { key: 'expoPid', stackName }))
    ) return '';
    const port = Number(st?.expo?.port ?? st?.expo?.webPort ?? st?.expo?.mobilePort);
    if (!Number.isFinite(port) || port <= 0) return '';
    const live = await looksLikeExpoMetro({ port });
    if (!live) return '';
    const host = resolveLocalhostHost({ stackMode: true, stackName });
    return `http://${host}:${port}`;
  } catch {
    return '';
  }
}

async function resolveExpoWebappUrlForAuth({ rootDir, stackName, env = process.env, timeoutMs }) {
  const { baseDir } = resolveStackEnvPath(stackName, env);
  void rootDir; // kept for API stability; url resolution is stack-dir based

  // IMPORTANT:
  // In PR stacks (and especially in sandbox), the UI directory is typically a worktree path.
  // Expo state paths include a hash derived from projectDir, so we cannot assume a stable uiDir
  // here (e.g. the default checkout). Instead, scan the stack's expo-dev state directory and pick
  // the running Expo instance.
  const expoDevRoot = join(baseDir, 'expo-dev');

  async function resolveExpectedUiDir() {
    try {
      const { envPath } = resolveStackEnvPath(stackName, env);
      const stackEnv = await readEnvObjectFromFile(envPath);
      const merged = { ...process.env, ...stackEnv };
      return resolve(getComponentDir(rootDir, 'happier-ui', merged));
    } catch {
      return '';
    }
  }

  async function findRunningExpoStateUrl() {
    if (!existsSync(expoDevRoot)) return '';
    let entries = [];
    try {
      entries = await readdir(expoDevRoot, { withFileTypes: true });
    } catch {
      return '';
    }

    const expectedUiDir = await resolveExpectedUiDir();
    const expectedUiDirResolved = expectedUiDir ? resolve(expectedUiDir) : '';

    let best = null;
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const statePath = join(expoDevRoot, ent.name, 'expo.state.json');
      if (!existsSync(statePath)) continue;
      // eslint-disable-next-line no-await-in-loop
      const running = await isStateProcessRunning(statePath);
      if (!running.running) continue;

      // If the state includes capabilities, require web for auth (dev-client-only isn't enough).
      const hasCaps = running.state && typeof running.state === 'object' && 'webEnabled' in running.state;
      const webEnabled = hasCaps ? Boolean(running.state?.webEnabled) : true;
      if (!webEnabled) continue;

      // Tighten: if the stack env specifies an explicit UI directory, only accept Expo state that
      // matches it. This avoids accidentally selecting stale Expo state left under this stack dir.
      if (expectedUiDirResolved) {
        const uiDirRaw = String(running.state?.uiDir ?? '').trim();
        if (!uiDirRaw) continue;
        if (resolve(uiDirRaw) !== expectedUiDirResolved) continue;
      }

      const port = Number(running.state?.port);
      if (!Number.isFinite(port) || port <= 0) continue;

      // If we're only considering this "running" because the port is occupied (pid not alive),
      // do a quick Metro probe so we don't accept an unrelated process reusing the port.
      // Note: `isStateProcessRunning` already verifies Metro /status for port-only cases.

      // Prefer newest (startedAt) and prefer real pid-verified instances.
      const startedAtMs = Date.parse(String(running.state?.startedAt ?? '')) || 0;
      const score = (running.reason === 'pid' ? 1_000_000_000 : 0) + startedAtMs;
      if (!best || score > best.score) {
        best = { port, score };
      }
    }

    if (!best) return '';
    const host = resolveLocalhostHost({ stackMode: stackName !== 'main', stackName });
    return `http://${host}:${best.port}`;
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    const url = await findRunningExpoStateUrl();
    if (url) return url;
    // eslint-disable-next-line no-await-in-loop
    await delay(200);
  }
  return '';
}

export async function resolveBestExpoWebappUrlForAuth({ rootDir, stackName, env = process.env, timeoutMs } = {}) {
  const runtimeExpoUrl = await resolveRuntimeExpoWebappUrlForAuth({ rootDir, stackName, env });
  if (runtimeExpoUrl) {
    return await preferStackLocalhostUrl(runtimeExpoUrl, { stackName });
  }

  const rawTimeout = Number(timeoutMs);
  const resolvedTimeout = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 180_000;
  const expoUrl = await resolveExpoWebappUrlForAuth({
    rootDir,
    stackName,
    env,
    timeoutMs: resolvedTimeout,
  });
  if (!expoUrl) {
    return '';
  }

  return await preferStackLocalhostUrl(expoUrl, { stackName });
}

async function fetchText(url, { timeoutMs = STACK_LISTENER_OBSERVATION_TIMEOUT_MS } = {}) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeout = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller?.signal });
    const text = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, text, headers: res.headers };
  } catch (e) {
    return { ok: false, status: 0, text: String(e?.message ?? e), headers: null };
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchResponse(url, { timeoutMs = STACK_LISTENER_OBSERVATION_TIMEOUT_MS } = {}) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeout = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller?.signal });
    return { ok: true, status: res.status, response: res };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      error: String(e?.message ?? e),
      response: null,
    };
  } finally {
    clearTimeout(timeout);
  }
}

function pickHtmlBundlePath(html) {
  const m = String(html ?? '').match(/<script[^>]+src="([^"]+)"[^>]*><\/script>/i);
  return m?.[1] ? String(m[1]) : '';
}

const HAPPIER_SERVER_UI_READY_MARKER = 'Welcome to Happier Server!';

function isHappierServerHtmlResponse({ ok, contentType, body }) {
  if (!ok) return false;
  const html = String(body ?? '');
  const looksLikeHtml = String(contentType ?? '').includes('text/html') || /<html|<!doctype/i.test(html);
  return looksLikeHtml && html.includes(HAPPIER_SERVER_UI_READY_MARKER);
}

export function parseExpoBundleErrorPayload(payload) {
  try {
    const parsed = JSON.parse(String(payload ?? ''));
    const type = String(parsed?.type ?? '').trim();
    const message = String(parsed?.message ?? '').trim();
    if (!type && !message) return null;
    const isResolverError = type === 'UnableToResolveError' || message.includes('Unable to resolve module');
    return { type, message, isResolverError };
  } catch {
    return null;
  }
}

async function detectSymlinkedNodeModules({ worktreeDir }) {
  try {
    const p = join(worktreeDir, 'node_modules');
    const st = await lstat(p);
    return Boolean(st.isSymbolicLink && st.isSymbolicLink());
  } catch {
    return false;
  }
}

export async function assertExpoWebappBundlesOrThrow({ rootDir, stackName, webappUrl, timeoutMs = 60_000 } = {}) {
  const u = new URL(webappUrl);
  const port = u.port ? Number(u.port) : null;
  const probeHost = Number.isFinite(port) ? '127.0.0.1' : u.hostname;
  const base = `${u.protocol}//${probeHost}${u.port ? `:${u.port}` : ''}`;

  // Retry briefly: Metro can be up while the first bundle compile is still warming.
  const timeout = Number(timeoutMs);
  const deadline = Date.now() + (Number.isFinite(timeout) && timeout > 0 ? timeout : 60_000);
  let lastError = '';
  while (Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    const htmlRes = await fetchText(`${base}/`, { timeoutMs: Math.min(STACK_LISTENER_OBSERVATION_TIMEOUT_MS, Math.max(1, deadline - Date.now())) });
    if (!htmlRes.ok) {
      lastError = `HTTP ${htmlRes.status} loading ${base}/`;
      // eslint-disable-next-line no-await-in-loop
      if (Date.now() >= deadline) break;
      await delay(Math.min(500, Math.max(0, deadline - Date.now())));
      continue;
    }

    const bundlePath = pickHtmlBundlePath(htmlRes.text);
    if (!bundlePath) {
      lastError = `could not find bundle <script src> in ${base}/`;
      // eslint-disable-next-line no-await-in-loop
      if (Date.now() >= deadline) break;
      await delay(Math.min(500, Math.max(0, deadline - Date.now())));
      continue;
    }

    // A cold Metro compilation can take longer than a short transport probe. Aborting that
    // first request can cancel the compilation itself, so let it use the remaining readiness
    // deadline instead of repeatedly restarting the same work.
    const bundleRequestTimeoutMs = Math.max(1, deadline - Date.now());
    // eslint-disable-next-line no-await-in-loop
    const bundleRes = await fetchResponse(`${base}${bundlePath.startsWith('/') ? '' : '/'}${bundlePath}`, {
      timeoutMs: bundleRequestTimeoutMs,
    });
    if (bundleRes.ok && bundleRes.status >= 200 && bundleRes.status < 300) {
      bundleRes.response?.body?.cancel?.().catch?.(() => {});
      return;
    }

    // Metro resolver errors are deterministic: surface immediately with actionable hints.
    const bundleText = bundleRes.response ? await bundleRes.response.text().catch(() => '') : String(bundleRes.error ?? '');
    bundleRes.response?.body?.cancel?.().catch?.(() => {});
    const bundleError = parseExpoBundleErrorPayload(bundleText);
    if (bundleError?.isResolverError) {
      let hint = '';
      try {
        const { envPath } = resolveStackEnvPath(stackName);
        const stackEnv = await readEnvObjectFromFile(envPath);
        const uiDir = getComponentDir(rootDir, 'happier-ui', { ...process.env, ...stackEnv });
        const symlinked = uiDir ? await detectSymlinkedNodeModules({ worktreeDir: uiDir }) : false;
        if (symlinked) {
          hint =
            '\n' +
            '[auth] Hint: this looks like an Expo/Metro resolution failure with symlinked node_modules.\n' +
            '[auth] Fix: re-run review-pr/setup-pr with `--deps=install` (avoid linking node_modules for happy).\n';
        }
      } catch {
        // ignore
      }
      throw new Error(
        '[auth] Expo web UI is running, but the web bundle failed to build.\n' +
          `[auth] URL: ${webappUrl}\n` +
          `[auth] Error: ${bundleError.message || bundleError.type || `HTTP ${bundleRes.status}`}\n` +
          hint
      );
    }

    lastError = `HTTP ${bundleRes.status} loading bundle ${bundlePath}`;
    // eslint-disable-next-line no-await-in-loop
    if (Date.now() >= deadline) break;
    await delay(Math.min(500, Math.max(0, deadline - Date.now())));
  }

  if (lastError) {
    throw new Error(
      '[auth] Expo web UI did not become ready for guided login (bundle not loadable).\n' +
        `[auth] URL: ${webappUrl}\n` +
        `[auth] Last error: ${lastError}\n` +
        '[auth] Tip: re-run with --verbose to see Expo logs (or open the stack runner log file).'
    );
  }
}

async function assertServerWebappReadyOrThrow({ webappUrl, timeoutMs = 30_000 } = {}) {
  const timeout = Number(timeoutMs);
  const deadline = Date.now() + (Number.isFinite(timeout) && timeout > 0 ? timeout : 30_000);
  let lastError = '';
  while (Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    const rootRes = await fetchText(webappUrl, { timeoutMs: Math.min(STACK_LISTENER_OBSERVATION_TIMEOUT_MS, Math.max(1, deadline - Date.now())) });
    const contentType = String(rootRes.headers?.get?.('content-type') ?? '').toLowerCase();
    const body = String(rootRes.text ?? '');
    if (isHappierServerHtmlResponse({ ok: rootRes.ok, contentType, body })) {
      return;
    }
    lastError = rootRes.ok
      ? contentType.includes('text/html') || /<html|<!doctype/i.test(body)
        ? `missing Happier UI readiness marker at ${webappUrl}`
        : `non-html response from ${webappUrl}`
      : `HTTP ${rootRes.status} loading ${webappUrl}`;
    // eslint-disable-next-line no-await-in-loop
    await delay(Math.min(500, Math.max(0, deadline - Date.now())));
  }

  throw new Error(
    '[auth] stack-served web UI did not become ready for guided login.\n' +
      `[auth] URL: ${webappUrl}\n` +
      `[auth] Last error: ${lastError || 'unknown error'}\n`
  );
}

export async function assertGuidedAuthWebappReadyOrThrow({ rootDir, stackName, webappUrl, kind = 'expo', timeoutMs } = {}) {
  if (kind === 'server') {
    await assertServerWebappReadyOrThrow({ webappUrl, timeoutMs });
    return;
  }
  await assertExpoWebappBundlesOrThrow({ rootDir, stackName, webappUrl, timeoutMs });
}

async function resolveServerWebappUrlForAuth({ stackName, env = process.env }) {
  const { envWebappUrl } = getWebappUrlEnvOverride({ env, stackName });
  if (envWebappUrl) {
    return await preferStackLocalhostUrl(envWebappUrl, { stackName });
  }

  const serverPort = await resolveServerPortForCoreAuth({ stackName, env });
  if (!serverPort) return '';

  const localhostUrl = await preferStackLocalhostUrl(`http://localhost:${serverPort}`, { stackName });
  if (localhostUrl) return localhostUrl;

  const resolved = await resolveServerUrls({
    env,
    serverPort,
    allowEnable: false,
  });
  return resolved.publicServerUrl ? await preferStackLocalhostUrl(resolved.publicServerUrl, { stackName }) : '';
}

export async function resolveStackWebappTargetForAuth({ rootDir, stackName, env = process.env } = {}) {
  const runtimeLaunchContext = await resolveStackRuntimeLaunchContext({ argv: [], env });
  const authFlow =
    (env.HAPPIER_STACK_AUTH_FLOW ?? '').toString().trim() === '1' ||
    (env.HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH ?? '').toString().trim() === '1';

  const timeoutMsRaw =
    (env.HAPPIER_STACK_AUTH_UI_READY_TIMEOUT_MS ?? '180000').toString().trim();
  const timeoutMs = timeoutMsRaw ? Number(timeoutMsRaw) : 180_000;

  // Runtime-backed stacks may place Expo on another target while the server remains API-only.
  // Trust only the Expo endpoint published by the active runtime before falling back to its server UI.
  if (runtimeLaunchContext.snapshot || runtimeLaunchContext.runtimeMode.mode === 'source-snapshot') {
    const runtimeExpoUrl = await resolveRuntimeExpoWebappUrlForAuth({ rootDir, stackName, env });
    if (runtimeExpoUrl) {
      return {
        webappUrl: await preferStackLocalhostUrl(runtimeExpoUrl, { stackName }),
        kind: 'expo',
      };
    }
    const runtimeServerUrl = await resolveServerWebappUrlForAuth({ stackName, env });
    if (runtimeServerUrl) {
      return { webappUrl: runtimeServerUrl, kind: 'server' };
    }
  }

  const expoUrl = await resolveBestExpoWebappUrlForAuth({
    rootDir,
    stackName,
    env,
    timeoutMs,
  });
  if (expoUrl) {
    return { webappUrl: expoUrl, kind: 'expo' };
  }

  if (authFlow) {
    const serverUrl = await resolveServerWebappUrlForAuth({ stackName, env });
    if (serverUrl) {
      return { webappUrl: serverUrl, kind: 'server' };
    }
    throw new Error(
      `[auth] failed to resolve a guided login web UI URL.\n` +
        `[auth] Reason: Expo web UI did not become ready within ${Number.isFinite(timeoutMs) ? timeoutMs : 180_000}ms and the stack server URL could not be resolved.\n` +
        `[auth] Fix: re-run and wait for Expo to start, or start the stack server first.`
    );
  }

  try {
    const raw = await runCapture(
      process.execPath,
      [join(rootDir, 'scripts', 'stack.mjs'), 'auth', stackName, '--', 'login', '--print', '--json'],
      {
        cwd: rootDir,
        env,
      }
    );
    const parsed = JSON.parse(String(raw ?? '').trim());
    const cmd = typeof parsed?.cmd === 'string' ? parsed.cmd : '';
    const url = extractEnvVar(cmd, 'HAPPIER_WEBAPP_URL');
    return { webappUrl: url ? await preferStackLocalhostUrl(url, { stackName }) : '', kind: 'server' };
  } catch {
    return { webappUrl: '', kind: 'server' };
  }
}

export async function resolveStackWebappUrlForAuth({ rootDir, stackName, env = process.env }) {
  const resolved = await resolveStackWebappTargetForAuth({ rootDir, stackName, env });
  return String(resolved?.webappUrl ?? '').trim();
}

export async function resolveServerPortForCoreAuth({ stackName, env = process.env }) {
  return (await resolveStackServerEndpoint({ stackName, env, defaultPort: null })).port;
}

async function prepareCoreAuthEnv({ stackName, webappUrl, env = process.env } = {}) {
  const name = String(stackName ?? '').trim() || 'main';
  const merged = { ...process.env, ...(env ?? {}) };
  const { baseDir } = resolveStackEnvPath(name, merged);

  const serverPort = await resolveServerPortForCoreAuth({ stackName: name, env: merged });
  if (!serverPort) {
    throw new Error('[auth] cannot run stack login: unable to resolve stack server port');
  }

  const resolvedPublic = await resolveServerUrls({
    env: merged,
    serverPort,
    allowEnable: false,
  });
  const internalServerUrl = resolvedPublic.internalServerUrl;
  const publicServerUrl =
    String(merged.HAPPIER_PUBLIC_SERVER_URL ?? '').trim() || String(resolvedPublic.publicServerUrl ?? '').trim();
  if (!publicServerUrl) {
    throw new Error('[auth] cannot run stack login: unable to resolve public server URL');
  }

  const cliHomeDir =
    String(merged.HAPPIER_HOME_DIR ?? '').trim() ||
    String(merged.HAPPIER_STACK_CLI_HOME_DIR ?? '').trim() ||
    join(baseDir, 'cli');
  return {
    ...applyStackCredentialScopeEnv({ serverUrl: internalServerUrl, env: merged }),
    HAPPIER_HOME_DIR: cliHomeDir,
    HAPPIER_SERVER_URL: internalServerUrl,
    HAPPIER_PUBLIC_SERVER_URL: publicServerUrl,
    HAPPIER_WEBAPP_URL: webappUrl,
  };
}

export async function resolveStackAuthCliLaunch({ rootDir, env = process.env } = {}) {
  const runtimeLaunchContext = await resolveStackRuntimeLaunchContext({ argv: [], env });
  const cliLaunchSpec = runtimeLaunchContext.cliLaunchSpec ?? (runtimeLaunchContext.snapshot
    ? await resolveCliRuntimeLaunchSpec({ snapshot: runtimeLaunchContext.snapshot }) : null);
  if (cliLaunchSpec) {
    return { cliExecutable: cliLaunchSpec.command, cliLaunchSpec,
      env: applyCliRuntimeLaunchProvenanceEnv({ env, cliLaunchSpec }) };
  }

  const cliDir = getComponentDir(rootDir, 'happier-cli', env);
  const resolvedCli = await resolveCliEntrypoint({
    cliDir,
    env,
    preferSource: runtimeLaunchContext.runtimeMode.mode === 'source',
  });
  if (!resolvedCli) {
    throw new Error('[auth] cannot resolve the selected Happier CLI entrypoint');
  }
  return { cliExecutable: join(cliDir, 'bin', 'happier.mjs'), cliLaunchSpec: null, resolvedCli,
    env: applyCliRuntimeLaunchProvenanceEnv({ env, sourceCliEnv: resolvedCli.env }) };
}

export async function resolveStackAuthCliExecutable({ rootDir, env = process.env } = {}) {
  const launch = await resolveStackAuthCliLaunch({ rootDir, env });
  return launch.cliExecutable;
}

export async function buildStackAuthLoginInvocation({ rootDir, stackName, webappUrl, recoveryKeyStdin = false, env = process.env } = {}) {
  const root = String(rootDir ?? '').trim();
  if (!root) {
    throw new Error('[auth] buildStackAuthLoginInvocation requires rootDir');
  }
  const url = String(webappUrl ?? '').trim();
  if (!url) {
    throw new Error('[auth] buildStackAuthLoginInvocation requires a webappUrl');
  }
  const { cliLaunchSpec, resolvedCli, env: launchEnv } = await resolveStackAuthCliLaunch({ rootDir: root, env });
  const merged = { ...launchEnv, HAPPIER_WEBAPP_URL: url };
  const method = String(merged.HAPPIER_AUTH_METHOD ?? '').trim().toLowerCase();
  if (method && method !== 'web' && method !== 'browser' && method !== 'mobile') {
    throw new Error(`[auth] invalid HAPPIER_AUTH_METHOD=${method} (expected: web|browser|mobile)`);
  }
  const normalizedMethod = method === 'browser' ? 'web' : method;
  if (resolvedCli?.kind === 'tsx') {
    merged.TSX_TSCONFIG_PATH = resolvedCli.tsconfigPath;
  }

  const command = cliLaunchSpec?.command ?? process.execPath;
  // Keep the proof audience, live carrier and stable native scope distinct.
  // URL prefix flags replace the active scope with a URL-derived profile id.
  const { internalServerUrl, canonicalServerUrl } = await resolveServerUrls({
    env: { ...merged, HAPPIER_STACK_STACK: String(stackName ?? '').trim() || 'main' },
    allowEnable: false,
  });
  merged.HAPPIER_SERVER_URL = internalServerUrl;
  merged.HAPPIER_LOCAL_SERVER_URL = internalServerUrl;
  merged.HAPPIER_PUBLIC_SERVER_URL = canonicalServerUrl;
  const args = [...(cliLaunchSpec?.args ?? resolvedCli.nodeArgs),
    ...(recoveryKeyStdin ? ['auth', 'recovery-key', 'login', '--secrets-json-stdin', '--json'] : ['auth', 'login'])];
  // The CLI alone reads and validates recovery material from inherited stdin.
  // Stack only supplies its existing listener bootstrap and selected CLI scope.
  if (String(merged.HAPPIER_AUTH_FORCE ?? '').trim() === '1') {
    // A forced recovery-key sign-in pairs this Machine again; the CLI accepts these two options only together.
    args.push('--force', ...(recoveryKeyStdin ? ['--keep-machine-id'] : []));
  }
  if (recoveryKeyStdin) return { command, args, env: omitServerOnlyEnv(merged) };
  if (String(merged.HAPPIER_NO_BROWSER_OPEN ?? '').trim() === '1') {
    args.push('--no-open');
  }
  if (normalizedMethod) {
    args.push('--method', normalizedMethod);
  }

  return {
    command,
    args,
    env: omitServerOnlyEnv(merged),
  };
}

export async function guidedStackAuthLoginNow({ rootDir, stackName, env = process.env, webappUrl = null, webappKind = '' }) {
  const name = String(stackName ?? '').trim() || 'main';
  const resolvedTarget =
    (webappUrl ?? '').toString().trim()
      ? { webappUrl: String(webappUrl).trim(), kind: String(webappKind ?? '').trim() || 'server' }
      : await resolveStackWebappTargetForAuth({ rootDir, stackName: name, env });
  const resolved = String(resolvedTarget?.webappUrl ?? '').trim();
  if (!resolved) {
    throw new Error('[auth] cannot start guided login: web UI URL is empty');
  }

  const skipBundleCheck = (env.HAPPIER_STACK_AUTH_SKIP_BUNDLE_CHECK ?? '').toString().trim() === '1';
  // Surface common "blank page" issues (Metro resolver errors) even in quiet mode.
  if (!skipBundleCheck) {
    const timeoutMsRaw = String(env.HAPPIER_STACK_AUTH_EXPO_BUNDLE_READY_TIMEOUT_MS ?? '').trim();
    const timeoutMs = timeoutMsRaw ? Number(timeoutMsRaw) : null;
    await assertGuidedAuthWebappReadyOrThrow({
      rootDir,
      stackName: name,
      webappUrl: resolved,
      kind: resolvedTarget.kind,
      timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : undefined,
    });
  }

  const preparedEnv = await prepareCoreAuthEnv({ stackName: name, webappUrl: resolved, env });
  const inv = await buildStackAuthLoginInvocation({ rootDir, stackName: name, webappUrl: resolved, env: preparedEnv });
  await run(inv.command, inv.args, { cwd: rootDir, env: inv.env });
}

export async function stackAuthCopyFrom({ rootDir, stackName, fromStackName, env = process.env, link = true }) {
  await run(
    process.execPath,
    [
      join(rootDir, 'scripts', 'stack.mjs'),
      'auth',
      stackName,
      '--',
      'copy-from',
      fromStackName,
      ...(link ? ['--link'] : []),
    ],
    { cwd: rootDir, env }
  );
}
