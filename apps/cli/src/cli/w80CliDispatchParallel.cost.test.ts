import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRegistryHostV1, BUILT_IN_REGISTRY_SOURCES_V1 } from '@happier-dev/protocol/registries';
import { ACP_REGISTRY_V1_FIXTURE } from '../../../../packages/protocol/src/registries/formats/fixtures/acpRegistryV1Fixture';
import type { ActionCliExecutionDeps } from './actions/executeCommand';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@/rpc/handlers/capabilities', () => ({
  createCliCapabilitiesService: async () => ({ invoke: invokeMock }),
}));

afterEach(() => {
  invokeMock.mockReset();
  vi.restoreAllMocks();
});

describe('W80 CLI dispatch parallel cost contracts', () => {
  it('T1: agents probe invokes independent capability probe methods concurrently', async () => {
    const methods = ['probeModels', 'probeModes', 'probeConfigOptions'];
    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];

    invokeMock.mockImplementation(async (req: { method: string }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
        if (resolvers.length === methods.length) {
          for (const done of resolvers) done();
        } else {
          setTimeout(resolve, 60);
        }
      });
      inFlight -= 1;
      return { ok: true, result: { source: req.method } };
    });

    let stdoutText = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encOrCb?: unknown, maybeCb?: unknown) => {
      stdoutText += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      const cb = typeof encOrCb === 'function' ? encOrCb : typeof maybeCb === 'function' ? maybeCb : undefined;
      if (cb) (cb as () => void)();
      return true;
    }) as any);
    const { handleAgentsCommand } = await import('./commands/agents');
    await handleAgentsCommand(['probe', 'claude', '--json']);

    expect(invokeMock).toHaveBeenCalledTimes(methods.length);
    expect(maxInFlight).toBeGreaterThanOrEqual(methods.length);
    const envelope = JSON.parse(stdoutText.trim().split('\n').at(-1) ?? '{}');
    expect(envelope.ok).toBe(true);
    expect(Object.keys(envelope.data.probes)).toEqual(['models', 'modes', 'configOptions']);
  });

  it('T2: agentsArgv update fans out machines.agents.list probes concurrently across candidate machines', async () => {
    const unused = async (): Promise<never> => { throw new Error('Unexpected transport'); };
    const registry = createRegistryHostV1({
      host: 'node',
      http: { getJson: async () => ({ ok: true, value: ACP_REGISTRY_V1_FIXTURE, fetchedAt: 10 }), getText: unused, getBytes: unused },
      readSources: async () => BUILT_IN_REGISTRY_SOURCES_V1,
    });
    const readRes = await registry.execute('registries.items.read', {
      kind: 'agent',
      sourceId: 'builtin:acp-registry',
      itemId: 'junie',
      version: '3579.7.0',
    }) as any;
    const machineIds = ['m-1', 'm-2', 'm-3', 'm-4'];
    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];
    const executed: Array<{ actionId: string; input: any }> = [];

    const deps: Partial<ActionCliExecutionDeps> = {
      readCredentialsFn: async () => ({ token: 'tok', encryption: { type: 'legacy', secret: new Uint8Array(32) } }),
      createExecutorFn: () => ({
        execute: async (actionId: string, input: any) => {
          executed.push({ actionId, input });
          if (actionId === 'agents.backends.list') {
            return {
              ok: true,
              result: {
                items: [{
                  targetKey: 'acpBackend:junie-custom',
                  agentId: 'custom-acp',
                  backendId: 'junie-custom',
                  label: 'Junie',
                  enabled: true,
                }],
              },
            };
          }
          if (actionId === 'agents.acp.backends.get') {
            return {
              ok: true,
              result: {
                revision: 1,
                backend: {
                  id: 'junie-custom',
                  name: 'junie-custom',
                  title: 'Junie',
                  launch: { kind: 'command', command: 'junie', args: [] },
                  env: {},
                  capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' },
                  createdAt: 1,
                  updatedAt: 1,
                  origin: {
                    kind: 'registry',
                    provenance: {
                      sourceId: 'builtin:acp-registry',
                      format: 'acp-registry',
                      sourceUrl: 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json',
                      itemId: 'junie',
                      ref: { kind: 'version', version: '3579.7.0' },
                      importedAt: 1,
                    },
                  },
                },
              },
            };
          }
          if (actionId === 'registries.items.read') {
            return { ok: true, result: readRes };
          }
          if (actionId === 'machines.list') {
            const now = Date.now();
            return {
              ok: true,
              result: {
                items: machineIds.map((id) => ({
                  id,
                  active: true,
                  activeAt: now,
                  revokedAt: null,
                  replacedByMachineId: null,
                  kind: 'persistent',
                  access: { accessState: 'ready' },
                  platform: 'linux',
                  arch: 'x64',
                })),
              },
            };
          }
          if (actionId === 'machines.agents.list') {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise<void>((resolve) => {
              resolvers.push(resolve);
              if (resolvers.length === machineIds.length) {
                for (const done of resolvers) done();
              } else {
                setTimeout(resolve, 60);
              }
            });
            inFlight -= 1;
            return {
              ok: true,
              result: {
                items: [{
                  agentId: 'custom-acp',
                  definitionId: 'junie-custom',
                  title: 'Junie',
                  installed: input.machineId !== 'm-3',
                  version: '3579.7.0',
                  latestVersion: null,
                  update: { supported: false, command: null },
                  signIn: { status: 'signedIn', loginSupport: 'unsupported' },
                  platform: { supported: true },
                  install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null },
                  dependencies: [],
                }],
              },
            };
          }
          if (actionId === 'agents.acp.backends.installFromRegistry') {
            return { ok: true, result: { ok: true, installOn: input.installOn } };
          }
          throw new Error(`Unexpected action: ${actionId}`);
        },
      }) as any,
    };

    let stdoutText = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encOrCb?: unknown, maybeCb?: unknown) => {
      stdoutText += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      const cb = typeof encOrCb === 'function' ? encOrCb : typeof maybeCb === 'function' ? maybeCb : undefined;
      if (cb) (cb as () => void)();
      return true;
    }) as any);
    const { tryHandleAgentCliCommand } = await import('./actions/adapters/agentsArgv');
    const handled = await tryHandleAgentCliCommand({
      argv: ['agents', 'update', 'junie-custom', '--version', '3579.7.0', '--json'],
      actionExecutionDeps: deps,
    });
    expect(handled).toBe(true);
    expect(maxInFlight).toBeGreaterThanOrEqual(machineIds.length);
    const installCall = executed.find((e) => e.actionId === 'agents.acp.backends.installFromRegistry');
    expect(installCall?.input.installOn).toEqual(['m-1', 'm-2', 'm-4']);
    expect(JSON.parse(stdoutText.trim().split('\n').at(-1) ?? '{}').ok).toBe(true);
  });
});
