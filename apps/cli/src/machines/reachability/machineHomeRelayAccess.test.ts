import { createServer } from 'node:http';
import { resolveRelayRuntimeDefaults } from '@happier-dev/cli-common/firstPartyRuntime';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createBuiltinRelayAccessSelection } from '@happier-dev/cli-common/relayAccess/catalog';
import { readLocalRelayAccessConfig, writeLocalRelayAccessConfig, type RelayAccessCommandRunner } from '@happier-dev/cli-common/relayAccess';
import { applyMachineHomeRelayAccess, readMachineHomeRelayAccess, readMachineHomeRelayTarget } from './machineHomeRelayAccess';
import { createReachabilityProviderHost } from './reachabilityProviderHost';

const route = { ownerId: 'fixture-home', hostname: 'box.tailnet.ts.net', httpsPort: 443, path: '/', upstream: 'http://127.0.0.1:3005' };
const selection = createBuiltinRelayAccessSelection('tailscaleFunnel');
let homeDir: string;
beforeEach(async () => { homeDir = await mkdtemp(join(tmpdir(), 'happier-home-relay-')); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(homeDir, { recursive: true, force: true }); });

/** Only the native process is replaced; provider, codecs and the saved record are real. */
function relay(handlers: Readonly<Record<string, string>>, isPublic: boolean, stopped = false, options: { dnsName?: string | null; formerName?: boolean } = {}) {
  const address = `${route.hostname}:443`;
  const config = JSON.stringify({ TCP: { 443: { HTTPS: true } }, ...(isPublic ? { AllowFunnel: { [address]: true } } : {}),
    Web: { ...(options.formerName ? { 'old.tailnet.ts.net:443': { Handlers: { '/files': { Path: '/private' } } } } : {}), [address]: { Handlers: Object.fromEntries(Object.entries(handlers).map(([path, Proxy]) => [path, { Proxy }])) } } });
  const status = [`https://${route.hostname} (${isPublic ? 'Funnel on' : 'tailnet only'})`,
    ...Object.entries(handlers).map(([path, target]) => `|-- ${path} proxy ${target}`)].join('\n');
  const changes: string[][] = [];
  const runCommand: RelayAccessCommandRunner = async ({ command, args }) => {
    const isStatus = args.includes('status');
    if (!isStatus) changes.push([...args]);
    return { command, args, exitCode: stopped ? 1 : 0, stderr: stopped ? 'failed to connect to local tailscaled' : '', stdout: args[0] === 'status'
      ? JSON.stringify({ BackendState: 'Running', Self: { DNSName: options.dnsName === undefined ? route.hostname + '.' : options.dnsName } })
      : args.includes('--json') ? config : isStatus ? status : '' };
  };
  const providers = createReachabilityProviderHost({
    // A builtin provider needs no contribution; the registry is only looked at for plugins.
    runtimeRegistry: { contributes: {} } as unknown as Parameters<typeof createReachabilityProviderHost>[0]['runtimeRegistry'],
    context: {}, target: { machineId: 'box' }, parent: { actionId: 'machines.reachability.configure', requestId: 'request-1' },
    isCurrent: async () => true,
    native: { env: { HAPPIER_TAILSCALE_BIN: '/fixture/tailscale' }, upstreamUrl: null, runCommand },
  });
  return { providers, changes };
}

it('refuses before changing anything when public access would also open somebody\'s private service', async () => {
  const { providers, changes } = relay({ '/files': 'http://127.0.0.1:9999' }, false);
  expect(await applyMachineHomeRelayAccess({ target: { route, currentSelection: null }, selection, providers, homeDir }))
    .toEqual({ ok: false, errorCode: 'tailscale_root_slot_conflict', error: 'tailscale_root_slot_conflict', effectAttempted: false });
  expect(changes).toEqual([]);
  expect(await readLocalRelayAccessConfig(homeDir)).toBeNull();
});

it('refuses private access while the internet reaches the address, and says so when it was saved before', async () => {
  const serve = createBuiltinRelayAccessSelection('tailscaleServe');
  const { providers, changes } = relay({ '/': route.upstream }, true);
  expect(await applyMachineHomeRelayAccess({ target: { route, currentSelection: null }, selection: serve, providers, homeDir }))
    .toMatchObject({ ok: false, errorCode: 'tailscale_funnel_open', effectAttempted: false });
  expect(await readLocalRelayAccessConfig(homeDir)).toBeNull();
  expect(await readMachineHomeRelayAccess({ route, currentSelection: serve, currentRoute: route }, providers))
    .toMatchObject({ status: { state: 'error', details: { code: 'tailscale_funnel_open' } } });
  expect(changes).toEqual([]);
});

it('says nothing was changed when Tailscale is stopped', async () => {
  const { providers, changes } = relay({}, false, true);
  expect(await applyMachineHomeRelayAccess({ target: { route, currentSelection: null }, selection, providers, homeDir }))
    .toMatchObject({ ok: false, errorCode: 'tailscale_not_running', effectAttempted: false });
  expect(changes).toEqual([]);
});

it('turns the wanted route on again beside a service that is public already', async () => {
  const { providers, changes } = relay({ '/': route.upstream, '/files': 'http://127.0.0.1:9999' }, true);
  await writeLocalRelayAccessConfig(homeDir, { selection, route });
  expect(await applyMachineHomeRelayAccess({ target: { route, currentSelection: selection, currentRoute: route }, selection, providers, homeDir }))
    .toMatchObject({ ok: true, status: 'applied', relayAccess: { status: { state: 'enabled', shareUrl: `https://${route.hostname}` } } });
  expect(changes).toEqual([['funnel', '--bg', route.upstream]]);
  expect(await readLocalRelayAccessConfig(homeDir)).toEqual({ selection, route });
});

it('refuses an invalid LAN address without replacing the saved working address', async () => {
  const { providers } = relay({}, false);
  const working = createBuiltinRelayAccessSelection('lan', { url: 'https://127.0.0.1:34129/Relay' });
  const saved = { selection: working, route };
  const invalid = { ...working, config: { url: '127.0.0.1:34130' } };
  await writeLocalRelayAccessConfig(homeDir, saved);

  expect.soft(await applyMachineHomeRelayAccess({ target: { route, currentSelection: working, currentRoute: route },
    selection: invalid, providers, homeDir })).toMatchObject({ ok: false, errorCode: 'invalid_access_provider_selection' });
  expect(await readLocalRelayAccessConfig(homeDir)).toEqual(saved);
});

it('can disable a LAN address saved before validation', async () => {
  const { providers } = relay({}, false);
  const old = { provider: { kind: 'builtin' as const, id: 'lan' }, config: { url: '127.0.0.1:34130' }, credentialRefs: [] };
  await writeLocalRelayAccessConfig(homeDir, { selection: old, route });

  expect(await applyMachineHomeRelayAccess({ target: { route, currentSelection: old, currentRoute: route }, selection: null,
    providers, homeDir })).toMatchObject({ ok: true, relayAccess: { configured: false } });
  expect(await readLocalRelayAccessConfig(homeDir)).toBeNull();
});

async function withInstalledHome(run: (upstream: string) => Promise<void>) {
  const listener = createServer((request, response) => {
    if (request.url !== '/v1/features') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_fixture_home' } },
    }));
  });
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Expected an HTTP listener');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', homeDir);
    const defaults = resolveRelayRuntimeDefaults({ platform: process.platform, mode: 'user', channel: 'stable', homeDir });
    await mkdir(defaults.installRoot, { recursive: true });
    await writeFile(join(defaults.installRoot, 'self-host-state.json'), JSON.stringify({ version: '0.3.0', baseUrl }));
    await run(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  }
}

it.each([
  { label: 'without a typed hostname', hostname: undefined, dnsName: undefined },
  { label: 'without an observed Tailscale name', hostname: undefined, dnsName: null },
  { label: 'with a typed hostname', hostname: 'typed.example.test', dnsName: undefined },
])('protects the real Home listener $label', async ({ hostname, dnsName }) => {
  await withInstalledHome(async upstream => {
    const target = await readMachineHomeRelayTarget({
      demand: { relay: { mode: 'user', channel: 'stable' }, hostname }, homeIdentity: 'srv_fixture_home', homeDir,
    });
    expect(target?.route).toMatchObject({ upstream, hostname: hostname ?? '127.0.0.1' });
    if (!target) throw new Error('Expected an installed Home');
    const { providers, changes } = relay({ '/files': 'http://127.0.0.1:9999' }, false, false, { dnsName });
    expect(await applyMachineHomeRelayAccess({ target, selection, providers, homeDir }))
      .toMatchObject({ ok: false, errorCode: 'tailscale_root_slot_conflict', effectAttempted: false });
    expect(changes).toEqual([]);
    expect(await readLocalRelayAccessConfig(homeDir)).toBeNull();
  });
});

it.each(['127.0.0.1', 'localhost'])('turns off what a command on this computer opened (%s)', async host => {
  await withInstalledHome(async home => {
    const upstream = home.replace('127.0.0.1', host);
    // A command names no Home; the address it opened leads to this one.
    const opened = { hostname: '127.0.0.1', httpsPort: 443, path: '/', upstream };
    await writeLocalRelayAccessConfig(homeDir, { selection, route: opened });
    const target = await readMachineHomeRelayTarget({
      demand: { relay: { mode: 'user', channel: 'stable' } }, homeIdentity: 'srv_fixture_home', homeDir,
    });
    expect(target?.currentRoute).toEqual({ ownerId: 'srv_fixture_home', ...opened });
    if (!target) throw new Error('Expected an installed Home');
    const { providers, changes } = relay({ '/': upstream }, true);
    expect(await applyMachineHomeRelayAccess({ target, selection: null, providers, homeDir })).toMatchObject({ ok: true });
    expect(changes).toEqual([['funnel', '--https=443', '--set-path=/', 'off']]);
  });
});

it('can enable beside Happier transfer and a private mount at a former name', async () => {
  const { providers, changes } = relay({ '/': route.upstream, '/__happier/transfer': 'http://127.0.0.1:46001' }, false, false,
    { formerName: true });
  expect(await applyMachineHomeRelayAccess({ target: { route, currentSelection: null }, selection, providers, homeDir }))
    .toMatchObject({ ok: true, status: 'applied' });
  expect(changes).toEqual([['funnel', '--bg', route.upstream]]);
});
