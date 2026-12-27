/** Every created computer's Machine id begins with this; what tells two of them apart comes after it. */
export const MANAGED_GUEST_MACHINE_ID_PREFIX = 'managed_guest_';

export type MachineNameMetadata = Readonly<{ displayName?: string | null; host?: string | null }>;

/** The authored name, else the host; presentation adapters own unreadable/unnamed placeholders. */
export function readMachineName(metadata: MachineNameMetadata | null | undefined): string | null {
    const displayName = typeof metadata?.displayName === 'string' ? metadata.displayName.trim() : '';
    const host = typeof metadata?.host === 'string' ? metadata.host.trim() : '';
    return displayName || host || null;
}

type MachineNameSource = Readonly<{
    id: string;
    name: string;
    host?: string | null;
    ownerName?: string | null;
    /** Loading text is not an identity and must not gain an id suffix. */
    disambiguate?: boolean;
}>;

const MACHINE_ID_HINT_MIN_LENGTH = 4;

function sharedPrefixLength(left: string, right: string): number {
    const limit = Math.min(left.length, right.length);
    let length = 0;
    while (length < limit && left.charCodeAt(length) === right.charCodeAt(length)) length += 1;
    return length;
}

/**
 * Each id's shortest prefix (never under the minimum) that no other id in the group starts with. In code-unit
 * order an id shares its longest prefix with a neighbour, so one sort replaces comparing every pair.
 */
function uniqueIdHints(ids: readonly string[]): ReadonlyMap<string, string> {
    const sorted = [...ids].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    const hints = new Map<string, string>();
    sorted.forEach((id, index) => {
        const shared = Math.max(
            index > 0 ? sharedPrefixLength(id, sorted[index - 1]!) : 0,
            index + 1 < sorted.length ? sharedPrefixLength(id, sorted[index + 1]!) : 0,
        );
        const length = Math.max(Math.min(MACHINE_ID_HINT_MIN_LENGTH, id.length), shared + 1);
        hints.set(id, length < id.length ? id.slice(0, length) : id);
    });
    return hints;
}

/** The part of an id a person can tell computers apart by: the beginning every created computer shares says nothing. */
function distinctiveId(id: string): string {
    return id.startsWith(MANAGED_GUEST_MACHINE_ID_PREFIX) ? id.slice(MANAGED_GUEST_MACHINE_ID_PREFIX.length) : id;
}

type NamedMachine = Readonly<{ name: string; host: string; machine: MachineNameSource }>;

/**
 * Same-name Machines use a distinct host or owner, then a stable id hint when neither is distinct.
 * The chosen hints share one namespace inside each name group.
 */
export function resolveMachineDisplayNameParts(machines: readonly MachineNameSource[]): ReadonlyMap<string, Readonly<{ name: string; hint: string | null }>> {
    const groups = new Map<string, NamedMachine[]>();
    // An inventory selects its first row for an id; a later duplicate neither names it nor affects its peers.
    const seen = new Set<string>();
    for (const machine of machines) {
        if (seen.has(machine.id)) continue;
        seen.add(machine.id);
        const name = machine.name;
        const entry: NamedMachine = { name, host: machine.host?.trim() ?? '', machine };
        const key = name.toLocaleLowerCase();
        const group = groups.get(key);
        if (group) group.push(entry);
        else groups.set(key, [entry]);
    }
    const resolved = new Map<string, Readonly<{ name: string; hint: string | null }>>();
    for (const [key, group] of groups) {
        const hostCounts = new Map<string, number>();
        const ownerCounts = new Map<string, number>();
        for (const { host, machine } of group) {
            const hostKey = host.toLocaleLowerCase();
            hostCounts.set(hostKey, (hostCounts.get(hostKey) ?? 0) + 1);
            const owner = machine.ownerName?.trim().toLocaleLowerCase();
            if (owner) ownerCounts.set(owner, (ownerCounts.get(owner) ?? 0) + 1);
        }
        const chosen = new Map<string, string>();
        const hintCounts = new Map<string, number>();
        for (const { name, host, machine } of group) {
            if (group.length < 2 || machine.disambiguate === false) {
                resolved.set(machine.id, { name, hint: null });
                continue;
            }
            const hostKey = host.toLocaleLowerCase();
            const owner = machine.ownerName?.trim();
            const hint = host && hostKey !== key && hostCounts.get(hostKey) === 1 ? host
                : owner && ownerCounts.get(owner.toLocaleLowerCase()) === 1 ? owner : null;
            if (hint) {
                const hintKey = hint.toLocaleLowerCase();
                hintCounts.set(hintKey, (hintCounts.get(hintKey) ?? 0) + 1);
                chosen.set(machine.id, hint);
            }
        }
        const fallback = new Map<string, string>();
        const used = new Set<string>();
        for (const { name, machine: { id } } of group) {
            if (resolved.has(id)) continue;
            const hint = chosen.get(id);
            if (hint && hintCounts.get(hint.toLocaleLowerCase()) === 1) {
                resolved.set(id, { name, hint });
                used.add(hint.toLocaleLowerCase());
            } else {
                fallback.set(id, name);
            }
        }
        if (fallback.size) {
            const hints = uniqueIdHints(group.map(({ machine }) => distinctiveId(machine.id)));
            // In id order, so the same computers read the same whatever order they arrive in.
            for (const id of [...fallback.keys()].sort()) {
                const name = fallback.get(id)!;
                const distinctive = distinctiveId(id);
                let hint = hints.get(distinctive)!;
                while (used.has(hint.toLocaleLowerCase())) {
                    hint = hint.length < distinctive.length ? distinctive.slice(0, hint.length + 1) : `${hint}·`;
                }
                resolved.set(id, { name, hint });
                used.add(hint.toLocaleLowerCase());
            }
        }
    }
    // Callers read names in inventory order.
    const names = new Map<string, Readonly<{ name: string; hint: string | null }>>();
    for (const machine of machines) names.set(machine.id, resolved.get(machine.id)!);
    return names;
}
