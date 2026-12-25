import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createBuiltinRelayAccessSelection } from '@happier-dev/cli-common/relayAccess/catalog';
import { readLocalRelayAccessConfig, writeLocalRelayAccessConfig, type RelayAccessCommandRunner } from '@happier-dev/cli-common/relayAccess';
import { applyMachineHomeRelayAccess } from './machineHomeRelayAccess';
import { createReachabilityProviderHost } from './reachabilityProviderHost';

const route = { ownerId: 'fixture-home', hostname: 'box.tailnet.ts.net', httpsPort: 443, path: '/', upstream: 'http://127.0.0.1:3005' };
const selection = createBuiltinRelayAccessSelection('tailscaleFunnel');
let homeDir: string;
beforeEach(async () => { homeDir = await mkdtemp(join(tmpdir(), 'happier-home-relay-')); });
afterEach(async () => { await rm(homeDir, { recursive: true, force: true }); });

/** Only the native process is replaced; provider, codecs and the saved record are real. */
function relay(handlers: Readonly<Record<string, string>>, isPublic: boolean, stopped = false) {
  const address = `${route.hostname}:443`;
  const config = JSON.stringify({ TCP: { 443: { HTTPS: true } }, ...(isPublic ? { AllowFunnel: { [address]: true } } : {}),
    Web: { [address]: { Handlers: Object.fromEntries(Object.entries(handlers).map(([path, Proxy]) => [path, { Proxy }])) } } });
  const status = [`https://${route.hostname} (${isPublic ? 'Funnel on' : 'tailnet only'})`,
    ...Object.entries(handlers).map(([path, target]) => `|-- ${path} proxy ${target}`)].join('\n');
  const changes: string[][] = [];
  const runCommand: RelayAccessCommandRunner = async ({ command, args }) => {
    const isStatus = args.includes('status');
    if (!isStatus) changes.push([...args]);
    return { command, args, exitCode: stopped ? 1 : 0, stderr: stopped ? 'failed to connect to local tailscaled' : '', stdout: args.includes('--json') ? config : isStatus ? status : '' };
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

it('says nothing was changed when Tailscale is stopped', async () => {
  const { providers, changes } = relay({}, false, true);
  expect(await applyMachineHomeRelayAccess({ target: { route, currentSelection: null }, selection, providers, homeDir }))
    .toMatchObject({ ok: false, errorCode: 'provider_command_failed', effectAttempted: false });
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
