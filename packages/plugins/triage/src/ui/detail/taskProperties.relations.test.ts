import { describe, expect, it } from 'vitest';

import {
  testkitEntryRef,
  testkitObservation,
} from '../../corpus/testkit/observations.test-support.js';
import {
  foldTriageListWindow,
  TRIAGE_LIST_DEFAULT_LENS_V1,
} from '../../projection/listWindow.js';
import {
  projectTriageTaskBlockersV1,
  projectTriageTaskPropertiesV1,
  projectTriageTaskRelationEntryV1,
  triageTaskRelationCandidatesV1,
} from './taskProperties.js';

const text = ((_key: string, fallback: string) => fallback) as Parameters<
  typeof projectTriageTaskPropertiesV1
>[0]['text'];

function row(
  entryId: string,
  title: string,
  options: Readonly<{ updatedAtMs: number; done?: boolean }>,
) {
  const base = testkitObservation();
  if (base.outcome.kind !== 'present')
    throw new Error('Expected a present fixture');
  const entryRef = testkitEntryRef({ entryId });
  return foldTriageListWindow({
    observations: [
      {
        ...base,
        entryRef,
        outcome: {
          ...base.outcome,
          localRef: {
            kindId: entryRef.kindId,
            collisionScope: entryRef.collisionScope,
            entryId,
          },
          sourceUpdatedAtMs: options.updatedAtMs,
          snapshot: {
            ...base.outcome.snapshot,
            title,
            designation: `#${entryId}`,
            state:
              options.done === true
                ? { presentation: 'resolved' as const, nativeLabel: 'Done' }
                : { presentation: 'active' as const, nativeLabel: 'Open' },
          },
        },
      },
    ],
    lanes: [],
    configuredSourcesStatus: 'complete',
    activeSourceInstanceIds: [base.sourceInstanceId],
    lens: TRIAGE_LIST_DEFAULT_LENS_V1,
    assembledAtMs: 1_000,
  }).rows[0]!;
}

// The window's own order (by status lane) is not what a person picks a relation by.
const rows = [
  row(
    '832',
    'Light/SQLite relay: session-list responses hold the only DB connection',
    { updatedAtMs: 3_000 },
  ),
  row('877', 'Desktop 0.2.21: React #185 in session transcript', {
    updatedAtMs: 1_000,
    done: true,
  }),
  row('887', 'CLI (macOS): second happier opencode on the same machine fails', {
    updatedAtMs: 5_000,
  }),
];

describe('task relation pickers (Parent, Blocked by)', () => {
  it('offer one searchable picker: the title, the designation as trailing meta, open and recent entries first', () => {
    const candidates = triageTaskRelationCandidatesV1(rows);
    const parent = projectTriageTaskPropertiesV1({
      fields: ['parent'],
      values: { parent: null },
      candidates,
      commit: () => undefined,
      text,
    }).find((item) => item.id === 'parent')!.editor!;
    const blockers = projectTriageTaskBlockersV1({
      blockedBy: [],
      candidates,
      text,
      commit: () => undefined,
    });
    expect(parent).toMatchObject({ kind: 'choice', searchable: true });
    expect(blockers.property.editor).toMatchObject({
      kind: 'choices',
      searchable: true,
    });
    const expected = [
      {
        id: expect.any(String),
        label: 'CLI (macOS): second happier opencode on the same machine fails',
        meta: '#887',
      },
      {
        id: expect.any(String),
        label:
          'Light/SQLite relay: session-list responses hold the only DB connection',
        meta: '#832',
      },
      {
        id: expect.any(String),
        label: 'Desktop 0.2.21: React #185 in session transcript',
        meta: '#877',
      },
    ];
    expect(parent.kind === 'choice' && parent.choices).toEqual(expected);
    const blockerEditor = blockers.property.editor!;
    expect(blockerEditor.kind === 'choices' && blockerEditor.choices).toEqual(
      expected,
    );
    // "Add a blocker" in the story chapter offers the same rows.
    expect(blockers.choices).toEqual(expected);
  });

  // Round 2 decision 14: blockers the window cannot name are one quiet row ("1 blocker you can't see here"), counted
  // in its own plural form, never removable from here; the ones it can name keep their rows and their remove.
  it('says the blockers this list cannot name as one counted, unremovable row', () => {
    const candidates = triageTaskRelationCandidatesV1(rows);
    const listed = rows[0]!.entryRef;
    const removed: unknown[] = [];
    const plural = (key: string, count: number, english: Readonly<{ one: string; other: string }>) =>
      `${key}:${count === 1 ? english.one : english.other.replace('{count}', String(count))}`;
    const blockers = projectTriageTaskBlockersV1({
      blockedBy: [testkitEntryRef({ entryId: 'unseen-1' }), listed, testkitEntryRef({ entryId: 'unseen-2' })],
      candidates,
      text,
      pluralCount: plural,
      commit: (fields) => { removed.push(fields); },
    });
    expect(blockers.entries).toHaveLength(2);
    const [named, unseen] = blockers.entries;
    expect(named!.onRemove).toBeDefined();
    expect(unseen).toMatchObject({ title: 'tasks.relations.unseenBlockers:2 blockers you can\u2019t see here', unavailable: true });
    expect(unseen!.onRemove).toBeUndefined();
    expect(blockers.open).toBe(3);
    // Removing the named blocker keeps the unseen ones.
    named!.onRemove!();
    expect(removed).toEqual([{ blockedBy: [testkitEntryRef({ entryId: 'unseen-1' }), testkitEntryRef({ entryId: 'unseen-2' })] }]);
  });

  it('projects sub-task relation entries in O(1) per entry without scanning all candidates (R2-UI-5)', () => {
    const manyRows = Array.from({ length: 200 }, (_, i) =>
      row(String(1000 + i), `Task ${i}`, { updatedAtMs: 1000 + i, done: i % 3 === 0 }),
    );
    const baseCandidates = triageTaskRelationCandidatesV1(manyRows);
    let valuesScans = 0;
    const instrumented: ReadonlyMap<string, ReturnType<typeof baseCandidates.get> extends infer V ? NonNullable<V> : never> = {
      get size() { return baseCandidates.size; },
      get: (key) => baseCandidates.get(key),
      has: (key) => baseCandidates.has(key),
      forEach: (...args) => { valuesScans += 1; return baseCandidates.forEach(...args); },
      entries: () => { valuesScans += 1; return baseCandidates.entries(); },
      keys: () => { valuesScans += 1; return baseCandidates.keys(); },
      values: () => { valuesScans += 1; return baseCandidates.values(); },
      [Symbol.iterator]: () => { valuesScans += 1; return baseCandidates[Symbol.iterator](); },
    };

    const childRefs = manyRows.slice(0, 10).map((r) => r.entryRef);
    const projected = childRefs.map((ref) =>
      projectTriageTaskRelationEntryV1(ref, instrumented, text),
    );
    expect(projected).toHaveLength(10);
    expect(projected[0]).toMatchObject({ title: 'Task 0', designation: '#1000', status: 'completed' });
    // Cost contract (R2-UI-5): O(K) lookups, 0 full-map scans!
    expect(valuesScans).toBe(0);
  });
});
