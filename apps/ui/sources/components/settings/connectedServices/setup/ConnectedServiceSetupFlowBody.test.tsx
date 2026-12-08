import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { collectRenderedTestIds, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const viewport = vi.hoisted(() => ({ width: 1440 }));
installSettingsViewCommonModuleMocks({
  storage: 'real',
  // The method control recomposes on a phone; responsive presentation reads the OS Dimensions authority.
  reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Dimensions: { get: () => ({ width: viewport.width, height: 844, scale: 1, fontScale: 1 }) },
    useWindowDimensions: () => ({ width: viewport.width, height: 844, scale: 1, fontScale: 1 }),
  }),
});

const { ConnectedServiceSetupFlowBody, ConnectedServiceSetupFlowActions, ConnectedServiceBrowserHandoff } = await import('./ConnectedServiceSetupFlowBody');
const { HappierSegmentedChoice, HappierRadioChoiceList, HappierText } = await import('@happier-dev/plugin-ui/presentation');
const { View } = await import('react-native');
const { act } = await import('react-test-renderer');

type Screen = Awaited<ReturnType<typeof renderScreen>>;
/** Lays the body out at a sheet's width and each method label at its natural width, as the platform would report them. */
async function layOut(screen: Screen, bodyWidth: number, labelWidths: Readonly<Record<string, number>>) {
  await act(async () => {
    screen.findHostByTestId('connected-service-setup:flow')!.props.onLayout({ nativeEvent: { layout: { width: bodyWidth, height: 0, x: 0, y: 0 } } });
    for (const node of screen.tree.findAllByType(HappierText)) {
      const label = node.props.children;
      if (typeof node.props.onLayout === 'function' && typeof label === 'string' && labelWidths[label] !== undefined) {
        node.props.onLayout({ nativeEvent: { layout: { width: labelWidths[label], height: 16, x: 0, y: 0 } } });
      }
    }
  });
}

function FlowMarker() {
  return <View testID="flow-marker" />;
}

afterEach(async () => {
  viewport.width = 1440;
  await standardCleanup();
});

describe('Connected service setup flow body', () => {
  it('offers two short methods as one equal segmented choice on a wide sheet', async () => {
    const screen = await renderScreen(<ConnectedServiceSetupFlowBody state="ready" activeMethodId="key" onSelectMethod={() => {}} flow={<></>}
      methods={[{ id: 'key', title: 'API key' }, { id: 'account', title: 'Google service account' }]} />);
    const choice = screen.tree.findByType(HappierSegmentedChoice);
    expect(choice.props.fill).toBe(true);
    expect(choice.props.segments.map((segment: { key: string; label: string; selected: boolean }) => [segment.key, segment.label, segment.selected]))
      .toEqual([['key', 'API key', true], ['account', 'Google service account', false]]);
    expect(screen.tree.findAllByType(HappierRadioChoiceList)).toHaveLength(0);
  });

  // JOURNEYS-A-ACCEPT-1204 fix 3 (lab "One body, three method shapes"): the shape follows what the methods say, not
  // their count. One method draws no control; methods whose difference needs a sentence, or four and more, are choice
  // rows whose chosen row holds its flow; a few bare labels are one segmented choice.
  it('draws no picker for one method and choice rows, each with its sentence, once a method needs its sentence', async () => {
    const one = await renderScreen(<ConnectedServiceSetupFlowBody state="ready" activeMethodId="token" onSelectMethod={() => {}} flow={<></>}
      methods={[{ id: 'token', title: 'API token' }]} />);
    expect(one.tree.findAllByType(HappierSegmentedChoice)).toHaveLength(0);
    expect(one.tree.findAllByType(HappierRadioChoiceList)).toHaveLength(0);
    await one.unmount();
    const onSelectMethod = vi.fn();
    const described = await renderScreen(<ConnectedServiceSetupFlowBody state="ready" activeMethodId="browser" onSelectMethod={onSelectMethod}
      flow={<FlowMarker />}
      methods={[{ id: 'browser', title: 'Sign in with ChatGPT', description: 'Opens ChatGPT in a new tab.' },
        { id: 'code', title: 'Sign in with a code', description: 'Enter a short code on another device.', descriptionNeeded: true },
        { id: 'import', title: 'Import native login' }]} />);
    expect(described.tree.findAllByType(HappierSegmentedChoice)).toHaveLength(0);
    const rows = described.tree.findByType(HappierRadioChoiceList);
    expect(rows.props.options.map((option: { id: string; description?: string }) => [option.id, option.description]))
      .toEqual([['browser', 'Opens ChatGPT in a new tab.'], ['code', 'Enter a short code on another device.'], ['import', undefined]]);
    // The chosen row holds the flow, once; the others are one press away.
    expect(collectRenderedTestIds(described.tree.toJSON()).filter((id) => id === 'flow-marker')).toHaveLength(1);
    await described.pressByTestIdAsync('connected-service-setup:method:code');
    expect(onSelectMethod).toHaveBeenCalledWith('code');
    await described.unmount();
    const four = await renderScreen(<ConnectedServiceSetupFlowBody state="ready" activeMethodId="b" onSelectMethod={() => {}} flow={<FlowMarker />}
      methods={[{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }, { id: 'd', title: 'D' }]} />);
    expect(four.tree.findAllByType(HappierRadioChoiceList)).toHaveLength(1);
  });

  // UI SYSTEM ORCH ruling 12-04 02:18Z (lab connect-cli): Claude's browser · token · import read whole in a wide sheet's
  // segments, sentences or not; R1: at a phone's width the same labels would not fit their segments, so they are rows.
  it('keeps bare labels segmented where they fit the sheet and lists them where a label would not fit its segment', async () => {
    const methods = [
      { id: 'browser', title: 'Sign in with Claude', description: 'Opens Claude in a new tab.' },
      { id: 'token', title: 'Setup token' },
      { id: 'import', title: 'Import native login', description: 'Use a saved login.' },
    ];
    const natural = { 'Sign in with Claude': 128, 'Setup token': 76, 'Import native login': 124 };
    const wide = await renderScreen(<ConnectedServiceSetupFlowBody state="ready" activeMethodId="browser" onSelectMethod={() => {}} flow={<FlowMarker />}
      methods={methods} />);
    await layOut(wide, 512, natural);
    expect(wide.tree.findAllByType(HappierSegmentedChoice)).toHaveLength(1);
    expect(wide.tree.findAllByType(HappierRadioChoiceList)).toHaveLength(0);
    await wide.unmount();
    viewport.width = 390;
    const phone = await renderScreen(<ConnectedServiceSetupFlowBody state="ready" activeMethodId="browser" onSelectMethod={() => {}} flow={<FlowMarker />}
      methods={methods} />);
    await layOut(phone, 342, natural);
    expect(phone.tree.findAllByType(HappierSegmentedChoice)).toHaveLength(0);
    const rows = phone.tree.findByType(HappierRadioChoiceList);
    expect(rows.props.options.map((option: { description?: string }) => option.description))
      .toEqual(['Opens Claude in a new tab.', undefined, 'Use a saved login.']);
  });

  // A browser or code sign-in's first step is only the footer's start action: its chosen row opens no empty space, while
  // the step stays mounted to hand the footer its primary.
  it('opens no empty detail in a chosen row whose flow is only its start action, and keeps that flow mounted', async () => {
    const screen = await renderScreen(<ConnectedServiceSetupFlowBody state="ready" activeMethodId="code" onSelectMethod={() => {}}
      flow={<FlowMarker />} flowIsStartAction
      methods={[{ id: 'browser', title: 'Sign in with ChatGPT', description: 'Opens ChatGPT.' },
        { id: 'code', title: 'Sign in with a code', description: 'Enter a code.', descriptionNeeded: true }]} />);
    const rows = screen.tree.findByType(HappierRadioChoiceList);
    expect(rows.props.options.map((option: { detail?: unknown }) => option.detail === undefined)).toEqual([true, true]);
    expect(collectRenderedTestIds(screen.tree.toJSON()).filter((id) => id === 'flow-marker')).toHaveLength(1);
  });

  // The chosen row already says how the method works: the flow inside it does not say it again.
  it('keeps a described method\'s own lead sentence out of its row, which already carries it', async () => {
    const flow = (
      <>
        <ConnectedServiceBrowserHandoff description="handoff-sentence" />
        <ConnectedServiceSetupFlowActions description="device-sentence" />
      </>
    );
    const inRow = await renderScreen(<ConnectedServiceSetupFlowBody state="ready" activeMethodId="browser" onSelectMethod={() => {}} flow={flow}
      methods={[{ id: 'browser', title: 'Sign in with ChatGPT', description: 'Opens ChatGPT.' },
        { id: 'code', title: 'Sign in with a code', description: 'Enter a code.', descriptionNeeded: true }]} />);
    expect(inRow.getTextContent()).not.toContain('handoff-sentence');
    expect(inRow.getTextContent()).not.toContain('device-sentence');
    await inRow.unmount();
    const bare = await renderScreen(<ConnectedServiceSetupFlowBody state="ready" activeMethodId="key" onSelectMethod={() => {}} flow={flow}
      methods={[{ id: 'key', title: 'Key' }]} />);
    expect(bare.getTextContent()).toContain('handoff-sentence');
    expect(bare.getTextContent()).toContain('device-sentence');
  });

  it('draws no generic Continue: a selected method without its own step yet waits quietly', async () => {
    const onSelectMethod = vi.fn();
    const screen = await renderScreen(
      <ConnectedServiceSetupFlowBody
        state="ready"
        methods={[{ id: 'oauth', title: 'Sign in with Acme' }]}
        activeMethodId="oauth"
        onSelectMethod={onSelectMethod}
      />,
    );
    expect(screen.findHostByTestId('connected-service-setup:method-continue')).toBeNull();
    expect(screen.findHostByTestId('connected-service-setup:preparing')).not.toBeNull();
    expect(onSelectMethod).not.toHaveBeenCalled();
  });

  // Providers ORCH ruling 5 (lab credentials crConnect triageWait): a sign-in and its fallback are the chosen method's flow
  // and one quiet link to the other, at every width; never a choice control stacked above another one.
  it('shows a method and its alternative as the chosen flow and one quiet link to the other, on a sheet and a phone', async () => {
    const methods = [
      { id: 'oauth', title: 'Sign in with Vercel', switchLabel: 'Sign in with Vercel instead' },
      { id: 'token', title: 'Access token', switchLabel: 'Paste a token instead' },
    ];
    for (const width of [1440, 390]) {
      viewport.width = width;
      const onSelectMethod = vi.fn();
      const screen = await renderScreen(<ConnectedServiceSetupFlowBody state="ready" activeMethodId="oauth" onSelectMethod={onSelectMethod}
        flow={<FlowMarker />} methods={methods} />);
      await layOut(screen, width === 390 ? 342 : 512, { 'Sign in with Vercel': 128, 'Access token': 90 });
      expect(screen.tree.findAllByType(HappierSegmentedChoice)).toHaveLength(0);
      expect(screen.tree.findAllByType(HappierRadioChoiceList)).toHaveLength(0);
      expect(collectRenderedTestIds(screen.tree.toJSON()).filter((id) => id === 'flow-marker')).toHaveLength(1);
      // The active method offers no control of its own; the link names the other one.
      expect(screen.findHostByTestId('connected-service-setup:method:oauth')).toBeNull();
      expect(screen.getTextContent()).toContain('Paste a token instead');
      expect(screen.getTextContent()).not.toContain('Sign in with Vercel instead');
      await screen.pressByTestIdAsync('connected-service-setup:method:token');
      expect(onSelectMethod).toHaveBeenCalledWith('token');
      await screen.unmount();
    }
    const token = await renderScreen(<ConnectedServiceSetupFlowBody state="ready" activeMethodId="token" onSelectMethod={() => {}}
      flow={<FlowMarker />} methods={methods} />);
    expect(token.getTextContent()).toContain('Sign in with Vercel instead');
    expect(token.findHostByTestId('connected-service-setup:method:oauth')).not.toBeNull();
  });

  it('keeps a running flow in place of the press once a method started', async () => {
    const screen = await renderScreen(
      <ConnectedServiceSetupFlowBody
        state="ready"
        methods={[{ id: 'manual', title: 'With a code' }]}
        activeMethodId="manual"
        onSelectMethod={vi.fn()}
        flow={<React.Fragment />}
      />,
    );
    expect(screen.findHostByTestId('connected-service-setup:method-continue')).toBeNull();
  });
});
