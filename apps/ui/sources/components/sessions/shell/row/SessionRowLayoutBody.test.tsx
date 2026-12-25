import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { View } from 'react-native';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { Text } from '@/components/ui/text/Text';
import { resolveSessionRowLayout } from '@/components/ui/lists/collection/collectionDisplaySettings';

const { SessionRowLayoutBody } = await import('./SessionRowLayoutBody');

afterEach(() => standardCleanup());

const CALM = resolveSessionRowLayout({ preset: 'calm' });

async function renderRow(
  parts: React.ComponentProps<typeof SessionRowLayoutBody>['parts'],
  options: Readonly<{ layout?: typeof CALM; detailEnd?: React.ReactNode }> = {},
) {
  return renderScreen(
    <SessionRowLayoutBody
      layout={options.layout ?? CALM}
      detailEnd={options.detailEnd}
      density="compact"
      title={<Text testID="title">Release captain</Text>}
      status={<View testID="status" />}
      parts={parts}
      trailingProps={{ testID: 'trail' }}
    />,
  );
}

function insideTrailing(
  screen: Awaited<ReturnType<typeof renderRow>>,
  testID: string,
): boolean {
  for (let node = screen.findByTestId(testID); node; node = node.parent) {
    if (node.props?.testID === 'trail:rest' || node.props?.testID === 'trail')
      return true;
  }
  return false;
}

/** The nearest ancestor of `testID` that also holds `other`: the row's line when both share one. */
function sharesLineWith(
  screen: Awaited<ReturnType<typeof renderRow>>,
  testID: string,
  other: string,
  not: string,
): boolean {
  for (let node = screen.findByTestId(testID); node; node = node.parent) {
    if (node.findAll((child) => child.props?.testID === other).length > 0)
      return node.findAll((child) => child.props?.testID === not).length === 0;
  }
  return false;
}

const MARK = <Text testID="mark">Release train: Thursday</Text>;

describe('SessionRowLayoutBody', () => {
  // Tree specimen 2026-12-10: a lead with reports and no current work drew "2/6" alone on a second line.
  it('ends the title row with the count when nothing else would share its line', async () => {
    const screen = await renderRow({
      progress: <Text testID="count">2/6</Text>,
    });
    expect(screen.findByTestId('count')).not.toBeNull();
    expect(insideTrailing(screen, 'count')).toBe(true);
  });

  it('gives a count of working Agents no line of its own either, alone or beside the progress count', async () => {
    const layout = { ...CALM, middle: ['currentWork', 'spacer', 'agents', 'progress'] as const satisfies readonly string[],
      hidden: CALM.hidden.filter((slot) => slot !== 'agents') };
    const agents = <Text testID="agents">2 agents</Text>;
    const alone = await renderRow({ agents }, { layout: { ...layout, middle: [...layout.middle] } });
    expect(insideTrailing(alone, 'agents')).toBe(true);
    const both = await renderRow({ agents, progress: <Text testID="count">2/6</Text> }, { layout: { ...layout, middle: [...layout.middle] } });
    expect(insideTrailing(both, 'agents')).toBe(true);
    expect(insideTrailing(both, 'count')).toBe(true);
  });

  it('keeps the count at the end of its line when the line also says what the work is doing', async () => {
    const screen = await renderRow({
      progress: <Text testID="count">2/6</Text>,
      currentWork: <Text testID="work">Rendering 12 of 30</Text>,
    });
    expect(screen.findByTestId('count')).not.toBeNull();
    expect(insideTrailing(screen, 'count')).toBe(false);
    expect(insideTrailing(screen, 'work')).toBe(false);
  });

  // COMPETITOR-1118 H10: a plugin's declared row mark was dropped by every layout, though its accessible name spoke it.
  it('ends the last detail line of every layout that has one with a plugin mark', async () => {
    const calm = await renderRow({
      currentWork: <Text testID="work">Rendering 12 of 30</Text>,
      progress: <Text testID="count">2/6</Text>,
    }, { detailEnd: MARK });
    expect(sharesLineWith(calm, 'mark', 'count', 'title')).toBe(true);

    const detailed = await renderRow({
      currentWork: <Text testID="work">Rendering 12 of 30</Text>,
      changes: <Text testID="changes">+12 -3</Text>,
    }, { layout: resolveSessionRowLayout({ preset: 'detailed' }), detailEnd: MARK });
    expect(sharesLineWith(detailed, 'mark', 'changes', 'work')).toBe(true);
  });

  it('keeps the count on its line when a plugin mark shares it', async () => {
    const screen = await renderRow({ progress: <Text testID="count">2/6</Text> }, { detailEnd: MARK });
    expect(insideTrailing(screen, 'count')).toBe(false);
    expect(sharesLineWith(screen, 'mark', 'count', 'title')).toBe(true);
  });

  it('leaves a one-line layout to its title', async () => {
    const screen = await renderRow({ progress: <Text testID="count">2/6</Text> },
      { layout: resolveSessionRowLayout({ preset: 'compact' }), detailEnd: MARK });
    expect(screen.findAllByTestId('mark')).toHaveLength(0);
  });
});
