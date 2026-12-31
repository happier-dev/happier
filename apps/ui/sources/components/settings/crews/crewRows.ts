import type { CrewArtifactV1, CrewRowV1 } from '@happier-dev/protocol/sessions';
import type { TreeDragSource, TreeInstruction, TreeRow, WindowBounds, WindowPointer } from '@/components/ui/treeDragDrop/treeDragDropTypes';
import { resolveTreeInstruction } from '@/components/ui/treeDragDrop/resolveTreeInstruction';

export function updateCrewRow(crew: CrewArtifactV1, rowId: string, change: (row: CrewRowV1) => CrewRowV1): CrewArtifactV1 {
    if (crew.lead?.rowId === rowId) {
        const lead = change(crew.lead);
        return lead === crew.lead ? crew : { ...crew, lead };
    }
    const index = crew.members.findIndex(row => row.rowId === rowId);
    if (index < 0) return crew;
    const row = crew.members[index]!;
    const next = change(row);
    if (next === row) return crew;
    const members = [...crew.members];
    members[index] = next;
    return { ...crew, members };
}

/** Switches one member between a Session and a subagent while keeping its authored setup. */
export function toggleCrewRowAs(crew: CrewArtifactV1, rowId: string): CrewArtifactV1 {
    const row = projectCrewRows(crew).byId.get(rowId)?.row;
    if (!row || crew.lead?.rowId === rowId || (row.as === 'session' && row.setup?.kind === 'crew')) return crew;
    const nextAs: CrewRowV1['as'] = row.as === 'session' ? 'subagent' : 'session';
    const members = crew.members.map(member => {
        if (member.rowId === rowId) return { ...member, as: nextAs };
        if (row.as === 'session' && member.parentRowId === rowId) {
            if (row.parentRowId !== undefined) return { ...member, parentRowId: row.parentRowId };
            const { parentRowId: _parent, ...rest } = member;
            return rest;
        }
        return member;
    });
    return { ...crew, members };
}

export function acceptsCrewChildren(row: CrewRowV1): boolean {
    return row.as === 'session' && row.setup?.kind !== 'crew';
}

type CrewTreeRow = Readonly<{ row: CrewRowV1; depth: number; index: number }>;

export function projectCrewRows(crew: CrewArtifactV1) {
    const children = new Map<string | undefined, CrewRowV1[]>();
    const byId = new Map<string, CrewTreeRow>();
    for (const row of crew.members) {
        const siblings = children.get(row.parentRowId);
        if (siblings) siblings.push(row);
        else children.set(row.parentRowId, [row]);
    }
    const ordered: CrewTreeRow[] = [];
    function visit(row: CrewRowV1, depth: number) {
        const entry = { row, depth, index: ordered.length };
        byId.set(row.rowId, entry);
        ordered.push(entry);
        for (const child of children.get(row.rowId) ?? []) visit(child, depth + 1);
    }
    if (crew.lead) visit(crew.lead, 0);
    for (const row of children.get(undefined) ?? []) visit(row, 1);
    return { ordered, byId, children, ...(crew.lead ? { lead: crew.lead } : {}) };
}

export type CrewRows = ReturnType<typeof projectCrewRows>;

/** Who starts a row, nearest first: the Sessions it hangs from, then the lead. */
export function crewRowStarters(rows: CrewRows, row: CrewRowV1): readonly CrewRowV1[] {
    const starters: CrewRowV1[] = [];
    for (let id = row.parentRowId; id; id = starters[starters.length - 1]?.parentRowId) {
        const parent = rows.byId.get(id)?.row;
        if (!parent || starters.includes(parent)) break;
        starters.push(parent);
    }
    const { lead } = rows;
    if (lead && lead.rowId !== row.rowId && !starters.includes(lead)) starters.push(lead);
    return starters;
}

export function crewBranch(rows: CrewRows, rowId: string): readonly CrewTreeRow[] {
    const root = rows.byId.get(rowId);
    if (!root) return [];
    let end = root.index + 1;
    while (end < rows.ordered.length && rows.ordered[end]!.depth > root.depth) end++;
    return rows.ordered.slice(root.index, end);
}

export function projectCrewBranchDraft(crew: CrewArtifactV1, rowId: string, name: string): CrewArtifactV1 | null {
    const branch = crewBranch(projectCrewRows(crew), rowId);
    const root = branch[0]?.row;
    if (!root || !acceptsCrewChildren(root)) return null;
    const { parentRowId: _parent, ...lead } = root;
    const members = branch.slice(1).map(({ row }) => {
        if (row.parentRowId !== rowId) return row;
        const { parentRowId: _parent, ...member } = row;
        return member;
    });
    return { name, lead, members };
}

export function deleteCrewBranch(crew: CrewArtifactV1, rowId: string): CrewArtifactV1 {
    if (crew.lead?.rowId === rowId) return { ...crew, lead: undefined };
    const branch = new Set(crewBranch(projectCrewRows(crew), rowId).map(entry => entry.row.rowId));
    if (branch.size === 0) return crew;
    return { ...crew, members: crew.members.filter(row => !branch.has(row.rowId)) };
}

/** The drag owner supplies the same admission for pointer, grip and Move to. */
export function resolveCrewMove(rows: CrewRows, rowId: string, targetId: string,
    place: 'before' | 'inside' | 'after' | Readonly<{ bounds: WindowBounds; pointer: WindowPointer }>, depthLimit: number | null): TreeInstruction {
    const branch = crewBranch(rows, rowId);
    const root = branch[0];
    const target = rows.byId.get(targetId);
    if (!root || root.depth === 0 || !target) return { kind: 'blocked', reason: 'no-target' };
    const bounds = typeof place === 'string' ? { x: 0, y: 0, width: 1, height: 1 } : place.bounds;
    const geometry: TreeRow = {
        id: targetId, parentId: target.row.parentRowId ?? null, containerId: 'crew',
        depth: target.depth, kind: acceptsCrewChildren(target.row) ? 'container' : 'leaf',
        bounds,
    };
    const source: TreeDragSource = {
        id: rowId, kind: acceptsCrewChildren(root.row) ? 'container' : 'leaf',
        excludedDescendantIds: new Set(branch.slice(1).map(entry => entry.row.rowId)),
        branchHeight: branch.reduce((height, entry) => Math.max(height, entry.depth - root.depth), 0),
    };
    const pointer = typeof place === 'string' ? { x: 0.5, y: { before: 0.1, inside: 0.5, after: 0.9 }[place] } : place.pointer;
    return resolveTreeInstruction({
        rows: [geometry], dropZones: [], source, pointer,
        rules: {
            canNestInto: () => acceptsCrewChildren(target.row),
            canReorderAround: () => target.depth > 0,
            maxDepth: depthLimit ?? undefined,
        },
    }).instruction;
}

export function moveCrewBranch(crew: CrewArtifactV1, rowId: string, instruction: TreeInstruction): CrewArtifactV1 {
    if (instruction.kind !== 'nest-into' && instruction.kind !== 'reorder-before' && instruction.kind !== 'reorder-after') return crew;
    const rows = projectCrewRows(crew);
    const { targetId, kind } = instruction;
    const branch = crewBranch(rows, rowId);
    if (branch.length === 0 || !rows.byId.has(targetId) || branch.some(entry => entry.row.rowId === targetId)) return crew;
    const parentRowId = instruction.parentId === crew.lead?.rowId ? undefined : instruction.parentId ?? undefined;
    const row = branch[0]!.row;
    if (kind === 'nest-into' && row.parentRowId === parentRowId) return crew;
    const branchIds = new Set(branch.map(entry => entry.row.rowId));
    const remaining = rows.ordered.filter(entry => entry.depth !== 0 && !branchIds.has(entry.row.rowId)).map(entry => entry.row);
    const anchor = kind === 'reorder-before' ? targetId : crewBranch(rows, targetId)
        .filter(entry => !branchIds.has(entry.row.rowId)).at(-1)?.row.rowId;
    const index = remaining.findIndex(entry => entry.rowId === anchor);
    const insertAt = index < 0 ? 0 : kind === 'reorder-before' ? index : index + 1;
    remaining.splice(insertAt, 0, { ...row, parentRowId }, ...branch.slice(1).map(entry => entry.row));
    if (row.parentRowId === parentRowId && remaining.every((entry, order) => entry.rowId === rows.ordered[order + (crew.lead ? 1 : 0)]?.row.rowId)) return crew;
    return { ...crew, members: remaining };
}
