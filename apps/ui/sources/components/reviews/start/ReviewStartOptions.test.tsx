import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { View } from 'react-native';
import { Item } from '@/components/ui/lists/Item';
import { renderScreen } from '@/dev/testkit';

import { resolveReviewWalkthroughPlan } from '@/sync/domains/reviews/reviewWalkthroughPlan';
import { reviewReviewersForEngineIdsV1 } from '@happier-dev/protocol/reviews/reviewStart';

import { ReviewStartOptions, type ReviewStartThen } from './ReviewStartOptions';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
// The narrator menu's portal is a platform boundary; the field and its choices stay real.
vi.mock('@/components/ui/popover', async (importOriginal) => {
  const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
  return createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' });
});

const ENGINES = [
  { engineId: 'claude', label: 'Claude Code', enabled: true, structuredNarration: true },
  { engineId: 'codex', label: 'Codex', enabled: true, structuredNarration: true },
];

function Harness(
  props: Readonly<{
    narration?: boolean;
    engines?: typeof ENGINES;
    improvable?: boolean;
    onNarrator?: (engineId: string) => void;
    onChange?: (
      state: Readonly<{
        then: ReviewStartThen;
        walkthrough: boolean;
      }>,
    ) => void;
  }>,
) {
  const [then, setThen] = React.useState<ReviewStartThen>('report');
  const [walkthrough, setWalkthrough] = React.useState(false);
  const [narratorEngineId, setNarratorEngineId] = React.useState<string | null>(null);
  React.useEffect(() => {
    props.onChange?.({ then, walkthrough });
  }, [props, then, walkthrough]);
  // The host's one narrator policy: one Codex reviewer, which writes its own walkthrough unless changed.
  const plan = resolveReviewWalkthroughPlan({ engines: props.engines ?? ENGINES, reviewers: reviewReviewersForEngineIdsV1(['codex']),
    walkthrough, narratorEngineId });
  return (
    <ReviewStartOptions
      narrator={props.narration ? { plan,
        onSelect: (engineId) => { setNarratorEngineId(engineId); props.onNarrator?.(engineId); } } : null}
      then={then}
      onThenChange={setThen}
      improvable={props.improvable}
      walkthrough={walkthrough}
      onWalkthroughChange={setWalkthrough}
    />
  );
}

describe('ReviewStartOptions', () => {
  it('names on the folded Advanced row exactly what stands inside it', async () => {
    const base = { then: 'report' as const, onThenChange: null, walkthrough: false, onWalkthroughChange: () => undefined };
    const detail = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAllByType(Item)
      .find((node) => node.props.testID === 'review-start-advanced:header')?.props.detail;
    const screen = await renderScreen(<ReviewStartOptions {...base} credentials={<View testID="keys" />}
      more={{ label: 'Report to this session', content: <View testID="report" /> }} onSaveAsWorkflow={() => undefined} />);
    expect(detail(screen)).toBe('Keys and accounts · Report to this session · Save as workflow');
    await screen.update(<ReviewStartOptions {...base} credentials={null}
      more={{ label: 'Report to this session', content: <View testID="report" /> }} />);
    expect(detail(screen)).toBe('Report to this session');
    await screen.pressByTestIdAsync('review-start-advanced:header');
    expect(screen.findByTestId('report')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain('Keys and accounts');
    await screen.unmount();
  });

  it('only counts when asked, reports the result, and stops on request or close', async () => {
    const calls: AbortSignal[] = [];
    let finish: (value: { count: number; unit: 'files' }) => void = () => undefined;
    let fail: (error: Error) => void = () => undefined;
    const run = (signal: AbortSignal) => {
      calls.push(signal);
      return new Promise<{ count: number; unit: 'files' }>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
    };
    const form = (requestKey: string) => <ReviewStartOptions then="report" onThenChange={null}
      walkthrough={false} onWalkthroughChange={() => undefined}
      counts={[{ id: 'fixture', engine: 'Reviewer', requestKey, run: signal => run(signal) }]} />;
    const screen = await renderScreen(form('original'));
    expect(calls).toHaveLength(0);
    await screen.pressByTestIdAsync('review-start-advanced:header');
    expect(calls).toHaveLength(0);
    await screen.pressByTestIdAsync('review-start-count:fixture');
    await screen.update(form('original'));
    expect(calls[0]?.aborted).toBe(false);
    finish({ count: 4975, unit: 'files' });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('4,975 files'));
    await screen.update(form('original'));
    expect(screen.getTextContent()).toContain('4,975 files');
    await screen.update(form('changed'));
    expect(screen.getTextContent()).not.toContain('4,975 files');
    await screen.pressByTestIdAsync('review-start-count:fixture');
    await screen.pressByTestIdAsync('review-start-count:fixture');
    expect(calls[1]?.aborted).toBe(true);
    expect(screen.getTextContent()).toContain('Count stopped');
    await screen.pressByTestIdAsync('review-start-count:fixture');
    fail(new Error('offline'));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('offline'));
    await screen.pressByTestIdAsync('review-start-count:fixture');
    await screen.unmount();
    expect(calls[3]?.aborted).toBe(true);
  });

  it('keeps Then and Walk me through it, and draws no Advanced while it would hold nothing', async () => {
    const states: Readonly<{ then: string; walkthrough: boolean }>[] = [];
    const screen = await renderScreen(
      <Harness onChange={(state) => states.push(state)} />,
    );
    expect(screen.findByTestId('review-start-advanced:header')).toBeNull();
    await screen.pressByTestIdAsync('review-start-then:fix');
    await screen.pressByTestIdAsync('review-start-walkthrough');
    expect(states.at(-1)).toMatchObject({ then: 'fix', walkthrough: true });
    await screen.unmount();
  });

  it('offers fixing and reviewing again only where a reviewer can read each fix by itself', async () => {
    const states: Readonly<{ then: string }>[] = [];
    const screen = await renderScreen(<Harness improvable onChange={state => states.push(state)} />);
    await screen.pressByTestIdAsync('review-start-then:improve');
    expect(states.at(-1)).toMatchObject({ then: 'improve' });
    expect(screen.findAllByType(Item).filter(row => row.props.accessibilityRole === 'radio' && row.props.accessibilityChecked)
      .map(row => row.props.testID)).toEqual(['review-start-then:improve']);
    await screen.update(<Harness />);
    expect(screen.findByTestId('review-start-then:improve')).toBeNull();
    await screen.unmount();
  });

  it('says beside the choice that a walkthrough nobody can write is left out, and asks for no narrator', async () => {
    const screen = await renderScreen(<Harness narration engines={[{ ...ENGINES[1]!, structuredNarration: false }]} />);
    const line = () => screen.findAllByType(Item).find(node => node.props.testID === 'review-start-walkthrough')?.props.subtitle;
    const offered = line();
    await screen.pressByTestIdAsync('review-start-walkthrough');
    expect(line()).toBe('None of these engines can write a walkthrough, so this review starts without one.');
    expect(screen.findByTestId('review-start-advanced:header')).toBeNull();
    await screen.pressByTestIdAsync('review-start-walkthrough');
    expect(line()).toBe(offered);
    await screen.unmount();
  });

  it('offers the narrator in Advanced whenever Walk me through it is on, for any roster', async () => {
    const chosen: string[] = [];
    const screen = await renderScreen(<Harness narration onNarrator={(engineId) => chosen.push(engineId)} />);
    // Advanced comes with the narrator it asks for, and its folded row names it.
    expect(screen.findByTestId('review-start-advanced:header')).toBeNull();
    await screen.pressByTestIdAsync('review-start-walkthrough');
    expect(screen.getTextContent()).toContain('Narrator');
    await screen.pressByTestIdAsync('review-start-advanced:header');
    expect(screen.findByTestId('review-start-narrator.trigger')).not.toBeNull();
    expect(screen.getTextContent()).toContain('Codex');
    await screen.pressByTestIdAsync('review-start-narrator.trigger');
    await vi.waitFor(() => expect(screen.findAllHostsByTestId('review-start-narrator:claude').length).toBeGreaterThan(0));
    await screen.pressByTestIdAsync('review-start-narrator:claude');
    await vi.waitFor(() => expect(chosen).toEqual(['claude']));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Claude Code'));
    await screen.unmount();
  });
});
