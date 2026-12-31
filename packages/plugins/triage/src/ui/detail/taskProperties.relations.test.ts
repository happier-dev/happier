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
      // A parent always comes from the task's own source (delta check 37).
      source: rows[0]!.entryRef.source,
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
    expect(blockers.property().editor).toMatchObject({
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
    const parentChoices = parent.kind === 'choice' ? parent.choices : [];
    expect('read' in parentChoices ? parentChoices.read() : parentChoices).toEqual(expected);
    const blockerEditor = blockers.property().editor!;
    const blockerChoices = blockerEditor.kind === 'choices' ? blockerEditor.choices : [];
    expect('read' in blockerChoices ? blockerChoices.read() : blockerChoices).toEqual(expected);
    // "Add a blocker" in the story chapter offers the same rows.
    expect(blockers.choices.read()).toEqual(expected);
  });

  // Round 2 decision 14: blockers the window cannot name are one quiet row ("1 blocker you can't see here"), counted
  // in its own plural form and removed together; the ones it can name keep their rows and their remove.
  it('says the blockers this list cannot name as one counted row, removed on its own', () => {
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
    expect(blockers.open).toBe(3);
    // Removing the named blocker keeps the unseen ones.
    named!.onRemove!();
    expect(removed).toEqual([{ blockedBy: [testkitEntryRef({ entryId: 'unseen-1' }), testkitEntryRef({ entryId: 'unseen-2' })] }]);
    unseen!.onRemove!();
    expect(removed.at(-1)).toEqual({ blockedBy: [listed] });
  });

  // Delta check 37: New task's Parent listed every list row (GitHub issues under "Happier tasks"). A draft has no
  // entry of its own, so it names the source it will be created in, and the same-source rule always applies.
  it('offers a draft only same-source parents, from the source it will be created in', () => {
    const github = { pluginId: 'happier.scm-github', localId: 'github' };
    const own = rows[0]!.entryRef.source;
    const foreignRef = { ...testkitEntryRef({ entryId: '174' }), source: github };
    const candidates = new Map(triageTaskRelationCandidatesV1(rows));
    candidates.set('foreign', { key: 'foreign', ref: foreignRef, title: 'GitHub issue #174', status: 'unstarted' });
    const parent = projectTriageTaskPropertiesV1({ fields: ['parent'], values: { parent: null }, candidates, source: own,
      text, commit: () => undefined }).find(item => item.id === 'parent')!.editor!;
    const listed = parent.kind === 'choice' ? ('read' in parent.choices ? parent.choices.read() : parent.choices) : [];
    expect(listed.map(choice => choice.label)).not.toContain('GitHub issue #174');
    expect(listed).toHaveLength(rows.length);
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

  // Round-5 re-hunt P2 #1: the blocker owner builds picker options only for a picker that exists and opens. A read-only
  // chapter (no Add) and an editable one at rest scan no candidates; the draft's property is built only when asked.
  it('builds blocker options only when a picker reads them, counting whole-candidate scans', () => {
    const manyRows = Array.from({ length: 200 }, (_, i) => row(String(2000 + i), `Task ${i}`, { updatedAtMs: 2000 + i }));
    const base = triageTaskRelationCandidatesV1(manyRows);
    let scans = 0;
    const instrumented: ReadonlyMap<string, ReturnType<typeof base.get> extends infer V ? NonNullable<V> : never> = {
      get size() { return base.size; },
      get: (key) => base.get(key),
      has: (key) => base.has(key),
      forEach: (...args) => { scans += 1; return base.forEach(...args); },
      entries: () => { scans += 1; return base.entries(); },
      keys: () => { scans += 1; return base.keys(); },
      values: () => { scans += 1; return base.values(); },
      [Symbol.iterator]: () => { scans += 1; return base[Symbol.iterator](); },
    };
    const plural = (_key: string, count: number, english: Readonly<{ one: string; other: string }>) =>
      count === 1 ? english.one : english.other;
    const held = manyRows.slice(0, 2).map(r => r.entryRef);
    const readOnly = projectTriageTaskBlockersV1({ blockedBy: held, candidates: instrumented, text, pluralCount: plural });
    expect(readOnly.entries).toHaveLength(2);
    expect(scans).toBe(0);
    const editable = projectTriageTaskBlockersV1({ blockedBy: held, self: manyRows[5]!.entryRef, candidates: instrumented,
      text, pluralCount: plural, commit: () => undefined });
    expect(editable.entries).toHaveLength(2);
    // The Add control knows whether anything is left to add without listing it.
    expect(editable.choices.count).toBe(200 - 2 - 1);
    expect(scans).toBe(0);
    // Opening the picker lists the options once, however often it reads them.
    expect(editable.choices.read()).toHaveLength(197);
    editable.choices.read();
    expect(scans).toBe(1);
    // The draft's property is its own read.
    expect(editable.property().editor).toMatchObject({ kind: 'choices' });
  });

  // Round-6 re-hunt P2 #2: a draft re-renders its pills on every title keystroke. Its Blocked by property hands its
  // choices as a count and a read, so building the property walks nothing until a picker reads it.
  it('builds the draft\'s Blocked by property without listing its choices', () => {
    const manyRows = Array.from({ length: 200 }, (_, i) => row(String(3000 + i), `Task ${i}`, { updatedAtMs: 3000 + i }));
    const base = triageTaskRelationCandidatesV1(manyRows);
    let scans = 0;
    const instrumented: ReadonlyMap<string, ReturnType<typeof base.get> extends infer V ? NonNullable<V> : never> = {
      get size() { return base.size; },
      get: (key) => base.get(key),
      has: (key) => base.has(key),
      forEach: (...args) => { scans += 1; return base.forEach(...args); },
      entries: () => { scans += 1; return base.entries(); },
      keys: () => { scans += 1; return base.keys(); },
      values: () => { scans += 1; return base.values(); },
      [Symbol.iterator]: () => { scans += 1; return base[Symbol.iterator](); },
    };
    const plural = (_key: string, count: number, english: Readonly<{ one: string; other: string }>) =>
      count === 1 ? english.one : english.other;
    for (let keystroke = 0; keystroke < 3; keystroke += 1) {
      const draft = projectTriageTaskBlockersV1({ blockedBy: [], candidates: instrumented, text, pluralCount: plural,
        commit: () => undefined });
      const editor = draft.property().editor!;
      expect(editor.kind === 'choices' && 'read' in editor.choices && editor.choices.count).toBe(200);
    }
    expect(scans).toBe(0);
  });
});
