import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

// Load the real row graph during collection, outside the interaction deadline.
await import('./Item');

afterEach(() => {
  standardCleanup();
  vi.resetModules();
});

type Screen = Awaited<ReturnType<typeof renderScreen>>;

/**
 * The row and its operation, both measured (layout is the platform boundary here): the row is the
 * measured view that holds the operation; the operation's own measured wrapper reports its width.
 */
function measuredRow(
  screen: Screen,
  act: (callback: () => Promise<void>) => Promise<void>,
) {
  const measured = () =>
    screen.findAll(
      (node) =>
        typeof node.type === 'string' &&
        typeof node.props?.onLayout === 'function' &&
        node.findAll((child) => child.props?.testID === 'operation').length > 0,
    );
  const styleOf = (node: { props: { style?: unknown } }) =>
    [node.props.style].flat(Infinity).filter(Boolean) as Array<
      Record<string, unknown>
    >;
  // The outermost measured host is the row; the innermost wraps the operation alone.
  const row = () => measured()[0]!;
  const operation = () => measured()[measured().length - 1]!;
  const direction = () =>
    styleOf(row()).reduce<unknown>(
      (current, entry) => entry.flexDirection ?? current,
      undefined,
    );
  const layout = async (
    widths: Readonly<{ row: number; operation: number }>,
  ) => {
    await act(async () => {
      row().props.onLayout({
        nativeEvent: { layout: { width: widths.row, height: 52, x: 0, y: 0 } },
      });
    });
    await act(async () => {
      if (operation() !== row())
        operation().props.onLayout({
          nativeEvent: {
            layout: { width: widths.operation, height: 32, x: 0, y: 0 },
          },
        });
    });
  };
  return { direction, layout };
}

async function renderOperationRow(accessoryLayout?: 'adaptive') {
  const { Item } = await import('./Item');
  const { ListPresentationProvider } = await import('./listPresentation');
  return renderScreen(
    <ListPresentationProvider value="page">
      <Item
        title="Where"
        subtitle="~/code/happier"
        rightElement={React.createElement('Operation', { testID: 'operation' })}
        rightElementOutsidePressable
        accessoryLayout={accessoryLayout}
      />
    </ListPresentationProvider>,
  );
}

describe('Item page operation placement', () => {
  it('keeps trailing facts (a picker row\'s check) on their line in a narrow row until they outgrow their share', async () => {
    const { act } = await import('react-test-renderer');
    const { Item } = await import('./Item');
    const { ListPresentationProvider } = await import('./listPresentation');
    const screen = await renderScreen(
      <ListPresentationProvider value="page">
        <Item title="Use CLI settings" subtitle="The model your CLI is set to"
          rightElement={React.createElement('Operation', { testID: 'operation' })}
          accessoryMaxWidth="row" accessoryLayout="adaptive" />
      </ListPresentationProvider>,
    );
    const { direction, layout } = measuredRow(screen, act);
    // A lone selected check on a phone row stays where it is.
    await layout({ row: 358, operation: 24 });
    expect(direction()).not.toBe('column');
    // Readiness, agent glyphs and a star wider than half the row move beneath the name.
    await layout({ row: 358, operation: 220 });
    expect(direction()).toBe('column');
  });

  it('keeps a short operation beside its label in a narrow row (a dialog pane, a phone)', async () => {
    const { act } = await import('react-test-renderer');
    const { direction, layout } = measuredRow(await renderOperationRow(), act);

    // "Change" in a 400pt dialog pane: the label keeps well over its column.
    await layout({ row: 400, operation: 84 });
    expect(direction()).not.toBe('column');
  });

  it('moves an operation beneath its label once it would squeeze the label below its column', async () => {
    const { act } = await import('react-test-renderer');
    const { direction, layout } = measuredRow(await renderOperationRow(), act);

    await layout({ row: 358, operation: 180 });
    expect(direction()).toBe('column');
  });

  it('still moves a wide control (a segmented choice, a field select) beneath its label in a narrow row', async () => {
    const { act } = await import('react-test-renderer');
    const { direction, layout } = measuredRow(
      await renderOperationRow('adaptive'),
      act,
    );

    await layout({ row: 400, operation: 84 });
    expect(direction()).toBe('column');
  });

  it('keeps a field select beside its label in a pane column where a label and an inline field both fit', async () => {
    const { act } = await import('react-test-renderer');
    const { direction, layout } = measuredRow(
      await renderOperationRow('adaptive'),
      act,
    );

    // A 500px pane column holds the label column, the gap, an inline field (240) and both row insets,
    // so the select stays trailing, as on a desktop page.
    await layout({ row: 500, operation: 240 });
    expect(direction()).not.toBe('column');
    // Four pixels short of that, and on every phone sheet, it moves beneath rather than overflow the inset.
    await layout({ row: 480, operation: 240 });
    expect(direction()).toBe('column');
    await layout({ row: 398, operation: 132 });
    expect(direction()).toBe('column');
  });
    it('lets a field that measured inline keep its width beside the label instead of overflowing the trailing inset', async () => {
        const { act } = await import('react-test-renderer');
        const { Item } = await import('./Item');
        const { ListPresentationProvider } = await import('./listPresentation');
        const screen = await renderScreen(
            <ListPresentationProvider value="page">
                <Item
                    title="Folder"
                    rightElement={React.createElement('Operation', { testID: 'operation' })}
                    accessoryLayout="adaptive"
                    showChevron={false}
                />
            </ListPresentationProvider>,
        );
        const { direction, layout } = measuredRow(screen, act);
        // A ~490px dialog row holds the label column, the gap, the 240px inline field and both insets.
        await layout({ row: 490, operation: 240 });
        expect(direction()).not.toBe('column');
        // No box around the field is also capped at half the row: half of 490 less the insets is
        // narrower than the field, which then drew past the sheet's trailing inset.
        const halfCaps = screen.findAll((node) => typeof node.type === 'string'
            && node.findAll((child) => child.props?.testID === 'operation').length > 0)
            .map((node) => [node.props.style].flat(Infinity).filter(Boolean)
                .reduce<unknown>((current, entry) => (entry as Record<string, unknown>).maxWidth ?? current, undefined))
            .filter((maxWidth) => maxWidth === '50%');
        expect(halfCaps).toEqual([]);
    });
    it('starts a control placed under its label at the label\'s edge, after the section\'s mark column', async () => {
        const { act } = await import('react-test-renderer');
        const { Item } = await import('./Item');
        const { ListPresentationProvider } = await import('./listPresentation');
        const { PAGE_LIST_METRICS } = await import('./pageListMetrics');
        const screen = await renderScreen(
            <ListPresentationProvider value="page">
                <Item
                    title="Branch"
                    icon={React.createElement('Mark')}
                    rightElement={React.createElement('Operation', { testID: 'operation' })}
                    accessoryLayout="adaptive"
                    onPress={() => {}}
                />
            </ListPresentationProvider>,
        );
        const { direction, layout } = measuredRow(screen, act);
        await layout({ row: 358, operation: 200 });
        expect(direction()).toBe('column');
        const insets = screen.findAll((node) => typeof node.type === 'string'
            && node.findAll((child) => child.props?.testID === 'operation').length > 0)
            .map((node) => [node.props.style].flat(Infinity).filter(Boolean)
                .reduce<unknown>((current, entry) => (entry as Record<string, unknown>).marginLeft ?? current, undefined))
            .filter((inset) => typeof inset === 'number' && inset > 0);
        expect(insets).toEqual([PAGE_LIST_METRICS.rowLeadingColumnPx + PAGE_LIST_METRICS.rowLeadingGapPx]);
    });
    it('starts a control placed under a list row\'s label at that label\'s edge too (a phone picker\'s Ask first or Allowed)', async () => {
        const { act } = await import('react-test-renderer');
        const { Item } = await import('./Item');
        const screen = await renderScreen(
            <Item
                title="Send a message"
                icon={React.createElement('Mark', { testID: 'mark' })}
                rightElement={React.createElement('Operation', { testID: 'operation' })}
                rightElementOutsidePressable
                accessoryMaxWidth="row"
                accessoryLayout="adaptive"
                onPress={() => {}}
            />,
        );
        const { direction, layout } = measuredRow(screen, act);
        await layout({ row: 340, operation: 200 });
        expect(direction()).toBe('column');
        const read = (testID: string, keys: readonly string[]) => screen.findAll((node) => typeof node.type === 'string'
            && node.props?.testID !== testID && node.findAll((child) => child.props?.testID === testID).length > 0)
            .map((node) => Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean)) as Record<string, unknown>)
            .map((style) => keys.reduce((sum, key) => sum + (typeof style[key] === 'number' ? style[key] as number : 0), 0))
            .filter((value) => value > 0);
        // The mark's own box and the gap after it are what the label starts behind.
        const markColumn = read('mark', ['width', 'marginRight']);
        expect(read('operation', ['marginLeft'])).toEqual([markColumn[markColumn.length - 1]]);
    });

    it('keeps a field beside a short name and its marker in a narrow desktop pane, where the shared 200px label column would stack it', async () => {
        const { act } = await import('react-test-renderer');
        const { Item } = await import('./Item');
        const { ListPresentationProvider } = await import('./listPresentation');
        const screen = await renderScreen(
            <ListPresentationProvider value="page">
                <Item
                    title="Reviewer"
                    titleAccessory={React.createElement('Marker', { testID: 'marker' })}
                    rightElement={React.createElement('Operation', { testID: 'operation' })}
                    rightElementOutsidePressable
                    accessoryLayout="adaptive"
                    fieldAccessory
                    showChevron={false}
                />
            </ListPresentationProvider>,
        );
        const { direction, layout } = measuredRow(screen, act);
        const report = async (matches: (node: ReturnType<typeof screen.findAll>[number]) => boolean, widthPx: number) => {
            await act(async () => {
                for (const node of screen.findAll((candidate) => typeof candidate.type === 'string' && matches(candidate)
                    && typeof candidate.props?.onLayout === 'function')) {
                    node.props.onLayout({ nativeEvent: { layout: { width: widthPx, height: 20, x: 0, y: 0 } } });
                }
            });
        };
        // The Work pane at its 340px default: a 323px row. The name (61) and its marker (57) are measured.
        await layout({ row: 323, operation: 132 });
        await report((node) => node.props?.children === 'Reviewer' && node.props?.onLayout !== undefined, 61);
        await report((node) => node.findAll((child) => child.props?.testID === 'marker').length > 0
            && node.findAll((child) => child.props?.testID === 'operation').length === 0, 57);
        expect(direction()).not.toBe('column');
    });

    it('counts a glyph that shares the field\'s slot against the room, so the name is never squeezed', async () => {
        const { act } = await import('react-test-renderer');
        const { Item } = await import('./Item');
        const { ListPresentationProvider } = await import('./listPresentation');
        const screen = await renderScreen(
            <ListPresentationProvider value="page">
                <Item
                    title="Reviewer"
                    titleAccessory={React.createElement('Marker', { testID: 'marker' })}
                    rightElement={React.createElement('Operation', { testID: 'operation' })}
                    rightElementOutsidePressable
                    accessoryLayout="adaptive"
                    fieldAccessory
                    fieldAccessorySiblingPx={60}
                    showChevron={false}
                />
            </ListPresentationProvider>,
        );
        const { direction, layout } = measuredRow(screen, act);
        const report = async (matches: (node: ReturnType<typeof screen.findAll>[number]) => boolean, widthPx: number) => {
            await act(async () => {
                for (const node of screen.findAll((candidate) => typeof candidate.type === 'string' && matches(candidate)
                    && typeof candidate.props?.onLayout === 'function')) {
                    node.props.onLayout({ nativeEvent: { layout: { width: widthPx, height: 20, x: 0, y: 0 } } });
                }
            });
        };
        // The same 323px row, name and marker as above: the field alone fits beside them, field and 60px of sibling do not.
        await layout({ row: 323, operation: 132 });
        await report((node) => node.props?.children === 'Reviewer' && node.props?.onLayout !== undefined, 61);
        await report((node) => node.findAll((child) => child.props?.testID === 'marker').length > 0
            && node.findAll((child) => child.props?.testID === 'operation').length === 0, 57);
        expect(direction()).toBe('column');
    });
});

describe('Item catalog row trailing placement', () => {
  it('keeps a catalog row\'s trailing count and menu on its line in a narrow rail (the description yields, ST-5)', async () => {
    const { act } = await import('react-test-renderer');
    const { Item } = await import('./Item');
    const screen = await renderScreen(
      <Item
        rowRole="catalogRow"
        title="Q1 Round 4 Source"
        subtitle="github.com/acme/q1-round-4-source"
        rightElement={React.createElement('Operation', { testID: 'operation' })}
        rightElementOutsidePressable
        showChevron={false}
      />,
    );
    // A 228px tree/rail row whose count and menu take 120px: wider than an operation's share of the row.
    await act(async () => {
      for (const node of screen.findAll((candidate) => typeof candidate.type === 'string'
        && typeof candidate.props?.onLayout === 'function'
        && candidate.findAll((child) => child.props?.testID === 'operation').length > 0)) {
        const operationOnly = node.findAll((child) => typeof child.type === 'string' && typeof child.props?.onLayout === 'function'
          && child !== node).length === 0;
        node.props.onLayout({ nativeEvent: { layout: { width: operationOnly ? 120 : 228, height: 40, x: 0, y: 0 } } });
      }
    });
    const operation = screen.findByTestId('operation')!;
    let ancestor = operation.parent;
    while (ancestor) {
      const style = [ancestor.props?.style].flat(Infinity).filter(Boolean) as Array<Record<string, unknown>>;
      expect(style.some((entry) => entry.flexDirection === 'column' || entry.flexBasis === '100%')).toBe(false);
      ancestor = ancestor.parent;
    }
  });
});

describe('Item chevron with a stacked accessory', () => {
  it('keeps a destination row\'s chevron on its label\'s line when its limits move beneath', async () => {
    const { act } = await import('react-test-renderer');
    const { Item } = await import('./Item');
    const { ListPresentationProvider } = await import('./listPresentation');
    const screen = await renderScreen(
      <ListPresentationProvider value="page">
        <Item
          title="Leeroy"
          rightElement={React.createElement('Operation', { testID: 'operation' })}
          accessoryLayout="adaptive"
          keepChevronWithRightElement
          onPress={() => {}}
        />
      </ListPresentationProvider>,
    );
    const { direction, layout } = measuredRow(screen, act);
    await layout({ row: 358, operation: 320 });
    expect(direction()).toBe('column');
    // One band holds the label and the chevron, without the control placed beneath them.
    const contains = (node: { findAll: (test: (child: any) => boolean) => unknown[] }, test: (child: any) => boolean) => node.findAll(test).length > 0;
    const isChevron = (child: any) => child.props?.name === 'caret-right';
    const isTitle = (child: any) => child.props?.children === 'Leeroy';
    const isOperation = (child: any) => child.props?.testID === 'operation';
    const bands = screen.findAll((node) => typeof node.type === 'string'
      && contains(node, isChevron) && contains(node, isTitle) && !contains(node, isOperation));
    expect(bands.length).toBeGreaterThan(0);
  });
});

describe('Item adaptive short value or compact action on a narrow row', () => {
  /**
   * The row, the accessory's own measured wrapper and the title's measure (layout is the platform boundary): the
   * outermost measured host is the row, the next one holding the accessory is its wrapper, and the title's measure is
   * the measured host whose text is the title.
   */
  function measuredAccessoryRow(screen: Screen, title: string) {
    const holdsAccessory = () => screen.findAll((node) => typeof node.type === 'string'
      && typeof node.props?.onLayout === 'function'
      && node.findAll((child) => child.props?.testID === 'operation').length > 0);
    const titleMeasure = () => screen.findAll((node) => typeof node.type === 'string'
      && typeof node.props?.onLayout === 'function'
      && node.props?.children === title)[0];
    const styleOf = (node: { props: { style?: unknown } }) =>
      [node.props.style].flat(Infinity).filter(Boolean) as Array<Record<string, unknown>>;
    const direction = () => styleOf(holdsAccessory()[0]!).reduce<unknown>((current, entry) => entry.flexDirection ?? current, undefined);
    const layout = async (widths: Readonly<{ row: number; accessory: number; title?: number }>) => {
      const { act } = await import('react-test-renderer');
      const event = (width: number) => ({ nativeEvent: { layout: { width, height: 32, x: 0, y: 0 } } });
      await act(async () => {
        holdsAccessory()[0]!.props.onLayout(event(widths.row));
      });
      await act(async () => {
        const measured = holdsAccessory();
        if (measured.length > 1) measured[1]!.props.onLayout(event(widths.accessory));
        const measure = titleMeasure();
        if (measure && widths.title !== undefined) measure.props.onLayout(event(widths.title));
      });
    };
    return { direction, layout };
  }

  it('keeps a compact button (a suggestion\'s Use) on the right edge of a phone row while the label keeps its column', async () => {
    const { Item } = await import('./Item');
    const { ListPresentationProvider } = await import('./listPresentation');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const screen = await renderScreen(
      <ListPresentationProvider value="page">
        <Item title="Triage new issues" subtitle="Labels and routes each new issue" mode="info" showChevron={false}
          accessoryLayout="adaptive"
          rightElement={<RoundButton testID="operation" size="small" display="secondary" title="Use" onPress={() => {}} />} />
      </ListPresentationProvider>,
    );
    const { direction, layout } = measuredAccessoryRow(screen, 'Triage new issues');
    await layout({ row: 358, accessory: 56 });
    expect(direction()).not.toBe('column');
    // Wide enough to squeeze the described label below its column, it moves beneath.
    await layout({ row: 358, accessory: 140 });
    expect(direction()).toBe('column');
  });

  it('keeps a short value with its chevron (Install on · a Machine) beside a short name on a phone, and moves a long one beneath', async () => {
    const { Item } = await import('./Item');
    const { ListPresentationProvider } = await import('./listPresentation');
    const { renderDropdownItemTriggerRightElement } = await import('@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement');
    const screen = await renderScreen(
      <ListPresentationProvider value="page">
        <Item title="Install on" mode="info" showChevron={false} accessoryLayout="adaptive"
          rightElement={React.createElement('View', { testID: 'operation' },
            renderDropdownItemTriggerRightElement({ detail: 'Studio workstation', open: false, detailColor: '#000', chevronColor: '#000' }))} />
      </ListPresentationProvider>,
    );
    const { direction, layout } = measuredAccessoryRow(screen, 'Install on');
    // "Studio workstation ▾" beside "Install on": the name keeps its whole width, the value its line.
    await layout({ row: 358, accessory: 160, title: 68 });
    expect(direction()).not.toBe('column');
    // A value that would cut the name moves beneath it.
    await layout({ row: 358, accessory: 260, title: 68 });
    expect(direction()).toBe('column');
  });

  it('moves two buttons beneath a described label on a phone even where they would fit (Hub setup\'s pair)', async () => {
    const { Item } = await import('./Item');
    const { ListPresentationProvider } = await import('./listPresentation');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const screen = await renderScreen(
      <ListPresentationProvider value="page">
        <Item title="Connect a Machine" subtitle="Run the command on the computer your agents use"
          icon={React.createElement('Glyph')} showChevron={false} rightElementOutsidePressable accessoryLayout="adaptive"
          rightElement={React.createElement('View', { testID: 'operation' },
            <RoundButton size="small" display="secondary" title="Copy" onPress={() => {}} />,
            <RoundButton size="small" display="secondary" title="Set up" onPress={() => {}} />)} />
      </ListPresentationProvider>,
    );
    const { direction, layout } = measuredAccessoryRow(screen, 'Connect a Machine');
    // A 480px row (just under the 486px narrow row) leaves the label more than its column beside the pair, yet two
    // actions are not one compact control: they move beneath the sentence.
    await layout({ row: 480, accessory: 130 });
    expect(direction()).toBe('column');
  });

  it.each([['with Replace beside it', true], ['alone', false]] as const)('places a secret\'s eye %s on a phone row', async (_case, replaceable) => {
    const { Item } = await import('./Item');
    const { ListPresentationProvider } = await import('./listPresentation');
    const { SecretValueControls } = await import('@/components/ui/copy/SecretValueDisclosure');
    const { SavedSecretReplaceButton } = await import('@/components/secrets/SavedSecretReplaceButton');
    const screen = await renderScreen(
      <ListPresentationProvider value="page">
        <Item title="Value" subtitle="••••" mode="info" showChevron={false} rightElementOutsidePressable accessoryLayout="adaptive"
          rightElement={React.createElement('View', { testID: 'operation' },
            <SecretValueControls testIDPrefix="value" revealed={false} revealLabel="Show" hideLabel="Hide" onToggleReveal={() => {}}>
              {replaceable ? <SavedSecretReplaceButton onPress={() => {}} /> : null}
            </SecretValueControls>)} />
      </ListPresentationProvider>,
    );
    const { direction, layout } = measuredAccessoryRow(screen, 'Value');
    await layout({ row: 371, accessory: replaceable ? 114 : 28 });
    expect(direction() === 'column').toBe(replaceable);
    // A wide row holds both beside the value.
    await layout({ row: 720, accessory: replaceable ? 114 : 28 });
    expect(direction()).not.toBe('column');
  });

  it('places one button by the same fit whether it is a page operation or an adaptive row\'s action', async () => {
    const { Item } = await import('./Item');
    const { ListPresentationProvider } = await import('./listPresentation');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const directions = async (rowWidthPx: number) => {
      const placed: unknown[] = [];
      for (const accessoryLayout of ['inline', 'adaptive'] as const) {
        const screen = await renderScreen(
          <ListPresentationProvider value="page">
            <Item title="Where" subtitle="~/code/happier" showChevron={false} rightElementOutsidePressable
              accessoryLayout={accessoryLayout}
              rightElement={React.createElement('View', { testID: 'operation' },
                <RoundButton size="small" display="secondary" title="Change" onPress={() => {}} />)} />
          </ListPresentationProvider>,
        );
        const { direction, layout } = measuredAccessoryRow(screen, 'Where');
        await layout({ row: rowWidthPx, accessory: 56 });
        placed.push(direction() === 'column');
        standardCleanup();
      }
      return placed;
    };
    // Beside the row's two insets and the gap, a 290px row leaves the described label less than its column.
    expect(await directions(290)).toEqual([true, true]);
    expect(await directions(330)).toEqual([false, false]);
  });

  it('places a short value as the row\'s short value: beneath a described label, and beneath once it is half the text column', async () => {
    const { Item } = await import('./Item');
    const { ListPresentationProvider } = await import('./listPresentation');
    const { renderDropdownItemTriggerRightElement } = await import('@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement');
    const valueRow = (subtitle?: string) => renderScreen(
      <ListPresentationProvider value="page">
        <Item title="Install on" subtitle={subtitle} mode="info" showChevron={false} accessoryLayout="adaptive"
          rightElement={React.createElement('View', { testID: 'operation' },
            renderDropdownItemTriggerRightElement({ detail: 'Studio workstation', open: false, detailColor: '#000', chevronColor: '#000' }))} />
      </ListPresentationProvider>,
    );
    // A described row's value answers its label directly under it on a phone, however short.
    const described = measuredAccessoryRow(await valueRow('Where this plugin runs'), 'Install on');
    await described.layout({ row: 358, accessory: 100 });
    expect(described.direction()).toBe('column');
    standardCleanup();
    // The live listing's "NODE6-3-11-20 · f759" with its chevron (183px) on a 390 phone row keeps its label's line.
    const short = measuredAccessoryRow(await valueRow(), 'Install on');
    await short.layout({ row: 382, accessory: 183, title: 60 });
    expect(short.direction()).not.toBe('column');
    // A value taking more than half the row's text column reads as a description: beneath, however short the name.
    await short.layout({ row: 358, accessory: 200, title: 60 });
    expect(short.direction()).toBe('column');
  });

  it('keeps the value rule while the value\'s open menu holds a button: floating content never declares for its row', async () => {
    const { Item } = await import('./Item');
    const { ListPresentationProvider } = await import('./listPresentation');
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const { Popover } = await import('@/components/ui/popover/Popover');
    const { renderDropdownItemTriggerRightElement } = await import('@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement');
    // The shape `MachineTargetValue` draws: the value with its chevron, and its menu's Popover inside the accessory.
    function ValueWithOpenMenu() {
      const anchorRef = React.useRef(null);
      return React.createElement('View', { testID: 'operation', ref: anchorRef },
        renderDropdownItemTriggerRightElement({ detail: 'Studio workstation', open: true, detailColor: '#000', chevronColor: '#000' }),
        <Popover open anchorRef={anchorRef} accessibilityLabel="Install on" onRequestClose={() => {}}>
          {() => <RoundButton testID="menu-action" size="small" display="secondary" title="Add a Machine" onPress={() => {}} />}
        </Popover>);
    }
    const screen = await renderScreen(
      <ListPresentationProvider value="page">
        <Item title="Install on" mode="info" showChevron={false} accessoryLayout="adaptive" rightElement={<ValueWithOpenMenu />} />
      </ListPresentationProvider>,
    );
    expect(screen.findByTestId('menu-action')).not.toBeNull();
    const { direction, layout } = measuredAccessoryRow(screen, 'Install on');
    // The live D9 numbers: the row's one value keeps its label's line (a declaring menu button would make it two
    // declarers, and the value would fall back to moving beneath on every phone row).
    await layout({ row: 382, accessory: 183, title: 60 });
    expect(direction()).not.toBe('column');
  });
});
