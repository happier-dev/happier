import { describe, expect, it, vi } from 'vitest';
import { listSessionPresentationStatesForWorkStatusFilterV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { matchSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import {
  buildCollectionConditionEditorLabels,
  buildCollectionConditionMenu,
  collectionConditionValueLabels,
  resolveCollectionConditionMenuSelection,
} from '@happier-dev/plugin-ui/components';
import { getStorage } from '@/sync/domains/state/storageStore';
import { readSessionOrganizationProjectionCached } from '@/sync/store/hooks';
import type { SessionOrganizationProjection, UiSessionOrganizationFolder } from '@/sync/domains/session/organization/types';

import {
  buildSessionListConditionLabels,
  buildSessionListFilterEditorLabels,
} from './SessionListFilterControl';
import {
  applySessionListConditionEdit,
  buildSessionListConditionBindings,
  buildSessionListConditionModel,
  resolveSessionListBaseConditionFields,
  restoreSessionListConditionToBase,
} from './sessionListConditionFields';
import { createSessionListViewFilterDefaults } from './sessionListViewFilters';
import { toStoredSessionListFilter } from './storedSessionListFilter';
import { buildSessionListFilterSectionOptions } from './useSessionListFilterLocalOptions';

const base = createSessionListViewFilterDefaults({
  scope: 'my_work',
  homeServerIds: ['home-a', 'home-b'],
});
const writers = () => ({
  updateFilters: vi.fn(),
  setSource: vi.fn(),
  setIncludeInactive: vi.fn(),
  resetFilters: vi.fn(),
});
const choicesInput = (projects: Parameters<typeof buildSessionListConditionBindings>[0]['projects'] = []) => ({
    editorLabels: buildSessionListFilterEditorLabels(),
    copy: buildSessionListConditionLabels(),
    scopesAvailable: {
      my_work: true,
      assigned_to_me: true,
      following: true,
      involving_me: true,
      all_accessible: true,
    },
    homes: [
      { serverId: 'home-a', label: 'Home A' },
      { serverId: 'home-b', label: 'Home B' },
    ],
    tags: [],
    projects,
    agents: [{ agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' }), label: 'Codex' }],
    sections: [{ serverId: 'home-a', sectionId: 'section-a', label: 'Release' }],
    audiences: [],
    attentionAvailable: true,
    inactiveVisibilityAvailable: true,
    sourceAvailable: true,
  }) satisfies Parameters<typeof buildSessionListConditionBindings>[0];
const choices = (projects: Parameters<typeof buildSessionListConditionBindings>[0]['projects'] = []) =>
  buildSessionListConditionBindings(choicesInput(projects));

describe('Sessions binding of the shared condition editor', () => {
  it('carries nested Folder depth into the menu and selects the qualified Home and Folder', () => {
    const input = choicesInput();
    const folder = (folderId: string, parentFolderId: string | null): UiSessionOrganizationFolder => ({
      folderId, folderKey: folderId, parentFolderId, parentFolderKey: parentFolderId, sortKey: null,
      display: null, archivedAt: null, createdAt: 1, updatedAt: 1,
      displayState: { status: 'available', value: { name: folderId, icon: null } },
    });
    const organization = Object.fromEntries(input.homes.map(({ serverId }): [string, SessionOrganizationProjection] => [serverId, {
      ...readSessionOrganizationProjectionCached(getStorage().getState(), serverId),
      foldersById: serverId === 'home-a'
        ? { release: folder('release', null), hotfix: folder('hotfix', 'release') }
        : { hotfix: folder('hotfix', null) },
    }]));
    const sections = buildSessionListFilterSectionOptions(input.homes, organization, true);
    const { bindings } = buildSessionListConditionBindings({ ...input, sections });
    const source = {
      model: buildSessionListConditionModel(base, true, bindings),
      labels: buildCollectionConditionEditorLabels((key, fallback) => fallback ?? key),
      onChange: () => {},
    };
    const menu = buildCollectionConditionMenu(source, { query: '' });
    const items = [...menu.items, ...menu.groups.flatMap(group => group.items)]
      .find(item => item.id === 'collection-filter:["field","sections"]')?.submenu?.items ?? [];
    const choiceForHome = (serverId: string) => items.find(option => {
      const edit = resolveCollectionConditionMenuSelection(source, option.id);
      return edit?.type === 'add' && edit.condition.values.some(value => value !== null && typeof value === 'object'
        && 'serverId' in value && value.serverId === serverId && 'sectionId' in value && value.sectionId === 'hotfix');
    });
    expect(choiceForHome('home-b')).toBeDefined();
    expect(choiceForHome('home-a')).toMatchObject({ treeDepth: 1 });
  });

  it('offers one Project choice per qualified key and keeps identically keyed Projects from different Homes', () => {
    const project = { serverId: 'home-a', projectKey: 'tools', label: 'Tools' };
    const { bindings } = choices([project, { ...project }, { ...project, serverId: 'home-b', label: 'Home B Tools' }]);
    const model = buildSessionListConditionModel(base, true, bindings);
    expect(model.availableFields.find(field => field.id === 'projects')?.valueOptions).toEqual([
      { value: { serverId: 'home-a', projectKey: 'tools' }, label: 'Tools' },
      { value: { serverId: 'home-b', projectKey: 'tools' }, label: 'Home B Tools' },
    ]);
  });

  it('offers Tag is not and round-trips its qualified selection through the stored filter', () => {
    const bindings = choices().bindings;
    const field = buildSessionListConditionModel(base, true, bindings).availableFields.find(value => value.id === 'tagIds')!;
    expect(field.operators).toContain('is_not');
    const tag = { serverId: 'home-a', tagId: 'private-tag' };
    let filters = base;
    expect(applySessionListConditionEdit({ type: 'add', condition: { fieldId: 'tagIds', operator: 'is_not', values: [tag] } }, {
      filters, includeInactive: true, ...writers(), updateFilters: next => { filters = next; },
    })).toBe(true);
    const stored = toStoredSessionListFilter(filters);
    expect(stored.tagIds).toEqual({ include: [], exclude: [tag] });
    expect(buildSessionListConditionModel(createSessionListViewFilterDefaults(stored), true, bindings).rows)
      .toContainEqual(expect.objectContaining({ fieldId: 'tagIds', operator: 'is_not', values: [tag] }));
  });
  it('uses the generic Home label for a retained condition with no device profile', () => {
    const { bindings, formatValue } = choices();
    const model = buildSessionListConditionModel({ ...base, homeServerIds: ['missing-home-profile'] }, true, bindings);
    const home = model.rows.find(row => row.fieldId === 'homeServerIds')!;
    expect(collectionConditionValueLabels(home.field, home.values, formatValue)).toEqual(['Home']);
  });

  it('names a machine condition by the machine, not its id, and falls back to the id only when no name is known', () => {
    const named = buildSessionListConditionBindings({
      ...choicesInput(),
      machines: [{ serverId: 'home-a', machineId: '44c1a7b5-b3e8-41c6-911f-c3545135e8a1', label: 'devbox-fsn1' }],
    });
    const model = buildSessionListConditionModel({ ...base, machines: { include: [
      { serverId: 'home-a', machineId: '44c1a7b5-b3e8-41c6-911f-c3545135e8a1' },
    ], exclude: [] } }, true, named.bindings);
    const machines = model.rows.find(row => row.fieldId === 'machines')!;
    expect(named.formatValue(machines.field, machines.values[0]!)).toBe('devbox-fsn1');
    expect(named.formatValue(machines.field, { serverId: 'home-b', machineId: 'unknown-machine' })).toBe('unknown-machine');
  });

  it('offers Project, Agent and Section as composable conditions with qualified values', () => {
    const available = choices();
    for (const id of ['projects', 'agents', 'sections']) expect(available.addableFieldIds.has(id)).toBe(true);
    const model = buildSessionListConditionModel(base, true, available.bindings);
    expect(model.availableFields.find(field => field.id === 'agents')?.valueOptions).toEqual([
      expect.objectContaining({ value: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' }), label: 'Codex' }),
    ]);
    expect(model.availableFields.find(field => field.id === 'sections')?.valueOptions).toEqual([
      expect.objectContaining({ value: { serverId: 'home-a', sectionId: 'section-a' }, label: 'Release' }),
    ]);
    let filters = base;
    const agent = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' });
    expect(available.formatValue(model.availableFields.find(field => field.id === 'agents')!, agent)).toBe('Codex');
    expect(available.formatValue(model.availableFields.find(field => field.id === 'agents')!,
      buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'acme.assistant', localId: 'codex' } }))).not.toBe('Codex');
    for (const [fieldId, value] of [
      ['projects', { serverId: 'home-a', projectKey: 'project-a' }],
      ['agents', agent],
      ['sections', { serverId: 'home-a', sectionId: 'section-a' }],
    ] as const) {
      applySessionListConditionEdit({ type: 'add', condition: { fieldId, operator: 'is', values: [value] } }, {
        filters, includeInactive: true, ...writers(), updateFilters: next => { filters = next; },
      });
    }
    expect(buildSessionListConditionModel(filters, true, available.bindings).rows.map(row => row.fieldId))
      .toEqual(expect.arrayContaining(['projects', 'agents', 'sections']));
    const facts = { serverId: 'home-a', kind: 'session' as const, projectKey: 'project-a', agent, startedBy: 'you' as const,
      scopeMatches: { my_work: true },
      section: { serverId: 'home-a', sectionId: 'section-a' } };
    const stored = toStoredSessionListFilter(filters);
    expect(matchSessionListFilterV1(stored, facts)).toBe('match');
    expect(matchSessionListFilterV1(stored, { ...facts, projectKey: 'project-b' })).toBe('miss');
    expect(matchSessionListFilterV1(stored, { ...facts, agent: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' }) })).toBe('miss');
    expect(matchSessionListFilterV1(stored, { ...facts, section: { serverId: 'home-b', sectionId: 'section-a' } })).toBe('miss');
  });
  it('carries held value frequencies into grouped options without persisting or inventing missing counts', () => {
    const counts = { fieldId: 'statuses', options: [{ value: 'working', count: 3 }, { value: 'idle', count: 0 }] };
    const model = buildSessionListConditionModel(base, true, choices().bindings, counts);
    const options = model.availableFields.find(field => field.id === 'statuses')!.valueOptions;
    expect(options.find(option => option.value === 'working')).toMatchObject({ count: 3,
      values: listSessionPresentationStatesForWorkStatusFilterV1('working') });
    expect(options.find(option => option.value === 'idle')).toMatchObject({ count: 0 });
    expect(options.find(option => option.value === 'needs_you')).not.toHaveProperty('count');
    expect(base).not.toHaveProperty('valueCounts');
  });

  it('draws only what differs from where the list starts, and always its Whose', () => {
    const filters = { ...base, attention: 'needs_my_attention' as const };
    const hidden = resolveSessionListBaseConditionFields({
      filters,
      base,
      includeInactive: true,
      baseIncludeInactive: true,
    });
    expect(hidden.has('attention')).toBe(false);
    expect(hidden.has('scope')).toBe(false);
    expect(hidden.has('show')).toBe(true);
    expect(hidden.has('homeServerIds')).toBe(true);
    const model = buildSessionListConditionModel(
      filters,
      true,
      choices().bindings,
    );
    const drawn = model.rows
      .filter((row) => !hidden.has(row.fieldId))
      .map((row) => row.fieldId);
    expect(drawn).toEqual(expect.arrayContaining(['scope', 'attention']));
    expect(drawn).not.toContain('show');
  });

  it('routes each edit to the facet owner: Source and inactive have theirs, Clear restores the base', () => {
    const filters = { ...base, searchQuery: 'release' };
    const model = buildSessionListConditionModel(
      filters,
      true,
      choices().bindings,
    );
    const write = writers();
    applySessionListConditionEdit(
      {
        type: 'add',
        condition: {
          fieldId: 'attention',
          operator: 'is',
          values: ['needs_my_attention'],
        },
      },
      { filters, includeInactive: true, ...write },
    );
    expect(write.updateFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attention: 'needs_my_attention',
        searchQuery: 'release',
      }),
    );

    const sourceRow = model.rows.find((row) => row.fieldId === 'source');
    applySessionListConditionEdit(
      sourceRow
        ? {
            type: 'change',
            rowId: sourceRow.id,
            condition: {
              fieldId: 'source',
              operator: 'is',
              values: ['direct'],
            },
          }
        : {
            type: 'add',
            condition: {
              fieldId: 'source',
              operator: 'is',
              values: ['direct'],
            },
          },
      { filters, includeInactive: true, ...write },
    );
    expect(write.setSource).toHaveBeenLastCalledWith('direct');

    const inactiveRow = model.rows.find(
      (row) => row.fieldId === 'includeInactive',
    )!;
    applySessionListConditionEdit(
      {
        type: 'change',
        rowId: inactiveRow.id,
        condition: {
          fieldId: 'includeInactive',
          operator: 'is',
          values: [false],
        },
      },
      { filters, includeInactive: true, ...write },
    );
    expect(write.setIncludeInactive).toHaveBeenLastCalledWith(false);

    applySessionListConditionEdit(
      { type: 'clear' },
      { filters, includeInactive: true, ...write },
    );
    expect(write.resetFilters).toHaveBeenCalledTimes(1);
    expect(write.updateFilters).toHaveBeenCalledTimes(1);
  });

  it('offers Status as its Work groups, each choice its whole state vector, named by the group word (P6 grouped Status)', () => {
    const states =
      listSessionPresentationStatesForWorkStatusFilterV1('working');
    const editorLabels = buildSessionListFilterEditorLabels();
    const model = buildSessionListConditionModel(
      { ...base, statuses: { include: [...states], exclude: [] } },
      true,
      choices().bindings,
    );
    for (const fieldId of ['statuses']) {
      const field = model.availableFields.find(
        (candidate) => candidate.id === fieldId,
      )!;
      expect(field.valueOptions.map((option) => option.label)).toEqual([
        editorLabels.statusWorking,
        editorLabels.statusNeedsYou,
        editorLabels.statusFailed,
        editorLabels.statusIdle,
        editorLabels.statusOffline,
      ]);
      expect(
        field.valueOptions.find((option) => option.value === 'working')?.values,
      ).toEqual(states);
    }
    // The Session editor keeps no Status summary of its own: the shared editor names a picked group.
    expect('summarizeValues' in choices()).toBe(false);
  });

  it("a token's × puts that one condition back to what the space says", () => {
    const space = { ...base, attention: 'needs_my_attention' as const };
    const filters = {
      ...space,
      attention: 'any' as const,
      coordinator: 'coordinator' as const,
    };
    const write = writers();
    restoreSessionListConditionToBase({ fieldId: 'attention', operator: 'is' }, {
      filters,
      base: space,
      baseIncludeInactive: true,
      ...write,
    });
    expect(write.updateFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attention: 'needs_my_attention',
        coordinator: 'coordinator',
      }),
    );
  });
});
