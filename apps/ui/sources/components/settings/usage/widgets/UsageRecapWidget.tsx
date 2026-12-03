import { USAGE_EXPORT_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { CLIPBOARD_ACTION_IDS } from '@happier-dev/protocol/actions/clipboardActionIdsV1';
import * as React from 'react';
import { UsageAccountingMetricSchema } from '@happier-dev/protocol/inputs/usageQuery';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { formatHappierDataValue, UsageRecapBody, type UsageRecapHighlight } from '@happier-dev/plugin-ui/presentation';
import { getUsageQueryKey } from '@happier-dev/protocol/inputs/usageQuery';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDeferredApprovalResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { UsageExportFieldSchema, UsageFileResultSchema, type UsageExportInput } from '@happier-dev/protocol/usage/usageExport';
import { composeUsageRecap } from '@happier-dev/protocol/usage/composeUsageRecap';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { Modal } from '@/modal';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import type { UsageFilterState } from '@/sync/api/account/usageAnalytics';
import { buildUsageRecapCardModels } from '@/sync/domains/usage/recap/buildUsageRecapCardModels';
import { ClipboardWriteResultSchema } from '@happier-dev/protocol/actions/clipboardActionFamily';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { getPreferredLanguage, t } from '@/text';
import { deliverUsageTextDocument } from '../usageExportFile';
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
} from './usageBodyKit';
import { usageActiveDayBasis } from './usageChartHost';
import { RecapStorySurface } from './recap/RecapStorySurface';
import { openUsageRecapComposer } from './recap/UsageRecapComposer';
import { formatIdentifierLabel } from '@/utils/format/usageNumbers';
import { UsageWorkAutopsy } from './UsageWorkAutopsy';
import { UsageRecordsStyleBody } from './UsageChartStyleBodies';
import { Text } from '@/components/ui/text/Text';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { useDeviceType } from '@/utils/platform/responsive';
import { resolveUsageMeasuredTokens } from '@/sync/api/account/usageMeasuredTokens';
import { buildUsageRecapHeadline } from '@/sync/domains/usage/recap/buildUsageRecapHeadline';
import { projectUsageRecordFacts, resolveUsageChartMetric } from './usageChartModels';
import { formatUsageChartMetric, usageChartDateLabels, usageChartMetricName } from './usageChartHost';
import { formatUsageDuration } from './usageHowYouWorkPresentation';
import { usageWorkMergeDurationMs } from './usageWorkPresentation';
import { usageWorkPullRequestTitle } from './UsageWorkParts';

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
  const exportFacts = async (format: UsageExportInput['format'], invocation: CurrentUiContextCommandInvocation,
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
      const executed = await invocation.execute(execution, USAGE_EXPORT_ACTION_ID_V1, {
        query: shownQuery, format, fields: format === 'text' ? ['totals']
          : [...new Set([...exportFields, 'contributions' as const])],
      }, { signal: cancellation.signal });
      if (!executed.ok || isDeferredApprovalResult(executed)) return settle(executed);
      if (!isCurrent()) return refuse('cancelled');
      const file = UsageFileResultSchema.parse(executed.result);
      const content = new TextDecoder().decode(decodeBase64(file.base64));
      if (format === 'text') {
        const copied = await invocation.execute(execution, CLIPBOARD_ACTION_IDS[0], { text: content }, { signal: cancellation.signal });
        if (!copied.ok || isDeferredApprovalResult(copied)) return settle(copied);
        const receipt = ClipboardWriteResultSchema.safeParse(copied.result);
        return receipt.success ? settle({ ...copied, result: receipt.data }) : refuse('invalid_action_output');
      }
      const fileDelivery = await deliverUsageTextDocument({ content, fileName: file.fileName, mimeType: file.mediaType, isCurrent });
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
  const exportActions: (ItemAction & { format: UsageExportInput['format'] })[] = [
    { format: 'text', id: `${props.testID}.copySummary`, title: t('common.copyWithLabel', { label: t('usage.summary.title') }), icon: 'copy',
      disabled: exporting !== null, onPress: () => { void commands.invoke('export:text'); } },
    { format: 'json', id: `${props.testID}.json`, title: t('files.repositoryTree.actions.download'), icon: 'download',
      disabled: exporting !== null, onPress: () => { void commands.invoke('export:json'); } },
    { format: 'csv', id: `${props.testID}.csv`, title: t('usage.exportCsv'), icon: 'file-arrow-down',
      disabled: exporting !== null, onPress: () => { void commands.invoke('export:csv'); } },
  ];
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
  const highlights = React.useMemo(
    () => viewModel === null ? [] : buildUsageRecapCardModels({ viewModel, filters, query: shownQuery })
      .map((highlight): UsageRecapHighlight => {
        const base = { id: highlight.id, testID: highlight.testID, label: highlight.label,
          value: formatIdentifierLabel(highlight.value), detail: highlight.subtitle };
        const tokens = formatHappierDataValue(viewModel.hero.totalTokens, getPreferredLanguage());
        const amount = viewModel.pageCost?.amountUsd;
        if (highlight.id === 'usage') {
          const money = amount === null || amount === undefined ? null : formatHappierDataValue(amount, getPreferredLanguage());
          const value = filters.metric === 'cost' && money !== null ? `${viewModel.pageCost!.selection?.currency ?? viewModel.costPresentation.currency} ${money}`
            : `${tokens} ${t('usage.tokens')}`;
          const subtitle = [`${tokens} ${t('usage.tokens')}`, viewModel.hero.totalTokensFromParts ? t('usage.board.page.tokensFromParts') : null].filter(Boolean).join(' · ');
          return (!`${highlight.value} ${highlight.subtitle}`.includes(tokens) || money !== null && !`${highlight.value} ${highlight.subtitle}`.includes(money))
            ? { ...base, datum: { label: highlight.label, value, subtitle } } : base;
        }
        const count = highlight.id === 'model' ? viewModel.insights.favoriteModelChangeCount
          : highlight.id === 'rhythm' && highlight.visual?.kind === 'rankBars' ? highlight.visual.rows[0]?.value : undefined;
        const exact = count === undefined ? undefined : formatHappierDataValue(count, getPreferredLanguage());
        return exact !== undefined && !highlight.subtitle.includes(exact)
          ? { ...base, datum: { label: highlight.value, value: `${exact} ${t(highlight.id === 'model' ? 'usage.modelSwitches' : 'usage.events')}`, subtitle: highlight.label } }
          : base;
      }),
    [viewModel, filters, shownQuery],
  );
  // The report's lead and its observed bests (lab urecap-M): one sentence of the period's measured facts, then the best
  // day (the Personal records owner's busiest day) and the fastest merge (the Outcomes owner's open-to-merged time).
  const headline = React.useMemo(() => viewModel === null ? null : buildUsageRecapHeadline({
    period: usagePeriodPhrase(shownQuery),
    tokens: viewModel.hero.totalTokens,
    agents: (props.slice.accounting?.breakdowns?.agent ?? []).map(row => ({ agentId: row.key, label: row.label,
      tokens: resolveUsageMeasuredTokens(row.tokens).total })),
    mergedPrCount: props.slice.workSummary?.mergedPrCount ?? null,
    currentStreakDays: viewModel.insights.currentStreakDays,
  }), [viewModel, shownQuery, props.slice.accounting, props.slice.workSummary]);
  const bests = React.useMemo((): UsageRecapHighlight[] => {
    const rows: UsageRecapHighlight[] = [];
    const metric = resolveUsageChartMetric(props.query.metric, 'tokens');
    const best = projectUsageRecordFacts(props.slice, metric, Date.now())?.busiestDay;
    if (best) {
      const fromParts = props.slice.howYouWork?.agentCalendar?.days.find(day => day.date === best.date)?.totals.tokensFromParts;
      rows.push({ id: 'bestDay', testID: `${props.testID}.bestDay`, label: t('usage.board.recap.bestDay'),
        value: usageChartDateLabels(shownQuery).day(best.date),
        detail: `${formatUsageChartMetric(metric, best.value)} · ${usageChartMetricName(metric, fromParts)}` });
    }
    let fastest: Readonly<{ ms: number; pullRequest: NonNullable<typeof props.slice.work>['outcomes'][number]['pullRequest'] }> | null = null;
    for (const outcome of props.slice.work?.outcomes ?? []) {
      const ms = usageWorkMergeDurationMs(outcome.pullRequest);
      if (ms !== null && (fastest === null || ms < fastest.ms)) fastest = { ms, pullRequest: outcome.pullRequest };
    }
    if (fastest) rows.push({ id: 'fastestMerge', testID: `${props.testID}.fastestMerge`, label: t('usage.board.recap.fastestMerge'),
      value: formatUsageDuration(fastest.ms), detail: usageWorkPullRequestTitle(fastest.pullRequest) });
    return rows;
  }, [props.slice, props.query.metric, shownQuery, props.testID]);
  // One fact row (lab urecap-M): the period's measure first, then the streak, the go-to model and the busiest window. The
  // measure's cell is named by what it counts, since the sentence and the caption already say the period (V12).
  const facts = React.useMemo((): FactStripFact[] => {
    const order = ['usage', 'streak', 'model', 'rhythm'];
    return [...highlights].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)).map(highlight => ({
      key: highlight.id, testID: highlight.testID, value: highlight.value, detail: highlight.detail,
      label: highlight.id === 'usage' ? usageChartMetricName(resolveUsageChartMetric(props.query.metric, 'tokens')) : highlight.label,
      ...(highlight.datum ? { datum: highlight.datum } : {}),
    }));
  }, [highlights, props.query.metric]);
  const phone = useDeviceType() === 'phone';
  // Its active days and streak count days with recorded usage (W2).
  useWidgetFrameBodyCaption(`${t('usage.board.recap.captionPeriod', {
    period: usagePeriodPhrase(props.query),
  })} · ${usageActiveDayBasis('usage')}`);

  const openComposer = React.useCallback((invocation: CurrentUiContextCommandInvocation) => {
    openUsageRecapComposer({ query: shownQuery, serverId: props.serverId,
      invocation }, Bridge);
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
      invoke: (_input: unknown, context: ActionExecutorContext, invocation: CurrentUiContextCommandInvocation) => exportFacts(action.format, invocation, context.signal) })),
  ] : []);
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
          title={t('usage.board.recap.noRecapTitle')}
          reason={t('usage.board.recap.noRecapReason')}
        />}
        autopsy={autopsy} />
    );
  // The report reads top to bottom (lab urecap-M): the sentence, one ruled row of the period's figures, then its
  // highlights and the two ways to keep it. The period's chart is the Usage flow widget right below in the Recap view.
  return (
    <View style={{ gap: appTheme.space.s20 }}>
      {headline ? <Text variant={phone ? 'title' : 'display'} emphasis="semiBold" testID={`${props.testID}.headline`}
        style={{ color: appTheme.colors.text.primary }}>{headline}</Text> : null}
      <FactStrip facts={facts} layout="columns" scale="headline" narrow={phone} testID={`${props.testID}.facts`} />
      <View style={{ gap: appTheme.space.s4 }}>
      {bests.length > 0 ? <Text variant="heading" emphasis="semiBold" style={{ color: appTheme.colors.text.primary }}>
        {t('usage.board.recap.field_highlights')}</Text> : null}
      <UsageRecapBody theme={theme} model={{ highlights: bests }} testID={props.testID}
        highlightBorderColor={appTheme.colors.border.subtle} highlightSpacing={appTheme.space}
        autopsy={autopsy}
        actions={<>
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
            onOverflowOpenChange={open => { void commands.invoke('exports', open); }}
            overflowTriggerTestID={`${props.testID}.exports`}
            overflowTriggerAccessibilityLabel={t('common.moreActions')}
            actions={exportActions}
          />
        </>}
        notice={exportNotice ? <SurfaceFreshnessLine testID={`${props.testID}.exportNotice`} tone="warning"
          reason={t(`usage.board.recap.${exportNotice}`)} /> : null} />
      </View>
    </View>
  );
}
