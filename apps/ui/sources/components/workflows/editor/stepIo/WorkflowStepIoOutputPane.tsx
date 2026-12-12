import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { findWorkflowBlock, setWorkflowFinalOutput } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunInvocationHistoryRead } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import {
  findWorkflowPinnedOutput,
  type WorkflowPinnedOutput,
} from '@/sync/domains/workflows/workflowPinnedOutputs';
import { t } from '@/text';

import { WorkflowAgentDetail } from '../../presentation/WorkflowAgentDetail';
import { describeKnownWorkflowRunFailure, formatWorkflowProblemMessage } from '../../presentation/workflowProblemPresentation';
import { formatWorkflowUsageLabel } from '../../presentation/workflowUsagePresentation';
import { WorkflowReviewValue } from '../../run/WorkflowReviewCard';
import { useWorkflowRunStepOutput } from '../useWorkflowTestRunPresentation';
import {
  type WorkflowEditorDraftStore,
  useWorkflowEditorSelector,
} from '../workflowEditorDraftStore';
import { WorkflowFinalOutputEditor } from '../WorkflowFinalOutputEditor';
import { WorkflowOutputPinControl } from '../WorkflowOutputPinControl';
import { WorkflowResultFieldsEditor } from '../WorkflowResultFieldsEditor';

const readDraft = (draft: WorkflowEditorDraft) => draft;

type OutputFormat = 'preview' | 'table' | 'json' | 'schema';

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
 * The Step I/O Output pane (Plan D `OD-D3`): the step's Result (its fields, renamed in place with every later
 * reference following), the workflow-report choice, and the inspected occurrence's output. A pin on this device
 * stands in for that occurrence and says so.
 */
export function WorkflowStepIoOutputPane(
  props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    blockId: string;
    onChange: (next: WorkflowEditorDraft) => void;
    editable: boolean;
    /** The Run whose output "Last run" shows, and the shape its invocations are matched against. */
    runId: string | null;
    runDefinition: WorkflowDefinitionV1 | null;
    runHistory: WorkflowRunInvocationHistoryRead;
    runLifetime: ServerAccountScopeLifetime | null;
    invocationId?: string | undefined;
    occurrencePath: WorkflowInvocationPathV1;
    pinScope: Readonly<{
      scope: ServerAccountScope;
      workflowId: string;
    }> | null;
    pins: readonly WorkflowPinnedOutput[];
    /** The overlay's Run and loop-item choice, drawn here beside the output it selects. */
    runSelectors?: React.ReactNode;
    testIDPrefix: string;
  }>,
): React.ReactElement {
  const { testIDPrefix } = props;
  const draft = useWorkflowEditorSelector(props.draftStore, readDraft);
  const block = findWorkflowBlock(draft, props.blockId);
  const run = useWorkflowRunStepOutput({
    runId: props.runId,
    definition: props.runDefinition,
    blockId: props.blockId,
    history: props.runHistory,
    lifetime: props.runLifetime,
    invocationId: props.invocationId,
  });
  // A reason the Run already knows in words reads as those words; only an unknown code is shown as it was recorded.
  const knownReason = run.state === 'ready' && run.reason?.code
    ? describeKnownWorkflowRunFailure(run.reason.code)?.message ?? null : null;
  const pinned = findWorkflowPinnedOutput(props.pins, props.occurrencePath);
  const [reportOpen, setReportOpen] = React.useState(false);
  const [format, setFormat] = React.useState<OutputFormat>('preview');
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
  const usageLabel = run.state === 'ready' && run.usage
    ? formatWorkflowUsageLabel(run.usage, {
        tokens: t('usage.tokens'),
        input: t('usage.tokenMix.input'),
        output: t('usage.tokenMix.output'),
      })
    : null;
  const metricParts: string[] = [];
  if (run.state === 'ready' && run.durationSeconds !== undefined) {
    metricParts.push(`${run.durationSeconds.toFixed(1)}s`);
  }
  if (usageLabel) {
    metricParts.push(usageLabel);
  }
  if (run.state === 'ready' && run.attemptNumber !== undefined) {
    metricParts.push(`Attempt ${run.attemptNumber}`);
  }
  const declaredSchema =
    block !== null && 'result' in block && block.result?.kind === 'json' && block.result.schema !== undefined
      ? block.result.schema
      : block !== null && block.kind === 'code' && block.output?.kind === 'json' && block.output.schema !== undefined
        ? block.output.schema
        : undefined;
  const schemaText = JSON.stringify(
    declaredSchema ?? (shownValue !== undefined ? describeSchemaShape(shownValue) : { type: 'unknown' }),
    null,
    2,
  );
  return (
    <View style={styles.root} testID={`${testIDPrefix}-output`}>
      <View style={styles.headerRow}>
        <Text style={styles.headerTitle}>{t('workflows.run.stepIo.output')}</Text>
      </View>
      {block !== null && (block.kind === 'step' || block.kind === 'wait' || block.kind === 'code') ? (
        <ItemGroup title={t('workflows.run.stepIo.result')}>
          <WorkflowResultFieldsEditor
            draft={draft}
            block={block}
            onChange={props.onChange}
            editable={props.editable}
            testIDPrefix={`${testIDPrefix}-output`}
          />
        </ItemGroup>
      ) : null}
      <View style={styles.inset}>
        {reportOpen ? (
          <WorkflowFinalOutputEditor
            draft={draft}
            editable={props.editable}
            onChange={(value) =>
              props.onChange(setWorkflowFinalOutput(props.draftStore.get(), value))
            }
            testIDPrefix={`${testIDPrefix}-output`}
          />
        ) : props.editable ? (
          <TextLinkButton
            label={t('workflows.run.stepIo.useAsReport')}
            tone="quiet"
            onPress={() => setReportOpen(true)}
            testID={`${testIDPrefix}-output-use-as-report`}
          />
        ) : null}
      </View>
      <ItemGroup
        title={t('workflows.run.stepIo.lastRun')}
        {...(props.pinScope === null
          ? {}
          : {
              action: (
                <WorkflowOutputPinControl
                  scope={props.pinScope.scope}
                  workflowId={props.pinScope.workflowId}
                  occurrencePath={props.occurrencePath}
                  output={run.state === 'ready' ? run.output : undefined}
                  testIDPrefix={`${testIDPrefix}-output`}
                />
              ),
            })}
      >
        {props.runSelectors ? <View style={styles.inset}>{props.runSelectors}</View> : null}
        {metricParts.length > 0 ? (
          <View style={styles.metricsRow} testID={`${testIDPrefix}-output-metrics`}>
            <Text style={styles.note}>{metricParts.join(' · ')}</Text>
          </View>
        ) : null}
        {run.state === 'ready' && run.reason !== undefined ? (
          <View style={styles.failureCard} testID={`${testIDPrefix}-output-failure-diagnostics`}>
            {knownReason !== null ? (
              <Text style={styles.failureMessage}>{knownReason}</Text>
            ) : run.reason.code ? (
              <StatusPill variant="attention" label={run.reason.code} />
            ) : null}
            {run.reason.message && run.reason.message !== knownReason ? (
              <Text selectable style={styles.failureMessage}>{run.reason.message}</Text>
            ) : null}
          </View>
        ) : null}
        {shownValue !== undefined ? (
          <View style={styles.inset}>
            <SegmentedTabBar<OutputFormat>
              compact
              segmentSizing="content"
              testIDPrefix={`${testIDPrefix}-output-format`}
              tabs={[
                { id: 'preview', label: 'Preview' },
                { id: 'table', label: 'Table' },
                { id: 'json', label: 'JSON' },
                { id: 'schema', label: 'Schema' },
              ]}
              activeTabId={format}
              onSelectTab={setFormat}
            />
          </View>
        ) : null}
        <View style={styles.inset}>
          {shownValue !== undefined ? (
            format === 'json' ? (
              <Text selectable style={styles.codeBlock} testID={`${testIDPrefix}-output-json`}>
                {JSON.stringify(shownValue, null, 2)}
              </Text>
            ) : format === 'table' ? (
              renderOutputTable(shownValue, `${testIDPrefix}-output-table`)
            ) : format === 'schema' ? (
              <Text selectable style={styles.codeBlock} testID={`${testIDPrefix}-output-schema`}>
                {schemaText}
              </Text>
            ) : typeof shownValue === 'object' && shownValue !== null ? (
              <WorkflowReviewValue
                value={shownValue}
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
            <SurfaceStateCard
              kind="error"
              size="line"
              title={formatWorkflowProblemMessage(run.failure)}
              action={{ label: t('common.retry'), onPress: run.retry }}
            />
          ) : (
            <Text style={styles.note} testID={`${testIDPrefix}-output-empty`}>
              {t('workflows.run.stepIo.noOutput')}
            </Text>
          )}
        </View>
      </ItemGroup>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { gap: theme.space.s12, paddingBottom: theme.space.s16 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s16,
    paddingBottom: theme.space.s4,
  },
  headerTitle: {
    ...Typography.variant('label', 'semiBold'),
    color: theme.colors.text.primary,
  },
  inset: { paddingHorizontal: theme.space.s16 },
  metricsRow: { paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s4 },
  failureCard: {
    marginHorizontal: theme.space.s16,
    marginBottom: theme.space.s8,
    padding: theme.space.s12,
    borderRadius: 8,
    backgroundColor: theme.colors.surface.inset,
    gap: theme.space.s6,
    alignItems: 'flex-start',
  },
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
