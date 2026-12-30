import * as React from 'react';
import { CatalogueReadFailure } from '../CatalogueReadFailure.js';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { DatabaseStatsObservationV1 } from '@happier-dev/plugin-sdk/database';
import {
  ContentInset,
  ErrorState,
  Icon,
  IconButton,
  Item,
  ItemGroup,
  LoadingState,
  Row,
  Stack,
  Text,
  useHappierPageName,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import { useDatabaseInsights, useWorkbenchInstance } from '../../hooks.js';
import { workbenchDetailsInstanceKey, type WorkbenchLaunchInput } from '../mount.js';
import { openWorkbenchPage } from '../openWorkbenchPage.js';
import { formatPercent } from './format.js';
import { InsightsSetup } from './InsightsSetup.js';
import { statementsFacts, useInsightsStatements } from './InsightsPane.js';
import { NativeFindings } from './NativeFindings.js';
import { StatementDetail } from './StatementDetail.js';
import {
  projectStatements,
  statementByKey,
  type StatementChange,
  type StatementView,
} from './statements.js';
import { statementTitle } from './StatementsView.js';

/** Rows shown in the narrow rail; the details tab and the page hold the rest. */
const RAIL_STATEMENTS = 8;

/**
 * The Insights rail tab (D23/D24): its own database choice, then the statements that cost the most, ranked by the
 * producer. A statement opens as a Session details tab. Setup is P4's one diagnosed state, the same as the page.
 */
export function InsightsRailList(
  props: Readonly<{
    context: RenderContext;
    launch: WorkbenchLaunchInput;
    targetKey: string;
    detailsView: string | null;
    /** The statement whose Details tab this rail opened, held by the rail's pane state across remounts. */
    opened: string | null;
    onOpened: (statementKey: string | null) => void;
  }>,
) {
  const translate = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const statements = useInsightsStatements(props.targetKey, { shownRows: RAIL_STATEMENTS });
  const open = React.useCallback(
    (view?: StatementView) => {
      if (!props.detailsView) return;
      const statementKey = view?.row.key;
      props.onOpened(statementKey ?? null);
      void props.context.hostApi.openSurface(
        props.detailsView,
        projectNativeJsonValueForTransport({
          scope: props.launch.scope,
          descriptor: instance.target(props.targetKey),
          ...(statementKey === undefined ? {} : { place: statementKey }),
          ...(view?.change ? { change: view.change } : {}),
        }),
        { instanceKey: workbenchDetailsInstanceKey(props.targetKey, statementKey ?? '') },
      );
    },
    [
      instance,
      props.context,
      props.detailsView,
      props.launch.scope,
      props.onOpened,
      props.targetKey,
    ],
  );
  const { stats, unavailable, views } = statements;
  let content: React.ReactNode;
  if (unavailable) {
    content = <InsightsSetup observation={unavailable} size="pane"
      descriptor={instance.target(props.targetKey)} onRetry={stats.refresh} />;
  } else if (stats.status === 'loading' && views.length === 0) {
    content = <LoadingState layout="line" rows={6} rowShape="compact" />;
  } else if (stats.status === 'unavailable') {
    content = <CatalogueReadFailure error={stats.error} refresh={stats.refresh}
      title={translate('plugins.database.insights.failed', 'Statement statistics could not be read')} />;
  } else {
    const facts = statementsFacts(translate, statements).map((fact) => fact.text);
    content = <>
      <ItemGroup
        surface="none"
        title={translate(
          'plugins.database.insights.topStatements',
          'Top statements',
        )}
      >
        {views.slice(0, RAIL_STATEMENTS).map((view) => (
          <Item
            key={view.row.key}
            title={statementTitle(view, translate)}
            titleNumberOfLines={1}
            detail={formatPercent(view.share) ?? undefined}
            selected={props.opened === view.row.key}
            onPress={() => open(view)}
          />
        ))}
      </ItemGroup>
      {/* Prose and its control sit on the text edge, with the list title and rows above them. */}
      <ContentInset>
        <Stack gap="medium">
          {views.length === 0 ? (
            <Text
              tone="secondary"
              variant="meta"
              value={translate(
                'plugins.database.insights.noStatements',
                'No statements yet. They appear here as your apps run them.',
              )}
            />
          ) : null}
          <Row gap="small" align="center" justify="space-between">
            <Text tone="secondary" variant="meta" value={facts.join(' · ')} />
            <IconButton
              accessibilityLabel={translate('plugins.database.refresh', 'Refresh')}
              icon={<Icon name="refresh" />}
              onPress={stats.refresh}
            />
          </Row>
        </Stack>
      </ContentInset>
    </>;
  }
  return (
    <Stack gap="medium">
      {content}
      {props.detailsView ? <Item
        title={translate('plugins.database.insights.findings', 'Findings')}
        onPress={() => open()}
      /> : null}
    </Stack>
  );
}

/** The change since the last look travels with the open; the details tab never moves the last look itself. */
function readChange(context: RenderContext): StatementChange | undefined {
  const input = context.launchInput ?? context.launch?.input;
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return undefined;
  const change = (input as Readonly<Record<string, unknown>>).change;
  if (typeof change !== 'object' || change === null) return undefined;
  const fields = change as Readonly<Record<string, unknown>>;
  return typeof fields.key === 'string' &&
    typeof fields.calls === 'string' &&
    typeof fields.totalTimeMs === 'number' &&
    typeof fields.rows === 'string' &&
    (fields.meanTimeMs === null || typeof fields.meanTimeMs === 'number')
    ? {
        key: fields.key,
        calls: fields.calls,
        totalTimeMs: fields.totalTimeMs,
        rows: fields.rows,
        meanTimeMs: fields.meanTimeMs,
      }
    : undefined;
}

/** The same Findings view as the page, or the statement the rail opened. */
export function InsightsDetailsTab(props: Readonly<{ context: RenderContext; targetKey: string; statementKey?: string }>) {
  const { statementKey, targetKey } = props;
  const instance = useWorkbenchInstance();
  const descriptor = instance.target(targetKey);
  const openConsole = async (sql: string) => {
    await instance.console(targetKey).setText(sql);
    await openWorkbenchPage(props.context.hostApi, descriptor, { mode: 'console' });
  };
  if (!statementKey) return <NativeFindings key={targetKey} targetKey={targetKey} target={descriptor.target} onOpenConsole={openConsole} />;
  return <StatementDetailsTab context={props.context} targetKey={targetKey} statementKey={statementKey} onOpenConsole={openConsole} />;
}

function StatementDetailsTab(props: Readonly<{ context: RenderContext; targetKey: string; statementKey: string;
  onOpenConsole: (sql: string) => void }>) {
  const translate = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const descriptor = instance.target(props.targetKey);
  const statementKey = props.statementKey;
  const stats = useDatabaseInsights(
    props.targetKey,
    statementByKey(statementKey),
  );
  const change = readChange(props.context);
  const observation = stats.observation as
    | DatabaseStatsObservationV1
    | undefined;
  const view = React.useMemo(() => {
    if (
      observation?.status !== 'available' ||
      observation.group !== 'statements'
    )
      return null;
    const comparison = change
      ? {
          status: 'available' as const,
          fromMs: 0,
          toMs: observation.observedAtMs,
          rows: [change],
          missingKeys: [],
        }
      : null;
    return (
      projectStatements(observation, comparison).find(
        (item) => item.row.key === statementKey,
      ) ?? null
    );
  }, [observation, change?.key, statementKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The tab says the statement as the rail's row does.
  useHappierPageName(view ? statementTitle(view, translate) : undefined);
  if (observation?.status === 'unavailable')
    return <InsightsSetup observation={observation} size="details" descriptor={descriptor} onRetry={stats.refresh} />;
  if (stats.status === 'loading')
    return <LoadingState layout="line" rows={4} />;
  if (stats.status === 'unavailable')
    return <CatalogueReadFailure error={stats.error} refresh={stats.refresh}
      title={translate('plugins.database.insights.failed', 'Statement statistics could not be read')} />;
  if (!view) {
    return (
      <ErrorState
        kind="unavailable"
        title={translate(
          'plugins.database.insights.statementGone',
          'This statement is no longer in the statistics',
        )}
        description={translate(
          'plugins.database.insights.statementGoneLine',
          'Statistics restart with postgres and drop rarely used statements. It returns when your apps run it again.',
        )}
        onRetry={stats.refresh}
        retryLabel={translate('plugins.database.retry', 'Try again')}
      />
    );
  }
  return <StatementDetail view={view} descriptor={descriptor} onOpenConsole={props.onOpenConsole} />;
}
