import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
  getWidgetSizeFootprintV1,
  type WidgetSizeV1,
} from '@happier-dev/protocol/widgets';

import {
  BundledPluginSurfaceMount,
  createBundledPluginFixtureHostApi,
  useBundledPluginSurfaceModule,
  type BundledPluginFixtureAnswers,
} from '@/components/dev/pluginUi/bundledPluginSurfaceFixture';
import {
  createPluginSurfaceContext,
  usePluginSurfaceEnvironment,
} from '@/components/plugins/surfaces/pluginSurfaceContext';
import { Text } from '@/components/ui/text/Text';
import type { IconName } from '@/components/ui/icons/Icon';
import { useSurfaceStateCardSize, useSurfaceStateQuietActions } from '@/components/ui/surfaces/surfaceStateSize';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import {
  WidgetFrameBodyCaptionContext,
  WidgetFrameBodyIdentityContext,
  WidgetFrameBodyMetaContext,
  type WidgetFrameBodyIdentity,
} from '@/components/widgets/frame/widgetFrameBodyCaption';
import { useWidgetFrameHeaderBinding } from '@/components/widgets/frame/widgetFrameHeaderBinding';
import { resolveLocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/platform';

/**
 * Dev-only (lab `p7Surfaces` home / homep): the Telemetry plugin's App vitals, Metric and Slowest routes
 * widgets, the bundled artifacts Home runs, in the Home frame on fixture collector answers. Each card's
 * source line and "last 24 h" come from the widget itself, lent to the frame as on Home.
 * `?phone=1` is the one-column phone width; `?state=quiet|unavailable` shows the shared states.
 */

const PLUGIN_ID = 'happier.telemetry';
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 17, 19, 0);

type FixtureState = 'populated' | 'quiet' | 'unavailable';

/** A day of half-hour intervals that steps up late, as after the v1.43 deploy in the lab. */
function trend(since: number, until: number) {
  const step = (until - since) / 48;
  const out = [];
  for (let index = 0; index < 48; index++) {
    const wave = Math.sin(index * 0.9) * 0.08 + Math.sin(index * 0.37) * 0.06;
    const late = index > 37 ? 0.32 : 0;
    const p95 = Math.round(300 * (1 + wave + late));
    out.push({
      since: since + index * step,
      until: since + (index + 1) * step,
      unit: 'ms',
      value: p95,
      p95,
      count: Math.round(((3.3 * step) / 1000) * (1 + wave)),
      errorRate: Math.max(0, 0.016 + wave * 0.05 + (late ? 0.01 : 0)),
    });
  }
  return out;
}

function answers(state: FixtureState): BundledPluginFixtureAnswers {
  return {
    executeAction: async (actionId, rawInput) => {
      const input = rawInput as Record<string, unknown>;
      if (actionId === 'deployments.environments.list') {
        return {
          ok: true,
          items: [
            {
              id: 'env-production',
              name: 'Production',
              projectSourceId: 'source-billing',
            },
          ],
          projectSources: [{ id: 'source-billing', name: 'billing-api' }],
        };
      }
      if (state === 'unavailable')
        return {
          ok: false,
          code: 'collector_unreachable',
          message: 'The collector on Build box isn’t reachable.',
        };
      if (actionId === 'capture/endpoints/list') {
        const route = (
          method: string,
          path: string,
          requestCount: number,
          meanMs: number,
          errorRate: number,
        ) => ({
          serviceName: 'billing-api/Production',
          method,
          route: path,
          requestCount,
          errorCount: Math.round(requestCount * errorRate),
          errorRate,
          totalDurationMs: requestCount * meanMs,
          databaseTimeMs: 0,
        });
        return {
          ok: true,
          source: input.source,
          items:
            state === 'quiet'
              ? []
              : [
                  route('POST', '/checkout', 4210, 1420, 0.031),
                  route('GET', '/invoices/:id/pdf', 1880, 910, 0.004),
                  route('GET', '/cart', 61200, 188, 0.002),
                  route('POST', '/api/cart/items', 22400, 142, 0.011),
                  route('GET', '/health', 172800, 3, 0),
                  route('GET', '/invoices', 9100, 264, 0),
                ],
        };
      }
      if (actionId === 'capture/metrics/read') {
        const since = input.since as number;
        const until = input.until as number;
        const seconds = (until - since) / 1000;
        return {
          result: {
            status: 'up',
            observedAt: until,
            measurements: {
              measure: 'p95',
              unit: 'ms',
              basis: 'metric_points',
              producers: [
                {
                  serviceName: 'billing-api/Production',
                  serviceVersion: 'v1.43',
                },
              ],
              window: { since, until },
              completeness: 'complete',
              reasons: [],
              p95Ms: 412,
              p50Ms: 164,
              errorRate: 0.024,
              requestCount: Math.round(3.3 * seconds),
              value: 412,
            },
            evidence: { kind: 'none' },
          },
          routes: [],
          trend: trend(since, until),
        };
      }
      if (actionId === 'capture/regressions/compare') {
        // The same window just before v1.43 went live (lab p7Surfaces home: "was 188 ms before v1.43").
        return {
          status: 'comparable',
          change: 224,
          changePercent: 119,
          worsePercent: 119,
          liveDeploymentId: 'deploy-143',
          previousDeploymentId: 'deploy-142',
          before: { status: 'up', observedAt: Date.now(), measurements: { measure: 'p95', value: 188 } },
        };
      }
      throw new Error(`No fixture answer for ${actionId}`);
    },
  };
}

const ENVIRONMENT = { serverId: 'home-1', environmentId: 'env-production' };

type Card = Readonly<{
  id: string;
  artifactId: string;
  title: string;
  mark: IconName;
  size: WidgetSizeV1;
  launchInput: JsonValue;
}>;

const CARDS: readonly Card[] = [
  {
    id: 'app-vitals',
    artifactId: 'telemetry-app-vitals-widget-native',
    title: 'App vitals',
    mark: 'pulse',
    size: 'medium',
    launchInput: { environment: ENVIRONMENT },
  },
  {
    id: 'metric',
    artifactId: 'telemetry-metric-widget-native',
    title: 'Metric',
    mark: 'chart-line',
    size: 'medium',
    launchInput: {
      environment: ENVIRONMENT,
      metric: 'p95',
      range: '24h',
      route: { method: 'POST', route: '/checkout' },
      show: 'numberAndChart',
    },
  },
  {
    id: 'slowest-routes',
    artifactId: 'telemetry-slowest-routes-widget-native',
    title: 'Slowest routes',
    mark: 'list',
    size: 'medium',
    launchInput: { environment: ENVIRONMENT },
  },
];

function TelemetryWidgetBody(
  props: Readonly<{ card: Card; state: FixtureState }>,
) {
  const environment = usePluginSurfaceEnvironment(
    resolveLocalServicePreviewPlatform(),
  );
  const paneHeader = useWidgetFrameHeaderBinding();
  // The frame's own state size and quiet actions, read the way the real widget mount reads them.
  const stateSize = useSurfaceStateCardSize();
  const quietStateActions = useSurfaceStateQuietActions();
  const module = useBundledPluginSurfaceModule(
    PLUGIN_ID,
    props.card.artifactId,
  );
  const context = React.useMemo(
    () =>
      createPluginSurfaceContext({
        mount: { kind: 'embedded', role: 'widget', presentation: 'content' },
        target: { kind: 'app' },
        accountEncryptionMode: 'plain',
        // The fixture's Home and Account, so the surface reads as the viewer's own (not a Team share).
        accountLifetime: { scope: { serverId: 'home-1', accountId: 'account-1' }, isCurrent: () => true },
        environment,
        translations: {},
        targetedContributions: {
          target: {
            pluginId: PLUGIN_ID,
            occurrenceId: 'dev-telemetry-widgets',
            sourceCustody: {
              kind: 'development',
              registeredRootId: 'dev-telemetry-widgets',
            },
          },
          points: [],
        },
      } as Parameters<typeof createPluginSurfaceContext>[0]) as SurfaceContext,
    [environment],
  );
  const hostApi = React.useMemo(
    () =>
      createBundledPluginFixtureHostApi(
        context,
        answers(props.state),
        'Telemetry widgets',
      ),
    [context, props.state],
  );
  const presentation = React.useMemo(() => ({
    ...(stateSize === undefined ? {} : { stateSize }),
    ...(quietStateActions ? { stateActions: 'quiet' as const } : {}),
    ...(paneHeader === null ? {} : { paneHeader }),
  }), [paneHeader, quietStateActions, stateSize]);
  return (
    <BundledPluginSurfaceMount
      module={module}
      pluginId={PLUGIN_ID}
      displayName="Telemetry"
      context={context}
      hostApi={hostApi}
      launchInput={props.card.launchInput}
      presentation={presentation}
    />
  );
}

function TelemetryWidgetCard(
  props: Readonly<{ card: Card; state: FixtureState }>,
) {
  const [caption, setCaption] = React.useState<string | null>(null);
  const [meta, setMeta] = React.useState<React.ReactNode>(null);
  // As on Home: an unnamed widget takes the name its body lends ("p95 request time", not "Metric").
  const [identity, setIdentity] = React.useState<WidgetFrameBodyIdentity | null>(null);
  const widgetPresentation = React.useMemo(
    () => ({
      size: props.card.size,
      footprint: getWidgetSizeFootprintV1('home', props.card.size)!,
    }),
    [props.card.size],
  );
  const body = React.useMemo(
    () => ({
      kind: 'content' as const,
      children: (
        <View style={{ flexGrow: 1 }}>
          <WidgetFrameBodyCaptionContext.Provider value={setCaption}>
            <WidgetFrameBodyMetaContext.Provider value={setMeta}>
              <WidgetFrameBodyIdentityContext.Provider value={setIdentity}>
                <TelemetryWidgetBody card={props.card} state={props.state} />
              </WidgetFrameBodyIdentityContext.Provider>
            </WidgetFrameBodyMetaContext.Provider>
          </WidgetFrameBodyCaptionContext.Provider>
        </View>
      ),
    }),
    [props.card, props.state],
  );
  return (
    <WidgetFrame
      testID={`telemetry-widgets.${props.card.id}`}
      frameStyle="card"
      placement="home"
      widgetPresentation={widgetPresentation}
      mark={identity?.mark ?? props.card.mark}
      title={identity?.title ?? props.card.title}
      source={caption ?? 'Telemetry'}
      meta={meta}
      body={body}
    />
  );
}

function pairsOf<T>(items: readonly T[]): T[][] {
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += 2) rows.push(items.slice(index, index + 2));
  return rows;
}

export function TelemetryWidgetsSpecimen(
  props: Readonly<{ phone: boolean; state: string | null }>,
) {
  const state: FixtureState =
    props.state === 'quiet' || props.state === 'unavailable'
      ? props.state
      : 'populated';
  return (
    <ScrollView
      contentContainerStyle={[styles.page, props.phone ? styles.phone : null]}
      testID="telemetry-widgets-specimen"
    >
      <Text variant="title" style={styles.heading}>
        Good evening
      </Text>
      {/* Home's cards two across (HomeHubSectionList); a phone stacks them. */}
      {(props.phone ? CARDS.map((card) => [card]) : pairsOf(CARDS)).map((row) => (
        <View key={row.map((card) => card.id).join('+')} style={styles.row}>
          {row.map((card) => (
            <View key={card.id} style={styles.cell}>
              <TelemetryWidgetCard card={card} state={state} />
            </View>
          ))}
          {!props.phone && row.length === 1 ? <View style={styles.cell} /> : null}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    flexGrow: 1,
    padding: theme.space.s24,
    gap: theme.space.s16,
    backgroundColor: theme.colors.surface.base,
  },
  phone: {
    maxWidth: 390,
    padding: theme.space.s16,
  },
  heading: {
    color: theme.colors.text.primary,
  },
  row: {
    flexDirection: 'row',
    gap: theme.space.s16,
  },
  cell: {
    flex: 1,
    minWidth: 0,
  },
}));
