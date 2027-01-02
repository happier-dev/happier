import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen } from '@/dev/testkit';
import { lightTheme } from '@/theme';

import { ModalCardFooterActions } from './ModalCardFooterActions';
import { SheetDismissProvider } from './sheetDragDismiss';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

describe('ModalCardFooterActions', () => {
  it('keeps the note and continues it with the quiet way out on one line when both are given (f-e5 reopen)', async () => {
    const startOver = vi.fn();
    const screen = await renderScreen(
      <ModalCardFooterActions note="Kept from before you closed" noteTestID="note"
        noteAction={{ label: 'Start over', onPress: startOver, testID: 'start-over' }} />,
    );
    const text = screen.getTextContent();
    expect(text).toContain('Kept from before you closed');
    expect(text).toContain(' · ');
    expect(text.indexOf('Kept from before you closed')).toBeLessThan(text.indexOf('Start over'));
    await screen.pressByTestIdAsync('start-over');
    expect(startOver).toHaveBeenCalledOnce();
  });

  it('shows the way out alone when there is no note', async () => {
    const screen = await renderScreen(
      <ModalCardFooterActions noteAction={{ label: 'Or ask an agent to set it up', onPress: () => {}, testID: 'ask' }} />,
    );
    expect(screen.getTextContent()).toContain('Or ask an agent to set it up');
    expect(screen.getTextContent()).not.toContain(' · ');
  });
  it('draws Back as the lab\'s ghost button: padded like its sibling, in the secondary ink, no fill (deploy-flow-final)', async () => {
    const screen = await renderScreen(
      <ModalCardFooterActions cancel={{ onPress: () => {}, title: 'Back', testID: 'back' }} />,
    );
    const label = screen.findByTestId('back')!.findAll(node => String(node.type) === 'Text' && node.props.children === 'Back')[0]!;
    expect(flattenTestStyle(label.props.style).color).toBe(lightTheme.colors.text.secondary);
    let node = label.parent;
    while (node && flattenTestStyle(node.props.style).borderRadius !== 9999) node = node.parent;
    expect(flattenTestStyle(node!.props.style).paddingHorizontal ?? 0).toBeGreaterThan(0);
  });
  it('keeps a phone sheet\'s one-line note, centred on its own line above the full-width primary (deploy-flow-final f-*-390)', async () => {
    const screen = await renderScreen(
      <SheetDismissProvider isBottomSheet onDismiss={() => {}}>
        <ModalCardFooterActions note="Deploys main on vps-1 · free" noteTestID="note" />
      </SheetDismissProvider>,
    );
    expect(screen.getTextContent()).toContain('Deploys main on vps-1 · free');
    const note = screen.findByTestId('note')!;
    expect(flattenTestStyle(note.props.style).textAlign).toBe('center');
  });
  // UI-FIDELITY-1212: a phone card that is not a sheet cut its note beside the actions ("You approve i…"); the note
  // takes its own line above them there too, whole.
  it('gives a phone card\'s note its own line above the actions rather than cutting it beside them', async () => {
    const { Dimensions } = await import('react-native');
    const window = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 2, fontScale: 1 });
    try {
      const screen = await renderScreen(
        <ModalCardFooterActions note="Machine setup asks first. You approve it before it runs." noteTestID="note"
          cancel={{ onPress: () => {}, testID: 'cancel' }} />,
      );
      let node = screen.findByTestId('note')!.parent;
      while (node && !node.findAll(child => child.props?.testID === 'cancel').length) node = node.parent;
      expect(flattenTestStyle(node!.props.style).flexDirection ?? 'column').not.toBe('row');
      await screen.unmount();
    } finally {
      window.mockRestore();
    }
  });
  // JOURNEYS-PARTS5-ACCEPT-1204 A1: a phone sheet drops Cancel (the head's X closes) but never the footer's lead (the
  // Connect trust line, a Review start's Machine chip): it stands centred on its own line above the primary.
  it('keeps a phone sheet\'s lead centred on its own line above the actions, and leaves Cancel to the head', async () => {
    const { View } = await import('react-native');
    const screen = await renderScreen(
      <SheetDismissProvider isBottomSheet onDismiss={() => {}}>
        <ModalCardFooterActions lead={<View testID="lead" />} cancel={{ onPress: () => {}, testID: 'cancel' }}>
          <View testID="primary" />
        </ModalCardFooterActions>
      </SheetDismissProvider>,
    );
    const lead = screen.findByTestId('lead');
    expect(lead).not.toBeNull();
    expect(screen.findByTestId('primary')).not.toBeNull();
    expect(screen.findByTestId('cancel')).toBeNull();
    let line = lead!.parent;
    while (line && flattenTestStyle(line.props.style).alignSelf !== 'center') line = line.parent;
    expect(line).not.toBeNull();
  });

  // JOURNEYS-A-ACCEPT-4-1204 R2: a real account name makes the primary wide; the lead is never cut to fit beside it.
  it('moves a wide footer\'s lead to its own full-width line above the actions when it cannot fit beside them, whole', async () => {
    const { View } = await import('react-native');
    const { Text } = await import('@/components/ui/text/Text');
    const { act } = await import('react');
    const screen = await renderScreen(
      <ModalCardFooterActions lead={<Text testID="lead">Only your machines use it.</Text>} cancel={{ onPress: () => {}, testID: 'cancel' }}>
        <View testID="primary-use-leeroybrun-gmailcom-s-projects" />
      </ModalCardFooterActions>,
    );
    const layout = async (testID: string, width: number) => {
      await act(async () => { screen.findHostByTestId(testID)!.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width, height: 18 } } }); });
    };
    const ownLine = () => screen.findByTestId('modal-card-footer:lead-line');
    // Room beside Cancel and the long primary (w274) is narrower than the note at its natural width (w168).
    await layout('modal-card-footer:lead-natural', 168);
    await layout('modal-card-footer:lead-room', 110);
    expect(ownLine()).not.toBeNull();
    expect(ownLine()!.findAll((node) => node.props?.testID === 'lead').length).toBeGreaterThan(0);
    expect(screen.getTextContent()).toContain('Only your machines use it.');
    expect(screen.findByTestId('cancel')).not.toBeNull();
    // Wider again: the note returns beside the actions.
    await layout('modal-card-footer:lead-room', 240);
    expect(ownLine()).toBeNull();
    expect(screen.findByTestId('lead')).not.toBeNull();
  });
  it('keeps a compact control in the actions\' row of a wide footer however long its name is', async () => {
    const { Text, View } = await import('react-native');
    const screen = await renderScreen(
      <ModalCardFooterActions leadBeside lead={<Text testID="machine">a-very-long-computer-name-nl1</Text>}>
        <View testID="save" />
        <View testID="primary" />
      </ModalCardFooterActions>,
      { createNodeMock: element => ({
        // Browser element geometry is the platform boundary: the name is wider than the room beside the actions.
        getBoundingClientRect: () => ({ width: element.props.testID === 'modal-card-footer:lead-room' ? 110
          : element.props.testID === 'modal-card-footer:lead-natural' ? 300 : 0 }),
      }) },
    );
    expect(screen.findByTestId('machine')).not.toBeNull();
    expect(screen.findByTestId('modal-card-footer:lead-line')).toBeNull();
    await screen.unmount();
  });
  it('moves a failure that cannot fit beside the actions to its own line above them', async () => {
    const { View } = await import('react-native');
    const screen = await renderScreen(
      <ModalCardFooterActions status="The change may have been applied." statusTone="danger" statusTestID="problem">
        <View testID="primary" />
      </ModalCardFooterActions>,
      { createNodeMock: element => ({
        // Browser element geometry is the platform boundary.
        getBoundingClientRect: () => ({ width: element.props.testID === 'modal-card-footer:lead-room' ? 110
          : element.props.testID === 'modal-card-footer:lead-natural' ? 600 : 0 }),
      }) },
    );
    const ownLine = screen.findByTestId('modal-card-footer:lead-line');
    expect(ownLine).not.toBeNull();
    expect(ownLine!.findAll((node) => node.props?.testID === 'problem').length).toBeGreaterThan(0);
    await screen.unmount();
  });
  it('settles an overflowing web lead before asynchronous layout events arrive', async () => {
    const { Text, View } = await import('react-native');
    const screen = await renderScreen(
      <ModalCardFooterActions lead={<Text>Only your machines use it.</Text>}>
        <View testID="primary" />
      </ModalCardFooterActions>,
      { createNodeMock: element => {
        // Browser element geometry is the platform boundary; no onLayout event has arrived yet.
        const width = element.props.testID === 'modal-card-footer:lead-room' ? 110
          : element.props.testID === 'modal-card-footer:lead-natural' ? 168 : 0;
        return { getBoundingClientRect: () => ({ width }) };
      } },
    );
    expect(screen.findByTestId('modal-card-footer:lead-line')).not.toBeNull();
    await screen.unmount();
  });

  // UISYS-SHEET-MATERIAL-1206 (FINAL-ACCEPT-B S4): the footer owns its actions' height. A sheet's outlined secondary and
  // its primary stand at the one control height (deploy-flow-final `.btn`, 32) even when the sheet asks for `small`
  // (28); a phone sheet keeps its 44.
  it('stands every footer action at the footer height, whatever size a sheet asks for', async () => {
    const { HAPPIER_PAGE_METRICS } = await import('@happier-dev/plugin-ui/presentation');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const pill = (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) => {
      const found = screen.findByTestId(testID)!.findAll(node => flattenTestStyle(node.props?.style).minHeight !== undefined);
      return flattenTestStyle(found[0]!.props.style);
    };
    const footer = <ModalCardFooterActions>
      <RoundButton testID="secondary" size="small" display="secondary" title="Open environment" onPress={() => {}} />
      <RoundButton testID="primary" size="small" title="Done" onPress={() => {}} />
    </ModalCardFooterActions>;
    const wide = await renderScreen(footer);
    expect(wide.getTextContent()).toContain('Open environment');
    expect(pill(wide, 'secondary').minHeight).toBe(HAPPIER_PAGE_METRICS.controlHeightPx);
    expect(pill(wide, 'primary').minHeight).toBe(HAPPIER_PAGE_METRICS.controlHeightPx);
    expect(pill(wide, 'secondary').borderColor).not.toBe('transparent');
    expect(pill(wide, 'primary').borderColor).toBe('transparent');
    await wide.unmount();
    const { RoundButtonSizeScope } = await import('@/components/ui/buttons/RoundButton');
    const phone = await renderScreen(<SheetDismissProvider isBottomSheet onDismiss={() => {}}>
      <RoundButtonSizeScope size="sheet">{footer}</RoundButtonSizeScope>
    </SheetDismissProvider>);
    expect(pill(phone, 'secondary').minHeight).toBe(44);
    expect(pill(phone, 'primary').minHeight).toBe(44);
    await phone.unmount();
  });

  // UISYS-FOOTER-FRAGMENT-1211: the footer counts and orders actions per action. A consumer that groups two in a Fragment
  // (Connect review: Back + Connect) gets the same footer as one that supplies them separately: on a phone sheet the pair
  // stacks with the primary on top, instead of the Fragment counting as one action and leaving Back above Connect.
  it('treats actions grouped in a Fragment as individual actions, ordering a phone pair primary first', async () => {
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const back = <RoundButton key="back" display="secondary" title="Back" onPress={() => {}} />;
    const connect = <RoundButton key="connect" title="Connect" onPress={() => {}} />;
    const order = async (children: React.ReactNode) => {
      const screen = await renderScreen(<SheetDismissProvider isBottomSheet onDismiss={() => {}}>
        <ModalCardFooterActions>{children}</ModalCardFooterActions>
      </SheetDismissProvider>);
      const text = screen.getTextContent();
      await screen.unmount();
      return [text.indexOf('Connect'), text.indexOf('Back')];
    };
    const [connectAt, backAt] = await order(<>{back}{connect}</>);
    expect(connectAt).toBeGreaterThanOrEqual(0);
    expect(connectAt).toBeLessThan(backAt);
    expect(await order(<>{null}<>{back}{false}</>{connect}</>)).toEqual([connectAt, backAt]);
    expect(await order([back, connect])).toEqual([connectAt, backAt]);
  });

  it('settles the lead before paint when the loaded account widens the primary', async () => {
    const { Text, View } = await import('react-native');
    const { act } = await import('react');
    let room = 240;
    const footer = (loaded: boolean) => <ModalCardFooterActions lead={<Text>Only your machines use it.</Text>}>
      <View testID={loaded ? 'primary-use-long-account-name' : 'primary-loading'} />
    </ModalCardFooterActions>;
    const screen = await renderScreen(footer(false), { createNodeMock: element => ({
      // The DOM changes with the button; its asynchronous onLayout has not arrived.
      getBoundingClientRect: () => ({ width: element.props.testID === 'modal-card-footer:lead-room' ? room : 168 }),
    }) });
    expect(screen.findByTestId('modal-card-footer:lead-line')).toBeNull();
    room = 110;
    await act(async () => { screen.update(footer(true)); });
    expect(screen.findByTestId('modal-card-footer:lead-line')).not.toBeNull();
    await screen.unmount();
  });
  it('puts a short lead back beside the actions once the failure that needed its own line is gone', async () => {
    const { Text, View } = await import('react-native');
    const { act } = await import('react');
    let failed = true;
    const footer = () => <ModalCardFooterActions {...(failed ? { status: 'The change may have been applied. Try again.', statusTone: 'danger' as const }
      : { lead: <Text testID="lead">Only you get it</Text> })}>
      <View testID="primary" />
    </ModalCardFooterActions>;
    const screen = await renderScreen(footer(), { createNodeMock: element => ({
      // Browser element geometry is the platform boundary.
      getBoundingClientRect: () => ({ width: element.props.testID === 'modal-card-footer:lead-room' ? 300 : failed ? 600 : 110 }),
    }) });
    expect(screen.findByTestId('modal-card-footer:lead-line')).not.toBeNull();
    failed = false;
    await act(async () => { screen.update(footer()); });
    expect(screen.findByTestId('modal-card-footer:lead-line')).toBeNull();
    expect(screen.findByTestId('lead')).not.toBeNull();
    await screen.unmount();
  });
});
