import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { act, renderScreen } from '@/dev/testkit';
import { AgentInputChipPickerPanel } from './AgentInputChipPickerPanel';
import type { AgentInputChipPickerOption } from './AgentInputChipPickerTypes';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    useWindowDimensions: () => ({
      width: 390,
      height: 844,
      scale: 1,
      fontScale: 1,
    }),
  });
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key: string) => key });
});

const NO_MACHINE = 'This Session has no machine to run another Agent.';
const current: AgentInputChipPickerOption = {
  id: 'codex',
  label: 'Codex',
  detailContent: <View testID="models" />,
};
const others = (disabled: boolean): AgentInputChipPickerOption[] =>
  ['claude', 'gemini'].map((id) => ({
    id,
    label: id,
    disabled,
    sectionId: 'unavailable',
    sectionLabel: NO_MACHINE,
    detailContent: <View />,
  }));
const textsOf = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
  screen
    .findAllByType('Text' as never)
    .map((node) => [node.props.children].flat().join(''));
const panelStyle = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
  StyleSheet.flatten(
    screen.findHostByTestId('agent-input-chip-picker')?.props.style,
  );

// REREVIEW-D-1207 #5 at 390: the phone strip draws Agents as marks only, so a group every Agent of which is
// blocked says why under the strip (the desktop rail's heading, from the same section), and the sheet hugs its
// content instead of holding a fixed 640 px with the rest blank.
describe('Agent picker at phone width', () => {
  it('shows the whole description of a plain choice', async () => {
    const subtitle = 'Refuses tools that aren’t listed without asking. Some Agents still read files.';
    const screen = await renderScreen(
      <AgentInputChipPickerPanel
        title="Other tools"
        maxHeight={460}
        selectedOptionId="ask"
        onSelect={() => {}}
        onRequestClose={() => {}}
        options={[{ id: 'ask', label: 'Ask first' }, { id: 'deny', label: 'Deny', subtitle }]}
      />,
    );
    const drawn = screen
      .findAllByType('Text' as never)
      .filter((node) => [node.props.children].flat().join('') === subtitle);
    expect(drawn).not.toHaveLength(0);
    expect(drawn.map((node) => node.props.numberOfLines)).toEqual(drawn.map(() => undefined));
  });

  it('says once why the dimmed Agents cannot be chosen and hugs its content', async () => {
    const screen = await renderScreen(
      <AgentInputChipPickerPanel
        title=""
        showCloseButton={false}
        maxHeight={640}
        detailContentOwnsScroll
        selectedOptionId="codex"
        onSelect={() => {}}
        onRequestClose={() => {}}
        options={[current, ...others(true)]}
      />,
    );
    expect(
      screen.findHostByTestId('agent-input-chip-picker.top-selector'),
    ).not.toBeNull();
    expect(textsOf(screen).filter((text) => text === NO_MACHINE)).toHaveLength(
      1,
    );
    expect(panelStyle(screen)).toMatchObject({ maxHeight: 640 });
    expect(panelStyle(screen).height).toBeUndefined();
  });

  it('never shrinks while open and draws no reason while other Agents can be chosen', async () => {
    const screen = await renderScreen(
      <AgentInputChipPickerPanel
        title=""
        showCloseButton={false}
        maxHeight={640}
        detailContentOwnsScroll
        selectedOptionId="codex"
        onSelect={() => {}}
        onRequestClose={() => {}}
        options={[current, ...others(false)]}
      />,
    );
    expect(textsOf(screen).filter((text) => text === NO_MACHINE)).toHaveLength(
      0,
    );
    const layout = (height: number) =>
      act(async () => {
        screen
          .findHostByTestId('agent-input-chip-picker')
          ?.props.onLayout({
            nativeEvent: { layout: { x: 0, y: 0, width: 358, height } },
          });
      });
    // A longer Agent's models grow the sheet; narrowing a search or going back does not shrink it.
    await layout(520);
    await layout(240);
    expect(panelStyle(screen)).toMatchObject({
      minHeight: 520,
      maxHeight: 640,
    });
    expect(panelStyle(screen).height).toBeUndefined();
  });
});
