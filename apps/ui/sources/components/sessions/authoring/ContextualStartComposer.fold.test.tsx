import * as React from 'react';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { TextInput, View } from 'react-native';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import { renderScreen } from '@/dev/testkit';
import { dispatchEscapeToLayerStack, ESCAPE_LAYER_PRIORITIES, EscapeLayerProvider, useEscapeLayer } from '@/keyboard/escape';
import {
  SelectionList,
  type SelectionListOption,
} from '@/components/ui/selectionList';
import {
  ContextualStartComposerBody,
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

function Composer(props: Readonly<{ source: ContextualStartSource }>) {
  const model = useContextualStartComposer(props.source, ADMISSIBLE);
  return <ContextualStartComposerBody model={model} />;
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
  it('closes an inline agent recipe before its enclosing Start draft and preserves the chosen reviewer', async () => {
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
    await act(async () => { dispatchEscapeToLayerStack({ key: 'Escape', target: { tagName: 'INPUT' } }); });
    expect(screen.findByTestId('start-draft')).toBeTruthy();
    expect(screen.findByTestId('inline-model-recipe')).toBeNull();
    expect(shownIds(screen)).toEqual(['model:0']);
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
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Alice'));
    expect(screen.getTextContent()).toContain('session 0');
    expect(screen.getTextContent()).not.toContain('Bob');
    await screen.pressByTestIdAsync('chosen-person-alice');
    await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Alice'));
    expect(screen.getTextContent()).toContain('session 0');
    await screen.unmount();
  });

  it('in single-choice form draws no boxes, takes one tile and folds back to it until Change', async () => {
    function SingleWho() {
      const [chosen, setChosen] = React.useState('model:0');
      const base = source({ models: 3, sessions: 1, bots: 0, selected: [chosen] });
      const current: ContextualStartSource = { ...base, sections: base.sections.map((entry) => entry.section.kind === 'static'
        ? { ...entry, section: { ...entry.section, options: entry.section.options.map((option) => ({
          ...option, testID: `pick-${option.id}`, onSelect: () => setChosen(option.id) })) } }
        : entry) };
      const model = useContextualStartComposer(current, ADMISSIBLE);
      return <ContextualStartComposerBody model={model} choice="single" />;
    }
    const screen = await renderScreen(<SingleWho />);
    expect(screen.getTextContent()).toContain('model 0');
    expect(screen.getTextContent()).not.toContain('model 2');
    await screen.pressByTestIdAsync('contextual-start-change-who');
    const boxes = screen.findAll((node) => typeof node.type === 'string'
      && String(node.props.testID ?? '').includes(':option-checkbox:'));
    expect(boxes).toHaveLength(0);
    const list = () => screen.findAllByType(SelectionList).find((node) => node.props.testID === 'contextual-start-who')!;
    expect(list().props.selection).toEqual({ kind: 'single', selectedId: 'model:0' });
    await screen.pressByTestIdAsync('pick-model:2');
    // The one choice replaces the last, and the list folds back to it.
    expect(screen.getTextContent()).toContain('model 2');
    expect(screen.getTextContent()).not.toContain('model 0');
    expect(list().props.selection).toEqual({ kind: 'single', selectedId: 'model:2' });
    expect(screen.findByTestId('contextual-start-change-who')).not.toBeNull();
    await screen.unmount();
  });

  it('keeps chosen agents collapsed above the question until Change is pressed', async () => {
    const screen = await renderScreen(<Composer source={source({ models: 3, sessions: 1, bots: 0, selected: ['model:1'] })} />);
    expect(screen.getTextContent()).toContain('model 1');
    expect(screen.getTextContent()).not.toContain('model 0');
    expect(screen.getTextContent()).not.toContain('model 2');
    await screen.pressByTestIdAsync('contextual-start-change-who');
    expect(screen.getTextContent()).toContain('model 0');
    expect(screen.getTextContent()).toContain('model 2');
    await screen.pressByTestIdAsync('contextual-start-done-who');
    expect(screen.getTextContent()).not.toContain('model 0');
    expect(screen.getTextContent()).not.toContain('model 2');
    await screen.unmount();
  });
  it('shows every chosen kind after Done even when the choices were narrowed to People', async () => {
    const base = source({ models: 1, sessions: 1, bots: 0, selected: ['model:0', 'account:alice'] });
    const current: ContextualStartSource = { ...base, search: { value: '', onChange: () => undefined },
      sections: [{ category: 'person', section: { kind: 'static', id: 'people', options: [
        { id: 'account:alice', label: 'Alice', onSelect: () => undefined },
      ] } }, ...base.sections.slice(1)] };
    const screen = await renderScreen(<Composer source={current} />);
    await screen.pressByTestIdAsync('contextual-start-change-who');
    await screen.pressByTestIdAsync('contextual-start-who-filter:person');
    expect(screen.getTextContent()).not.toContain('model 0');
    await screen.pressByTestIdAsync('contextual-start-done-who');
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
    await screen.pressByTestIdAsync('contextual-start-change-who');
    // Two rows of three tiles: what is chosen, then the mixed picks; Show all stays a row under them.
    expect(shownIds(screen)).toEqual([
      'session:4',
      'model:0',
      'model:1',
      'bot:0',
      'model:2',
      'session:0',
      'who:show-all',
    ]);
    await screen.pressByTestIdAsync('second-opinion.reviewers-more');
    expect(shownIds(screen)).toEqual([
      'model:0',
      'model:1',
      'model:2',
      ...options('session', 6).map((option) => option.id),
      'bot:0',
      'bot:1',
      'people',
    ]);
    await screen.unmount();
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
      'session:3',
      'session:4',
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

  it('names each tile\'s kind under All and drops it under that kind\'s own filter (lab qa-1216)', async () => {
    const base = source({ models: 0, sessions: 1, bots: 1 });
    const described: ContextualStartSource = { ...base, search: { value: '', onChange: () => undefined },
      sections: base.sections.map((entry) => entry.section.kind === 'static' && entry.category !== 'person'
        ? { ...entry, section: { ...entry.section, options: entry.section.options.map((option) => ({ ...option, subtitle: '41 min ago' })) } }
        : entry) };
    const screen = await renderScreen(<Composer source={described} />);
    const facts = () => screen.findAllByType(SelectionList).find((node) => node.props.testID === 'contextual-start-who')!
      .props.rootStep.sections.flatMap((section: { options?: SelectionListOption[] }) => (section.options ?? []).map((option) => option.subtitle));
    expect(facts()).toEqual(['Session · 41 min ago', 'Bot · 41 min ago']);
    await screen.pressByTestIdAsync('contextual-start-who-filter:session');
    expect(facts()).toEqual(['41 min ago']);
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
    expect(screen.findByTestId('model-setup')).not.toBeNull();
    // The choice that cannot run yet carries the same line, which opens its fix.
    expect(screen.findByTestId('contextual-start-change:not-ready')).not.toBeNull();
    await screen.pressByTestIdAsync('contextual-start-change:not-ready');
    expect(screen.findByTestId('agent-fix')).not.toBeNull();
    expect(screen.findByTestId('model-setup')).toBeNull();
    await screen.unmount();
  });

  it('searches every row instead of the folded picks', async () => {
    const searched = { ...source({ models: 3, sessions: 6, bots: 2 }), search: { value: 'session 5', onChange: () => undefined } };
    const screen = await renderScreen(<Composer source={searched} />);
    expect(shownIds(screen)).toContain('session:5');
    expect(shownIds(screen)).not.toContain('who:show-all');
    await screen.unmount();
  });

  it('flows a search\'s agent kinds into one grid and counts each kind\'s matches on its chip (lab qa-1216 start-search)', async () => {
    const searched = { ...source({ models: 1, sessions: 2, bots: 1 }), search: { value: 'review', onChange: () => undefined } };
    const screen = await renderScreen(<Composer source={searched} />);
    const list = screen.findAllByType(SelectionList).find((node) => node.props.testID === 'contextual-start-who')!;
    const grids = (list.props.rootStep.sections as Array<{ id: string; options?: SelectionListOption[] }>)
      .filter((section) => (section.options ?? []).some((option) => ['model:0', 'session:0', 'bot:0'].includes(option.id)));
    expect(grids.map((grid) => grid.options!.map((option) => option.id))).toEqual([['model:0', 'session:0', 'session:1', 'bot:0']]);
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
