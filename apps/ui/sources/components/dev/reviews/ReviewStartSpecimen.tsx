import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';

import { presentReviewImplementationDestination } from '@/components/reviews/detail/ReviewImplementationOptions';
import { describeReviewTester, ReviewTesterOptions } from '@/components/reviews/start/ReviewTesterOptions';
import { ReviewStartFeaturePicker } from '@/components/reviews/start/ReviewStartFeaturePicker';
import { ReviewTryItApp } from '@/components/reviews/start/ReviewTryItApp';
import {
  createReviewTryItStep,
  isReviewTryItStep,
  readReviewTesterSizes,
  setReviewTesterSizes,
  withoutReviewTesterTargets,
  type ReviewDraftStep,
  type ReviewTryItStep,
} from '@/components/reviews/start/reviewTryItDraft';
import { ReviewStartVersionField } from '@/components/reviews/start/ReviewStartDocumentVersion';
import { ReviewStartOptions, type ReviewStartThen } from '@/components/reviews/start/ReviewStartOptions';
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
import { ComparisonReviewFailure } from '@/components/sessions/runs/launcher/ComparisonReviewFields';
import { ReviewStartFooterReason } from '@/components/sessions/runs/launcher/ReviewStartFooterReason';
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

import { FEATURE_PAGES } from './ReviewTryItSpecimen';
import { readTryItFeaturePageFace } from '@/components/reviews/tryIt/ReviewTryItFeatures';

/**
 * Dev-only specimen of the Reviews start sheet (Presets & Crews r16 `review-a`; Reviews lab rounds 8–12 `start-rounds`,
 * `start-deep`): the real sheet chrome, subject, step, option and shared Who-list owners with fixture reviewers. `?scene=rounds` opens three steps, `?scene=deep` adds DeepSec and its file count,
 * `?scene=unreachable` keeps Start waiting on reviewers the Home didn't answer for.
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

const SPECIMEN_VERSIONS = [3, 2, 1].map(bodyVersion => ({ bodyVersion, createdAt: Date.now() - (4 - bodyVersion) * 3_600_000 }));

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
  const rest = Object.assign({}, withoutReviewTesterTargets(reviewer));
  if (rest.kind !== 'person') delete rest.includeSessionTranscript;
  return rest;
}

const pick = (...ids: string[]) =>
  ids.map((id) => FIXTURES.find((fixture) => fixture.id === id)!.reviewer);
/** Two testers with sizes of their own (lab qa-1216 `start:twoqa`, `start:twopop`). */
const SPECIMEN_TRY_IT: ReviewTryItStep = setReviewTesterSizes({ ...createReviewTryItStep(), reviewers: pick('claude', 'codex') }, 1, ['phone']);
const SPECIMEN_SERVICES = [
  { url: 'http://localhost:5173/', name: 'ledger-web' },
  { url: 'http://localhost:4000/', name: 'ledger-api' },
] as const;
const SPECIMEN_SIGN_INS = [{ profileId: 'ledger-dev', name: 'ledger-dev' }] as const;

/** Ledger's map, and what a change to its filter was suggested to go through (lab qa-1216 `qmap:change`). */
const SPECIMEN_FEATURE_PAGES = [
  { name: 'filter', title: 'Keep a filter' }, { name: 'find', title: 'Find a payment' }, { name: 'export', title: 'Take a month as a file' },
  { name: 'import', title: 'Bring in your payments', worksWhen: 'The payments of the file are in the list, each once.' },
  { name: 'split', title: 'Split a payment', worksWhen: 'Half of it goes to the other person.' },
  { name: 'budget', title: 'Set a budget', worksWhen: 'The category says how much is left of the new amount.' },
  { name: 'signin', title: 'Sign in', worksWhen: 'You type your email and password, and your payments open.' },
].map(page => ({ ...page, way: [], tests: [] }));
const specimenFeatureFace = (name: string) => {
  const page = SPECIMEN_FEATURE_PAGES.find(candidate => candidate.name === name);
  return FEATURE_PAGES.get(name) ?? (page ? readTryItFeaturePageFace(page, null) : null);
};
const SPECIMEN_SUGGESTED = [
  { name: 'filter', title: 'Keep a filter', reason: 'This change is about it' },
  { name: 'find', title: 'Find a payment', reason: 'Uses the same list' },
  { name: 'export', title: 'Take a month as a file', reason: 'Takes what the filter shows' },
];
const FEATURE_SCENES: readonly string[] = ['qa-map-change', 'qa-map-change-suggesting', 'qa-map-change-empty', 'qa-map-change-one-unread', 'qa-map-change-unread'];

const FEATURE_ISSUES: Readonly<Record<string, React.ComponentProps<typeof ReviewStartFeaturePicker>['features']['issue']>> = {
  'qa-map-change-one-unread': { unreadable: 1, unreadableFiles: ['month-export.md'], othersShown: true },
  'qa-map-change-unread': {},
};

const SCENES: Readonly<Record<string, readonly ReviewDraftStep[]>> = {
  'try-it': [{ kind: 'review', reviewers: pick('claude', 'codex'), instructions: '' }, SPECIMEN_TRY_IT],
  'try-it-offered': [{ kind: 'review', reviewers: pick('claude', 'codex'), instructions: '' }],
  'try-it-no-app': [{ kind: 'review', reviewers: pick('claude'), instructions: '' }, { ...createReviewTryItStep(), reviewers: pick('codex') }],
  ...Object.fromEntries(FEATURE_SCENES.map(scene => [scene, [{ ...createReviewTryItStep(), tryIt: { ...createReviewTryItStep().tryIt, signIn: { profileId: 'ledger-dev' } }, reviewers: pick('claude') }]])),
  'run-qa': [{ ...SPECIMEN_TRY_IT, instructions: 'Renaming a saved filter keeps its results' }],
  improve: [{ kind: 'review', reviewers: pick('claude', 'codex'), instructions: '' }],
  'improve-no-limit': [{ kind: 'review', reviewers: pick('claude', 'codex'), instructions: '' }],
  'improve-invalid': [{ kind: 'review', reviewers: pick('claude', 'codex'), instructions: '' }],
  'people-only': [{ kind: 'review', reviewers: pick('mika'), instructions: '' }],
  document: [{ kind: 'review', reviewers: pick('claude'), instructions: '' }],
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
  unreachable: [{ kind: 'review', reviewers: pick('claude', 'codex'), instructions: '' }],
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

const TESTERS_ADMISSIBLE: ContextualStartAdmissibleSet = { who: ['session', 'bot'], machine: 'fixed', folder: 'fixed' };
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
    step: ReviewDraftStep;
    showOptionDefaults: boolean;
    onTesterSizes: (tester: number, sizes: ReturnType<typeof readReviewTesterSizes>) => void;
    onToggle: (reviewer: ReviewReviewerSelectionV1) => void;
  }>,
) {
  const [query, setQuery] = React.useState('');
  const [options, setOptions] = React.useState<Record<string, unknown>>({ limit: 20 });
  const { step, onToggle, onTesterSizes } = props;
  const testers = new Map(isReviewTryItStep(step) ? step.reviewers.flatMap((reviewer, index) => {
    const id = fixtureFor(reviewer)?.id;
    return id ? [[id, index] as const] : [];
  }) : []);
  const testerDetails = isReviewTryItStep(step) ? new Map([...testers].map(([id, index]) => [id, () => <ReviewTesterOptions
    testID={`review-start-tester:${index}:sizes`} sizes={readReviewTesterSizes(step, index)}
    onSizesChange={sizes => onTesterSizes(index, sizes)} />] as const)) : undefined;
  const source = React.useMemo<ContextualStartSource>(() => {
    const selected = new Set(
      step.reviewers
        .map((reviewer) => fixtureFor(reviewer)?.id)
        .filter((id): id is string => id !== undefined),
    );
    const option = (fixture: Fixture): SelectionListOption => ({
      id: fixture.id,
      label: fixture.name,
      subtitle: isReviewTryItStep(step) && testers.has(fixture.id)
        ? describeReviewTester(fixture.name === 'Codex' ? 'GPT-6 Sol' : 'Sonnet 5', readReviewTesterSizes(step, testers.get(fixture.id)!)) : fixture.line,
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
  }, [onToggle, query, step]);
  const model = useContextualStartComposer(source, isReviewTryItStep(step) ? TESTERS_ADMISSIBLE : ADMISSIBLE);
  return (
    <ContextualStartComposerBody
      model={model}
      whoLabel={t(isReviewTryItStep(step) ? 'reviewWalkthrough.start.tryIt.who' : 'reviewWalkthrough.start.whoReviews')}
      question={null}
      details={props.showOptionDefaults ? new Map([['deepsec', () => <ExecutionRunProfileOptionFields
        profile={SPECIMEN_OPTION_PROFILE} options={options} editable
        onPatch={setOptions} onUseDefaults={() => setOptions({})} />]]) : testerDetails}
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
  const scene = props.scene && SCENES[props.scene] ? props.scene : 'sheet';
  const [steps, setSteps] = React.useState<readonly ReviewDraftStep[]>(
    SCENES[scene]!,
  );
  const offersTryIt = scene.startsWith('try-it') || scene === 'run-qa' || FEATURE_SCENES.includes(scene);
  const [chosen, setChosen] = React.useState(scene === 'qa-map-change' ? SPECIMEN_SUGGESTED : scene === 'qa-map-change-one-unread' ? SPECIMEN_SUGGESTED.slice(0, 2) : []);
  const unreachable = scene === 'unreachable' ? t('settingsPlugins.targetSelection.unreachableThisHome') : null;
  const kind = steps.every(isReviewTryItStep) ? 'qa' : steps.some(isReviewTryItStep) ? 'reviewAndTry' : 'review';
  // The start's footer (lab r16): Cancel, Save as workflow and the one primary; nothing starts here.
  useModalCardChrome(props.setChrome, React.useMemo(() => ({ ...createReviewStartSheetChrome(undefined, { kind: scene === 'document' ? 'document' : kind, machine: 'MacBook Pro' }),
    footer: <View style={styles.footer}>
      {unreachable ? <ReviewStartFooterReason reason={unreachable} onRetry={noop} /> : null}
      <ModalCardFooterActions cancel={{ onPress: props.onClose }}>
        {scene === 'document' ? null : <View><TextLinkButton size="meta" label={t('workflows.run.saveAsWorkflow')} onPress={noop} /></View>}
        <RoundButton title={kind === 'qa' ? t('reviewWalkthrough.start.tryIt.runQa') : t('runPage.launcher.start.review', { count: 1 })} disabled={unreachable !== null} onPress={noop} />
      </ModalCardFooterActions>
    </View> }), [kind, props.onClose, scene, unreachable]));
  const [then, setThen] = React.useState<ReviewStartThen>(scene.startsWith('improve') ? 'improve' : 'report');
  const [fixRounds, setFixRounds] = React.useState(scene === 'improve' ? '3' : scene === 'improve-invalid' ? '0' : '');
  const [subject, setSubject] = React.useState<ReviewStartSubjectValue>('uncommitted');
  const [version, setVersion] = React.useState(3);
  const [walkthrough, setWalkthrough] = React.useState(false);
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
  const updateTryIt = React.useCallback((stepIndex: number, change: (step: ReviewTryItStep) => ReviewTryItStep) =>
    setSteps(latest.current.map((step, index) => index === stepIndex && isReviewTryItStep(step) ? change(step) : step)), []);
  const services = scene === 'try-it-no-app' ? [] : SPECIMEN_SERVICES;
  const renderWho = React.useCallback(
    (stepIndex: number) => (
      <SpecimenWho
        step={latest.current[stepIndex]!}
        showOptionDefaults={scene === 'option-defaults'}
        onTesterSizes={(tester, sizes) => updateTryIt(stepIndex, step => setReviewTesterSizes(step, tester, sizes))}
        onToggle={(reviewer) => toggleReviewer(stepIndex, reviewer)}
      />
    ),
    [scene, toggleReviewer, updateTryIt],
  );
  const hasDeepSec = steps.some((step) =>
    step.reviewers.some(
      (reviewer) =>
        reviewer.kind === 'engine' && reviewer.engineId === 'deepsec',
    ),
  );

  return (
      <View testID="review-start-specimen-body" style={[styles.body, { paddingHorizontal: gutterPx }]}>
        <ComparisonReviewFailure error={unreachable} onRetry={noop} />
        {scene === 'document' ? <ReviewStartVersionField versions={SPECIMEN_VERSIONS} chosen={version} disabled={false} onChange={setVersion} /> : <ReviewStartSubject onlyTried={kind === 'qa'} options={['uncommitted', 'committed']} value={subject} onChange={setSubject}
          changes={SPECIMEN_SUBJECT_CHANGES} />}
        <ReviewStartSteps
          readsText={scene === 'document'}
          steps={steps}
          onStepsChange={setSteps}
          presentReviewer={present}
          renderWho={renderWho}
          renderTryIt={offersTryIt ? (stepIndex, step) => <><ReviewTryItApp testID="review-start-try-it" services={services} signIns={SPECIMEN_SIGN_INS}
            appUrl={step.tryIt.app?.url ?? services[0]?.url ?? null} signInId={step.tryIt.signIn?.profileId ?? null}
            onAppChange={url => updateTryIt(stepIndex, value => ({ ...value, tryIt: { ...value.tryIt, app: { url } } }))}
            onSignInChange={profileId => updateTryIt(stepIndex, value => {
              const { signIn: _previous, ...tryIt } = value.tryIt;
              return { ...value, tryIt: profileId ? { ...tryIt, signIn: { profileId } } : tryIt };
            })} />
            {FEATURE_SCENES.includes(scene) ? <ReviewStartFeaturePicker testID="review-start-features" features={{
              pages: scene === 'qa-map-change-unread' ? [] : scene === 'qa-map-change-one-unread' ? SPECIMEN_FEATURE_PAGES.filter(page => page.name !== 'export') : SPECIMEN_FEATURE_PAGES, chosen, issue: FEATURE_ISSUES[scene], retry: noop, faceOf: specimenFeatureFace, suggesting: scene === 'qa-map-change-suggesting' && chosen.length === 0,
              add: name => setChosen(before => [...before, { name, title: SPECIMEN_FEATURE_PAGES.find(page => page.name === name)!.title, reason: 'added_by_person' }]),
              remove: name => setChosen(before => before.filter(feature => feature.name !== name)) }} /> : null}</> : undefined}
          transcriptAvailable
        />
        {kind === 'qa' || scene === 'document' ? null : <ReviewStartOptions
          then={then}
          improvable={steps.some(step => step.reviewers.some(reviewer => reviewer.kind !== 'person'))}
          automaticFixRounds={{ text: fixRounds, noLimit: fixRounds.trim() === '',
            invalid: fixRounds.trim() !== '' && !(Number.isSafeInteger(Number(fixRounds)) && Number(fixRounds) > 0), onChange: setFixRounds }}
          onThenChange={setThen}
          walkthrough={walkthrough}
          onWalkthroughChange={setWalkthrough}
          narrator={{ plan: narrationPlan, onSelect: setNarratorEngineId }}
          counts={hasDeepSec && (scene === 'deep' || scene === 'count-stopped' || scene === 'count-error')
            ? [{ id: 'deepsec', engine: 'DeepSec', requestKey: scene, run: specimenCounts[scene] ?? specimenCounts.deep! }] : undefined}
        />}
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
  footer: { gap: theme.space.s8 },
  // The start form's own rhythm (SessionInteractiveExecutionRunDraftView `root`).
  body: { gap: theme.space.s12, paddingTop: theme.space.s8, paddingBottom: theme.space.s16 },
}));
