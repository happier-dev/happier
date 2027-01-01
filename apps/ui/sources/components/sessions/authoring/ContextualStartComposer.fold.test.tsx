import * as React from 'react';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { TextInput, View } from 'react-native';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import { renderScreen } from '@/dev/testkit';
import { getStorage } from '@/sync/domains/state/storage';
import { dispatchEscapeToLayerStack, ESCAPE_LAYER_PRIORITIES, EscapeLayerProvider, useEscapeLayer } from '@/keyboard/escape';
import {
  SelectionList,
  type SelectionListOption,
} from '@/components/ui/selectionList';
import {
  ContextualStartComposerBody,
  firstReadyWhoOption,
  useContextualStartComposer,
  type ContextualStartAdmissibleSet,
  type ContextualStartSource,
} from './ContextualStartComposer';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

const ADMISSIBLE: ContextualStartAdmissibleSet = {
  who: ['newAgent', 'session', 'bot', 'person'],
  machine: 'fixed',
  folder: 'fixed',
};

function options(prefix: string, count: number): SelectionListOption[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}:${index}`,
    label: `${prefix} ${index}`,
    onSelect: () => undefined,
  }));
}

function source(
  input: Readonly<{
    models: number;
    sessions: number;
    bots: number;
    selected?: readonly string[];
  }>,
): ContextualStartSource {
  return {
    enabled: true,
    sections: [
      {
        category: 'person',
        section: { kind: 'static', id: 'people', title: 'People', options: [] },
      },
      {
        category: 'newAgent',
        section: {
          kind: 'static',
          id: 'agents-models',
          options: options('model', input.models),
        },
      },
      {
        category: 'session',
        section: {
          kind: 'static',
          id: 'agents-sessions',
          options: options('session', input.sessions),
        },
      },
      {
        category: 'bot',
        section: { kind: 'static', id: 'agents-bots', options: options('bot', input.bots) },
      },
    ],
    selectedIds: new Set(input.selected ?? []),
    where: null,
  };
}

function Composer(props: Readonly<{ source: ContextualStartSource; form?: 'short' }>) {
  const model = useContextualStartComposer(props.source, ADMISSIBLE);
  return <ContextualStartComposerBody model={model} form={props.form} />;
}

function shownIds(screen: Awaited<ReturnType<typeof renderScreen>>): string[] {
  const list = screen
    .findAllByType(SelectionList)
    .find((node) => node.props.testID === 'contextual-start-who')!;
  return (
    list.props.rootStep.sections as Array<{
      id: string;
      options?: SelectionListOption[];
    }>
  ).flatMap((section) =>
    section.id === 'people'
      ? ['people']
      : (section.options ?? []).map((option) => option.id),
  );
}

describe('ContextualStartComposerBody Who list (lab flows `ask`)', () => {
  it('closes an agent\'s options before its enclosing Start draft and preserves the chosen reviewer', async () => {
    function Draft() {
      const [open, setOpen] = React.useState(true);
      const layer = useEscapeLayer({ priority: ESCAPE_LAYER_PRIORITIES.modal,
        allowEditableTarget: true, onEscape: () => setOpen(false) });
      const model = useContextualStartComposer(source({ models: 1, sessions: 0, bots: 0, selected: ['model:0'] }), ADMISSIBLE);
      return <EscapeLayerProvider layer={layer}>{open ? <View testID="start-draft">
        <ContextualStartComposerBody model={model} details={new Map([
          ['model:0', () => <TextInput testID="inline-model-recipe" value="chosen-model" />],
        ])} />
      </View> : null}</EscapeLayerProvider>;
    }
    const screen = await renderScreen(<Draft />);
    await screen.pressByTestIdAsync('contextual-start-change:model:0');
    expect(screen.findByTestId('inline-model-recipe')).toBeTruthy();
    // Esc closes the options popover first; the draft stays.
    await act(async () => { dispatchEscapeToLayerStack({ key: 'Escape', target: { tagName: 'INPUT' } }); });
    expect(screen.findByTestId('start-draft')).toBeTruthy();
    expect(screen.findByTestId('inline-model-recipe')).toBeNull();
    // The open list keeps the chosen reviewer, then the people it can still add.
    expect(shownIds(screen)).toEqual(['model:0', 'people']);
    await act(async () => { dispatchEscapeToLayerStack({ key: 'Escape', target: { tagName: 'INPUT' } }); });
    expect(screen.findByTestId('start-draft')).toBeNull();
    await screen.unmount();
  });

  it('draws a box on each agent that can be chosen, and none on one that only opens its setup', async () => {
    const base = source({ models: 1, sessions: 0, bots: 0 });
    const current: ContextualStartSource = { ...base, sections: base.sections.map((entry) =>
      entry.category === 'newAgent' ? { ...entry, section: { kind: 'static', id: 'agents-models', options: [
        ...options('model', 1), { id: 'not-ready', testID: 'not-ready-agent', label: 'Not ready agent' },
      ] } } : entry) };
    function SetupWho() {
      const model = useContextualStartComposer(current, ADMISSIBLE);
      return <ContextualStartComposerBody model={model} details={new Map([
        ['not-ready', () => <View testID="agent-setup" />],
      ])} />;
    }
    const screen = await renderScreen(<SetupWho />);
    const boxes = (id: string) => screen.findAll((node) => typeof node.type === 'string'
      && String(node.props.testID ?? '').endsWith(`:option-checkbox:${id}`));
    expect(boxes('model:0')).toHaveLength(1);
    expect(boxes('not-ready')).toHaveLength(0);
    await screen.pressByTestIdAsync('not-ready-agent');
    expect(screen.findByTestId('agent-setup')).not.toBeNull();
    await screen.unmount();
  });

  it('keeps selected dynamic people editable beside a selected Session', async () => {
    function MixedWho() {
      const [aliceSelected, setAliceSelected] = React.useState(true);
      const base = source({ models: 0, sessions: 1, bots: 0,
        selected: ['session:0', ...(aliceSelected ? ['account:alice'] : [])] });
      const current: ContextualStartSource = { ...base, sections: [{ category: 'person', section: { kind: 'dynamic', id: 'people',
        resolverKey: 'home-people', resolve: async () => ({ options: [
          { id: 'account:alice', testID: 'chosen-person-alice', label: 'Alice', onSelect: () => setAliceSelected(false) },
          { id: 'account:bob', label: 'Bob', onSelect: () => undefined },
        ] }) } }, ...base.sections.slice(1)] };
      return <Composer source={current} />;
    }
    const screen = await renderScreen(<MixedWho />);
    const chosen = () => [...(screen.findAllByType(SelectionList)
      .find((node) => node.props.testID === 'contextual-start-who')!.props.selection.selectedIds as Iterable<string>)].sort();
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Alice'));
    expect(screen.getTextContent()).toContain('session 0');
    expect(chosen()).toEqual(['account:alice', 'session:0']);
    await screen.pressByTestIdAsync('chosen-person-alice');
    await vi.waitFor(() => expect(chosen()).toEqual(['session:0']));
    expect(screen.getTextContent()).toContain('session 0');
    await screen.unmount();
  });

  it('in single-choice form draws no boxes and marks the one tile taken in the open list', async () => {
    function SingleWho() {
      const [chosen, setChosen] = React.useState('model:0');
      const base = source({ models: 3, sessions: 1, bots: 0, selected: [chosen] });
      const current: ContextualStartSource = { ...base, sections: base.sections.map<ContextualStartSource['sections'][number]>((entry) => entry.section.kind === 'static'
        ? { ...entry, section: { ...entry.section, options: entry.section.options.map((option) => option.openStep ? option : ({
          ...option, testID: `pick-${option.id}`, onSelect: () => setChosen(option.id) })) } }
        : entry) };
      const model = useContextualStartComposer(current, ADMISSIBLE);
      return <ContextualStartComposerBody model={model} choice="single" />;
    }
    const screen = await renderScreen(<SingleWho />);
    expect(screen.getTextContent()).toContain('model 0');
    expect(screen.getTextContent()).toContain('model 2');
    const boxes = screen.findAll((node) => typeof node.type === 'string'
      && String(node.props.testID ?? '').includes(':option-checkbox:'));
    expect(boxes).toHaveLength(0);
    const list = () => screen.findAllByType(SelectionList).find((node) => node.props.testID === 'contextual-start-who')!;
    expect(list().props.selection).toEqual({ kind: 'single', selectedId: 'model:0' });
    await screen.pressByTestIdAsync('pick-model:2');
    // The one choice replaces the last; the list stays open with every tile.
    expect(screen.getTextContent()).toContain('model 0');
    expect(list().props.selection).toEqual({ kind: 'single', selectedId: 'model:2' });
    await screen.unmount();
  });

  it('keeps the Who list open with the chosen agents marked in it, with no Done or Change link (lab pcWho)', async () => {
    const screen = await renderScreen(<Composer source={source({ models: 3, sessions: 1, bots: 0, selected: ['model:1'] })} />);
    expect(screen.getTextContent()).toContain('model 0');
    expect(screen.getTextContent()).toContain('model 1');
    expect(screen.getTextContent()).toContain('model 2');
    expect(screen.findByTestId('contextual-start-change-who')).toBeNull();
    expect(screen.findByTestId('contextual-start-done-who')).toBeNull();
    await screen.unmount();
  });
  it('shows every chosen kind again when the list returns from People to All', async () => {
    const base = source({ models: 1, sessions: 1, bots: 0, selected: ['model:0', 'account:alice'] });
    const current: ContextualStartSource = { ...base, search: { value: '', onChange: () => undefined },
      sections: [{ category: 'person', section: { kind: 'static', id: 'people', options: [
        { id: 'account:alice', label: 'Alice', onSelect: () => undefined },
      ] } }, ...base.sections.slice(1)] };
    const screen = await renderScreen(<Composer source={current} />);
    // The filters stand above the list while it is open.
    expect(screen.findByTestId('contextual-start-who-filter:person')).not.toBeNull();
    await screen.pressByTestIdAsync('contextual-start-who-filter:person');
    expect(screen.getTextContent()).not.toContain('model 0');
    await screen.pressByTestIdAsync('contextual-start-who-filter:all');
    expect(screen.getTextContent()).toContain('model 0');
    expect(screen.getTextContent()).toContain('Alice');
    await screen.unmount();
  });
  it('folds a long list to mixed top picks with what is chosen first, then opens everything and people on Show all', async () => {
    const screen = await renderScreen(
      <Composer
        source={source({
          models: 3,
          sessions: 6,
          bots: 2,
          selected: ['session:4'],
        })}
      />,
    );
    // Whoever is chosen stands first, then one of each other kind; Show all stays a row under them.
    expect(shownIds(screen)).toEqual([
      'session:4',
      'model:0',
      'model:1',
      'bot:0',
      'who:show-all',
    ]);
    await screen.pressByTestIdAsync('second-opinion.reviewers-more');
    // The open list keeps whoever is chosen first too, so a choice made far down it stays in sight at the top.
    const opened = (chosen: readonly string[]) => [
      ...chosen,
      ...[...options('model', 3), ...options('session', 6), ...options('bot', 2)]
        .map((option) => option.id).filter((id) => !chosen.includes(id)),
      'people',
    ];
    expect(shownIds(screen)).toEqual(opened(['session:4']));
    await screen.update(<Composer source={source({ models: 3, sessions: 6, bots: 2, selected: ['session:4', 'bot:1'] })} />);
    expect(shownIds(screen)).toEqual(opened(['session:4', 'bot:1']));
    await screen.unmount();
  });

  it('in its short form lists a few ready choices in place, and offers search only with a long open list', async () => {
    const search = { value: '', onChange: () => undefined };
    const listed = (count: number, selected: readonly string[] = []) => ({ ...source({ models: 1, sessions: count, bots: 1, selected }), search });
    const screen = await renderScreen(<Composer form="short" source={listed(3)} />);
    const list = () => screen.findAllByType(SelectionList).find((node) => node.props.testID === 'contextual-start-who')!;
    const picks = ['model:0', 'session:0', 'session:1', 'bot:0'];
    expect(shownIds(screen)).toEqual([...picks, 'who:show-all']);
    expect(list().props.rootStep.inputPlaceholder).toBeUndefined();
    expect(list().props.optionPresentation).toBe('row');
    expect(screen.findByTestId('contextual-start-who-view')).toBeNull();
    // Choosing marks a row where it stands: nothing moves under the pointer.
    await screen.update(<Composer form="short" source={listed(3, ['bot:0'])} />);
    expect(shownIds(screen)).toEqual([...picks, 'who:show-all']);
    await screen.unmount();

    const long = await renderScreen(<Composer form="short" source={listed(12)} />);
    await long.pressByTestIdAsync('second-opinion.reviewers-more');
    expect(long.findAllByType(SelectionList).find((node) => node.props.testID === 'contextual-start-who')!.props.rootStep.inputPlaceholder).toBeTruthy();
    expect(shownIds(long)).toHaveLength(15);
    await long.unmount();
  });

  it('shows a reviewer switched off in Settings only in search', async () => {
    const choices = { enabled: true, where: null, selectedIds: new Set<string>(), sections: [{ category: 'newAgent' as const,
      section: { kind: 'static' as const, id: 'agents', options: [
        { id: 'claude', label: 'Claude', onSelect: () => undefined },
        { id: 'codex', label: 'Codex', pick: false, searchOnly: true, disabled: true },
      ] } }] };
    const screen = await renderScreen(<Composer source={choices} />);
    expect(shownIds(screen)).toEqual(['claude']);
    await screen.update(<Composer source={{ ...choices, search: { value: 'Codex', onChange: () => undefined } }} />);
    expect(shownIds(screen)).toContain('codex');
    await screen.unmount();
  });

  it('suggests the first ready choice, waits for an earlier kind that is still being read, and never a person', () => {
    const base = source({ models: 2, sessions: 2, bots: 1 });
    expect(firstReadyWhoOption(base)?.id).toBe('model:0');
    const at = (index: number, change: object) => ({ ...base, sections: base.sections.map((entry, position) => position === index
      ? { ...entry, section: { ...entry.section, ...change } } as typeof entry : entry) });
    expect(firstReadyWhoOption(at(1, { options: options('model', 2).map((option) => ({ ...option, pick: false })) }))?.id).toBe('session:0');
    expect(firstReadyWhoOption(at(1, { options: [], status: { kind: 'loading', skeletonRows: 2 } }))).toBeNull();
    expect(firstReadyWhoOption({ sections: [{ category: 'person', section: { kind: 'static', id: 'people', options: options('person', 1) } }] })).toBeNull();
  });

  it('folds to one ready choice of each kind and keeps the others, not ready or not for this start, in Show all', async () => {
    const later = (section: string, ...ids: readonly string[]): ContextualStartSource['sections'][number] => {
      const base = source({ models: 4, sessions: 4, bots: 1 }).sections.find((entry) => entry.section.id === section)!;
      if (base.section.kind !== 'static') throw new Error('Expected a listed kind');
      return { ...base, section: { ...base.section, options: base.section.options.map((option) =>
        ids.includes(option.id) ? { ...option, pick: false } : option) } };
    };
    const mixed: ContextualStartSource = { enabled: true, where: null, selectedIds: new Set(), sections: [
      later('agents-models', 'model:0', 'model:1'), later('agents-sessions', 'session:0'), later('agents-bots', 'bot:0')] };
    const screen = await renderScreen(<Composer source={mixed} />);
    // Two more ready ones fill the short list; nothing unready comes before a ready choice.
    expect(shownIds(screen)).toEqual(['model:2', 'model:3', 'session:1', 'session:2', 'who:show-all']);
    await screen.pressByTestIdAsync('second-opinion.reviewers-more');
    expect(shownIds(screen)).toEqual([...options('model', 4), ...options('session', 4), ...options('bot', 1)].map((option) => option.id));
    await screen.unmount();
    // Nothing ready at all: the first ones still lead to their fix.
    const none = await renderScreen(<Composer source={{ ...mixed, sections: [
      later('agents-models', ...options('model', 4).map((option) => option.id)),
      later('agents-sessions', ...options('session', 4).map((option) => option.id))] }} />);
    expect(shownIds(none)).toEqual(['model:0', 'model:1', 'session:0', 'session:1', 'who:show-all']);
    await none.unmount();
  });

  it('fills an absent kind from the next candidates and shows a short list whole with people after it', async () => {
    const long = await renderScreen(
      <Composer source={source({ models: 1, sessions: 6, bots: 0 })} />,
    );
    expect(shownIds(long)).toEqual([
      'model:0',
      'session:0',
      'session:1',
      'session:2',
      'who:show-all',
    ]);
    await long.unmount();
    const short = await renderScreen(
      <Composer source={source({ models: 2, sessions: 1, bots: 1 })} />,
    );
    expect(shownIds(short)).toEqual([
      'model:0',
      'model:1',
      'session:0',
      'bot:0',
      'people',
    ]);
    await short.unmount();
  });

  it('narrows to one kind from its filter chip, whole, and All brings the mixed list back (lab dpRev)', async () => {
    // The chips sit beneath the Who search, which the host supplies.
    const searchable = { ...source({ models: 3, sessions: 6, bots: 2 }), search: { value: '', onChange: () => undefined } };
    const screen = await renderScreen(<Composer source={searchable} />);
    await screen.pressByTestIdAsync('contextual-start-who-filter:bot');
    expect(shownIds(screen)).toEqual(['bot:0', 'bot:1']);
    await screen.pressByTestIdAsync('contextual-start-who-filter:session');
    expect(shownIds(screen)).toEqual(options('session', 6).map((option) => option.id));
    await screen.pressByTestIdAsync('contextual-start-who-filter:all');
    expect(shownIds(screen)).toContain('who:show-all');
    await screen.unmount();
  });

  it('sections the list by kind under each kind\'s heading under All, and a kind\'s chip shows it without one (owner ruling F17)', async () => {
    const base = source({ models: 1, sessions: 1, bots: 1 });
    const titles: Record<string, string> = { 'agents-models': 'Models', 'agents-sessions': 'Sessions', 'agents-bots': 'Bots' };
    const described: ContextualStartSource = { ...base, search: { value: '', onChange: () => undefined },
      sections: base.sections.map((entry) => entry.section.kind === 'static' && entry.category !== 'person'
        ? { ...entry, section: { ...entry.section, title: titles[entry.section.id],
          options: entry.section.options.map((option) => ({ ...option, subtitle: '41 min ago' })) } }
        : entry) };
    const screen = await renderScreen(<Composer source={described} />);
    const sections = () => (screen.findAllByType(SelectionList).find((node) => node.props.testID === 'contextual-start-who')!
      .props.rootStep.sections as Array<{ title?: string; options?: SelectionListOption[] }>)
      .filter((section) => (section.options ?? []).length > 0)
      .map((section) => [section.title ?? null, ...(section.options ?? []).map((option) => option.subtitle)]);
    // The heading names the kind, so each line is the tile's own fact.
    expect(sections()).toEqual([['Models', '41 min ago'], ['Sessions', '41 min ago'], ['Bots', '41 min ago']]);
    await screen.pressByTestIdAsync('contextual-start-who-filter:session');
    expect(sections()).toEqual([[null, '41 min ago']]);
    await screen.unmount();
  });

  it('draws the picker as a list or a grid from one Account setting, with its switch at the label\'s end (owner ruling F17)', async () => {
    const screen = await renderScreen(<Composer source={source({ models: 1, sessions: 1, bots: 0 })} />);
    const list = () => screen.findAllByType(SelectionList).find((node) => node.props.testID === 'contextual-start-who')!;
    expect(list().props.optionPresentation).toBe('tile');
    expect(screen.findByTestId('contextual-start-who-view:table')).not.toBeNull();
    await act(async () => {
      const state = getStorage().getState();
      state.applySettings({ ...state.settings, collectionDisplayPreferencesV1: {
        ...state.settings.collectionDisplayPreferencesV1, participantPicker: { presentation: 'table' } } }, 1);
    });
    expect(list().props.optionPresentation).toBe('row');
    expect(screen.getTextContent()).toContain('session 0');
    await act(async () => {
      const state = getStorage().getState();
      state.applySettings({ ...state.settings, collectionDisplayPreferencesV1: {
        ...state.settings.collectionDisplayPreferencesV1, participantPicker: { presentation: 'grid' } } }, 2);
    });
    expect(list().props.optionPresentation).toBe('tile');
    await screen.unmount();
  });

  it('starts its short form as a list until the person sets list or tiles, and offers the switch with its search', async () => {
    const search = { value: '', onChange: () => undefined };
    const screen = await renderScreen(<Composer form="short" source={{ ...source({ models: 1, sessions: 12, bots: 0 }), search }} />);
    const list = () => screen.findAllByType(SelectionList).find((node) => node.props.testID === 'contextual-start-who')!;
    const choose = (participantPicker: { presentation: 'table' | 'grid' } | undefined, version: number) => act(async () => {
      const state = getStorage().getState();
      state.applySettings({ ...state.settings, collectionDisplayPreferencesV1: {
        ...state.settings.collectionDisplayPreferencesV1, participantPicker } }, version);
    });
    await choose(undefined, 3);
    expect(list().props.optionPresentation).toBe('row');
    expect(screen.findByTestId('contextual-start-who-view:table')).toBeNull();
    await screen.pressByTestIdAsync('second-opinion.reviewers-more');
    expect(screen.findByTestId('contextual-start-who-view:table')).not.toBeNull();
    await choose({ presentation: 'grid' }, 4);
    expect(list().props.optionPresentation).toBe('tile');
    await choose({ presentation: 'table' }, 5);
    expect(list().props.optionPresentation).toBe('row');
    await choose(undefined, 6);
    await screen.unmount();
  });

  it('opens a tile\'s setup from its fact line, and a choice that cannot run yet from its line too', async () => {
    const base = source({ models: 1, sessions: 0, bots: 0 });
    const current: ContextualStartSource = { ...base, sections: base.sections.map((entry) =>
      entry.category === 'newAgent' ? { ...entry, section: { kind: 'static', id: 'agents-models', options: [
        { ...options('model', 1)[0]!, subtitle: 'Opus 5.5' }, { id: 'not-ready', label: 'Not ready agent', subtitle: 'Sign in to Codex' },
      ] } } : entry) };
    function SetupWho() {
      const model = useContextualStartComposer(current, ADMISSIBLE);
      return <ContextualStartComposerBody model={model} details={new Map([
        ['model:0', () => <View testID="model-setup" />],
        ['not-ready', () => <View testID="agent-fix" />],
      ])} />;
    }
    const screen = await renderScreen(<SetupWho />);
    expect(screen.findByTestId('model-setup')).toBeNull();
    await screen.pressByTestIdAsync('contextual-start-change:model:0');
    // The options open in the shared anchored popover, never as a block under the tiles.
    const popover = () => screen.findByTestId('contextual-start-options.popover');
    expect(popover()).not.toBeNull();
    expect(popover()?.findAll((node) => node.props.testID === 'model-setup').length ?? 0).toBeGreaterThan(0);
    // The choice that cannot run yet carries the same line, which opens its fix.
    expect(screen.findByTestId('contextual-start-change:not-ready')).not.toBeNull();
    await screen.pressByTestIdAsync('contextual-start-change:not-ready');
    expect(popover()?.findAll((node) => node.props.testID === 'agent-fix').length).toBeGreaterThan(0);
    expect(screen.findByTestId('model-setup')).toBeNull();
    await screen.unmount();
  });

  it('leaves the options closed when a finished setup makes the choice available', async () => {
    const current = source({ models: 1, sessions: 0, bots: 0 });
    const pane = () => <View testID="agent-pane" />;
    function Host(props: Readonly<{ offered: boolean }>) {
      const model = useContextualStartComposer(current, ADMISSIBLE);
      return <ContextualStartComposerBody model={model} details={props.offered ? new Map([['model:0', pane]]) : new Map()} />;
    }
    const screen = await renderScreen(<Host offered />);
    await screen.pressByTestIdAsync('contextual-start-change:model:0');
    expect(screen.findByTestId('agent-pane')).not.toBeNull();
    // Installed: the setup leaves. Choosing the agent then gives the row its options again, still closed.
    await screen.update(<Host offered={false} />);
    await screen.update(<Host offered />);
    expect(screen.findByTestId('agent-pane')).toBeNull();
    await screen.unmount();
  });

  it('opens one tile\'s options without rebuilding the tiles, and closes them from the same line (F6)', async () => {
    const current = source({ models: 2, sessions: 2, bots: 1 });
    const setup = () => <View testID="model-0-options" />;
    function Host() {
      const model = useContextualStartComposer(current, ADMISSIBLE);
      const details = React.useMemo(() => new Map([['model:0', setup]]), []);
      return <ContextualStartComposerBody model={model} details={details} />;
    }
    const screen = await renderScreen(<Host />);
    const step = () => screen.findAllByType(SelectionList).find((node) => node.props.testID === 'contextual-start-who')!.props.rootStep;
    const before = step();
    await screen.pressByTestIdAsync('contextual-start-change:model:0');
    expect(screen.findByTestId('model-0-options')).not.toBeNull();
    // The list's tiles are the same objects: only the opened line answers.
    expect(step()).toBe(before);
    await screen.pressByTestIdAsync('contextual-start-change:model:0');
    expect(screen.findByTestId('model-0-options')).toBeNull();
    expect(step()).toBe(before);
    await screen.unmount();
  });

  it('searches every row instead of the folded picks', async () => {
    const searched = { ...source({ models: 3, sessions: 6, bots: 2 }), search: { value: 'session 5', onChange: () => undefined } };
    const screen = await renderScreen(<Composer source={searched} />);
    expect(shownIds(screen)).toContain('session:5');
    expect(shownIds(screen)).not.toContain('who:show-all');
    await screen.unmount();
  });

  it('keeps a search\'s matches in their kinds\' sections and counts each kind\'s matches on its chip (lab qa-1216 start-search)', async () => {
    const searched = { ...source({ models: 1, sessions: 2, bots: 1 }), search: { value: 'o', onChange: () => undefined } };
    const screen = await renderScreen(<Composer source={searched} />);
    const list = screen.findAllByType(SelectionList).find((node) => node.props.testID === 'contextual-start-who')!;
    const grids = (list.props.rootStep.sections as Array<{ id: string; options?: SelectionListOption[] }>)
      .filter((section) => (section.options ?? []).some((option) => ['model:0', 'session:0', 'bot:0'].includes(option.id)));
    expect(grids.map((grid) => grid.options!.map((option) => option.id))).toEqual([['model:0'], ['session:0', 'session:1'], ['bot:0']]);
    const chips = screen.findAllByType(SelectionListFilterChips)
      .find((node) => node.props.testID === 'contextual-start-who-filters')!.props.filters as Array<{ id: string; count?: string }>;
    expect(Object.fromEntries(chips.map((chip) => [chip.id, chip.count]))).toMatchObject({
      'who:all': '4', 'who:session': '2', 'who:bot': '1',
    });
    await screen.unmount();
  });

  it('keeps a kind\'s chip at 0 when a search finds none of it, so a chosen filter can still be left', async () => {
    const offered = source({ models: 0, sessions: 2, bots: 2 });
    const found = source({ models: 0, sessions: 1, bots: 0 });
    const onChange = () => undefined;
    const screen = await renderScreen(<Composer source={{ ...offered, search: { value: '', onChange } }} />);
    await screen.pressByTestIdAsync('contextual-start-who-filter:bot');
    await screen.update(<Composer source={{ ...found, search: { value: 'session', onChange } }} />);
    expect(shownIds(screen)).toEqual([]);
    const chips = screen.findAllByType(SelectionListFilterChips)
      .find((node) => node.props.testID === 'contextual-start-who-filters')?.props.filters as Array<{ id: string; count?: string }> | undefined;
    expect(chips?.find((chip) => chip.id === 'who:bot')?.count).toBe('0');
    await screen.pressByTestIdAsync('contextual-start-who-filter:all');
    expect(shownIds(screen)).toContain('session:0');
    await screen.unmount();
  });

  it('says nobody can be chosen yet when the list is empty before anything is typed, and No matches only for a search', async () => {
    const { t } = await import('@/text');
    const empty = source({ models: 0, sessions: 0, bots: 0 });
    const onChange = () => undefined;
    const screen = await renderScreen(<Composer source={{ ...empty, search: { value: '', onChange } }} />);
    expect(screen.getTextContent()).not.toContain(t('selectionList.emptyMatch'));
    expect(screen.getTextContent()).toContain(t('session.collaboration.discussion.controls.whoEmpty'));
    await screen.update(<Composer source={{ ...empty, search: { value: 'lint', onChange } }} />);
    expect(screen.getTextContent()).toContain(t('selectionList.emptyMatch'));
    expect(screen.getTextContent()).not.toContain(t('session.collaboration.discussion.controls.whoEmpty'));
    await screen.unmount();
  });

  it('says it is loading, never No matches, while the choices are still being read', async () => {
    const { t } = await import('@/text');
    const empty = source({ models: 0, sessions: 0, bots: 0 });
    const onChange = () => undefined;
    const screen = await renderScreen(<Composer source={{ ...empty, loading: true, search: { value: 'lint', onChange } }} />);
    expect(screen.getTextContent()).toContain(t('common.loading'));
    expect(screen.getTextContent()).not.toContain(t('selectionList.emptyMatch'));
    await screen.unmount();
  });

  it('counts on a chip only the rows the search shows', async () => {
    const screen = await renderScreen(<Composer source={{ ...source({ models: 1, sessions: 12, bots: 1 }),
      search: { value: 'session 11', onChange: () => undefined } }} />);
    const chips = screen.findAllByType(SelectionListFilterChips)
      .find((node) => node.props.testID === 'contextual-start-who-filters')?.props.filters as Array<{ id: string; count?: string }> | undefined;
    expect(chips?.find((chip) => chip.id === 'who:session')?.count).toBe('1');
    await screen.unmount();
  });

  it('keeps the Machine search match and selectable Session when switching from tiles to rows', async () => {
    const choose = vi.fn();
    const base = source({ models: 1, sessions: 12, bots: 1 });
    const searchable: ContextualStartSource = {
      ...base,
      search: { value: 'steel workbench', onChange: () => undefined },
      sections: base.sections.map(entry => entry.category === 'session' && entry.section.kind === 'static'
        ? { ...entry, section: { ...entry.section, options: entry.section.options.map(option => option.id === 'session:11' && !option.openStep
          ? { ...option, testID: 'workbench-session', subtitle: 'Steel workbench', onSelect: choose } : option) } }
        : entry),
    };
    const screen = await renderScreen(<Composer source={searchable} />);
    const initialPresentation = getStorage().getState().settings.collectionDisplayPreferencesV1;
    const setPresentation = (presentation: typeof initialPresentation, version: number) => act(async () => {
      const state = getStorage().getState();
      state.applySettings({ ...state.settings, collectionDisplayPreferencesV1: presentation }, version);
    });
    const sessionCount = () => {
      const chips = screen.findAllByType(SelectionListFilterChips)
        .find(node => node.props.testID === 'contextual-start-who-filters')?.props.filters as Array<{ id: string; count?: string }> | undefined;
      return chips?.find(chip => chip.id === 'who:session')?.count;
    };
    try {
      await setPresentation({ ...initialPresentation, participantPicker: { presentation: 'grid' } }, 7);
      expect(sessionCount()).toBe('1');
      expect(screen.findByTestId('workbench-session')).not.toBeNull();
      await setPresentation({ ...initialPresentation, participantPicker: { presentation: 'table' } }, 8);
      expect(sessionCount()).toBe('1');
      await screen.pressByTestIdAsync('workbench-session');
      expect(choose).toHaveBeenCalledOnce();
    } finally {
      await setPresentation(initialPresentation, 9);
      await screen.unmount();
    }
  });

  it('keeps its tiles when a host passes a new details map with the same agents (PC-NEON-HUNT H3)', async () => {
    const current = source({ models: 2, sessions: 2, bots: 0 });
    const model0 = () => <View testID="model-0-setup" />;
    function Host(props: Readonly<{ edit: number }>) {
      const model = useContextualStartComposer(current, ADMISSIBLE);
      // The run draft rebuilds this map on every unrelated field edit.
      const details = new Map([['model:0', model0]]);
      return <ContextualStartComposerBody model={model} details={details} question={undefined} whoHint={String(props.edit)} />;
    }
    const screen = await renderScreen(<Host edit={0} />);
    const step = () => screen.findAllByType(SelectionList).find((node) => node.props.testID === 'contextual-start-who')!.props.rootStep;
    const before = step();
    await screen.update(<Host edit={1} />);
    expect(step()).toBe(before);
    await screen.unmount();
  });
});
