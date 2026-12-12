import type { ComponentProps } from 'react';
import { View } from 'react-native';
import {
  act,
  create,
  type ReactTestInstance,
  type ReactTestRenderer,
} from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

// The native host components are the platform boundary; the header's layout rule stays real.
vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Platform: { OS: 'ios' },
}));

import { HappierModalHeader } from './ModalHeader.js';

function renderHeader(
  input: Readonly<{ compact: boolean; actions: boolean }>,
): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <HappierModalHeader
        testID="header"
        title="Let Claude use a window"
        subtitle="Claude sees and acts only in what you choose."
        titleTestID="title"
        actions={input.actions ? <View testID="machine-chip" /> : undefined}
        close={<View testID="close" />}
        compact={input.compact}
      />,
    );
  });
  return renderer;
}

/** The nearest ancestor that also contains `other`: the row the two share. */
function sharedRow(
  node: ReactTestInstance,
  other: ReactTestInstance,
): ReactTestInstance {
  for (
    let current: ReactTestInstance | null = node.parent;
    current;
    current = current.parent
  ) {
    if (current.findAll((candidate) => candidate === other).length > 0)
      return current;
  }
  throw new Error('No shared ancestor.');
}

describe('modal header identity mark', () => {
  function renderWithMark(placement?: 'above'): ReactTestInstance {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <HappierModalHeader
          testID="header"
          leading={<View testID="mark" />}
          leadingPlacement={placement}
          title="Connect Hetzner"
          subtitle="Run coding sessions on Hetzner Cloud servers."
          titleTestID="title"
          subtitleTestID="subtitle"
          close={<View testID="close" />}
        />,
      );
    });
    return renderer.root;
  }

  it('stands the subtitle on the title’s text edge, in one column beside the mark', () => {
    const root = renderWithMark();
    const mark = root.findByProps({ testID: 'mark' });
    const title = root.findByProps({ testID: 'title' });
    const subtitle = root.findByProps({ testID: 'subtitle' });
    // Title and subtitle are one tight pair in a text column the mark is not part of.
    expect(sharedRow(title, subtitle).findAll((node) => node === mark)).toHaveLength(0);
    // The mark sits beside that column, not above the subtitle on the band's edge.
    expect(sharedRow(mark, title).findAll((node) => node === subtitle)).toHaveLength(1);
  });

  it('keeps the subtitle on the title’s text edge when a compact card moves its actions beneath', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <HappierModalHeader
          testID="header"
          leading={<View testID="mark" />}
          title="Connect Claude"
          subtitle="Claude and Pi will use it on every machine."
          titleTestID="title"
          subtitleTestID="subtitle"
          actions={<View testID="machine-chip" />}
          close={<View testID="close" />}
          compact
        />,
      );
    });
    const root = renderer.root;
    const mark = root.findByProps({ testID: 'mark' });
    const title = root.findByProps({ testID: 'title' });
    const subtitle = root.findByProps({ testID: 'subtitle' });
    const chip = root.findByProps({ testID: 'machine-chip' });
    expect(sharedRow(title, subtitle).findAll((node) => node === mark)).toHaveLength(0);
    expect(sharedRow(title, subtitle).findAll((node) => node === chip)).toHaveLength(0);
  });

  it('keeps a way-back control beside its title and subtitle on a wide card', () => {
    const root = renderWithMark('above');
    const row = sharedRow(root.findByProps({ testID: 'mark' }), root.findByProps({ testID: 'title' }));
    expect(row.findAll((node) => node === root.findByProps({ testID: 'subtitle' }))).toHaveLength(1);
  });
});

describe('modal header phone layout', () => {
  it('gives a compact card’s title the row with close and moves the actions and subtitle beneath it', () => {
    const root = renderHeader({ compact: true, actions: true }).root;
    const title = root.findByProps({ testID: 'title' });
    const close = root.findByProps({ testID: 'close' });
    const chip = root.findByProps({ testID: 'machine-chip' });

    const actionsRow = root.findByProps({ testID: 'header-actions-row' });
    expect(actionsRow.findAll((node) => node === chip)).toHaveLength(1);
    // Title and close share a row the actions are not part of.
    const titleRow = sharedRow(title, close);
    expect(titleRow.findAll((node) => node === chip)).toHaveLength(0);
    // The subtitle takes the full width under that row, not the title's column.
    const subtitle = root
      .findAllByType('Text' as never)
      .find(
        (node) =>
          node.props.children ===
          'Claude sees and acts only in what you choose.',
      );
    expect(subtitle).toBeDefined();
    expect(titleRow.findAll((node) => node === subtitle)).toHaveLength(0);
  });

  it('keeps title, actions and close on one row on a wide card', () => {
    const root = renderHeader({ compact: false, actions: true }).root;
    expect(root.findAllByProps({ testID: 'header-actions-row' })).toHaveLength(
      0,
    );
    const chip = root.findByProps({ testID: 'machine-chip' });
    const close = root.findByProps({ testID: 'close' });
    // The actions sit beside close in the trailing group of the title's row.
    expect(sharedRow(chip, close).props.style).toMatchObject({
      flexDirection: 'row',
    });
    const titleRow = sharedRow(chip, root.findByProps({ testID: 'title' }));
    expect(titleRow.props.style).toMatchObject({ flexDirection: 'row' });
    // A sentence beside a wide chip would be squeezed into a column: it spans the card under the title's row.
    expect(titleRow.findAll(node => node.props.children === 'Claude sees and acts only in what you choose.')).toHaveLength(0);
  });

  it.each([true, false])('keeps icon-only actions on the title’s row, and lets a long title give way to them (compact: %s)', (compact) => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <HappierModalHeader
          testID="header"
          title="Share “Quarterly planning notes for the whole company”"
          subtitle="Document"
          titleTestID="title"
          subtitleTestID="subtitle"
          actions={<View testID="copy-link" />}
          actionsFit="icons"
          close={<View testID="close" />}
          compact={compact}
        />,
      );
    });
    const root = renderer.root;
    expect(root.findAllByProps({ testID: 'header-actions-row' })).toHaveLength(0);
    const title = root.findByProps({ testID: 'title' });
    const titleRow = sharedRow(title, root.findByProps({ testID: 'copy-link' }));
    expect(titleRow.findAllByProps({ testID: 'subtitle' })).toHaveLength(0);
    const titleColumn = titleRow.children[0] as ReactTestInstance;
    expect(Object.assign({}, ...[titleColumn.props.style].flat())).toMatchObject({ flex: 1, minWidth: 0 });
  });

  it('keeps a compact card without actions on one row', () => {
    const root = renderHeader({ compact: true, actions: false }).root;
    expect(root.findAllByProps({ testID: 'header-actions-row' })).toHaveLength(0);
    const row = sharedRow(root.findByProps({ testID: 'title' }), root.findByProps({ testID: 'close' }));
    expect(row.props.testID).toBe('header');
    expect(row.props.style).toEqual(expect.arrayContaining([expect.objectContaining({ flexDirection: 'row' })]));
  });

  it('draws nothing when there is nothing to draw', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<HappierModalHeader compact />);
    });
    expect(renderer.toJSON()).toBeNull();
  });

  it('puts a compact card’s navigation above the title when the leading slot asks to stand above it', () => {
    let renderer!: ReactTestRenderer;
    const render = (leadingPlacement: 'above' | undefined) => {
      act(() => {
        renderer = create(
          <HappierModalHeader
            testID="header"
            title="Registries"
            subtitle="Where Browse looks for skills."
            titleTestID="title"
            leading={<View testID="back" />}
            {...(leadingPlacement ? { leadingPlacement } : {})}
            close={<View testID="close" />}
            compact
          />,
        );
      });
      const root = renderer.root;
      return { title: root.findByProps({ testID: 'title' }), back: root.findByProps({ testID: 'back' }), close: root.findByProps({ testID: 'close' }) };
    };
    const beside = render(undefined);
    // Without the request the leading slot is a mark: it shares the title's column.
    expect(sharedRow(beside.back, beside.title).findAll((node) => node === beside.close)).toHaveLength(0);
    const above = render('above');
    // The way back shares the first row with close; the title takes its own line under that row.
    expect(sharedRow(above.back, above.close).findAll((node) => node === above.title)).toHaveLength(0);
  });
});

describe('modal header question presentation', () => {
  function renderQuestion(extra: Partial<ComponentProps<typeof HappierModalHeader>> = {}) {
    const rendered: Array<{ role: string; presentation: string }> = [];
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <HappierModalHeader
          presentation="question"
          testID="head"
          title="How should it build?"
          subtitle="Set from what Railpack found."
          titleTestID="title"
          top={<View testID="steps" />}
          backdrop={<View testID="texture" />}
          close={<View testID="close" />}
          renderText={(input) => {
            rendered.push({ role: input.role, presentation: input.presentation });
            return <View testID={input.testID ?? `text-${input.role}`} />;
          }}
          {...extra}
        />,
      );
    });
    return { root: renderer.root, rendered };
  }

  it('asks the host to draw the question and its lead as a question, never as a band title', () => {
    const { rendered } = renderQuestion();
    expect(rendered).toEqual([
      { role: 'title', presentation: 'question' },
      { role: 'subtitle', presentation: 'question' },
    ]);
  });

  it('stacks the top slot above a centred title column, with close out of that column', () => {
    const { root } = renderQuestion();
    const top = root.findByProps({ testID: 'head-top' });
    const title = root.findByProps({ testID: 'title' });
    const close = root.findByProps({ testID: 'close' });
    // Top slot and title are separate rows of one column; the slot's content is centred.
    expect(top.findAll((node) => node === title)).toHaveLength(0);
    expect(top.props.style).toMatchObject({ alignItems: 'center' });
    expect(sharedRow(title, root.findByProps({ testID: 'text-subtitle' })).props.style)
      .toMatchObject({ alignItems: 'center' });
    // Close floats in the corner instead of sharing (and off-centring) the title's row.
    const closeSlot = root.findByProps({ testID: 'head-close-slot' });
    expect(closeSlot.findAll((node) => node === close)).toHaveLength(1);
    expect(closeSlot.props.style).toMatchObject({ position: 'absolute' });
    expect(sharedRow(close, title).props.testID).toBe('head');
  });

  it('lays the host texture behind the head without taking input', () => {
    const { root } = renderQuestion();
    const backdrop = root.findByProps({ testID: 'head-backdrop' });
    expect(backdrop.findAll((node) => node.props.testID === 'texture')).toHaveLength(1);
    expect(backdrop.props.pointerEvents).toBe('none');
    expect(backdrop.props.style).toMatchObject({ position: 'absolute', top: 0 });
  });

  it('draws a head that only has its top slot (a result line before its title arrives)', () => {
    const { root } = renderQuestion({ title: undefined, subtitle: undefined, close: undefined, backdrop: undefined });
    expect(root.findAllByProps({ testID: 'head-top' })).toHaveLength(1);
  });

  it('keeps the band layout when no presentation is asked for', () => {
    const { root, rendered } = renderQuestion({ presentation: undefined });
    expect(root.findAllByProps({ testID: 'head-top' })).toHaveLength(0);
    expect(root.findAllByProps({ testID: 'head-backdrop' })).toHaveLength(0);
    expect(rendered.every((entry) => entry.presentation === 'band')).toBe(true);
  });
});
