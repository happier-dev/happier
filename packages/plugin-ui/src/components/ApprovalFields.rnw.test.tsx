import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import {
  ApprovalFields,
  ApprovalPrompt,
} from '@happier-dev/plugin-ui/components';
import {
  HappierApprovalFields,
  type HappierApprovalFieldResolve,
  type HappierApprovalFieldRow,
} from '@happier-dev/plugin-ui/presentation';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../surfaceFixture.testSupport.js';
import { PluginUiProvider } from './PluginUiProvider.js';

function mount(node: ReactNode) {
  const context = createSurfaceContext();
  return mountThroughReactNativeWeb(
    <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      {node}
    </PluginUiProvider>,
  );
}

const rows = [
  {
    kind: 'value',
    key: 'keep',
    label: 'Keep it',
    value: 'Stop after 1 h unused',
  },
  {
    kind: 'entries',
    key: 'wake',
    label: 'Wake',
    entries: [
      { label: 'On', value: null, depth: 0 },
      { label: 'Message', value: 'Yes', depth: 1 },
    ],
  },
  {
    kind: 'answers',
    key: 'answers',
    label: 'Answers',
    answers: [{ question: 'Which region?', values: ['Frankfurt'] }],
  },
  {
    kind: 'notice',
    key: 'secret',
    label: 'Secret',
    title: 'Can’t show this here',
    body: 'Open the request to review it.',
    testID: 'fields.notice',
  },
] as const;

describe('public ApprovalFields', () => {
  it.each(['table', 'stack'] as const)('%s: reads a value\'s note on its own line under it, quieter than the value', (anatomy) => {
    const mounted = mount(
      <HappierApprovalFields testID="fields" anatomy={anatomy} rows={[
        { kind: 'value', key: 'permission', label: 'Permission mode', value: 'Read only', note: 'Some agents can still make edits.' },
        { kind: 'value', key: 'plain', label: 'Title', value: 'Release notes' },
      ]} />,
    );
    try {
      const row = mounted.container.querySelector('[data-testid="fields.row:permission"]')!;
      const leaf = (text: string) => [...row.querySelectorAll<HTMLElement>('*')]
        .find(node => node.children.length === 0 && node.textContent === text)!;
      expect(row.textContent).toBe('Permission modeRead onlySome agents can still make edits.');
      const value = getComputedStyle(leaf('Read only'));
      const note = getComputedStyle(leaf('Some agents can still make edits.'));
      expect(note.color).not.toBe(value.color);
      expect(mounted.container.querySelector('[data-testid="fields.row:plain"]')?.textContent).toBe('TitleRelease notes');
    } finally {
      mounted.unmount();
    }
  });

  it('reads every argument kind as one table row inside an approval prompt, with exact ids folded last', () => {
    const mounted = mount(
      <ApprovalPrompt title="Change when a machine stops">
        <ApprovalFields
          testID="fields"
          rows={rows}
          technicalDetails={[
            { key: 'id', label: 'Machine id', value: 'do-bot-1' },
          ]}
        />
      </ApprovalPrompt>,
    );
    try {
      const table = mounted.container.querySelector('[data-testid="fields"]');
      // Label beside value: one row holds both, in reading order.
      expect(
        mounted.container.querySelector('[data-testid="fields.row:keep"]')
          ?.textContent,
      ).toBe('Keep itStop after 1 h unused');
      expect(
        mounted.container.querySelector('[data-testid="fields.row:wake"]')
          ?.textContent,
      ).toBe('WakeOnMessageYes');
      expect(
        mounted.container.querySelector('[data-testid="fields.row:answers"]')
          ?.textContent,
      ).toBe('AnswersWhich region?Frankfurt');
      expect(
        mounted.container.querySelector('[data-testid="fields.notice"]')
          ?.textContent,
      ).toContain('Can’t show this here');
      // The exact id stays out of the readable rows; Technical details is the table's last line.
      const technical = mounted.container.querySelector(
        '[data-testid="fields.technical-details"]',
      );
      expect(technical?.textContent).toContain('Technical details');
      expect(table?.lastElementChild?.contains(technical ?? null)).toBe(true);
      expect(
        mounted.container.querySelector('[data-testid="fields.row:keep"]')
          ?.textContent,
      ).not.toContain('do-bot-1');
    } finally {
      mounted.unmount();
    }
  });

  it('draws nothing when there is nothing to show', () => {
    const mounted = mount(<ApprovalFields testID="empty" rows={[]} />);
    try {
      expect(
        mounted.container.querySelector('[data-testid="empty"]'),
      ).toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  it('stacks each label over its value in the stack anatomy', () => {
    const mounted = mount(
      <ApprovalFields testID="stack" anatomy="stack" rows={[rows[0]]} />,
    );
    try {
      const row = mounted.container.querySelector(
        '[data-testid="stack.row:keep"]',
      );
      expect(row?.textContent).toBe('Keep itStop after 1 h unused');
      expect(row?.children).toHaveLength(2);
    } finally {
      mounted.unmount();
    }
  });
});

describe('HappierApprovalFields grouped facts', () => {
  it.each(['card', 'page'] as const)('%s gives nested values the space left by their labels', (density) => {
    const recoveryLabel = 'Bei fehlgeschlagener Aktualisierung des Kontos';
    const longPath = '/home/agent/projects/connected-services/pool-configuration/archive.json';
    const mounted = mount(
      <HappierApprovalFields density={density} rows={[{
        kind: 'entries', key: 'policy', label: 'Richtlinie', entries: [
          { label: 'Wechseln', value: null, depth: 0 },
          { label: recoveryLabel, value: 'Nein', depth: 1 },
          { label: 'Pfad', value: longPath, depth: 1 },
        ],
      }]} />,
    );
    try {
      function field(labelText: string) {
        const label = Array.from(mounted.container.querySelectorAll('div')).find(
          element => element.firstChild?.nodeType === Node.TEXT_NODE && element.textContent === labelText,
        );
        const value = label?.nextElementSibling;
        if (!label || !value) throw new Error(`Expected a nested field for ${labelText}`);
        return { label: getComputedStyle(label), value: getComputedStyle(value), text: value.textContent };
      }

      const recovery = field(recoveryLabel);
      expect(recovery.text).toBe('Nein');
      expect(recovery.label.flexShrink).toBe('1');
      expect(recovery.label.minWidth).toBe('0px');
      expect(recovery.label.maxWidth).toBe('60%');

      const path = field('Pfad');
      expect(path.text).toBe(longPath);
      expect(path.value.flexGrow).toBe('1');
      expect(path.value.minWidth).toBe('0px');
      expect(path.value.maxWidth).toMatch(/^(?:none)?$/);
    } finally {
      mounted.unmount();
    }
  });

  it.each(['card', 'page'] as const)('%s table: reads a grouped fact beneath its label, never in a narrow column beside it (VC 64)', (density) => {
    const mounted = mount(<HappierApprovalFields testID="fields" density={density} rows={[rows[0], rows[1]]} />);
    try {
      const value = mounted.container.querySelector('[data-testid="fields.row:keep"]') as HTMLElement;
      const grouped = mounted.container.querySelector('[data-testid="fields.row:wake"]') as HTMLElement;
      // A one-line value keeps its label beside it; a group's own labels would squeeze that column at 390 px.
      expect(getComputedStyle(value).flexDirection).toBe('row');
      expect(getComputedStyle(grouped).flexDirection).not.toBe('row');
      expect(grouped.textContent).toBe('WakeOnMessageYes');
    } finally {
      mounted.unmount();
    }
  });
});

describe('HappierApprovalFields page density', () => {
  it('lays a short facts list on the page: label beside value on the compact key column, without the card inset', () => {
    const mounted = mount(
      <HappierApprovalFields
        testID="facts"
        density="page"
        colors={{ text: 'rgb(1, 1, 1)', secondaryText: 'rgb(2, 2, 2)', mutedText: 'rgb(3, 3, 3)', danger: 'rgb(4, 4, 4)', inset: 'rgb(5, 5, 5)' }}
        rows={[{ kind: 'value', key: 'where', label: 'Where', value: 'worker-target' }]}
      />,
    );
    try {
      const table = mounted.container.querySelector('[data-testid="facts"]') as HTMLElement;
      expect(getComputedStyle(table).backgroundColor).not.toBe('rgb(5, 5, 5)');
      expect(getComputedStyle(table).paddingLeft).toBe('0px');
      const row = mounted.container.querySelector('[data-testid="facts.row:where"]') as HTMLElement;
      expect(row.textContent).toBe('Whereworker-target');
      const key = row.firstElementChild as HTMLElement;
      expect(getComputedStyle(key).width).toBe('56px');
      expect(getComputedStyle(key.firstElementChild as HTMLElement).color).toBe('rgb(3, 3, 3)');
      expect(getComputedStyle(row.lastElementChild!.firstElementChild as HTMLElement).color).toBe('rgb(2, 2, 2)');
    } finally {
      mounted.unmount();
    }
  });
});

describe('HappierApprovalFields host resolution', () => {
  it('reads a sourced value and entry through the host Resolve slot, and others as given', () => {
    const Resolve: HappierApprovalFieldResolve<string> = (props) => (
      <>
        {props.children({
          label: props.label.replace(/ id$/u, ''),
          value: `named:${props.source}`,
        })}
      </>
    );
    const mounted = mount(
      <HappierApprovalFields<string>
        testID="host"
        Resolve={Resolve}
        rows={[
          {
            kind: 'value',
            key: 'session',
            label: 'Session id',
            value: 's-1',
            source: 's-1',
          },
          { kind: 'value', key: 'plain', label: 'Mode', value: 'fast' },
          {
            kind: 'entries',
            key: 'target',
            label: 'Target',
            entries: [
              { label: 'Machine id', value: 'm-1', depth: 0, source: 'm-1' },
            ],
          },
        ]}
      />,
    );
    try {
      expect(
        mounted.container.querySelector('[data-testid="host.row:session"]')
          ?.textContent,
      ).toBe('Sessionnamed:s-1');
      expect(
        mounted.container.querySelector('[data-testid="host.row:plain"]')
          ?.textContent,
      ).toBe('Modefast');
      expect(
        mounted.container.querySelector('[data-testid="host.row:target"]')
          ?.textContent,
      ).toBe('TargetMachinenamed:m-1');
    } finally {
      mounted.unmount();
    }
  });
});

describe('HappierApprovalFields code literals', () => {
  it.each(['table', 'stack'] as const)(
    'draws an unnamed code literal in the code face and a named one in the value face (%s)',
    (anatomy) => {
      const drawn = new Map<string, Readonly<Record<string, unknown>>>();
      const Resolve: HappierApprovalFieldResolve<string> = (props) => (
        <>{props.children({ label: props.label, value: props.source === 'known' ? 'Quiet hours' : props.value,
          named: props.source === 'known' })}</>
      );
      const mounted = mount(
        <HappierApprovalFields<string>
          anatomy={anatomy}
          Resolve={Resolve}
          renderText={(input) => {
            if (input.role === 'value') drawn.set(input.text, input.style as Readonly<Record<string, unknown>>);
            return <span>{input.text}</span>;
          }}
          rows={[
            { kind: 'value', key: 'unknown', label: 'Setting', value: 'notifications.quietHours', format: 'code', source: 'unknown' },
            { kind: 'value', key: 'known', label: 'Setting', value: 'notifications.quietHours', format: 'code', source: 'known' },
            { kind: 'value', key: 'plain', label: 'Mode', value: 'fast' },
          ]}
        />,
      );
      try {
        const plainFamily = drawn.get('fast')?.fontFamily;
        expect(drawn.get('notifications.quietHours')?.fontFamily).toBeDefined();
        expect(drawn.get('notifications.quietHours')?.fontFamily).not.toBe(plainFamily);
        expect(drawn.get('Quiet hours')?.fontFamily).toBe(plainFamily);
        expect(drawn.get('Quiet hours')?.fontSize).toBe(drawn.get('notifications.quietHours')?.fontSize);
      } finally {
        mounted.unmount();
      }
    },
  );
});

describe('HappierApprovalFields lists', () => {
  it('reads a list of items as one line of their names under the list key, never as numbered rows', () => {
    const Resolve: HappierApprovalFieldResolve<string> = (props) => (
      <>{props.children({ label: props.label, value: `named:${props.source}` })}</>
    );
    const mounted = mount(
      <HappierApprovalFields<string>
        testID="host"
        Resolve={Resolve}
        rows={[
          {
            kind: 'entries',
            key: 'intent',
            label: 'Customization intent',
            entries: [
              { label: 'Kind', value: 'Group create', depth: 0 },
              { label: 'Items', value: null, depth: 0 },
              { label: '1', value: 'machines', depth: 1, source: 'Machines' },
              { label: '2', value: 'services', depth: 1, source: 'Local services' },
              { label: 'Title', value: 'Release checks', depth: 0 },
            ],
          },
        ]}
      />,
    );
    try {
      expect(
        mounted.container.querySelector('[data-testid="host.row:intent"]')
          ?.textContent,
      ).toBe('Customization intentKindGroup createItemsnamed:Machines, named:Local servicesTitleRelease checks');
    } finally {
      mounted.unmount();
    }
  });

  it('says what a list of names is once, whether its own label or its row says it', () => {
    const name = (label: string, value: string, depth = 0) => ({ label, value, depth, source: value });
    const read = (label: string, entries: Extract<HappierApprovalFieldRow<string>, { kind: 'entries' }>['entries']) => {
      const mounted = mount(<HappierApprovalFields<string> testID="host" rows={[{ kind: 'entries', key: 'list', label, entries }]} />);
      const text = mounted.container.querySelector('[data-testid="host.row:list"]')?.textContent;
      mounted.unmount();
      return text;
    };
    expect(read('Mentioned people', [name('Mentioned people', 'Ada'), name('Mentioned people', 'Bo')])).toBe('Mentioned peopleAda, Bo');
    expect(read('Mentioned people', [name('Mentioned people', 'Ada')])).toBe('Mentioned peopleAda');
    expect(read('Computers', [name('1', 'Studio'), name('2', 'Laptop')])).toBe('ComputersStudio, Laptop');
    expect(read('Where', [name('Session', 'Oven'), name('Session', 'Menu'), name('Project', 'Kitchen')])).toBe('WhereSessionOven, MenuProjectKitchen');
    // A run of names reads its label through the host, as one name does.
    const Resolve: HappierApprovalFieldResolve<string> = props => <>{props.children({ label: props.label.replace(' id', ''), value: props.value })}</>;
    const named = mount(<HappierApprovalFields<string> testID="host" Resolve={Resolve} rows={[{ kind: 'entries', key: 'list', label: 'Where',
      entries: [name('Session id', 'Oven'), name('Session id', 'Menu')] }]} />);
    expect(named.container.querySelector('[data-testid="host.row:list"]')?.textContent).toBe('WhereSessionOven, Menu');
    named.unmount();
    // What says more about one name stays with it.
    expect(read('Participants', [name('Session', 'Oven'), { label: 'Answers', value: 'Always', depth: 1 }, name('Session', 'Menu')]))
      .toBe('ParticipantsSessionOvenAnswersAlwaysSessionMenu');
    expect(read('Defaults', [{ label: 'Permission', value: 'None', depth: 0 }, { label: 'Defaults', value: 'Cleared', depth: 0 }]))
      .toBe('DefaultsPermissionNoneDefaultsCleared');
    // Words that name nothing may be whole sentences: each keeps its own line.
    expect(read('Comments', [{ label: 'Comments', value: 'First', depth: 0 }, { label: 'Comments', value: 'Second', depth: 0 }])).toBe('CommentsFirstSecond');
  });
});
