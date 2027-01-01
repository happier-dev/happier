import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect, isIP, isIPv4 } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { reserveAvailablePort } from '../network/reserveAvailablePort';
import { waitFor } from '../timing';
import { renderCaddyFixture, renderNginxFixture, renderTraefikFixture } from './renderStrictHomeGateway';
import { createStrictHomeGatewayPki, type FixtureKeys } from './strictHomeGatewayPki';

const execute = promisify(execFile);
const gatewayImages = {
  nginx: 'nginx:1.28.0-alpine@sha256:30f1c0d78e0ad60901648be663a710bdadf19e4c10ac6782c235200619158284',
  caddy: 'caddy:2.10.2-alpine@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d',
  traefik: 'traefik:v3.6.1@sha256:fd5932c796f7e2db9fd6bff485ef693d53797f0ee8ad03dc68aa424ea6f21958',
};

export type GatewayKind = keyof typeof gatewayImages;

function loopbackUpstream(input: string): string {
  const url = new URL(input);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)
    || !url.port || url.href !== `${url.origin}/`) {
    throw new Error('Strict Home QA upstream must be a dedicated loopback HTTP origin with an explicit port');
  }
  return `http://127.0.0.1:${url.port}`;
}

export async function createStrictHomeGatewayFixture(input: Readonly<{
  kind?: GatewayKind;
  homeUrl: string;
  ordinaryHomeUrl: string;
  webUrl?: string;
  ordinaryWebUrl?: string;
  host?: string;
  listenAddress?: string;
  protectedPort?: number;
  nginxForwardedFormat?: 'legacy_headers' | 'nginx_escaped_pem';
  includeMappingCollisionIdentity?: boolean;
  keys?: FixtureKeys;
  ordinaryHomeBrowserHandoff?: boolean;
}>) {
  const kind = input.kind ?? 'nginx';
  const address = input.listenAddress ?? '127.0.0.1';
  const host = input.host ?? (kind === 'caddy' && address === '127.0.0.1' ? 'localhost' : address);
  if (!isIPv4(address) || address === '0.0.0.0' || !/^[a-zA-Z0-9.-]+$/.test(host)) {
    throw new Error('Strict Home QA needs a named host and a specific IPv4 listen address');
  }
  if (kind === 'caddy' && isIP(host)) {
    throw new Error('The Caddy fixture needs a DNS name so HTTPS Host and TLS SNI match');
  }
  const target = {
    home: loopbackUpstream(input.homeUrl),
    web: input.webUrl && loopbackUpstream(input.webUrl),
  };
  const ordinary = {
    home: loopbackUpstream(input.ordinaryHomeUrl),
    web: input.ordinaryWebUrl && loopbackUpstream(input.ordinaryWebUrl),
  };
  const protectedPort = input.protectedPort ?? await reserveAvailablePort();
  if (!Number.isInteger(protectedPort) || protectedPort < 1024 || protectedPort > 65535) {
    throw new Error('Strict Home QA needs an unprivileged protected port');
  }
  const ordinaryPort = await reserveAvailablePort();
  const optionalPort = await reserveAvailablePort();
  const directory = await mkdtemp(join(tmpdir(), 'happier-strict-home-gateway-'));
  const containers: string[] = [];
  const docker = async (...args: string[]) => await execute('docker', args);
  async function stop() {
    await Promise.all(containers.map((id) => docker('container', 'rm', '--force', id)));
    containers.length = 0;
    await rm(directory, { recursive: true, force: true });
  }

  async function start(kind: GatewayKind, mount: string, filename: string, config: string, args: string[], ports: number[]) {
    await writeFile(join(mount, filename), config, { mode: 0o600 });
    const { stdout } = await docker('run', '--detach', '--network', 'host', '--volume', `${mount}:/fixture:ro`,
      '--label', 'happier.qa.fixture=strict-home-gateway', gatewayImages[kind], ...args);
    const id = stdout.trim();
    containers.push(id);
    try {
      await waitFor(async () => {
        if ((await docker('container', 'inspect', '--format', '{{.State.Running}}', id)).stdout.trim() !== 'true') {
          throw new Error(`${kind} gateway exited before listening`);
        }
        const ready = await Promise.all(ports.map((port) => new Promise<boolean>((resolve) => {
          const socket = connect({ port, host: address });
          socket.once('connect', () => { socket.destroy(); resolve(true); });
          socket.once('error', () => resolve(false));
        })));
        return ready.every(Boolean);
      }, { failFast: true, context: `${kind} fixture ports ${ports.join(', ')}` });
    } catch (error) {
      // Startup diagnostics can include configuration paths but this synthetic config contains no keys or credentials.
      const { stderr } = await docker('logs', '--tail', '12', id);
      throw new Error(`${kind} fixture startup failed: ${stderr.trim()}`, { cause: error });
    }
    return id;
  }

  try {
    const pki = await createStrictHomeGatewayPki(directory, host, input.includeMappingCollisionIdentity, input.keys);
    const { gatewayDirectory } = pki;
    const nginx = await start('nginx', gatewayDirectory, 'nginx.conf', renderNginxFixture({
      address, protectedPort: kind === 'nginx' ? protectedPort : undefined,
      optionalPort, ordinaryPort, nginxForwardedFormat: input.nginxForwardedFormat, target, ordinary,
      ordinaryHomeBrowserHandoff: input.ordinaryHomeBrowserHandoff,
    }), ['nginx', '-g', 'daemon off;', '-c', '/fixture/nginx.conf'],
    kind === 'nginx' ? [protectedPort, optionalPort, ordinaryPort] : [optionalPort, ordinaryPort]);
    if (kind === 'caddy') {
      await start(kind, gatewayDirectory, 'Caddyfile', renderCaddyFixture(host, address, protectedPort, target),
        ['caddy', 'run', '--config', '/fixture/Caddyfile', '--adapter', 'caddyfile'], [protectedPort]);
    }
    if (kind === 'traefik') {
      await start(kind, gatewayDirectory, 'traefik.yaml', renderTraefikFixture(target), [
        `--entrypoints.protected.address=${address}:${protectedPort}`,
        '--providers.file.filename=/fixture/traefik.yaml',
        '--providers.file.watch=false',
      ], [protectedPort]);
    }

    return {
      kind,
      images: kind === 'nginx' ? [gatewayImages.nginx] : [gatewayImages.nginx, gatewayImages[kind]],
      observationsContainer: nginx,
      serverCaPath: pki.serverCaPath,
      passwordFile: pki.passwordFile,
      malformedPkcs12Path: pki.malformedPkcs12Path,
      identities: pki.identities,
      origins: {
        protected: `https://${host}:${protectedPort}`,
        optional: `https://${host}:${optionalPort}`,
        ordinary: `https://${host}:${ordinaryPort}`,
      },
      async observations() {
        const { stdout } = await docker('logs', nginx);
        return stdout.split('\n').filter((line) => line.startsWith('{')).map((line): unknown => JSON.parse(line));
      },
      stop,
    };
  } catch (error) {
    try {
      await stop();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Strict Home QA failed to start and clean up');
    }
    throw error;
  }
}
