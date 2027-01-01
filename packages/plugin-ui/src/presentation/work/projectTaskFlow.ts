import type { PieceGroup } from './pieces/pieceGroup.js';

export type TaskFlowNode = Readonly<{
  id: string;
  parentId?: string;
  blockedBy?: readonly string[];
  group?: true;
  state?: PieceGroup;
}>;

type Edge = Readonly<{ from: string; to: string }>;
type GroupId = string | null;
const NONE: readonly string[] = [];

export function isFinishedTaskFlowState(state: PieceGroup | undefined): boolean {
  return state === 'done' || state === 'canceled';
}

function append<K, V>(index: Map<K, V[]>, key: K, value: V) {
  const values = index.get(key);
  if (values) values.push(value);
  else index.set(key, [value]);
}

function reaches<K>(before: ReadonlyMap<K, readonly K[]>, from: K, to: K): boolean {
  const pending = [from];
  const seen = new Set<K>();
  while (pending.length > 0) {
    const key = pending.pop()!;
    if (key === to) return true;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const other of before.get(key) ?? []) pending.push(other);
  }
  return false;
}

/** Lay out the visible Tasks. Authored lines survive even when a folded group can summarize them. */
export function projectTaskFlow(tasks: readonly TaskFlowNode[]) {
  const ids = new Set(tasks.map(task => task.id));
  const groupIds = new Set(tasks.flatMap(task => task.group ? [task.id] : []));
  const members = new Map<GroupId, string[]>();
  const groupByTask = new Map<string, GroupId>();
  const finished = new Map<GroupId, number>();
  for (const task of tasks) {
    const group = task.group ? task.id : task.parentId !== undefined && groupIds.has(task.parentId) ? task.parentId : null;
    groupByTask.set(task.id, group);
    if (!task.group) {
      append(members, group, task.id);
      if (isFinishedTaskFlowState(task.state)) finished.set(group, (finished.get(group) ?? 0) + 1);
    }
  }

  const edges: Edge[] = [];
  const before = new Map<string, string[]>();
  const behind = new Map<string, string[]>();
  const edgesByGroup = new Map<GroupId, Edge[]>();
  const groupLinks = new Map<GroupId, Set<GroupId>>();
  for (const { id, blockedBy } of tasks) {
    const target = groupByTask.get(id) ?? null;
    for (const from of new Set(blockedBy)) {
      if (!ids.has(from)) continue;
      const edge = { from, to: id };
      edges.push(edge);
      append(before, id, from);
      append(behind, from, id);
      const source = groupByTask.get(from) ?? null;
      if (source !== target) {
        const links = groupLinks.get(target);
        if (links) links.add(source);
        else groupLinks.set(target, new Set([source]));
      } else if (!groupIds.has(id) && !groupIds.has(from)) append(edgesByGroup, target, edge);
    }
  }

  const columns = new Map<string, number>();
  const remaining = new Map<string, number>();
  const queue: string[] = [];
  for (const { id, group } of tasks) {
    if (group) continue;
    const count = (before.get(id) ?? NONE).filter(from => !groupIds.has(from) && groupByTask.get(from) === groupByTask.get(id)).length;
    columns.set(id, 0);
    remaining.set(id, count);
    if (count === 0) queue.push(id);
  }
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const id = queue[cursor]!;
    for (const to of behind.get(id) ?? NONE) {
      if (groupIds.has(to) || groupByTask.get(to) !== groupByTask.get(id)) continue;
      columns.set(to, Math.max(columns.get(to)!, columns.get(id)! + 1));
      const count = remaining.get(to)! - 1;
      remaining.set(to, count);
      if (count === 0) queue.push(to);
    }
  }

  const order: GroupId[] = [...groupIds];
  if (members.has(null)) order.push(null);
  const position = new Map(order.map((id, index) => [id, index]));
  const groupBefore = new Map<GroupId, GroupId[]>();
  // Mutual dependencies between different pieces can form a loop between their groups.
  // Prefer the saved order for that summary while retaining every authored line above.
  for (const to of order) {
    for (const from of groupLinks.get(to) ?? []) {
      if (position.get(from)! < position.get(to)!) append(groupBefore, to, from);
    }
  }
  for (const to of order) {
    for (const from of groupLinks.get(to) ?? []) {
      if (position.get(from)! > position.get(to)! && !reaches(groupBefore, from, to)) append(groupBefore, to, from);
    }
  }
  const depth = new Map<GroupId, number>();
  function depthOf(id: GroupId): number {
    const known = depth.get(id);
    if (known !== undefined) return known;
    let row = 0;
    for (const from of groupBefore.get(id) ?? []) row = Math.max(row, depthOf(from) + 1);
    depth.set(id, row);
    return row;
  }
  const rows: { id: GroupId; members: readonly string[]; after: readonly GroupId[]; edges: readonly Edge[]; finished: number }[][] = [];
  for (const id of order) {
    const parents = groupBefore.get(id) ?? [];
    const after = parents.filter(from => !parents.some(other => other !== from && reaches(groupBefore, other, from)));
    const row = depthOf(id);
    (rows[row] ??= []).push({ id, members: members.get(id) ?? NONE, after, edges: edgesByGroup.get(id) ?? [], finished: finished.get(id) ?? 0 });
  }
  return { rows, edges, groupByTask, before, behind, columns };
}
