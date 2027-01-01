import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { USAGE_EXPORT_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { CLIPBOARD_ACTION_IDS } from '@happier-dev/protocol/actions/clipboardActionIdsV1';
import * as React from 'react';
import { UsageAccountingMetricSchema } from '@happier-dev/protocol/inputs/usageQuery';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { formatHappierDataExactValue, formatHappierDataShare, UsageRecapBody, type UsageRecapHighlight } from '@happier-dev/plugin-ui/presentation';
import { getUsageQueryKey } from '@happier-dev/protocol/inputs/usageQuery';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { UsageExportFieldSchema, UsageFileResultSchema, type UsageExportDocument, type UsageExportInput } from '@happier-dev/protocol/usage/usageExport';
import { composeUsageRecap } from '@happier-dev/protocol/usage/composeUsageRecap';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { Modal } from '@/modal';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { useWidgetFrameBodyCaption, WidgetFrameBodyCaptionContext, WidgetFrameHeaderActionContext } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { useWidgetFrameBodyActions } from '@/components/widgets/frame/widgetFrameBodyActions';
import { WidgetFrameHeaderAction } from '@/components/widgets/frame/widgetFrameHeaderBinding';
import { UsageFlowWidget } from './UsageFlowWidget';
import type { UsageFilterState } from '@/sync/api/account/usageAnalytics';
import { qualifyUsageRecapTotal, readUsageRecapTotals, readUsageRecapViewStreak, buildUsageRecapCardModels } from '@/sync/domains/usage/recap/buildUsageRecapCardModels';
import { ClipboardWriteResultSchema } from '@happier-dev/protocol/actions/clipboardActionFamily';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { getPreferredLanguage, t } from '@/text';
import { deliverUsageExportDocument, deliverUsageTextDocument } from '../usageExportFile';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useCurrentUiContextCommandBridge, useCurrentUiContextLocalCommands, type CurrentUiContextCommandInvocation } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { projectActionResultForCurrentUiCommand } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import type { CurrentUiContextVoiceInvocationOutcome } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import {
  UsageBodyInsufficient,
  UsageBodyNoUsage,
  usagePeriodPhrase,
  useUsageAnalyticsView,
  useUsagePluginTheme,
  type UsageBodyProps,
  joinUsageCaption, useUsageCardCaptionFacts,
} from './usageBodyKit';
import { RecapStorySurface } from './recap/RecapStorySurface';
import { openUsageRecapComposer } from './recap/UsageRecapComposer';
import { formatIdentifierLabel, formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';
import { readUsageAppCallsEnvironmentIds } from '@/sync/domains/usage/usageAppCallsSource';
import { readUsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { usageComparison } from '../usageComparisonPresentation';
import { usageCostBasisChipLabel } from '@/sync/domains/usage/resolveUsageCostModeLabel';
import { UsageWorkAutopsy } from './UsageWorkAutopsy';
import { UsageRecordsStyleBody } from './UsageChartStyleBodies';
import { Text } from '@/components/ui/text/Text';
import { Icon } from '@/components/ui/icons/Icon';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { useDeviceType } from '@/utils/platform/responsive';
import { resolveUsageMeasuredTokens } from '@/sync/api/account/usageMeasuredTokens';
import { buildUsageRecapHeadline } from '@/sync/domains/usage/recap/buildUsageRecapHeadline';
import { projectUsageRecordFacts, resolveUsageChartMetric } from './usageChartModels';
import { formatUsageChartMetric, usageChartDateLabels } from './usageChartHost';
import { formatUsageDuration, formatUsageNightWindow } from './usageHowYouWorkPresentation';
import { projectUsageCostPerMergedPr, readUsageMergedInPeriodCount, usageWorkMergeDurationMs } from './usageWorkPresentation';
import { usageWorkPullRequestTitle } from './UsageWorkParts';

/** The report's fact row holds the lab's four. */
const FACT_CELLS = 4;

/** One body per widget: its Style own-input picks the encoding of the same question. */
export function UsageRecapWidget(props: UsageBodyProps) {
  if (props.presentation?.style === 'personalRecords') return <UsageRecordsStyleBody {...props} />;
  return <UsageRecapWidgetOriginal {...props} />;
}

/**
 * Recap (lab urecap/s2wrap): the period's highlights from the same admitted slice, then the two
 * private outputs — the story, and the one stat-card composer behind Share. Existing summary/JSON/CSV
 * exports stay here as quiet actions on the same facts.
 */
function UsageRecapWidgetOriginal(props: UsageBodyProps): React.ReactElement {
  const theme = useUsagePluginTheme();
  const { theme: appTheme } = useUnistyles();
  const shownQuery = props.slice.shownQuery;
  const shownKey = getUsageQueryKey(shownQuery);
  const delivery = React.useRef<AbortController | null>(null);
  const [exporting, setExporting] = React.useState<UsageExportInput['format'] | null>(null);
  const [exportNotice, setExportNotice] = React.useState<'exportFailed' | 'deliveryUnconfirmed' | null>(null);
  const [exportsOpen, setExportsOpen] = React.useState(false);
  const Bridge = useCurrentUiContextCommandBridge();
  const commandsRef = React.useRef<Readonly<{ invoke: (key: string, input?: PluginUiJsonValueV1) => unknown }> | null>(null);
  React.useEffect(() => {
    setExportNotice(null);
    setExporting(null);
    return () => { delivery.current?.abort(); delivery.current = null; };
  }, [shownKey, props.serverId]);
  const exportFields = React.useMemo(() => Object.keys(props.slice.accounting ?? {}).flatMap(key => {
    const field = UsageExportFieldSchema.safeParse(key);
    return field.success ? [field.data] : [];
  }), [props.slice.accounting]);
  const execution = useMountedActionExecution(props.serverId);
  const exportFacts = async (format: UsageExportInput['format'], invoke: typeof execution.execute,
    commandSignal?: AbortSignal): Promise<CurrentUiContextVoiceInvocationOutcome> => {
    if (!execution.isCurrent()) return { ok: false, code: 'stale_surface' };
    if (delivery.current !== null) return projectActionResultForCurrentUiCommand({
      ok: false, errorCode: 'action_in_progress', error: 'action_in_progress',
    });
    const controller = new AbortController();
    delivery.current = controller;
    const cancellation = mergeAbortSignals([controller.signal, commandSignal]);
    const isCurrent = () => !cancellation.signal.aborted && execution.isCurrent();
    const settle = (outcome: ActionExecuteResult) => {
      if (isCurrent()) {
        setExportNotice(outcome.ok || outcome.errorCode === 'cancelled' || isActionApprovalDeclinedErrorCode(outcome.errorCode)
          ? null : outcome.errorCode === 'outcome_unobservable' ? 'deliveryUnconfirmed' : 'exportFailed');
      }
      return projectActionResultForCurrentUiCommand(outcome);
    };
    const refuse = (errorCode: string) => settle({ ok: false, errorCode, error: errorCode });
    setExporting(format);
    setExportNotice(null);
    try {
      const received: { document?: UsageExportDocument } = {};
      const executed = await invoke(USAGE_EXPORT_ACTION_ID_V1, {
        query: shownQuery, format, fields: format === 'text' ? ['totals']
          : [...new Set([...exportFields, 'contributions' as const])],
      }, { signal: cancellation.signal, ...(format === 'text' ? {} : { executorOptions: {
        usageExportDocument: document => { received.document = document; },
      } }) });
      if (!executed.ok || isDeferredApprovalResult(executed)) return settle(executed);
      if (!isCurrent()) return refuse('cancelled');
      const deliveryOptions = { isCurrent, action: 'save' } as const;
      let fileDelivery;
      if (received.document) {
        fileDelivery = await deliverUsageExportDocument(received.document, deliveryOptions);
      } else {
        // Headless callers can supply the wire file envelope through their admitted child executor.
        const file = UsageFileResultSchema.parse(executed.result);
        const content = new TextDecoder().decode(decodeBase64(file.base64));
        if (format === 'text') {
          const copied = await invoke(CLIPBOARD_ACTION_IDS[0], { text: content }, { signal: cancellation.signal });
          if (!copied.ok || isDeferredApprovalResult(copied)) return settle(copied);
          const receipt = ClipboardWriteResultSchema.safeParse(copied.result);
          return receipt.success ? settle({ ...copied, result: receipt.data }) : refuse('invalid_action_output');
        }
        fileDelivery = await deliverUsageTextDocument({ content, fileName: file.fileName, mimeType: file.mediaType, ...deliveryOptions });
      }
      if (fileDelivery.kind === 'cancelled') return refuse('cancelled');
      if (fileDelivery.kind === 'delivered') return settle({ ok: true, result: fileDelivery });
      return settle({ ok: false, errorCode: fileDelivery.reason, error: fileDelivery.reason, details: fileDelivery });
    } catch {
      return refuse(isCurrent() ? 'delivery_failed' : 'cancelled');
    } finally {
      cancellation.dispose();
      if (delivery.current === controller) { delivery.current = null; setExporting(null); }
    }
  };
  const localExport = React.useRef<(format: UsageExportInput['format']) => void>(() => {});
  localExport.current = format => { void exportFacts(format, execution.execute); };
  const busy = exporting !== null;
  const exportActions = React.useMemo((): (ItemAction & { format: UsageExportInput['format'] })[] => [
    { format: 'text', id: `${props.testID}.copySummary`, title: t('common.copyWithLabel', { label: t('usage.summary.title') }), icon: 'copy',
      disabled: busy, onPress: () => localExport.current('text') },
    { format: 'json', id: `${props.testID}.json`, title: t('files.repositoryTree.actions.download'), icon: 'download',
      disabled: busy, onPress: () => localExport.current('json') },
    { format: 'csv', id: `${props.testID}.csv`, title: t('usage.exportCsv'), icon: 'file-arrow-down',
      disabled: busy, onPress: () => localExport.current('csv') },
  ], [busy, props.testID]);
  // In a frame that lends its header, Share and Play stand in the header (lab urecap-M) and the exports join the
  // frame's own ⋯: a body never draws a second menu beside it. Unframed, all three stay inline.
  const headerLent = React.useContext(WidgetFrameHeaderActionContext) !== null;
  useWidgetFrameBodyActions(headerLent ? exportActions : null);
  // Identity-stable: the frame re-renders on every publish, so a new renderer would publish again.
  const renderHeaderActions = React.useCallback(() => <>
    <RoundButton size="small" display="secondary" title={t('usage.recap.play')}
      onPress={() => { void commandsRef.current?.invoke('story'); }} testID={`${props.testID}.play`} />
    <RoundButton size="small" display="secondary" title={t('usage.board.recap.shareCard')}
      onPress={() => { void commandsRef.current?.invoke('composer'); }} testID={`${props.testID}.share`} />
  </>, [props.testID]);
  const viewModel = useUsageAnalyticsView(props.slice, props.query);
  // Legacy story shaping consumes the admitted response; it does not select a new period.
  const period = 'all' as const;
  const filters = React.useMemo<UsageFilterState>(
    () => ({
      period,
      metric: UsageAccountingMetricSchema.parse(props.query.metric),
      costMode: props.query.costBasis,
      focus: null,
    }),
    [period, props.query.metric, props.query.costBasis],
  );
  const autopsy = typeof shownQuery.session === 'string' || shownQuery.session?.length === 1
    ? <UsageWorkAutopsy {...props} testID={`${props.testID}.autopsy`} /> : null;
  const cards = React.useMemo(
    () => viewModel === null ? [] : buildUsageRecapCardModels({ viewModel, filters, query: shownQuery }),
    [viewModel, filters, shownQuery],
  );
  const highlights = React.useMemo(
    () => viewModel === null ? [] : cards
      .map((highlight): UsageRecapHighlight => {
        const base = { id: highlight.id, testID: highlight.testID, label: highlight.label,
          // A bounded streak's "at least" is the fact row's small lead, never baked into its figure (GO 344 RI D2).
          value: highlight.id === 'streak' && typeof highlight.numericValue === 'number'
            ? t('usage.board.charts.daysCount', { count: highlight.numericValue })
            : formatIdentifierLabel(highlight.value), detail: highlight.subtitle };
        const count = highlight.id === 'model' ? highlight.modelSwitchCount
          : highlight.id === 'rhythm' && highlight.visual?.kind === 'rankBars' ? highlight.visual.rows[0]?.value : undefined;
        if (count == null) return base;
        const exact = formatHappierDataExactValue(count, getAppFormattingLocale());
        return !highlight.subtitle.includes(exact)
          ? { ...base, datum: { label: highlight.value, value: t(highlight.id === 'model' ? 'usage.modelSwitchesCount' : 'usage.eventsCount', { count, shown: exact }), subtitle: highlight.label } }
          : base;
      }),
    [viewModel, cards],
  );
  // The report's lead and its observed bests (lab urecap-M): one sentence of the period's measured facts, then the best
  // day (the Personal records owner's busiest day) and the fastest merge (the Outcomes owner's open-to-merged time).
  const headline = React.useMemo(() => {
    if (viewModel === null) return null;
    const streak = readUsageRecapViewStreak(viewModel);
    return buildUsageRecapHeadline({
      period: usagePeriodPhrase(shownQuery),
      ...readUsageRecapTotals(viewModel),
      agents: (props.slice.accounting?.breakdowns?.agent ?? []).map(row => ({ agentId: row.key, label: row.label,
        tokens: resolveUsageMeasuredTokens(row.tokens).total })),
      mergedPrCount: readUsageMergedInPeriodCount(props.slice),
      streakDays: streak?.days ?? null,
      streakLowerBound: streak?.bound === 'at_least',
    });
  }, [viewModel, shownQuery, props.slice.accounting, props.slice.workSummary, props.slice.mergedOutcomes]);
  // The same measured tokens the headline's lead share reads. A cost chart gets none: these are shares of tokens.
  const legendShares = React.useMemo(() => {
    const total = viewModel === null || filters.metric === 'cost' ? null : readUsageRecapTotals(viewModel).tokens;
    if (total === null || total <= 0) return undefined;
    return new Map((props.slice.accounting?.breakdowns?.agent ?? []).flatMap((row): [string, string][] => {
      const tokens = resolveUsageMeasuredTokens(row.tokens).total;
      return tokens === null || tokens <= 0 ? [] : [[row.key, formatHappierDataShare(tokens / total, getAppFormattingLocale())]];
    }));
  }, [viewModel, filters.metric, props.slice.accounting]);
  const bests = React.useMemo((): UsageRecapHighlight[] => {
    const rows: UsageRecapHighlight[] = [];
    const metric = resolveUsageChartMetric(props.query.metric, 'tokens');
    const mark = <Icon name="sparkle" size={16} color={appTheme.colors.text.secondary} />;
    const records = projectUsageRecordFacts(props.slice, metric, Date.now());
    const best = records?.busiestDay;
    if (best) {
      const reading = formatUsageChartMetric(metric, best.value, records.currency);
      rows.push({ id: 'bestDay', mark, testID: `${props.testID}.bestDay`, label: t('usage.board.recap.bestDay'),
        value: usageChartDateLabels(shownQuery).day(best.date),
        // A quantity with its unit ("34 tokens"); every other measure's formatter already carries its unit (GO 344 RI D4).
        detail: metric === 'tokens' ? t('usage.board.recap.tokensValue', { value: reading }) : reading });
    }
    let fastest: Readonly<{ ms: number; pullRequest: NonNullable<typeof props.slice.work>['outcomes'][number]['pullRequest'] }> | null = null;
    for (const outcome of props.slice.work?.outcomes ?? []) {
      const ms = usageWorkMergeDurationMs(outcome.pullRequest);
      if (ms !== null && (fastest === null || ms < fastest.ms)) fastest = { ms, pullRequest: outcome.pullRequest };
    }
    if (fastest) rows.push({ id: 'fastestMerge', mark, testID: `${props.testID}.fastestMerge`, label: t('usage.board.recap.fastestMerge'),
      value: formatUsageDuration(fastest.ms), detail: usageWorkPullRequestTitle(fastest.pullRequest) });
    const saved = viewModel?.cacheSavings?.cacheSavingsUsd ?? null;
    if (saved !== null && saved > 0) rows.push({ id: 'cacheSavings', mark, testID: `${props.testID}.cacheSavings`,
      label: t('usage.cacheSavings'), value: formatUsageCost(saved, 'USD'), detail: t('usage.board.recap.savingDetail') });
    return rows;
  }, [props.slice, props.query.metric, shownQuery, props.testID, viewModel, appTheme.colors.text.secondary]);
  // One fact row (lab urecap-M): the tokens, what they are worth, what merged and the night's share. A fact the period did
  // not produce gets no cell (82B B2); its place goes to the streak, the busiest window or the go-to model.
  // A lower bound reads as the Period summary sets it: a small "at least" before the figure, so the cell's value is the
  // figure alone and fits its column on a phone (R2, finding 13).
  const streakQualifier = cards.find(card => card.id === 'streak')?.qualifier;
  const facts = React.useMemo((): FactStripFact[] => {
    if (viewModel === null) return [];
    const lead = (qualifier: string | undefined) => qualifier
      ? { lead: <Text variant="label" style={{ color: appTheme.colors.text.secondary }}>{qualifier}</Text> } : {};
    const exact = (value: number) => formatHappierDataExactValue(value, getAppFormattingLocale());
    const totals = readUsageRecapTotals(viewModel);
    const rows: FactStripFact[] = [];
    if (totals.tokens !== null) {
      const value = formatTokenCount(totals.tokens);
      const accounting = props.slice.accounting;
      const before = props.slice.comparison?.accounting;
      const beforeTokens = before ? resolveUsageMeasuredTokens(before.totals.tokens) : null;
      const change = usageComparison(totals.tokens,
        viewModel.hero.totalTokensFromParts || !beforeTokens || beforeTokens.fromParts ? null : beforeTokens.total,
        { current: readUsageCoverageTotalBound(accounting?.coverage, 'tokens'), previous: readUsageCoverageTotalBound(before?.coverage, 'tokens') });
      rows.push({ key: 'usage', testID: 'usage-recap-usage-card', label: t('usage.tokens'), value, ...lead(totals.tokensQualifier),
        ...(change ? { detail: `${change.value} ${t('usage.board.page.vsPrevious')}` } : {}),
        ...(value.includes(exact(totals.tokens)) ? {} : { datum: { label: t('usage.tokens'),
          value: `${qualifyUsageRecapTotal(exact(totals.tokens), totals.tokensQualifier)} ${t('usage.tokens')}` } }) });
    }
    if (totals.cost !== null) {
      const value = formatUsageCost(totals.cost, totals.currency);
      const kind = viewModel.pageCost?.selection?.kind ?? null;
      // "Worth" is the tokens at API prices; money that was really charged or reported keeps its own name.
      const label = kind === 'api_equivalent' ? t('usage.board.recap.worth') : t('usage.cost');
      rows.push({ key: 'worth', testID: `${props.testID}.worth`, label, value, ...lead(totals.costQualifier),
        ...(kind === null ? {} : { detail: usageCostBasisChipLabel(kind, readUsageAppCallsEnvironmentIds(shownQuery.sources) !== null) }),
        ...(value.includes(exact(totals.cost)) ? {} : { datum: { label,
          value: qualifyUsageRecapTotal(`${totals.currency} ${exact(totals.cost)}`, totals.costQualifier) } }) });
    }
    const merged = readUsageMergedInPeriodCount(props.slice) ?? 0;
    if (merged > 0) {
      const each = projectUsageCostPerMergedPr(props.slice, shownQuery.session, viewModel.pageCost);
      rows.push({ key: 'merged', testID: `${props.testID}.merged`, label: t('usage.board.page.mergedPrs'), value: String(merged),
        ...(each === null ? {} : { detail: t('usage.board.work.boughtEach', { count: merged,
          amount: qualifyUsageRecapTotal(formatUsageCost(each.amountUsd, totals.currency), each.atLeast ? t('usage.board.page.atLeast') : undefined) }) }) });
    }
    const night = props.slice.howYouWork?.nightShift;
    if (night && (night.observedBusyMs ?? 0) > 0) rows.push({ key: 'night', testID: `${props.testID}.night`, label: t('usage.board.recap.field_night'),
      value: formatUsageDuration(night.observedBusyMs!), detail: formatUsageNightWindow(night, shownQuery.timeZoneOffsetMinutes) });
    // A model id is a long identifier: its cell takes two shares (a phone row) and goes last (82B N-E).
    const unnamed = ['—', t('usage.board.page.unattributed')];
    for (const id of ['streak', 'rhythm', 'model']) {
      const highlight = rows.length < FACT_CELLS ? highlights.find(candidate => candidate.id === id && !unnamed.includes(candidate.value)) : undefined;
      // The streak's card line repeats the period the sentence above already names; in this strip the streak stands alone.
      if (highlight) rows.push({ key: id, testID: highlight.testID, label: highlight.label, value: highlight.value,
        ...(id === 'streak' ? lead(streakQualifier) : { detail: highlight.detail }),
        ...(id === 'model' ? { wide: true, name: true } : {}),
        ...(highlight.datum ? { datum: highlight.datum } : {}) });
    }
    return rows;
  }, [viewModel, highlights, streakQualifier, appTheme.colors.text.secondary, props.slice, props.testID, shownQuery]);
  const phone = useDeviceType() === 'phone';
  // The caption says the card is private; what a streak counts opens from the streak, not a caption beside it (82B Recap #3).
  const { period: cardPeriod } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(joinUsageCaption(cardPeriod, t('usage.board.recap.captionPeriod')));

  const openComposer = React.useCallback((invocation: CurrentUiContextCommandInvocation) => {
    openUsageRecapComposer({ query: shownQuery, serverId: props.serverId, invocation,
      initialPeriod: shownQuery.period.relative }, Bridge);
  }, [shownQuery, props.serverId, Bridge]);
  const playStory = React.useCallback(() => {
    if (!viewModel) return;
    const recap = composeUsageRecap({ input: {
      query: shownQuery, style: 'daybreak', format: 'story', sourceSelection: 'whole_usage',
      selectedFields: ['agentMix', 'work', 'night', 'parallel', 'coach'],
    }, snapshot: props.slice });
    let modalId: string | null = null;
    const close = () => {
      if (modalId) {
        Modal.hide(modalId);
        modalId = null;
      }
    };
    modalId = Modal.show({
      component: RecapStorySurface,
      phonePresentation: 'sheet',
      commandBridge: Bridge,
      onRequestClose: close,
      props: {
        viewModel,
        filters,
        query: shownQuery,
        cacheSavings: viewModel.cacheSavings,
        recap: recap.kind === 'composed' ? recap : undefined,
        onDismiss: close,
        onShare: (invocation: CurrentUiContextCommandInvocation) => { close(); openComposer(invocation); },
      },
    });
  }, [viewModel, filters, shownQuery, props.slice, openComposer, Bridge]);
  const commands = useCurrentUiContextLocalCommands(viewModel && highlights.length ? [
    { key: 'composer', title: t('usage.board.recap.shareCard'),
      invoke: (_input: unknown, _context: unknown, invocation: CurrentUiContextCommandInvocation) => openComposer(invocation) },
    { key: 'story', title: t('usage.recap.play'), invoke: playStory },
    { key: 'exports', title: t('common.moreActions'), invoke: (input?: PluginUiJsonValueV1) => setExportsOpen(typeof input === 'boolean' ? input : !exportsOpen) },
    ...exportActions.map(action => ({ key: `export:${action.format}`, title: action.title,
      invoke: (_input: unknown, context: ActionExecutorContext, invocation: CurrentUiContextCommandInvocation) =>
        exportFacts(action.format, (...args) => invocation.execute(execution, ...args), context.signal) })),
  ] : []);
  commandsRef.current = commands;
  if (!viewModel)
    return (
      <UsageRecapBody theme={theme} model={{ highlights }} testID={props.testID}
        state={<UsageBodyNoUsage slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />}
        autopsy={autopsy} />
    );
  if (highlights.length === 0)
    return (
      <UsageRecapBody theme={theme} model={{ highlights }} testID={props.testID}
        state={<UsageBodyInsufficient
          testID={`${props.testID}.empty`}
          replacesContent={false}
          // The promise, not an apology (GO 344 RI D5, premium-feel §6); the page's "Start a session" stays the one action.
          title={t('usage.board.recap.noRecapReason')}
        />}
        autopsy={autopsy} />
    );
  // The report reads top to bottom (lab urecap-M): the sentence, one ruled row of the period's figures, the period by
  // Agent second (the stock Usage flow body, its frame slots kept the Recap's own), then the highlights in one row.
  // Share and Play stand in the frame's header.
  const inlineActions = <>
    {/* The one primary: the private card is what this widget makes (lab urecap/s2card). */}
    <RoundButton
      size="small"
      title={t('usage.board.recap.shareCard')}
      onPress={() => { void commands.invoke('composer'); }}
      testID={`${props.testID}.share`}
    />
    <RoundButton
      size="small"
      display="secondary"
      title={t('usage.recap.play')}
      onPress={() => { void commands.invoke('story'); }}
      testID={`${props.testID}.play`}
    />
    {/* The facts behind the card are three quiet exports behind one overflow, not three more buttons. */}
    <ItemRowActions
      title={t('common.moreActions')}
      overflowOnly
      overflowOpen={exportsOpen}
      onOverflowOpenChange={setExportsOpen}
      overflowTriggerTestID={`${props.testID}.exports`}
      overflowTriggerAccessibilityLabel={t('common.moreActions')}
      actions={exportActions}
    />
  </>;
  return (
    <View style={{ gap: appTheme.space.s20 }}>
      {headline ? <Text variant={phone ? 'title' : 'display'} emphasis="semiBold" testID={`${props.testID}.headline`}
        style={{ color: appTheme.colors.text.primary }}>{headline}</Text> : null}
      <FactStrip facts={facts} layout="columns" scale="headline" narrow={phone} testID={`${props.testID}.facts`} />
      <View style={{ gap: appTheme.space.s8 }} testID={`${props.testID}.period`}>
        <Text variant="heading" emphasis="semiBold" style={{ color: appTheme.colors.text.primary }}>
          {usagePeriodPhrase(shownQuery)}</Text>
        <Text variant="label" style={{ color: appTheme.colors.text.secondary }}>{(said => said.charAt(0).toLocaleUpperCase(getPreferredLanguage()) + said.slice(1))(t('usage.board.page.byAgent'))}</Text>
        <WidgetFrameBodyCaptionContext.Provider value={null}>
          <UsageFlowWidget {...props} id="usage_flow" presentation={undefined} testID={`${props.testID}.flow`}
            {...(legendShares ? { legendShares } : {})} />
        </WidgetFrameBodyCaptionContext.Provider>
      </View>
      <View style={{ gap: appTheme.space.s4 }}>
      {bests.length > 0 ? <Text variant="heading" emphasis="semiBold" style={{ color: appTheme.colors.text.primary }}>
        {t('usage.board.recap.field_highlights')}</Text> : null}
      <UsageRecapBody theme={theme} model={{ highlights: bests }} testID={props.testID}
        highlightBorderColor={appTheme.colors.border.subtle} highlightSpacing={appTheme.space}
        autopsy={autopsy}
        actions={headerLent ? undefined : inlineActions}
        notice={exportNotice ? <SurfaceFreshnessLine testID={`${props.testID}.exportNotice`} tone="warning"
          reason={t(`usage.board.recap.${exportNotice}`)} /> : null} />
      </View>
      {headerLent ? <WidgetFrameHeaderAction>{renderHeaderActions}</WidgetFrameHeaderAction> : null}
    </View>
  );
}
