// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import {
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import {
  Button,
  defineUiSurface,
  PropertyList,
  type PropertyListItem,
} from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, expect, it } from 'vitest';

import { testkitEntryRef } from '../../corpus/testkit/observations.test-support.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import { useTriageTaskAssigneeDirectory, useTriageTaskAssigneeNames } from './taskFields.js';
import {
  projectTriageTaskBlockersV1,
  projectTriageTaskPropertiesV1,
  type TriageTaskRelationCandidateV1,
} from './taskProperties.js';

/**
 * Rounds 5–8 kept finding the next sibling of one cost: a property's picker options built while nothing showed them.
 * New task re-projects its properties on every title keystroke, so this mounts that composition (the Triage property
 * projector feeding the pill row) and counts, across title edits, the three costs: candidate scans, choice listings and
 * ⋯ rows. All stay at zero until a picker opens, and opening one lists its choices once.
 */
const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

const text = ((_key: string, fallback: string) => fallback) as Parameters<
  typeof projectTriageTaskPropertiesV1
>[0]['text'];
const pluralCount = (
  _key: string,
  count: number,
  english: Readonly<{ one: string; other: string }>,
) => (count === 1 ? english.one : english.other);

it("builds no picker options across draft title edits, and lists one picker's choices once when it opens", async () => {
  const counts = { scans: 0, listings: 0, moreRows: 0 };
  // The window's candidates (a genuine boundary for this owner): the projector may look entries up, never walk them.
  const entries = Array.from(
    { length: 200 },
    (_, index): TriageTaskRelationCandidateV1 => {
      const ref = testkitEntryRef({ entryId: String(4000 + index) });
      return {
        key: triageEntryRowKey(ref),
        ref,
        title: `Task ${index}`,
        status: 'unstarted',
      };
    },
  );
  const base = new Map(entries.map((entry) => [entry.key, entry]));
  const candidates: ReadonlyMap<string, TriageTaskRelationCandidateV1> = {
    get size() {
      return base.size;
    },
    get: (key) => base.get(key),
    has: (key) => base.has(key),
    forEach: (...args) => {
      counts.scans++;
      return base.forEach(...args);
    },
    entries: () => {
      counts.scans++;
      return base.entries();
    },
    keys: () => {
      counts.scans++;
      return base.keys();
    },
    values: () => {
      counts.scans++;
      return base.values();
    },
    [Symbol.iterator]: () => {
      counts.scans++;
      return base[Symbol.iterator]();
    },
  };
  const NAMES = new Map([['ada', 'Ada Lovelace']]);
  const people = [
    { id: 'ada', label: 'Ada Lovelace' },
    { id: 'grace', label: 'Grace Hopper' },
  ];
  // Each pill's choices as the pill row reads them: a listing is counted where PropertyList asks for the choices, and a
  // ⋯ row where ⋯ reads a waiting property's name to describe it.
  const counted = (item: PropertyListItem): PropertyListItem => {
    const editor = item.editor;
    const choices =
      editor !== undefined &&
      (editor.kind === 'choice' || editor.kind === 'choices')
        ? editor.choices
        : undefined;
    const listing =
      choices === undefined || !('read' in choices)
        ? {}
        : {
            editor: {
              ...editor!,
              choices: {
                get count() {
                  return choices.count;
                },
                read: () => {
                  counts.listings++;
                  return choices.read();
                },
              },
            } as PropertyListItem['editor'],
          };
    const waiting = item.behindMore === true && item.value === null;
    const label = item.label;
    return Object.defineProperty({ ...item, ...listing }, 'label', {
      enumerable: true,
      get: () => {
        if (waiting) counts.moreRows++;
        return label;
      },
    });
  };
  function Draft() {
    const [title, setTitle] = React.useState('');
    // As New task does: every render re-projects its place's properties from the same candidate window.
    const items = projectTriageTaskPropertiesV1({
      fields: ['parent', 'assigneeIds'],
      values: { parent: null, assigneeIds: ['ada'] },
      candidates,
      fieldChoices: { assigneeIds: people }, assigneeLabels: NAMES,
      text,
      locale: 'en',
      commit: () => undefined,
    });
    const blockers = projectTriageTaskBlockersV1({
      blockedBy: [],
      candidates,
      text,
      pluralCount,
      commit: () => undefined,
    });
    return (
      <>
        <Button
          title={`Type a letter (${title.length})`}
          onPress={() => setTitle((current) => `${current}a`)}
        />
        <PropertyList
          presentation="pills"
          testID="pills"
          items={[...items, blockers.property()].map(counted)}
        />
      </>
    );
  }
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'lazy-pickers', mountNonce: 'lazy-pickers-mount' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <Draft />),
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
  });
  mounted.push(fixture);
  for (let letter = 0; letter < 3; letter += 1) {
    await act(async () => {
      await fixture.press(
        await fixture.getByRole('button', {
          name: `Type a letter (${letter})`,
        }),
      );
    });
  }
  await fixture.getByRole('button', { name: 'Type a letter (3)' });
  // Everything closed across three title edits: no candidate walked, no choice listed, no ⋯ row described.
  expect(counts).toEqual({ scans: 0, listings: 0, moreRows: 0 });
  // The Assignee picker opens: its choices are listed once, from its directory, and the window is still not walked.
  await act(async () => {
    await fixture.press(
      await fixture.getByRole('button', { name: 'Assignees, Ada Lovelace' }),
    );
  });
  expect(counts.listings).toBe(1);
  expect(counts.scans).toBe(0);
});

// Round 9: the same draft with Labels set and its Assignee people loaded. A title edit lists no label directory (the
// closed chips name the chosen labels by id), remaps no people and rebuilds no name Map; the owners keep each of those
// while their inputs are unchanged.
it('lists no label directory, remaps no people and rebuilds no name Map across title edits once people are loaded', async () => {
  const counts = { labelScans: 0, peopleMaps: 0, nameMaps: 0 };
  const scanning = <T extends object>(list: readonly T[], count: () => void): readonly T[] => new Proxy(list, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof value === 'function' && (key === Symbol.iterator || ['map', 'filter', 'some', 'find', 'forEach', 'includes', 'every', 'reduce'].includes(String(key)))) {
        return (...args: unknown[]) => { count(); return (value as (...rest: unknown[]) => unknown).apply(target, args); };
      }
      return value;
    },
  });
  // The repository's label directory, as an exact task read hands it, and the host's people (both genuine boundaries).
  const labelDirectory = scanning([{ id: 'bug', label: 'bug' }, { id: 'docs', label: 'documentation' }], () => { counts.labelScans++; });
  const people = scanning([{ accountId: 'ada', name: 'Ada Lovelace' }, { accountId: 'grace', name: 'Grace Hopper' }],
    () => { counts.peopleMaps++; });
  const ready = Object.freeze({ status: 'ready' as const, people, retry: () => undefined });
  const idle = Object.freeze({ status: 'idle' as const, people: Object.freeze([]), retry: () => undefined });
  const scope = Object.freeze({ serverId: 'home', accountId: 'me' });
  const noCandidates: ReadonlyMap<string, TriageTaskRelationCandidateV1> = new Map();
  let lastNames: unknown = Symbol('none');
  function HappierDraft() {
    const [title, setTitle] = React.useState('');
    const directory = useTriageTaskAssigneeDirectory({ happier: true, scope });
    const names = useTriageTaskAssigneeNames(undefined, directory);
    if (names !== lastNames) { counts.nameMaps++; lastNames = names; }
    const items = projectTriageTaskPropertiesV1({ fields: ['assigneeIds', 'labelIds'], values: { assigneeIds: ['ada'], labelIds: ['docs'] },
      candidates: noCandidates, fieldChoices: { labelIds: labelDirectory as Array<{ id: string; label: string }> },
      ...(names === undefined ? {} : { assigneeLabels: names }), ...(directory === undefined ? {} : { assigneeDirectory: directory }),
      text, locale: 'en', commit: () => undefined });
    return <>
      <Button title={`Type a letter (${title.length})`} onPress={() => setTitle(current => `${current}a`)} />
      <PropertyList presentation="pills" testID="pills" items={items} />
    </>;
  }
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'lazy-pickers-r9', mountNonce: 'lazy-pickers-r9-mount' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <HappierDraft />),
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, peopleDirectory: (request) => request.enabled ? ready : idle }),
  });
  mounted.push(fixture);
  // Load the people: open the Assignees picker once, then close it.
  const assignees = async () => (await fixture.getAllByRole('button')).find(target => target.name?.startsWith('Assignees,'))!;
  await act(async () => { await fixture.press(await assignees()); });
  await fixture.findByRole('button', { name: 'Assignees, Ada Lovelace' });
  await act(async () => { await fixture.press(await assignees()); });
  const settled = { ...counts };
  for (let letter = 0; letter < 3; letter += 1) {
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: `Type a letter (${letter})` })); });
  }
  await fixture.getByRole('button', { name: 'Type a letter (3)' });
  // The closed Labels chip still names the chosen label.
  expect(await fixture.queryByText('documentation')).toBeDefined();
  expect({ labelScans: counts.labelScans - settled.labelScans, peopleMaps: counts.peopleMaps - settled.peopleMaps,
    nameMaps: counts.nameMaps - settled.nameMaps }).toEqual({ labelScans: 0, peopleMaps: 0, nameMaps: 0 });
});
