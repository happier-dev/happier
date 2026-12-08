import * as React from 'react';
import type { DatabaseStatsObservationV1, DatabaseStatsReadV1 } from '@happier-dev/plugin-sdk/database';
import { ContentInset, Metric, Row, usePluginTranslation } from '@happier-dev/plugin-ui';
import { usePluginSurfaceActivity } from '@happier-dev/plugin-ui/hostApi';
import { useDatabaseActivitySnapshot, useDatabaseInsights, useWorkbenchInstance } from '../hooks.js';
import { useResource } from '../resourceHooks.js';
import { ACTIVITY_READ, ConnectionsMetric } from './insights/ActivityView.js';
import { isStatsSetupReason } from './insights/InsightsSetup.js';
import { STATEMENTS_BY_TOTAL_TIME } from './insights/statements.js';
import { bytesLabel } from './sizes.js';

const SIZE_READ: Extract<DatabaseStatsReadV1, { group: 'size' }> = {
  kind: 'stats.read',
  group: 'size',
  selection: {},
};

const STATEMENT_AVAILABILITY_READ: typeof STATEMENTS_BY_TOTAL_TIME = {
  ...STATEMENTS_BY_TOTAL_TIME,
  selection: { ...STATEMENTS_BY_TOTAL_TIME.selection, page: { rows: 1, offset: 0 } },
};

type Activity = Extract<
  DatabaseStatsObservationV1,
  { status: 'available'; group: 'activity' }
>;

/**
 * The database at a glance (lab directory header): its size, its connections and whether statement statistics are
 * on. Overview asks for one statement to check availability and holds its Connections sample.
 * A fact the database does not share says
 * so in its tile rather than disappearing, so the row never reflows as reads land.
 */
export function OverviewFacts(props: Readonly<{ targetKey: string }>) {
  const translate = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const { targetKey } = props;
  // The directory and rail demand these pages. Let the first page settle before
  // enqueuing Size and Statements on the same connection. Activity has its own demand.
  const observeCatalogue = { demand: false, observeWithoutDemand: true } as const;
  const schemas = useResource(instance.relations(targetKey), observeCatalogue);
  const schema = schemas.data?.schemas[0]?.name;
  const firstPage = useResource(schema === undefined ? null : instance.schemaRelations(targetKey, schema), observeCatalogue);
  const catalogueSettled = schema === undefined ? schemas.status !== 'loading' : firstPage.status !== 'loading';
  const size = useDatabaseInsights(targetKey, SIZE_READ, catalogueSettled).observation;
  // Reuse a settled Insights sample when Overview opens. A cold Overview reads just one row.
  const statementsRequest = React.useMemo(() =>
    instance.stats(targetKey, STATEMENTS_BY_TOTAL_TIME).get().status === 'ready'
      ? STATEMENTS_BY_TOTAL_TIME : STATEMENT_AVAILABILITY_READ, [instance, targetKey]);
  const statements = useDatabaseInsights(targetKey, statementsRequest, catalogueSettled).observation;
  const activity = useDatabaseActivitySnapshot(props.targetKey, ACTIVITY_READ, usePluginSurfaceActivity().active);
  const sessions =
    (activity.observation as DatabaseStatsObservationV1 | undefined)?.status ===
    'available'
      ? (activity.observation as Activity).data
      : null;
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
        {sessions ? (
          <ConnectionsMetric sessions={sessions} />
        ) : (
          <Metric
            size="stat"
          showLabel
            label={translate(
              'plugins.database.activity.connections',
              'Connections',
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
