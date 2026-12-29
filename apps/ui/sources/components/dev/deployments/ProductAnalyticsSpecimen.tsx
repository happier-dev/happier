import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ProductAnalyticsView } from '@/components/projects/deployments/productAnalytics/ProductAnalyticsView';
import type {
  ProductAnalyticsData,
  ProductDeployImpact,
  ProductFilter,
  ProductRetentionState,
} from '@/components/projects/deployments/productAnalytics/productAnalyticsModel';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import {
  createProductAnalyticsFixture,
  createProductImpactFixture,
  createProductRetentionFixture,
  PRODUCT_ANALYTICS_NOW,
} from '@/dev/testkit/fixtures/productAnalyticsFixtures';

export type ProductAnalyticsSpecimenState =
  | 'overview'
  | 'filter'
  | 'deploy'
  | 'onboarding'
  | 'offline'
  | 'empty'
  | 'unattributed'
  | 'first-deploy'
  | 'deploy-just-out'
  | 'funnels';

const ENDPOINT = Object.freeze({
  origin: 'https://t.acme.dev',
  publicKey: 'pub_8f2c1d94e7a0',
  serverTokenVariable: 'HAPPIER_TELEMETRY_TOKEN',
});

const WINDOWS = [
  { id: 'hour', label: '1 h' }, { id: 'day', label: '24 h' },
  { id: 'week', label: '7 d' }, { id: 'month', label: 'Last 30 days' },
];
const MENU = { onOpenSettings: () => {} };

function dataFor(state: ProductAnalyticsSpecimenState): ProductAnalyticsData {
  switch (state) {
    case 'onboarding':
      return createProductAnalyticsFixture({
        readiness: 'waiting_for_first_data',
        lastEventAt: null,
        live: null,
      });
    case 'offline':
      return createProductAnalyticsFixture({
        offlineSince: PRODUCT_ANALYTICS_NOW - 4 * 3_600_000,
        live: null,
        lastEventAt: PRODUCT_ANALYTICS_NOW - 4 * 3_600_000,
      });
    case 'unattributed':
      return createProductAnalyticsFixture({ actorsAvailable: false });
    case 'empty': {
      const base = createProductAnalyticsFixture();
      return {
        ...base,
        totalEvents: 0,
        kpis: base.kpis.map((kpi) => ({
          ...kpi,
          value: kpi.id.endsWith('Rate') ? null : 0,
          spark: kpi.spark.map(() => 0),
        })),
        trend: base.trend.map((bucket) => ({
          ...bucket,
          values: {
            visitors: 0,
            visits: 0,
            pageviews: 0,
            bounceRate: null,
            conversionRate: null,
          },
        })),
      };
    }
    case 'funnels': {
      const base = createProductAnalyticsFixture();
      const steps = (base.funnel?.steps ?? []).map((step) => ({ event: step.event, path: step.path ?? '' }));
      return {
        ...base,
        funnels: [
          { id: 'pricing-to-signup', name: 'Pricing to signup', steps },
          { id: 'checkout', name: 'Checkout', steps },
          { id: 'trial-activation', name: 'Trial activation', steps },
        ],
        activeFunnelId: 'pricing-to-signup',
      };
    }
    default:
      return createProductAnalyticsFixture();
  }
}

/** Retention over its own 30 days; the filtered-empty page has no cohorts, so the card says so in one line. */
function retentionFor(state: ProductAnalyticsSpecimenState): ProductRetentionState {
  const retention = createProductRetentionFixture();
  return state === 'empty'
    ? { kind: 'ready', retention: { ...retention, cohorts: [], dau: 0, wau: 0, mau: 0, stickiness: null } }
    : { kind: 'ready', retention };
}

function impactFor(state: ProductAnalyticsSpecimenState): ProductDeployImpact {
  if (state === 'first-deploy') {
    return {
      kind: 'inconclusive',
      reason: 'previous_deployment_required',
      version: 'v1.0.0',
      previousVersion: null,
      sinceMs: 14 * 60_000,
      previousLiveMs: null,
    };
  }
  if (state === 'deploy-just-out') {
    return {
      kind: 'inconclusive',
      reason: 'observation_window_empty',
      version: 'v1.4.2',
      previousVersion: 'v1.4.1',
      sinceMs: 40_000,
      previousLiveMs: null,
    };
  }
  return createProductImpactFixture();
}

/**
 * Dev-only: the canonical Product analytics page over the shared fixture (lab `native-analytics-1202`). `?state=`
 * overview | filter | deploy | onboarding | offline | empty | unattributed | first-deploy | deploy-just-out | funnels;
 * `?phone=1`
 * renders the 390 px column. `deploy` and the inconclusive states open on pressing the live `v1.4.2` tag.
 */
export function ProductAnalyticsSpecimen(
  props: Readonly<{ state: ProductAnalyticsSpecimenState; phone: boolean }>,
) {
  const base = React.useMemo(() => dataFor(props.state), [props.state]);
  // The funnel strip switches in place, as the Product tab's funnel read would.
  const [activeFunnelId, setActiveFunnelId] = React.useState<string | null>(null);
  const data = React.useMemo(
    () => (activeFunnelId && base.funnels ? { ...base, activeFunnelId } : base),
    [base, activeFunnelId],
  );
  const retention = React.useMemo(() => retentionFor(props.state), [props.state]);
  const [filters, setFilters] = React.useState<readonly ProductFilter[]>(() =>
    props.state === 'filter' || props.state === 'empty'
      ? [
          { dimension: 'device', operator: 'is', value: 'desktop' },
          { dimension: 'source', operator: 'is_not', value: 'x.com' },
        ]
      : [],
  );
  const [windowId, setWindowId] = React.useState('week');
  const range = React.useMemo(() => ({
    testID: 'project-deployments.telemetry.window',
    selectedId: windowId,
    options: WINDOWS,
    onSelect: setWindowId,
  }), [windowId]);
  const readImpact = React.useCallback(
    () => Promise.resolve(impactFor(props.state)),
    [props.state],
  );
  return (
    <ScrollView
      contentContainerStyle={[styles.page, props.phone ? styles.phone : null]}
      testID="product-analytics-specimen"
    >
      <PageContentColumn testID="product-analytics-specimen.column">
        <CoreCollectionScope>
          <View style={styles.view}>
            <ProductAnalyticsView
              data={data}
              failure={null}
              environmentName="production"
              collectorName="prod-eu-1"
              window={{ label: '7 d', ms: 7 * 86_400_000 }}
              now={PRODUCT_ANALYTICS_NOW}
              filters={filters}
              onFiltersChange={setFilters}
              readImpact={readImpact}
              onSaveFunnel={() => Promise.resolve()}
              onDeleteFunnel={() => Promise.resolve()}
              onSelectFunnel={setActiveFunnelId}
              retention={retention}
              range={range}
              menu={MENU}
              endpoint={ENDPOINT}
            />
          </View>
        </CoreCollectionScope>
      </PageContentColumn>
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    paddingVertical: theme.space.s24,
    backgroundColor: theme.colors.surface.base,
    flexGrow: 1,
  },
  phone: { width: 390, alignSelf: 'center' },
  view: { paddingBottom: theme.space.s48 },
}));
