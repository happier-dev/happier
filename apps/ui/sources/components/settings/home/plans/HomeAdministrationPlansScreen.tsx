import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { HomePlansEditorReadV1 } from '@happier-dev/protocol/home/governance';

import {
  PLAN_LIMIT_FIELD_COLUMN_PX,
  PlanLimitMatrixHead,
  PlanLimitMatrixRow,
  type PlanLimitMatrixColumn,
} from '@/components/plans/PlanLimitMatrix';
import { planFacts } from '@/components/plans/planSurfaceCopy';
import { useNavigation } from '@/components/appShell/workspace/destinationRoute';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';
import { HomeAdministrationSection } from '@/components/settings/home/governance/HomeAdministrationSection';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { isHomeConsoleDestinationAvailable } from '@/components/settings/home/governance/homeConsoleDestinations';
import { useHomeConsoleFeatures } from '@/components/settings/home/governance/HomeConsoleNavigation';
import { homeGovernanceFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { HomeSettingKeyChip } from '@/components/settings/home/governance/HomeSettingKeyChip';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PageFrame } from '@/components/ui/layout/PageFrame';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import type { PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import {
  useHomeAdministration,
  type HomeAdministrationBinding,
} from '@/hooks/home/useHomeAdministration';
import { useHomeAdministrationRead } from '@/hooks/home/useHomeAdministrationRead';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { homePlansEditorRead } from '@/sync/engine/home/governance/homePlansEditorRead';
import { t, usePreferredLanguage } from '@/text';
import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { joinList } from '@/utils/text/joinList';
import { useDeviceType } from '@/utils/platform/responsive';

import {
  HomePlanLimitCell,
  HomePlanLimitCellMeta,
  HomePlanLimitCellPlaceholder,
  type HomePlanLimitCellActions,
} from './HomePlanLimitCell';
import {
  buildHomePlansFields,
  EMPTY_HOME_PLANS_DRAFT,
  formatHomePlansDay,
  HOME_PLANS_CONFIG_ENV_KEY,
  HOME_PLANS_SECTION_SHAPE,
  homePlansRowLabel,
  homePlansSectionDescription,
  homePlansSectionHasPlanColumns,
  homePlansSectionTitle,
  homePlansWaitingPoints,
  resolveHomePlansCell,
  settleHomePlansDraftEntry,
  summarizeHomePlansDraft,
  type HomePlansCell,
  type HomePlansDraft,
  type HomePlansDraftEntry,
  type HomePlansField,
  type HomePlansFields,
} from './homePlansEditorModel';
import { showHomePlansReview } from './HomePlansReviewSheet';

/**
 * Home → Plans (owner console, lab cloud-admin-1205 `apPlans`): the limits each plan of this Home includes, as one
 * matrix of limits against plans, and the one place its owner changes them. Edits are staged on the page and reach
 * the Home only through the review sheet's primary. Owners only, and only on a Home that sells plans, by the rule
 * its rail entry uses; nobody else's page asks the Home anything about its plan limits.
 */
export const HomeAdministrationPlansScreen = React.memo(
  function HomeAdministrationPlansScreen(
    props: Readonly<{ serverId: string }>,
  ) {
    const binding = useHomeAdministration(props.serverId);
    // Unsaved edits belong to the exact Home and Account they were typed for.
    const scopeKey =
      binding.kind === 'bound'
        ? serverAccountScopeKeySuffix(binding.scope)
        : 'unbound';
    return (
      <PlansEditor key={scopeKey} serverId={props.serverId} binding={binding} />
    );
  },
);

const NO_CELLS: ReadonlyMap<string, HomePlansCell> = new Map();

function PlansEditor(
  props: Readonly<{ serverId: string; binding: HomeAdministrationBinding }>,
) {
  const { binding } = props;
  usePreferredLanguage();
  const locale = getAppFormattingLocale();
  const governance =
    binding.kind === 'bound' && binding.state.kind === 'ready'
      ? binding.state
      : null;
  const scope = binding.kind === 'bound' ? binding.scope : null;
  const features = useHomeConsoleFeatures(props.serverId, scope, governance?.projection ?? null);
  const available =
    governance !== null &&
    isHomeConsoleDestinationAvailable('plans', governance.projection, features);
  const { snapshot, refresh, adopt } = useHomeAdministrationRead(
    available ? homePlansEditorRead : null,
    scope,
  );
  const read = snapshot?.data ?? null;
  const fields = React.useMemo(
    () => (read ? buildHomePlansFields(read) : null),
    [read],
  );
  const [draft, setDraft] = React.useState<HomePlansDraft>(
    EMPTY_HOME_PLANS_DRAFT,
  );
  const [rejected, setRejected] = React.useState<string | null>(null);
  const [activePath, setActivePath] = React.useState<string | null>(null);

  // Each cell keeps its identity while nothing about it changed, so a keystroke redraws the one cell it is in.
  const previousCells = React.useRef(NO_CELLS);
  const cells = React.useMemo(() => {
    if (!fields) return NO_CELLS;
    const next = new Map<string, HomePlansCell>();
    for (const field of fields.ordered) {
      next.set(
        field.path,
        retainDeep(
          previousCells.current.get(field.path),
          resolveHomePlansCell(fields, field, draft, locale),
        ),
      );
    }
    return next;
  }, [draft, fields, locale]);
  previousCells.current = cells;
  const staged = React.useMemo(
    () => (fields ? summarizeHomePlansDraft(fields, draft, locale) : null),
    [draft, fields, locale],
  );

  // The page reads the latest limits and draft when a cell or the bar acts, without re-keying every cell's handlers.
  const latest = React.useRef({ fields, draft, locale, read });
  latest.current = { fields, draft, locale, read };
  const [inputs] = React.useState(() => ({ current: new Map<string, Readonly<{ focus: () => void }>>() }));
  const actions = React.useMemo<HomePlanLimitCellActions>(() => {
    const stage = (path: string, entry: HomePlansDraftEntry | null) => {
      setRejected(null);
      setDraft((current) => {
        const { [path]: _previous, ...rest } = current.entries;
        return {
          ...current,
          entries: entry ? { ...rest, [path]: entry } : rest,
        };
      });
    };
    const fieldAt = (path: string) =>
      latest.current.fields?.ordered.find((field) => field.path === path) ??
      null;
    return {
      onText: (path, text) => stage(path, { kind: 'text', text }),
      onNoLimit: (path) => stage(path, { kind: 'noLimit' }),
      onDefault: (path) => stage(path, { kind: 'default' }),
      onRestore: (path) => stage(path, null),
      onFocus: setActivePath,
      onBlur: (path) => {
        const field = fieldAt(path);
        const current = latest.current;
        if (field && current.fields)
          setDraft((value) =>
            settleHomePlansDraftEntry(
              current.fields!,
              field,
              value,
              current.locale,
            ),
          );
      },
      onSubmit: (path) => {
        const field = fieldAt(path);
        if (!field) return;
        // On to the same plan's next limit; the last one keeps the focus.
        const column = (latest.current.fields?.ordered ?? []).filter(
          (candidate) => candidate.planId === field.planId,
        );
        const next =
          column[column.findIndex((candidate) => candidate.path === path) + 1];
        if (next) inputs.current.get(next.path)?.focus();
      },
      register: (path, input) => {
        if (input) inputs.current.set(path, input);
        else inputs.current.delete(path);
      },
    };
  }, []);

  const discard = React.useCallback(() => {
    setRejected(null);
    setDraft(EMPTY_HOME_PLANS_DRAFT);
  }, []);
  const navigation = useNavigation();
  const dirty = staged !== null && (staged.count > 0 || staged.invalid !== null);
  useUnsavedDraftNavigationGuard({ navigation, isDirty: dirty, onDiscard: discard, tag: 'HomeAdministrationPlansScreen.beforeRemove' });
  const resetAll = React.useCallback(() => {
    setRejected(null);
    setDraft((current) => ({ ...current, resetAll: true }));
  }, []);
  const applied = React.useCallback(
    (next: HomePlansEditorReadV1) => {
      adopt(next);
      setRejected(null);
      setDraft(EMPTY_HOME_PLANS_DRAFT);
    },
    [adopt],
  );

  const held = read !== null && snapshot?.failure != null;
  const homeName = 'homeName' in binding ? binding.homeName : '';
  const meta = React.useMemo<readonly PageHeaderMetaFact[] | undefined>(() => {
    // Nothing to say on a page that is not this viewer's, nor while its limits could not be read.
    if (governance !== null && !available) return undefined;
    if (!fields) {
      return snapshot?.failure
        ? undefined
        : [
            {
              key: 'overrides',
              text: t('homeGovernance.plansEditor.meta.changed', { count: 4 }),
              pending: true,
            },
          ];
    }
    return [
      {
        key: 'overrides',
        testID: 'home-plans-overrides',
        text:
          fields.overriddenCount === 0
            ? t('homeGovernance.plansEditor.meta.allDefault')
            : t('homeGovernance.plansEditor.meta.changed', {
                count: fields.overriddenCount,
              }),
      },
      ...(fields.teamPlanName
        ? [
            {
              key: 'teams',
              text: t('homeGovernance.plansEditor.meta.teamSeats', {
                plan: fields.teamPlanName,
              }),
            },
          ]
        : []),
    ];
  }, [available, fields, governance, snapshot?.failure]);

  const phone = useDeviceType() === 'phone';
  const canResetAll =
    fields !== null && fields.overriddenCount > 0 && !draft.resetAll && !held;
  const resetAllButton = (context: HomeAdministrationContext) =>
    canResetAll && context.mutationsAvailable ? (
      <RoundButton
        testID="home-plans-reset-all"
        display="ghost"
        title={t('homeGovernance.plansEditor.resetAll')}
        leading={<ResetGlyph />}
        onPress={resetAll}
      />
    ) : null;

  return (
    <HomeAdministrationSection
      serverId={props.serverId}
      title={t('homeGovernance.plansEditor.title')}
      description={
        homeName
          ? t('homeGovernance.plansEditor.description', { home: homeName })
          : t('homeGovernance.plansEditor.descriptionUnnamed')
      }
      meta={meta}
      renderLoading={() => <PlansPlaceholder />}
      // A phone keeps Reset all at the end of the page; its navigation bar has no room for a quiet word.
      pageActions={(context) =>
        phone ? {} : { actions: resetAllButton(context) ?? undefined }
      }
      pinnedBar={(context) =>
        staged && dirty ? (
          <PlansStagedBar
            phone={phone}
            title={
              staged.invalid
                ? t('homeGovernance.plansEditor.staged.fix', {
                    count: staged.invalid.count,
                  })
                : staged.resetAllOnly
                  ? t('homeGovernance.plansEditor.resetAll')
                  : t('homeGovernance.plansEditor.staged.unsaved', {
                      count: staged.count,
                    })
            }
            detail={
              staged.invalid
                ? staged.invalid.first
                : staged.resetAllOnly
                  ? t('homeGovernance.plansEditor.staged.returnToDefaults', {
                      count: staged.count,
                    })
                  : formatList(staged.places, locale)
            }
            rejected={rejected}
            reviewDisabled={
              staged.invalid !== null ||
              staged.count === 0 ||
              !context.mutationsAvailable ||
              held
            }
            onDiscard={discard}
            onReview={() => {
              const current = latest.current;
              if (!current.read) return;
              setRejected(null);
              showHomePlansReview({
                scope: context.scope,
                homeName: context.homeName,
                read: current.read,
                draft: current.draft,
                onRead: adopt,
                onApplied: applied,
                onRejected: setRejected,
                onApprovalPending: (artifactId) =>
                  context.requestApproval?.(artifactId),
              });
            }}
          />
        ) : null
      }
    >
      {(context) => {
        const isOwner = context.projection.capabilities.manageHomeSettings;
        if (isOwner && features.hasPlanCatalogue === null) return <PlansPlaceholder />;
        if (!available) {
          return (
            <ItemGroup>
              {isOwner ? (
                <SurfaceStateCard
                  testID="home-plans-unavailable"
                  kind="unavailable"
                  size="line"
                  title={t('homeGovernance.plansEditor.unavailableTitle')}
                  reason={t('homeGovernance.plansEditor.unavailableBody')}
                />
              ) : (
                <SurfaceStateCard
                  testID="home-plans-forbidden"
                  kind="denied"
                  size="line"
                  title={t('homeGovernance.forbiddenTitle')}
                  reason={t('homeGovernance.plansEditor.ownersOnly')}
                />
              )}
            </ItemGroup>
          );
        }
        if (!fields) {
          const failure = snapshot?.failure ?? null;
          if (!failure) return <PlansPlaceholder />;
          return (
            <ItemGroup>
              {failure.code === 'plans_config_invalid' ? (
                // The Home's own configuration is wrong: asking again would ask the same question.
                <SurfaceStateCard
                  testID="home-plans-config-invalid"
                  kind="unavailable"
                  size="line"
                  title={t('homeGovernance.plansEditor.configInvalid.title')}
                  reason={`${t('homeGovernance.plansEditor.configInvalid.beforeKey', { home: context.homeName })} ${HOME_PLANS_CONFIG_ENV_KEY} ${t('homeGovernance.plansEditor.configInvalid.afterKey', { home: context.homeName })}`}
                  reasonContent={
                    <>
                      {`${t('homeGovernance.plansEditor.configInvalid.beforeKey', { home: context.homeName })} `}
                      <HomeSettingKeyChip
                        envKey={HOME_PLANS_CONFIG_ENV_KEY}
                        testID="home-plans-config-key"
                      />
                      {` ${t('homeGovernance.plansEditor.configInvalid.afterKey', { home: context.homeName })}`}
                    </>
                  }
                />
              ) : (
                <SurfaceStateCard
                  testID="home-plans-read-failed"
                  kind="error"
                  size="line"
                  title={t('homeGovernance.plansEditor.readFailed')}
                  reason={
                    homeGovernanceFailureNotice(failure, { effect: 'read' })
                      .body
                  }
                  action={{
                    testID: 'home-plans-retry',
                    label: t('homeGovernance.plansEditor.tryAgain'),
                    onPress: refresh,
                    busy: snapshot?.loading === true,
                  }}
                />
              )}
            </ItemGroup>
          );
        }
        const readOnly = held || !context.mutationsAvailable;
        return (
          <>
            {held ? (
              <ItemGroup surface="none">
<SurfaceFreshnessLine
                testID="home-plans-stale"
                asOf={snapshot?.readAt ?? null}
                reason={t('homeGovernance.plansEditor.heldReason', {
                  home: context.homeName,
                })}
                busy={snapshot?.loading === true}
                action={{
                  label: t('homeGovernance.plansEditor.tryAgain'),
                  onPress: refresh,
                }}
              />
</ItemGroup>
            ) : null}
            {fields.waiting ? (
              <AttentionBanner
                testID="home-plans-waiting"
                tone="neutral"
                icon={<WaitingGlyph />}
                title={t('homeGovernance.plansEditor.waiting.title', {
                  count: fields.waiting.fields.length,
                  date: formatHomePlansDay(
                    fields.waiting.effectiveAtMs,
                    locale,
                  ),
                })}
                description={t('homeGovernance.plansEditor.waiting.body')}
                points={homePlansWaitingPoints(fields, locale).map((point) => [
                  point,
                ])}
              />
            ) : null}
            <PlansMatrix
              fields={fields}
              cells={cells}
              staged={staged?.notDefaultByPlan ?? null}
              activePath={activePath}
              readOnly={readOnly}
              phone={phone}
              actions={actions}
            />
            {phone && resetAllButton(context) ? (
              <ItemGroup surface="none">
                <SectionButtonRow>{resetAllButton(context)}</SectionButtonRow>
              </ItemGroup>
            ) : null}
          </>
        );
      }}
    </HomeAdministrationSection>
  );
}

/**
 * The staged edits, pinned under the page's scroll: how many limits would change and where, Discard, and the one
 * primary that opens the review. The Home's refusal of the values is said under the buttons, beside the edits. A phone
 * stacks the sentence over two equal buttons; elsewhere the buttons close the sentence's line.
 */
function PlansStagedBar(
  props: Readonly<{
    phone: boolean;
    title: string;
    detail: string;
    rejected: string | null;
    reviewDisabled: boolean;
    onDiscard: () => void;
    onReview: () => void;
  }>,
) {
  const fill = props.phone ? { style: styles.barButtonFill } : {};
  const lead = (
    <View style={styles.barLead}>
      <Text style={styles.barTitle} testID="home-plans-staged-title">
        {props.title}
      </Text>
      <Text style={styles.barSub} numberOfLines={1}>
        {props.detail}
      </Text>
    </View>
  );
  const discardButton = (
    <RoundButton
      testID="home-plans-discard"
      size="small"
      display="ghost"
      title={t('homeGovernance.plansEditor.discard')}
      onPress={props.onDiscard}
      {...fill}
    />
  );
  const reviewButton = (
    <RoundButton
      testID="home-plans-review"
      size="small"
      title={t('homeGovernance.plansEditor.reviewChanges')}
      disabled={props.reviewDisabled}
      onPress={props.onReview}
      {...fill}
    />
  );
  const refusal = {
    footnote: props.rejected,
    footnoteTone: 'danger',
    footnoteTestID: 'home-plans-rejected',
  } as const;
  return (
    <PagePinnedBar testID="home-plans-staged">
      <PageFrame content="column" column="reading" style={styles.barColumn}>
        {props.phone ? (
          <View style={styles.barStack}>
            {lead}
            <SectionButtonRow {...refusal}>
              <View style={styles.barButton}>{discardButton}</View>
              <View style={styles.barButton}>{reviewButton}</View>
            </SectionButtonRow>
          </View>
        ) : (
          <SectionButtonRow
            {...refusal}
            trailing={
              <>
                {discardButton}
                {reviewButton}
              </>
            }
          >
            {lead}
          </SectionButtonRow>
        )}
      </PageFrame>
    </PagePinnedBar>
  );
}

function ResetGlyph() {
  const { theme } = useUnistyles();
  return (
    <Icon
      name="arrow-counter-clockwise"
      size={ICON_SIZE.sm}
      color={theme.colors.text.secondary}
    />
  );
}

function WaitingGlyph() {
  const { theme } = useUnistyles();
  return (
    <Icon
      name="clock"
      size={ICON_SIZE.sm}
      color={theme.colors.text.secondary}
    />
  );
}

function formatList(parts: readonly string[], locale: string): string {
  return joinList(parts, locale);
}

/** The narrowest label column a plan's fields may stand beside; under it the page shows one plan at a time. */
const LABEL_COLUMN_MIN_PX = 160;

/**
 * The limits: every plan beside the others while their fields fit next to a readable label, otherwise one plan at a
 * time behind a segmented switch whose tabs count what differs on each plan, so nothing hides.
 */
const PlansMatrix = React.memo(function PlansMatrix(
  props: Readonly<{
    fields: HomePlansFields;
    cells: ReadonlyMap<string, HomePlansCell>;
    /** How many cells of each plan differ from their default or carry an edit. */
    staged: ReadonlyMap<string, number> | null;
    activePath: string | null;
    readOnly: boolean;
    phone: boolean;
    actions: HomePlanLimitCellActions;
  }>,
) {
  const { fields, cells, actions } = props;
  const { theme } = useUnistyles();
  const [widthPx, setWidthPx] = React.useState<number | null>(null);
  const onLayout = React.useCallback(
    (event: LayoutChangeEvent) => setWidthPx(event.nativeEvent.layout.width),
    [],
  );
  const columnsNeedPx =
    LABEL_COLUMN_MIN_PX +
    fields.columns.length * (PLAN_LIMIT_FIELD_COLUMN_PX + theme.space.s12) +
    2 * PAGE_LIST_METRICS.rowPaddingHorizontalPx;
  // Before the first layout a phone is known to be narrow; anything else starts with the plans side by side.
  const onePlan = widthPx === null ? props.phone : widthPx < columnsNeedPx;
  const [planId, setPlanId] = React.useState<string | null>(null);
  const shownPlanId = fields.columns.some((column) => column.id === planId)
    ? planId
    : (fields.columns.at(-1)?.id ?? null);
  const columns = React.useMemo<readonly PlanLimitMatrixColumn[]>(
    () =>
      onePlan
        ? fields.columns.filter((column) => column.id === shownPlanId)
        : fields.columns,
    [fields.columns, onePlan, shownPlanId],
  );
  const tabs = React.useMemo(
    () =>
      fields.columns.map((column) => {
        const count = props.staged?.get(column.id) ?? 0;
        return {
          id: column.id,
          label: column.name,
          ...(count > 0 ? { count: String(count) } : {}),
        };
      }),
    [fields.columns, props.staged],
  );

  const renderCell = (field: HomePlansField | null, metaElsewhere: boolean) => {
    const cell = field ? cells.get(field.path) : undefined;
    return cell ? (
      <HomePlanLimitCell
        cell={cell}
        active={props.activePath === cell.field.path}
        readOnly={props.readOnly}
        metaElsewhere={metaElsewhere}
        actions={actions}
      />
    ) : null;
  };

  return (
    <View onLayout={onLayout} testID="home-plans-editor">
      {onePlan && fields.columns.length > 1 ? (
        <ItemGroup surface="none">
          <SegmentedTabBar
            role="radiogroup"
            accessibilityLabel={t('homeGovernance.plansEditor.planSwitch')}
            testIDPrefix="home-plans-plan"
            tabs={tabs}
            activeTabId={shownPlanId}
            onSelectTab={setPlanId}
          />
        </ItemGroup>
      ) : null}
      {fields.sections.map((section) => {
        const hasPlanColumns = homePlansSectionHasPlanColumns(section.id);
        const sectionColumns = hasPlanColumns ? columns : STANDALONE_COLUMN;
        return (
          <ItemGroup
            key={section.id}
            testID={`home-plans-section:${section.id}`}
            title={homePlansSectionTitle(section.id)}
            description={homePlansSectionDescription(section.id)}
          >
            {!hasPlanColumns || onePlan ? null : (
              <PlanLimitMatrixHead cells="fields" columns={sectionColumns} />
            )}
            {section.rows.map((row) => {
              const fieldOf = (column: PlanLimitMatrixColumn) =>
                !hasPlanColumns
                  ? (row.fields[0] ?? null)
                  : (row.fields[
                      fields.columns.findIndex(
                        (candidate) => candidate.id === column.id,
                      )
                    ] ?? null);
              // With one field in the row its meta line stands under the label, where it has the room.
              const single = sectionColumns.length === 1 && onePlan;
              const only = single ? fieldOf(sectionColumns[0]!) : null;
              const onlyCell = only ? cells.get(only.path) : undefined;
              return (
                <PlanLimitMatrixRow
                  key={row.id}
                  cells="fields"
                  testID={`home-plans-row:${row.id}`}
                  title={row.title}
                  sub={row.sub}
                  columns={sectionColumns}
                  note={
                    onlyCell ? (
                      <HomePlanLimitCellMeta
                        cell={onlyCell}
                        readOnly={props.readOnly}
                        placement="label"
                        onDefault={actions.onDefault}
                      />
                    ) : undefined
                  }
                  renderCell={(column) => renderCell(fieldOf(column), single)}
                />
              );
            })}
          </ItemGroup>
        );
      })}
    </View>
  );
});

/** Fields that belong to the Home or to Team subscriptions have no personal plan column. */
const STANDALONE_COLUMN: readonly PlanLimitMatrixColumn[] = Object.freeze([
  { id: 'standalone', name: '' },
]);

/** How many plans the loading shape stands for until the Home says which it sells: the Happier Cloud catalog's three. */
const PENDING_COLUMNS: readonly PlanLimitMatrixColumn[] = Object.freeze(
  ['a', 'b', 'c'].map((id) => ({ id, name: '' })),
);

/** The plan switch's tabs before the Home names its plans: the real bar's slot, no words yet. */
const PENDING_TABS = PENDING_COLUMNS.map((column) => ({
  id: column.id,
  label: '\u00A0',
}));
const ignoreTab = () => {};

/**
 * The page's known shape, held while the Home and its limits are read: every section's title, its head and its rows at
 * the heights the limits take when they land. A phone shows one plan at a time, so it also holds the plan switch's
 * place: the real bar, disabled and unnamed, hidden from assistive technology until the plans land.
 */
function PlansPlaceholder() {
  const phone = useDeviceType() === 'phone';
  const facts = planFacts();
  const loadingLabel = t('homeGovernance.loading');
  return (
    <View testID="home-plans-loading">
      {phone ? (
        <ItemGroup surface="none">
          <View
            testID="home-plans-plan-switch-pending"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            aria-hidden
          >
            <SegmentedTabBar
              role="radiogroup"
              disabled
              tabs={PENDING_TABS}
              activeTabId={null}
              onSelectTab={ignoreTab}
            />
          </View>
        </ItemGroup>
      ) : null}
      {HOME_PLANS_SECTION_SHAPE.map((section) => {
        const hasPlanColumns = homePlansSectionHasPlanColumns(section.id);
        const columns =
          !hasPlanColumns || phone ? STANDALONE_COLUMN : PENDING_COLUMNS;
        return (
          <ItemGroup
            key={section.id}
            title={homePlansSectionTitle(section.id)}
            description={homePlansSectionDescription(section.id)}
          >
            {!hasPlanColumns || phone ? null : (
              <PlanLimitMatrixHead cells="fields" columns={columns} />
            )}
            {section.rows.map((rowId) => (
              <PlanLimitMatrixRow
                key={rowId}
                cells="fields"
                loadingLabel={loadingLabel}
                {...homePlansRowLabel(rowId, facts)}
                columns={columns}
                renderCell={() => (
                  <HomePlanLimitCellPlaceholder metaElsewhere={phone} />
                )}
              />
            ))}
          </ItemGroup>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The bar's column is the page's column less its sheet inset, so its words start on the sections' edge.
  barColumn: { paddingHorizontal: PAGE_LIST_METRICS.sheetInsetPx },
  barLead: { flexShrink: 1, minWidth: 0 },
  barStack: { gap: theme.space.s8 },
  barButton: { flex: 1, minWidth: 0 },
  barButtonFill: { alignSelf: 'stretch' },
  barTitle: {
    ...Typography.variant('label', 'medium'),
    color: theme.colors.text.primary,
  },
  barSub: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
}));
