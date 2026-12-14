// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Text, View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  measureWebLayout,
  type WebLayoutMeasurement,
} from '@/dev/testkit/render/measureWebLayout';

/** The transcript's selection marks and tint as a browser lays them out (owner decision A, 2026-12-02). */

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

const MESSAGE_GAP = 22;

/**
 * The same two-message transcript twice, one at rest and one selecting its second message, measured in one browser
 * pass. Each cell contains its paint (`contain: content`, as the list's cells do) and holds the reading column
 * centred at its max width with an agent message (flush text, its band below). The first cell also draws the second
 * message's tint lead, as the row shell does for its newer row.
 */
async function measureRestingAndSelecting(
  width: number,
  placement: 'beside' | 'band',
): Promise<WebLayoutMeasurement> {
  const {
    MessageSelectionCheckbox,
    MessageSelectionLeadAboveProvider,
    MessageSelectionMarkPlacementProvider,
    MessageSelectionTintLead,
  } = await import('./MessageSelectionCheckbox');
  const { TranscriptMessageSelectionProvider, useTranscriptSelectionActions } =
    await import('./TranscriptMessageSelectionContext');
  const { useTranscriptMarkdownTextStyle } =
    await import('../transcriptMarkdownTypography');
  // The transcript body's own metrics, which the mark centres itself on.
  function BodyText(props: { testID: string; children: string }) {
    return (
      <Text testID={props.testID} style={useTranscriptMarkdownTextStyle()}>
        {props.children}
      </Text>
    );
  }
  function EnterSelection(props: { messageId: string }) {
    const actions = useTranscriptSelectionActions();
    React.useEffect(
      () => actions.enter(props.messageId),
      [actions, props.messageId],
    );
    return null;
  }
  const message = (list: string, id: string, text: string) => (
    <View style={{ width: '100%', maxWidth: 850, alignSelf: 'center' }}>
      <View
        testID={`${list}-row-${id}`}
        style={{
          marginHorizontal: 16,
          paddingBottom: MESSAGE_GAP,
          position: 'relative',
        }}
      >
        <MessageSelectionCheckbox
          messageId={id}
          role="assistant"
          previewText={text}
          edge="flush"
          testID={`${list}-check-${id}`}
        />
        <BodyText testID={`${list}-text-${id}`}>{text}</BodyText>
      </View>
    </View>
  );
  const transcript = (list: 'rest' | 'sel') => (
    <TranscriptMessageSelectionProvider
      sessionId={`s-${list}`}
      eligibleMessageIdsInOrder={['m1', 'm2']}
    >
      {list === 'sel' ? <EnterSelection messageId="m2" /> : null}
      <View testID={`${list}-list`} style={{ width, height: 200 }}>
        <View testID={`${list}-cell-m1`} style={{ position: 'relative' }}>
          <MessageSelectionTintLead messageId="m2" testID={`${list}-lead-m2`} />
          {message(list, 'm1', 'Switching tabs rewrites the query string.')}
        </View>
        <View testID={`${list}-cell-m2`} style={{ position: 'relative' }}>
          {/* The row shell says the cell above draws this row's tint top. */}
          <MessageSelectionLeadAboveProvider value>
            {message(list, 'm2', 'I keyed the sheet by route.')}
          </MessageSelectionLeadAboveProvider>
        </View>
      </View>
    </TranscriptMessageSelectionProvider>
  );
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MessageSelectionMarkPlacementProvider value={placement}>
        {transcript('rest')}
        {transcript('sel')}
      </MessageSelectionMarkPlacementProvider>,
    );
  });
  for (const cell of Array.from(
    host.querySelectorAll<HTMLElement>('[data-testid*="-cell-"]'),
  ))
    cell.style.contain = 'content';
  return measureWebLayout(host, { viewport: { width, height: 600 } });
}

/** Every row's and text's box relative to its own transcript's top: what entering selection must not move. */
function offsets(layout: WebLayoutMeasurement, list: 'rest' | 'sel') {
  const top = layout.rect(`${list}-list`).top;
  return ['cell-m1', 'cell-m2', 'row-m1', 'row-m2', 'text-m1', 'text-m2'].map(
    (id) => {
      const rect = layout.rect(`${list}-${id}`);
      return [id, rect.top - top, rect.bottom - top, rect.left, rect.right];
    },
  );
}

describe('transcript selection marks and tint, as a browser lays them out', () => {
  it('wide: the mark sits beside the first line and the tint reaches 8 px around the text, with zero shift', async () => {
    const layout = await measureRestingAndSelecting(1024, 'beside');

    // Entering selection moves nothing.
    expect(offsets(layout, 'sel')).toEqual(offsets(layout, 'rest'));
    expect(layout.rects.get('rest-check-m2')).toBeUndefined();

    const text = layout.rect('sel-text-m2');
    const mark = layout.rect('sel-check-m2');
    // Beside the first line (the message is one line): past the text's edge, centred on that line.
    expect(mark.left).toBeGreaterThanOrEqual(text.right);
    expect(
      Math.abs((mark.top + mark.bottom) / 2 - (text.top + text.bottom) / 2),
    ).toBeLessThanOrEqual(1);
    // Inside the cell, so the cell's paint containment never cuts it.
    expect(mark.right).toBeLessThanOrEqual(layout.rect('sel-cell-m2').right);

    // The tint: the previous cell paints its top, the row paints the rest, 8 px above and below the text.
    const lead = layout.rect('sel-lead-m2');
    const tint = layout.rect('sel-check-m2:tint');
    expect(lead.bottom).toBe(layout.rect('sel-cell-m1').bottom);
    expect(tint.top).toBe(layout.rect('sel-cell-m2').top);
    expect(text.top - lead.top).toBe(8);
    expect(tint.bottom - text.bottom).toBe(8);
    expect(lead.left).toBe(tint.left);
    expect(lead.right).toBe(tint.right);
    // The mark reads inside the tint; the text keeps its gutter on the other side.
    expect(mark.right).toBeLessThanOrEqual(tint.right);
    expect(text.left - tint.left).toBe(10);

    // An unselected message draws no tint.
    expect(layout.rects.get('sel-check-m1:tint')).toBeUndefined();
  }, 240_000);

  it('phone and narrow panes keep the band: the mark under the text, no lead above the tint', async () => {
    const layout = await measureRestingAndSelecting(390, 'band');

    expect(offsets(layout, 'sel')).toEqual(offsets(layout, 'rest'));
    const text = layout.rect('sel-text-m2');
    const mark = layout.rect('sel-check-m2');
    // The mark (centred in its press target) sits in the band under the text.
    expect((mark.top + mark.bottom) / 2).toBeGreaterThan(text.bottom);
    expect(layout.rects.get('sel-lead-m2')).toBeUndefined();
    expect(layout.rect('sel-check-m2:tint').top).toBe(
      layout.rect('sel-cell-m2').top,
    );
  }, 240_000);
});

describe('resolveMessageSelectionMarkPlacement', () => {
  it('puts the mark beside the text only where the reading column leaves room for it', async () => {
    const { resolveMessageSelectionMarkPlacement } =
      await import('./MessageSelectionCheckbox');
    const space = { s16: 16 };
    expect(
      resolveMessageSelectionMarkPlacement({
        listWidthPx: 1024,
        contentMaxWidthPx: 850,
        space,
      }),
    ).toBe('beside');
    expect(
      resolveMessageSelectionMarkPlacement({
        listWidthPx: 390,
        contentMaxWidthPx: 850,
        space,
      }),
    ).toBe('band');
    expect(
      resolveMessageSelectionMarkPlacement({
        listWidthPx: 1440,
        contentMaxWidthPx: Number.POSITIVE_INFINITY,
        space,
      }),
    ).toBe('band');
    expect(
      resolveMessageSelectionMarkPlacement({
        listWidthPx: 880,
        contentMaxWidthPx: 850,
        space,
      }),
    ).toBe('band');
  });
});
