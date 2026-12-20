import { displayDatabaseStatementShape } from '@happier-dev/plugin-ui/components';
import * as React from 'react';
import type { DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import {
  Button,
  CodeBlock,
  ContentInset,
  Metric,
  Row,
  Stack,
  Text,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  formatCount,
  formatDuration,
  formatPercent,
} from './format.js';
import type { StatementView } from './statements.js';
import { projectDatabaseStatementMetrics } from '../../../insights/presentation.js';
import { workbenchTargetKey } from '../../../targetIdentity.js';
import { databaseStatementBaseline } from '../../../insights/brief.js';
import { useCopyText } from './CopyText.js';
import { MountedNativeFindingBrief } from './FindingBrief.js';
import { StatementIndexAdvice, useStatementIndexAdvice } from './StatementIndexAdvice.js';

/**
 * One statement: its shape, what it costs, what changed since your last look, and where to go next. The same body
 * serves the page's details pane, the rail's details tab and the phone's pushed page.
 */
export function StatementDetail(props: StatementDetailProps) {
  // Another statement starts its own check and its own menu.
  return <StatementDetailBody key={JSON.stringify([workbenchTargetKey(props.descriptor.target), props.view.row.key])} {...props} />;
}

type StatementDetailProps = Readonly<{
    view: StatementView;
    descriptor: DatabaseDescriptorV1;
    /** Opens the shape in the Console beside its tables; absent where the Console isn't reachable. */
    onOpenConsole?: (sql: string) => void;
  }>;

function StatementDetailBody(props: StatementDetailProps) {
  const translate = usePluginTranslation();
  const { row, change } = props.view;
  const { engine, target } = props.descriptor;
  const advice = useStatementIndexAdvice(target, row.key);
  const hit = projectDatabaseStatementMetrics(row).bufferHitRatio;
  const mean = formatDuration(props.view.meanMs);
  const changedMean = change ? formatDuration(change.meanTimeMs) : null;
  // The shape is the fingerprint key; the person reads it as SQL.
  const shape = row.shape === undefined ? undefined : displayDatabaseStatementShape(row.shape);
  const copy = useCopyText(shape, translate('plugins.database.insights.copyStatement', 'Copy statement'));
  const onOpenConsole = props.onOpenConsole;
  const openConsole = shape && onOpenConsole ? () => onOpenConsole(shape) : null;
  return (
    <Stack gap="large">
      {shape ? (
        <CodeBlock
          code={shape}
          language="sql"
          // A statement is read whole before it is copied or explained, never scrolled sideways.
          wrap
        />
      ) : null}
      <ContentInset testID="statement-detail-content">
        <Stack gap="large">
          {!shape ? (
            <Text
              tone="secondary"
              value={translate(
                'plugins.database.insights.shapeHidden',
                'The database didn’t share this statement’s text.',
              )}
            />
          ) : null}
          <Row gap="large" wrap>
            {mean ? (
              <Metric
                size="stat"
                showLabel
                label={translate('plugins.database.insights.mean', 'Mean')}
                value={mean}
                {...(changedMean
                  ? {
                      caption: translate(
                        'plugins.database.insights.meanSince',
                        '{mean} since your last look',
                        { mean: changedMean },
                      ),
                    }
                  : {})}
              />
            ) : null}
            <Metric
              size="stat"
              showLabel
              label={translate('plugins.database.insights.calls', 'Calls')}
              value={formatCount(row.calls) ?? row.calls}
              {...(change
                ? {
                    caption: translate(
                      'plugins.database.insights.callsSince',
                      '{calls} since your last look',
                      { calls: formatCount(change.calls) ?? change.calls },
                    ),
                  }
                : props.view.isNew
                  ? {
                      caption: translate(
                        'plugins.database.insights.new',
                        'New since your last look',
                      ),
                    }
                  : {})}
            />
            {props.view.rowsPerCall !== null ? (
              <Metric
                size="stat"
                showLabel
                label={translate(
                  'plugins.database.insights.rowsPerCall',
                  'Rows per call',
                )}
                value={formatCount(Math.round(props.view.rowsPerCall)) ?? '0'}
              />
            ) : null}
            {hit !== null ? (
              <Metric
                size="stat"
                showLabel
                label={translate(
                  'plugins.database.insights.memory',
                  'Read from memory',
                )}
                value={formatPercent(hit) ?? ''}
                caption={translate(
                  'plugins.database.insights.memoryCaption',
                  'of the blocks it read',
                )}
              />
            ) : null}
          </Row>
          {/* Explain lives in the Console: the hint promises it only where the Console opens from here. */}
          {openConsole ? (
            <Text
              tone="secondary"
              variant="meta"
              value={translate(
                'plugins.database.insights.explainHint',
                'Statement statistics show how long it takes. Open the statement in the Console and choose Explain to see how it reads rows.',
              )}
            />
          ) : null}
          <MountedNativeFindingBrief
            target={target}
            recordKey={row.key}
            baseline={databaseStatementBaseline(props.view.observation, row)}
            more={shape ? [
              ...(engine === 'postgresql' ? [{
                item: { id: 'check-index', label: translate('plugins.database.insights.adviceCheck', 'Check for index suggestions'),
                  disabled: advice.execution.status === 'pending' },
                onSelect: advice.run,
              }] : []),
              { item: { id: 'copy-statement', label: copy.label, icon: copy.icon, keepMenuOpen: true }, onSelect: copy.copy },
            ] : undefined}
            lead={openConsole ? (
              <Button
                variant="primary"
                size="small"
                title={translate('plugins.database.insights.openConsole', 'Open in Console')}
                onPress={openConsole}
              />
            ) : null}
          />
          <StatementIndexAdvice target={target} statementKey={row.key} advice={advice} />
        </Stack>
      </ContentInset>
    </Stack>
  );
}
