import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type {
  ReviewReviewerSelectionV1,
  ReviewStepV1,
} from '@happier-dev/protocol/reviews/reviewStart';

import { presentReviewImplementationDestination } from '@/components/reviews/detail/ReviewImplementationOptions';
import { ReviewStartOptions } from '@/components/reviews/start/ReviewStartOptions';
import { ReviewStartSubject, type ReviewStartSubjectValue } from '@/components/reviews/start/ReviewStartSubject';
import {
  ReviewStartSteps,
  type ReviewStartReviewerPresentation,
} from '@/components/reviews/start/ReviewStartSteps';
import {
  ContextualStartComposerBody,
  useContextualStartComposer,
  type ContextualStartAdmissibleSet,
  type ContextualStartSource,
} from '@/components/sessions/authoring/ContextualStartComposer';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { ExecutionRunProfileOptionFields } from '@/components/sessions/runs/launcher/ExecutionRunLauncherOptions';
import { createReviewStartSheetChrome } from '@/components/sessions/runs/launcher/reviewStartSheetChrome';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { resolveReviewWalkthroughPlan } from '@/sync/domains/reviews/reviewWalkthroughPlan';
import type { SelectionListOption } from '@/components/ui/selectionList';
import { t } from '@/text';

/**
 * Dev-only specimen of the Reviews start sheet (Presets & Crews r16 `review-a`; Reviews lab rounds 8–12 `start-rounds`,
 * `start-deep`): the real sheet chrome, subject, step, option and shared Who-list owners with fixture reviewers. `?scene=rounds` opens three steps, `?scene=deep` adds DeepSec's estimate.
 * Fixture names are the lab's illustration, not product copy; nothing is started.
 */
type Fixture = Readonly<{
  id: string;
  category: 'session' | 'bot' | 'person' | 'engine';
  name: string;
  line: string;
  reviewer: ReviewReviewerSelectionV1;
  mark: () => React.ReactNode;
  warning?: string;
}>;

/** What each change area holds in the lab (r16 `review-subj`). */
const SPECIMEN_SUBJECT_CHANGES = {
  committed: { files: 3, added: 41, removed: 6 },
  uncommitted: { files: 12, added: 159, removed: 27 },
} as const;

const SPECIMEN_NARRATORS = [
  { engineId: 'claude', label: 'Claude', enabled: true, structuredNarration: true },
  { engineId: 'codex', label: 'Codex', enabled: true, structuredNarration: true },
] as const;

const engineMark = (name: 'shield' | 'bug') => () => (
  <Icon name={name} size={ICON_SIZE.sm} />
);
const agentMark = (agentId: string) => () => (
  <SessionAgentCatalogIdentityIcon
    agentId={agentId}
    machineId={null}
    serverId={null}
    size={ICON_SIZE.sm}
  />
);
const session = (sessionId: string): ReviewReviewerSelectionV1 => ({
  kind: 'session',
  session: { serverId: 'specimen', sessionId },
});

const FIXTURES: readonly Fixture[] = [
  {
    id: 'claude',
    category: 'session',
    name: 'Claude',
    line: 'Claude on MacBook Pro · 12 m ago',
    reviewer: session('claude-review'),
    mark: agentMark('claude'),
  },
  {
    id: 'codex',
    category: 'session',
    name: 'Codex',
    line: 'Codex on MacBook Pro · 40 m ago',
    reviewer: session('codex-review'),
    mark: agentMark('codex'),
  },
  {
    id: 'remount',
    category: 'session',
    name: 'Fix settings modal remount',
    line: 'Claude on MacBook Pro · 2 m ago',
    reviewer: session('remount'),
    mark: agentMark('claude'),
  },
  {
    id: 'desk',
    category: 'bot',
    name: 'Release desk',
    line: 'Happier Core · runs with Happier Core’s setup',
    reviewer: session('release-desk'),
    mark: () => <Icon name="sparkle" size={ICON_SIZE.sm} />,
  },
  {
    id: 'mika',
    category: 'person',
    name: 'Mika Tanaka',
    line: 'Teammate · Happier Core',
    reviewer: {
      kind: 'person',
      principal: { kind: 'account', accountId: 'mika' },
      required: true,
    },
    mark: () => <Icon name="person" size={ICON_SIZE.sm} />,
  },
  {
    id: 'coderabbit',
    category: 'engine',
    name: 'CodeRabbit',
    line: 'Review engine · needs an API key',
    warning: 'CodeRabbit needs an API key',
    reviewer: { kind: 'engine', engineId: 'coderabbit' },
    mark: engineMark('bug'),
  },
  {
    id: 'deepsec',
    category: 'engine',
    name: 'DeepSec',
    line: 'Review engine · ready on build-01',
    reviewer: { kind: 'engine', engineId: 'deepsec' },
    mark: engineMark('shield'),
  },
];

function fixtureFor(reviewer: ReviewReviewerSelectionV1): Fixture | undefined {
  return FIXTURES.find(
    (fixture) =>
      JSON.stringify(fixture.reviewer) ===
      JSON.stringify(withoutTranscript(reviewer)),
  );
}

function withoutTranscript(
  reviewer: ReviewReviewerSelectionV1,
): ReviewReviewerSelectionV1 {
  if (reviewer.kind === 'person') return reviewer;
  const { includeSessionTranscript: _drop, ...rest } = reviewer;
  return rest;
}

const pick = (...ids: string[]) =>
  ids.map((id) => FIXTURES.find((fixture) => fixture.id === id)!.reviewer);
const SCENES: Readonly<Record<string, readonly ReviewStepV1[]>> = {
  sheet: [
    { kind: 'review', reviewers: pick('claude', 'codex'), instructions: '' },
    {
      kind: 'verify',
      reviewers: pick('claude', 'codex', 'remount'),
      instructions: '',
    },
  ],
  'shared-checkers': [
    { kind: 'review', reviewers: pick('deepsec'), instructions: '' },
    { kind: 'verify', reviewers: pick('claude', 'codex'), instructions: '', shareFindings: true },
  ],
  rounds: [
    {
      kind: 'review',
      reviewers: pick('deepsec', 'desk', 'codex', 'claude'),
      instructions: '',
    },
    {
      kind: 'verify',
      reviewers: pick('claude', 'codex', 'remount'),
      instructions: '',
    },
    { kind: 'review', reviewers: pick('mika'), instructions: '' },
  ],
  'count-stopped': [{ kind: 'review', reviewers: pick('deepsec'), instructions: '' }],
  'count-error': [{ kind: 'review', reviewers: pick('deepsec'), instructions: '' }],
  'option-defaults': [{ kind: 'review', reviewers: pick('deepsec'), instructions: '' }],
  deep: [
    { kind: 'review', reviewers: pick('claude', 'deepsec'), instructions: '' },
    {
      kind: 'verify',
      reviewers: pick('claude', 'codex', 'remount'),
      instructions: '',
    },
  ],
};

const ADMISSIBLE: ContextualStartAdmissibleSet = {
  who: ['session', 'bot', 'person', 'engine'],
  machine: 'fixed',
  folder: 'fixed',
};

function present(
  reviewer: ReviewReviewerSelectionV1,
): ReviewStartReviewerPresentation {
  const fixture = fixtureFor(reviewer);
  return {
    name: fixture?.name ?? reviewer.kind,
    mark: fixture?.mark() ?? null,
    warning: fixture?.warning ?? null,
    canReadTranscript: reviewer.kind !== 'person' && (reviewer.kind !== 'engine' || reviewer.engineId !== 'coderabbit'),
  };
}

const SPECIMEN_OPTION_PROFILE = {
  id: 'specimen.review/review',
  optionsInputHints: {
    fields: [{
      path: 'limit', title: 'Review limit', widget: 'select',
      unsetLabel: 'All files', options: [{ value: 20, label: 'First 20 files' }],
    }],
  },
} as const;

/** One step's Who list: the shared composer over fixture rows, its checks bound to the step's reviewers. */
function SpecimenWho(
  props: Readonly<{
    step: ReviewStepV1;
    showOptionDefaults: boolean;
    onToggle: (reviewer: ReviewReviewerSelectionV1) => void;
  }>,
) {
  const [query, setQuery] = React.useState('');
  const [options, setOptions] = React.useState<Record<string, unknown>>({ limit: 20 });
  const { step, onToggle } = props;
  const source = React.useMemo<ContextualStartSource>(() => {
    const selected = new Set(
      step.reviewers
        .map((reviewer) => fixtureFor(reviewer)?.id)
        .filter((id): id is string => id !== undefined),
    );
    const option = (fixture: Fixture): SelectionListOption => ({
      id: fixture.id,
      label: fixture.name,
      subtitle: fixture.line,
      icon: fixture.mark(),
      // An engine that can't run yet is offered with its reason, never chosen (the host's unavailable rule).
      ...(fixture.warning ? { disabled: true } : { onSelect: () => onToggle(fixture.reviewer) }),
    });
    const section = (category: Fixture['category']) => ({
      category,
      section: {
        kind: 'static' as const,
        id: `specimen-${category}`,
        options: FIXTURES.filter(
          (fixture) =>
            fixture.category === category &&
            (!query ||
              fixture.name.toLowerCase().includes(query.toLowerCase())),
        ).map(option),
      },
    });
    return {
      enabled: true,
      sections: [
        section('session'),
        section('bot'),
        section('person'),
        section('engine'),
      ],
      selectedIds: selected,
      search: { value: query, onChange: setQuery },
      where: null,
    };
  }, [onToggle, query, step.reviewers]);
  const model = useContextualStartComposer(source, ADMISSIBLE);
  return (
    <ContextualStartComposerBody
      model={model}
      whoLabel={t('reviewWalkthrough.start.whoReviews')}
      question={null}
      details={props.showOptionDefaults ? new Map([['deepsec', () => <ExecutionRunProfileOptionFields
        profile={SPECIMEN_OPTION_PROFILE} options={options} editable
        onPatch={setOptions} onUseDefaults={() => setOptions({})} />]]) : undefined}
    />
  );
}


export function ReviewStartSpecimen(props: Readonly<{ scene: string | null }>) {
  const open = React.useCallback(() => {
    if (props.scene === 'pending-implementation-options') {
      const picker = presentReviewImplementationDestination({
        serverId: 'specimen', sessionCandidates: [], title: t('runPage.review.implementFixes', { count: 2 }),
        source: { kind: 'workingTree', area: 'pending' }, folderCount: 2, initialCheckFix: false,
      });
      return picker.close;
    }
    Modal.show({ component: SpecimenSheet, props: { scene: props.scene }, webPlacement: 'top',
      chrome: createReviewStartSheetChrome() });
  }, [props.scene]);
  React.useEffect(open, [open]);
  return <View testID="review-start-specimen" style={styles.root}>
    <RoundButton title={t('commandPalette.commands.startReviewRunTitle')} onPress={open} />
  </View>;
}

const noop = () => {};

function SpecimenSheet(props: CustomModalInjectedProps & Readonly<{ scene: string | null }>) {
  const gutterPx = useFlowSheetGutterPx();
  // The start's footer (lab r16): Cancel, Save as workflow and the one primary; nothing starts here.
  useModalCardChrome(props.setChrome, React.useMemo(() => ({ ...createReviewStartSheetChrome(),
    footer: <ModalCardFooterActions cancel={{ onPress: props.onClose }}>
      <View><TextLinkButton size="meta" label={t('workflows.run.saveAsWorkflow')} onPress={noop} /></View>
      <RoundButton title={t('runPage.launcher.start.review', { count: 1 })} onPress={noop} />
    </ModalCardFooterActions> }), [props.onClose]));
  const scene = props.scene && SCENES[props.scene] ? props.scene : 'sheet';
  const [steps, setSteps] = React.useState<readonly ReviewStepV1[]>(
    SCENES[scene]!,
  );
  const [then, setThen] = React.useState<'report' | 'fix'>('report');
  const [subject, setSubject] = React.useState<ReviewStartSubjectValue>('uncommitted');
  const [walkthrough, setWalkthrough] = React.useState(false);
  const [accepted, setAccepted] = React.useState(false);
  const [narratorEngineId, setNarratorEngineId] = React.useState<string | null>(null);
  // Two model engines review, so one writes the walkthrough (Advanced › Narrator).
  const narrationPlan = React.useMemo(() => resolveReviewWalkthroughPlan({ engines: SPECIMEN_NARRATORS,
    reviewers: [{ kind: 'engine', engineId: 'claude' }, { kind: 'engine', engineId: 'codex' }], walkthrough, narratorEngineId }),
  [narratorEngineId, walkthrough]);
  const latest = React.useRef(steps);
  latest.current = steps;
  const toggleReviewer = React.useCallback(
    (stepIndex: number, reviewer: ReviewReviewerSelectionV1) => {
      setSteps(
        latest.current.map((step, index) => {
          if (index !== stepIndex) return step;
          const key = JSON.stringify(reviewer);
          const has = step.reviewers.some(
            (entry) => JSON.stringify(withoutTranscript(entry)) === key,
          );
          return {
            ...step,
            reviewers: has
              ? step.reviewers.filter(
                  (entry) => JSON.stringify(withoutTranscript(entry)) !== key,
                )
              : [...step.reviewers, reviewer],
          };
        }),
      );
    },
    [],
  );
  const renderWho = React.useCallback(
    (stepIndex: number) => (
      <SpecimenWho
        step={latest.current[stepIndex]!}
        showOptionDefaults={scene === 'option-defaults'}
        onToggle={(reviewer) => toggleReviewer(stepIndex, reviewer)}
      />
    ),
    [scene, toggleReviewer],
  );
  const hasDeepSec = steps.some((step) =>
    step.reviewers.some(
      (reviewer) =>
        reviewer.kind === 'engine' && reviewer.engineId === 'deepsec',
    ),
  );

  return (
      <View testID="review-start-specimen-body" style={[styles.body, { paddingHorizontal: gutterPx }]}>
        <ReviewStartSubject options={['uncommitted', 'committed']} value={subject} onChange={setSubject}
          changes={SPECIMEN_SUBJECT_CHANGES} />
        <ReviewStartSteps
          steps={steps}
          onStepsChange={setSteps}
          presentReviewer={present}
          renderWho={renderWho}
          transcriptAvailable
        />
        <ReviewStartOptions
          then={then}
          onThenChange={setThen}
          walkthrough={walkthrough}
          onWalkthroughChange={setWalkthrough}
          narrator={{ plan: narrationPlan, onSelect: setNarratorEngineId }}
          counts={hasDeepSec && (scene === 'deep' || scene === 'count-stopped' || scene === 'count-error')
            ? [{ id: 'deepsec', engine: 'DeepSec', requestKey: scene, run: specimenCounts[scene] ?? specimenCounts.deep! }] : undefined}
          costs={
            scene === 'deep' && hasDeepSec
              ? [{
                  id: 'deepsec',
                  engine: 'DeepSec',
                  estimate: '$4.80',
                  title: t('reviewWalkthrough.start.acceptEstimate', { engine: 'DeepSec', estimate: '$4.80' }),
                  accepted,
                  onAcceptedChange: setAccepted,
                }]
              : []
          }
        />
      </View>
  );
}

const specimenCounts: Readonly<Record<string, NonNullable<React.ComponentProps<typeof ReviewStartOptions>['counts']>[number]['run']>> = {
  deep: async () => ({ count: 4975, unit: 'files' }),
  'count-stopped': signal => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }),
  'count-error': async () => { throw new Error('count_unavailable'); },
};

const styles = StyleSheet.create((theme) => ({
  root: { padding: theme.space.s24, alignItems: 'flex-start' },
  // The start form's own rhythm (SessionInteractiveExecutionRunDraftView `root`).
  body: { gap: theme.space.s12, paddingTop: theme.space.s8, paddingBottom: theme.space.s16 },
}));
