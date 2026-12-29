import { describe, expect, it } from 'vitest';
import type { LocalRelayAccessConfig } from '../../relayAccess/localConfig.js';
import type { RelayAccessConfig, RelayAccessCommandRunner, RelayAccessExecutionContext } from '../../relayAccess/types.js';
import { RelayAccessTaskSnapshotV1Schema } from '@happier-dev/protocol/system/tasks/relayAccessConfigV1';
import { getRelayAccessProvider, createBuiltinRelayAccessSelection as selection } from '../../relayAccess/registry.js';
import { TailscaleCommandError } from '../../tailscale/index.js';
import { createSystemTasksRunner } from '../interactiveTaskKinds.js';
import {
  createRelayAccessConfigureTaskKind, createRelayAccessDisableTaskKind,
  createRelayAccessStatusTaskKind, parseRelayAccessConfigureParams,
} from './relayAccessKinds.js';

const target = { kind: 'local' } as const;
const noPrompt = async (): Promise<never> => { throw new Error('Relay access should not prompt'); };
const accountRefs = [{ purpose: 'tunnel.manage', credentialRef: { kind: 'connectedAccount',
  account: { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'account-a' } } }] as const;

describe('relay access shared system task kinds', () => {
  it.each(['status', 'configure'] as const)('returns a credential-free terminal %s snapshot without changing persisted LAN input', async operation => {
    const config = selection('lan', { url: 'https://user:password@relay.example.test:8443/relay?token=relay-query-secret#relay-fragment-secret' });
    let persisted: RelayAccessConfig | null = config;
    const deps = { getProvider: getRelayAccessProvider, createExecutionContext: () => ({ env: {}, upstreamUrl: null }) };
    const kind = operation === 'status'
      ? createRelayAccessStatusTaskKind({ ...deps, readConfig: async () => persisted && { selection: persisted } })
      : createRelayAccessConfigureTaskKind({ ...deps, readConfig: async () => persisted && { selection: persisted }, writeConfig: async ({ config: next }) => { persisted = next; } });
    const taskKind = `relay.access.${operation}.v1`;
    const runner = createSystemTasksRunner({ kinds: { [taskKind]: kind } });
    await runner.start({ taskId: 'lan', kind: taskKind,
      params: operation === 'status' ? { target } : { target, config } });
    const result = await runner.wait({ taskId: 'lan' });
    expect(result).toEqual({ protocolVersion: 1, taskId: 'lan', ok: true, data: {
      configured: true, providerId: 'lan',
      selection: selection('lan', { url: 'https://relay.example.test:8443/relay' }),
      status: { state: 'enabled', shareUrl: 'https://relay.example.test:8443/relay', details: null },
    } });
    if (result?.ok) expect(RelayAccessTaskSnapshotV1Schema.safeParse(result.data).success).toBe(true);
    expect(JSON.stringify(result)).not.toContain('password');
    expect(persisted).toEqual(config);
  });

  it('admits descriptor-owned configuration and exact references, refusing legacy identities and raw values', () => {
    for (const config of [selection('localOnly'), selection('lan', { url: 'http://localhost:3000' }),
      selection('tailscaleServe'), selection('tailscaleFunnel'),
      selection('cloudflareNamed', { hostname: 'relay.example.test' }, [...accountRefs])]) {
      expect(parseRelayAccessConfigureParams({ target, config }).config).toEqual(config);
    }
    for (const config of [{ providerId: 'tailscaleServe' },
      { provider: { kind: 'builtin', id: 'cloudflareNamed' }, config: { hostname: 'relay.example.test', token: 'private-token' }, credentialRefs: [] },
      { provider: { kind: 'builtin', id: 'lan' }, config: { url: 'https://relay.test', hostname: 'wrong-field' }, credentialRefs: [] }]) {
      expect(() => parseRelayAccessConfigureParams({ target, config })).toThrow();
    }
    expect(() => parseRelayAccessConfigureParams({ target, providerId: 'lan',
      config: selection('lan', { url: 'https://relay.test' }) })).toThrow();
  });

  it.each(['relay.example.test:3000', 'ftp://relay.example.test:3000'])('refuses LAN address %s before replacing the saved choice', async url => {
    const saved = selection('lan', { url: 'http://127.0.0.1:3000' });
    let persisted: RelayAccessConfig | null = saved;
    const kind = createRelayAccessConfigureTaskKind({
      readConfig: async () => persisted && { selection: persisted },
      writeConfig: async ({ config }) => { persisted = config; },
      getProvider: getRelayAccessProvider,
      createExecutionContext: () => ({ env: {}, upstreamUrl: null }),
    });
    const config = { ...saved, config: { url } };

    await expect(kind.run({ params: { target, config }, emit: () => {}, prompt: noPrompt }))
      .rejects.toMatchObject({ code: 'invalid_params' });
    expect(persisted).toEqual(saved);
  });

  it('reports desired Cloudflare references as unverified rather than inventing reachable service evidence', async () => {
    const config = selection('cloudflareNamed', { hostname: 'relay.example.test' }, [...accountRefs]);
    let persisted: RelayAccessConfig | null = null;
    const kind = createRelayAccessConfigureTaskKind({
      readConfig: async () => null,
      writeConfig: async ({ config: next }) => { persisted = next; },
      getProvider: getRelayAccessProvider, createExecutionContext: () => ({ env: {}, upstreamUrl: null }),
    });
    const result = await kind.run({ params: { target, config }, emit: () => {}, prompt: noPrompt });
    expect(result).toEqual({ configured: true, providerId: 'cloudflareNamed', selection: config,
      status: { state: 'unknown', shareUrl: null, details: { reason: 'connector_verification_required' } } });
    expect(persisted).toEqual(config);
  });

  it('preserves native approval outcomes through the real Tailscale codec and command budget', async () => {
    const config = selection('tailscaleServe');
    const controller = new AbortController();
    let persisted: RelayAccessConfig | null = null;
    const requests: Parameters<RelayAccessCommandRunner>[0][] = [];
    // The only fake is the OS command boundary: native status text and command failure.
    const runCommand: RelayAccessCommandRunner = async request => {
      requests.push(request);
      const base = { command: request.command, args: request.args, exitCode: 0, stdout: '', stderr: '' };
      if (request.args.join(' ') === 'serve status') return base;
      if (request.args.join(' ') === 'serve --bg http://127.0.0.1:3005') {
        throw new TailscaleCommandError('approval required', { ...base, exitCode: 1,
          stderr: 'To enable Serve, visit https://login.tailscale.com/f/serve?node=node-123' });
      }
      throw new Error('Unexpected native command');
    };
    const kind = createRelayAccessConfigureTaskKind({
      readConfig: async () => null,
      writeConfig: async ({ config: next }) => { persisted = next; },
      getProvider: getRelayAccessProvider,
      createExecutionContext: ({ upstreamUrl }) => ({ env: { HAPPIER_TAILSCALE_BIN: '/test/tailscale' }, upstreamUrl, runCommand }),
    });
    const result = await kind.run({ params: { target, config, upstreamUrl: 'http://127.0.0.1:3005' },
      signal: controller.signal, emit: () => {}, prompt: noPrompt });
    expect(result).toEqual({ configured: true, providerId: 'tailscaleServe', selection: config,
      status: { state: 'needs_auth', shareUrl: null, details: {
        reason: 'tailscale_serve_approval_required', approvalUrl: 'https://login.tailscale.com/f/serve?node=node-123' } } });
    expect(persisted).toEqual(config);
    expect(requests.every(request => request.signal === controller.signal && Number(request.timeoutMs) > 0)).toBe(true);
  });

  it.each([
    { name: 'another method while an address is open', saved: { selection: selection('tailscaleFunnel') }, next: 'lan', allowed: false },
    { name: 'the same method while it is open at another address', next: 'tailscaleFunnel', allowed: false,
      saved: { selection: selection('tailscaleFunnel'), route: { ownerId: 'home', hostname: 'machine.tailnet.ts.net', httpsPort: 8443, path: '/', upstream: 'http://127.0.0.1:3005' } } },
    { name: 'the same method again', saved: { selection: selection('tailscaleFunnel') }, next: 'tailscaleFunnel', allowed: true },
    { name: 'a method that opened nothing', saved: { selection: selection('lan', { url: 'https://old.lan.test' }) }, next: 'lan', allowed: true },
  ] as const)('configures over $name (allowed=$allowed)', async ({ saved, next, allowed }) => {
    const config = selection(next, next === 'lan' ? { url: 'https://new.lan.test' } : undefined);
    const commands: string[][] = [];
    const written: (RelayAccessConfig | null)[] = [];
    const kind = createRelayAccessConfigureTaskKind({
      readConfig: async () => saved, writeConfig: async ({ config: value }) => { written.push(value); }, getProvider: getRelayAccessProvider,
      createExecutionContext: ({ upstreamUrl }) => ({ env: { HAPPIER_TAILSCALE_BIN: '/test/tailscale' }, upstreamUrl,
        runCommand: async request => {
          commands.push([...request.args]);
          return { command: request.command, args: request.args, exitCode: 0, stderr: '', stdout: request.args[0] === 'status'
            ? '{"BackendState":"Running","Self":{"DNSName":"machine.tailnet.ts.net."}}' : request.args.includes('--json') ? 'null' : '' };
        } }),
    });
    const pending = kind.run({ params: { target, config, upstreamUrl: 'http://127.0.0.1:3005' }, emit: () => {}, prompt: noPrompt });
    if (allowed) {
      await pending;
      expect(written).toEqual([config]);
    } else {
      await expect(pending).rejects.toMatchObject({ code: 'provider_conflict' });
      expect({ written, commands }).toEqual({ written: [], commands: [] });
    }
  });

  it.each([
    { name: 'nothing', saved: null },
    { name: 'the same method with its address', saved: { selection: selection('tailscaleServe'),
      route: { ownerId: 'home', hostname: 'machine.tailnet.ts.net', httpsPort: 443, path: '/', upstream: 'http://127.0.0.1:3005' } } },
    { name: 'a method that opened nothing', saved: { selection: selection('lan', { url: 'https://old.lan.test' }) } },
  ])('keeps what was saved before when the method refuses untouched ($name)', async ({ saved }) => {
    let persisted: unknown = saved;
    const commands: string[] = [];
    const kind = createRelayAccessConfigureTaskKind({
      readConfig: async () => saved,
      writeConfig: async ({ config, route }) => { persisted = config && { selection: config, ...(route ? { route } : {}) }; },
      getProvider: getRelayAccessProvider,
      createExecutionContext: ({ upstreamUrl }) => ({ env: { HAPPIER_TAILSCALE_BIN: '/test/tailscale' }, upstreamUrl,
        runCommand: async request => {
          commands.push(request.args.join(' '));
          return { command: request.command, args: request.args, exitCode: 0, stderr: '',
            stdout: 'https://machine.tailnet.ts.net (Funnel on)\n|-- / proxy http://127.0.0.1:3005\n' };
        } }),
    });
    await expect(kind.run({ params: { target, config: selection('tailscaleServe'), upstreamUrl: 'http://127.0.0.1:3005' }, emit: () => {}, prompt: noPrompt }))
      .rejects.toMatchObject({ code: 'tailscale_funnel_open', message: expect.stringContaining('https://machine.tailnet.ts.net') });
    expect(persisted).toEqual(saved);
    expect(commands).toEqual(['serve status']);
  });

  it.each(['tailscaleServe', 'tailscaleFunnel'] as const)('turns off only the address it opened (%s)', async providerId => {
    const upstream = 'http://127.0.0.1:3005';
    let root: string | null = null;
    let saved: LocalRelayAccessConfig | null = null;
    const deps = {
      readConfig: async () => saved,
      writeConfig: async ({ config, route }: { config: RelayAccessConfig | null; route?: LocalRelayAccessConfig['route'] }) => {
        saved = config && { selection: config, ...(route ? { route } : {}) };
      },
      getProvider: getRelayAccessProvider,
      createExecutionContext: ({ upstreamUrl }: { upstreamUrl: string | null }) => ({ env: { HAPPIER_TAILSCALE_BIN: '/test/tailscale' }, upstreamUrl,
        runCommand: async request => {
          const { command, args } = request;
          if (args[1] === '--bg') root = args[2]!;
          if (args.at(-1) === 'off') root = null;
          const address = 'machine.tailnet.ts.net';
          return { command, args, exitCode: 0, stderr: '', stdout: args[0] === 'status'
            ? `{"BackendState":"Running","Self":{"DNSName":"${address}."}}`
            : args.includes('--json') ? 'null' : args[1] === 'status' && root ? `https://${address} (${args[0] === 'funnel' ? 'Funnel on' : 'tailnet only'})\n|-- / proxy ${root}\n` : '' };
        } } satisfies RelayAccessExecutionContext),
    };
    const io = { emit: () => {}, prompt: noPrompt };
    const configure = async (config: RelayAccessConfig = selection(providerId)) =>
      await createRelayAccessConfigureTaskKind(deps).run({ ...io, params: { target, config, upstreamUrl: upstream } });
    const disable = async () => await createRelayAccessDisableTaskKind(deps).run({ ...io, params: { target } });
    expect(await configure()).toMatchObject({ status: { state: 'enabled', shareUrl: 'https://machine.tailnet.ts.net' } });
    root = 'http://127.0.0.1:9999';
    const kept = saved;
    await expect(disable()).rejects.toMatchObject({ code: 'tailscale_root_slot_conflict' });
    expect({ root, saved }).toEqual({ root: 'http://127.0.0.1:9999', saved: kept });
    // An earlier version saved no address. Each message leads on, from the choice of another method to its end.
    root = upstream;
    saved = { selection: selection(providerId) };
    const lan = selection('lan', { url: 'https://home.lan.test' });
    await expect(configure(lan)).rejects.toMatchObject({ code: 'provider_conflict', message: expect.stringContaining('relay access disable') });
    await expect(disable()).rejects.toMatchObject({ code: 'tailscale_root_slot_conflict', message: expect.stringContaining('relay access configure') });
    expect(root).toBe(upstream);
    await configure();
    await disable();
    expect({ root, saved }).toEqual({ root: null, saved: null });
    await configure(lan);
    expect(saved).toEqual({ selection: lan });
  });

  it.each([false, true])('clears configuration only after the native disable succeeds (refused=%s)', async refused => {
    const config = selection('tailscaleServe');
    let persisted: RelayAccessConfig | null = config;
    const controller = new AbortController();
    const runCommand: RelayAccessCommandRunner = async request => {
      expect(request.signal).toBe(controller.signal);
      if (request.args[1] === 'status') return { command: request.command, args: request.args, exitCode: 0, stderr: '',
        stdout: 'https://machine.tailnet.ts.net (tailnet only)\n|-- / proxy http://127.0.0.1:3005\n' };
      expect(request.args).toEqual(['serve', '--https=443', '--set-path=/', 'off']);
      const result = { command: request.command, args: request.args, exitCode: refused ? 1 : 0,
        stdout: '', stderr: refused ? 'permission denied' : '' };
      if (refused) throw new TailscaleCommandError('permission denied', result);
      return result;
    };
    const kind = createRelayAccessDisableTaskKind({
      readConfig: async () => persisted && { selection: persisted,
        route: { hostname: '127.0.0.1', httpsPort: 443, path: '/', upstream: 'http://127.0.0.1:3005' } },
      writeConfig: async ({ config: next }) => { persisted = next; },
      getProvider: getRelayAccessProvider,
      createExecutionContext: ({ upstreamUrl }) => ({ env: { HAPPIER_TAILSCALE_BIN: '/test/tailscale' }, upstreamUrl, runCommand }),
    });
    const pending = kind.run({ params: { target }, signal: controller.signal, emit: () => {}, prompt: noPrompt });
    if (refused) {
      await expect(pending).rejects.toThrow('permission denied');
      expect(persisted).toEqual(config);
    } else {
      expect(await pending).toEqual({ configured: false, providerId: null, selection: null,
        status: { state: 'disabled', shareUrl: null, details: null } });
      expect(persisted).toBeNull();
    }
  });
});
