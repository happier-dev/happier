import * as React from 'react';
import { ScrollView, StyleSheet as RNStyleSheet, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { resolveWorkflowDecisionModeResultContractV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { findWorkflowBlock, getWorkflowDraftBlockIndex, setWorkflowFinalOutput } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';

import { formatElapsedSecondsNumber } from '@/components/machines/durationWords';
import { presentSessionRuntimeIssue } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedTabBar, type SegmentedTab } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { useElapsedTime } from '@/hooks/ui/useElapsedTime';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunInvocationHistoryRead } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import {
  findWorkflowPinnedOutput,
  type WorkflowPinnedOutput,
} from '@/sync/domains/workflows/workflowPinnedOutputs';
import { t } from '@/text';

import { WorkflowAgentDetail } from '../../presentation/WorkflowAgentDetail';
import { WorkflowLifecycleStatus } from '../../presentation/WorkflowLifecycleStatus';
import { describeWorkflowInvocationAttempt, describeWorkflowInvocationLifecycle } from '../../presentation/workflowLifecyclePresentation';
import { describeKnownWorkflowRunFailure, describeWorkflowResultContractFailure, describeWorkflowSavedContentAuthorshipProblem } from '../../presentation/workflowProblemPresentation';
import { formatWorkflowUsageLabel } from '../../presentation/workflowUsagePresentation';
import { serializeWorkflowReviewValue, WorkflowReviewValue } from '../../run/WorkflowReviewCard';
import { useWorkflowRunStepOutput } from '../useWorkflowTestRunPresentation';
import {
  type WorkflowEditorDraftStore,
  useWorkflowEditorSelector,
  useWorkflowReferenceDraft,
} from '../workflowEditorDraftStore';
import { WorkflowFinalOutputEditor } from '../WorkflowFinalOutputEditor';
import { WorkflowOutputPinControl } from '../WorkflowOutputPinControl';
import { WorkflowResultFieldsEditor } from '../WorkflowResultFieldsEditor';
import { WorkflowStepIoPaneHeading, WorkflowStepIoReadFailure } from './WorkflowStepIoPane';

type Block = WorkflowEditorDraft['blocks'][number];

function readDeclaredResult(block: Block | null) {
  if (block?.kind === 'code') return block.output;
  return block !== null && 'result' in block ? block.result : undefined;
}

const readDecision = (block: Block | null) => block?.kind === 'step' ? block.decisionMode : undefined;

function readAuthoredResultContract(block: Block | null) {
  const decision = readDecision(block);
  return decision === undefined ? readDeclaredResult(block) : resolveWorkflowDecisionModeResultContractV1(decision, 'stored');
}

function sameOutputBlock(left: Block | null, right: Block | null): boolean {
  return left?.kind === right?.kind && readDecision(left) === readDecision(right) &&
    readDeclaredResult(left) === readDeclaredResult(right);
}

function supportsAuthoredResult(block: Block | null | undefined): block is Extract<Block, { kind: 'step' | 'wait' | 'code' }> {
  // A Wait only its date ends takes no answer.
  return block?.kind === 'step' || (block?.kind === 'wait' && block.dateOnly !== true) || block?.kind === 'code';
}

function WorkflowStepIoResultEditor(props: Readonly<{
  draftStore: WorkflowEditorDraftStore;
  blockId: string;
  onChange: (draft: WorkflowEditorDraft) => void;
  editable: boolean;
  testIDPrefix: string;
}>): React.ReactElement | null {
  const draft = useWorkflowReferenceDraft(props.draftStore);
  const block = getWorkflowDraftBlockIndex(draft).blocksById.get(props.blockId);
  if (!supportsAuthoredResult(block)) return null;
  return (
    <WorkflowResultFieldsEditor draft={draft} readDraft={props.draftStore.get} block={block}
      onChange={props.onChange} editable={props.editable} testIDPrefix={props.testIDPrefix} />
  );
}

function WorkflowStepIoReportEditor(props: Readonly<{
  draftStore: WorkflowEditorDraftStore;
  onChange: (draft: WorkflowEditorDraft) => void;
  editable: boolean;
  testIDPrefix: string;
}>): React.ReactElement {
  const draft = useWorkflowReferenceDraft(props.draftStore);
  return (
    <WorkflowFinalOutputEditor draft={draft} editable={props.editable}
      onChange={(value) => props.onChange(setWorkflowFinalOutput(props.draftStore.get(), value))}
      testIDPrefix={props.testIDPrefix} />
  );
}

export type WorkflowStepIoOutputFormat = 'preview' | 'table' | 'json' | 'schema' | 'result';

function describeSchemaShape(value: JsonValue): JsonValue {
  if (value === null) return { type: 'null' };
  if (Array.isArray(value)) {
    return {
      type: 'array',
      ...(value.length > 0 ? { items: describeSchemaShape(value[0]!) } : {}),
    };
  }
  if (typeof value === 'object') {
    const properties: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) {
      properties[key] = describeSchemaShape(item as JsonValue);
    }
    return { type: 'object', properties };
  }
  return { type: typeof value };
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function renderOutputTable(value: JsonValue, testID: string): React.ReactElement {
  if (
    Array.isArray(value)
    && value.length > 0
    && value.every((row) => row !== null && typeof row === 'object' && !Array.isArray(row))
  ) {
    const rows = value as readonly Record<string, unknown>[];
    const columns = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
    return (
      <View style={styles.table} testID={testID}>
        <View style={[styles.tableRow, styles.tableHeaderRow]}>
          {columns.map((col) => (
            <Text key={col} style={styles.tableHeaderCell}>{col}</Text>
          ))}
        </View>
        {rows.map((row, rowIndex) => (
          <View key={String(rowIndex)} style={styles.tableRow}>
            {columns.map((col) => (
              <Text key={col} style={styles.tableCell}>{formatCellValue(row[col])}</Text>
            ))}
          </View>
        ))}
      </View>
    );
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value);
    return (
      <View style={styles.table} testID={testID}>
        {entries.map(([key, item]) => (
          <View key={key} style={styles.tableRow}>
            <Text style={styles.tableHeaderCell}>{key}</Text>
            <Text style={styles.tableCell}>{formatCellValue(item)}</Text>
          </View>
        ))}
      </View>
    );
  }
  return (
    <View style={styles.table} testID={testID}>
      <View style={styles.tableRow}>
        <Text style={styles.tableCell}>{formatCellValue(value)}</Text>
      </View>
    </View>
  );
}

/**
 * The Step I/O Output pane shows the workflow-report choice and the inspected occurrence's output.
 * The Agent, Wait and Code result editors also live here. A pin on this device
 * stands in for that occurrence and says so. The output scrolls; what can be done with it (Pin output, Copy) stays at
 * the column's foot (lab `io-*` `.icf`).
 */
export function WorkflowStepIoOutputPane(
  props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    blockId: string;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    format: WorkflowStepIoOutputFormat;
    onSelectFormat: (format: WorkflowStepIoOutputFormat) => void;
    /** The Run whose output "Last run" shows, and the shape its invocations are matched against. */
    runId: string | null;
    runDefinition: WorkflowDefinitionV1 | null;
    runHistory: WorkflowRunInvocationHistoryRead;
    runLifetime: ServerAccountScopeLifetime | null;
    invocationId?: string | undefined;
    lastAttempt?: string | undefined;
    occurrencePath: WorkflowInvocationPathV1;
    pinScope: Readonly<{
      scope: ServerAccountScope;
      workflowId: string;
    }> | null;
    pins: readonly WorkflowPinnedOutput[];
    /** The overlay's Run and loop-item choice, drawn here beside the output it selects. */
    runSelectors?: React.ReactNode;
    runSelectionIncomplete?: boolean;
    /** The host's own line where there is no output to show. */
    emptyNote?: string;
    scrollRef?: React.Ref<ScrollView>;
    testIDPrefix: string;
  }>,
): React.ReactElement {
  const { testIDPrefix } = props;
  const writeClipboard = useClipboardWrite();
  const block = useWorkflowEditorSelector(props.draftStore,
    (draft) => getWorkflowDraftBlockIndex(draft).blocksById.get(props.blockId) ?? null,
    sameOutputBlock);
  const resultBlock = supportsAuthoredResult(block) ? block : null;
  const run = useWorkflowRunStepOutput({
    runId: props.format === 'result' && resultBlock !== null ? null : props.runId,
    definition: props.runDefinition,
    blockId: props.blockId,
    history: props.runHistory,
    lifetime: props.runLifetime,
    invocationId: props.invocationId,
  });
  // A reason the Run already knows in words reads as those words.
  const reason = run.state === 'ready' ? run.reason : undefined;
  const specificReason = describeWorkflowResultContractFailure(reason?.code) ?? run.actionInputFailure ?? null;
  const knownReason = specificReason ?? (reason
    ? describeWorkflowSavedContentAuthorshipProblem(reason.code, reason.failureCause, 'step')?.message
      ?? describeKnownWorkflowRunFailure(reason.code, reason.message, undefined, run.state === 'ready' ? run.output : undefined)?.message
      ?? presentSessionRuntimeIssue(reason.runtimeIssueV1, { sessionRestart: 'unavailable' }).summary : null);
  // An occurrence that ended other than by finishing (failed, stopped, skipped, superseded) is said through its
  // lifecycle, above any reason. A recorded code is a technical fact: the Run page's details keep it.
  const endedLifecycle = run.state === 'ready' && run.lifecycle !== undefined && run.lifecycle !== 'completed'
    ? run.lifecycle : null;
  const shownReasonMessage = specificReason === null && reason?.message && reason.message !== reason.code && reason.message !== knownReason ? reason.message : null;
  const failedWithReason = endedLifecycle === 'failed' && (knownReason !== null || shownReasonMessage !== null);
  const pinned = findWorkflowPinnedOutput(props.pins, props.occurrencePath);
  const [reportOpen, setReportOpen] = React.useState(false);
  const shownValue: JsonValue | undefined =
    pinned !== null
      ? pinned.output
      : run.state === 'ready'
        ? run.output
        : undefined;
  const shownText =
    pinned !== null
      ? typeof pinned.output === 'string'
        ? pinned.output
        : JSON.stringify(pinned.output, null, 2)
      : run.state === 'ready'
        ? run.text
        : undefined;
  // Without a result the step's text is its reason, which the failure card above already says.
  const saidByFailureCard = pinned === null && shownValue === undefined && run.state === 'ready'
    && shownText !== undefined && shownText === run.reason?.message;
  const usageLabel = run.state === 'ready' && run.usage
    ? formatWorkflowUsageLabel(run.usage, {
        tokens: t('usage.tokens'),
        input: t('usage.tokenMix.input'),
        output: t('usage.tokenMix.output'),
      })
    : null;
  const startedAtMs = run.state === 'ready' ? run.startedAtMs : undefined;
  const elapsedSeconds = useElapsedTime(startedAtMs);
  const durationSeconds = startedAtMs !== undefined ? elapsedSeconds : run.state === 'ready' ? run.durationSeconds : undefined;
  const metrics: Readonly<{ icon: IconName; label: string }>[] = [];
  if (durationSeconds !== undefined) metrics.push({ icon: 'clock', label: t('tools.common.elapsedSeconds', { seconds: formatElapsedSecondsNumber(durationSeconds * 1000) }) });
  if (run.state === 'ready' && run.attempt !== undefined) {
    metrics.push({ icon: 'arrows-clockwise', label: describeWorkflowInvocationAttempt(run.attempt, props.lastAttempt).label });
  }
  if (usageLabel) metrics.push({ icon: 'chart-line', label: usageLabel });
  const recordedContract = run.state === 'ready' ? run.resultContract : undefined;
  const resultContract = React.useMemo(() => {
    if (pinned !== null || props.runId === null) return readAuthoredResultContract(block);
    if (recordedContract !== undefined) return recordedContract;
    return props.runDefinition === null ? undefined : readAuthoredResultContract(findWorkflowBlock(props.runDefinition, props.blockId));
  }, [block, pinned, props.blockId, props.runDefinition, props.runId, recordedContract]);
  const declaredSchema = resultContract?.kind === 'json' ? resultContract.schema : undefined;
  const tabs: SegmentedTab<WorkflowStepIoOutputFormat>[] = [{ id: 'preview', label: t('common.preview') }];
  if (shownValue !== undefined) tabs.push(
    { id: 'table', label: t('sessionBoard.item.provenance.table') },
    { id: 'json', label: 'JSON' },
    { id: 'schema', label: t('workflows.run.stepIo.schema') },
  );
  if (resultBlock !== null) tabs.push({ id: 'result', label: t('workflows.run.stepIo.result') });
  const format = tabs.some(tab => tab.id === props.format) ? props.format : 'preview';
  // Too many for the heading, they stand on a line of their own as the Step tabs do, every word whole in the narrowest column.
  const ownLine = tabs.length > HEADING_TABS_MAX;
  const formatTabs = (
    <SegmentedTabBar compact segmentSizing="content" {...(ownLine ? { presentation: 'plain' as const, plainDensity: 'compact' as const, overflow: 'scroll' as const } : {})}
      testIDPrefix={`${testIDPrefix}-output-format`}
      tabs={tabs} activeTabId={format} onSelectTab={props.onSelectFormat} />
  );
  const hasOutput = shownValue !== undefined || shownText !== undefined;
  const pinControl = props.pinScope === null ? null : (
    <WorkflowOutputPinControl
      scope={props.pinScope.scope}
      workflowId={props.pinScope.workflowId}
      occurrencePath={props.occurrencePath}
      runId={props.runId}
      invocationId={props.invocationId}
      output={run.state === 'ready' ? run.output : undefined}
      testIDPrefix={`${testIDPrefix}-output`}
    />
  );
  return (
    <View style={styles.pane} testID={`${testIDPrefix}-output`}>
    <ScrollView ref={props.scrollRef} style={styles.scroll} contentContainerStyle={styles.root} keyboardShouldPersistTaps="handled">
      <WorkflowStepIoPaneHeading title={t('workflows.run.stepIo.output')}
        {...(format !== 'result' && pinned === null && props.runSelectors == null && run.state === 'ready' ? { note: t('workflows.run.stepIo.lastRun') } : {})}
        {...(tabs.length > 1 && !ownLine ? { action: formatTabs } : {})} />
      {ownLine ? <View style={styles.inset}>{formatTabs}</View> : null}
      {format === 'result' && resultBlock !== null ? (
        <WorkflowStepIoResultEditor key={resultBlock.id} draftStore={props.draftStore} blockId={props.blockId}
          onChange={props.onChange} editable={props.editable} testIDPrefix={`${testIDPrefix}-output`} />
      ) : null}
      {format === 'result' || resultBlock === null ? (
        <View style={styles.inset}>
          {reportOpen ? (
            <WorkflowStepIoReportEditor draftStore={props.draftStore} onChange={props.onChange}
              editable={props.editable} testIDPrefix={`${testIDPrefix}-output`} />
          ) : props.editable ? (
            <TextLinkButton
              label={t('workflows.run.stepIo.useAsReport')}
              tone="quiet"
              onPress={() => setReportOpen(true)}
              testID={`${testIDPrefix}-output-use-as-report`}
            />
          ) : null}
        </View>
      ) : null}
      {format === 'result' || props.runSelectors == null ? null : <View style={styles.inset}>{props.runSelectors}</View>}
      {format !== 'result' ? <ItemGroup header="none" accessibilityLabel={t('workflows.run.stepIo.output')}>
        {metrics.length > 0 ? (
          <View style={styles.metricsRow} testID={`${testIDPrefix}-output-metrics`}>
            {metrics.map(({ icon, label }) => <OutputMetric key={icon} icon={icon} label={label} />)}
          </View>
        ) : null}
        {/* A pinned output says so above it, with its way back. */}
        {pinned === null || pinControl === null ? null : <View style={styles.pinned}>{pinControl}</View>}
        {run.state === 'ready' && (run.reason !== undefined || endedLifecycle !== null) ? (
          <View style={[styles.failureCard, failedWithReason ? styles.failureNotice : null]} testID={`${testIDPrefix}-output-failure-diagnostics`}>
            {/* The step's head already says "Failed"; the notice leads with why (lab `.wc-oerr`). */}
            {failedWithReason ? <OutputFailureMark testID={`${testIDPrefix}-output-lifecycle`}
                label={describeWorkflowInvocationLifecycle('failed', { blockKind: block?.kind ?? null }).label} />
              : endedLifecycle !== null ? (
              <WorkflowLifecycleStatus lifecycle={endedLifecycle} blockKind={block?.kind ?? null}
                testID={`${testIDPrefix}-output-lifecycle`} />
            ) : null}
            {knownReason === null && shownReasonMessage === null ? null : <View style={styles.failureText}>
              {knownReason !== null ? (
                <Text style={failedWithReason ? styles.failureTitle : styles.failureMessage}>{knownReason}</Text>
              ) : null}
              {shownReasonMessage !== null ? (
                <Text selectable style={!failedWithReason ? styles.failureMessage : knownReason === null ? styles.failureTitle : styles.failureDetail}>{shownReasonMessage}</Text>
              ) : null}
            </View>}
          </View>
        ) : null}
        {saidByFailureCard ? null : <View style={styles.inset}>
          {shownValue !== undefined ? (
            format === 'json' ? (
              <Text selectable style={styles.codeBlock} testID={`${testIDPrefix}-output-json`}>
                {JSON.stringify(shownValue, null, 2)}
              </Text>
            ) : format === 'table' ? (
              renderOutputTable(shownValue, `${testIDPrefix}-output-table`)
            ) : format === 'schema' ? (
              <Text selectable style={styles.codeBlock} testID={`${testIDPrefix}-output-schema`}>
                {JSON.stringify(declaredSchema ?? describeSchemaShape(shownValue), null, 2)}
              </Text>
            ) : typeof shownValue === 'object' && shownValue !== null ? (
              <WorkflowReviewValue
                value={shownValue}
                contract={resultContract}
                testIDPrefix={`${testIDPrefix}-output-value`}
              />
            ) : (
              <WorkflowAgentDetail
                text={shownText ?? String(shownValue)}
                detailTestID={`${testIDPrefix}-output-value`}
              />
            )
          ) : shownText !== undefined ? (
            <WorkflowAgentDetail
              text={shownText}
              detailTestID={`${testIDPrefix}-output-value`}
            />
          ) : run.state === 'loading' ? (
            <SurfaceStateCard
              kind="loading"
              size="line"
              title={t('workflows.run.stepIo.outputLoading')}
            />
          ) : run.state === 'failed' ? (
            <WorkflowStepIoReadFailure failure={run.failure} retry={run.retry} />
          ) : endedLifecycle !== null || (props.runId === null && props.runSelectionIncomplete) ? null : (
            <Text style={styles.note} testID={`${testIDPrefix}-output-empty`}>
              {props.emptyNote ?? t('workflows.run.stepIo.noOutput')}
            </Text>
          )}
        </View>}
      </ItemGroup> : null}
    </ScrollView>
    {format === 'result' || !hasOutput ? null : (
      <View style={styles.foot} testID={`${testIDPrefix}-output-foot`}>
        {pinned === null ? pinControl : null}
        <View style={styles.copy}>
          <TextLinkButton
            testID={`${testIDPrefix}-output-copy`}
            tone="quiet"
            size="meta"
            icon="copy"
            label={t('common.copy')}
            onPress={() => {
              const text = shownValue === undefined ? shownText : serializeWorkflowReviewValue(shownValue, resultContract);
              if (text !== undefined) void writeClipboard(text);
            }}
          />
        </View>
      </View>
    )}
    </View>
  );
}

function OutputMetric(props: Readonly<{ icon: IconName; label: string }>) {
  const { theme } = useUnistyles();
  return (
    <View style={styles.metric}>
      <Icon name={props.icon} size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
      <Text style={styles.note}>{props.label}</Text>
    </View>
  );
}

/** The column's name and up to this many choices share one line; more take the line below it. */
const HEADING_TABS_MAX = 3;

/** The failure's glyph; its state is a word for a screen reader. */
function OutputFailureMark(props: Readonly<{ label: string; testID: string }>): React.ReactElement {
  const { theme } = useUnistyles();
  return <View accessible accessibilityRole="image" accessibilityLabel={props.label} testID={props.testID} style={styles.failureMark}>
    <Icon name="warning" size={ICON_SIZE.sm} color={theme.colors.state.danger.foreground} />
  </View>;
}

const styles = StyleSheet.create((theme) => ({
  pane: { flex: 1, minHeight: 0 },
  scroll: { flex: 1, minHeight: 0 },
  root: { gap: theme.space.s12, paddingBottom: theme.space.s16 },
  foot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s8,
    borderTopWidth: RNStyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  copy: { minHeight: 32, justifyContent: 'center', paddingHorizontal: theme.space.s8 },
  inset: { paddingHorizontal: theme.space.s16 },
  metricsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: theme.space.s12,
    rowGap: theme.space.s4,
    marginHorizontal: theme.space.s16,
    marginBottom: theme.space.s12,
    paddingBottom: theme.space.s10,
    borderBottomWidth: RNStyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.default,
  },
  metric: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
  pinned: { paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s12 },
  failureCard: {
    marginHorizontal: theme.space.s16,
    marginBottom: theme.space.s8,
    padding: theme.space.s12,
    borderRadius: 8,
    backgroundColor: theme.colors.surface.inset,
    gap: theme.space.s6,
    alignItems: 'flex-start',
  },
  failureNotice: { flexDirection: 'row', gap: theme.space.s10, backgroundColor: theme.colors.state.danger.background },
  failureMark: { paddingTop: theme.space.s2 },
  failureText: { flexShrink: 1, minWidth: 0, gap: theme.space.s2 },
  failureTitle: { ...Typography.variant('meta', 'semiBold'), color: theme.colors.state.danger.foreground },
  failureDetail: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
  failureMessage: { ...Typography.variant('body'), color: theme.colors.text.primary },
  codeBlock: {
    ...Typography.variant('label', 'regular'),
    ...Typography.mono(),
    color: theme.colors.text.primary,
    backgroundColor: theme.colors.surface.inset,
    padding: theme.space.s10,
    borderRadius: 8,
  },
  table: {
    borderWidth: 1,
    borderColor: theme.colors.border.default,
    borderRadius: 8,
    overflow: 'hidden',
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border.default,
    paddingHorizontal: theme.space.s8,
    paddingVertical: theme.space.s6,
    gap: theme.space.s8,
  },
  tableHeaderRow: {
    backgroundColor: theme.colors.surface.inset,
  },
  tableHeaderCell: {
    flex: 1,
    ...Typography.variant('meta', 'semiBold'),
    color: theme.colors.text.secondary,
  },
  tableCell: {
    flex: 1,
    ...Typography.variant('meta'),
    color: theme.colors.text.primary,
  },
  note: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
