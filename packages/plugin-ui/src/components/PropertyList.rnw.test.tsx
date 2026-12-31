import { act, useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';

import * as PluginUi from '@happier-dev/plugin-ui/components';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../surfaceFixture.testSupport.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import type { HappierLayoutChangeEvent } from '../presentation/portableTypes.js';
import {
  PluginUiPresentationHostProviderInternal,
  type PluginUiPresentationHost,
} from '../presentationHost/context.js';

function mountWithPopoverHost(
  element: ReactElement,
  observe?: (input: Parameters<PluginUiPresentationHost['renderPopover']>[0]) => void,
  contextOverrides?: Parameters<typeof createSurfaceContext>[0],
) {
  const context = createSurfaceContext(contextOverrides);
  const host = {
    renderMarkdown: () => null,
    renderCodeBlock: () => null,
    renderIcon: () => null,
    renderPopover: (
      input: Parameters<PluginUiPresentationHost['renderPopover']>[0],
    ) =>
      (observe?.(input), input.open)
        ? input.content({
            requestClose: () => input.onRequestClose(),
            maxHeight: 400,
          })
        : null,
  } as unknown as PluginUiPresentationHost;
  let updateElement: ((next: ReactElement) => void) | undefined;
  function Content() {
    const [current, setCurrent] = useState(element);
    updateElement = setCurrent;
    return current;
  }
  const mount = mountThroughReactNativeWeb(
    <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <PluginUiPresentationHostProviderInternal host={host}>
        <Content />
      </PluginUiPresentationHostProviderInternal>
    </PluginUiProvider>,
  );
  return {
    ...mount,
    rerender: async (next: ReactElement) => {
      await act(async () => { updateElement!(next); });
    },
  };
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('public PropertyList', () => {
  // A property's value is a short summary that opens its picker, so on a phone it stays beside its label (ui-craft:
  // only a switch, a short value or a chevron sits right of a label) instead of doubling every row's height.
  it('keeps the value beside its label on a phone and retains the open editor across a resize', async () => {
    const mount = mountWithPopoverHost(<PluginUi.PropertyList testID="props" items={[
      { id: 'assignee', label: 'Assignee', value: 'Ada Lovelace', editor: {
        kind: 'choice', value: 'member:1', choices: [{ id: 'member:1', label: 'Ada Lovelace' }], searchable: true, onCommit: () => {},
      } },
    ]} />);
    try {
      const box = mount.container.querySelector<HTMLElement>('[data-testid="props"]')!;
      // A list that measures its pane is given each width; one that does not has nothing to recompose.
      const onLayout = (box as unknown as { __reactLayoutHandler?: (event: HappierLayoutChangeEvent) => void }).__reactLayoutHandler;
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="props.assignee.value"]')!.click(); });
      const search = mount.container.querySelector<HTMLInputElement>('[data-testid="props.assignee.value.search"]')!;
      await act(async () => { typeInto(search, 'Ada'); });
      for (const width of [900, 390, 0, 900]) {
        act(() => { onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width, height: 200 } } }); });
        const row = mount.container.querySelector<HTMLElement>('[data-testid="props.assignee"]')!;
        expect(row.style.flexDirection).toBe('row');
        expect(mount.container.querySelector('[data-testid="props.assignee.value.search"]')).toBe(search);
        expect(search.value).toBe('Ada');
      }
    } finally { mount.unmount(); }
  });

  it.each(['choice', 'choices'] as const)('searches %s names and supporting identities without writing, then commits stable ids', async (kind) => {
    const commits: unknown[] = [];
    const onCommit = (next: unknown) => { commits.push(next); };
    const choices = [
      { id: 'member:1', label: 'Ada Lovelace', subtitle: 'Member' },
      { id: 'team:2', label: 'Platform', subtitle: 'Team · 6 people' },
      { id: 'member:3', label: 'Grace Hopper', subtitle: 'Member' },
    ];
    const editor: PluginUi.PropertyEditor = kind === 'choice'
      ? { kind, value: 'member:3', choices, searchable: true, onCommit }
      : { kind, value: ['member:3'], choices, searchable: true, onCommit };
    const mount = mountWithPopoverHost(<PluginUi.PropertyList testID="props" items={[
      { id: 'assignee', label: 'Assignee', value: 'Grace Hopper', clearLabel: 'Unassigned', editor },
    ]} />);
    try {
      const trigger = () => mount.container.querySelector<HTMLElement>('[data-testid="props.assignee.value"]')!;
      await act(async () => { trigger().click(); });
      const search = () => mount.container.querySelector<HTMLInputElement>('[data-testid="props.assignee.value.search"]');
      expect(search(), 'search belongs to the shared choice menu').not.toBeNull();
      await act(async () => { typeInto(search()!, 'aDA'); });
      const rows = () => Array.from(mount.container.querySelectorAll<HTMLElement>(`[role="${kind === 'choice' ? 'menuitemradio' : 'menuitemcheckbox'}"]`));
      expect(rows().map(row => row.textContent)).toEqual(['Ada LovelaceMember']);
      expect(commits).toEqual([]);
      await act(async () => { typeInto(search()!, 'Nobody matches'); });
      expect(rows()).toHaveLength(0);
      expect(mount.container.textContent).toContain('No matches');
      await act(async () => { typeInto(search()!, '6 people'); });
      expect(rows().map(row => row.textContent)).toEqual(['PlatformTeam · 6 people']);
      expect(commits).toEqual([]);
      await act(async () => { rows()[0]!.click(); });
      expect(commits).toEqual([kind === 'choice' ? 'team:2' : ['member:3', 'team:2']]);
      if (kind === 'choice') {
        expect(search(), 'one choice is the whole answer').toBeNull();
        await act(async () => { trigger().click(); });
        expect(search()?.value, 'the next opening starts with every choice').toBe('');
        expect(rows()).toHaveLength(3);
        const clear = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="menuitem"]'))
          .find(row => row.textContent === 'Unassigned');
        expect(clear).toBeDefined();
        await act(async () => { clear!.click(); });
        expect(commits).toEqual(['team:2', null]);
      }
      const settledCommits = [...commits];
      if (kind === 'choices') await act(async () => { trigger().click(); });
      expect(search()).toBeNull();
      await act(async () => { trigger().click(); });
      expect(search()?.value).toBe('');
      expect(rows()).toHaveLength(3);
      expect(commits).toEqual(settledCommits);
    } finally { mount.unmount(); }
  });

  // polish-1130 §2/§4 (owner 2026-11-30): one pill presentation of the same pickers, for a detail's action row and
  // a New task form. A pill opens the very picker its row opens and commits the same one property.
  it('draws each property as a pill that opens the same picker and commits the same property', async () => {
    const commits: unknown[] = [];
    const mount = mountWithPopoverHost(<PluginUi.PropertyList testID="props" presentation="pills" items={[
      { id: 'assignee', label: 'Assignee', value: null, clearLabel: 'Nobody', icon: 'assigned', editor: {
        kind: 'choices', value: [], searchable: true, onCommit: (next) => { commits.push(next); },
        choices: [{ id: 'ada', label: 'Ada Lovelace', person: 'Ada Lovelace' }],
      } },
      { id: 'labels', label: 'Labels', value: null, icon: 'tag', editor: {
        kind: 'list', value: [], chips: true, onCommit: (next) => { commits.push(next); },
      } },
    ]} />);
    try {
      const pill = (id: string) => mount.container.querySelector<HTMLElement>(`[data-testid="props.${id}.value"]`)!;
      // Unset, a pill says the unset choice's name, or the property's own name, and names its picker.
      expect(pill('assignee').textContent).toBe('Nobody');
      expect(pill('assignee').getAttribute('aria-label')).toBe('Assignee, Nobody');
      expect(pill('labels').textContent).toBe('Labels');
      // No label column: the pills share one wrapping row.
      expect(mount.container.querySelector('[data-testid="props.assignee"]')).toBeNull();
      expect(mount.container.querySelector<HTMLElement>('[data-testid="props"]')!.style.flexWrap).toBe('wrap');
      await act(async () => { pill('assignee').click(); });
      const rows = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]'));
      expect(rows).toHaveLength(1);
      expect(rows[0]!.textContent).toContain('Ada Lovelace');
      await act(async () => { rows[0]!.click(); });
      expect(commits).toEqual([['ada']]);
    } finally { mount.unmount(); }
  });

  it('draws a person choice with their face, kept out of the name that is read and searched', async () => {
    const mount = mountWithPopoverHost(<PluginUi.PropertyList testID="props" items={[{
      id: 'assignee', label: 'Assignees', value: null, editor: { kind: 'choices', value: [], searchable: true, onCommit: () => {},
        choices: [{ id: 'ada', label: 'Ada Lovelace', person: 'Ada Lovelace' }, { id: 'bug', label: 'bug' }] },
    }]} />);
    try {
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="props.assignee.value"]')!.click(); });
      const rows = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]'));
      expect(rows.map(row => row.querySelector('[data-testid="menu-item-face"]') !== null)).toEqual([true, false]);
      const name = rows[0]!.querySelector('[data-testid="menu-item-face"]')!.closest('[aria-hidden="true"]');
      expect(name, 'the row is already named by its label').not.toBeNull();
    } finally { mount.unmount(); }
  });

  it('keeps the directory picker and its search open through a retry', async () => {
    const opened: string[] = [];
    let fail!: () => void;
    let finish!: () => void;
    function Directory(): ReactElement {
      const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
      fail = () => setStatus('unavailable');
      finish = () => setStatus('ready');
      const choices = status === 'ready' ? [{ id: 'ada', label: 'Ada Lovelace', subtitle: '@ada', person: 'Ada Lovelace' }] : [];
      return <PluginUi.PropertyList testID="props" items={[{
        id: 'assignee', label: 'Assignees', value: null, editor: { kind: 'choices', value: [], searchable: true, onCommit: () => {}, choices,
          directory: { status, onOpen: () => { opened.push('open'); },
            ...(status === 'unavailable' ? { retry: () => { opened.push('retry'); setStatus('loading'); } } : {}) } },
      }]} />;
    }
    const mount = mountWithPopoverHost(<Directory />);
    try {
      const search = () => mount.container.querySelector<HTMLInputElement>('[data-testid="props.assignee.value.search"]');
      const rows = () => Array.from(mount.container.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
      expect(opened).toEqual([]);
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="props.assignee.value"]')!.click(); });
      expect(opened).toEqual(['open']);
      expect(mount.container.querySelector('input:not([type="search"])[aria-label="Assignees"]')).toBeNull();
      expect(rows().map(row => row.textContent)).toEqual(['Loading…']);
      expect(rows()[0]!.getAttribute('aria-disabled')).toBe('true');
      await act(async () => { typeInto(search()!, 'a'); fail(); });
      expect(rows().map(row => row.textContent)).toEqual(['This list couldn’t be loaded', 'Try again']);
      await act(async () => { rows()[1]!.click(); });
      expect(opened).toEqual(['open', 'retry']);
      expect(search()?.value).toBe('a');
      expect(rows().map(row => row.textContent)).toEqual(['Loading…']);
      await act(async () => { finish(); });
      expect(search()?.value).toBe('a');
      expect(rows().map(row => row.getAttribute('aria-label'))).toEqual(['Ada Lovelace · @ada']);
    } finally { mount.unmount(); }
  });

  it('closes a single-choice picker with the press and still shows its refused settlement', async () => {
    let finish!: (result: unknown) => void;
    let commits = 0;
    function PendingAssignee() {
      const [busy, setBusy] = useState(false);
      return <PluginUi.PropertyList testID="props" items={[{
        id: 'assignee', label: 'Assignee', value: 'Grace Hopper', busy,
        editor: { kind: 'choice', value: 'member:3', searchable: true,
          choices: [{ id: 'member:1', label: 'Ada Lovelace' }, { id: 'member:3', label: 'Grace Hopper' }],
          onCommit: async () => {
            commits++;
            setBusy(true);
            const result = await new Promise(resolve => { finish = resolve; });
            setBusy(false);
            return result;
          } },
      }]} />;
    }
    const mount = mountWithPopoverHost(<PendingAssignee />);
    try {
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="props.assignee.value"]')!.click(); });
      await act(async () => { typeInto(mount.container.querySelector<HTMLInputElement>('[data-testid="props.assignee.value.search"]')!, 'Ada'); });
      await act(async () => { mount.container.querySelector<HTMLElement>('[role="menuitemradio"]')!.click(); });
      expect(mount.container.querySelector('[data-testid="props.assignee.value"]')?.getAttribute('aria-disabled')).toBe('true');
      expect(mount.container.querySelector('[data-testid="props.assignee.value.search"]')).toBeNull();
      await act(async () => { finish({ status: 'refused', reason: 'task_conflict' }); });
      expect(mount.container.querySelector('[data-testid="props.assignee.value.search"]')).toBeNull();
      expect(mount.container.textContent).toContain('not applied');
      expect(commits).toBe(1);
    } finally { mount.unmount(); }
  });

  it('closes a single-choice pill before its owner disables it for a pending write', async () => {
    let finish!: (result: unknown) => void;
    function PendingAssigneePill() {
      const [busy, setBusy] = useState(false);
      return <PluginUi.PropertyList presentation="pills" testID="props" items={[{
        id: 'assignee', label: 'Assignee', value: 'Grace Hopper', busy,
        editor: { kind: 'choice', value: 'member:3', searchable: true,
          choices: [{ id: 'member:1', label: 'Ada Lovelace' }, { id: 'member:3', label: 'Grace Hopper' }],
          onCommit: async () => {
            setBusy(true);
            const result = await new Promise(resolve => { finish = resolve; });
            setBusy(false);
            return result;
          } },
      }]} />;
    }
    const mount = mountWithPopoverHost(<PendingAssigneePill />);
    try {
      const pill = () => mount.container.querySelector<HTMLElement>('[data-testid="props.assignee.value"]')!;
      await act(async () => { pill().click(); });
      await act(async () => { mount.container.querySelector<HTMLElement>('[role="menuitemradio"]')!.click(); });
      expect(mount.container.querySelector('[data-testid="props.assignee.value.search"]')).toBeNull();
      await act(async () => { finish({ status: 'refused', reason: 'task_conflict' }); });
      expect(mount.container.querySelector('[data-testid="props.assignee.value.search"]')).toBeNull();
      expect(mount.container.textContent).toContain('not applied');
      await act(async () => { pill().click(); });
      const clear = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        .find(row => row.textContent === 'Clear');
      expect(clear).toBeDefined();
      await act(async () => { clear!.click(); });
      expect(mount.container.querySelector('[data-testid="props.assignee.value.search"]')).toBeNull();
      await act(async () => { finish({ status: 'refused', reason: 'task_conflict' }); });
      expect(mount.container.querySelector('[data-testid="props.assignee.value.search"]')).toBeNull();
    } finally { mount.unmount(); }
  });

  it.each(['choice', 'date'] as const)('shows a refused %s commit and preserves its recovery context', async (kind) => {
    let calls = 0;
    const onCommit = async () => { calls++; return { status: 'refused', reason: 'task_conflict' }; };
    const editor: PluginUi.PropertyEditor = kind === 'choice'
      ? { kind, value: null, choices: [{ id: 'next', label: 'Next' }], searchable: true, onCommit }
      : { kind, value: null, onCommit };
    const mount = mountWithPopoverHost(<PluginUi.PropertyList testID="props" items={[
      { id: 'field', label: 'Field', value: null, editor },
    ]} />);
    try {
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="props.field.value"]')!.click(); });
      if (kind === 'choice') {
        await act(async () => { mount.container.querySelector<HTMLElement>('[role="menuitemradio"]')!.click(); });
      } else {
        await act(async () => { typeInto(mount.container.querySelector<HTMLInputElement>('[data-testid="props.field.value.input"]')!, '2026-11-03'); });
        await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="props.field.value.save"]')!.click(); });
        expect(mount.container.querySelector('[data-testid="props.field.value.input"]')).not.toBeNull();
      }
      expect(mount.container.textContent).toContain('not applied');
      expect(mount.container.textContent).toContain('Refresh');
      expect(calls).toBe(1);
    } finally { mount.unmount(); }
  });

  it.each(['refused', 'uncertain', 'rejected', 'declined', 'denied', 'timed-out'] as const)('keeps a %s colour settlement visible without replaying it', async (status) => {
    let calls = 0;
    let finish!: (result: unknown) => void;
    const mount = mountWithPopoverHost(<PluginUi.PropertyList testID="props" items={[{
      id: 'labels', label: 'Labels', value: 'bug', editor: { kind: 'list', value: ['bug'], onCommit: () => {},
        tones: { valueOf: () => null, choices: [{ id: 'red', label: 'Red', tone: 'danger' }],
          onCommit: async () => {
            calls++;
            const result = await new Promise(resolve => { finish = resolve; });
            if (status === 'rejected') throw new Error('Transport lost');
            if (status === 'declined') throw new PluginError({ code: 'denied',
              diagnostics: [{ code: 'plugin_action_current_intent_rejected', severity: 'error' }] });
            if (status === 'denied') throw new PluginError({ code: 'denied' });
            if (status === 'timed-out') throw new PluginError({ code: 'timeout' });
            return result;
          } },
      },
    }]} />);
    try {
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="props.labels.value"]')!.click(); });
      const colour = () => mount.container.querySelector<HTMLElement>('[aria-label="Colour of bug, No colour"]')!;
      await act(async () => { colour().click(); });
      await act(async () => {
        Array.from(mount.container.querySelectorAll<HTMLElement>('[role="menuitemradio"]')).find(node => node.textContent === 'Red')!.click();
      });
      expect(colour().getAttribute('aria-disabled')).toBe('true');
      await act(async () => { finish({ status, reason: 'task_conflict' }); });
      expect(mount.container.textContent).toContain(status === 'refused' || status === 'declined' || status === 'denied'
        ? 'not applied' : 'not confirmed');
      expect(mount.container.textContent).toContain('Refresh');
      expect(calls).toBe(1);
      expect(colour().getAttribute('aria-disabled')).not.toBe('true');
    } finally { mount.unmount(); }
  });

  it('retains the typed draft when settlement authoritatively reports not applied', async () => {
    const mount = mountWithPopoverHost(<PluginUi.PropertyList testID="props" items={[{
      id: 'due', label: 'Due date', value: null, editor: { kind: 'date', value: null, onCommit: () => false },
    }]} />);
    try {
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="props.due.value"]')!.click(); });
      await act(async () => { typeInto(mount.container.querySelector<HTMLInputElement>('[data-testid="props.due.value.input"]')!, '2026-11-12'); });
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="props.due.value.save"]')!.click(); });
      expect(mount.container.querySelector<HTMLInputElement>('[data-testid="props.due.value.input"]')?.value).toBe('2026-11-12');
      expect(mount.container.textContent).toContain('not applied');
    } finally { mount.unmount(); }
  });
  it('saves the displayed German date and ISO, and refuses an impossible date', async () => {
    const commits: (string | null)[] = [];
    const mount = mountWithPopoverHost(<PluginUi.PropertyList testID="props" items={[{
      id: 'due', label: 'Due date', value: '08.01.2027',
      editor: { kind: 'date', value: '2027-01-08', onCommit: value => { commits.push(value); } },
    }]} />, undefined, { locale: 'de', translations: { 'happier.plugin-ui.propertyList.datePlaceholder': 'JJJJ-MM-TT' } });
    const trigger = () => mount.container.querySelector<HTMLElement>('[data-testid="props.due.value"]')!;
    const input = () => mount.container.querySelector<HTMLInputElement>('[data-testid="props.due.value.input"]')!;
    const save = () => mount.container.querySelector<HTMLElement>('[data-testid="props.due.value.save"]')!.click();
    try {
      await act(async () => { trigger().click(); });
      expect(input().placeholder).toBe('JJJJ-MM-TT');
      await act(async () => { typeInto(input(), '08.01.2027'); });
      await act(async () => { save(); });
      expect(commits).toEqual(['2027-01-08']);
      await act(async () => { trigger().click(); });
      await act(async () => { typeInto(input(), '9.1.2027'); });
      await act(async () => { save(); });
      expect(commits).toEqual(['2027-01-08', '2027-01-09']);
      await act(async () => { trigger().click(); });
      await act(async () => { typeInto(input(), '31.02.2027'); });
      await act(async () => { save(); });
      expect(commits).toEqual(['2027-01-08', '2027-01-09']);
      await act(async () => { typeInto(input(), '2027-02-28'); });
      await act(async () => { save(); });
      expect(commits).toEqual(['2027-01-08', '2027-01-09', '2027-02-28']);
    } finally { mount.unmount(); }
  });

  it('commits one typed property per deliberate change and keeps read-only values plain', async () => {
    const commits: unknown[] = [];
    const { PropertyList } = PluginUi as typeof PluginUi & {
      PropertyList?: typeof PluginUi.PropertyList;
    };
    expect(
      PropertyList,
      'authors render typed properties through the public entry point',
    ).toBeDefined();
    const mount = mountWithPopoverHost(
      <PropertyList
        testID="props"
        items={[
          {
            id: 'priority',
            label: 'Priority',
            value: 'High',
            editor: {
              kind: 'choice',
              value: 'high',
              choices: [
                { id: 'urgent', label: 'Urgent' },
                { id: 'high', label: 'High' },
              ],
              onCommit: (next) => {
                commits.push(['priority', next]);
              },
            },
          },
          {
            id: 'due',
            label: 'Due date',
            value: null,
            editor: {
              kind: 'date',
              value: null,
              onCommit: (next) => {
                commits.push(['due', next]);
              },
            },
          },
          {
            id: 'estimate',
            label: 'Estimate',
            value: '2',
            editor: {
              kind: 'number',
              value: 2,
              onCommit: (next) => {
                commits.push(['estimate', next]);
              },
            },
          },
          { id: 'created', label: 'Created', value: '2 days ago' },
        ]}
      />,
    );
    try {
      const value = (id: string) =>
        mount.container.querySelector<HTMLElement>(
          `[data-testid="props.${id}.value"]`,
        );
      // A read-only value is words, not a control; an unset value reads "None".
      expect(
        mount.container.querySelector(
          '[data-testid="props.created"] [role="button"]',
        ),
      ).toBeNull();
      expect(mount.container.textContent).toContain('2 days ago');
      expect(value('due')?.textContent).toContain('None');

      // A choice commits when picked, once, with the author's own id.
      await act(async () => {
        value('priority')!.click();
      });
      const urgent = Array.from(
        mount.container.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
      ).find((row) => row.textContent?.includes('Urgent'));
      await act(async () => {
        urgent!.click();
      });
      expect(commits).toEqual([['priority', 'urgent']]);

      // A typed value commits only on Save, after validation; a malformed day never reaches the author.
      await act(async () => {
        value('due')!.click();
      });
      const due = mount.container.querySelector<HTMLInputElement>(
        '[data-testid="props.due.value.input"]',
      )!;
      await act(async () => {
        typeInto(due, '2026-02-30');
      });
      await act(async () => {
        mount.container
          .querySelector<HTMLElement>('[data-testid="props.due.value.save"]')!
          .click();
      });
      expect(commits).toEqual([['priority', 'urgent']]);
      expect(mount.container.textContent).toContain('YYYY-MM-DD');
      await act(async () => {
        typeInto(
          mount.container.querySelector<HTMLInputElement>(
            '[data-testid="props.due.value.input"]',
          )!,
          '2026-11-03',
        );
      });
      await act(async () => {
        mount.container
          .querySelector<HTMLElement>('[data-testid="props.due.value.save"]')!
          .click();
      });
      expect(commits).toEqual([
        ['priority', 'urgent'],
        ['due', '2026-11-03'],
      ]);
      expect(
        mount.container.querySelector('[data-testid="props.due.value.input"]'),
      ).toBeNull();

      // Clearing a number is "not set" (null), never zero.
      await act(async () => {
        value('estimate')!.click();
      });
      await act(async () => {
        typeInto(
          mount.container.querySelector<HTMLInputElement>(
            '[data-testid="props.estimate.value.input"]',
          )!,
          '',
        );
      });
      await act(async () => {
        mount.container
          .querySelector<HTMLElement>(
            '[data-testid="props.estimate.value.save"]',
          )!
          .click();
      });
      expect(commits.at(-1)).toEqual(['estimate', null]);
    } finally {
      mount.unmount();
    }
  });
});

describe('public PropertyList names', () => {
  it('draws a list of names as chips when asked, never joined words', () => {
    const mount = mountWithPopoverHost(<PluginUi.PropertyList testID="props" items={[{
      id: 'labels', label: 'Labels', value: 'bug, docs',
      editor: { kind: 'list', value: ['bug', 'docs'], chips: true, onCommit: () => undefined },
    }]} />);
    try {
      const value = mount.container.querySelector<HTMLElement>('[data-testid="props.labels.value"]')!;
      expect(value.textContent).not.toContain('bug, docs');
      expect(value.textContent).toContain('bug');
      expect(value.textContent).toContain('docs');
    } finally { mount.unmount(); }
  });
});

// Round-6 re-hunt P2 #2: a choice editor may hand its choices as a count and a read. Typing elsewhere on the page
// (a draft's title) re-renders the pills without listing them; the ⋯ submenu or the pill's picker lists them on open.
describe('lazy property choices', () => {
  function counted() {
    const state = { reads: 0 };
    const choices = { count: 2, read: () => { state.reads++; return [{ id: 'a', label: 'Approval sheet keeps the old command' },
      { id: 'b', label: 'Fix WebKit totals' }]; } };
    return { state, choices };
  }
  it('lists a waiting property\'s choices only when the host shows its ⋯ submenu, never while the page re-renders', async () => {
    const { state, choices } = counted();
    // The presentation host (a genuine boundary) receives the menu; it reads a submenu's choices while that submenu shows.
    const presented: Array<NonNullable<Parameters<PluginUiPresentationHost['renderPopover']>[0]['menu']>> = [];
    let setTitle: (title: string) => void = () => undefined;
    function Draft() {
      const [title, set] = useState('');
      setTitle = set;
      return <>
        <PluginUi.Text value={title} />
        <PluginUi.PropertyList presentation="pills" testID="pills" items={[{ id: 'blockedBy', label: 'Blocked by', value: null,
          behindMore: true, editor: { kind: 'choices', value: [], searchable: true, choices: { ...choices }, onCommit: () => undefined } }]} />
      </>;
    }
    const mount = mountWithPopoverHost(<Draft />, (input) => { if (input.open && input.menu) presented.push(input.menu); });
    try {
      await act(async () => { setTitle('A'); });
      await act(async () => { setTitle('Ap'); });
      expect(state.reads).toBe(0);
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="pills.more"]')!.click(); });
      // ⋯ shows its rows without listing any property's choices.
      expect(state.reads).toBe(0);
      const submenu = presented.at(-1)?.items?.find(item => item.id === 'blockedBy')?.submenu;
      expect(submenu?.items).toEqual([]);
      const listed = submenu?.readChoices?.() ?? [];
      expect(state.reads).toBe(1);
      expect(listed.map(item => item.label)).toContain('Fix WebKit totals');
    } finally { mount.unmount(); }
  });
  it('stands the thing\'s own control after the property it follows', () => {
    const mount = mountWithPopoverHost(<PluginUi.PropertyList presentation="pills" testID="pills" leadingAfter="status"
      leading={<PluginUi.Text value="Who does it" />} items={[
        { id: 'status', label: 'Status', value: 'To do' }, { id: 'labels', label: 'Labels', value: 'Shop' },
      ]} />);
    try {
      expect(mount.container.querySelector('[data-testid="pills"]')?.textContent).toMatch(/To do.*Who does it.*Shop/u);
    } finally { mount.unmount(); }
  });
  it('lists a set property\'s choices only when its pill picker opens', async () => {
    const { state, choices } = counted();
    const mount = mountWithPopoverHost(
      <PluginUi.PropertyList presentation="pills" testID="pills" items={[{ id: 'blockedBy', label: 'Blocked by',
        value: 'Approval sheet keeps the old command', behindMore: true,
        editor: { kind: 'choices', value: ['a'], searchable: true, choices, onCommit: () => undefined } }]} />,
    );
    try {
      expect(state.reads).toBe(0);
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="pills.blockedBy.value"]')!.click(); });
      expect(state.reads).toBeGreaterThan(0);
      expect(mount.container.textContent).toContain('Fix WebKit totals');
    } finally { mount.unmount(); }
  });
});

describe('a full pill row beside its verbs', () => {
  /** The browser's layout (a genuine boundary): the row has `room`, every pill 100, ⋯ 30, the verbs 150. */
  async function withLayout(room: number, run: () => Promise<void>) {
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function boxOf(this: HTMLElement) {
      const width = this.dataset.testid === 'pills' ? room
        : this.querySelector('[data-testid="verbs"]') !== null ? 150
          : this.querySelector('[data-testid="pills.more"]') !== null ? 30 : 100;
      return new DOMRect(0, 0, width, 28);
    };
    try { await run(); } finally { HTMLElement.prototype.getBoundingClientRect = original; }
  }
  const row = (saved: (value: string | null) => void, labels: string | null = null) => <PluginUi.PropertyList presentation="pills" testID="pills"
    trailing={<PluginUi.Text value="Ask" testID="verbs" />} items={[
      { id: 'status', label: 'Status', value: 'Done' },
      { id: 'who', label: 'Who does it', value: 'Nina' },
      { id: 'due', label: 'Due date', value: null, editor: { kind: 'date', value: null, onCommit: saved } },
      { id: 'labels', label: 'Labels', value: labels, editor: { kind: 'list', value: labels === null ? [] : [labels], onCommit: () => undefined } },
    ]} />;
  const shown = (container: HTMLElement) => ['status', 'who', 'due', 'labels'].filter(id =>
    container.querySelector(`[data-testid="pills.${id}.value"]`) !== null);

  it('keeps what has a value and moves what has none behind ⋯, where a due date can still be set', async () => {
    await withLayout(440, async () => {
      const saved: Array<string | null> = [];
      const mount = mountWithPopoverHost(row((value) => { saved.push(value); }));
      try {
        expect(shown(mount.container)).toEqual(['status', 'who']);
        await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="pills.more"]')!.click(); });
        const due = [...mount.container.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Due date'));
        await act(async () => { due!.click(); });
        await act(async () => { typeInto(mount.container.querySelector<HTMLInputElement>('input')!, '2027-03-02'); });
        await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="pills.more.due.save"]')!.click(); });
        expect(saved).toEqual(['2027-03-02']);
        expect(mount.container.querySelector('input')).toBeNull();
      } finally { mount.unmount(); }
    });
  });
  it('keeps one line when the pills stop short of fitting by less than a pixel', async () => {
    // The web's layout event says whole pixels: rounded, 4 pills of 100.3 beside the verbs would fit in 582.9.
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function boxOf(this: HTMLElement) {
      const width = this.dataset.testid === 'pills' ? 582.9
        : this.querySelector('[data-testid="verbs"]') !== null ? 150
          : this.querySelector('[data-testid="pills.more"]') !== null ? 30 : 100.3;
      return new DOMRect(0, 0, width, 28);
    };
    const offset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    const observer = Object.getOwnPropertyDescriptor(window, 'ResizeObserver');
    Object.defineProperty(window, 'ResizeObserver', { configurable: true, value: class {
      constructor(private readonly report: (entries: ReadonlyArray<Readonly<{ target: Element }>>) => void) {}
      observe(target: Element) { queueMicrotask(() => { this.report([{ target }]); }); }
      unobserve() {}
      disconnect() {}
    } });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true,
      get(this: HTMLElement) { return Math.round(this.getBoundingClientRect().width); } });
    try {
      const mount = mountWithPopoverHost(row(() => undefined));
      try {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
        expect(shown(mount.container)).toEqual(['status', 'who', 'due']);
      } finally { mount.unmount(); }
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
      if (offset) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offset);
      if (observer) Object.defineProperty(window, 'ResizeObserver', observer);
      else Reflect.deleteProperty(window, 'ResizeObserver');
    }
  });
  it('gives up only what the line lacks room for, and nothing when all of it fits', async () => {
    await withLayout(560, async () => {
      const mount = mountWithPopoverHost(row(() => undefined));
      try {
        expect(shown(mount.container)).toEqual(['status', 'who', 'due']);
        // A value always stays on the page: now the due date gives way instead.
        await mount.rerender(row(() => undefined, 'Shop'));
        expect(shown(mount.container)).toEqual(['status', 'who', 'labels']);
      } finally { mount.unmount(); }
    });
    await withLayout(620, async () => {
      const mount = mountWithPopoverHost(row(() => undefined));
      try {
        expect(shown(mount.container)).toEqual(['status', 'who', 'due', 'labels']);
        expect(mount.container.querySelector('[data-testid="pills.more"]')).toBeNull();
      } finally { mount.unmount(); }
    });
  });
});

// Round-8 P2 #2: a direct searchable pill's rows (choices, checked state, radio group) are built once per unchanged
// choices and selection; typing in its search only filters them, so the host's projection memo holds.
describe('direct property picker rows', () => {
  it('hands the host the same rows and radio group across search keystrokes', async () => {
    const presented: Array<NonNullable<Parameters<PluginUiPresentationHost['renderPopover']>[0]['menu']>> = [];
    const mount = mountWithPopoverHost(
      <PluginUi.PropertyList presentation="pills" testID="pills" items={[{ id: 'parent', label: 'Parent', value: 'Release checklist',
        editor: { kind: 'choice', value: 'r', searchable: true, onCommit: () => undefined,
          choices: [{ id: 'r', label: 'Release checklist' }, { id: 'f', label: 'Fix WebKit totals' }] } }]} />,
      (input) => { if (input.open && input.menu) presented.push(input.menu); },
    );
    try {
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="pills.parent.value"]')!.click(); });
      const field = mount.container.querySelector<HTMLInputElement>('input')!;
      for (const value of ['F', 'Fi', 'Fix']) {
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
          field.dispatchEvent(new Event('input', { bubbles: true }));
        });
      }
      expect(presented.length).toBeGreaterThan(1);
      const first = presented[0]!;
      for (const menu of presented.slice(1)) {
        expect(menu.items).toBe(first.items);
        expect(menu.radioGroups).toBe(first.radioGroups);
      }
    } finally { mount.unmount(); }
  });
});

describe('public RelationList', () => {
  it('keeps a bound relation removal visible but unavailable without the host gesture bridge', () => {
    let prepared = 0;
    const mount = mountWithPopoverHost(<PluginUi.RelationList testID="rel" entries={[{
      id: 'blocker', title: 'Fix totals', removeAction: { action: 'projects.compute.exec',
        prepare() { prepared++; return null; }, onSettled() {} },
    }]} />);
    try {
      expect(mount.container.querySelector('[data-testid="rel.blocker.remove"]')?.getAttribute('aria-disabled')).toBe('true');
      expect(prepared).toBe(0);
    } finally { mount.unmount(); }
  });
  it('draws the add as a row of the sheet, not a filled control beneath it', () => {
    const mount = mountWithPopoverHost(
      <PluginUi.RelationList accessibilityLabel="Blocked by" testID="rel" entries={[]}
        add={{ label: 'Add a blocker', choices: [{ id: 'b', label: 'Fix totals' }], onAdd: () => undefined }} />,
    );
    try {
      const add = mount.container.querySelector<HTMLElement>('[data-testid="rel.add"]')!;
      expect(add.textContent).toContain('Add a blocker');
      expect(add.closest('[data-testid="rel.sheet"]')).not.toBeNull();
    } finally { mount.unmount(); }
  });
  it('lists read relations with their status, adds from the given choices and removes one row at a time', async () => {
    const changes: string[] = [];
    const { RelationList } = PluginUi as typeof PluginUi & {
      RelationList?: typeof PluginUi.RelationList;
    };
    expect(
      RelationList,
      'authors render relations through the public entry point',
    ).toBeDefined();
    const mount = mountWithPopoverHost(
      <RelationList
        testID="rel"
        title="Blocked by"
        summary="1 open"
        entries={[
          {
            id: 'a',
            title: 'Add Stripe webhook replay tool',
            designation: '#2470',
            status: 'started',
            onRemove: () => {
              changes.push('remove:a');
            },
          },
        ]}
        add={{
          label: 'Add a blocker',
          choices: [
            { id: 'b', label: 'Fix WebKit totals', subtitle: 'CHK-218' },
          ],
          onAdd: (id) => {
            changes.push(`add:${id}`);
          },
        }}
      />,
    );
    try {
      expect(mount.container.textContent).toContain('Blocked by');
      expect(mount.container.textContent).toContain('1 open');
      expect(mount.container.textContent).toContain('#2470');
      await act(async () => {
        mount.container
          .querySelector<HTMLElement>('[data-testid="rel.a.remove"]')!
          .click();
      });
      await act(async () => {
        mount.container
          .querySelector<HTMLElement>('[data-testid="rel.add"]')!
          .click();
      });
      const choice = Array.from(
        mount.container.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ).find((row) => row.textContent?.includes('Fix WebKit totals'));
      expect(choice?.textContent).toContain('CHK-218');
      await act(async () => {
        choice!.click();
      });
      expect(changes).toEqual(['remove:a', 'add:b']);
    } finally {
      mount.unmount();
    }
  });

  // Round 2 decision 14: under a fine pointer a row's remove shows only while the row is hovered or holds focus, and it
  // never leaves the Tab order; the row that stands for blockers this list cannot name has nothing to remove.
  it('shows a chapter row\'s remove on hover or focus only, keeps it tabbable, and draws no remove on the unseen row', async () => {
    const matchMedia = (globalThis as { matchMedia?: unknown }).matchMedia;
    (globalThis as { matchMedia?: unknown }).matchMedia = (query: string) => ({
      matches: query === '(pointer: fine)' || query === '(hover: hover)',
    });
    const mount = mountWithPopoverHost(
      <PluginUi.RelationList testID="rel" accessibilityLabel="Blocked by" entries={[
        { id: 'a', title: 'Approval sheet keeps the old command after an edit', status: 'unstarted', onRemove: () => undefined },
        { id: 'unseen', title: '1 blocker you can\u2019t see here', unavailable: true },
      ]} />,
    );
    try {
      const remove = mount.container.querySelector<HTMLElement>('[data-testid="rel.a.remove"]')!;
      const shownOpacity = () => getComputedStyle(remove.parentElement!).opacity;
      expect(shownOpacity()).toBe('0');
      expect(remove.getAttribute('tabindex')).not.toBe('-1');
      expect(remove.getAttribute('aria-disabled')).not.toBe('true');
      await act(async () => { remove.focus(); });
      expect(shownOpacity()).not.toBe('0');
      await act(async () => { remove.blur(); });
      expect(shownOpacity()).toBe('0');
      expect(mount.container.querySelector('[data-testid="rel.unseen.remove"]')).toBeNull();
      expect(mount.container.querySelector('[data-testid="rel.unseen"]')?.textContent).toContain('1 blocker you can\u2019t see here');
    } finally {
      mount.unmount();
      (globalThis as { matchMedia?: unknown }).matchMedia = matchMedia;
    }
  });

  // Round-5 re-hunt P2 #1: "Add a blocker" lists its options when its picker opens, never while it is closed.
  it('lists the add picker\'s options only once it opens', async () => {
    let reads = 0;
    const mount = mountWithPopoverHost(
      <PluginUi.RelationList testID="rel" accessibilityLabel="Blocked by" entries={[]}
        add={{ label: 'Add a blocker', choices: { count: 1, read: () => { reads++; return [{ id: 'b', label: 'Fix WebKit totals' }]; } },
          onAdd: () => undefined }} />,
    );
    try {
      expect(reads).toBe(0);
      expect(mount.container.querySelector('[data-testid="rel.add"]')?.getAttribute('aria-disabled')).not.toBe('true');
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="rel.add"]')!.click(); });
      expect(reads).toBeGreaterThan(0);
      expect([...mount.container.querySelectorAll('[role="menuitem"]')].some(row => row.textContent?.includes('Fix WebKit totals'))).toBe(true);
    } finally { mount.unmount(); }
  });

  // Round-6 re-hunt P3 #4: searching the open Add picker reuses its rows; the options are read once per opening.
  it('reads the add picker\'s options once per opening, not per search keystroke', async () => {
    let reads = 0;
    const listed = [{ id: 'b', label: 'Fix WebKit totals' }, { id: 'c', label: 'Approval sheet keeps the old command' }];
    const mount = mountWithPopoverHost(
      <PluginUi.RelationList testID="rel" accessibilityLabel="Blocked by" entries={[]}
        add={{ label: 'Add a blocker', choices: { count: 2, read: () => { reads++; return listed; } }, onAdd: () => undefined }} />,
    );
    try {
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="rel.add"]')!.click(); });
      const opened = reads;
      expect(opened).toBeGreaterThan(0);
      const field = mount.container.querySelector<HTMLInputElement>('input')!;
      for (const value of ['F', 'Fi', 'Fix']) {
        await act(async () => {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
          setter.call(field, value);
          field.dispatchEvent(new Event('input', { bubbles: true }));
        });
      }
      expect(reads).toBe(opened);
    } finally { mount.unmount(); }
  });

  // Delta check 35: while the candidate list is still loading (count === 0, loading === true, disabled === false),
  // pressing Add opens immediately with Loading… and fills in place when rows arrive.
  it('opens Add with Loading… while choices are still loading, then fills in place when they arrive', async () => {
    let reads = 0;
    const render = (loading: boolean, loaded: readonly { id: string; label: string }[]) => (
      <PluginUi.RelationList
        testID="rel"
        accessibilityLabel="Blocked by"
        entries={[]}
        disabled={false}
        add={{
          label: 'Add a blocker',
          loading,
          choices: { count: loaded.length, read: () => { reads++; return loaded; } },
          onAdd: () => undefined,
        }}
      />
    );
    const mount = mountWithPopoverHost(render(true, []));
    try {
      const trigger = mount.container.querySelector<HTMLElement>('[data-testid="rel.add"]')!;
      expect(trigger.getAttribute('aria-disabled')).not.toBe('true');
      await act(async () => { trigger.click(); });
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(reads).toBe(0);
      expect([...mount.container.querySelectorAll('[role="menuitem"]')].some(row => row.textContent?.includes('Loading…'))).toBe(true);
      await mount.rerender(render(false, [{ id: 'b', label: 'Fix WebKit totals' }]));
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(reads).toBeGreaterThan(0);
      expect([...mount.container.querySelectorAll('[role="menuitem"]')].some(row => row.textContent?.includes('Fix WebKit totals'))).toBe(true);
    } finally { mount.unmount(); }
  });

  it('shows already-loaded choices immediately even while other sources are still loading, and disables Add once settled empty', async () => {
    const mount = mountWithPopoverHost(
      <PluginUi.RelationList
        testID="rel"
        accessibilityLabel="Blocked by"
        entries={[]}
        disabled={false}
        add={{
          label: 'Add a blocker',
          loading: true,
          choices: { count: 1, read: () => [{ id: 'b', label: 'Fix WebKit totals' }] },
          onAdd: () => undefined,
        }}
      />,
    );
    try {
      const trigger = mount.container.querySelector<HTMLElement>('[data-testid="rel.add"]')!;
      await act(async () => { trigger.click(); });
      expect([...mount.container.querySelectorAll('[role="menuitem"]')].some(row => row.textContent?.includes('Fix WebKit totals'))).toBe(true);
      await mount.rerender(
        <PluginUi.RelationList
          testID="rel"
          accessibilityLabel="Blocked by"
          entries={[]}
          disabled={false}
          add={{ label: 'Add a blocker', loading: false, choices: { count: 0, read: () => [] }, onAdd: () => undefined }}
        />,
      );
      expect(mount.container.querySelector<HTMLElement>('[data-testid="rel.add"]')!.getAttribute('aria-disabled')).toBe('true');
    } finally { mount.unmount(); }
  });

  it('stands untitled inside a chapter that names it: named by its label, with the add control after its rows', async () => {
    const changes: string[] = [];
    const mount = mountWithPopoverHost(
      <PluginUi.RelationList
        testID="rel"
        accessibilityLabel="Blocked by"
        summary="1 open"
        entries={[{ id: 'a', title: 'Add Stripe webhook replay tool', designation: '#2470', status: 'started' }]}
        add={{ label: 'Add a blocker', choices: [{ id: 'b', label: 'Fix WebKit totals' }], onAdd: (id) => { changes.push(`add:${id}`); } }}
      />,
    );
    try {
      // The enclosing chapter says the title and the summary; the list does not repeat them.
      expect(mount.container.textContent).not.toContain('1 open');
      expect(mount.container.querySelector('[aria-label="Blocked by"]')).not.toBeNull();
      await act(async () => {
        mount.container.querySelector<HTMLElement>('[data-testid="rel.add"]')!.click();
      });
      const choice = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="menuitem"]'))
        .find((row) => row.textContent?.includes('Fix WebKit totals'));
      await act(async () => { choice!.click(); });
      expect(changes).toEqual(['add:b']);
    } finally {
      mount.unmount();
    }
  });
});
