import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';
import type { ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';

import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import {
  DropdownMenu,
  type DropdownMenuItem,
} from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ReviewLabel } from '../ReviewLabel';
import { createReviewTryItStep, isReviewTryItStep, type ReviewDraftStep, type ReviewTryItStep } from './reviewTryItDraft';

/** How the host shows one chosen reviewer: its list row's own mark and name, and a typed readiness warning. */
export type ReviewStartReviewerPresentation = Readonly<{
  name: string;
  mark: React.ReactNode;
  canReadTranscript?: boolean;
  /** The owner's readiness reason ("CodeRabbit needs an API key"), said on the folded step. */
  warning?: string | null;
}>;

export type ReviewStartStepsProps = Readonly<{
  /** The draft steps in `review.start`'s own step shape; Focus may still be empty while authoring. */
  steps: readonly ReviewDraftStep[];
  onStepsChange: (next: readonly ReviewDraftStep[]) => void;
  presentReviewer: (
    reviewer: ReviewReviewerSelectionV1,
    reviewerIndex: number,
    stepIndex: number,
  ) => ReviewStartReviewerPresentation;
  /** The host's shared Who list (ContextualStartComposerBody) bound to this step's reviewers. */
  renderWho: (stepIndex: number, step: ReviewDraftStep) => React.ReactNode;
  /** What the testers of a Try it step share. A host that starts Try it passes it, and "Add a step" then offers one. */
  renderTryIt?: (stepIndex: number, step: ReviewTryItStep) => React.ReactNode;
  /** The expansion owner reports whether any Who picker currently consumes discovery. */
  onWhoDemandChange?: (demanded: boolean) => void;
  /** The subject is a Session, so the step's reviewers may read its transcript as ordinary input. */
  transcriptAvailable: boolean;
  /** The subject is a saved Document: its text is read, there are no changes. */
  readsText?: boolean;
  /** The host's composer asks the focus and fills every step without its own, so a lone step asks nothing twice. */
  focusInComposer?: boolean;
  disabled?: boolean;
}>;

/** Marks a folded step shows before "+N" (Reviews lab round 12, `RV.stepClosed`). */
const FOLDED_MARKS = 3;
const NO_STEP_INDEXES: ReadonlySet<number> = new Set();

function stepTitle(step: ReviewDraftStep, readsText = false): string {
  if (isReviewTryItStep(step)) return t('reviewWalkthrough.start.tryIt.title');
  if (readsText && step.kind !== 'verify') return t('documentReview.readText');
  return t(
    step.kind === 'verify'
      ? 'reviewWalkthrough.start.kindVerify'
      : 'reviewWalkthrough.start.kindReview',
  );
}

function withTranscript(
  reviewer: ReviewReviewerSelectionV1,
  include: boolean,
): ReviewReviewerSelectionV1 {
  if (reviewer.kind === 'person') return reviewer;
  const next = Object.assign({}, reviewer);
  if (include) next.includeSessionTranscript = true;
  else delete next.includeSessionTranscript;
  return next;
}

/** One index set after a step is removed: later steps move up by one. */
function withoutIndex(
  indexes: ReadonlySet<number>,
  removed: number,
): ReadonlySet<number> {
  return new Set(
    [...indexes].flatMap((index) =>
      index === removed ? [] : [index > removed ? index - 1 : index],
    ),
  );
}

/**
 * The start sheet's steps (Reviews lab rounds 8–12): each step is a disclosure whose own header toggles it, so
 * opening one never folds another. A folded step reads as one row: its title, what it does, who reviews
 * (their own marks, then "+N") and any readiness warning. "Add a step" adds a step that checks the previous
 * findings and opens it. Every step keeps its own Who list and Focus. Presentation only: the steps are the
 * host's draft in `review.start`'s step schema, and the host owns participant discovery and submission.
 */
export function ReviewStartSteps(props: ReviewStartStepsProps) {
  const { theme } = useUnistyles();
  const compact = useDeviceType() === 'phone';
  const { steps, onStepsChange } = props;
  const [open, setOpen] = React.useState<ReadonlySet<number>>(
    () => new Set([0]),
  );
  const [added, setAdded] =
    React.useState<ReadonlySet<number>>(NO_STEP_INDEXES);
  const [openFocus, setOpenFocus] = React.useState(NO_STEP_INDEXES);
  const latest = React.useRef(steps);
  latest.current = steps;
  const { onWhoDemandChange } = props;
  const whoDemanded = open.size > 0;
  React.useLayoutEffect(() => { onWhoDemandChange?.(whoDemanded); }, [onWhoDemandChange, whoDemanded]);

  const toggle = React.useCallback(
    (index: number, expanded: boolean) =>
      setOpen((current) => {
        const next = new Set(current);
        if (expanded) next.add(index);
        else next.delete(index);
        return next;
      }),
    [],
  );
  const updateStep = React.useCallback(
    (index: number, change: (step: ReviewDraftStep) => ReviewDraftStep) => {
      onStepsChange(
        latest.current.map((step, at) => (at === index ? change(step) : step)),
      );
    },
    [onStepsChange],
  );
  const toggleFocus = React.useCallback((index: number) => {
    setOpenFocus((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);
  const removeStep = React.useCallback(
    (index: number) => {
      onStepsChange(latest.current.filter((_, at) => at !== index));
      setOpen((current) => withoutIndex(current, index));
      setAdded((current) => withoutIndex(current, index));
      setOpenFocus((current) => withoutIndex(current, index));
    },
    [onStepsChange],
  );
  const runsOnlyTryIt = steps.length === 1 && isReviewTryItStep(steps[0]!);
  const offersTryIt = props.renderTryIt !== undefined && !steps.some(isReviewTryItStep);
  const addStep = React.useCallback((kind: ReviewDraftStep['kind']) => {
    const step: ReviewDraftStep = kind === 'try' ? createReviewTryItStep() : { kind, reviewers: [], instructions: '' };
    // Reviewers read the changes before anyone tries them, so a review joins a lone Try it in front.
    const first = latest.current.length === 1 && isReviewTryItStep(latest.current[0]!);
    const index = first ? 0 : latest.current.length;
    onStepsChange(first ? [step, ...latest.current] : [...latest.current, step]);
    const at = (current: ReadonlySet<number>) => new Set([...current].map(value => first ? value + 1 : value).concat(index));
    setOpen(at);
    setAdded(at(NO_STEP_INDEXES));
  }, [onStepsChange]);
  const [addOpen, setAddOpen] = React.useState(false);
  const addAnchor = React.useRef<View | null>(null);
  const addItems = React.useMemo<readonly DropdownMenuItem[]>(() => [
    ...(offersTryIt ? [{ id: 'try', testID: 'review-start-add-step:try', title: t('reviewWalkthrough.start.tryIt.title'),
      subtitle: t('reviewWalkthrough.start.tryIt.addLine') }] : []),
    ...(runsOnlyTryIt ? [] : [{ id: 'verify', testID: 'review-start-add-step:verify', title: t('reviewWalkthrough.start.kindVerify'),
      subtitle: t('reviewWalkthrough.start.checksFindingsOf', { n: steps.length }) }]),
    { id: 'review', testID: 'review-start-add-step:review', title: t('reviewWalkthrough.start.kindReview'),
      ...(runsOnlyTryIt ? {} : { subtitle: t('reviewWalkthrough.start.reviewsSameChanges') }) },
  ], [offersTryIt, runsOnlyTryIt, steps.length]);
  const commands = useCurrentUiContextLocalCommands(props.disabled ? [] : [{
    key: 'review.start.steps.add',
    title: t('reviewWalkthrough.start.addStep'),
    description: 'review.start.steps.add — Add a step that checks the previous findings, or name another with {kind: "review" | "verify" | "try"}.',
    invoke: input => {
      const kind = isJsonObject(input) && typeof input.kind === 'string' ? input.kind : runsOnlyTryIt ? 'review' : 'verify';
      if (!addItems.some(item => item.id === kind)) return false;
      addStep(kind as ReviewDraftStep['kind']);
      return true;
    },
  }], { unbound: 'local' });

  // The sheet has one left edge (lab `start-sheet`): step and option rows stand on it instead of their own inset.
  return (
    <HappierBodyEdgeContext.Provider value>
    <View testID="review-start-steps">
      {steps.map((step, index) => (
        <ReviewStartStep
          key={index}
          index={index}
          step={step}
          expanded={open.has(index)}
          isNew={added.has(index)}
          compact={compact}
          alone={steps.length === 1}
          // Reviewers can go when testers stay: what is left is Run QA.
          removable={index > 0 || (steps[1] !== undefined && isReviewTryItStep(steps[1]))}
          asksFocus={!props.focusInComposer || steps.length > 1 || step.instructions !== ''}
          focusExpanded={openFocus.has(index)}
          onToggleFocus={toggleFocus}
          onToggle={toggle}
          onUpdate={updateStep}
          onRemove={removeStep}
          presentReviewer={props.presentReviewer}
          renderWho={props.renderWho}
          renderTryIt={props.renderTryIt}
          transcriptAvailable={props.transcriptAvailable}
          readsText={props.readsText}
          disabled={props.disabled === true}
        />
      ))}
      <View ref={addAnchor} collapsable={false}>
      <Item
        testID="review-start-add-step"
        title={t('reviewWalkthrough.start.addStep')}
        subtitle={runsOnlyTryIt ? t('reviewWalkthrough.start.kindReview')
          : offersTryIt ? t('reviewWalkthrough.start.tryIt.addOrReview')
          : t('reviewWalkthrough.start.addStepLine', { n: steps.length })}
        // Its words stand on the step titles' edge; the plus takes the steps' chevron column.
        rightElement={<Icon name="plus" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
        onPress={() => { if (offersTryIt) setAddOpen(value => !value); else void commands.invoke('review.start.steps.add'); }}
        accessibilityExpanded={offersTryIt ? addOpen : undefined}
        disabled={props.disabled}
        showChevron={false}
      />
      </View>
      <DropdownMenu testID="review-start-add-step:list" open={addOpen && offersTryIt} onOpenChange={setAddOpen} items={addItems}
        onSelect={kind => { void commands.invoke('review.start.steps.add', { kind }); }}
        popoverAnchorRef={addAnchor} placement="bottom" matchTriggerWidth={false} />
    </View>
    </HappierBodyEdgeContext.Provider>
  );
}

const ReviewStartStep = React.memo(function ReviewStartStep(
  props: Readonly<{
    index: number;
    step: ReviewDraftStep;
    alone: boolean;
    removable: boolean;
    expanded: boolean;
    isNew: boolean;
    compact: boolean;
    asksFocus: boolean;
    focusExpanded: boolean;
    onToggleFocus: (index: number) => void;
    onToggle: (index: number, expanded: boolean) => void;
    onUpdate: (
      index: number,
      change: (step: ReviewDraftStep) => ReviewDraftStep,
    ) => void;
    onRemove: (index: number) => void;
    presentReviewer: ReviewStartStepsProps['presentReviewer'];
    renderWho: ReviewStartStepsProps['renderWho'];
    renderTryIt: ReviewStartStepsProps['renderTryIt'];
    transcriptAvailable: boolean;
    readsText?: boolean;
    disabled: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const { index, step, onToggle, onUpdate, onRemove } = props;
  const testID = `review-start-step:${index}`;
  const verifies = index > 0 && step.kind === 'verify';
  const tries = isReviewTryItStep(step);
  const reviewers = React.useMemo(
    () =>
      step.reviewers.map((reviewer, reviewerIndex) => ({
        key: String(reviewerIndex),
        ...props.presentReviewer(reviewer, reviewerIndex, index),
      })),
    [index, props.presentReviewer, step.reviewers],
  );
  const warning =
    reviewers.find((reviewer) => reviewer.warning)?.warning ?? null;
  const transcriptReaders = props.transcriptAvailable && !tries ? step.reviewers.flatMap((reviewer, reviewerIndex) => {
    const presentation = reviewers[reviewerIndex];
    if (reviewer.kind === 'person' || !presentation?.canReadTranscript) return [];
    return [{ reviewerIndex, name: presentation.name, enabled: reviewer.includeSessionTranscript === true }];
  }) : [];
  const canShareFindings = verifies && step.reviewers.filter(reviewer => reviewer.kind !== 'person').length > 1;
  const sharesFindings = !tries && step.shareFindings === true;
  const setSharesFindings = (share: boolean) => onUpdate(index, current => {
    if (isReviewTryItStep(current)) return current;
    const { shareFindings: _previous, ...rest } = current;
    return share ? { ...rest, shareFindings: true } : rest;
  });
  const [menuOpen, setMenuOpen] = React.useState(false);
  const menuAnchor = React.useRef<View | null>(null);
  const menuItems = React.useMemo<readonly DropdownMenuItem[]>(
    () => [
      ...(index === 0 || tries ? [] : [{
        id: 'verify',
        testID: `${testID}:menu:verify`,
        title: t('reviewWalkthrough.start.checksFindingsOf', { n: index }),
        checked: step.kind === 'verify',
      },
      {
        id: 'review',
        testID: `${testID}:menu:review`,
        title: t('reviewWalkthrough.start.reviewsSameChanges'),
        checked: step.kind === 'review',
      }]),
      {
        id: 'remove',
        testID: `${testID}:menu:remove`,
        title: t('reviewWalkthrough.start.removeStep'),
        destructive: true,
      },
    ],
    [index, step.kind, testID, tries],
  );
  const onMenu = React.useCallback(
    (id: string) => {
      setMenuOpen(false);
      if (id === 'remove') onRemove(index);
      else if (id === 'verify' || id === 'review')
        onUpdate(index, (current) => isReviewTryItStep(current) ? current : { ...current, kind: id });
    },
    [index, onRemove, onUpdate],
  );
  const commandPrefix = `review.start.step.${index}`;
  const updateFocus = (instructions: string) => onUpdate(index, current => ({ ...current, instructions }));
  const onExpandedChange = React.useCallback(
    (next: boolean) => onToggle(index, next),
    [index, onToggle],
  );
  const commands = useCurrentUiContextLocalCommands(props.disabled ? [] : [
    {
      key: `${commandPrefix}.expanded`,
      title: t('reviewWalkthrough.start.stepOptions', { n: index + 1 }),
      description: `${commandPrefix}.expanded — Expand or collapse this step with {value: boolean}.`,
      invoke: input => {
        if (!isJsonObject(input) || typeof input.value !== 'boolean') return false;
        onExpandedChange(input.value);
      },
    },
    {
      key: `${commandPrefix}.focus`,
      title: t('reviewWalkthrough.start.focus'),
      description: `${commandPrefix}.focus — Set this step's Focus with {value: string}.`,
      invoke: input => {
        if (!isJsonObject(input) || typeof input.value !== 'string') return false;
        updateFocus(input.value);
      },
    },
    ...(index > 0 && !tries ? [{
      key: `${commandPrefix}.kind`,
      title: t('reviewWalkthrough.start.stepOptions', { n: index + 1 }),
      description: `${commandPrefix}.kind — Choose this step's kind with {value: "review" | "verify"}.`,
      invoke: (input: PluginUiJsonValueV1 | undefined) => {
        if (!isJsonObject(input)) return false;
        if (input.value !== 'review' && input.value !== 'verify') return false;
        onMenu(input.value);
      },
    }] : []),
    ...(props.removable ? [{
      key: `${commandPrefix}.remove`,
      title: t('reviewWalkthrough.start.removeStep'),
      description: `${commandPrefix}.remove — Remove this step.`,
      invoke: () => onMenu('remove'),
    }] : []),
    ...transcriptReaders.map(({ reviewerIndex, name }) => ({
      key: `${commandPrefix}.reviewer.${reviewerIndex}.transcript`,
      title: `${name} · ${t('reviewWalkthrough.start.includeTranscript')}`,
      description: `${commandPrefix}.reviewer.${reviewerIndex}.transcript — Set transcript input for this reviewer with {value: boolean}.`,
      invoke: (input: PluginUiJsonValueV1 | undefined) => {
        if (!isJsonObject(input) || typeof input.value !== 'boolean') return false;
        const include = input.value;
        onUpdate(index, current => ({
          ...current,
          reviewers: current.reviewers.map((reviewer, position) =>
            position === reviewerIndex ? withTranscript(reviewer, include) : reviewer),
        }));
      },
    })),
  ], { unbound: 'local' });

  const instruction = verifies ? (
    <View style={styles.instruction}>
      <Icon
        name="arrow-right"
        size={ICON_SIZE.xxs}
        color={theme.colors.text.secondary}
      />
      <Text style={styles.line} numberOfLines={1}>
        {t('reviewWalkthrough.start.checksFindingsOf', { n: index })}
      </Text>
    </View>
  ) : null;
  const focusLabel = t(tries ? 'reviewWalkthrough.start.tryIt.whatToCheck' : 'reviewWalkthrough.start.focus');
  const summary = (
    <View style={styles.summary}>
      <Text style={[styles.line, styles.names]} numberOfLines={1}>
        {reviewers.length > 0
          ? reviewers.map((reviewer) => reviewer.name).join(', ')
          : t(tries ? 'reviewWalkthrough.start.tryIt.noTesters' : 'reviewWalkthrough.start.noReviewers')}
      </Text>
      {warning ? (
        <View style={styles.warning}>
          <Icon
            name="warning"
            size={ICON_SIZE.xxs}
            color={theme.colors.state.attention.foreground}
          />
          <Text style={[styles.line, styles.warningText]} numberOfLines={1}>
            {warning}
          </Text>
        </View>
      ) : null}
    </View>
  );
  // Folded marks sit side by side: agent, engine and bot glyphs are bare, so an overlap would run them together.
  const marks =
    reviewers.length > 0 ? (
      <View style={styles.marks}>
        {reviewers.slice(0, FOLDED_MARKS).map((reviewer) => (
          <View key={reviewer.key} style={styles.mark}>{reviewer.mark}</View>
        ))}
        {reviewers.length > FOLDED_MARKS ? (
          <Text style={styles.more}>
            {t('reviewWalkthrough.start.moreReviewers', {
              count: reviewers.length - FOLDED_MARKS,
            })}
          </Text>
        ) : null}
      </View>
    ) : null;
  const menu =
    props.removable && props.expanded ? (
      <View ref={menuAnchor} collapsable={false}>
        <IconButton
          testID={`${testID}:menu`}
          iconName="dots-three"
          variant="plain"
          size={24}
          accessibilityLabel={t('reviewWalkthrough.start.stepOptions', {
            n: index + 1,
          })}
          disabled={props.disabled}
          onPress={() => setMenuOpen((value) => !value)}
        />
        <DropdownMenu
          testID={`${testID}:menu:list`}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          items={menuItems}
          onSelect={id => { void commands.invoke(`${commandPrefix}.${id === 'remove' ? 'remove' : 'kind'}`, { value: id }); }}
          popoverAnchorRef={menuAnchor}
          placement="bottom"
          popoverAnchorAlign="end"
          matchTriggerWidth={false}
        />
      </View>
    ) : null;

  const focus = props.asksFocus ? <View style={styles.field}>
        {props.compact && !tries ? (
          <RoundButton
            testID={`${testID}:focus-toggle`}
            title={focusLabel}
            size="small"
            display="secondary"
            style={styles.focusToggle}
            expanded={props.focusExpanded}
            trailing={<DisclosureCaret expanded={props.focusExpanded} density="compact" />}
            onPress={() => props.onToggleFocus(index)}
          />
        ) : <ReviewLabel>{focusLabel}</ReviewLabel>}
        {(!props.compact || tries || props.focusExpanded) && <FieldTextInput
          testID={`${testID}:focus`}
          value={step.instructions}
          onChangeText={updateFocus}
          placeholder={t(
            tries
              ? 'reviewWalkthrough.start.tryIt.whatToCheckPlaceholder'
              : verifies
                ? 'reviewWalkthrough.start.focusVerifyPlaceholder'
                : 'reviewWalkthrough.start.focusPlaceholder',
          )}
          accessibilityLabel={focusLabel}
          editable={!props.disabled}
        />}
      </View> : null;
  const who = <HappierBodyEdgeContext.Provider value={false}>{props.renderWho(index, step)}</HappierBodyEdgeContext.Provider>;
  // Run QA (lab `start:runqa`): one step needs no step head, and what to check leads.
  if (tries && props.alone) return <View testID={testID} style={styles.body}>
    {focus}{props.renderTryIt?.(index, step)}{who}
  </View>;

  return (
    <ExpandableItem
      testID={testID}
      expanded={props.expanded}
      onExpandedChange={onExpandedChange}
      header={({ headerProps, expanded }) => (
        <Item
          {...headerProps}
          testID={`${testID}:header`}
          title={
            <ReviewLabel>
              {t('reviewWalkthrough.start.step', {
                n: index + 1,
                title: stepTitle(step, props.readsText),
              })}
            </ReviewLabel>
          }
          titleQualifier={
            props.isNew ? t('reviewWalkthrough.start.stepNew') : null
          }
          subtitle={
            expanded ? (
              (instruction ?? undefined)
            ) : (
              <View style={styles.folded}>
                {instruction}
                {summary}
              </View>
            )
          }
          rightElement={expanded ? menu : marks}
          rightElementOutsidePressable={menu !== null}
          keepChevronWithRightElement
        />
      )}
      bodyStyle={styles.body}
    >
      {/* The Who list's menu rows hang their own inset onto the sheet's edge; they are not body-edge rows. */}
      {tries ? props.renderTryIt?.(index, step) : null}
      {who}
      {focus}
      {canShareFindings ? (
        <Item
          testID={`${testID}:share-findings`}
          title={t('reviewWalkthrough.start.shareFindings')}
          subtitle={sharesFindings ? undefined : t('reviewWalkthrough.start.eachChecksEverything')}
          accessibilityLabel={t('reviewWalkthrough.start.shareFindings')}
          accessibilityRole="switch"
          accessibilityChecked={sharesFindings}
          disabled={props.disabled}
          onPress={() => setSharesFindings(!sharesFindings)}
          showChevron={false}
          rightElement={<Switch value={sharesFindings} disabled={props.disabled} onValueChange={setSharesFindings} />}
        />
      ) : null}
      {transcriptReaders.map(({ reviewerIndex, name, enabled }) => {
        const setIncluded = (value: boolean) => {
          void commands.invoke(`${commandPrefix}.reviewer.${reviewerIndex}.transcript`, { value });
        };
        return (
          <Item
            key={reviewerIndex}
            testID={`${testID}:transcript:${reviewerIndex}`}
            title={name}
            subtitle={t('reviewWalkthrough.start.includeTranscript')}
            accessibilityLabel={`${name} · ${t('reviewWalkthrough.start.includeTranscript')}`}
            accessibilityRole="switch"
            accessibilityChecked={enabled}
            onPress={() => setIncluded(!enabled)}
            disabled={props.disabled}
            showChevron={false}
            rightElement={<Switch value={enabled} disabled={props.disabled} onValueChange={setIncluded} />}
          />
        );
      })}
    </ExpandableItem>
  );
});

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s16, paddingBottom: theme.space.s8 },
  field: { gap: theme.space.s8 },
  focusToggle: { alignSelf: 'flex-start' },
  folded: { gap: theme.space.s2 },
  instruction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
  },
  summary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    minWidth: 0,
  },
  line: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
  names: { flexShrink: 1 },
  warning: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    flexShrink: 0,
  },
  warningText: { color: theme.colors.state.attention.textForeground },
  marks: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
  mark: { width: ICON_SIZE.sm, height: ICON_SIZE.sm, alignItems: 'center', justifyContent: 'center' },
  more: {
    ...Typography.variant('meta', 'medium'),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
}));
