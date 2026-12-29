import * as React from 'react';
import { CatalogueReadFailure } from '../CatalogueReadFailure.js';
import type { DatabaseDescriptorV1, DatabaseStatsObservationV1 } from '@happier-dev/plugin-sdk/database';
import {
  FreshnessLine,
  Icon,
  IconButton,
  PageHeader,
  ScrollArea,
  Stack,
  Tabs,
  usePluginTranslation,
  type PageHeaderMetaFact,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import { usePluginSurfaceActivity } from '@happier-dev/plugin-ui/hostApi';
import {
  useDatabaseActivity,
  useDatabaseInsights,
  useReadOnOpen,
  useStatementsLastLook,
  useWorkbenchInstance,
} from '../../hooks.js';
import { ACTIVITY_READ, ActivityView } from './ActivityView.js';
import { formatMoment } from './format.js';
import { InsightsSetup } from './InsightsSetup.js';
import type { DetailIsPageChange } from './detailIsPage.js';
import { NativeFindings } from './NativeFindings.js';
import { InsightSources, useInsightSources } from './InsightSources.js';
import {
  projectStatements,
  STATEMENTS_BY_TOTAL_TIME,
  type StatementsObservation,
} from './statements.js';
import { StatementsView } from './StatementsView.js';
import { TablesView } from './TablesView.js';
import { WorktreeCaptureQueries } from './WorktreeCaptureQueries.js';

type InsightsTab = 'statements' | 'tables' | 'activity' | 'sources' | 'findings' | 'queries';
const NO_KEYS: readonly string[] = Object.freeze([]);

/** Statements read once per open; the comparison is the host's device-local last look (R13). */
export function useInsightsStatements(targetKey: string, { shownRows, presented = true }: Readonly<{ shownRows?: number; presented?: boolean }> = {}) {
  const stats = useDatabaseInsights(targetKey, STATEMENTS_BY_TOTAL_TIME, presented);
  const earlier = useReadOnOpen(targetKey, STATEMENTS_BY_TOTAL_TIME, presented);
  const observation = stats.observation as
    | DatabaseStatsObservationV1
    | undefined;
  const available: StatementsObservation | null =
    observation?.status === 'available' && observation.group === 'statements'
      ? observation
      : null;
  const unavailable =
    observation?.status === 'unavailable' ? observation : null;
  const keys = React.useMemo(
    () => available?.data.slice(0, shownRows).map((row) => row.key) ?? NO_KEYS,
    [available, shownRows],
  );
  const look = useStatementsLastLook(
    targetKey,
    presented && observation !== earlier ? available ?? unavailable ?? undefined : undefined,
    keys,
  );
  const views = React.useMemo(
    () => (available ? projectStatements(available, look?.comparison) : []),
    [available, look],
  );
  return {
    stats,
    available,
    unavailable,
    comparison: look?.comparison ?? null,
    persistenceError: look?.persistenceError ?? null,
    views,
  };
}

/** "as of 14:05", then what the numbers compare with, said once (R13). */
export function statementsFacts(
  translate: PluginTranslate,
  statements: ReturnType<typeof useInsightsStatements>,
): PageHeaderMetaFact[] {
  const facts: PageHeaderMetaFact[] = [];
  if (statements.available) {
    facts.push({
      key: 'asOf',
      text: translate('plugins.database.insights.asOf', 'as of {time}', {
        time: formatMoment(statements.available.observedAtMs),
      }),
    });
    const comparison = statements.comparison;
    if (comparison?.status === 'available') {
      facts.push({
        key: 'compared',
        text: translate(
          'plugins.database.insights.comparedWith',
          'compared with your last look, {time}',
          {
            time: formatMoment(comparison.fromMs),
          },
        ),
      });
    } else if (comparison?.status === 'unavailable' && comparison.reason === 'previous_sample_required' && !statements.persistenceError) {
      facts.push({
        key: 'compared',
        text: translate(
          'plugins.database.insights.firstLook',
          'your first look; changes show next time',
        ),
      });
    } else if (comparison?.status === 'unavailable' && comparison.reason === 'counter_reset') {
      facts.push({
        key: 'compared',
        text: translate(
          'plugins.database.insights.resetSince',
          'statistics restarted since your last look',
        ),
      });
    } else if (comparison?.status === 'unavailable' && comparison.reason === 'visibility_restricted') {
      facts.push({
        key: 'compared',
        text: translate(
          'plugins.database.insights.comparisonVisibilityRestricted',
          'Last look needs permission to read all statement statistics.',
        ),
      });
    } else if (comparison?.status === 'unavailable'
      && (comparison.reason === 'comparison_unavailable' || comparison.reason === 'partial_observation')) {
      facts.push({
        key: 'compared',
        text: translate(
          'plugins.database.insights.comparisonUnavailable',
          'comparison unavailable for this sample',
        ),
      });
    }
    if (statements.persistenceError) {
      facts.push({
        key: 'lastLookSaveFailed',
        text: translate(
          'plugins.database.insights.lastLookSaveFailed',
          'This look could not be saved for next time.',
        ),
      });
    }
  }
  return facts;
}

/**
 * Insights (F6): where the database spends its time, its tables and indexes, and what runs now. One home for query
 * performance (decision A). The workbench page and the rail's details tab mount this same pane.
 */
export function InsightsPane(props: Readonly<{ targetKey: string }>) {
  const translate = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const descriptor = instance.target(props.targetKey);
  const [selectedTab, setTab] = React.useState<InsightsTab>('statements');
  const [detailIsPage, setDetailIsPage] = React.useState(false);
  const sources = useInsightSources(descriptor);
  const worktree = descriptor.target.kind === 'worktree' ? descriptor.target : null;
  const tab = (selectedTab === 'sources' && sources.length === 0) || (selectedTab === 'queries' && !worktree)
    ? 'statements' : selectedTab;
  const presented = usePluginSurfaceActivity().active;
  // An opened item that is the page (a phone's push) stands alone: the title and the tabs step aside.
  const hideChrome = detailIsPage;
  const statements = useInsightsStatements(props.targetKey, { presented: presented && tab === 'statements' });
  const activity = useDatabaseActivity(props.targetKey, ACTIVITY_READ, tab === 'activity' && presented);
  const openConsole = React.useCallback(
    async (sql: string) => {
      await instance.console(props.targetKey).setText(sql);
      await instance.navigate({ mode: 'console' });
    },
    [instance, props.targetKey],
  );
  const facts: PageHeaderMetaFact[] = [
    { key: 'database', text: descriptor.label },
    ...(tab === 'statements' ? statementsFacts(translate, statements) : []),
  ];
  if (tab === 'activity' && activity.supported && !activity.error) {
    if (activity.observation?.status === 'available') {
      facts.push({
        key: 'asOf',
        text: translate('plugins.database.insights.asOf', 'as of {time}', {
          time: formatMoment(activity.observation.observedAtMs),
        }),
      });
    }
    if (activity.autoRefreshEnabled) {
      facts.push({
        key: 'live',
        text: translate('plugins.database.activity.live', 'refreshing while this is open'),
      });
    }
  }
  return (
    <Stack gap="large" grow>
      {!hideChrome ? <PageHeader
        testID="database.insights.header"
        title={translate('plugins.database.insights.title', 'Insights')}
        meta={facts}
        actions={
          tab === 'sources' || tab === 'findings' || tab === 'queries' || (tab === 'activity' && !activity.supported) ? null : (
            <IconButton
              accessibilityLabel={translate(
                'plugins.database.refresh',
                'Refresh',
              )}
              icon={<Icon name="refresh" />}
              disabled={tab === 'activity' && activity.offline}
              onPress={
                tab === 'activity' ? activity.refresh
                  : tab === 'statements' ? statements.stats.refresh
                    : () => instance.refreshTableStatistics(props.targetKey)
              }
            />
          )
        }
      /> : null}
      <Tabs
        value={tab}
        tabList={hideChrome ? 'host' : 'shown'}
        onValueChange={(value) =>
          setTab(
            value === 'tables' || value === 'activity' || value === 'sources' || value === 'findings' || value === 'queries' ? value : 'statements',
          )
        }
        ariaLabel={translate('plugins.database.insights.title', 'Insights')}
        layout="fill"
      >
        <Tabs.Item
          value="statements"
          title={translate(
            'plugins.database.insights.statements',
            'Statements',
          )}
          {...(statements.available
            ? { badge: String(statements.available.data.length) }
            : {})}
        >
          <StatementsPanel
            descriptor={descriptor}
            statements={statements}
            onOpenConsole={openConsole}
            onDetailIsPageChange={setDetailIsPage}
          />
        </Tabs.Item>
        <Tabs.Item
          value="tables"
          title={translate(
            'plugins.database.insights.tablesAndIndexes',
            'Tables and indexes',
          )}
        >
          <TablesView
            targetKey={props.targetKey}
            onOpenTable={(relation) => void instance.navigate({ mode: 'data', relation })}
          />
        </Tabs.Item>
        <Tabs.Item
          value="activity"
          title={translate('plugins.database.insights.activity', 'Activity')}
        >
          <ActivityView targetKey={props.targetKey} activity={activity} />
        </Tabs.Item>
        <Tabs.Item value="findings" title={translate('plugins.database.insights.findings', 'Findings')}>
          <NativeFindings key={props.targetKey} target={descriptor.target} targetKey={props.targetKey}
            onOpenConsole={openConsole} onDetailIsPageChange={setDetailIsPage} />
        </Tabs.Item>
        {worktree ? <Tabs.Item value="queries" title={translate('plugins.database.capture.queries', 'Queries')}>
          {tab === 'queries' && presented ? <WorktreeCaptureQueries key={props.targetKey} target={worktree}
            onDetailIsPageChange={setDetailIsPage} /> : null}
        </Tabs.Item> : null}
        {sources.length > 0 ? <Tabs.Item value="sources"
          title={translate('plugins.database.insights.sources', 'Insight sources')}>
          <ScrollArea><InsightSources key={props.targetKey} sources={sources} target={descriptor.target} /></ScrollArea>
        </Tabs.Item> : null}
      </Tabs>
    </Stack>
  );
}

function StatementsPanel(
  props: Readonly<{
    statements: ReturnType<typeof useInsightsStatements>;
    descriptor: DatabaseDescriptorV1;
    onOpenConsole: (sql: string) => void;
    onDetailIsPageChange: DetailIsPageChange;
  }>,
) {
  const translate = usePluginTranslation();
  const { stats, available, unavailable, views } = props.statements;
  // MariaDB shares the mysql engine ID and its native statement samples carry reset_marker_unavailable.
  const mysqlPreparedStatementsNotice = available?.engineId === 'mysql'
    && !(available.coverage.status === 'partial' && available.coverage.reasons.includes('reset_marker_unavailable'));
  if (unavailable) return <InsightsSetup observation={unavailable} descriptor={props.descriptor} onRetry={stats.refresh} />;
  if (stats.status === 'unavailable') {
    return (
      <CatalogueReadFailure layout="centered" error={stats.error} refresh={stats.refresh}
          title={translate('plugins.database.insights.failed', 'Statement statistics could not be read')} />
    );
  }
  return (
    <Stack gap="medium" grow>
      {stats.status === 'stale' && available ? (
        <FreshnessLine
          asOf={available.observedAtMs}
          tone="warning"
          reason={translate('plugins.database.insights.stale', 'The database isn’t answering; these are the last numbers Happier saw')}
          action={{ label: translate('plugins.database.retry', 'Try again'), onPress: stats.refresh }}
        />
      ) : null}
      <StatementsView
        views={views}
        descriptor={props.descriptor}
        complete={available?.completeness.complete === true}
        mysqlPreparedStatementsNotice={mysqlPreparedStatementsNotice}
        loading={stats.status === 'loading'}
        onOpenConsole={props.onOpenConsole}
        onDetailIsPageChange={props.onDetailIsPageChange}
      />
    </Stack>
  );
}
