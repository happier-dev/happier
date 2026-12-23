import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readEnvObjectFromFile } from '../env/read.mjs';

import { getStackName, resolveActiveStackEnvFilePath, resolveStackEnvPath } from '../paths/paths.mjs';
import { preferStackLocalhostHost, preferStackLocalhostUrl } from '../paths/localhost_host.mjs';
import { readPinnedServerPortFromEnvFile, resolveServerPortFromEnv } from './port.mjs';
import { normalizeUrlNoTrailingSlash } from '../net/url.mjs';
import { hasTrustedStackRuntimeLifecycle, readStackRuntimeStateFile, resolveTrustedStackRuntimeServerPort } from '../stack/runtime_state.mjs';
import { resolveDevServerConnection } from '../dev/resolveDevServerConnection.mjs';
import { resolvePublicServerUrl } from './public_server_url.mjs';

function resolveExternalHomeEndpoint(env, source) {
  const connection = resolveDevServerConnection({ flags: new Set(['--no-server']), kv: new Map(), env });
  const url = new URL(connection.internalServerUrl);
  return {
    port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
    runtimePort: null,
    internalServerUrl: connection.internalServerUrl,
    publicServerUrl: connection.publicServerUrl,
    source,
  };
}

/** A verified running endpoint wins over the selected Stack's retained configuration. */
export async function resolveStackServerEndpoint({
  env = process.env,
  stackName = getStackName(env),
  runtimeState,
  defaultPort = 3005,
  trustOptions = {},
} = {}) {
  const { baseDir, envPath: retainedEnvPath } = resolveStackEnvPath(stackName, env);
  const isForeignStackEnv = Boolean(env.HAPPIER_STACK_STACK && env.HAPPIER_STACK_STACK !== stackName);
  const envPath = isForeignStackEnv ? retainedEnvPath : resolveActiveStackEnvFilePath(stackName, env);
  const runtimePath = env.HAPPIER_STACK_STACK === stackName && env.HAPPIER_STACK_RUNTIME_STATE_PATH
    ? env.HAPPIER_STACK_RUNTIME_STATE_PATH : join(baseDir, 'stack.runtime.json');
  const state = runtimeState === undefined ? await readStackRuntimeStateFile(runtimePath) : runtimeState;
  const trustContext = {
    stackName, envPath, cliHomeDir: !isForeignStackEnv && env.HAPPIER_STACK_CLI_HOME_DIR || join(baseDir, 'cli'),
  };
  // Daemon-only hosts have no local server listener. Startup publishes the
  // connection it actually admitted, including the forwarded/external URL.
  if (state?.serverConnection && await hasTrustedStackRuntimeLifecycle(state, trustContext, trustOptions)) {
    return resolveExternalHomeEndpoint({
      HAPPIER_SERVER_URL: state.serverConnection.internalServerUrl,
      HAPPIER_PUBLIC_SERVER_URL: state.serverConnection.publicServerUrl,
    }, 'runtime');
  }
  const runtimePort = await resolveTrustedStackRuntimeServerPort(state, trustContext, trustOptions);
  if (runtimePort === null) {
    // Named Stack Auth may run before any process can publish a connection.
    // Only the selected Stack's configuration can select a Home here.
    const stackEnv = await readEnvObjectFromFile(envPath);
    if (stackEnv.HAPPIER_SERVER_URL?.trim()) {
      return resolveExternalHomeEndpoint(stackEnv, 'env');
    }
  }
  const configuredPort = resolveServerPortFromEnv({ env, defaultPort: null });
  const port = runtimePort ?? configuredPort ?? await readPinnedServerPortFromEnvFile(envPath) ?? defaultPort;
  return { port, runtimePort, internalServerUrl: port ? `http://127.0.0.1:${port}` : null };
}

function readStackEnvRaw({ env, stackName }) {
  try {
    const envPath = resolveActiveStackEnvFilePath(stackName, env);
    if (!envPath || !existsSync(envPath)) return null;
    return readFileSync(envPath, 'utf-8');
  } catch {
    return null;
  }
}

function stackEnvExplicitlySetsPublicUrl(stackEnvRaw) {
  try {
    return typeof stackEnvRaw === 'string' &&
      (/^HAPPIER_PUBLIC_SERVER_URL=/m.test(stackEnvRaw) || /^HAPPIER_STACK_SERVER_URL=/m.test(stackEnvRaw));
  } catch {
    return false;
  }
}

function stackEnvExplicitlySetsWebappUrl(stackEnvRaw) {
  try {
    return typeof stackEnvRaw === 'string' && /^HAPPIER_WEBAPP_URL=/m.test(stackEnvRaw);
  } catch {
    return false;
  }
}

export function getPublicServerUrlEnvOverride({ env = process.env, serverPort, stackName = null } = {}) {
  const name =
    (stackName ?? '').toString().trim() ||
    (env.HAPPIER_STACK_STACK ?? '').toString().trim() ||
    getStackName(env);
  const defaultPublicUrl = `http://localhost:${serverPort}`;
  const stackEnvRaw = readStackEnvRaw({ env, stackName: name });

  let envPublicUrl =
    (env.HAPPIER_PUBLIC_SERVER_URL ?? '').toString().trim() ||
    (env.HAPPIER_STACK_SERVER_URL ?? '').toString().trim() ||
    '';
  envPublicUrl = normalizeUrlNoTrailingSlash(envPublicUrl);

  // Safety: when a stack env file is in play, it is authoritative for public URL overrides.
  // This prevents a stale machine-level HAPPIER_PUBLIC_SERVER_URL from leaking a different stack's
  // share URL into localhost-oriented auth/dev flows.
  if (envPublicUrl && !stackEnvExplicitlySetsPublicUrl(stackEnvRaw)) {
    envPublicUrl = '';
  }

  return { defaultPublicUrl, envPublicUrl, publicServerUrl: envPublicUrl || defaultPublicUrl };
}

export function getWebappUrlEnvOverride({ env = process.env, stackName = null } = {}) {
  const name =
    (stackName ?? '').toString().trim() ||
    (env.HAPPIER_STACK_STACK ?? '').toString().trim() ||
    getStackName(env);
  const stackEnvRaw = readStackEnvRaw({ env, stackName: name });

  let envWebappUrl = (env.HAPPIER_WEBAPP_URL ?? '').toString().trim() || '';

  // Safety: ignore a global HAPPIER_WEBAPP_URL unless it was explicitly set in the stack env file.
  // This prevents surprising launches of the hosted app due to shell env leakage.
  if (envWebappUrl && !stackEnvExplicitlySetsWebappUrl(stackEnvRaw)) {
    envWebappUrl = '';
  }

  return { envWebappUrl };
}

// The stack-owned canonical server origin: the stable identity a stack's server signs and verifies
// auth audiences against. It is deliberately distinct from the public ingress URL, which is inferred
// per start (Tailscale/relay/LAN) and therefore mutable. The explicit canonical URL wins, followed by
// an explicit operator public URL and then the stack's own stable localhost origin.
export async function resolveStackCanonicalServerUrl({
  env = process.env,
  serverPort,
  stackName = null,
  envPublicUrl = null,
} = {}) {
  const explicitCanonicalUrl = normalizeUrlNoTrailingSlash(
    String(env.HAPPIER_CANONICAL_SERVER_URL ?? '').trim(),
  );
  if (explicitCanonicalUrl) return explicitCanonicalUrl;
  const name =
    (stackName ?? '').toString().trim() ||
    (env.HAPPIER_STACK_STACK ?? '').toString().trim() ||
    getStackName(env);
  const explicitPublicUrl = normalizeUrlNoTrailingSlash(
    String(
      envPublicUrl ?? getPublicServerUrlEnvOverride({ env, serverPort, stackName: name }).envPublicUrl ?? '',
    ).trim(),
  );
  if (explicitPublicUrl) return explicitPublicUrl;

  const host = await preferStackLocalhostHost({ stackName: name, env });
  return normalizeUrlNoTrailingSlash(`http://${host || 'localhost'}:${serverPort}`);
}

export async function resolveServerUrls({ env = process.env, serverPort, allowEnable = true } = {}) {
  if (serverPort == null) {
    const endpoint = await resolveStackServerEndpoint({ env });
    if (endpoint.publicServerUrl) {
      return { serverPort: endpoint.port, internalServerUrl: endpoint.internalServerUrl,
        defaultPublicUrl: endpoint.publicServerUrl, envPublicUrl: endpoint.publicServerUrl,
        publicServerUrl: endpoint.publicServerUrl, publicServerUrlSource: endpoint.source,
        canonicalServerUrl: await resolveStackCanonicalServerUrl({
          env, serverPort: endpoint.port, envPublicUrl: endpoint.publicServerUrl,
        }) };
    }
    serverPort = endpoint.port;
  }
  const internalServerUrl = `http://127.0.0.1:${serverPort}`;
  const stackName =
    (env.HAPPIER_STACK_STACK ?? '').toString().trim() ||
    getStackName(env);
  const { defaultPublicUrl, envPublicUrl } = getPublicServerUrlEnvOverride({ env, serverPort });
  await import('../env/env.mjs');
  const resolved = await resolvePublicServerUrl({
    internalServerUrl,
    defaultPublicUrl,
    envPublicUrl,
    allowEnable,
    stackName,
    env,
  });
  const publicServerUrl = normalizeUrlNoTrailingSlash(
    await preferStackLocalhostUrl(resolved.publicServerUrl, { stackName })
  );
  const canonicalServerUrl = await resolveStackCanonicalServerUrl({
    env,
    serverPort,
    stackName,
    envPublicUrl,
  });
  return {
    serverPort,
    internalServerUrl,
    defaultPublicUrl,
    envPublicUrl,
    publicServerUrl,
    publicServerUrlSource: resolved.source,
    canonicalServerUrl,
  };
}

export { resolveServerPortFromEnv };
