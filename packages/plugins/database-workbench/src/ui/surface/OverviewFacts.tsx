import type { DatabaseStatsReadV1 } from '@happier-dev/plugin-sdk/database';
import { ContentInset, Metric, Row, usePluginTranslation } from '@happier-dev/plugin-ui';
import { usePluginSurfaceActivity } from '@happier-dev/plugin-ui/hostApi';
import { useDatabaseActivitySnapshot, useDatabaseInsights } from '../hooks.js';
import { ACTIVITY_READ, ConnectionsMetric } from './insights/ActivityView.js';
import { isStatsSetupReason } from './insights/InsightsSetup.js';
import { STATEMENTS_BY_TOTAL_TIME } from './insights/statements.js';
import { bytesLabel } from './sizes.js';

const SIZE_READ: Extract<DatabaseStatsReadV1, { group: 'size' }> = {
  kind: 'stats.read',
  group: 'size',
  selection: {},
};

/** Show the database's size, connection activity and statement statistics. */
export function OverviewFacts({ targetKey }: Readonly<{ targetKey: string }>) {
  const translate = usePluginTranslation();
  const activity = useDatabaseActivitySnapshot(targetKey, ACTIVITY_READ, usePluginSurfaceActivity().active).observation;
  const size = useDatabaseInsights(targetKey, SIZE_READ).observation;
  const statements = useDatabaseInsights(targetKey, STATEMENTS_BY_TOTAL_TIME).observation;
  const bytes =
    size?.status === 'available' && size.group === 'size'
      ? bytesLabel(size.data.bytes)
      : null;
  const unknown = '—';
  const statementsOn = statements?.status === 'available';
  const statementsCaption =
    statements?.status === 'unavailable'
      ? isStatsSetupReason(statements.reason)
        ? translate(
            'plugins.database.overview.statementsSetup',
            'Needs pg_stat_statements',
          )
        : translate(
            'plugins.database.overview.statementsUnavailable',
            'Not shared by this database',
          )
      : undefined;
  return (
    <ContentInset>
      <Row gap="large" wrap>
        <Metric
          size="stat"
          showLabel
          label={translate('plugins.database.overview.size', 'Size')}
          value={bytes ?? unknown}
        />
        {activity?.status === 'available' && activity.group === 'activity' ? (
          <ConnectionsMetric observation={activity} />
        ) : (
          <Metric
            size="stat"
          showLabel
            label={translate(
              'plugins.database.activity.connections',
              'Other connections',
            )}
            value={unknown}
          />
        )}
        <Metric
          size="stat"
          showLabel
          label={translate(
            'plugins.database.overview.statements',
            'Statement statistics',
          )}
          value={
            statements === undefined
              ? unknown
              : statementsOn
                ? translate('plugins.database.overview.on', 'On')
                : translate('plugins.database.overview.off', 'Off')
          }
          {...(statementsCaption ? { caption: statementsCaption } : {})}
        />
      </Row>
    </ContentInset>
  );
}
