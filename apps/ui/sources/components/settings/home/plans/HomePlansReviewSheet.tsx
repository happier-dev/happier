import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierDecisionBlock,
  HappierField,
  HappierMetadata,
  HappierRadioChoiceList,
  type HappierLocalDateTimeDraft,
} from '@happier-dev/plugin-ui/presentation';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { HomePlansEditorReadV1 } from '@happier-dev/protocol/home/governance';

import { PLAN_FACT_GLYPHS } from '@/components/plans/offer/PlanChanges';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { HomeSettingKeyChip } from '@/components/settings/home/governance/HomeSettingKeyChip';
import { homeGovernanceFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { LocalDateTimeEditor } from '@/components/ui/dateTime/LocalDateTimeEditor';
import { Icon } from '@/components/ui/icons/Icon';
import { SkeletonTitle } from '@/components/ui/lists/SkeletonRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import {
  applyHomePlansEditor,
  previewHomePlansEditor,
  readHomePlansEditor,
  type HomePlansEditorPreviewV1,
} from '@/sync/ops/home/homePlansEditorOperations';
import { t, usePreferredLanguage } from '@/text';
import { getAppFormattingLocale, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import {
  buildHomePlansFields,
  buildHomePlansReview,
  formatHomePlansDay,
  homePlansSectionTitle,
  HOME_PLANS_OVERRIDES_ENV_KEY,
  parseHomePlansDay,
  type HomePlansDraft,
  type HomePlansReviewLine,
} from './homePlansEditorModel';

export type HomePlansReviewProps = Readonly<{
  scope: ServerAccountScope;
  homeName: string;
  /** The limits as the page read them when the review opened; the sheet reads again itself when they are stale. */
  read: HomePlansEditorReadV1;
  /** The page's unsaved edits, as they stood when the review opened. */
  draft: HomePlansDraft;
  /** The sheet read newer limits (someone else changed the Home): the page shows them under the same edits. */
  onRead: (read: HomePlansEditorReadV1) => void;
  /** The Home took the change: its answer is the page's limits now, and the edits are done. */
  onApplied: (read: HomePlansEditorReadV1) => void;
  /** The Home does not accept the values: said on the page, beside the edits. */
  onRejected: (message: string) => void;
  /** A shared-Action approval the Home asked for; the console keeps it reachable. */
  onApprovalPending?: (artifactId: string) => void;
}>;

type OkImpact = Extract<HomePlansEditorPreviewV1['impact'], { status: 'ok' }>;
type Count =
  | Readonly<{ kind: 'counting' }>
  | Readonly<{ kind: 'counted'; impact: OkImpact; candidate: HomePlansEditorPreviewV1['candidate'] }>
  | Readonly<{ kind: 'unavailable' }>;
type Refusal =
  | Readonly<{ kind: 'stale' }>
  | Readonly<{ kind: 'locked' }>
  | Readonly<{ kind: 'message'; text: string }>;
type When = 'now' | 'date';

/**
 * The Home refused what was sent (a value, a field or the date). None of these names a field, so the sheet hands the
 * Home's words back to the page, beside the edits, where they can be fixed.
 */
const VALUES_REFUSED: ReadonlySet<string> = new Set([
  'invalid_plan_change',
  'invalid_plan_field',
  'invalid_plan_limit',
  'invalid_effective_at',
]);

function valuesRefused(failure: HomeActionFailure): string | null {
  return failure.code && VALUES_REFUSED.has(failure.code)
    ? homeGovernanceFailureNotice(failure, { effect: 'write' }).body
    : null;
}
const NO_DAY: HappierLocalDateTimeDraft = Object.freeze({
  date: '',
  time: '00:00',
});

/**
 * Review and apply (lab cloud-admin-1205 `apPlans` review, schedule, stale, unavailable, locked): what the staged
 * edits change per plan, who they reach as the Home counts it now, the Always-On capacity already set up against the
 * new limits, and when. One primary names the result. Nothing is written before it; the Home's refusal stays in the
 * sheet beside the edits, and a refusal of the values themselves returns to the page where they can be fixed.
 */
export function HomePlansReviewSheet(
  props: HomePlansReviewProps & CustomModalInjectedProps,
) {
  const {
    scope,
    draft,
    onClose,
    setChrome,
    onRead,
    onApplied,
    onRejected,
    onApprovalPending,
  } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const phoneSheet = useIsBottomSheet();
  usePreferredLanguage();
  const locale = getAppFormattingLocale();
  const [read, setRead] = React.useState(props.read);
  const fields = React.useMemo(() => buildHomePlansFields(read), [read]);
  const [count, setCount] = React.useState<Count>({ kind: 'counting' });
  const candidate = count.kind === 'counted' ? count.candidate : null;
  const review = React.useMemo(
    () => buildHomePlansReview(fields, draft, locale, candidate),
    [candidate, draft, fields, locale],
  );
  const [attempt, setAttempt] = React.useState(0);
  const [refusal, setRefusal] = React.useState<Refusal | null>(null);
  const [busy, setBusy] = React.useState<'applying' | 'reading' | null>(null);
  const [when, setWhen] = React.useState<When>('now');
  const [day, setDay] = React.useState<HappierLocalDateTimeDraft>(NO_DAY);
  const inFlight = React.useRef(false);

  const reject = React.useCallback(
    (message: string) => {
      onRejected(message);
      onClose();
    },
    [onClose, onRejected],
  );

  // The count is asked when the sheet opens, again on Try again and again after the limits were read again.
  const inputKey = JSON.stringify(review.input);
  React.useEffect(() => {
    const controller = new AbortController();
    setCount({ kind: 'counting' });
    void previewHomePlansEditor({
      scope,
      signal: controller.signal,
      ...review.input,
    }).then((outcome) => {
      if (controller.signal.aborted) return;
      if (outcome.kind === 'failed') {
        const refused = valuesRefused(outcome.failure);
        return refused ? reject(refused) : setCount({ kind: 'unavailable' });
      }
      const { impact, candidate } = outcome.value;
      if (impact.status === 'ok') return setCount({ kind: 'counted', impact, candidate });
      if (impact.status === 'invalid')
        return reject(t('homeGovernance.plansEditor.refused.invalidValues'));
      return setCount({ kind: 'unavailable' });
    });
    return () => controller.abort();
    // `inputKey` is the input's value; the object itself is rebuilt with every read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, inputKey, reject, scope]);

  const startsAtMs = when === 'date' ? parseHomePlansDay(day.date) : null;
  const dayInPast = startsAtMs !== null && startsAtMs <= Date.now();
  const scheduleReady = when === 'now' || (startsAtMs !== null && !dayInPast);

  const apply = React.useCallback(async () => {
    if (inFlight.current || !scheduleReady) return;
    inFlight.current = true;
    setBusy('applying');
    setRefusal(null);
    try {
      const outcome = await applyHomePlansEditor({
        scope,
        expectedRevision: read.revision,
        ...review.input,
        ...(startsAtMs === null
          ? {}
          : { effectiveAt: new Date(startsAtMs).toISOString() }),
      });
      if (outcome.kind === 'succeeded') {
        onApplied(outcome.value);
        return onClose();
      }
      if (outcome.kind === 'approval_pending') {
        onApprovalPending?.(outcome.artifactId);
        return onClose();
      }
      // The Home's plan-limit refusals are read by their own words, whether or not the Home error family lists them.
      const failure: HomeActionFailure = outcome.failure;
      if (failure.code === 'home_settings_revision_conflict')
        return setRefusal({ kind: 'stale' });
      if (failure.code === 'plans_overrides_deployment_locked')
        return setRefusal({ kind: 'locked' });
      const refused = valuesRefused(failure);
      if (refused) return reject(refused);
      if (isActionApprovalDeclinedErrorCode(failure.code)) return;
      setRefusal({
        kind: 'message',
        text: homeGovernanceFailureNotice(failure, { effect: 'write' }).body,
      });
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }, [
    onApplied,
    onApprovalPending,
    onClose,
    read.revision,
    reject,
    review.input,
    scheduleReady,
    scope,
    startsAtMs,
  ]);

  const readAgain = React.useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy('reading');
    try {
      const outcome = await readHomePlansEditor({ scope });
      // Still unread: the refusal stays, with the same way forward.
      if (outcome.kind !== 'succeeded') return;
      onRead(outcome.value);
      // The newer limits may already hold every edit: then there is nothing left to apply.
      if (
        buildHomePlansReview(buildHomePlansFields(outcome.value), draft, locale)
          .count === 0
      )
        return onClose();
      setRead(outcome.value);
      setRefusal(null);
      setAttempt((value) => value + 1);
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }, [draft, locale, onClose, onRead, scope]);

  const countAgain = React.useCallback(
    () => setAttempt((value) => value + 1),
    [],
  );

  const waitingDay = fields.waiting
    ? formatHomePlansDay(fields.waiting.effectiveAtMs, locale)
    : null;
  const startsDay =
    startsAtMs !== null && !dayInPast
      ? formatHomePlansDay(startsAtMs, locale, 'short')
      : null;
  const locked = refusal?.kind === 'locked';
  const stale = refusal?.kind === 'stale';
  const unavailable = !refusal && count.kind === 'unavailable';
  const counted = count.kind === 'counted' ? count.impact : null;
  const teams = counted
    ? counted.plans.reduce((sum, plan) => sum + plan.affectedTeams, 0)
    : 0;

  const title = locked
    ? t('homeGovernance.plansEditor.locked.title')
    : t('homeGovernance.plansEditor.review.title', {
        count: review.count,
        home: props.homeName,
      });
  const subtitle =
    refusal || unavailable
      ? t('homeGovernance.plansEditor.review.nothingApplied')
      : counted
        ? t('homeGovernance.plansEditor.review.reachAll', {
            accounts: counted.affectedAccounts,
            teams,
          })
        : t('homeGovernance.plansEditor.review.counting');
  const note = startsDay
    ? t('homeGovernance.plansEditor.review.nothingBefore', { date: startsDay })
    : t('homeGovernance.plansEditor.review.nothingUntilConfirm');
  const primary = stale
    ? {
        title: t('homeGovernance.plansEditor.review.readAgain'),
        onPress: () => void readAgain(),
        disabled: false,
        loading: busy === 'reading',
      }
    : unavailable
      ? {
          title: t('homeGovernance.plansEditor.tryAgain'),
          onPress: countAgain,
          disabled: false,
          loading: false,
        }
      : {
          title:
            when === 'now'
              ? t('homeGovernance.plansEditor.review.applyNow')
              : startsDay
                ? t('homeGovernance.plansEditor.review.scheduleFor', {
                    date: startsDay,
                  })
                : t('homeGovernance.plansEditor.review.schedule'),
          onPress: () => void apply(),
          // Limits are not applied without the count, nor scheduled without a day.
          disabled: counted === null || !scheduleReady,
          loading: busy === 'applying',
        };

  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      title,
      subtitle,
      testID: 'home-plans-review',
      scrollHost: 'bounded',
      phonePresentation: 'sheet',
      dimensions: { size: 'md' },
      footer: locked ? (
        <ModalCardFooterActions>
          <RoundButton
            size="small"
            title={t('common.close')}
            testID="home-plans-review-close"
            onPress={onClose}
          />
        </ModalCardFooterActions>
      ) : (
        <ModalCardFooterActions
          // A phone sheet has no room for the note beside its stacked actions: the body carries it there.
          {...(refusal || unavailable || phoneSheet
            ? {}
            : { note, noteTestID: 'home-plans-review-note' })}
          cancel={{
            onPress: onClose,
            testID: 'home-plans-review-cancel',
            title: t('homeGovernance.plansEditor.review.keepEditing'),
            disabled: busy !== null,
          }}
        >
          <RoundButton
            size="small"
            testID="home-plans-review-primary"
            title={primary.title}
            disabled={primary.disabled}
            loading={primary.loading}
            onPress={primary.onPress}
          />
        </ModalCardFooterActions>
      ),
    });
    // `primary` is rebuilt each render from the values listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    busy,
    locked,
    note,
    onClose,
    phoneSheet,
    primary.disabled,
    primary.loading,
    primary.title,
    apply,
    readAgain,
    countAgain,
    refusal,
    setChrome,
    stale,
    subtitle,
    title,
    unavailable,
  ]);

  const columns: readonly [string, string] = [
    t('homeGovernance.plansEditor.review.now'),
    startsDay
      ? t('homeGovernance.plansEditor.review.fromDate', { date: startsDay })
      : t('homeGovernance.plansEditor.review.after'),
  ];
  const compare = (
    heading: string,
    lines: readonly HomePlansReviewLine[],
    testID: string,
  ) => (
    <HappierMetadata
      presentation="compare"
      theme={pluginTheme}
      title={heading}
      heading={heading}
      columns={columns}
      testID={testID}
      entries={lines.map((line) => ({
        label: line.label,
        value: line.now,
        nextValue: line.next,
        glyph: (
          <Icon
            name={
              line.rowId === 'grace'
                ? 'clock-counter-clockwise'
                : line.rowId === 'subscriberCap' || line.rowId === 'teamSubscriberCap'
                  ? 'users'
                  : PLAN_FACT_GLYPHS[line.rowId]
            }
            size={13}
            color={theme.colors.text.secondary}
          />
        ),
        testID: `${testID}-${line.rowId}`,
      }))}
    />
  );
  const reachOf = (planId: string) =>
    counted?.plans.find((plan) => plan.planId === planId) ?? null;
  const number = (value: number) => formatWithCachedNumberFormatter(value, locale);
  // The sentence that names the deployment key, in the words around it: the key itself is drawn as a chip.
  const lockedBefore = t('homeGovernance.plansEditor.locked.leadBeforeKey', {
    home: props.homeName,
  });
  const lockedAfter = t('homeGovernance.plansEditor.locked.leadAfterKey', {
    home: props.homeName,
  });
  const overWords = (over: number) =>
    over > 0
      ? t('homeGovernance.plansEditor.review.over', { count: number(over) })
      : t('homeGovernance.plansEditor.review.noneOver');
  const capacity =
    counted &&
    (counted.alwaysOn.managedServers.enrolled > 0 ||
      counted.alwaysOn.serverMonitors.configured > 0)
      ? counted.alwaysOn
      : null;
  const busyNow = busy !== null;

  return (
    <CorePluginUiPresentationScope>
      <View
        style={[styles.body, { paddingHorizontal: gutter }]}
        testID="home-plans-review-body"
      >
        {review.plans.map((plan) => {
          const reach = reachOf(plan.planId);
          return (
            <View key={plan.planId} style={styles.block}>
              {compare(
                plan.name,
                plan.lines,
                `home-plans-review-plan:${plan.planId}`,
              )}
              {refusal || unavailable ? null : counted ? (
                reach ? (
                  <Text
                    style={styles.reach}
                    testID={`home-plans-review-reach:${plan.planId}`}
                  >
                    {t('homeGovernance.plansEditor.review.reach', {
                      accounts: reach.affectedAccounts,
                      teams: reach.affectedTeams,
                    })}
                  </Text>
                ) : null
              ) : (
                // The reach line holds its place while the Home counts.
                <View
                  style={styles.reachPending}
                  testID={`home-plans-review-counting:${plan.planId}`}
                >
                  <SkeletonTitle
                    lineHeight={Typography.variant('body').lineHeight}
                    line="meta"
                  />
                </View>
              )}
            </View>
          );
        })}
        {review.teamCap ? (
          <View style={styles.block}>
            {compare(homePlansSectionTitle('teamSubscriberCap'), [review.teamCap], 'home-plans-review-team')}
          </View>
        ) : null}
        {review.grace ? (
          <View style={styles.block}>
            {compare(
              t('homeGovernance.plansEditor.review.graceTitle'),
              [review.grace],
              'home-plans-review-grace',
            )}
          </View>
        ) : null}

        {stale ? (
          <SurfaceStateCard
            testID="home-plans-review-stale"
            kind="warning"
            size="line"
            lineLayout="notice"
            iconName="arrows-clockwise"
            title={t('homeGovernance.plansEditor.stale.title')}
            reason={t('homeGovernance.plansEditor.stale.body', {
              count: review.count,
            })}
            accessibilitySemantics="alert"
          />
        ) : locked ? (
          <SurfaceStateCard
            testID="home-plans-review-locked"
            kind="denied"
            size="line"
            lineLayout="notice"
            iconName="lock"
            title={[lockedBefore, HOME_PLANS_OVERRIDES_ENV_KEY, lockedAfter]
              .filter(Boolean)
              .join(' ')}
            titleContent={
              <>
                {lockedBefore ? `${lockedBefore} ` : null}
                <HomeSettingKeyChip
                  envKey={HOME_PLANS_OVERRIDES_ENV_KEY}
                  testID="home-plans-review-locked-key"
                />
                {lockedAfter ? ` ${lockedAfter}` : null}
              </>
            }
            reason={t('homeGovernance.plansEditor.locked.body')}
            accessibilitySemantics="alert"
          />
        ) : refusal?.kind === 'message' ? (
          <SurfaceStateCard
            testID="home-plans-review-message"
            kind="error"
            size="line"
            title={refusal.text}
            accessibilitySemantics="alert"
          />
        ) : unavailable ? (
          <SurfaceStateCard
            testID="home-plans-review-unavailable"
            kind="unavailable"
            size="line"
            lineLayout="notice"
            title={t('homeGovernance.plansEditor.countUnavailable.title')}
            reason={t('homeGovernance.plansEditor.countUnavailable.body', {
              home: props.homeName,
            })}
            accessibilitySemantics="alert"
          />
        ) : null}

        {refusal?.kind === 'stale' || locked || unavailable ? null : (
          <>
            {capacity ? (
              <HappierDecisionBlock
                theme={pluginTheme}
                testID="home-plans-review-capacity"
                title={t('homeGovernance.plansEditor.review.capacityTitle')}
                lead={t('homeGovernance.plansEditor.review.capacityLead')}
                frame="quiet"
                divided
              >
                <HappierMetadata
                  presentation="leaders"
                  theme={pluginTheme}
                  entries={[
                    {
                      label: t('planSurface.factServers'),
                      value: `${t('homeGovernance.plansEditor.review.enrolled', { count: number(capacity.managedServers.enrolled) })} · ${overWords(capacity.managedServers.overLimit)}`,
                      ...(capacity.managedServers.overLimit > 0
                        ? { tone: 'warning' as const }
                        : {}),
                      glyph: (
                        <Icon
                          name={PLAN_FACT_GLYPHS.servers}
                          size={13}
                          color={theme.colors.text.secondary}
                        />
                      ),
                      testID: 'home-plans-review-capacity-servers',
                    },
                    {
                      label: t('planSurface.factMonitors'),
                      value: `${t('homeGovernance.plansEditor.review.configured', { count: number(capacity.serverMonitors.configured) })} · ${overWords(capacity.serverMonitors.overLimit)}`,
                      ...(capacity.serverMonitors.overLimit > 0
                        ? { tone: 'warning' as const }
                        : {}),
                      glyph: (
                        <Icon
                          name={PLAN_FACT_GLYPHS.monitors}
                          size={13}
                          color={theme.colors.text.secondary}
                        />
                      ),
                      testID: 'home-plans-review-capacity-monitors',
                    },
                  ]}
                />
              </HappierDecisionBlock>
            ) : null}
            <HappierField
              label={t('homeGovernance.plansEditor.review.when')}
              theme={pluginTheme}
            >
              <HappierRadioChoiceList<When>
                presentation="rows"
                theme={pluginTheme}
                accessibilityLabel={t('homeGovernance.plansEditor.review.when')}
                testIDPrefix="home-plans-review-when"
                value={when}
                disabled={busyNow}
                onChange={setWhen}
                options={[
                  {
                    id: 'now',
                    title: t('homeGovernance.plansEditor.review.now'),
                    description: t(
                      'homeGovernance.plansEditor.review.whenNowBody',
                    ),
                    ...(when === 'now' && waitingDay
                      ? {
                          detail: (
                            <Text
                              style={styles.replaces}
                              testID="home-plans-review-keeps-waiting"
                            >
                              {t(
                                'homeGovernance.plansEditor.review.keepsWaiting',
                                { date: waitingDay },
                              )}
                            </Text>
                          ),
                        }
                      : {}),
                  },
                  {
                    id: 'date',
                    title: t('homeGovernance.plansEditor.review.whenDate'),
                    description: t(
                      'homeGovernance.plansEditor.review.whenDateBody',
                    ),
                    ...(when === 'date'
                      ? {
                          detail: (
                            <View style={styles.date}>
                              <LocalDateTimeEditor
                                parts="date"
                                value={day}
                                onChange={setDay}
                                testIDPrefix="home-plans-review-date"
                                labels={{
                                  date: t(
                                    'homeGovernance.plansEditor.review.day',
                                  ),
                                  time: t(
                                    'homeGovernance.plansEditor.review.day',
                                  ),
                                  pastInstant: t('homeGovernance.plansEditor.refused.invalidDate'),
                                }}
                              />
                              {dayInPast ? (
                                <Text
                                  style={styles.dayError}
                                  accessibilityRole="alert"
                                  testID="home-plans-review-day-past"
                                >
                                  {t('homeGovernance.plansEditor.refused.invalidDate')}
                                </Text>
                              ) : null}
                              {waitingDay ? (
                                <Text
                                  style={styles.replaces}
                                  testID="home-plans-review-replaces-waiting"
                                >
                                  {t(
                                    'homeGovernance.plansEditor.review.replacesWaiting',
                                    { date: waitingDay },
                                  )}
                                </Text>
                              ) : null}
                            </View>
                          ),
                        }
                      : {}),
                  },
                ]}
              />
            </HappierField>
          </>
        )}
        {phoneSheet && !refusal && !unavailable ? (
          <Text style={styles.phoneNote} testID="home-plans-review-note">
            {note}
          </Text>
        ) : null}
      </View>
    </CorePluginUiPresentationScope>
  );
}

export function showHomePlansReview(props: HomePlansReviewProps): void {
  Modal.show({
    component: HomePlansReviewSheet,
    webPlacement: 'top',
    chrome: {
      kind: 'card',
      header: 'question',
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      dimensions: { size: 'md' },
    },
    props,
  });
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s20, paddingBottom: theme.space.s16 },
  block: { gap: theme.space.s6 },
  reach: {
    ...Typography.variant('body'),
    color: theme.colors.text.secondary,
  },
  reachPending: { width: '50%' },
  date: { gap: theme.space.s8, paddingTop: theme.space.s8 },
  replaces: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  dayError: {
    ...Typography.variant('meta'),
    color: theme.colors.state.danger.textForeground,
  },
  phoneNote: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    textAlign: 'center',
  },
}));
