import type { ArtifactRevisionV1 } from '../../artifacts/artifactRevisionV1.js';
import type { SessionCrewRosterV1 } from '../../prompts/roles/sessionRolesSnapshot.js';
import {
  areSameAuthoredCrewRowsV1, findCrewRosterIssuesV1, readAuthoredCrewRowV1,
  type CrewArtifactV1, type CrewRowV1,
} from './crewArtifactV1.js';

export type CrewUpdateChangeV1 =
  | Readonly<{ kind: 'new'; rowId: string; row: CrewRowV1 }>
  | Readonly<{ kind: 'changed'; rowId: string; previous: CrewRowV1; row: CrewRowV1 }>
  | Readonly<{ kind: 'removed'; rowId: string; previous: CrewRowV1 }>;

/** What saving these rows adds, changes and removes, each row once by its `rowId`. */
export function readCrewRowChangesV1(previous: ReadonlyMap<string, CrewRowV1>, replacement: ReadonlyMap<string, CrewRowV1>,
  rowIds: Iterable<string> = new Set([...replacement.keys(), ...previous.keys()])): readonly CrewUpdateChangeV1[] {
  const changes: CrewUpdateChangeV1[] = [];
  for (const rowId of rowIds) {
    const before = previous.get(rowId);
    const row = replacement.get(rowId);
    if (row && !before) changes.push({ kind: 'new', rowId, row });
    else if (row && before && !areSameAuthoredCrewRowsV1(row, before)) {
      changes.push({ kind: 'changed', rowId, previous: before, row });
    } else if (!row && before) changes.push({ kind: 'removed', rowId, previous: before });
  }
  return changes;
}

/** Applies the session's recorded edit operands to the Crew as opened for the summary. */
export function prepareCrewUpdateV1({ roster, crew, revision }: Readonly<{
  roster: SessionCrewRosterV1;
  crew: CrewArtifactV1;
  revision: ArtifactRevisionV1;
}>) {
  const source = roster.source.kind === 'session_edit' ? roster.source.crew : undefined;
  const visibleRows = new Map(roster.rows.map(row => [row.rowId, row]));
  const previous = new Map(crew.members.map(row => [row.rowId, row]));
  const replacement = new Map(previous);
  const saved = (roster.editedRowIds ?? []).map(rowId => {
    const snapshot = visibleRows.get(rowId);
    const row = snapshot ? readAuthoredCrewRowV1(snapshot) : null;
    if (row) replacement.set(rowId, row);
    else replacement.delete(rowId);
    return { rowId, row };
  });
  const summaryOrder = new Set(saved.map(({ rowId }) => rowId));
  const reparentedFrom = new Map<string, string>();

  for (const [rowId, row] of replacement) {
    if (!row.parentRowId) continue;
    const parent = replacement.get(row.parentRowId);
    if (parent?.as === 'session' && parent.setup?.kind !== 'crew') continue;
    const { parentRowId: _parent, ...atRoot } = row;
    replacement.set(rowId, atRoot);
    if (summaryOrder.has(rowId)) reparentedFrom.set(rowId, row.parentRowId);
    summaryOrder.add(rowId);
  }

  // Emit each earlier parent once, moving a parent ahead of its child when the
  // summary combines a newly added parent with a pre-existing member.
  const members: CrewRowV1[] = [];
  const remaining = new Map(replacement);
  for (const start of replacement.values()) {
    const ancestry: CrewRowV1[] = [];
    for (let row = remaining.get(start.rowId); row; row = remaining.get(row.parentRowId ?? '')) {
      ancestry.push(row);
      remaining.delete(row.rowId);
    }
    for (let index = ancestry.length - 1; index >= 0; index -= 1) members.push(ancestry[index]!);
  }

  return {
    expectedRevision: revision,
    changedSinceStart: source !== undefined
      && (source.revision.headerVersion !== revision.headerVersion || source.revision.bodyVersion !== revision.bodyVersion),
    changes: readCrewRowChangesV1(previous, replacement, summaryOrder),
    crew: { ...crew, members },
    issues: findCrewRosterIssuesV1(members, crew.lead?.rowId),
    saved,
    reparentedFrom: reparentedFrom.size ? Object.fromEntries(reparentedFrom) : undefined,
  };
}
