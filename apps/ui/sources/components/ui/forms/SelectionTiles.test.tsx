import { SelectionTiles } from './SelectionTiles';
import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { invokeTestInstanceHandler, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { installFormsCommonModuleMocks } from './formsTestHelpers';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const windowStub = { innerWidth: 1440 } as Window & typeof globalThis;
(globalThis as unknown as { window: Window & typeof globalThis }).window =
  windowStub;

// Hoisted, so the web runtime is in force before `@/dev/testkit` loads the shared
// presentation layer, which now owns the tile mechanism (and its web keyboard).
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    Platform: {
      OS: 'web',
      select: <T,>(values: { web?: T; ios?: T; default?: T }) =>
        values.web ?? values.ios ?? values.default,
    },
    useWindowDimensions: () => ({ width: 1440, height: 900 }),
  });
});

installFormsCommonModuleMocks({
  reactNative: async () => {
    const { createReactNativeWebMock } =
      await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
      Platform: {
        OS: 'web',
        select: <T,>(values: { web?: T; ios?: T; default?: T }) =>
          values.web ?? values.ios ?? values.default,
      },
      useWindowDimensions: () => ({ width: 1440, height: 900 }),
    });
  },
  unistyles: async () => {
    const { createUnistylesMock } =
      await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
  },
});

vi.mock('@expo/vector-icons', () => ({
  Ionicons: 'Ionicons',
}));

vi.mock('@/components/ui/text/Text', () => ({
  Text: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
    React.createElement('Text', props, props.children),
}));

describe('SelectionTiles', () => {
  it('keeps a four-option visual fill picker to two readable columns', async () => {
    const screen = await renderScreen(
      <SelectionTiles
        variant="visual"
        tileSizing="fill"
        maximumColumns={2}
        options={['keep', 'activity', 'conversation', 'detail'].map((id) => ({
          id,
          title: id,
        }))}
        value="keep"
        onChange={vi.fn()}
        testIdPrefix="style-grid"
      />,
    );
    const tile = screen.root.findAll(
      (node) =>
        node.props.testID === 'style-grid:conversation' &&
        typeof node.props.style === 'function',
    )[0]!;
    const basis = Object.assign(
      {},
      ...tile.props.style({ pressed: false }).filter(Boolean),
    ).flexBasis;
    // Three bases plus the shared positive gaps cannot fit, so four options occupy two rows.
    expect(typeof basis).toBe('string');
    expect(basis.endsWith('%')).toBe(true);
    expect(Number.parseFloat(basis) * 3).toBeGreaterThanOrEqual(100);
  });
  it('keeps its measured columns when the grid\'s real width is a fraction under the reported one', async () => {
    const screen = await renderScreen(
      <SelectionTiles
        variant="visual"
        tileSizing="fill"
        maximumColumns={2}
        options={['a', 'b', 'c'].map((id) => ({ id, title: id }))}
        value={null}
        onChange={vi.fn()}
        testIdPrefix="fraction"
      />,
    );
    const grid = screen.root.findAll((node) => typeof node.props.onLayout === 'function')[0]!;
    // The web reports a 426.67 px column as 427 (`offsetWidth` rounds to the nearest pixel).
    await act(async () => {
      grid.props.onLayout({ nativeEvent: { layout: { width: 427, height: 0, x: 0, y: 0 } } });
    });
    const tile = screen.root.findAll(
      (node) => node.props?.testID === 'fraction:a' && typeof node.props?.style === 'function',
    )[0]!;
    const width = Object.assign({}, ...tile.props.style({ pressed: false }).flat().filter(Boolean)).width as number;
    // Two tiles and their gap fit the narrowest width that rounds to 427, so the second never wraps to its own line.
    expect(2 * width + 10).toBeLessThanOrEqual(426.5);
    await screen.unmount();
  });

  it('sizes a fill preview from its measured tile, so a narrow phone tile never widens to keep the preview\'s height (D9)', async () => {
    const { StyleSheet } = await import('react-native');
    const screen = await renderScreen(
      <SelectionTiles
        variant="visual"
        tileSizing="fill"
        options={['adaptive', 'light', 'dark'].map((id) => ({
          id,
          title: id,
          preview: React.createElement('Preview', { kind: id }),
        }))}
        value="adaptive"
        onChange={vi.fn()}
        testIdPrefix="theme"
      />,
    );
    // A phone sheet's row: 402 − 2 × 16 sheet inset − 2 × 16 row padding.
    const grid = screen.root.findAll((node) => typeof node.props.onLayout === 'function')[0]!;
    await act(async () => {
      grid.props.onLayout({ nativeEvent: { layout: { width: 338, height: 0, x: 0, y: 0 } } });
    });
    const frame = screen.root.findAll((node) => node.props.pointerEvents === 'none'
      && node.findAll((child) => String(child.type) === 'Preview' && child.props.kind === 'dark').length > 0)[0]!;
    const style = StyleSheet.flatten(frame.props.style);
    // Native layout derives a width from aspectRatio once a min height wins, pushing the preview past its tile
    // and the screen edge; the frame's height is decided from the measured column instead.
    expect(style.aspectRatio).toBeUndefined();
    expect(typeof style.height).toBe('number');
    const tileWidth = (338 - 2 * 10) / 3;
    expect(style.height).toBeLessThanOrEqual(tileWidth);
  });
  it('announces the selected radio even when every option has an identity mark', async () => {
    const screen = await renderScreen(
      <SelectionTiles
        options={[
          { id: 'a', title: 'A', mark: <span>brand A</span> },
          { id: 'b', title: 'B', mark: <span>brand B</span> },
        ]}
        value="a"
        onChange={vi.fn()}
        testIdPrefix="identity"
      />,
    );
    expect(
      screen.findByTestId('identity:a')!.props.accessibilityState.checked,
    ).toBe(true);
    expect(
      screen.findByTestId('identity:b')!.props.accessibilityState.checked,
    ).toBe(false);
    expect(screen.findByTestId('identity:a')!.props['aria-checked']).toBe(true);
  });
  it('marks only the chosen card, with a check on its ink outline; unchosen cards carry no mark (lab f1src)', async () => {
    const options = [
      { id: 'fsn1', title: 'Falkenstein' },
      { id: 'hel1', title: 'Helsinki' },
    ];
    const checks = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) =>
      screen.findByTestId(`radio:${id}`)!.findAll((node) => node.props.name === 'check').length;
    const none = await renderScreen(
      <SelectionTiles options={options} value={null} onChange={vi.fn()} testIdPrefix="radio" />,
    );
    expect(checks(none, 'fsn1') + checks(none, 'hel1')).toBe(0);
    await none.unmount();
    const single = await renderScreen(
      <SelectionTiles
        options={options}
        value="fsn1"
        onChange={vi.fn()}
        testIdPrefix="radio"
      />,
    );
    expect(checks(single, 'fsn1')).toBeGreaterThan(0);
    expect(checks(single, 'hel1')).toBe(0);
    await single.unmount();
    const multiple = await renderScreen(
      <SelectionTiles
        selectionMode="multiple"
        options={options}
        value={['fsn1']}
        onChange={vi.fn()}
        testIdPrefix="checks"
      />,
    );
    expect(
      multiple.root.findAll((node) => node.props.name === 'check').length,
    ).toBeGreaterThan(0);
    await multiple.unmount();
  });
  it('supports single selection mode', async () => {
    const onChange = vi.fn();

    let tree!: renderer.ReactTestRenderer;
    const screen = await renderScreen(
      <SelectionTiles
        options={[
          { id: 'session_menu', title: 'Session menu' },
          { id: 'command_palette', title: 'Command palette' },
        ]}
        value={null}
        onChange={onChange}
        testIdPrefix="single-select"
      />,
    );
    tree = screen.tree;

    const sessionMenu = screen.findByTestId('single-select:session_menu');
    const commandPalette = screen.findByTestId('single-select:command_palette');
    await act(async () => {
      await pressTestInstanceAsync(
        commandPalette,
        'single-select:command_palette',
      );
    });

    expect(sessionMenu!.props.accessibilityRole).toBe('radio');
    expect(sessionMenu!.props.accessibilityState).toEqual({
      checked: false,
      selected: false,
      disabled: false,
    });
    expect(commandPalette!.props.accessibilityRole).toBe('radio');
    expect(onChange).toHaveBeenCalledWith('command_palette');
  });

  it('renders option footers when a renderer is provided', async () => {
    const onChange = vi.fn();
    const renderOptionFooter = vi.fn(
      (params: {
        option: { id: string };
        selected: boolean;
        disabled: boolean;
      }) => {
        if (!params.selected) {
          return null;
        }
        return React.createElement(
          'Text',
          { testID: `footer:${params.option.id}` },
          'Footer',
        );
      },
    );

    const screen = await renderScreen(
      <SelectionTiles
        options={[
          { id: 'a', title: 'A' },
          { id: 'b', title: 'B' },
        ]}
        value={'a'}
        onChange={onChange}
        renderOptionFooter={renderOptionFooter}
        testIdPrefix="footer-select"
      />,
    );

    expect(() => screen.tree.findByProps({ testID: 'footer:a' })).not.toThrow();
    expect(() => screen.tree.findByProps({ testID: 'footer:b' })).toThrow();
    expect(renderOptionFooter).toHaveBeenCalled();
  });

  it('keeps a long description to the asked lines while the tile is announced with all of it', async () => {
    const subtitle =
      'Through Happier with Happier Pro, or your own ElevenLabs account';
    const screen = await renderScreen(
      <SelectionTiles
        options={[{ id: 'eleven', title: 'ElevenLabs', subtitle }]}
        value={null}
        onChange={vi.fn()}
        subtitleLines={1}
        testIdPrefix="concise"
      />,
    );
    const tile = screen.findByTestId('concise:eleven')!;
    expect(tile.props.accessibilityLabel).toBe(`ElevenLabs, ${subtitle}`);
    const shown = tile.findAll(
      (node) =>
        node.props.children === subtitle && typeof node.type === 'string',
    );
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((node) => node.props.numberOfLines === 1)).toBe(true);
  });

  it('shows a card\'s title note on its title line and announces it with the choice (Deploy an app Where: Last used)', async () => {
    const screen = await renderScreen(
      <SelectionTiles
        options={[
          { id: 'vercel', title: 'Vercel', subtitle: 'Hosting from the makers of Next.js', note: 'Last used' },
          { id: 'workers', title: 'Cloudflare Workers', subtitle: 'Runs at the edge' },
        ]}
        value="vercel"
        onChange={vi.fn()}
        testIdPrefix="where"
      />,
    );
    const noted = screen.findByTestId('where:vercel')!;
    expect(noted.props.accessibilityLabel).toBe('Vercel, Last used, Hosting from the makers of Next.js');
    expect(noted.findAll((node) => node.props.children === 'Last used' && typeof node.type === 'string').length).toBeGreaterThan(0);
    const plain = screen.findByTestId('where:workers')!;
    expect(plain.findAll((node) => node.props.children === 'Last used').length).toBe(0);
  });

  it('drops to one column when two tiles would be narrower than the asked minimum', async () => {
    const options = [
      { id: 'a', title: 'A', subtitle: 'first' },
      { id: 'b', title: 'B', subtitle: 'second' },
    ];
    const tileWidth = async (minimumTileWidth?: number) => {
      const screen = await renderScreen(
        <SelectionTiles
          options={options}
          value={null}
          onChange={vi.fn()}
          minimumTileWidth={minimumTileWidth}
          testIdPrefix="narrow"
        />,
      );
      const grid = screen.tree.findByType('View' as never);
      await act(async () => {
        grid.props.onLayout?.({
          nativeEvent: { layout: { width: 400, height: 200, x: 0, y: 0 } },
        });
      });
      const pressable = screen.tree.findAll(
        (node) =>
          node.props?.testID === 'narrow:a' &&
          typeof node.props?.style === 'function',
      )[0]!;
      const resolved = pressable.props.style({ pressed: false });
      const width = Object.assign(
        {},
        ...(Array.isArray(resolved) ? resolved.filter(Boolean) : [resolved]),
      ).width;
      await screen.unmount();
      return width;
    };
    expect(await tileWidth()).toBeLessThan(220);
    // Full rows fill their frame, so resizing does not wait on a new layout measurement.
    expect(await tileWidth(220)).toBe('100%');
  });

  it('lets the option a choice leads with span its row, and sets descriptions under the title row when asked (journey-deploy where)', async () => {
    const options = [
      { id: 'machine', title: 'A machine', subtitle: 'One of your Machines runs it', span: 'row' as const },
      { id: 'more', title: 'More platforms', subtitle: 'Turn on another plugin' },
      { id: 'other', title: 'Other', subtitle: 'Another target' },
    ];
    const screen = await renderScreen(
      <SelectionTiles options={options} value="machine" onChange={vi.fn()} maximumColumns={2}
        descriptionPlacement="below" testIdPrefix="where" />,
    );
    const grid = screen.tree.findByType('View' as never);
    await act(async () => {
      grid.props.onLayout?.({ nativeEvent: { layout: { width: 600, height: 300, x: 0, y: 0 } } });
    });
    const widthOf = (id: string) => {
      const pressable = screen.tree.findAll((node) => node.props?.testID === `where:${id}` && typeof node.props?.style === 'function')[0]!;
      const resolved = pressable.props.style({ pressed: false });
      return Object.assign({}, ...(Array.isArray(resolved) ? resolved.filter(Boolean) : [resolved])).width;
    };
    expect(widthOf('machine'), 'the spanning tile follows the full row').toBe('100%');
    expect(widthOf('more'), 'the rest keep the grid').toBe((600 - 10) / 2);
    // The description is the card's body under the title row, not the title column beside the icon.
    const description = screen.tree.findAll((node) => node.props?.testID === 'where:machine:description');
    expect(description.length).toBeGreaterThan(0);
    await screen.unmount();
  });

  it('leads a regular card with its preview when its body sits below, and keeps compact previews beside the title (agent theme options)', async () => {
    const preview = (id: string) => <PreviewMark testID={`preview:${id}`} />;
    const options = [
      { id: 'notebook', title: 'Notebook', subtitle: 'Cream page', preview: preview('notebook') },
      { id: 'linen', title: 'Linen', subtitle: 'Off-white', preview: preview('linen') },
    ];
    const regular = await renderScreen(
      <SelectionTiles options={options} value="linen" onChange={vi.fn()} descriptionPlacement="below" testIdPrefix="opt" />,
    );
    expect(regular.tree.findAll((node) => node.props?.testID === 'preview:notebook').length, 'a regular below-card shows its preview').toBeGreaterThan(0);
    await regular.unmount();
    const beside = await renderScreen(
      <SelectionTiles options={options} value="linen" onChange={vi.fn()} testIdPrefix="opt" />,
    );
    expect(beside.tree.findAll((node) => node.props?.testID === 'preview:notebook').length, 'a regular card without the below body keeps today\'s anatomy').toBe(0);
    await beside.unmount();
  });

  it('keeps every existing card the same when neither option is used', async () => {
    const screen = await renderScreen(
      <SelectionTiles options={[{ id: 'a', title: 'A', subtitle: 'first' }, { id: 'b', title: 'B', subtitle: 'second' }]}
        value={null} onChange={vi.fn()} testIdPrefix="plain" />,
    );
    expect(screen.tree.findAll((node) => node.props?.testID === 'plain:a:description')).toHaveLength(0);
    await screen.unmount();
  });

  it('lays a sheet choice out as cells of one sheet: no outlines or gaps, hairlines between columns and rows, one per line when narrow', async () => {
    const options = [
      { id: 'fsn1', title: 'Falkenstein', subtitle: 'Germany' },
      { id: 'nbg1', title: 'Nuremberg', subtitle: 'Germany' },
      { id: 'hel1', title: 'Helsinki', subtitle: 'Finland' },
    ];
    const flat = (style: unknown): Record<string, unknown> =>
      Object.assign(
        {},
        ...(Array.isArray(style)
          ? style.flat(Infinity).filter(Boolean)
          : [style ?? {}]),
      );
    const cells = async (width: number) => {
      const screen = await renderScreen(
        <SelectionTiles
          surface="sheet"
          density="compact"
          maximumColumns={2}
          minimumTileWidth={200}
          options={options}
          value="fsn1"
          onChange={vi.fn()}
          testIdPrefix="sheet"
        />,
      );
      const grid = screen.tree.findByType('View' as never);
      await act(async () => {
        grid.props.onLayout?.({
          nativeEvent: { layout: { width, height: 200, x: 0, y: 0 } },
        });
      });
      expect(flat(grid.props.style).gap).toBe(0);
      const frames = options.map((option) => {
        const pressable = screen.tree.findAll(
          (node) =>
            node.props?.testID === `sheet:${option.id}` &&
            typeof node.props?.style === 'function',
        )[0]!;
        return {
          frame: flat(pressable.parent!.props.style),
          width: flat(pressable.props.style({ pressed: false })).width,
        };
      });
      await screen.unmount();
      return frames;
    };
    const wide = await cells(600);
    expect(wide.map((cell) => cell.width)).toEqual([300, 300, 300]);
    // Cells draw no outline of their own; the sheet is the section's.
    for (const cell of wide) {
      expect(cell.frame.borderWidth ?? 0).toBe(0);
      expect(cell.frame.borderRadius ?? 0).toBe(0);
    }
    expect(wide.map((cell) => Boolean(cell.frame.borderLeftWidth))).toEqual([
      false,
      true,
      false,
    ]);
    expect(wide.map((cell) => Boolean(cell.frame.borderTopWidth))).toEqual([
      false,
      false,
      true,
    ]);
    const narrow = await cells(358);
    expect(narrow.map((cell) => cell.width)).toEqual(['100%', '100%', '100%']);
    expect(narrow.map((cell) => Boolean(cell.frame.borderLeftWidth))).toEqual([
      false,
      false,
      false,
    ]);
    expect(narrow.map((cell) => Boolean(cell.frame.borderTopWidth))).toEqual([
      false,
      true,
      true,
    ]);
  });

  it('lets footer switches trigger their own change handlers', async () => {
    const onChange = vi.fn();
    const onFooterChange = vi.fn();
    const { Pressable } = await import('react-native');

    const screen = await renderScreen(
      <SelectionTiles
        options={[{ id: 'mcp', title: 'MCP' }]}
        value={['mcp']}
        onChange={onChange}
        renderOptionFooter={({ selected }) =>
          selected ? (
            <Pressable
              testID="footer-switch"
              onPress={onFooterChange}
            ></Pressable>
          ) : null
        }
        testIdPrefix="footer-switch-select"
        selectionMode="multiple"
      />,
    );

    await act(async () => {
      await pressTestInstanceAsync(
        screen.findByTestId('footer-switch'),
        'footer-switch',
      );
    });

    expect(onFooterChange).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('supports multiple selection mode and toggles selected values', async () => {
    const onChange = vi.fn();

    let tree!: renderer.ReactTestRenderer;
    const screen = await renderScreen(
      <SelectionTiles
        selectionMode="multiple"
        options={[
          { id: 'voice_panel', title: 'Voice panel' },
          { id: 'mcp', title: 'MCP' },
        ]}
        value={['voice_panel']}
        onChange={onChange}
        testIdPrefix="multi-select"
      />,
    );
    tree = screen.tree;

    const voicePanel = screen.findByTestId('multi-select:voice_panel');
    const mcp = screen.findByTestId('multi-select:mcp');
    await act(async () => {
      await pressTestInstanceAsync(mcp, 'multi-select:mcp');
    });
    await act(async () => {
      await pressTestInstanceAsync(voicePanel, 'multi-select:voice_panel');
    });

    expect(voicePanel!.props.accessibilityRole).toBe('checkbox');
    expect(voicePanel!.props.accessibilityState).toEqual({
      checked: true,
      disabled: false,
    });
    expect(mcp!.props.accessibilityRole).toBe('checkbox');
    expect(mcp!.props.accessibilityState).toEqual({
      checked: false,
      disabled: false,
    });
    expect(onChange).toHaveBeenNthCalledWith(1, ['voice_panel', 'mcp']);
    expect(onChange).toHaveBeenNthCalledWith(2, []);
  });

  it('does not toggle disabled options', async () => {
    const onChange = vi.fn();

    let tree!: renderer.ReactTestRenderer;
    const screen = await renderScreen(
      <SelectionTiles
        selectionMode="multiple"
        options={[
          {
            id: 'voice',
            title: 'Voice tool',
            disabled: true,
            badge: 'Unavailable',
          },
        ]}
        value={[]}
        onChange={onChange}
        testIdPrefix="disabled-select"
      />,
    );
    tree = screen.tree;

    await act(async () => {
      await pressTestInstanceAsync(
        screen.findByTestId('disabled-select:voice'),
        'disabled-select:voice',
      );
    });

    expect(onChange).not.toHaveBeenCalled();
  });

  it('assigns stable tile test ids when a prefix is provided', async () => {
    const onChange = vi.fn();

    let tree!: renderer.ReactTestRenderer;
    tree = (
      await renderScreen(
        <SelectionTiles
          options={[
            { id: 'build', title: 'Build' },
            { id: 'review', title: 'Review' },
          ]}
          value={'build'}
          onChange={onChange}
          testIdPrefix="engine-mode"
        />,
      )
    ).tree;

    expect(() =>
      tree.findByProps({ testID: 'engine-mode:build' }),
    ).not.toThrow();
    expect(() =>
      tree.findByProps({ testID: 'engine-mode:review' }),
    ).not.toThrow();
  });

  it('uses two columns for medium-width compact three-option layouts', async () => {
    const onChange = vi.fn();

    let tree!: renderer.ReactTestRenderer;
    tree = (
      await renderScreen(
        <SelectionTiles
          options={[
            { id: 'a', title: 'A' },
            { id: 'b', title: 'B' },
            { id: 'c', title: 'C' },
          ]}
          density="compact"
          value={'a'}
          onChange={onChange}
          testIdPrefix="medium-grid"
        />,
      )
    ).tree;

    const grid = tree.findByType('View' as any);
    await act(async () => {
      grid.props.onLayout?.({
        nativeEvent: {
          layout: { width: 300, height: 120, x: 0, y: 0 },
        },
      });
    });

    const optionA = tree.findAll(
      (node) =>
        node.props?.testID === 'medium-grid:a' &&
        typeof node.props?.style === 'function',
    )[0];
    const resolvedStyle = optionA.props.style({ pressed: false });
    const flattenedStyle = Object.assign(
      {},
      ...(Array.isArray(resolvedStyle)
        ? resolvedStyle.filter(Boolean)
        : [resolvedStyle].filter(Boolean)),
    );

    expect(flattenedStyle.width).toBe(145);
  });

  it('uses a multi-column compact fallback before a layout measurement is available on web', async () => {
    const onChange = vi.fn();

    let tree!: renderer.ReactTestRenderer;
    tree = (
      await renderScreen(
        <SelectionTiles
          options={[
            { id: 'a', title: 'A' },
            { id: 'b', title: 'B' },
            { id: 'c', title: 'C' },
            { id: 'd', title: 'D' },
          ]}
          density="compact"
          value={'a'}
          onChange={onChange}
          testIdPrefix="fallback-grid"
        />,
      )
    ).tree;

    const optionA = tree.findAll(
      (node) =>
        node.props?.testID === 'fallback-grid:a' &&
        typeof node.props?.style === 'function',
    )[0];
    const resolvedStyle = optionA.props.style({ pressed: false });
    const flattenedStyle = Object.assign(
      {},
      ...(Array.isArray(resolvedStyle)
        ? resolvedStyle.filter(Boolean)
        : [resolvedStyle].filter(Boolean)),
    );

    // The tile frame takes the column's share; its press target fills the frame rather than taking a
    // second share of it.
    expect(flattenedStyle.width).toBe('100%');
    let frame = optionA.parent;
    while (
      frame &&
      !(
        Array.isArray(frame.props?.style) &&
        frame.props.style.some(
          (entry: { width?: unknown } | null) => entry?.width === '48%',
        )
      )
    ) {
      frame = frame.parent;
    }
    const frameStyle = Object.assign(
      {},
      ...(frame?.props.style as object[]).filter(Boolean),
    );
    expect(frameStyle.width).toBe('48%');
    expect(frameStyle.maxWidth).toBe('48%');
    expect(frameStyle.flexGrow).toBe(0);
    expect(frameStyle.flexShrink).toBe(0);
  });

  it('keeps a lone card at its column width when the group asks for two columns, so sibling groups share one tile width (Deploy an app step 1)', async () => {
    const screen = await renderScreen(
      <SelectionTiles options={[{ id: 'a', title: 'A', subtitle: 'only' }]} density="compact" value={null} onChange={vi.fn()}
        minimumColumns={2} maximumColumns={2} testIdPrefix="lone" />,
    );
    const grid = screen.tree.findByType('View' as never);
    await act(async () => {
      grid.props.onLayout?.({ nativeEvent: { layout: { width: 400, height: 120, x: 0, y: 0 } } });
    });
    const pressable = screen.tree.findAll((node) => node.props?.testID === 'lone:a' && typeof node.props?.style === 'function')[0]!;
    const resolved = pressable.props.style({ pressed: false });
    const style = Object.assign({}, ...(Array.isArray(resolved) ? resolved.filter(Boolean) : [resolved]));
    expect(style.width).toBe(195);
    await screen.unmount();
  });

  it('keeps a forced two-column compact layout at narrower measured widths for popover model grids', async () => {
    const onChange = vi.fn();

    let tree!: renderer.ReactTestRenderer;
    tree = (
      await renderScreen(
        <SelectionTiles
          options={[
            { id: 'a', title: 'A' },
            { id: 'b', title: 'B' },
            { id: 'c', title: 'C' },
            { id: 'd', title: 'D' },
          ]}
          density="compact"
          value={'a'}
          onChange={onChange}
          minimumColumns={2}
          testIdPrefix="forced-grid"
        />,
      )
    ).tree;

    const grid = tree.findByType('View' as any);
    await act(async () => {
      grid.props.onLayout?.({
        nativeEvent: {
          layout: { width: 240, height: 120, x: 0, y: 0 },
        },
      });
    });

    const optionA = tree.findAll(
      (node) =>
        node.props?.testID === 'forced-grid:a' &&
        typeof node.props?.style === 'function',
    )[0];
    const resolvedStyle = optionA.props.style({ pressed: false });
    const flattenedStyle = Object.assign(
      {},
      ...(Array.isArray(resolvedStyle)
        ? resolvedStyle.filter(Boolean)
        : [resolvedStyle].filter(Boolean)),
    );

    expect(flattenedStyle.width).toBe(115);
  });

  it('renders a visual picker whose tiles show the real preview and still behave as one radio group', async () => {
    const onChange = vi.fn();
    const screen = await renderScreen(
      <SelectionTiles
        variant="visual"
        accessibilityLabel="Density"
        options={[
          {
            id: 'detailed',
            title: 'Detailed',
            preview: React.createElement('Preview', { kind: 'detailed' }),
          },
          {
            id: 'narrow',
            title: 'Narrow',
            preview: React.createElement('Preview', { kind: 'narrow' }),
          },
        ]}
        value="narrow"
        onChange={onChange}
        testIdPrefix="density"
      />,
    );

    expect(
      screen.findAllByType('Preview' as never).map((node) => node.props.kind),
    ).toEqual(['detailed', 'narrow']);
    const narrow = screen.findByTestId('density:narrow')!;
    const detailed = screen.findByTestId('density:detailed')!;
    expect(narrow.props.accessibilityRole).toBe('radio');
    expect(narrow.props.accessibilityState).toEqual({
      checked: true,
      selected: true,
      disabled: false,
    });
    expect(detailed.props.accessibilityState).toEqual({
      checked: false,
      selected: false,
      disabled: false,
    });
    await act(async () => {
      await pressTestInstanceAsync(detailed, 'density:detailed');
    });
    expect(onChange).toHaveBeenCalledWith('detailed');
  });

  it('draws a visual tile\'s own operations beside the choice, revealed on the chosen tile, on hover and on keyboard focus', async () => {
    const onChange = vi.fn();
    const screen = await renderScreen(
      <SelectionTiles
        variant="visual"
        accessibilityLabel="Themes"
        options={[
          { id: 'paper', title: 'Paper', preview: React.createElement('Preview') },
          { id: 'ink', title: 'Ink', preview: React.createElement('Preview') },
        ]}
        value="ink"
        onChange={onChange}
        testIdPrefix="theme"
        renderOptionAccessory={({ option, revealed }) => revealed
          ? React.createElement('Accessory', { testID: `menu:${option.id}` })
          : null}
      />,
    );

    // Only the chosen tile shows its "…" at rest; the operations never sit inside the radio.
    expect(screen.findByTestId('menu:ink')).not.toBeNull();
    expect(screen.findByTestId('menu:paper')).toBeNull();
    const paper = screen.findHostByTestId('theme:paper')!;
    // The web host mock exposes DOM events as props on the containing view.
    let frame = paper.parent;
    while (frame && typeof frame.type !== 'string') frame = frame.parent;
    await act(async () => { invokeTestInstanceHandler(frame, 'onMouseEnter'); });
    expect(screen.findByTestId('menu:paper')).not.toBeNull();
    expect(paper.findAll((node) => node.props?.testID === 'menu:paper')).toHaveLength(0);
    await act(async () => { invokeTestInstanceHandler(frame, 'onMouseLeave'); });
    expect(screen.findByTestId('menu:paper')).toBeNull();
    // A keyboard reaches them without choosing the tile first.
    await act(async () => { invokeTestInstanceHandler(frame, 'onFocus'); });
    expect(screen.findByTestId('menu:paper')).not.toBeNull();
    await act(async () => { invokeTestInstanceHandler(frame, 'onBlur'); });
    expect(screen.findByTestId('menu:paper')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows every visual tile\'s own operations where a finger cannot hover, without choosing the tile', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' || query === '(hover: none)' }));
    try {
      const screen = await renderScreen(
        <SelectionTiles
          variant="visual"
          accessibilityLabel="Themes"
          options={[
            { id: 'paper', title: 'Paper', preview: React.createElement('Preview') },
            { id: 'ink', title: 'Ink', preview: React.createElement('Preview') },
          ]}
          value="ink"
          onChange={vi.fn()}
          renderOptionAccessory={({ option, revealed }) => revealed
            ? React.createElement('Accessory', { testID: `menu:${option.id}` })
            : null}
        />,
      );
      expect(screen.findByTestId('menu:paper')).not.toBeNull();
      expect(screen.findByTestId('menu:ink')).not.toBeNull();
      await screen.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('renders action tiles as buttons that run their action and never hold a selection', async () => {
    const onPress = vi.fn();
    const screen = await renderScreen(
      <SelectionTiles
        variant="action"
        accessibilityLabel="Devices"
        options={[
          {
            id: 'phone',
            title: 'Add your phone',
            subtitle: 'Show a QR code',
            icon: 'device-mobile',
            testID: 'add-phone',
          },
          {
            id: 'scan',
            title: 'Link a new device',
            icon: 'qr-code',
            disabled: true,
            testID: 'link-device',
          },
        ]}
        onPress={onPress}
      />,
    );

    const phone = screen.findByTestId('add-phone')!;
    const scan = screen.findByTestId('link-device')!;
    expect(phone.props.accessibilityRole).toBe('button');
    expect(phone.props.accessibilityState).toEqual({ disabled: false });
    expect(scan.props.accessibilityState).toEqual({ disabled: true });
    await act(async () => {
      await pressTestInstanceAsync(phone, 'add-phone');
    });
    await act(async () => {
      await pressTestInstanceAsync(scan, 'link-device');
    });
    expect(onPress.mock.calls).toEqual([['phone']]);
  });

  describe('keyboard (web)', () => {
    const THEME_OPTIONS = [
      { id: 'light', title: 'Light' },
      { id: 'dark', title: 'Dark' },
      { id: 'contrast', title: 'Contrast', disabled: true },
      { id: 'system', title: 'System' },
    ];

    function keyEvent(key: string) {
      return { key, nativeEvent: { key }, preventDefault: vi.fn() };
    }

    it.each(['visual', 'card'] as const)(
      'moves the %s radio selection with the arrow keys and keeps one tab stop',
      async (variant) => {
        const onChange = vi.fn();
      const screen = await renderScreen(
          <SelectionTiles
            variant={variant}
            accessibilityLabel="Theme"
            options={THEME_OPTIONS}
            value="dark"
            onChange={onChange}
            testIdPrefix="theme"
          />,
        );
        const tile = (id: string) => screen.findByTestId(`theme:${id}`)!;

        // The browser hears which tile is chosen (RNW drops `accessibilityState`).
        expect(tile('dark').props['aria-checked']).toBe(true);
        expect(tile('light').props['aria-checked']).toBe(false);
        // Only the selected tile is in the tab order; the others are reached with the arrows.
        expect(tile('dark').props.tabIndex).toBe(0);
        expect(tile('light').props.tabIndex).toBe(-1);
        expect(tile('system').props.tabIndex).toBe(-1);

        const right = keyEvent('ArrowRight');
        await act(async () => {
          tile('dark').props.onKeyDown(right);
        });
        // The disabled tile is skipped.
        expect(onChange).toHaveBeenLastCalledWith('system');
        expect(right.preventDefault).toHaveBeenCalled();

        await act(async () => {
          tile('dark').props.onKeyDown(keyEvent('ArrowUp'));
        });
        expect(onChange).toHaveBeenLastCalledWith('light');

        await act(async () => {
          tile('light').props.onKeyDown(keyEvent('End'));
        });
        expect(onChange).toHaveBeenLastCalledWith('system');
      },
    );

    it('selects the focused tile with Space', async () => {
      const onChange = vi.fn();
      const screen = await renderScreen(
        <SelectionTiles
          variant="visual"
          options={THEME_OPTIONS}
          value={null}
          onChange={onChange}
          testIdPrefix="theme"
        />,
      );
      // With nothing selected the first enabled tile holds the tab stop.
      expect(screen.findByTestId('theme:light')!.props.tabIndex).toBe(0);
      const space = keyEvent(' ');
      await act(async () => {
        screen.findByTestId('theme:light')!.props.onKeyDown(space);
      });
      expect(onChange).toHaveBeenCalledWith('light');
      expect(space.preventDefault).toHaveBeenCalled();
    });

    it('toggles a checkbox tile with Space and leaves each one in the tab order', async () => {
      const onChange = vi.fn();
      const screen = await renderScreen(
        <SelectionTiles
          selectionMode="multiple"
          options={THEME_OPTIONS}
          value={['light']}
          onChange={onChange}
          testIdPrefix="multi"
        />,
      );
      expect(screen.findByTestId('multi:dark')!.props.tabIndex).toBeUndefined();
      await act(async () => {
        screen.findByTestId('multi:dark')!.props.onKeyDown(keyEvent(' '));
      });
      expect(onChange).toHaveBeenCalledWith(['light', 'dark']);
    });
  });
});

function PreviewMark(props: Readonly<{ testID: string }>) {
  return <React.Fragment>{React.createElement('View', { testID: props.testID })}</React.Fragment>;
}
