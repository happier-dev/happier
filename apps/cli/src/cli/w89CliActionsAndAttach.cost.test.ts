import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import type { CompiledActionCliCommand } from './actions/compileSingleCommand';
import { findCliCommandPathConflicts, type CliCommandPathClaim } from './commandPathClaims';
import { resolvePluginCommandMetadata, type PluginCommandActionMetadata } from './pluginCommandMetadata';
import { resolveCompiledActionCliCompletionCandidatesWithDynamicOptions } from './actions/commandCompletion';
import { resolvePluginCommandCompletionCandidatesWithDynamicOptions } from './pluginCommandFields';
import { buildAttachSelectionModelFromSessions } from './commands/attachInteractiveSelection';

const sessionHostBridgeState = vi.hoisted(() => ({
  evaluateAttachEligibility: vi.fn(),
}));

vi.mock('@/agent/runtime/bridges/session/SessionHostBridge', () => ({
  getSessionHostBridge: () => ({
    evaluateAttachEligibility: sessionHostBridgeState.evaluateAttachEligibility,
  }),
}));

describe('W89 CLI Actions, Path Claims, Completion & Attach cost contracts', () => {
  it('W1a: findCliCommandPathConflicts uses prefix trie (zero Array.prototype.every O(N^2) scans) and preserves exact conflict ordering', () => {
    const claims: CliCommandPathClaim[] = [];
    for (let i = 0; i < 600; i += 1) {
      claims.push({
        source: 'action',
        ownerId: `owner.${i}`,
        path: [`root-${i % 30}`, `sub-${Math.floor(i / 30)}`, `leaf-${i}`],
      });
    }
    // Inject deliberate conflicts (exact, ancestor, descendant, allowed namespace)
    claims.push(
      { source: 'static', ownerId: 'ns.allowed', path: ['root-0'], allowsDescendants: true },
      { source: 'action', ownerId: 'exact.dup', path: ['root-1', 'sub-0', 'leaf-1'] },
      { source: 'plugin', ownerId: 'prefix.conflict', path: ['root-2', 'sub-0'] },
    );

    const everySpy = vi.spyOn(Array.prototype, 'every');
    let conflicts: ReturnType<typeof findCliCommandPathConflicts>;
    try {
      conflicts = findCliCommandPathConflicts(claims);
    } finally {
      const everyCalls = everySpy.mock.calls.length;
      everySpy.mockRestore();
      // Unmodified O(N^2) algorithm calls Array.prototype.every > 360,000 times for 603 claims.
      expect(everyCalls).toBe(0);
    }

    // Exact duplicate + strict prefix conflicts must match reference O(N^2) semantics
    expect(conflicts.some((c) => c.left.ownerId === 'owner.1' && c.right.ownerId === 'exact.dup')).toBe(true);
    expect(conflicts.some((c) => c.left.ownerId === 'owner.2' && c.right.ownerId === 'prefix.conflict')).toBe(true);
    // Namespace with allowsDescendants must NOT conflict with its strict descendants
    expect(conflicts.some((c) => c.left.ownerId === 'ns.allowed' || c.right.ownerId === 'ns.allowed')).toBe(false);
  });

  it('W1b: resolvePluginCommandMetadata groups visible commands by root in a single pass instead of filtering per root', () => {
    const actions: PluginCommandActionMetadata[] = [];
    for (let i = 0; i < 120; i += 1) {
      actions.push({
        pluginId: `plug-${i % 40}`,
        definition: { id: `act-${i}` },
        admittedTarget: {
          declaration: {
            id: `act-${i}`,
            title: `Action ${i}`,
            description: `Description ${i}`,
            surfaces: ['cli'],
            cli: {
              path: [`root-${i % 40}`, `cmd-${i}`],
              visibility: 'default',
            },
          },
        },
      });
    }

    const filterSpy = vi.spyOn(Array.prototype, 'filter');
    let projection: ReturnType<typeof resolvePluginCommandMetadata>;
    try {
      projection = resolvePluginCommandMetadata({
        registry: { actions },
        resolveAvailability: () => ({ outcome: 'visible', code: 'available' }),
        reservedRoots: new Set(),
      });
    } finally {
      const filterCalls = filterSpy.mock.calls.length;
      filterSpy.mockRestore();
      // Unmodified code calls commands.filter(...) once per unique root (40+ times).
      expect(filterCalls).toBeLessThanOrEqual(4);
    }

    expect(projection.roots).toHaveLength(40);
    expect(projection.rootHelpEntries).toHaveLength(40);
    expect(projection.commands).toHaveLength(120);
  });

  it('W2: compiled and plugin CLI dynamic completion avoid re-mapping command lists and double-resolving targets', async () => {
    const commands: CompiledActionCliCommand[] = [];
    for (let i = 0; i < 400; i += 1) {
      commands.push({
        actionId: `action.${i}` as CompiledActionCliCommand['actionId'],
        path: [`group-${i % 20}`, `cmd-${i}`],
        aliases: [],
        visibility: 'canonical',
        description: `Command ${i}`,
        fields: [
          {
            path: 'target',
            flag: '--target',
            aliases: [],
            kind: 'string',
            required: false,
            title: 'Target',
            description: 'Target',
            choices: ['alpha', 'beta'],
            optionsSourceId: 'targets',
            listSeparator: null,
            maxSelections: null,
            visibleWhen: null,
            requiredWhen: null,
            disabledWhen: null,
            minimum: null,
            maximum: null,
            exclusiveMinimum: null,
            exclusiveMaximum: null,
          } as unknown as CompiledActionCliCommand['fields'][number],
        ],
        positionals: [],
        positionalsBeforeLastSegment: [],
        variadicPositional: null,
        deprecated: undefined,
        binding: { path: [`group-${i % 20}`, `cmd-${i}`] },
        spec: {
          id: `action.${i}`,
          inputSchema: z.object({ target: z.optional(z.string()) }),
        } as unknown as CompiledActionCliCommand['spec'],
        wholeInputSchema: z.object({ target: z.optional(z.string()) }),
        callerSchema: z.object({ target: z.optional(z.string()) }),
        routesByTransportMachineId: false,
        transportMachineIdFlags: [],
        transportProjectTargetFlags: [],
        acceptsServerId: false,
        requiresServerId: false,
        requestTimeout: undefined,
      } as unknown as CompiledActionCliCommand);
    }

    // Warm once
    await resolveCompiledActionCliCompletionCandidatesWithDynamicOptions({
      committed: ['group-0', 'cmd-0', '--target'],
      prefix: 'a',
      commands,
      resolveDynamicOptions: async () => ['alpha', 'apricot'],
    });

    const mapSpy = vi.spyOn(Array.prototype, 'map');
    let result: readonly string[];
    try {
      result = await resolveCompiledActionCliCompletionCandidatesWithDynamicOptions({
        committed: ['group-0', 'cmd-0', '--target'],
        prefix: 'a',
        commands,
        resolveDynamicOptions: async () => ['alpha', 'apricot'],
      });
    } finally {
      const callsOnCommands = mapSpy.mock.instances.filter((inst) => inst === commands).length;
      mapSpy.mockRestore();
      // Unmodified code calls commands.map(...) on every completion invocation.
      expect(callsOnCommands).toBe(0);
    }

    expect(result).toEqual(['alpha', 'apricot']);

    // Plugin command dynamic completion must not scan projection.commands twice
    const pluginProjection = resolvePluginCommandMetadata({
      registry: {
        actions: Array.from({ length: 60 }, (_, i) => ({
          pluginId: 'plug',
          definition: { id: `item-${i}` },
          admittedTarget: {
            declaration: {
              id: `item-${i}`,
              title: `Item ${i}`,
              surfaces: ['cli'],
              cli: { path: ['plug', `item-${i}`] },
            },
          },
        })),
      },
      resolveAvailability: () => ({ outcome: 'visible', code: 'available' }),
      reservedRoots: new Set(),
    });
    const pluginRegistry = {
      actions: [
        {
          pluginId: 'plug',
          definition: {
            id: 'item-0',
            inputSchema: {
              type: 'object',
              properties: { mode: { type: 'string', enum: ['fast', 'full'] } },
            },
            inputHints: {
              fields: [{ path: 'mode', optionsSourceId: 'modes' }],
            },
          },
        },
      ],
    };

    const findSpy = vi.spyOn(Array.prototype, 'find');
    let pluginResult: readonly string[];
    try {
      pluginResult = await resolvePluginCommandCompletionCandidatesWithDynamicOptions({
        registry: pluginRegistry,
        projection: pluginProjection,
        committed: ['plug', 'item-0', '--mode'],
        prefix: 'f',
        fallback: [],
        resolveDynamicOptions: async () => ['fast', 'focus'],
      });
    } finally {
      const registryScans = findSpy.mock.instances.filter((inst) => inst === pluginRegistry.actions).length;
      findSpy.mockRestore();
      // Unmodified code resolves plugin target twice (static + dynamic).
      expect(registryScans).toBe(1);
    }
    expect(pluginResult).toEqual(['fast', 'focus', 'full']);
  });

  it('W8: buildAttachSelectionModelFromSessions overlaps isTmuxAvailableFn and session attachment probes concurrently', async () => {
    const sessions = Array.from({ length: 16 }, (_, idx) => createSessionRecordFixture({
      id: `sid_attach_w89_${idx}`,
      active: true,
      encryptionMode: 'plain',
      updatedAt: 1000 + idx,
      metadata: JSON.stringify({ machineId: 'machine-local', flavor: 'codex', path: `/repo/${idx}` }),
    }));

    let inFlight = 0;
    let peakInFlight = 0;
    let tmuxOverlapObserved = false;
    let tmuxInFlight = false;

    sessionHostBridgeState.evaluateAttachEligibility.mockImplementation(async () => ({
      eligible: true,
      agentId: 'codex',
      attachStrategy: 'tmux',
      attachScope: 'local',
      metadata: { machineId: 'machine-local', flavor: 'codex', path: '/repo' },
    }));

    const model = await buildAttachSelectionModelFromSessions({
      accountEncryptionMode: 'plain',
      credentials: { token: 'tok', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      currentMachineId: 'machine-local',
      currentMachineHost: 'host-a',
      sessions,
      isTmuxAvailableFn: async () => {
        tmuxInFlight = true;
        await new Promise((r) => setTimeout(r, 20));
        tmuxInFlight = false;
        return true;
      },
      readTerminalAttachmentInfoFn: async () => {
        if (tmuxInFlight) tmuxOverlapObserved = true;
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return null;
      },
    });

    expect(model.rows).toHaveLength(16);
    expect(peakInFlight).toBeGreaterThanOrEqual(4);
    expect(tmuxOverlapObserved).toBe(true);
  });
});
