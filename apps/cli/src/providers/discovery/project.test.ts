import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ProviderContributionV1Schema } from '@happier-dev/protocol';

import type { ResolvedProviderContribution } from '@/plugins/projection/registry/types';
import type { ProviderContributionRegistryView } from '@/providers/registry';
import { normalizeLocalServiceScan, type NormalizedLocalServiceInventorySnapshot } from '@/daemon/local/services/inventory/scanner';
import { projectLocalServiceInventorySnapshotV1 } from '@/daemon/local/services/inventory/wire';
import { projectProviderDiscoveryCandidates } from './project';

const contributionKey = 'happier.provider.ollama/ollama';

function contribution(): ResolvedProviderContribution {
  return {
    provenance: 'first_party',
    source: { kind: 'bundled' },
    pluginId: 'happier.provider.ollama',
    identity: { pluginId: 'happier.provider.ollama', localId: 'ollama' },
    definition: ProviderContributionV1Schema.parse({
      v: 1,
      id: 'ollama',
      name: 'Ollama',
      kind: 'local',
      endpointTemplates: [
        {
          id: 'native', protocol: 'ollama-native',
          localUrlCandidates: ['http://127.0.0.1:11434', 'http://localhost:11434'],
          capabilities: {
            streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'unsupported', reasoningControls: 'supported',
          },
        },
        {
          id: 'openai', protocol: 'openai-chat',
          localUrlCandidates: ['http://127.0.0.1:11434/v1', 'http://localhost:11434/v1'],
          capabilities: {
            streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'unsupported', reasoningControls: 'supported',
          },
        },
      ],
      catalog: {
        source: 'probe', manualModelPolicy: 'allowed',
        probes: [{ endpointTemplateId: 'native', path: '/api/tags', parser: 'ollama-tags' }],
      },
      discovery: {
        v: 1,
        listener: {
          executableBasenames: ['ollama', 'ollama.exe'],
          argvMatch: { mode: 'containsAll', tokens: ['serve'] },
          defaultPorts: [11434],
        },
        availabilityProbe: { endpointTemplateId: 'native', path: '/api/tags', parser: 'ollama-tags' },
      },
    }),
  };
}

function snapshot(input: Readonly<{
  host?: string;
  addressKind?: 'loopback' | 'wildcard' | 'lan';
  port?: number;
  command?: string;
  attributed?: boolean;
}> = {}): NormalizedLocalServiceInventorySnapshot {
  const host = input.host ?? '127.0.0.1';
  const attributed = input.attributed !== false;
  return {
    v: 1,
    machineId: 'machine-a',
    generatedAt: 100,
    refreshState: 'idle',
    diagnostics: [],
    entries: [{
      id: 'volatile-inventory-id',
      machineId: 'machine-a',
      address: { kind: input.addressKind ?? 'loopback', host, family: host.includes(':') ? 'ipv6' : 'ipv4' },
      port: input.port ?? 11434,
      protocol: 'tcp',
      detectedAt: 100,
      lastSeenAt: 100,
      state: 'listening',
      source: 'detected',
      ...(attributed ? {
        listenerCommand: input.command ?? '/usr/local/bin/ollama serve',
        provenance: {
          process: {
            pid: 42, lineagePids: [42], command: input.command ?? '/usr/local/bin/ollama serve', redacted: true,
          },
        },
      } : {}),
      labels: [],
      confidence: attributed ? 'high' : 'medium',
      processOwnershipConfidence: attributed ? 'medium' : 'low',
      workspaceAssociationConfidence: 'low',
      diagnostics: [],
    }],
  };
}

const registry: ProviderContributionRegistryView = {
  providersByContributionKey: new Map([[contributionKey, contribution()]]),
};

const lmStudioContributionKey = 'happier.provider.lmstudio/lmstudio';

function lmStudioRegistry(): ProviderContributionRegistryView {
  // This is the contributed-manifest boundary the new detector contract must
  // accept; the Protocol schema is extended with this field after this RED.
  const definition = ProviderContributionV1Schema.parse({
    v: 1,
    id: 'lmstudio',
    name: 'LM Studio',
    kind: 'local',
    endpointTemplates: [{
      id: 'openai',
      protocol: 'openai-responses',
      localUrlCandidates: ['http://127.0.0.1:1234/v1'],
      capabilities: {
        streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'supported', reasoningControls: 'supported',
      },
    }],
    catalog: {
      source: 'probe', manualModelPolicy: 'allowed',
      probes: [{ endpointTemplateId: 'openai', path: '/v1/models', parser: 'openai-models' }],
    },
    discovery: {
      v: 1,
      listener: {
        executableBasenames: ['llmster'],
        defaultPorts: [1234],
        localJsonPortSource: {
          relativePath: '.lmstudio/.internal/http-server-config.json',
        },
      },
      availabilityProbe: { endpointTemplateId: 'openai', path: '/v1/models', parser: 'openai-models' },
    },
  });
  return {
    providersByContributionKey: new Map([[lmStudioContributionKey, {
      provenance: 'first_party',
      source: { kind: 'bundled' },
      pluginId: 'happier.provider.lmstudio',
      identity: { pluginId: 'happier.provider.lmstudio', localId: 'lmstudio' },
      definition,
    }]]),
  };
}

function lmStudioSnapshot(ports: readonly number[]): NormalizedLocalServiceInventorySnapshot {
  return {
    ...snapshot(),
    entries: ports.map((port) => ({
      ...snapshot({ port, command: '/usr/local/bin/llmster' }).entries[0]!,
      id: `listener-${port}`,
    })),
  };
}

async function withLmStudioRestPortConfig(
  port: number | null,
  run: (homeDir: string) => Promise<void>,
): Promise<void> {
  const homeDir = await mkdtemp(join(tmpdir(), 'happier-lmstudio-discovery-'));
  try {
    if (port !== null) {
      const internalDir = join(homeDir, '.lmstudio', '.internal');
      await mkdir(internalDir, { recursive: true });
      await writeFile(join(internalDir, 'http-server-config.json'), JSON.stringify({ port, networkInterface: '127.0.0.1' }));
    }
    await run(homeDir);
  } finally {
    await rm(homeDir, { recursive: true, force: true });
  }
}

describe('projectProviderDiscoveryCandidates', () => {
  it.each([
    ['default REST port', 1234, [41343, 1234], ['http://127.0.0.1:1234/v1']],
    ['custom REST port', 3000, [41343, 3000], ['http://127.0.0.1:3000/v1']],
    ['stale REST port with no matching listener', 3000, [41343], ['http://127.0.0.1:41343/v1']],
  ] as const)('uses the contributed REST port only when it matches an attributed listener: %s', async (_caseName, configuredPort, ports, expectedUrls) => {
    await withLmStudioRestPortConfig(configuredPort, async (homeDir) => {
      const fetch = vi.spyOn(globalThis, 'fetch');
      try {
        const candidates = await projectProviderDiscoveryCandidates({
          snapshot: lmStudioSnapshot(ports), registry: lmStudioRegistry(), homeDir,
        });
        expect(candidates.map((candidate) => candidate.normalizedEndpointUrl)).toEqual(expectedUrls);
        expect(candidates).toEqual(expect.arrayContaining(expectedUrls.map((normalizedEndpointUrl) => expect.objectContaining({
          contributionKey: lmStudioContributionKey,
          evidence: { kind: 'attributed_listener' },
          normalizedEndpointUrl,
        }))));
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        fetch.mockRestore();
      }
    });
  });

  it.each([
    ['missing', null],
    ['malformed', 'not-json'],
  ] as const)('preserves listener-only discovery when the contributed REST config is %s', async (_caseName, contents) => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-lmstudio-discovery-'));
    try {
      const internalDir = join(homeDir, '.lmstudio', '.internal');
      if (contents !== null) {
        await mkdir(internalDir, { recursive: true });
        await writeFile(join(internalDir, 'http-server-config.json'), contents);
      }
      expect(await projectProviderDiscoveryCandidates({
        snapshot: lmStudioSnapshot([41343, 3000]), registry: lmStudioRegistry(), homeDir,
      })).toMatchObject([
        { normalizedEndpointUrl: 'http://127.0.0.1:3000/v1' },
        { normalizedEndpointUrl: 'http://127.0.0.1:41343/v1' },
      ]);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['/usr/local/bin/ollama', `--model-config=${'m'.repeat(5_000)}`, 'serve'].join(' '),
    ['/usr/local/bin/ollama', ...Array.from({ length: 130 }, (_, index) => `--option-${index}`), 'serve'].join(' '),
  ])('matches a complete attributed command from the canonical inventory producer (%#)', async (command) => {
    const observed = normalizeLocalServiceScan({
      machineId: 'machine-a', now: 100, previous: null,
      listeners: [{ pid: 42, address: '127.0.0.1', port: 22434, protocol: 'tcp' }],
      processes: new Map([[42, { pid: 42, command }]]), workspaces: [],
    });
    expect(await projectProviderDiscoveryCandidates({ snapshot: observed, registry })).toMatchObject([{
      evidence: { kind: 'attributed_listener' }, normalizedEndpointUrl: 'http://127.0.0.1:22434/',
    }]);
  });

  it('matches exact executable basename and literal argv tokens on a custom port', async () => {
    expect(await projectProviderDiscoveryCandidates({ snapshot: snapshot({ port: 22434 }), registry })).toEqual([{
      v: 1,
      machineId: 'machine-a',
      contributionKey,
      providerName: 'Ollama',
      endpointTemplateId: 'native',
      normalizedEndpointUrl: 'http://127.0.0.1:22434/',
      candidateId: expect.stringMatching(/^discovery-candidate:v1:/u),
      evidence: { kind: 'attributed_listener' },
      ownership: 'adopted',
      connection: { status: 'enable_default' },
    }]);
  });

  it('uses the socket owner for Provider discovery when inventory displays a launcher', async () => {
    const observed = normalizeLocalServiceScan({
      machineId: 'machine-a', now: 100, previous: null, workspaces: [],
      listeners: [
        { pid: 42, address: '127.0.0.1', port: 11434, protocol: 'tcp' },
        { pid: 43, address: '127.0.0.1', port: 22434, protocol: 'tcp' },
      ],
      processes: new Map([
        [42, { pid: 42, ppid: 41, command: '/usr/local/bin/ollama serve' }],
        [43, { pid: 43, ppid: 41, command: '/usr/local/bin/other-service' }],
        [41, { pid: 41, command: 'node launcher.mjs' }],
      ]),
    });
    const published = projectLocalServiceInventorySnapshotV1(observed);
    expect(published.entries.map(entry => entry.provenance?.process?.command)).toEqual([
      'node launcher.mjs', 'node launcher.mjs',
    ]);
    expect(published.entries.every(entry => !Object.hasOwn(entry, 'listenerCommand'))).toBe(true);
    expect(await projectProviderDiscoveryCandidates({ snapshot: observed, registry })).toMatchObject([{
      evidence: { kind: 'attributed_listener' }, normalizedEndpointUrl: 'http://127.0.0.1:11434/',
    }]);
  });

  it('does not let a default port override contradictory process attribution', async () => {
    expect(await projectProviderDiscoveryCandidates({
      snapshot: snapshot({ command: '/usr/bin/python -m http.server' }), registry,
    })).toEqual([]);
  });

  it('uses default-port evidence only when process attribution is unavailable', async () => {
    expect(await projectProviderDiscoveryCandidates({ snapshot: snapshot({ attributed: false }), registry })).toMatchObject([
      { evidence: { kind: 'default_port_hint' }, normalizedEndpointUrl: 'http://127.0.0.1:11434/' },
    ]);
  });

  it('turns wildcard provenance into a validated loopback URL and never exports the wildcard', async () => {
    expect((await projectProviderDiscoveryCandidates({
      snapshot: snapshot({ host: '0.0.0.0', addressKind: 'wildcard', port: 22434 }), registry,
    }))[0]?.normalizedEndpointUrl).toBe('http://127.0.0.1:22434/');
    expect(await projectProviderDiscoveryCandidates({
      snapshot: snapshot({ host: '::', addressKind: 'wildcard', port: 22434 }), registry,
    })).toMatchObject([{ normalizedEndpointUrl: 'http://[::1]:22434/' }]);
  });

  it('deduplicates dual-stack wildcard listeners into one stable pre-connection identity', async () => {
    const first = snapshot({ host: '0.0.0.0', addressKind: 'wildcard', port: 22434 }).entries[0]!;
    const second = {
      ...first,
      id: 'second-volatile-inventory-id',
      address: { kind: 'wildcard' as const, host: '::', family: 'ipv6' as const },
    };
    for (const entries of [[first, second], [second, first]]) {
      expect(await projectProviderDiscoveryCandidates({
        snapshot: { ...snapshot(), entries }, registry,
      })).toMatchObject([{ normalizedEndpointUrl: 'http://127.0.0.1:22434/' }]);
    }
  });

  it('binds the opaque candidate identity to the machine, contribution, endpoint template, and URL', async () => {
    const first = (await projectProviderDiscoveryCandidates({
      snapshot: snapshot({ port: 22434 }), registry,
    }))[0];
    const repeated = (await projectProviderDiscoveryCandidates({
      snapshot: snapshot({ port: 22434 }), registry,
    }))[0];
    const changed = (await projectProviderDiscoveryCandidates({
      snapshot: snapshot({ port: 22435 }), registry,
    }))[0];

    expect(first?.candidateId).toBe(repeated?.candidateId);
    expect(first?.candidateId).toMatch(/^discovery-candidate:v1:/u);
    expect(changed?.candidateId).not.toBe(first?.candidateId);
  });

  it('preserves a specifically bound private address', async () => {
    expect((await projectProviderDiscoveryCandidates({
      snapshot: snapshot({ host: '192.168.1.9', addressKind: 'lan', port: 22434 }), registry,
    }))[0]?.normalizedEndpointUrl).toBe('http://192.168.1.9:22434/');
  });

  it('keeps passive Provider discovery independent from the UI Local Services managed snapshot', async () => {
    const inputWithObsoleteManagedSnapshot = {
      snapshot: snapshot(), registry,
      managedServices: [{
        inventoryId: 'volatile-inventory-id', phase: 'running', supportedActions: ['stop_managed'],
      }],
    } as const;
    const discovered = await projectProviderDiscoveryCandidates(
      inputWithObsoleteManagedSnapshot,
    );
    expect(discovered[0]?.ownership).toBe('adopted');
  });

  it('matches an existing connection only by its resolved endpoint', async () => {
    const candidates = await projectProviderDiscoveryCandidates({
      snapshot: snapshot({ port: 22434 }),
      registry,
      connections: [{
        connectionId: 'pc_other', contributionKey, role: 'default',
        deployment: { kind: 'external' },
        endpoints: [{ endpointTemplateId: 'native', baseUrl: 'http://127.0.0.1:11434/' }],
      }, {
        connectionId: 'pc_exact', contributionKey, role: 'named',
        deployment: { kind: 'external' },
        endpoints: [{ endpointTemplateId: 'native', baseUrl: 'http://127.0.0.1:22434/' }],
      }],
    });
    expect(candidates[0]?.connection).toEqual({ status: 'matched', connectionId: 'pc_exact' });
  });

  it('requires named creation instead of repointing an existing default', async () => {
    const candidates = await projectProviderDiscoveryCandidates({
      snapshot: snapshot({ port: 22434 }),
      registry,
      connections: [{
        connectionId: 'pc_default', contributionKey, role: 'default',
        deployment: { kind: 'external' },
        endpoints: [{ endpointTemplateId: 'native', baseUrl: 'http://127.0.0.1:11434/' }],
      }],
    });
    expect(candidates[0]?.connection).toEqual({ status: 'requires_named_connection' });
  });

  it('requires a name when the contribution already has a managed default', async () => {
    const candidates = await projectProviderDiscoveryCandidates({
      snapshot: snapshot({ port: 22434 }),
      registry,
      connections: [{
        connectionId: 'pc_managed', contributionKey, role: 'default',
        deployment: { kind: 'managedLocal' },
        endpoints: [],
      }],
    });

    expect(candidates[0]?.connection).toEqual({ status: 'requires_named_connection' });
  });
});
