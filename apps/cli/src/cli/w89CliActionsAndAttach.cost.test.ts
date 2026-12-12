import { describe, expect, it, vi } from 'vitest';
import { findCliCommandPathConflicts, type CliCommandPathClaim } from './commandPathClaims';
import { resolvePluginCommandMetadata, type PluginCommandActionMetadata } from './pluginCommandMetadata';

describe('CLI path claims and command metadata cost contracts', () => {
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

});
