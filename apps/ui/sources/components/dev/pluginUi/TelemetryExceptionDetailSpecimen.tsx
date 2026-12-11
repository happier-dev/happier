import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import {
    BundledPluginSurfaceMount,
    createBundledPluginFixtureHostApi,
    useBundledPluginSurfaceModule,
    type BundledPluginFixtureAnswers,
} from '@/components/dev/pluginUi/bundledPluginSurfaceFixture';
import { createPluginSurfaceContext, usePluginSurfaceEnvironment } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { resolveLocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/platform';

/**
 * Dev-only (lab `p7Issues` issue / occurrence): the Telemetry plugin's Happier exception detail, the bundled
 * artifact PRs & Issues mounts, on fixture collector answers. The launch input is what the exceptions
 * source's exact `get` produces for a regressed `formatTotal` TypeError. `?panel=overview|stack-trace|occurrences`.
 */

const PLUGIN_ID = 'happier.telemetry';
const ARTIFACT_ID = 'telemetry-exception-detail-native';
const HOUR = 3_600_000;
const NOW = 1794945000000;

const LAUNCH_INPUT = {
  "v": 1,
  "instance": {
    "v": 1,
    "instance": {
      "source": {
        "pluginId": "happier.telemetry",
        "localId": "exceptions"
      },
      "sourceInstanceId": "0b0e57a0-3c7e-4c7a-9f39-6a4f1f0a1b2c"
    },
    "localInstanceKey": "happier-exceptions",
    "configuration": {
      "v": 1,
      "token": "happier-exceptions-v1"
    },
    "binding": {
      "purpose": "exceptions",
      "source": "accountData"
    }
  },
  "detailData": {
    "v": 1,
    "environmentId": "env-production",
    "fingerprint": "fp-currency",
    "status": "open",
    "regressed": true,
    "count": 312,
    "firstSeenAtMs": 1794513000000,
    "lastSeenAtMs": 1794944880000,
    "asOfMs": 1794944940000,
    "serviceName": "billing-api",
    "type": "TypeError",
    "topFrame": "formatTotal (lib/billing/totals.ts:42)",
    "lastServiceVersion": "v1.43",
    "resolution": {
      "atMs": 1794685800000,
      "version": "v1.42",
      "priorVersions": [
        "v1.41"
      ]
    }
  },
  "observation": {
    "entryRef": {
      "source": {
        "pluginId": "happier.telemetry",
        "localId": "exceptions"
      },
      "kindId": "exception",
      "collisionScope": "personal",
      "entryId": "issue-1"
    },
    "observedAtMs": 1794945000000,
    "locator": {
      "v": 1,
      "displayPath": "TypeError: Cannot read properties of undefined (reading ’currency’)",
      "routingToken": "issue-1"
    },
    "snapshot": {
      "v": 1,
      "title": "TypeError: Cannot read properties of undefined (reading ’currency’)",
      "scopeLabel": "Happier exceptions",
      "scopeDisplayName": "billing-api",
      "scopeUnitId": "env-production",
      "createdAtMs": 1794513000000,
      "state": {
        "presentation": "active",
        "nativeLabel": "Regressed"
      },
      "facts": [
        {
          "id": "regressed",
          "importance": "primary",
          "value": {
            "kind": "status",
            "value": "Regressed",
            "tone": "warning"
          }
        },
        {
          "id": "culprit",
          "importance": "primary",
          "value": {
            "kind": "text",
            "value": "formatTotal (lib/billing/totals.ts:42)"
          }
        },
        {
          "id": "events",
          "importance": "secondary",
          "value": {
            "kind": "number",
            "value": 312,
            "format": "compact",
            "approximate": true
          }
        },
        {
          "id": "last-seen",
          "importance": "secondary",
          "value": {
            "kind": "timestamp",
            "atMs": 1794944880000,
            "format": "relative"
          }
        },
        {
          "id": "release",
          "importance": "secondary",
          "value": {
            "kind": "text",
            "value": "v1.43"
          }
        },
        {
          "id": "first-seen",
          "importance": "supplementary",
          "value": {
            "kind": "timestamp",
            "atMs": 1794513000000,
            "format": "relative"
          }
        }
      ]
    },
    "viewer": {
      "involvement": [],
      "sourceAttention": {
        "level": "none"
      }
    }
  },
  "linkedSessions": []
} as const;

const OCCURRENCES = [
    { at: NOW - 108_000, serviceName: 'api-2', id: 'occ-6', durationMs: 412 },
    { at: NOW - 125_000, serviceName: 'api-1', id: 'occ-5', durationMs: 398 },
    { at: NOW - 149_000, serviceName: 'api-2', id: 'occ-4', durationMs: 441 },
    { at: NOW - 238_000, serviceName: 'api-1', id: 'occ-3', durationMs: 377 },
    { at: NOW - 320_000, serviceName: 'api-2', id: 'occ-2', durationMs: 405 },
    { at: NOW - 402_000, serviceName: 'api-1', id: 'occ-1', durationMs: 390 },
].map(occurrence => ({ ...occurrence, httpStatusCode: 500, origin: 'span', serviceVersion: 'v1.43', type: 'TypeError',
    message: 'Cannot read properties of undefined (reading ’currency’)', topFrame: 'formatTotal (lib/billing/totals.ts:42)',
    traceId: 'trace-7f2c-a91', spanId: 'span-receipt' }));

/** The exporter's `exception.source_context` for the throwing frame, as the collector returns it. */
const SOURCE_CONTEXT = [
    '40 const plan = await plans.get(order.planId)',
    '41 const currency = order.customer?.billing',
    '42   .currency.toUpperCase()',
    '43 return format(total, currency)',
].join('\n');

const STACK = [
    'TypeError: Cannot read properties of undefined (reading ’currency’)',
    '    at formatTotal (lib/billing/totals.ts:42:18)',
    '    at buildReceipt (lib/billing/receipt.ts:18:9)',
    '    at POST /checkout handler (app/api/checkout/route.ts:61:22)',
].join('\n');

const span = (id: string, offset: number, durationMs: number, extra: Record<string, unknown>) => ({
    id, worktree: 'env', kind: 'span', source: 'otlp', at: NOW - 108_000 + offset, durationMs, traceId: 'trace-7f2c-a91', ...extra,
});
const query = (id: string, offset: number, durationMs: number, shape: string, parentSpanId: string) => ({
    id, worktree: 'env', kind: 'query', source: 'otlp', at: NOW - 108_000 + offset, durationMs, traceId: 'trace-7f2c-a91',
    shape, statementKind: 'select', parentSpanId,
});
const LOG_BODIES: Readonly<Record<string, string>> = {
    'log-1': 'checkout start cart=c_8812',
    'log-2': 'customer cus_311 has no billing profile',
    'log-3': 'TypeError: Cannot read properties of undefined (reading ’currency’)',
};
/** The list's bounded body prefix, as the capture producer projects it (cut at the page's budget, marked when cut). */
const LOG_PREFIX_POINTS = 48;
const log = (id: string, offset: number, spanId: string, severityNumber: number) => {
    const body = LOG_BODIES[id] ?? '';
    const points = Array.from(body);
    return {
        id, worktree: 'env', kind: 'log', source: 'otlp', at: NOW - 108_000 + offset, traceId: 'trace-7f2c-a91', spanId, severityNumber,
        bodyPrefix: points.slice(0, LOG_PREFIX_POINTS).join(''), bodyPrefixTruncated: points.length > LOG_PREFIX_POINTS,
    };
};
const SOURCE = { kind: 'environment', serverId: 'home-1', environmentId: 'env-production' };
const TRACE = {
    ok: true, source: SOURCE, traceId: 'trace-7f2c-a91',
    summaries: [
        span('root', 0, 412, { spanId: 'span-root', spanKind: 2, endpointMethod: 'POST', endpointRoute: '/checkout', httpStatusCode: 500, outcome: 'error' }),
        span('auth', 2, 9, { spanId: 'span-auth', parentSpanId: 'span-root', shape: 'auth · session' }),
        query('q-carts', 12, 6, 'SELECT * FROM carts WHERE id = ?', 'span-root'),
        query('q-customers', 19, 4, 'SELECT * FROM customers WHERE id = ?', 'span-root'),
        span('stripe', 26, 318, { spanId: 'span-stripe', parentSpanId: 'span-root', shape: 'stripe.paymentIntents.create' }),
        span('receipt', 346, 58, { spanId: 'span-receipt', parentSpanId: 'span-root', shape: 'buildReceipt', outcome: 'error' }),
        query('q-plans', 350, 3, 'SELECT plan, price FROM plans WHERE id = ?', 'span-receipt'),
        log('log-1', 1, 'span-root', 9),
        log('log-2', 330, 'span-stripe', 13),
        log('log-3', 404, 'span-receipt', 17),
    ],
    repeatedQueries: [],
    slowChildSpans: [],
    logCorrelations: [
        { logId: 'log-1', traceId: 'trace-7f2c-a91', spanId: 'span-root', spanObservationId: 'root' },
        { logId: 'log-2', traceId: 'trace-7f2c-a91', spanId: 'span-stripe', spanObservationId: 'stripe' },
        { logId: 'log-3', traceId: 'trace-7f2c-a91', spanId: 'span-receipt', spanObservationId: 'receipt' },
    ],
};

/**
 * Events per bucket, on the same clock as the detail's facts so the page adds up: a trickle from first seen
 * until the v1.42 fix, nothing while it held, then the regression's last seven hours after v1.43 (~312 in all).
 */
const FIRST_SEEN_AT = 1794513000000;
const RESOLVED_AT = 1794685800000;
const LAST_SEEN_AT = 1794944880000;
const REGRESSED_AT = LAST_SEEN_AT - 7 * HOUR;
function trendFor(window: { since: number; until: number; bucketMs: number }) {
    const buckets = [];
    for (let since = window.since, index = 0; since < window.until; since += window.bucketMs, index++) {
        const until = Math.min(since + window.bucketMs, window.until);
        const count = until > REGRESSED_AT && since <= LAST_SEEN_AT ? 62 + ((index * 17) % 11)
            : since >= FIRST_SEEN_AT && until <= RESOLVED_AT ? ((index * 7) % 3) : 0;
        buckets.push({ since, until, count });
    }
    return buckets;
}

const ANSWERS: BundledPluginFixtureAnswers = {
    executeAction: async (actionId, rawInput) => {
        const input = rawInput as Record<string, unknown>;
        if (actionId === 'capture/exceptions/occurrences/read') {
            const window = input.window as { since: number; until: number; bucketMs: number } | undefined;
            return { status: 'ok', items: OCCURRENCES,
                ...(input.occurrenceId === undefined ? {} : { stacktrace: STACK, sourceContext: SOURCE_CONTEXT }),
                ...(window === undefined ? {} : { trend: trendFor(window), requestsAffected: 287 }) };
        }
        if (actionId === 'capture/trace/get') return TRACE;
        if (actionId === 'capture/query/get') return { ok: true, source: SOURCE, detail: { body: LOG_BODIES[String(input.id)] ?? null } };
        throw new Error(`No fixture answer for ${actionId}`);
    },
};

export function TelemetryExceptionDetailSpecimen(props: Readonly<{ panel: string | null }>) {
    const panel = props.panel === 'stack-trace' || props.panel === 'occurrences' ? props.panel : 'overview';
    const environment = usePluginSurfaceEnvironment(resolveLocalServicePreviewPlatform());
    const module = useBundledPluginSurfaceModule(PLUGIN_ID, ARTIFACT_ID);
    const context = React.useMemo(() => createPluginSurfaceContext({
        mount: { kind: 'embedded', role: 'detailTab', presentation: 'content' },
        target: { kind: 'app' },
        accountEncryptionMode: 'plain',
        // The fixture's Home and Account, so the surface reads as the viewer's own (not a Team share).
        accountLifetime: { scope: { serverId: 'home-1', accountId: 'account-1' }, isCurrent: () => true },
        environment,
        translations: {},
        targetedContributions: {
            target: { pluginId: PLUGIN_ID, occurrenceId: 'dev-telemetry-exception', sourceCustody: { kind: 'development', registeredRootId: 'dev-telemetry-exception' } },
            points: [],
        },
    } as Parameters<typeof createPluginSurfaceContext>[0]) as SurfaceContext, [environment]);
    const hostApi = React.useMemo(() => createBundledPluginFixtureHostApi(context, ANSWERS, 'Telemetry exception'), [context]);
    const launchInput = React.useMemo<JsonValue>(() => ({ ...LAUNCH_INPUT, panel }), [panel]);
    return (
        <ScrollView contentContainerStyle={styles.page} testID="telemetry-exception-specimen">
            <View style={styles.pane}>
                <BundledPluginSurfaceMount module={module} pluginId={PLUGIN_ID} displayName="Telemetry" context={context} hostApi={hostApi}
                    launchInput={launchInput} />
            </View>
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    page: {
        flexGrow: 1,
        padding: theme.space.s24,
        backgroundColor: theme.colors.surface.base,
    },
    pane: {
        flexGrow: 1,
    },
}));
