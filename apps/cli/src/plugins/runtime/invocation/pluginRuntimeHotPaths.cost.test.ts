import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contribution-identity';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { ResolvedActionContribution } from '@/plugins/projection/registry/types';
import type { PluginTargetActivationFact } from '@/plugins/runtime/lifecycle/activation/facts';
import { createPluginRuntimeOccurrenceId, type PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createUnavailablePluginInvocationServiceBinding } from './services/factory';
import { buildTargetActionInvocationRegistry } from './buildTargetActionRegistry';
import { fingerprintTargetActionPolicy } from './actionExecutor';
import { dispatchPluginHookEvent } from '../hooks/execution/dispatchPluginHookEvent';
import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';

afterEach(() => {
  vi.restoreAllMocks();
});

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

describe('plugin runtime hot-path cost contracts', () => {
  it('indexes targetActivationFacts in O(A + P*B) instead of O(A * P * B) inside buildTargetActionInvocationRegistry', () => {
    const pluginCount = 35;
    const actionsPerPlugin = 10;
    const actions: ResolvedActionContribution[] = [];
    const targetRegistrations: Parameters<typeof buildTargetActionInvocationRegistry>[0]['targetRegistrations'][number][] = [];
    const rawFacts: PluginTargetActivationFact[] = [];
    let boundReads = 0;

    const occurrenceIdsByPluginId = new Map<string, PluginRuntimeOccurrenceId>();
    for (let p = 0; p < pluginCount; p += 1) {
      const pluginId = `acme.host-${p}`;
      const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
      occurrenceIdsByPluginId.set(pluginId, occurrenceId);
      const bound: Array<Readonly<{ family: 'actions'; localId: string }>> = [];
      for (let a = 0; a < actionsPerPlugin; a += 1) {
        const localId = `act-${a}`;
        bound.push(Object.freeze({ family: 'actions', localId }));
        actions.push({
          provenance: 'first_party',
          source: { kind: 'bundled' },
          pluginId,
          pluginVersion: '1.0.0',
          manifestPath: `/plugins/${pluginId}/plugin.json`,
          definition: {
            kindVersion: 1,
            id: localId,
            title: localId,
            description: null,
            safety: 'safe',
            placements: [],
            slash: null,
            bindings: null,
            examples: null,
            scopes: ['global'],
            surfaces: { cli: true, ui: false, voice: false, agent: false, mcp: false, rpc: false, api: false, plugin: false },
            inputHints: null,
            inputSchema: {},
            dangerLevel: 'safe',
            execution: { target: 'daemon' },
          },
          admittedTarget: {
            surfaces: ['cli'],
            hostAccessRequests: [],
            historyGapSources: [],
            declaration: {
              id: localId,
              title: localId,
              scopes: ['global'],
              surfaces: ['cli'],
              dangerLevel: 'safe',
              execution: { target: 'daemon' },
            },
          },
        });
        targetRegistrations.push({
          pluginId,
          occurrenceId,
          registration: {
            family: 'actions',
            localId,
            value: async () => ({ ok: true }),
          },
        });
      }
      const fact: PluginTargetActivationFact = {
        pluginId,
        pluginVersion: '1.0.0',
        source: 'bundled',
        occurrenceId,
        host: 'daemon',
        platform: process.platform,
        occurredAtMs: 1,
        status: 'active',
        required: bound,
        bound,
        diagnostics: [],
      };
      rawFacts.push(
        new Proxy(fact, {
          get(target, prop, receiver) {
            if (prop === 'bound') boundReads += 1;
            return Reflect.get(target, prop, receiver);
          },
        }),
      );
    }

    const contributes = createResolvedContributionRegistry({ actions });
    const registry = buildTargetActionInvocationRegistry({
      contributes,
      targetRegistrations,
      targetActivationFacts: rawFacts,
      readCurrentPluginOccurrenceId: (pluginId) => occurrenceIdsByPluginId.get(pluginId) ?? null,
      readCurrentPluginSourceCustody: () => ({ kind: 'development', registeredRootId: 'perf-root' }),
      resolveAuthorizationFacts: () => ({
        generation: { targetGeneration: 'occ-0', desiredGeneration: 'occ-0', appliedGeneration: 'occ-0' },
        resourceSelections: [],
        scopedGrants: [],
        operatingSystemAuthorization: [],
      }),
      resolveHostBinding: async (action) => ({
        action,
        serviceBinding: createUnavailablePluginInvocationServiceBinding(action.occurrenceId, 'binding'),
      }),
      resolveHostPolicy: (action) => ({
        action,
        serviceBinding: createUnavailablePluginInvocationServiceBinding(action.occurrenceId, 'binding'),
      }),
      createServices: () => ({} as never),
      readMachineLocalDatabaseAgentLevel: async () => undefined,
    });

    expect(registry.has('acme.host-0', 'act-0')).toBe(true);
    expect(registry.has(`acme.host-${pluginCount - 1}`, `act-${actionsPerPlugin - 1}`)).toBe(true);
    // O(P) bound reads (35), not O(A * P) = 350 * 18 ~= 6,300+ reads!
    expect(boundReads).toBeLessThanOrEqual(pluginCount * 2);
  });

  it('memoizes deeply-frozen schema/declaration subtrees in fingerprintTargetActionPolicy with bit-for-bit identical hashes and mutation safety', () => {
    const buildBigSchema = () => ({
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(
        Array.from({ length: 40 }, (_, i) => [
          `Zfield_${i}_a`,
          {
            type: 'object',
            properties: {
              Alpha: { type: 'string' },
              beta: { type: 'number' },
              Gamma: { type: 'array', items: { type: 'string' } },
            },
          },
        ]),
      ),
    });

    const frozenInputSchema = deepFreeze(buildBigSchema());
    const frozenDeclaration = deepFreeze({ id: 'deploy', schema: buildBigSchema() });
    const unfrozenInputSchema = buildBigSchema();
    const unfrozenDeclaration = { id: 'deploy', schema: buildBigSchema() };

    const baseAction = {
      qualifiedId: 'acme.deploy/actions/deploy',
      occurrenceId: 'occ-1',
      dangerLevel: 'writesRemote' as const,
      scopes: Object.freeze(['global']),
      surfaces: Object.freeze(['cli']),
      hostAccess: Object.freeze([]),
    };

    // Exact bit-for-bit parity between frozen and unfrozen trees.
    const expectedHash = fingerprintTargetActionPolicy({
      ...baseAction,
      inputSchema: unfrozenInputSchema,
      declaration: unfrozenDeclaration,
    });
    const firstFrozenHash = fingerprintTargetActionPolicy({
      ...baseAction,
      inputSchema: frozenInputSchema,
      declaration: frozenDeclaration,
    });
    expect(firstFrozenHash).toBe(expectedHash);

    // Subsequent calls with deeply-frozen schemas must reuse cached serialization instead of re-sorting all keys.
    const localeCompareSpy = vi.spyOn(String.prototype, 'localeCompare');
    for (let i = 0; i < 25; i += 1) {
      expect(
        fingerprintTargetActionPolicy({
          ...baseAction,
          inputSchema: frozenInputSchema,
          declaration: frozenDeclaration,
        }),
      ).toBe(expectedHash);
    }
    // Only the tiny top-level policy envelope keys are sorted per call (<= ~60 comparisons/call -> <= 1,500 total),
    // NOT the 40-property nested schemas (~25 * 1,000+ = 25,000+ comparisons).
    expect(localeCompareSpy.mock.calls.length).toBeLessThan(2_000);

    // Unfrozen mutation must NEVER return a stale hash.
    (unfrozenInputSchema.properties.Zfield_0_a.properties as Record<string, unknown>).Delta = { type: 'boolean' };
    const mutatedHash = fingerprintTargetActionPolicy({
      ...baseAction,
      inputSchema: unfrozenInputSchema,
      declaration: unfrozenDeclaration,
    });
    expect(mutatedHash).not.toBe(expectedHash);
  });

  it('indexes activationTarget hooks by eventId in O(1) across repeated hook dispatches and skips empty on-demand activation', async () => {
    const pluginCount = 30;
    let manifestReads = 0;
    const activationTargets = Array.from({ length: pluginCount }, (_, index) => {
      const pluginId = `acme.hooks-${index}`;
      const ingested = ingestCanonicalPluginManifest(
        {
          schemaVersion: 2,
          id: pluginId,
          displayName: pluginId,
          version: '1.0.0',
          entrypoints: { daemon: './daemon.mjs' },
          contributes: {
            hooks: [
              {
                id: 'on-spawned',
                on: 'session.spawned',
                category: 'lifecycle',
                scope: 'session',
                executionKind: 'observe',
              },
            ],
          },
        },
        {
          sourceProvenance: 'localSource',
          manifestAuthority: 'external',
          enforceEngineCompatibility: false,
        },
      );
      if (!ingested.ok) throw new Error(JSON.stringify(ingested.diagnostics));
      const base = {
        provenance: 'external' as const,
        source: { kind: 'path' as const },
        pluginId,
        manifestPath: `/plugins/${pluginId}/plugin.json`,
        daemonEntryPath: `/plugins/${pluginId}/daemon.mjs`,
        sourceSpec: {
          kind: 'path' as const,
          locator: `/plugins/${pluginId}`,
          trustPolicy: 'local_trusted' as const,
          installPolicy: 'link' as const,
        },
        manifest: ingested.manifest,
      };
      return new Proxy(base, {
        get(target, prop, receiver) {
          if (prop === 'manifest') manifestReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
    });

    const activateContributionsOnDemand = vi.fn(async () => Object.freeze([]));
    const runtimeRegistry = {
      activateContributionsOnDemand,
      contributes: { activationTargets },
      hookHandlersByHookId: new Map(),
    };

    const dispatchCount = 25;
    for (let i = 0; i < dispatchCount; i += 1) {
      const res = await dispatchPluginHookEvent({
        runtimeRegistry,
        event: {
          hookVersion: 1,
          eventId: 'agent.stream.token',
          category: 'lifecycle',
          scope: 'agent',
          timestampMs: i + 1,
          payload: { sessionId: 's1', token: 'hi', timestampMs: i + 1 },
        },
      });
      expect(res.matchedHandlerCount).toBe(0);
    }

    // Should scan activationTargets at most once to build the eventId index (30 reads),
    // NOT 25 * 30 = 750 reads!
    expect(manifestReads).toBeLessThanOrEqual(pluginCount);
    // Zero matching hook demands must not invoke activateContributionsOnDemand([]).
    expect(activateContributionsOnDemand).not.toHaveBeenCalled();

    // Ensure createPluginContributionIdentity import stays clean if needed.
    expect(createPluginContributionIdentity({ pluginId: 'acme.hooks-0', localId: 'on-spawned' }).pluginId).toBe(
      'acme.hooks-0',
    );
  });
});
