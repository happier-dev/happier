import { readMetroHttp } from './metro_http.mjs';
import { SOURCE_UI_STATUS_PATH } from './source_ui_status.cjs';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readProcessInstanceFingerprintSync } from '@happier-dev/cli-common/processInstance';
import { isPidAlive } from '../proc/pids.mjs';
import { isTcpPortFree, listListenPids } from '../net/ports.mjs';
import { runCapture } from '../proc/proc.mjs';
import { STACK_LISTENER_OBSERVATION_TIMEOUT_MS } from '../server/listener_ownership.mjs';

export { isPidAlive };

function resolveMetroStatusTimeoutMsFromEnv(env = process.env) {
  const raw = (env.HAPPIER_STACK_EXPO_METRO_STATUS_TIMEOUT_MS ?? '').toString().trim();
  const n = raw ? Number(raw) : null;
  if (Number.isFinite(n) && n > 0) return n;
  return STACK_LISTENER_OBSERVATION_TIMEOUT_MS;
}

/** @returns {Promise<{status: 'ready' | 'busy' | 'unavailable' | 'aborted', reason?: string}>} */
export async function observeExpoMetro({ port, timeoutMs = null, statusOnly = false, signal = null } = {}) {
  const p = Number(port);
  if (!Number.isFinite(p) || p <= 0) return { status: 'unavailable' };
  const ms = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : resolveMetroStatusTimeoutMsFromEnv();
  const deadline = Date.now() + ms;
  const probeHosts = ['127.0.0.1', 'localhost', '[::1]'];
  const fetchText = url => readMetroHttp(url, { deadline, signal });

  for (const host of probeHosts) {
    if (signal?.aborted) return { status: 'aborted' };
    try {
      // Expo's native /status reports packager liveness before Plugin UI
      // admission. Current source devices expose the admission outcome here.
      const sourceUi = await fetchText(`http://${host}:${p}${SOURCE_UI_STATUS_PATH}`);
      if (signal?.aborted) return { status: 'aborted' };
      if (sourceUi.busy) return { status: 'busy' };
      if (sourceUi.sourceUiUnavailable) return { status: 'unavailable', reason: sourceUi.sourceUiUnavailable };
      if (sourceUi.ok && (sourceUi.text === 'packager-status:running' || sourceUi.projectRoot)) {
        return { status: 'ready' };
      }
      // Standalone or older Expo endpoints can still report packager health.
      const statusResponse = await fetchText(`http://${host}:${p}/status`);
      if (signal?.aborted) return { status: 'aborted' };
      if (statusResponse.busy) return { status: 'busy' };
      if (
        statusResponse.ok
        && (
          statusResponse.text.toLowerCase().includes('packager-status:running')
          || statusResponse.projectRoot
        )
      ) {
        return { status: 'ready' };
      }
    } catch {
      // Try the next loopback host within the same observation deadline.
    }
  }

  if (statusOnly) return { status: signal?.aborted ? 'aborted' : 'unavailable' };

  for (const host of probeHosts) {
    if (signal?.aborted) return { status: 'aborted' };
    try {
      const rootResponse = await fetchText(`http://${host}:${p}/`);
      if (signal?.aborted) return { status: 'aborted' };
      if (rootResponse.busy) return { status: 'busy' };
      if (!rootResponse.ok) {
        continue;
      }
      const ready = rootResponse.contentType.includes('text/html')
        || /<!doctype html|<html|<div id="root"/i.test(rootResponse.text);
      return { status: ready ? 'ready' : 'unavailable' };
    } catch {
      // Keep probing alternate loopback hosts before giving up.
    }
  }

  return { status: signal?.aborted ? 'aborted' : 'unavailable' };
}

// Readiness callers share the observation, but a busy endpoint is not ready yet.
export async function looksLikeExpoMetro(options = {}) {
  return (await observeExpoMetro(options)).status === 'ready';
}

function resolveMetroWaitTimeoutMsFromEnv(env = process.env) {
  const raw = (env.HAPPIER_STACK_EXPO_METRO_WAIT_TIMEOUT_MS ?? '').toString().trim();
  const n = raw ? Number(raw) : null;
  if (Number.isFinite(n) && n > 0) return Math.floor(n);
  return 120_000;
}

export function resolveMetroWaitIntervalMsFromEnv(env = process.env) {
  const raw = (env.HAPPIER_STACK_EXPO_METRO_WAIT_INTERVAL_MS ?? '').toString().trim();
  const n = raw ? Number(raw) : null;
  if (Number.isFinite(n) && n > 0) return Math.floor(n);
  return 500;
}

export async function waitForExpoMetroRunning(
  {
    port,
    timeoutMs = null,
    intervalMs = null,
    env = process.env,
    signal = null,
    continueOnTimeout = env?.HAPPIER_STACK_TUI === '1',
    onTimeoutCheckpoint = ({ timeoutMs: checkpointMs }) => {
      console.warn(`[stack] Metro is still starting on port ${port} after ${checkpointMs}ms; continuing to wait (TUI is attended)`);
    },
  } = {},
  {
    looksLikeExpoMetroImpl = looksLikeExpoMetro,
    delayImpl = delay,
    nowMsImpl = () => Date.now(),
  } = {},
) {
  const p = Number(port);
  if (!Number.isFinite(p) || p <= 0) {
    return { ok: false, reason: 'invalid_port', probes: 0 };
  }
  const resolvedTimeoutMs =
    timeoutMs === Infinity ? Infinity
    : Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Number(timeoutMs)
      : resolveMetroWaitTimeoutMsFromEnv(env);
  const resolvedIntervalMs =
    Number.isFinite(Number(intervalMs)) && Number(intervalMs) > 0
      ? Number(intervalMs)
      : resolveMetroWaitIntervalMsFromEnv(env);

  let checkpointStartMs = nowMsImpl();
  let probes = 0;
  while (true) {
    if (signal?.aborted) {
      return { ok: false, reason: 'aborted', probes };
    }
    let elapsedMs = nowMsImpl() - checkpointStartMs;
    if (elapsedMs > resolvedTimeoutMs) {
      if (!continueOnTimeout) break;
      onTimeoutCheckpoint?.({ timeoutMs: resolvedTimeoutMs, port: p, probes });
      checkpointStartMs = nowMsImpl();
      elapsedMs = 0;
    }
    // eslint-disable-next-line no-await-in-loop
    const ok = await looksLikeExpoMetroImpl({ port: p, timeoutMs: Math.min(STACK_LISTENER_OBSERVATION_TIMEOUT_MS, Math.max(1, resolvedTimeoutMs - elapsedMs)), signal });
    probes += 1;
    if (ok) {
      return { ok: true, probes };
    }
    if (signal?.aborted) {
      return { ok: false, reason: 'aborted', probes };
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      await delayImpl(
        resolvedIntervalMs,
        undefined,
        signal ? { signal } : undefined,
      );
    } catch (error) {
      if (signal?.aborted) {
        return { ok: false, reason: 'aborted', probes };
      }
      throw error;
    }
  }
  if (signal?.aborted) return { ok: false, reason: 'aborted', probes };
  return { ok: false, reason: 'timeout', probes };
}

function hashDir(dir) {
  return createHash('sha1').update(String(dir ?? '')).digest('hex').slice(0, 12);
}

export const STACK_EXPO_STATE_KINDS = Object.freeze({
  dev: 'expo-dev',
  webExport: 'ui-export',
  tauriExport: 'ui-export-tauri',
  artifactExport: 'ui-export-runtime-artifact',
  legacyUiDev: 'ui-dev',
  legacyMobile: 'mobile',
});

export function getExpoStateRoot({ baseDir, kind }) {
  return join(baseDir, kind);
}

export function getExpoStatePaths({ baseDir, kind, projectDir, stateFileName = 'expo.state.json' }) {
  const key = hashDir(projectDir);
  const stateDir = join(getExpoStateRoot({ baseDir, kind }), key);
  return {
    key,
    stateDir,
    statePath: join(stateDir, stateFileName),
    expoHomeDir: join(stateDir, 'expo-home'),
    tmpDir: expoStateTmpDir(stateDir),
  };
}

function expoStateTmpDir(stateDir) {
  return join(stateDir, 'tmp');
}

/** Include caches from previous projects without following symlinked state. */
export async function listStackExpoTmpDirs(baseDir) {
  const paths = [];
  for (const kind of Object.values(STACK_EXPO_STATE_KINDS)) {
    const root = getExpoStateRoot({ baseDir, kind });
    const info = await lstat(root).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info?.isDirectory()) continue;
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (entry.isDirectory() && /^[a-f0-9]{12}$/u.test(entry.name)) {
        paths.push(expoStateTmpDir(join(root, entry.name)));
      }
    }
  }
  return paths;
}

export function getExpoDevPluginUiInventoryPath(stateDir) {
  return join(stateDir, 'plugin-ui', 'inventory.js');
}

/** A copied Expo environment must not grant a sibling checkout publication
 * into this project's managed inventory. The existing state directory key
 * binds the output to the project even before Expo writes PID state. */
export function assertExpoDevPluginUiInventoryProject(inventoryPath, projectDir) {
  const stateDir = dirname(dirname(inventoryPath));
  const kindDir = dirname(stateDir);
  const kind = basename(kindDir);
  if (kind !== STACK_EXPO_STATE_KINDS.dev || inventoryPath !== getExpoDevPluginUiInventoryPath(stateDir)) return;
  const expected = getExpoStatePaths({ baseDir: dirname(kindDir), kind, projectDir: resolve(projectDir) });
  if (stateDir === expected.stateDir) return;
  throw Object.assign(new Error(`Source Plugin UI inventory ${inventoryPath} belongs to a different Expo project than ${projectDir}`),
    { code: 'plugin_ui_inventory_project_mismatch' });
}

export function resolveExpoTmpDir({ env = process.env, defaultTmpDir, kind, projectDir } = {}) {
  const def = String(defaultTmpDir ?? '').trim();
  const base = (env?.HAPPIER_STACK_EXPO_SHARED_TMPDIR_BASE_DIR ?? '').toString().trim();
  if (!base) return def;

  const keyRaw = (env?.HAPPIER_STACK_EXPO_SHARED_TMPDIR_KEY ?? '').toString().trim();
  const keySource = keyRaw || String(projectDir ?? '').trim() || def;
  if (!keySource) return def;

  const k = String(kind ?? '').trim() || 'expo';
  const key = hashDir(keySource);
  return join(base, 'tmp', k, key);
}

export async function ensureExpoIsolationEnv({ env, stateDir, expoHomeDir, tmpDir }) {
  await mkdir(stateDir, { recursive: true });
  await mkdir(expoHomeDir, { recursive: true });
  await mkdir(tmpDir, { recursive: true });

  // Expo CLI uses this to override ~/.expo.
  // Always override: stack/worktree isolation must not fall back to the user's global ~/.expo.
  env.__UNSAFE_EXPO_HOME_DIRECTORY = expoHomeDir;

  // Metro default cache root is `path.join(os.tmpdir(), 'metro-cache')`, so TMPDIR isolates it.
  // Always override: macOS sets TMPDIR by default, so a "set-if-missing" guard would not isolate Metro.
  env.TMPDIR = tmpDir;
}

export function wantsExpoClearCache({ env }) {
  const raw = (env.HAPPIER_STACK_EXPO_CLEAR_CACHE ?? '').trim();
  return raw !== '' && raw !== '0';
}

export async function readPidState(statePath) {
  try {
    if (!existsSync(statePath)) return null;
    const raw = await readFile(statePath, 'utf-8');
    const state = JSON.parse(raw);
    const pid = Number(state?.pid);
    if (!Number.isFinite(pid) || pid <= 0) return null;
    return state;
  } catch {
    return null;
  }
}

async function readProcessIdentityLine(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 1) return null;
  if (process.platform === 'win32') return null;
  if (process.platform === 'linux') {
    const [cmdline, environ] = await Promise.all([
      readFile(`/proc/${n}/cmdline`, 'utf-8')
        .then((raw) => String(raw ?? '').replaceAll('\0', ' ').trim())
        .catch(() => ''),
      readFile(`/proc/${n}/environ`, 'utf-8')
        .then((raw) => String(raw ?? '').replaceAll('\0', ' ').trim())
        .catch(() => ''),
    ]);
    const line = `${cmdline} ${environ}`.trim();
    return line || null;
  }
  try {
    const out = await runCapture('ps', ['eww', '-p', String(n)]);
    const lines = out.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length >= 2) return lines[1];
    if (lines.length === 1) return lines[0];
    return null;
  } catch {
    return null;
  }
}

async function verifyStatePidIdentity({ pid, state, statePath }) {
  const line = await readProcessIdentityLine(pid);
  if (!line) {
    return { ok: process.platform === 'win32', reason: 'pid_unverified' };
  }

  const expectedExpoHomeDir = join(dirname(statePath), 'expo-home');
  const expectedExpoHomeDirs = new Set([expectedExpoHomeDir, resolve(expectedExpoHomeDir)]);
  const expoHomeNeedle = '__UNSAFE_EXPO_HOME_DIRECTORY=';
  if (line.includes(expoHomeNeedle)) {
    for (const candidate of expectedExpoHomeDirs) {
      if (line.includes(`${expoHomeNeedle}${candidate}`)) {
        return { ok: true, reason: 'pid' };
      }
    }
    return { ok: false, reason: 'pid_identity_mismatch' };
  }

  const projectDir = String(state?.projectDir ?? state?.uiDir ?? '').trim();
  if (projectDir && line.includes(resolve(projectDir))) {
    return { ok: true, reason: 'pid' };
  }
  if (projectDir) {
    return { ok: false, reason: 'pid_identity_mismatch' };
  }
  return { ok: true, reason: 'pid' };
}

export async function isStateProcessRunning(statePath) {
  const state = await readPidState(statePath);
  if (!state) return { running: false, state: null };
  const pid = Number(state.pid);
  async function looksOwnedByProjectDir(port, projectDir) {
    const p = Number(port);
    const raw = String(projectDir ?? '').trim();
    if (!Number.isFinite(p) || p <= 0) return false;
    if (!raw) return false;
    const needle = resolve(raw);
    const pids = await listListenPids(p).catch(() => []);
    for (const listenPid of pids) {
      // eslint-disable-next-line no-await-in-loop
      const line = await runCapture('ps', ['-o', 'command=', '-p', String(listenPid)]).catch(() => '');
      if (line && String(line).includes(needle)) {
        return true;
      }
    }
    return false;
  }

  const port = Number(state?.port);
  const hasPort = Number.isFinite(port) && port > 0;

  if (isPidAlive(pid)) {
    const identity = await verifyStatePidIdentity({ pid, state, statePath });
    if (!identity.ok) {
      return { running: false, state, reason: identity.reason };
    }
    if (hasPort) {
      const ok = await looksLikeExpoMetro({ port });
      if (!ok) {
        return { running: false, state };
      }
      const projectDir = String(state?.projectDir ?? '').trim() || String(state?.uiDir ?? '').trim();
      if (projectDir) {
        const owned = await looksOwnedByProjectDir(port, projectDir);
        if (!owned) {
          return { running: false, state, reason: 'port_project_mismatch' };
        }
      }
    }
    return { running: true, state, reason: identity.reason };
  }

  // Expo/Metro can sometimes be “up” even if the original wrapper pid exited (pm/yarn layers).
  // If we have a port and something is listening on it, treat it as running only if it looks like Metro.
  if (hasPort) {
    try {
      const free = await isTcpPortFree(port, { host: '127.0.0.1' });
      if (!free) {
        const ok = await looksLikeExpoMetro({ port });
        if (ok) {
          const projectDir = String(state?.projectDir ?? '').trim() || String(state?.uiDir ?? '').trim();
          if (projectDir) {
            const owned = await looksOwnedByProjectDir(port, projectDir);
            if (!owned) {
              return { running: false, state, reason: 'port_project_mismatch' };
            }
          }
          return { running: true, state, reason: 'port' };
        }
        return { running: false, state };
      }
    } catch {
      // ignore
    }
  }

  return { running: false, state };
}

export async function writePidState(statePath, state) {
  await mkdir(dirname(statePath), { recursive: true }).catch(() => {});
  const pid = Number(state?.pid);
  const processInstanceFingerprint = Number.isInteger(pid) && pid > 1
    ? readProcessInstanceFingerprintSync(pid)
    : null;
  await writeFile(statePath, JSON.stringify({
    ...state,
    ...(processInstanceFingerprint ? { processInstanceFingerprint } : {}),
  }, null, 2) + '\n', 'utf-8');
}

export async function findRunningExpoStateInRoot({ expoDevRoot, requireWeb = false, expectedProjectDir = '' } = {}) {
  const root = String(expoDevRoot ?? '').trim();
  if (!root) return null;
  if (!existsSync(root)) return null;
  const expected = String(expectedProjectDir ?? '').trim();
  const expectedResolved = expected ? resolve(expected) : '';
  let entries = [];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const statePath = join(root, ent.name, 'expo.state.json');
    if (!existsSync(statePath)) continue;
    // eslint-disable-next-line no-await-in-loop
    const res = await isStateProcessRunning(statePath);
    if (!res?.running) continue;
    if (requireWeb && res?.state?.webEnabled === false) continue;
    if (expectedResolved) {
      const projectDirRaw = String(res?.state?.projectDir ?? res?.state?.uiDir ?? '').trim();
      if (!projectDirRaw) continue;
      if (resolve(projectDirRaw) !== expectedResolved) continue;
    }
    return { statePath, state: res.state };
  }
  return null;
}
