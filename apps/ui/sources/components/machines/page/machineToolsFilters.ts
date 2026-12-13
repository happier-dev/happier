/** The Agents & tools tab's kinds (lab b4), in the order its sections stand. */
export type MachineToolsFilter = 'all' | 'agents' | 'skills' | 'mcp' | 'installed' | 'apps' | 'setup';
/** How many of each kind the tab's sections hold; `null` until a section has answered. */
export type MachineToolsCounts = Readonly<Record<Exclude<MachineToolsFilter, 'all'>, number | null>>;

export const MACHINE_TOOLS_NO_COUNTS: MachineToolsCounts = Object.freeze({ agents: null, skills: null, mcp: null, installed: null, apps: null, setup: null });

const KINDS: readonly Exclude<MachineToolsFilter, 'all'>[] = ['agents', 'skills', 'mcp', 'installed', 'apps', 'setup'];

/**
 * The tab's filter chips: All, then each kind with its count. A filter offers only what exists (DESIGN.md "One filter
 * pattern", R4-21): a kind with nothing in it has no chip unless it is the one chosen, and a kind still being read holds
 * its slot.
 */
export function listMachineToolsFilterChips(input: Readonly<{ counts: MachineToolsCounts; filter: MachineToolsFilter }>):
    readonly Readonly<{ id: MachineToolsFilter; count: number | null }>[] {
    const known = KINDS.map((kind) => input.counts[kind]);
    const total = known.every((value) => value !== null) ? known.reduce<number>((sum, value) => sum + (value ?? 0), 0) : null;
    return [
        { id: 'all', count: total },
        ...KINDS.flatMap((kind) => input.counts[kind] === 0 && input.filter !== kind ? [] : [{ id: kind, count: input.counts[kind] }]),
    ];
}
