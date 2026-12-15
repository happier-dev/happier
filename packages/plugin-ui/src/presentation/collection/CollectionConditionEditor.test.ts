import { describe, expect, it } from 'vitest';
import { createWorkflowListFilterRegistryV1 } from '@happier-dev/protocol/workflows/listing/workflowListFilterV1';
import { admitPluginListFilterFieldV1 } from '@happier-dev/protocol/collections/filter/pluginListFilterFieldV1';
import {
  normalizeSessionListFilterV1,
  sessionWorkFilterFields,
} from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import {
  applyCollectionConditionEdit,
  conditionModelFromFilter,
  type CollectionConditionBindings,
  type CollectionConditionModel,
} from './conditionModel.js';
import {
  buildCollectionConditionMenu,
  buildCollectionConditionTokens,
  buildCollectionConditionValueItems,
  readCollectionConditionCheckedValues,
  resolveCollectionConditionMenuSelection,
  resolveCollectionConditionOperatorEdit,
  type CollectionConditionMenuItem,
  type CollectionConditionSource,
  type HappierCollectionConditionEditorLabels,
} from './CollectionConditionEditor.js';

const labels: HappierCollectionConditionEditorLabels = {
  title: 'Filter',
  add: 'Add filter…',
  valueSearch: (field) => `${field}…`,
  or: ',',
  operators: {
    is: 'is',
    is_not: 'is not',
    before: 'before',
    after: 'after',
    between: 'between',
    unavailable: 'unavailable',
  },
  remove: (field) => `Remove ${field}`,
  noValues: (field) => `No ${field.toLowerCase()} yet`,
  unknownValue: (field) => `Unknown ${field.toLowerCase()}`,
  loadingValues: 'Loading…',
  views: 'Views',
  saveView: 'Save current filters as a view…',
  saveAsView: 'Save as view',
};

/** A plugin-owned field on the Workflows list's real registry, whose own base row (its view) stays where it starts. */
function stageRegistry() {
  const admitted = admitPluginListFilterFieldV1({
    pluginId: 'test.release',
    factKeys: new Set(['stage']),
    field: {
      id: 'stage',
      title: 'Release stage',
      source: { factKey: 'stage' },
      value: {
        kind: 'set',
        options: [
          { value: 'ready', title: 'Ready' },
          { value: 'blocked', title: 'Blocked' },
          { value: 'shipped', title: 'Shipped' },
        ],
      },
    },
  });
  if (admitted.kind !== 'admitted') throw new Error('Invalid fixture');
  return createWorkflowListFilterRegistryV1([admitted.field]);
}
const STAGE = stageRegistry().find((field) => field.id.includes('stage'))!.id;
const BASE = { view: 'triggered' as const };
const BASE_ROWS = new Set(['view']);
type StageDeclaration = NonNullable<
  CollectionConditionBindings['fields']
>[string];
const stageBindings = (
  stage: StageDeclaration,
): CollectionConditionBindings => ({ fields: { [STAGE]: stage } });
const STAGE_DECLARATION: StageDeclaration = {
  label: 'Stage',
  icon: 'neutral',
  valueOptions: [
    { value: 'ready', label: 'Ready' },
    { value: 'blocked', label: 'Blocked' },
    { value: 'shipped', label: 'Shipped' },
  ],
};
const stageRows = (model: CollectionConditionModel) =>
  model.rows.filter((row) => row.fieldId === STAGE);

/** A list over a real registry: every edit goes through the registry, as a list's own filter does. */
function list<Filter>(
  registry: Parameters<typeof conditionModelFromFilter<Filter, unknown>>[0],
  initial: Filter,
  bindings: CollectionConditionBindings = {},
) {
  let filter = initial;
  const source = (
    extra: Partial<CollectionConditionSource> = {},
  ): CollectionConditionSource => ({
    model: conditionModelFromFilter(registry, filter, bindings),
    labels,
    onChange: (edit) => {
      filter = applyCollectionConditionEdit(registry, filter, edit);
    },
    ...extra,
  });
  return {
    source,
    read: () => filter,
    model: (): CollectionConditionModel =>
      conditionModelFromFilter(registry, filter, bindings),
  };
}
const stageList = (
  declaration: StageDeclaration = STAGE_DECLARATION,
  initial: Parameters<typeof applyCollectionConditionEdit>[1] = BASE,
) => list(stageRegistry(), initial, stageBindings(declaration));

const row = (items: readonly CollectionConditionMenuItem[], label: string) => {
  const found = items.find((item) => item.label === label);
  if (found === undefined)
    throw new Error(
      `No ${label} in ${items.map((item) => item.label).join(', ')}`,
    );
  return found;
};
const stageValues = (
  source: CollectionConditionSource,
  checkedAtOpen?: ReturnType<typeof readCollectionConditionCheckedValues>,
) =>
  row(
    buildCollectionConditionMenu(source, {
      query: '',
      ...(checkedAtOpen === undefined ? {} : { checkedAtOpen }),
    }).items,
    'Stage',
  ).submenu!.items;
function pick(source: CollectionConditionSource, id: string) {
  const edit = resolveCollectionConditionMenuSelection(source, id);
  expect(edit).not.toBeNull();
  source.onChange(edit!);
}

describe('the filter menu (polish lab filters:menu)', () => {
  it('lets Kinds reach an empty set and select a kind again through the same checkbox menu', () => {
    const kinds = list(sessionWorkFilterFields, normalizeSessionListFilterV1({ show: ['runs'] }), {
      fields: { show: { label: 'Kinds', valueOptions: [
        { value: 'sessions', label: 'Sessions' }, { value: 'runs', label: 'Runs' },
      ] } },
    });
    const options = () => row(buildCollectionConditionMenu(kinds.source(), { query: '' }).items, 'Kinds').submenu!.items;
    pick(kinds.source(), row(options(), 'Runs').id);
    expect(kinds.read().show).toEqual([]);
    pick(kinds.source(), row(options(), 'Sessions').id);
    expect(kinds.read().show).toEqual(['sessions']);
  });
  it('uses distinct menu ids for a Project in search and its submenu while applying the same condition', () => {
    const project = { serverId: 'home-a', projectKey: 'tools' };
    const { source } = list(sessionWorkFilterFields, normalizeSessionListFilterV1({}), {
      fields: { projects: { label: 'Projects', valueOptions: [
        { value: project, label: 'Tools' },
        { value: { ...project }, label: 'Tools Alias' },
        { value: { ...project, serverId: 'home-b' }, label: 'Tools on Home B' },
      ] } },
    });
    const initial = buildCollectionConditionMenu(source(), { query: '' });
    const options = row(initial.items, 'Projects').submenu!.items;
    const results = buildCollectionConditionMenu(source(), { query: 't' }).items
      .filter(item => item.subtitle === 'Projects');
    expect(results.map(item => item.label)).toEqual(['Tools', 'Tools on Home B']);
    expect(buildCollectionConditionMenu(source(), { query: 'alias' }).items
      .filter(item => item.subtitle === 'Projects')).toEqual([]);
    expect(options.map(item => item.label)).toEqual(['Tools', 'Tools on Home B']);
    expect(new Set([...options, ...results].map(item => item.id)).size).toBe(4);
    const edit = resolveCollectionConditionMenuSelection(source(), results[0]!.id);
    expect(edit).toMatchObject({ type: 'add', condition: { fieldId: 'projects', values: [project] } });
    expect(resolveCollectionConditionMenuSelection(source(), options[0]!.id)).toEqual(edit);
  });

  it('only builds rows matching each changed query while the value submenu stays unopened', () => {
    const reads: string[] = [];
    const option = (value: string) => ({
      value,
      label: value,
      get count() {
        reads.push(value);
        return undefined;
      },
    });
    const stage = stageList({
      ...STAGE_DECLARATION,
      valueOptions: [option('Ready'), option('Blocked'), option('Shipped')],
    });
    const source = stage.source();
    buildCollectionConditionMenu(source, { query: 'nothing' });
    expect(reads.splice(0)).toEqual([]);
    const matches = buildCollectionConditionMenu(source, { query: 'block' }).items;
    expect(reads).toEqual(['Blocked']);
    expect(row(matches, 'Blocked')).toMatchObject({ kind: 'checkbox', subtitle: 'Stage' });
  });

  it("adds a condition from a property's values, checks it at once, and lists the property with its declared glyph", () => {
    const stage = stageList();
    const property = row(
      buildCollectionConditionMenu(stage.source(), { query: '' }).items,
      'Stage',
    );
    expect(property.icon).toBe('neutral');
    expect(property.submenu?.search).toEqual({ placeholder: 'Stage…' });
    pick(stage.source(), row(property.submenu!.items, 'Blocked').id);
    expect(
      stageRows(stage.model()).map((candidate) => [
        candidate.operator,
        candidate.values,
      ]),
    ).toEqual([['is', ['blocked']]]);
    // Checked at once: reopened, the value is checked; a second check adds to the same condition.
    expect(row(stageValues(stage.source()), 'Blocked')).toMatchObject({
      kind: 'checkbox',
      checked: true,
    });
    pick(stage.source(), row(stageValues(stage.source()), 'Ready').id);
    expect(
      stageRows(stage.model()).map((candidate) => candidate.values),
    ).toEqual([['blocked', 'ready']]);
  });

  it('pins the values checked when it opened first, so a check never moves a row under the pointer', () => {
    const stage = stageList();
    pick(stage.source(), row(stageValues(stage.source()), 'Shipped').id);
    const atOpen = readCollectionConditionCheckedValues(stage.model());
    expect(
      stageValues(stage.source(), atOpen).map((item) => item.label),
    ).toEqual(['Shipped', 'Ready', 'Blocked']);
    pick(stage.source(), row(stageValues(stage.source()), 'Blocked').id);
    expect(
      stageValues(stage.source(), atOpen).map((item) => item.label),
    ).toEqual(['Shipped', 'Ready', 'Blocked']);
  });

  it("finds values by their words from the menu's search, named with their property", () => {
    const stage = stageList();
    const found = buildCollectionConditionMenu(stage.source(), {
      query: 'ship',
    }).items.filter((item) => item.kind === 'checkbox');
    expect(found.map((item) => [item.label, item.subtitle])).toEqual([
      ['Shipped', 'Stage'],
    ]);
    pick(stage.source(), found[0]!.id);
    expect(
      stageRows(stage.model()).map((candidate) => candidate.values),
    ).toEqual([['shipped']]);
  });

  it('says a property with no values, and keeps last-known values with one quiet row while they arrive', () => {
    const empty = stageList({
      label: 'Labels',
      valuesLoading: true,
      valueOptions: [],
    });
    const submenu = row(
      buildCollectionConditionMenu(empty.source(), { query: '' }).items,
      'Labels',
    ).submenu!;
    expect(submenu.emptyLabel).toBe('No labels yet');
    expect(submenu.items).toEqual([
      expect.objectContaining({ label: 'Loading…', disabled: true }),
    ]);
    const known = stageList({ ...STAGE_DECLARATION, valuesLoading: true });
    expect(stageValues(known.source()).map((item) => item.label)).toEqual([
      'Ready',
      'Blocked',
      'Shipped',
      'Loading…',
    ]);
  });

  it("asks for a property's values only through its submenu's open signal", () => {
    const stage = stageList();
    const demands: unknown[] = [];
    const menu = buildCollectionConditionMenu(
      stage.source({ onValuePickerChange: (request) => demands.push(request) }),
      { query: '' },
    );
    expect(demands).toEqual([]);
    row(menu.items, 'Stage').submenu!.onOpen!();
    expect(demands).toEqual([
      {
        fieldId: STAGE,
        options: [
          { value: 'ready' },
          { value: 'blocked' },
          { value: 'shipped' },
        ],
      },
    ]);
  });

  it("edits a list's base row in place instead of adding a second one", () => {
    const workflows = list(createWorkflowListFilterRegistryV1([]), BASE);
    const view = row(
      buildCollectionConditionMenu(workflows.source(), { query: '' }).items,
      'view',
    );
    const running = view.submenu!.items.find(
      (item) => item.label === 'running',
    )!;
    const before = workflows
      .model()
      .rows.find((candidate) => candidate.fieldId === 'view')!;
    expect(
      resolveCollectionConditionMenuSelection(
        workflows.source({ hiddenFieldIds: BASE_ROWS }),
        running.id,
      ),
    ).toEqual({
      type: 'change',
      rowId: before.id,
      condition: { fieldId: 'view', operator: 'is', values: ['running'] },
    });
  });
});

describe('the token line (polish lab filters:tokens)', () => {
  it("edits the same condition the menu made, from the token's own value menu, and × removes it", () => {
    const stage = stageList();
    pick(stage.source(), row(stageValues(stage.source()), 'Ready').id);
    const tokens = () =>
      buildCollectionConditionTokens(
        stage.source({ hiddenFieldIds: BASE_ROWS }),
      );
    expect(tokens()).toHaveLength(1);
    const token = tokens()[0]!;
    expect(token).toMatchObject({
      field: 'Stage',
      icon: 'neutral',
      operator: 'is',
      value: 'Ready',
      removable: true,
      unknown: false,
    });
    const field = stageRows(stage.model())[0]!.field;
    pick(
      stage.source(),
      row(
        buildCollectionConditionValueItems(stage.source(), field, {
          rowId: token.rowId,
        }),
        'Blocked',
      ).id,
    );
    const after = stageRows(stage.model());
    expect(after.map((candidate) => candidate.id)).toEqual([token.rowId]);
    expect(tokens()[0]!.value).toBe('Ready, Blocked');
    stage.source().onChange({ type: 'remove', rowId: token.rowId });
    expect(tokens()).toEqual([]);
  });

  it('flips a condition to is not from its operator menu, offering only is and is not', () => {
    const included = { serverId: 'home', machineId: 'mine' };
    const sessions = list(
      sessionWorkFilterFields,
      normalizeSessionListFilterV1({
        machines: { include: [included], exclude: [] },
      }),
    );
    const token = buildCollectionConditionTokens(sessions.source()).find(
      (candidate) => candidate.fieldId === 'machines',
    )!;
    expect(token.operatorChoices).toEqual([{ operator: 'is', available: true }, { operator: 'is_not', available: true }]);
    const edit = resolveCollectionConditionOperatorEdit(
      sessions.model(),
      token.rowId,
      'is_not',
    );
    expect(edit).not.toBeNull();
    sessions.source().onChange(edit!);
    expect(sessions.read().machines).toEqual({
      include: [],
      exclude: [included],
    });
    expect(
      buildCollectionConditionTokens(sessions.source()).find(
        (candidate) => candidate.fieldId === 'machines',
      )!.operator,
    ).toBe('is not');
  });

  it('keeps a token whose value no longer exists, said as unknown and still removable; locked and base rows say nothing extra', () => {
    const stage = stageList();
    pick(stage.source(), row(stageValues(stage.source()), 'Ready').id);
    const gone = stageList(
      {
        label: 'Stage',
        valueOptions: [{ value: 'blocked', label: 'Blocked' }],
      },
      stage.read(),
    );
    expect(
      buildCollectionConditionTokens(
        gone.source({ hiddenFieldIds: BASE_ROWS }),
      ),
    ).toEqual([
      expect.objectContaining({
        value: 'Unknown stage',
        unknown: true,
        removable: true,
      }),
    ]);
    expect(
      buildCollectionConditionTokens(
        gone.source({
          hiddenFieldIds: BASE_ROWS,
          lockedFieldIds: new Set([STAGE]),
        }),
      )[0]!.removable,
    ).toBe(false);
    expect(
      buildCollectionConditionTokens(
        gone.source({ hiddenFieldIds: new Set(['view', STAGE]) }),
      ),
    ).toEqual([]);
  });
});

describe('the operator segment (polish lab filters:operator)', () => {
  it('always offers is and is not, saying which the field can hold, so every token\'s operator opens its menu', () => {
    const stage = stageList();
    pick(stage.source(), row(stageValues(stage.source()), 'Ready').id);
    const token = buildCollectionConditionTokens(stage.source({ hiddenFieldIds: BASE_ROWS }))[0]!;
    const operators = stage.model().rows.find((candidate) => candidate.id === token.rowId)!.field.operators;
    expect(token.operatorChoices).toEqual([
      { operator: 'is', available: true },
      { operator: 'is_not', available: operators.includes('is_not') },
    ]);
  });
});
