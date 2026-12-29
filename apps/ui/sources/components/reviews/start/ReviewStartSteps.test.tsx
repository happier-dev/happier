import * as React from 'react';
import { act } from 'react-test-renderer';
import { Dimensions, Text } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import type {
  ReviewReviewerSelectionV1,
} from '@happier-dev/protocol/reviews/reviewStart';

import { renderScreen } from '@/dev/testkit';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { createReviewTryItStep, type ReviewDraftStep as ReviewStepV1 } from './reviewTryItDraft';
import {
  ReviewStartSteps,
  type ReviewStartReviewerPresentation,
} from './ReviewStartSteps';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

const engine = (engineId: string): ReviewReviewerSelectionV1 => ({
  kind: 'engine',
  engineId,
});
const session = (sessionId: string): ReviewReviewerSelectionV1 => ({
  kind: 'session',
  session: { serverId: 'home', sessionId },
});

const NAMES: Readonly<Record<string, string>> = {
  coderabbit: 'CodeRabbit',
  deepsec: 'DeepSec',
  claude: 'Claude',
  codex: 'Codex',
  s1: 'Fix settings session',
};

function present(
  reviewer: ReviewReviewerSelectionV1,
): ReviewStartReviewerPresentation {
  const id =
    reviewer.kind === 'engine'
      ? reviewer.engineId
      : reviewer.kind === 'session'
        ? reviewer.session.sessionId
        : 'person';
  return {
    name: NAMES[id] ?? id,
    mark: null,
    canReadTranscript: reviewer.kind !== 'person' && id !== 'coderabbit',
    warning: id === 'coderabbit' ? 'CodeRabbit needs an API key' : null,
  };
}

function Harness(
  props: Readonly<{
    initial: readonly ReviewStepV1[];
    transcriptAvailable?: boolean;
    focusInComposer?: boolean;
    offersTryIt?: boolean;
    onSteps?: (steps: readonly ReviewStepV1[]) => void;
    onWhoDemandChange?: (demanded: boolean) => void;
  }>,
) {
  const [steps, setSteps] = React.useState<readonly ReviewStepV1[]>(
    props.initial,
  );
  return (
    <ReviewStartSteps
      steps={steps}
      onWhoDemandChange={props.onWhoDemandChange}
      onStepsChange={(next) => {
        setSteps(next);
        props.onSteps?.(next);
      }}
      presentReviewer={present}
      renderWho={(stepIndex) => (
        <Text testID={`who:${stepIndex}`}>{`who list ${stepIndex + 1}`}</Text>
      )}
      transcriptAvailable={props.transcriptAvailable ?? false}
      focusInComposer={props.focusInComposer}
      renderTryIt={props.offersTryIt ? stepIndex => <Text testID={`try-it:${stepIndex}`}>shared</Text> : undefined}
    />
  );
}

const TWO_STEPS: readonly ReviewStepV1[] = [
  {
    kind: 'review',
    reviewers: [engine('coderabbit'), engine('deepsec')],
    instructions: '',
  },
  {
    kind: 'verify',
    reviewers: [engine('claude'), engine('codex'), session('s1')],
    instructions: '',
  },
];

describe('ReviewStartSteps', () => {
  it('opens compact Focus for only the chosen step and retains both edits', async () => {
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
    const seen: (readonly ReviewStepV1[])[] = [];
    const screen = await renderScreen(<Harness initial={TWO_STEPS} onSteps={steps => seen.push(steps)} />);
    try {
      await screen.pressByTestIdAsync('review-start-step:1:header');
      expect(screen.findHostByTestId('review-start-step:0:focus')).toBeNull();
      expect(screen.findHostByTestId('review-start-step:1:focus')).toBeNull();
      await screen.pressByTestIdAsync('review-start-step:0:focus-toggle');
      screen.changeTextByTestId('review-start-step:0:focus', 'Inspect the reconnect');
      await screen.pressByTestIdAsync('review-start-step:0:focus-toggle');
      await screen.pressByTestIdAsync('review-start-step:1:focus-toggle');
      screen.changeTextByTestId('review-start-step:1:focus', 'Verify the fallback');
      await screen.pressByTestIdAsync('review-start-step:1:focus-toggle');
      await screen.pressByTestIdAsync('review-start-step:0:focus-toggle');
      expect(screen.findHostByTestId('review-start-step:0:focus')?.props.value).toBe('Inspect the reconnect');
      expect(screen.findHostByTestId('review-start-step:1:focus')).toBeNull();
      expect(seen.at(-1)?.map(step => step.instructions)).toEqual(['Inspect the reconnect', 'Verify the fallback']);
    } finally {
      await screen.unmount();
      dimensions.mockRestore();
    }
  });

  it('leaves a lone step’s Focus to the composer that asks it, and asks each step once there are several', async () => {
    const lone = [TWO_STEPS[0]!];
    const alone = await renderScreen(<Harness initial={lone} />);
    expect(alone.findHostByTestId('review-start-step:0:focus')).not.toBeNull();
    await alone.unmount();
    const screen = await renderScreen(<Harness initial={lone} focusInComposer />);
    expect(screen.findHostByTestId('review-start-step:0:focus')).toBeNull();
    await screen.pressByTestIdAsync('review-start-add-step');
    expect(screen.findHostByTestId('review-start-step:0:focus')).not.toBeNull();
    expect(screen.findHostByTestId('review-start-step:1:focus')).not.toBeNull();
    await screen.unmount();
    // A Focus already written stays in sight: it outranks the composer's words.
    const written = await renderScreen(<Harness initial={[{ ...lone[0]!, instructions: 'Check sign-in' }]} focusInComposer />);
    expect(written.findHostByTestId('review-start-step:0:focus')?.props.value).toBe('Check sign-in');
    await written.unmount();
  });

  it('opens the first step and folds later ones to their reviewers, instruction and chevron', async () => {
    const screen = await renderScreen(<Harness initial={TWO_STEPS} />);
    expect(screen.findByTestId('who:0')).not.toBeNull();
    expect(screen.findByTestId('who:1')).toBeNull();
    const text = screen.getTextContent();
    expect(text).toContain('Step 2 · Double-check');
    expect(text).toContain('Checks the findings from step 1');
    expect(text).toContain('Claude, Codex, Fix settings session');
    await screen.unmount();
  });

  it("opens a folded step without folding its peers, and says a folded step's warning", async () => {
    const demand = vi.fn();
    const screen = await renderScreen(
      <Harness
        onWhoDemandChange={demand}
        initial={[
          { ...TWO_STEPS[1]!, kind: 'review' },
          { ...TWO_STEPS[0]!, kind: 'verify' },
        ]}
      />,
    );
    expect(screen.getTextContent()).toContain('CodeRabbit needs an API key');
    await screen.pressByTestIdAsync('review-start-step:1:header');
    expect(screen.findByTestId('who:0')).not.toBeNull();
    expect(screen.findByTestId('who:1')).not.toBeNull();
    await screen.pressByTestIdAsync('review-start-step:0:header');
    // The body folds away over the disclosure's motion; the header says the state at once.
    expect(screen.findByTestId('review-start-step:0:header')?.props.accessibilityState).toEqual({ expanded: false });
    expect(screen.findByTestId('review-start-step:1:header')?.props.accessibilityState).toEqual({ expanded: true });
    expect(demand.mock.calls.map(([value]) => value)).toEqual([true]);
    await screen.pressByTestIdAsync('review-start-step:1:header');
    expect(demand.mock.calls.map(([value]) => value)).toEqual([true, false]);
    await screen.pressByTestIdAsync('review-start-step:0:header');
    expect(demand.mock.calls.map(([value]) => value)).toEqual([true, false, true]);
    await screen.unmount();
  });

  it('adds a step that checks the previous findings and opens it, leaving open steps open', async () => {
    const seen: (readonly ReviewStepV1[])[] = [];
    const screen = await renderScreen(
      <Harness initial={TWO_STEPS} onSteps={(steps) => seen.push(steps)} />,
    );
    expect(screen.getTextContent()).toContain(
      'Runs after step 2, on its findings or the same changes',
    );
    await screen.pressByTestIdAsync('review-start-add-step');
    expect(seen.at(-1)).toEqual([
      ...TWO_STEPS,
      { kind: 'verify', reviewers: [], instructions: '' },
    ]);
    expect(screen.findByTestId('who:0')).not.toBeNull();
    expect(screen.findByTestId('who:2')).not.toBeNull();
    expect(screen.getTextContent()).toContain(
      'Runs after step 3, on its findings or the same changes',
    );
    await screen.unmount();
  });

  it('writes the Focus into its own step only', async () => {
    const seen: (readonly ReviewStepV1[])[] = [];
    const screen = await renderScreen(
      <Harness initial={TWO_STEPS} onSteps={(steps) => seen.push(steps)} />,
    );
    screen.changeTextByTestId('review-start-step:0:focus', 'The modal remount');
    expect(seen.at(-1)?.map((step) => step.instructions)).toEqual([
      'The modal remount',
      '',
    ]);
    await screen.unmount();
  });

  it("offers the transcript to a Session subject and keeps the choice on the selected reviewer", async () => {
    const person: ReviewReviewerSelectionV1 = { kind: 'person', principal: { kind: 'account', accountId: 'mika' }, required: true };
    const mixed: readonly ReviewStepV1[] = [
      {
        kind: 'review',
        reviewers: [engine('coderabbit'), session('s1'), person],
        instructions: '',
      },
    ];
    const without = await renderScreen(<Harness initial={mixed} />);
    expect(without.findByTestId('review-start-step:0:transcript:1')).toBeNull();
    await without.unmount();

    // People read the Review, not a prompt: a step of only people has nothing to pass the transcript to.
    const peopleOnly = await renderScreen(
      <Harness initial={[{ kind: 'review', reviewers: [person], instructions: '' }]} transcriptAvailable />,
    );
    expect(peopleOnly.findByTestId('review-start-step:0:transcript:1')).toBeNull();
    await peopleOnly.unmount();

    const seen: (readonly ReviewStepV1[])[] = [];
    const screen = await renderScreen(
      <Harness
        initial={mixed}
        transcriptAvailable
        onSteps={(steps) => seen.push(steps)}
      />,
    );
    expect(screen.getTextContent()).toContain(
      'Include the session’s transcript',
    );
    const readerToggle = screen.findByTestId('review-start-step:0:transcript:1')
      ? 'review-start-step:0:transcript:1' : 'review-start-step:0:transcript';
    await screen.pressByTestIdAsync(readerToggle);
    expect(seen.at(-1)?.[0]?.reviewers).toEqual([
      engine('coderabbit'),
      { ...session('s1'), includeSessionTranscript: true },
      person,
    ]);
    expect(screen.findByTestId('review-start-step:0:transcript:0')).toBeNull();
    await screen.pressByTestIdAsync(readerToggle);
    expect(seen.at(-1)?.[0]?.reviewers).toEqual([
      { kind: 'engine', engineId: 'coderabbit' },
      session('s1'),
      person,
    ]);
    await screen.unmount();
  });

  it('keeps the expanded step menu outside its disclosure button and opens it without folding the step', async () => {
    const browser = await installBrowserRuntimeForTests({ url: 'https://review-start.test/' });
    const portal = installReactDomPortalBoundaryForTests();
    const screen = await renderScreen(<Harness initial={TWO_STEPS} />);
    try {
      await screen.pressByTestIdAsync('review-start-step:1:header');
      const header = screen.findAllHostsByTestId('review-start-step:1:header')
        .find(node => node.props.role === 'button');
      expect(header).toBeDefined();
      expect(header!.findAll(node => typeof node.type === 'string'
        && node.props.testID === 'review-start-step:1:menu')).toHaveLength(0);
      await screen.pressByTestIdAsync('review-start-step:1:menu');
      expect(screen.findByProps({ testID: 'review-start-step:1:menu:list' }).props.open).toBe(true);
      expect(screen.findByTestId('review-start-step:1:header')?.props.accessibilityState).toEqual({ expanded: true });
      expect(screen.findByTestId('who:0')).not.toBeNull();
      expect(screen.findByTestId('who:1')).not.toBeNull();
    } finally {
      await screen.unmount();
      portal.restore();
      browser.restore();
    }
  });

  it("removes a later step from its menu and keeps the first step's kind fixed", async () => {
    const seen: (readonly ReviewStepV1[])[] = [];
    const screen = await renderScreen(
      <Harness initial={TWO_STEPS} onSteps={(steps) => seen.push(steps)} />,
    );
    expect(screen.findByTestId('review-start-step:0:menu')).toBeNull();
    await screen.pressByTestIdAsync('review-start-step:1:header');
    const menu = screen.findByProps({ testID: 'review-start-step:1:menu:list' });
    const items = menu.props.items as readonly Readonly<{ id: string }>[];
    expect(items.map((item) => item.id)).toEqual(['verify', 'review', 'remove']);
    await act(async () => {
      (menu.props.onSelect as (id: string) => void)('remove');
    });
    expect(seen.at(-1)).toEqual([TWO_STEPS[0]]);
    await screen.unmount();
  });

  it('offers one Try it step beside another review, with its own words and line', async () => {
    const seen: (readonly ReviewStepV1[])[] = [];
    const screen = await renderScreen(<Harness initial={[TWO_STEPS[0]!]} offersTryIt onSteps={steps => seen.push(steps)} />);
    expect(screen.getTextContent()).toContain('Try it, or another review');
    const add = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'review-start-add-step:list')!;
    await screen.pressByTestIdAsync('review-start-add-step');
    expect(add().props.open).toBe(true);
    await act(async () => { add().props.onSelect('try'); });
    expect(seen.at(-1)).toEqual([TWO_STEPS[0], createReviewTryItStep()]);
    expect(screen.getTextContent()).toContain('Step 2 · Try it');
    expect(screen.findHostByTestId('try-it:1')).not.toBeNull();
    expect(screen.findHostByTestId('try-it:0')).toBeNull();
    expect(add().props.items.map((item: { id: string }) => item.id)).toEqual(['verify', 'review']);
    await screen.unmount();
  });

  it('becomes Run QA when the reviewers go, and takes a review back in front', async () => {
    const seen: (readonly ReviewStepV1[])[] = [];
    const tried = { ...createReviewTryItStep(), reviewers: [session('s1')] };
    const screen = await renderScreen(<Harness initial={[TWO_STEPS[0]!, tried]} offersTryIt onSteps={steps => seen.push(steps)} />);
    const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'review-start-step:0:menu:list')!;
    expect(menu.props.items.map((item: { id: string }) => item.id)).toEqual(['remove']);
    await act(async () => { menu.props.onSelect('remove'); });
    expect(seen.at(-1)).toEqual([tried]);
    expect(screen.findHostByTestId('review-start-step:0:header')).toBeNull();
    expect(screen.getTextContent()).toContain('What to check');
    await screen.pressByTestIdAsync('review-start-add-step');
    expect(seen.at(-1)?.map(step => step.kind)).toEqual(['review', 'try']);
    await screen.unmount();
  });
});
