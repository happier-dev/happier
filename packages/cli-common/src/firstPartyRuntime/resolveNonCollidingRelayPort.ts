import { createServer } from 'node:net';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { PUBLIC_RELEASE_RING_IDS, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

import { resolveLocalRelayRuntimeDefaults } from './relayRuntime.js';
import { parseEnvText } from './selfHostServerEnv.js';

const MAX_EPHEMERAL_PORT_ATTEMPTS = 10;

async function readRelayPortForChannel(params: Readonly<{
  platform: NodeJS.Platform;
  mode: 'user' | 'system';
  channel: PublicReleaseRingId;
  homeDir: string;
  installRoot?: string;
}>): Promise<number | null> {
  const defaults = await resolveLocalRelayRuntimeDefaults({
    platform: params.platform,
    mode: params.mode,
    channel: params.channel,
    homeDir: params.homeDir,
  });
  if (defaults.installRoot === params.installRoot) return null;
  const envPath = join(defaults.configDir, 'server.env');
  if (!existsSync(envPath)) return null;
  const text = await readFile(envPath, 'utf8').catch(() => '');
  const port = Number.parseInt(String(parseEnvText(text).PORT ?? '').trim(), 10);
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null;
}

export async function readSiblingRelayPorts(params: Readonly<{
  platform: NodeJS.Platform;
  mode: 'user' | 'system';
  channel: PublicReleaseRingId;
  homeDir: string;
  installRoot?: string;
}>): Promise<ReadonlySet<number>> {
  const ports = new Set<number>();
  for (const channel of PUBLIC_RELEASE_RING_IDS) {
    if (channel === params.channel) continue;
    const port = await readRelayPortForChannel({ ...params, channel });
    if (port !== null) ports.add(port);
  }
  return ports;
}

async function pickEphemeralLocalhostPort(): Promise<number | null> {
  return await new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(null));
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : null;
      server.close(() => resolve(port));
    });
  });
}

export async function isLocalRelayPortBindable(params: Readonly<{
  host: string;
  port: number;
}>): Promise<boolean> {
  return await new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(params.port, params.host, () => {
      server.close(() => resolve(true));
    });
  });
}

export async function resolveNonCollidingRelayPort(params: Readonly<{
  platform: NodeJS.Platform;
  mode: 'user' | 'system';
  channel: PublicReleaseRingId;
  homeDir: string;
  defaultPort: number;
  configuredPort: number | null;
  explicitConfiguredPort?: boolean;
  installRoot?: string;
}>): Promise<number> {
  const siblingPorts = await readSiblingRelayPorts(params);
  // A configured port may currently be held by this runtime because update planning happens
  // before its service is stopped. Preserve that durable identity here; service convergence and
  // health checks report an unrelated-process conflict after the incumbent has been stopped.
  if (params.configuredPort !== null) {
    if (!siblingPorts.has(params.configuredPort)) return params.configuredPort;
    const configurationKind = params.explicitConfiguredPort === true ? 'Explicit' : 'Persisted';
    throw new Error(
      `${configurationKind} Home PORT=${params.configuredPort} collides with another Home installed on this computer. `
      + 'Choose a different --env PORT=<free-port> or uninstall the other Home first.',
    );
  }

  if (!siblingPorts.has(params.defaultPort) && await isLocalRelayPortBindable({
    host: '127.0.0.1',
    port: params.defaultPort,
  })) {
    return params.defaultPort;
  }

  for (let attempt = 0; attempt < MAX_EPHEMERAL_PORT_ATTEMPTS; attempt += 1) {
    const candidate = await pickEphemeralLocalhostPort();
    if (candidate !== null && !siblingPorts.has(candidate)) return candidate;
  }

  throw new Error(
    `Unable to pick a Home port that does not collide with another Home installed on this computer `
    + `(siblings: ${[...siblingPorts].join(', ')}). Pass --env PORT=<free-port> to choose one explicitly.`,
  );
}
