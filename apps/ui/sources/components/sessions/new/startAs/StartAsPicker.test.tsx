import * as React from 'react';
import { act } from 'react-test-renderer';
import { TextInput } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { createPhoneSheetPushStack, PhoneSheetPushContext } from '@/components/ui/popover/phoneSheetPush';
import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';

import { buildSessionStartFacts } from './sessionStartFacts';
import { StartAsFacts } from './StartAsDetails';
import { StartAsPicker, type StartAsPickerProps } from './StartAsPicker';
import type { StartAsRow, StartAsSection } from './startAsPickerTypes';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

function row(
  kind: StartAsRow['kind'],
  id: string,
  title: string,
  extra: Partial<StartAsRow> = {},
): StartAsRow {
  return {
    kind,
    id,
    title,
    summary: `${title} summary`,
    mark: null,
    details: { sections: [] },
    ...extra,
  };
}

const code = row('preset', 'code', 'Code', { tag: 'Default' });
const work = row('preset', 'work', 'Work');
const releasePreset = row('preset', 'release', 'Release preset');
const reviewer = row('role', 'reviewer', 'Reviewer', {
  summary: 'Reviews a change for bugs',
});
const releaseCrew = row('crew', 'release', 'Release crew', {
  searchText: 'Orchestrator Planner Builder',
});
const designQa = row('crew', 'design-qa', 'Design QA', {
  unavailable: { reason: 'Not shared with you anymore' },
});

function sections(crews: StartAsSection['source']): StartAsSection[] {
  return [
    {
      id: 'presets',
      title: 'Presets',
      description: 'How a session starts',
      source: { status: 'ready', rows: [code, work, releasePreset] },
    },
    {
      id: 'roles',
      title: 'Roles',
      source: { status: 'ready', rows: [reviewer] },
    },
    { id: 'crews', title: 'Crews', source: crews },
  ];
}

function props(
  overrides: Partial<StartAsPickerProps> = {},
): StartAsPickerProps {
  return {
    sections: sections({ status: 'ready', rows: [releaseCrew, designQa] }),
    recent: [
      { kind: 'preset', id: 'code' },
      { kind: 'crew', id: 'release' },
    ],
    selected: { kind: 'preset', id: 'code' },
    composerFacts: [{ id: 'machine', label: 'Machine', value: 'studio-mac' }],
    onChoose: vi.fn(),
    onEditAll: vi.fn(),
    maxHeight: 640,
    onRequestClose: vi.fn(),
    ...overrides,
  };
}

function pressRow(
  screen: Awaited<ReturnType<typeof renderScreen>>,
  testID: string,
) {
  const node = screen.tree.findAll(
    (candidate) =>
      candidate.props?.testID === testID &&
      typeof candidate.props.onPress === 'function',
  )[0];
  if (!node) throw new Error(`no pressable ${testID}`);
  return act(async () => node.props.onPress());
}

function sectionRowIds(
  screen: Awaited<ReturnType<typeof renderScreen>>,
): string[] {
  const ids = screen.tree
    .findAll(
      (node) =>
        typeof node.props?.testID === 'string' &&
        /^start-as-row:[a-z]+:[a-z-]+$/.test(node.props.testID),
    )
    .map((node) => node.props.testID as string);
  return [...new Set(ids)];
}

// One list of what a new session starts as: Recent first, then each owner's rows, with the chosen row's details.
describe('StartAsPicker', () => {
  it('says where each value of the chosen Preset comes from, a hand choice included, and leaves other rows as they are', async () => {
    const setsFact = (value: string) => ({ sections: [], startsWith: [{ id: 'permission', label: 'Permission', value }] });
    const review = row('preset', 'review', 'Review', { details: setsFact('Read only') });
    const release = row('preset', 'release', 'Release preset', { details: setsFact('Plan') });
    const screen = await renderScreen(<StartAsPicker {...props({
      presentation: 'sheet',
      sections: [{ id: 'presets', title: 'Presets', source: { status: 'ready', rows: [review, release] } }],
      recent: [],
      selected: { kind: 'preset', id: 'review' },
      startFacts: buildSessionStartFacts({ agent: 'Codex', permission: 'Full access', machine: 'studio-mac' },
        { profileId: 'review', target: 'preset', permission: 'composer', placement: 'project' }, 'Review'),
    })} />);
    await pressRow(screen, 'start-as-row:preset:review:details');
    const start = screen.findByTestId('start-as-details.start');
    expect(start ? screen.getTextContent(start) : '').toMatch(
      /Codex[\s\S]*From Review[\s\S]*Full access[\s\S]*Your choice[\s\S]*studio-mac[\s\S]*From the project/);
    // A Team's key pays, and it came with the model.
    const line = (facts: ReturnType<typeof buildSessionStartFacts>) => facts.map(({ label, value, source }) => [label, value, source]);
    expect(line(buildSessionStartFacts({}, { target: 'preset', model: 'composer' }, 'Review', { value: 'Harbor · Studio key', paidBy: true, withModel: true })))
      .toEqual([[t('session.collaboration.discussion.controls.startPaidBy'), 'Harbor · Studio key', t('newSession.startAs.source.yours')]]);
    expect(line(buildSessionStartFacts({}, { target: 'preset', model: 'composer' }, 'Review', { value: 'Work', source: 'account' })))
      .toEqual([[t('connectedServices.authChip.popoverTitle'), 'Work', t('newSession.startAs.source.yourDefault')]]);
    // The Preset's own "Read only" doesn't apply here any more.
    expect(screen.getTextContent()).not.toContain('Read only');
    await screen.unmount();

    const other = await renderScreen(<StartAsPicker {...props({
      presentation: 'sheet',
      sections: [{ id: 'presets', title: 'Presets', source: { status: 'ready', rows: [review, release] } }],
      recent: [],
      selected: { kind: 'preset', id: 'review' },
      startFacts: [{ id: 'permission', label: 'Permission', value: 'Full access', source: 'Your choice' }],
    })} />);
    await pressRow(other, 'start-as-row:preset:release:details');
    const otherDetails = other.getTextContent(other.findByTestId('start-as-details:preset:release')!);
    // One you only look at is one list too: its own values, then what the composer adds.
    expect(otherDetails).toMatch(new RegExp(`${t('newSession.startAs.startsWith')}[\\s\\S]*Plan[\\s\\S]*studio-mac`));
    expect(otherDetails).not.toContain(t('newSession.startAs.fromComposer'));
    expect(otherDetails).not.toContain('Your choice');
    await other.unmount();
  });

  it('says only the value of a hand choice under "From your composer", and keeps a source with a name', async () => {
    const plain = { ...work, details: { sections: [] } };
    const screen = await renderScreen(<StartAsPicker {...props({
      presentation: 'sheet',
      sections: [{ id: 'presets', title: 'Presets', source: { status: 'ready', rows: [plain] } }],
      recent: [],
      selected: { kind: 'preset', id: 'work' },
      startFacts: buildSessionStartFacts({ agent: 'Codex', permission: 'Full access' }, { target: 'project', permission: 'composer' }, null),
    })} />);
    const facts = screen.getTextContent(screen.findByTestId('start-as-chosen.facts')!);
    expect(screen.getTextContent()).toContain(t('newSession.startAs.fromComposer'));
    expect(facts).toMatch(/Codex[\s\S]*From the project[\s\S]*Full access/);
    expect(facts).not.toContain(t('newSession.startAs.source.yours'));
    await screen.unmount();
  });

  it('runs the personal-account recovery without replacing the selected Preset', async () => {
    const useOwnAccount = vi.fn();
    const p = props({ useOwnAccount });
    const screen = await renderScreen(<StartAsPicker {...p} />);
    expect(screen.tree.findAll(node => node.props?.testID === 'start-as-use-own-account').length).toBeGreaterThan(0);
    await pressRow(screen, 'start-as-use-own-account');
    expect(useOwnAccount).toHaveBeenCalledTimes(1);
    expect(p.onChoose).not.toHaveBeenCalled();
    expect(p.onRequestClose).toHaveBeenCalledTimes(1);
  });

  it('lifts recent choices out of their own sections and chooses a row once', async () => {
    const p = props();
    const screen = await renderScreen(<StartAsPicker {...p} />);
    const text = screen.getTextContent();
    expect(text).toContain('Presets How a session starts');
    // Code and Release crew lead under Recent and are not listed a second time in Presets or Crews.
    expect(sectionRowIds(screen)).toEqual([
      'start-as-row:preset:code',
      'start-as-row:crew:release',
      'start-as-row:preset:work',
      'start-as-row:preset:release',
      'start-as-row:role:reviewer',
      'start-as-row:crew:design-qa',
    ]);

    await pressRow(screen, 'start-as-row:role:reviewer');
    expect(p.onChoose).toHaveBeenCalledWith(reviewer);
    expect(p.onRequestClose).toHaveBeenCalledTimes(1);
  });

  it.each([releaseCrew, releasePreset])('chooses the $kind when a Crew and a Preset share an id', async (choice) => {
    const p = props();
    const screen = await renderScreen(<StartAsPicker {...p} />);
    await pressRow(screen, `start-as-row:${choice.kind}:${choice.id}`);
    expect(p.onChoose).toHaveBeenCalledExactlyOnceWith(choice);
  });

  it('never chooses a row that says why it is unavailable', async () => {
    const p = props();
    const screen = await renderScreen(<StartAsPicker {...p} />);
    expect(screen.getTextContent()).toContain('Not shared with you anymore');
    const node = screen.tree.findAll(
      (candidate) =>
        candidate.props?.testID === 'start-as-row:crew:design-qa' &&
        typeof candidate.props.onPress === 'function',
    )[0];
    if (node && node.props.disabled !== true)
      await act(async () => node.props.onPress());
    expect(p.onChoose).not.toHaveBeenCalled();
  });

  it('keeps the other sources usable while one fails, and its Retry asks that source again', async () => {
    const retry = vi.fn();
    const screen = await renderScreen(
      <StartAsPicker
        {...props({
          sections: sections({
            status: 'failed',
            message: 'Crews couldn’t load.',
            retry,
          }),
          recent: [],
        })}
      />,
    );
    // Said on the first frame: the source already knows it failed.
    const text = screen.getTextContent();
    expect(text).toContain('Crews couldn’t load.');
    expect(text).toContain('Work');
    expect(text).toContain('Reviewer');
    const retryLink =
      screen.tree.findAll(
        (node) =>
          typeof node.props?.onPress === 'function' &&
          JSON.stringify(node.props.accessibilityLabel ?? '').includes('Retry'),
      )[0] ??
      screen.tree.findAll(
        (node) =>
          typeof node.props?.onPress === 'function' &&
          typeof node.props?.testID === 'string' &&
          node.props.testID.includes('retry'),
      )[0];
    expect(retryLink).toBeDefined();
    await act(async () => retryLink!.props.onPress());
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('costs no commit for a loading source beyond the list’s own mount, and one when its rows arrive', async () => {
    let commits = 0;
    const draw = (crews: StartAsSection['source']) => (
      <React.Profiler id="start-as" onRender={() => { commits += 1; }}>
        <StartAsPicker {...props({ sections: sections(crews), recent: [] })} />
      </React.Profiler>
    );
    const settle = () => act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    const ready = await renderScreen(draw({ status: 'ready', rows: [releaseCrew] }));
    await settle();
    const readyMount = commits;
    await ready.unmount();

    commits = 0;
    const screen = await renderScreen(draw({ status: 'loading' }));
    await settle();
    const loadingMount = commits;
    expect(screen.getTextContent()).not.toContain('Release crew');
    commits = 0;
    await screen.update(draw({ status: 'ready', rows: [releaseCrew] }));
    await settle();
    expect(screen.getTextContent()).toContain('Release crew');
    // Before: 3 commits to draw the loading section (the list's mount plus two resolver state changes) and 2 to settle it.
    expect([loadingMount - readyMount, commits]).toEqual([0, 1]);
  });

  it('updates the visible detail facts without rebuilding the picker rows', async () => {
    const p = props();
    const screen = await renderScreen(<StartAsPicker {...p} />);
    const list = () => screen.findByTestId('start-as-list');
    const root = () => screen.tree.findAll(node => node.props?.testID === 'start-as-list' && node.props.rootStep)[0]?.props.rootStep;
    await act(async () => {
      list()?.props.onLayout?.({ nativeEvent: { layout: { width: 900, height: 600, x: 0, y: 0 } } });
    });
    const first = root();
    expect(first).toBeDefined();
    expect(screen.getTextContent()).toContain('studio-mac');

    await screen.update(<StartAsPicker {...p} composerFacts={[{ id: 'machine', label: 'Machine', value: 'linux-builder' }]} />);
    expect(screen.getTextContent()).toContain('linux-builder');
    expect(screen.getTextContent()).not.toContain('studio-mac');
    expect(root()).toBe(first);
    await screen.unmount();
  });

  it('on a phone sheet ends the list with what the chosen row starts with, and who is in a chosen Crew under its row', async () => {
    const crew = { ...releaseCrew, details: { sections: [{ id: 'who', title: 'Who’s in it', content: <StartAsFacts facts={[{ id: 'lead', label: 'Lead', value: 'Orchestrator' }]} /> }] } };
    const own = { ...work, details: { sections: [], startsWith: [{ id: 'permission', label: 'Permission', value: 'Plan' }] } };
    const p = props({
      presentation: 'sheet', recent: [], selected: { kind: 'crew', id: 'release' },
      sections: [{ id: 'presets', title: 'Presets', source: { status: 'ready', rows: [own] } },
        { id: 'crews', title: 'Crews', source: { status: 'ready', rows: [crew] } }],
      startFacts: [{ id: 'permission', label: 'Permission', value: 'Full access', source: 'From the project' }],
    });
    const screen = await renderScreen(<StartAsPicker {...p} />);
    const text = screen.getTextContent();
    expect(text.indexOf('Orchestrator')).toBeGreaterThan(text.indexOf('Release crew'));
    expect(text.indexOf(t('newSession.startAs.fromComposer'))).toBeGreaterThan(text.indexOf('Orchestrator'));
    expect(screen.getTextContent(screen.findByTestId('start-as-chosen.facts')!)).toMatch(/Full access[\s\S]*From the project/);

    // A Preset of your own names what it starts with; nobody is listed under a Crew that isn't chosen.
    await screen.update(<StartAsPicker {...p} selected={{ kind: 'preset', id: 'work' }} />);
    expect(screen.getTextContent()).toContain(t('newSession.startAs.startsWith'));
    expect(screen.getTextContent()).not.toContain('Orchestrator');

    // A search shows its matches alone.
    await act(async () => { screen.findAllByType(TextInput)[0]!.props.onChangeText('crew'); });
    await vi.waitFor(() => expect(screen.findByTestId('start-as-chosen.facts')).toBeNull());
    await screen.unmount();
  });

  it('on a phone sheet opens a row’s details as a step and uses it from there', async () => {
    const p = props({ presentation: 'sheet' });
    const screen = await renderScreen(<StartAsPicker {...p} />);
    await pressRow(screen, 'start-as-row:crew:release:details');
    expect(screen.findByTestId('start-as-details:crew:release')).not.toBeNull();
    expect(p.onChoose).not.toHaveBeenCalled();
    await pressRow(screen, 'start-as-details.use');
    expect(p.onChoose).toHaveBeenCalledWith(releaseCrew);
  });

  it('names a pushed row once: the sheet’s band has the title, the body starts with what it does', async () => {
    const stack = createPhoneSheetPushStack();
    const described = row('crew', 'release', 'Release crew', { details: { description: 'Ships a version', sections: [] } });
    const screen = await renderScreen(
      <PhoneSheetPushContext.Provider value={stack}>
        <StartAsPicker {...props({ presentation: 'sheet', recent: [], sections: sections({ status: 'ready', rows: [described] }) })} />
      </PhoneSheetPushContext.Provider>,
    );
    await pressRow(screen, 'start-as-row:crew:release:details');
    const [entry] = stack.getEntries();
    expect(entry?.title).toBe('Release crew');
    const body = await renderScreen(<>{entry?.render({} as Parameters<NonNullable<typeof entry>['render']>[0])}</>);
    expect(body.getTextContent()).toContain('Ships a version');
    expect(body.getTextContent()).not.toContain('Release crew');
    await body.unmount();
    await screen.unmount();
  });

  it('leads with the Project’s own rows and lists each of them once, even a recent one', async () => {
    const screen = await renderScreen(
      <StartAsPicker
        {...props({
          sections: [
            {
              id: 'project',
              title: 'acme/web',
              leads: true,
              source: {
                status: 'ready',
                rows: [{ ...work, tag: 'Project default' }, { ...releaseCrew, tag: 'Project crew' }],
              },
            },
            ...sections({ status: 'ready', rows: [releaseCrew, designQa] }),
          ],
        })}
      />,
    );
    expect(sectionRowIds(screen)).toEqual([
      'start-as-row:preset:work',
      'start-as-row:crew:release',
      'start-as-row:preset:code',
      'start-as-row:preset:release',
      'start-as-row:role:reviewer',
      'start-as-row:crew:design-qa',
    ]);
    expect(screen.getTextContent()).toContain('Project default');
  });

  it('stays open for a choice that brings its own option, and closes when it is chosen again', async () => {
    const openRow = { ...releaseCrew, keepsOpen: true };
    const p = props({ sections: sections({ status: 'ready', rows: [openRow] }) });
    const screen = await renderScreen(<StartAsPicker {...p} />);
    await pressRow(screen, 'start-as-row:crew:release');
    expect(p.onChoose).toHaveBeenCalledWith(openRow);
    expect(p.onRequestClose).not.toHaveBeenCalled();

    await screen.update(<StartAsPicker {...p} selected={{ kind: 'crew', id: 'release' }} />);
    await pressRow(screen, 'start-as-row:crew:release');
    expect(p.onRequestClose).toHaveBeenCalledTimes(1);
  });
});
