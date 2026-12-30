// @vitest-environment jsdom
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { act, type ReactNode } from 'react';
import { DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1, TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1, TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/events';
import {
  createPluginUiActionControlTestHost,
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PluginUiHostPresentationScope, type PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';
import { projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import { TriageDetailSurfaceInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { TriageDetailPanelNavigationProvider, TriageEvidenceDisclosureProvider, TriagePostMutationCompletionProvider, type TriageDetailPrimaryWriteV1 } from '@happier-dev/triage-sources/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getTelemetryException,
  TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1,
  TELEMETRY_EXCEPTION_SOURCE_V1,
  exceptionLocalRefV1,
} from '../exceptions/source.js';
import { renderSurface } from './exceptionDetail.js';

/**
 * The native exception detail, mounted the way Triage mounts it: the launch input is what the
 * source's exact `get` produced, and every collector read goes through the telemetry occurrence
 * Action at the mounted Host API boundary.
 */

const instance = {
  v: 1 as const,
  instance: {
    source: TELEMETRY_EXCEPTION_SOURCE_V1,
    sourceInstanceId: '0b0e57a0-3c7e-4c7a-9f39-6a4f1f0a1b2c',
  },
  binding: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.binding,
  localInstanceKey: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.localInstanceKey,
  configuration: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.configuration,
};

/** The signed-in viewer, the same for the source's exact read and for the mounted page. */
const ACCOUNT_SCOPE = { serverId: 'home-1', accountId: 'account-1' };
const ENVIRONMENT_ISSUES_READ = databaseActionLocalIdV1(TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1);
const NOW = Date.UTC(2026, 10, 17, 19, 50);
const record = {
  id: 'issue-1',
  environmentId: 'env-production',
  fingerprint: 'fp-currency',
  title: 'TypeError: Cannot read properties of undefined (reading ’currency’)',
  serviceName: 'billing-api',
  type: 'TypeError',
  topFrame: 'formatTotal (lib/billing/totals.ts:42)',
  status: 'open' as const,
  regressed: true as const,
  count: 312,
  firstSeenAtMs: NOW - 5 * 86_400_000,
  lastSeenAtMs: NOW - 120_000,
  asOfMs: NOW - 60_000,
  lastServiceVersion: 'v1.43',
  resolution: {
    atMs: NOW - 3 * 86_400_000,
    version: 'v1.42',
    priorVersions: ['v1.41'],
  },
  createdAtMs: NOW - 5 * 86_400_000,
  updatedAtMs: NOW - 60_000,
};

/** The launch input from the source's own exact read, so the surface admits what the source produces. */
async function detailInput(shared: boolean | 'environment' | 'legacy-personal', panel?: string, trackerLink?: { kind: 'issue'; url: string }, assigneeIds?: readonly string[],
  capabilities: { deploy: boolean; changeIssueStatus?: boolean } = { deploy: !shared, changeIssueStatus: !shared },
  status: 'open' | 'resolved' = 'open') {
  const row = {
    rowId: 'issue-1',
    value: { ...record, status, ...(shared === 'legacy-personal' ? { environmentId: '' } : {}), ...(trackerLink === undefined ? {} : { trackerLink }), ...(assigneeIds === undefined ? {} : { assigneeIds }) },
    ...(shared ? { ownerAccountId: 'owner-1' } : {}),
  };
  const collection = {
    get: async () => shared ? null : row,
    sharing: { get: async () => row },
  };
  // A Team-shared issue is read again from its Environment's collector as the viewer, without the owner's fingerprint.
  const { fingerprint: _fingerprint, ...memberIssue } = row.value;
  const actions = {
    execute: async (action: string | Readonly<{ localId: string }>) => {
      if (action === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1) {
        if (shared === true) return { ok: false, error: 'source_access_denied' };
        return { ok: true, environment: { id: record.environmentId, serverId: ACCOUNT_SCOPE.serverId, telemetryMachineId: 'collector-1', capabilities } };
      }
      if (typeof action === 'object' && action.localId === ENVIRONMENT_ISSUES_READ) return { kind: 'present', item: memberIssue };
      throw new Error('Unexpected Action while reading the issue');
    },
  };
  const got = await getTelemetryException(
    {
      v: 1,
      instance,
      localRef: shared === 'environment'
        ? { ...exceptionLocalRefV1('issue-1'), collisionScope: `environment:${record.environmentId}` }
        : exceptionLocalRefV1('issue-1', shared ? 'owner-1' : undefined),
    },
    {
      signal: new AbortController().signal,
      accountScope: ACCOUNT_SCOPE,
      services: { storage: { account: { collection: () => collection } }, actions },
    } as never,
  );
  if (got.kind !== 'present') throw new Error(`The issue source did not return a summary: ${JSON.stringify(got)}`);
  const { kind: _kind, localRef, detailData, ...present } = got;
  return TriageDetailSurfaceInputV1Schema.parse({
    v: 1,
    instance,
    detailData,
    observation: {
      entryRef: { source: TELEMETRY_EXCEPTION_SOURCE_V1, ...localRef },
      observedAtMs: NOW,
      locator: present.locator,
      snapshot: present.snapshot,
      viewer: present.viewer,
    },
    linkedSessions: [],
    ...(panel === undefined ? {} : { panel }),
  });
}

const OCCURRENCES = [
  {
    id: 'occ-3',
    at: NOW - 120_000,
    origin: 'span',
    serviceName: 'api-2',
    serviceVersion: 'v1.43',
    type: 'TypeError',
    message: 'Cannot read properties of undefined',
    topFrame: record.topFrame,
    traceId: 'trace-7f2c',
    spanId: 'span-receipt',
    httpStatusCode: 500,
    durationMs: 412,
  },
  {
    id: 'occ-2',
    at: NOW - 140_000,
    origin: 'span',
    serviceName: 'api-1',
    serviceVersion: 'v1.43',
    httpStatusCode: null,
    durationMs: null,
  },
];
const SOURCE_CONTEXT = ['41 const currency = order.customer?.billing', '42   .currency.toUpperCase()', '43 return format(total, currency)'].join('\n');
const STACK = [
  'TypeError: Cannot read properties of undefined',
  '    at formatTotal (lib/billing/totals.ts:42:18)',
  '    at buildReceipt (lib/billing/receipt.ts:18:9)',
  '    at Layer.handle (node_modules/express/lib/router/layer.js:95:5)',
].join('\n');

type Call = Readonly<{ localId: string; input: JsonValue }>;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

async function mount(
  input: JsonValue,
  read: (input: Record<string, unknown>, localId: string) => Promise<JsonValue>,
  presentationHost?: PluginUiPresentationHost,
  options?: Pick<NonNullable<Parameters<typeof createPluginUiTestkit>[0]['handlers']>, 'openResource' | 'readResource'> &
    Pick<NonNullable<Parameters<typeof createPluginUiRnwSemanticSurfaceAdapter>[0]>, 'peopleDirectory'> &
    { presentedActions?: boolean; selectPanel?: (panel: string) => void },
) {
  const calls: Call[] = [];
  const presented = createPluginUiActionControlTestHost(async ({ action, input }) => {
    const localId = typeof action === 'string' ? action : action.localId;
    calls.push({ localId, input: input as JsonValue });
    try {
      return { ok: true, result: await read(input as Record<string, unknown>, localId) };
    } catch (error) {
      if (!(error instanceof PluginError)) throw error;
      return { ok: false, errorCode: error.code, error: error.message };
    }
  });
  const surfaceContext = createSurfaceContextFixture({
    locale: 'en-GB',
    accountScope: ACCOUNT_SCOPE,
  });
  const environment = projectHappierUiEnvironment(surfaceContext);
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: {
        instanceId: 'telemetry-exception-detail',
        mountNonce: 'mount-1',
      },
      authorPlugin: { id: 'happier.telemetry', version: '0.0.0' },
      surface: context => {
        let content = renderSurface(context) as ReactNode;
        if (options?.selectPanel) {
          content = (
            <TriageDetailPanelNavigationProvider navigation={{ panels: ['occurrences', 'stack-trace'], select: options.selectPanel }}>
              {content}
            </TriageDetailPanelNavigationProvider>
          );
        }
        return presentationHost === undefined ? content : (
          <PluginUiHostPresentationScope environment={environment} presentationHost={presentationHost}>
            {content}
          </PluginUiHostPresentationScope>
        );
      },
      surfaceContext,
      adapter: createPluginUiRnwSemanticSurfaceAdapter({
        ...(options?.peopleDirectory === undefined ? {} : { overlays: true, peopleDirectory: options.peopleDirectory }),
      }),
      launchInput: input,
      handlers: {
        ...(options?.presentedActions ? { actionControl: presented.handler } : {}),
        ...(options?.openResource === undefined ? {} : { openResource: options.openResource }),
        ...(options?.readResource === undefined ? {} : { readResource: options.readResource }),
        executeAction: async ({ action, input: actionInput }) => {
          const localId = typeof action === 'string' ? action : action.localId;
          calls.push({ localId, input: actionInput as JsonValue });
          return await read(actionInput as Record<string, unknown>, localId);
        },
      },
    });
  });
  mounted.push(fixture);
  return { page: fixture, calls, presented };
}

const HOUR = 3_600_000;
/** The trend the collector answers for whatever window the surface authored: one count per bucket. */
function trendFor(window: { since: number; until: number; bucketMs: number }) {
  const buckets = [];
  for (let since = window.since; since < window.until; since += window.bucketMs)
    buckets.push({ since, until: Math.min(since + window.bucketMs, window.until), count: since >= window.until - 6 * window.bucketMs ? 40 : 0 });
  return buckets;
}

const okRead = async (input: Record<string, unknown>): Promise<JsonValue> => {
  const window = input.window as { since: number; until: number; bucketMs: number } | undefined;
  return {
    status: 'ok',
    items: OCCURRENCES,
    ...(input.occurrenceId === undefined ? {} : { stacktrace: STACK, sourceContext: SOURCE_CONTEXT }),
    ...(window === undefined ? {} : { trend: trendFor(window), requestsAffected: 287 }),
  };
};

/** The occurrence's request as the existing capture trace read returns it (summaries carry no bodies). */
const span = (id: string, at: number, durationMs: number, extra: Record<string, unknown>) => ({
  id, worktree: 'env', kind: 'span', source: 'otlp', at, durationMs, traceId: 'trace-7f2c', ...extra,
});
const TRACE = {
  ok: true,
  source: { kind: 'environment', serverId: 'home-1', environmentId: 'env-production' },
  traceId: 'trace-7f2c',
  summaries: [
    span('root', 1_000, 412, { spanId: 'span-root', spanKind: 2, endpointMethod: 'POST', endpointRoute: '/checkout', httpStatusCode: 500, outcome: 'error' }),
    span('stripe', 1_040, 318, { spanId: 'span-stripe', parentSpanId: 'span-root', shape: 'stripe.paymentIntents.create' }),
    span('receipt', 1_360, 58, { spanId: 'span-receipt', parentSpanId: 'span-root', shape: 'buildReceipt', outcome: 'error' }),
    { id: 'log-1', worktree: 'env', kind: 'log', source: 'otlp', at: 1_004, traceId: 'trace-7f2c', spanId: 'span-root', severityNumber: 9,
      bodyPrefix: 'checkout start cart=c_8812', bodyPrefixTruncated: false },
    { id: 'log-2', worktree: 'env', kind: 'log', source: 'otlp', at: 1_400, traceId: 'trace-7f2c', spanId: 'span-receipt', severityNumber: 17,
      bodyPrefix: 'TypeError: Cannot read properties of undefined', bodyPrefixTruncated: true },
  ],
  repeatedQueries: [],
  slowChildSpans: [],
  logCorrelations: [
    { logId: 'log-1', traceId: 'trace-7f2c', spanId: 'span-root', spanObservationId: 'root' },
    { logId: 'log-2', traceId: 'trace-7f2c', spanId: 'span-receipt', spanObservationId: 'receipt' },
  ],
};

/** The collector answers each read by the Action it went through. */
const collectorRead = (input: Record<string, unknown>, localId: string): Promise<JsonValue> => {
  if (localId === 'capture/trace/get') return Promise.resolve(TRACE as unknown as JsonValue);
  if (localId === 'capture/query/get')
    return Promise.resolve({ ok: true, source: TRACE.source,
      detail: { log: { body: `body of ${String(input.id)}` }, secretMasking: 'incomplete' } } as JsonValue);
  return okRead(input);
};

describe('the Happier exception detail', () => {
  it('holds the Spread count and chart while its first collector read is pending', async () => {
    const collector = Promise.withResolvers<void>();
    const { page } = await mount((await detailInput(false, 'overview')) as unknown as JsonValue, async (input) => {
      if (input.window !== undefined) await collector.promise;
      return okRead(input);
    });
    try {
      await expect(page.getByRole('group', { name: 'Events every 2 hours', state: { busy: true } })).resolves.toBeDefined();
      await expect(page.getByText('Last 7 days')).resolves.toBeDefined();
      await expect(page.getByRole('group', { name: 'Requests affected', state: { busy: true } })).resolves.toBeDefined();
    } finally {
      await act(async () => collector.resolve());
    }
    await expect(page.queryByRole('group', { name: 'Events every 2 hours', state: { busy: true } })).resolves.toBeUndefined();
    await expect(page.queryByRole('group', { name: 'Requests affected', state: { busy: true } })).resolves.toBeUndefined();
    await expect(page.getByRole('group', { name: 'Requests affected: 287, Requests affected · Last 7 days' })).resolves.toBeDefined();
  });

  it.each([
    { viewer: 'owner', audience: false as const, capabilities: { deploy: true, changeIssueStatus: true }, expected: 'Reopen' },
    { viewer: 'ordinary member', audience: 'environment' as const, capabilities: { deploy: false, changeIssueStatus: true }, expected: 'Reopen' },
    { viewer: 'chosen deployer', audience: 'environment' as const, capabilities: { deploy: true, changeIssueStatus: true }, expected: 'Reopen' },
    { viewer: 'app-share guest', audience: 'environment' as const, capabilities: { deploy: false, changeIssueStatus: false }, expected: undefined },
    { viewer: 'deployer on earlier Home', audience: 'environment' as const, capabilities: { deploy: true }, expected: undefined },
  ])('offers Reopen according to Home for $viewer', async ({ audience, capabilities, expected }) => {
    const offered: (TriageDetailPrimaryWriteV1 | null)[] = [];
    const disclosure = { available: false, disclose: async () => ({ kind: 'inert' as const }),
      primaryWrite: { offer: (write: TriageDetailPrimaryWriteV1 | null) => { offered.push(write); } } };
    const framed = (context: Parameters<typeof renderSurface>[0]) => (
      <TriageEvidenceDisclosureProvider disclosure={disclosure}>{renderSurface(context) as ReactNode}</TriageEvidenceDisclosureProvider>
    );
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'telemetry-exception-header', mountNonce: 'mount-h' },
        authorPlugin: { id: 'happier.telemetry', version: '0.0.0' },
        surface: framed,
        surfaceContext: createSurfaceContextFixture({ locale: 'en-GB', accountScope: { serverId: 'home-1', accountId: 'account-1' } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        launchInput: await detailInput(audience, undefined, undefined, undefined, capabilities, 'resolved') as unknown as JsonValue,
        handlers: { executeAction: async ({ input }) => await okRead(input as Record<string, unknown>) },
      });
    });
    mounted.push(fixture);
    const last = offered.at(-1);
    expect(last?.title).toBe(expected);
    if (expected) expect(last?.actionRef).toBeDefined();
  });

  it('lets a member resolve the issue while view-only shares stay read-only', async () => {
    const transition = databaseActionLocalIdV1(TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1);
    const read = async (input: Record<string, unknown>, localId: string): Promise<JsonValue> => localId === transition ? {
      status: 'applied', issue: { issueId: record.id, revision: 2, status: 'resolved', count: record.count,
        lastSeenAtMs: record.lastSeenAtMs, asOfMs: record.asOfMs },
    } : okRead(input);
    const viewer = await mount(await detailInput('environment', 'actions') as JsonValue, read, undefined, { presentedActions: true });
    expect.soft(viewer.presented.presentation('Resolve')).toBeUndefined();
    expect.soft(viewer.presented.presentation('Ignore')).toBeUndefined();
    const deployer = await mount(await detailInput('environment', 'actions', undefined, undefined,
      { deploy: true, changeIssueStatus: true }) as JsonValue, read, undefined, { presentedActions: true });
    await vi.waitFor(() => expect(deployer.presented.presentation('Ignore')).toBeDefined());
    expect(deployer.presented.presentation('Resolve')).toBeDefined();
    const member = await mount(await detailInput('environment', 'actions', undefined, undefined,
      { deploy: false, changeIssueStatus: true }) as JsonValue, read, undefined, { presentedActions: true });
    await vi.waitFor(() => expect(member.presented.presentation('Resolve')).toBeDefined());
    expect(member.presented.presentation('Ignore')).toBeDefined();
    await act(async () => { await member.presented.press('Resolve'); });
    expect(member.calls.filter(({ localId }) => localId === transition)).toEqual([{
      localId: transition, input: { serverId: 'home-1', environmentId: 'env-production', issueId: record.id, action: 'resolve' },
    }]);
    const personal = await mount(await detailInput(true, 'actions') as unknown as JsonValue, read, undefined, { presentedActions: true });
    expect(personal.presented.presentation('Resolve')).toBeUndefined();
    expect(personal.calls).toEqual([]);
  });

  it('states the spread from the exact read and reads the trend and Requests affected once from the collector', async () => {
    const { page, calls } = await mount(
      (await detailInput(false, 'overview')) as unknown as JsonValue,
      okRead,
    );
    await vi.waitFor(async () => {
      await expect(page.getByRole('group', { name: 'Resolved in: v1.42, Resolved in' })).resolves.toBeDefined();
    });
    await expect(page.getByRole('group', { name: 'Events: ~312, Events · Collector retention window' })).resolves.toBeDefined();
    await vi.waitFor(async () => {
      await expect(page.getByRole('group', { name: 'Requests affected: 287, Requests affected · Last 7 days' })).resolves.toBeDefined();
    });
    await expect(page.getByText('Last 7 days')).resolves.toBeDefined();
    // One read serves the trend and the first occurrence page; the window is whole hours over seven days.
    const reads = calls.filter(({ localId }) => localId === 'capture/exceptions/occurrences/read');
    expect(reads).toHaveLength(1);
    const window = (reads[0]!.input as { window: { since: number; until: number; bucketMs: number } }).window;
    expect(window.until - window.since).toBe(7 * 24 * HOUR);
    expect(window.until % window.bucketMs).toBe(0);
    expect(window.bucketMs % HOUR).toBe(0);
  });

  it('labels the unfinished Spread bucket separately from its collector read time', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW);
    try {
      const { page } = await mount((await detailInput(false, 'overview')) as unknown as JsonValue, okRead);
      await vi.waitFor(async () => {
        await expect(page.getByRole('group', { name: 'Requests affected: 287, Requests affected · Last 7 days' })).resolves.toBeDefined();
      });
      const spread = document.querySelector<HTMLElement>('[role="group"][aria-label^="Events every 2 hours"]');
      expect(spread).not.toBeNull();
      // jsdom does not dispatch the React Native Web layout callback. The mark is painted chart ink.
      const measure = Reflect.get(spread!, '__reactLayoutHandler') as (event: unknown) => void;
      await act(async () => measure({ nativeEvent: { layout: { x: 0, y: 0, width: 316, height: 194 } } }));
      expect(spread!.textContent).toContain('So far');
      await act(async () => {
        await page.press(await page.getByRole('button', { name: 'Details' }));
      });
      const chart = document.querySelector('[role="table"][aria-label="Events every 2 hours"]');
      expect(chart).not.toBeNull();
      const readings = [...chart!.querySelectorAll('[role="row"][aria-label]')];
      expect(readings.at(-2)?.getAttribute('aria-label')).toMatch(/^4 hours ago[: ·]/u);
      expect(readings.at(-1)?.getAttribute('aria-label')).toMatch(/^now[: ·]/u);
    } finally {
      clock.mockRestore();
    }
  });

  it('demands its Account record\'s counts once when the overview opens, so Events, the tab and Requests affected agree', async () => {
    // The record was written at the first occurrence; later arrivals reach only the collector (P7 F18a).
    const refreshAction = databaseActionLocalIdV1(TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1);
    const stale = await detailInput(false, 'overview');
    const calls: Call[] = [];
    const completed = vi.fn(async () => undefined);
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'telemetry-exception-refresh', mountNonce: 'mount-r' },
        authorPlugin: { id: 'happier.telemetry', version: '0.0.0' },
        surface: context => (
          <TriagePostMutationCompletionProvider onComplete={completed}>{renderSurface(context) as ReactNode}</TriagePostMutationCompletionProvider>
        ),
        surfaceContext: createSurfaceContextFixture({ locale: 'en-GB', accountScope: { serverId: 'home-1', accountId: 'account-1' } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        launchInput: stale as unknown as JsonValue,
        handlers: {
          executeAction: async ({ action, input }) => {
            const localId = typeof action === 'string' ? action : action.localId;
            calls.push({ localId, input: input as JsonValue });
            if (localId === refreshAction) return { projection: 'ready', issue: { issueId: record.id, revision: 3, status: 'open',
              count: record.count + 4, lastSeenAtMs: record.lastSeenAtMs + 60_000, asOfMs: NOW } };
            return await okRead(input as Record<string, unknown>);
          },
        },
      });
    });
    mounted.push(fixture);
    // The refreshed record reaches the tile and the tab through Triage's own re-read of the entry.
    await vi.waitFor(() => { expect(completed).toHaveBeenCalledTimes(1); });
    expect(calls.filter(({ localId }) => localId === refreshAction)).toEqual([{
      localId: refreshAction, input: { serverId: 'home-1', environmentId: 'env-production', issueId: record.id },
    }]);
  });

  it('does not ask Triage to re-read an issue whose Account counts were already current', async () => {
    const refreshAction = databaseActionLocalIdV1(TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1);
    const completed = vi.fn(async () => undefined);
    const calls: Call[] = [];
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: 'telemetry-exception-current', mountNonce: 'mount-c' },
        authorPlugin: { id: 'happier.telemetry', version: '0.0.0' },
        surface: context => (
          <TriagePostMutationCompletionProvider onComplete={completed}>{renderSurface(context) as ReactNode}</TriagePostMutationCompletionProvider>
        ),
        surfaceContext: createSurfaceContextFixture({ locale: 'en-GB', accountScope: { serverId: 'home-1', accountId: 'account-1' } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        launchInput: await detailInput(false, 'overview') as unknown as JsonValue,
        handlers: {
          executeAction: async ({ action, input }) => {
            const localId = typeof action === 'string' ? action : action.localId;
            calls.push({ localId, input: input as JsonValue });
            if (localId === refreshAction) return { projection: 'ready', issue: { issueId: record.id, revision: 2, status: 'open',
              count: record.count, lastSeenAtMs: record.lastSeenAtMs, asOfMs: NOW } };
            return await okRead(input as Record<string, unknown>);
          },
        },
      });
    });
    mounted.push(fixture);
    await vi.waitFor(() => { expect(calls.filter(({ localId }) => localId === refreshAction)).toHaveLength(1); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(completed).not.toHaveBeenCalled();
  });

  it('names the Environment the exception happened in before its service', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ items: [{
      environment: { id: record.environmentId }, projectSourceName: 'billing-api', title: 'Production' }] }));
    const { page } = await mount((await detailInput(false, 'overview')) as unknown as JsonValue, okRead, undefined, {
      readResource: async () => ({ contentType: 'application/json', digest: computePluginUiArtifactSha256DigestV1(bytes), bytes }),
    });
    await vi.waitFor(async () => { await expect(page.getByText('billing-api · Production')).resolves.toBeDefined(); });
  });

  it('shows the current Spread from the collector for an admitted Environment member', async () => {
    const { page, calls } = await mount((await detailInput('environment', 'overview')) as JsonValue, okRead);
    await vi.waitFor(async () => {
      await expect(page.getByRole('group', { name: 'Requests affected: 287, Requests affected · Last 7 days' })).resolves.toBeDefined();
      await expect(page.getByRole('group', { name: 'Events: 240, Events · Last 7 days' })).resolves.toBeDefined();
    });
    expect(calls).toEqual([{
      localId: 'capture/exceptions/occurrences/read',
      input: expect.objectContaining({ issueId: 'issue-1', memberCollectorId: 'collector-1' }),
    }]);
  });

  it('keeps Issue facts and omits the collector trend after a denied read', async () => {
    const collector = Promise.withResolvers<void>();
    const { page } = await mount((await detailInput('environment', 'overview')) as JsonValue, async () => {
      await collector.promise;
      throw new PluginError({ code: 'deployment_access_denied' });
    });
    try {
      await expect(page.getByRole('group', { name: 'Events every 2 hours', state: { busy: true } })).resolves.toBeDefined();
    } finally {
      await act(async () => collector.resolve());
    }
    await expect(page.queryByRole('group', { name: 'Events every 2 hours' })).resolves.toBeUndefined();
    await expect(page.queryByRole('group', { name: 'Requests affected' })).resolves.toBeUndefined();
    await expect(page.getByText('billing-api')).resolves.toBeDefined();
    expect(document.body.textContent).not.toContain('The collector isn’t answering');
  });

  it('loads the latest stack and request automatically for an admitted Environment member and opens the full log line', async () => {
    const { page, calls } = await mount((await detailInput('environment', 'stack-trace')) as JsonValue, collectorRead);
    await vi.waitFor(async () => {
      await expect(page.getByText('lib/billing/totals.ts:42:18')).resolves.toBeDefined();
      await expect(page.getByText('Logs from this request')).resolves.toBeDefined();
    });
    const errorLine = (await page.getAllByRole('button')).find(target => target.name?.includes('error'));
    expect(errorLine).toBeDefined();
    await act(async () => { await page.press(errorLine!); });
    await vi.waitFor(() => expect(document.body.textContent).toContain('body of log-2'));
    expect(calls.filter(({ localId }) => localId === 'capture/trace/get' || localId === 'capture/query/get')).toEqual([
      { localId: 'capture/trace/get', input: expect.objectContaining({ traceId: 'trace-7f2c', memberCollectorId: 'collector-1' }) },
      { localId: 'capture/query/get', input: expect.objectContaining({ id: 'log-2', kind: 'log', memberCollectorId: 'collector-1' }) },
    ]);
  });

  it.each([true, 'legacy-personal'] as const)('shows a read-only summary for a personal grant (%s)', async (share) => {
    const { page, calls } = await mount(
      (await detailInput(share, 'overview')) as unknown as JsonValue,
      okRead,
    );
    await vi.waitFor(async () => {
      await expect(page.getByRole('group', { name: 'Events: ~312, Events · Collector retention window' })).resolves.toBeDefined();
    });
    expect(calls).toEqual([]);
  });

  it('states observed traffic for a verified fix and distinguishes an inconclusive result', async () => {
    const own = await detailInput(false, 'overview');
    const shared = await detailInput(true, 'overview');
    const { regressed: _regressed, fingerprint, ...issue } = record;
    const fixed = { ...issue, status: 'resolved' };
    const { page } = await mount({ ...own, detailData: {
      ...fixed, fingerprint, v: 1, fixVerification: { status: 'verified', requestCount: 1284,
        window: { since: record.resolution.atMs, until: NOW } },
    } } as JsonValue, okRead);
    await expect(page.getByText('No recurrence since v1.42')).resolves.toBeDefined();
    expect(document.body.textContent).toContain('1,284 observed requests');

    await mount({ ...own, detailData: { ...fixed, fingerprint, v: 1, fixVerification: { status: 'verified', requestCount: 1,
      window: { since: record.resolution.atMs, until: NOW } } } } as JsonValue, okRead);
    expect(document.body.textContent).toContain('1 observed request ·');

    const unavailable = await mount({ ...shared, detailData: {
      ...fixed, v: 1, fixVerification: { status: 'inconclusive', reason: 'history_unavailable' },
    } } as JsonValue, okRead);
    await expect(unavailable.page.getByText('Fix verification inconclusive')).resolves.toBeDefined();
    await expect(unavailable.page.getByText('Traffic history for v1.42 is unavailable.')).resolves.toBeDefined();
    expect(unavailable.calls).toEqual([]);
  });

  it('shows sampled traffic as inconclusive while preserving the observed request count', async () => {
    const own = await detailInput(false, 'overview');
    const { regressed: _regressed, ...issue } = record;
    const { page } = await mount({ ...own, detailData: {
      ...issue, status: 'resolved', v: 1,
      fixVerification: { status: 'inconclusive', reason: 'history_unavailable' },
      fixVerificationCoverage: {
        completeness: 'partial', reasons: ['sampled_traffic'], requestCount: 1284,
        window: { since: record.resolution.atMs, until: NOW },
      },
    } } as JsonValue, okRead);
    await expect(page.getByText('Fix verification inconclusive')).resolves.toBeDefined();
    await expect(page.queryByText('No recurrence since v1.42')).resolves.toBeUndefined();
    expect(document.body.textContent).toMatch(/sampled/i);
    expect(document.body.textContent).toContain('1,284');
  });

  it('opens the retained tracker issue from the personally shared overview without calling the collector', async () => {
    const trackerLink = { kind: 'issue', url: 'https://github.com/acme/cart/issues/42' } as const;
    const openResource = vi.fn();
    const { page, calls } = await mount(
      (await detailInput(true, 'overview', trackerLink)) as unknown as JsonValue,
      okRead,
      undefined,
      { openResource },
    );
    await page.press(await page.getByRole('button', { name: 'Open linked tracker issue' }));
    expect(openResource).toHaveBeenCalledWith(expect.objectContaining({ resource: trackerLink }));
    expect(calls).toEqual([]);
  });

  it('names an assigned person before the picker is opened', async () => {
    const { page } = await mount((await detailInput(false, 'overview', undefined, ['grace-account'])) as unknown as JsonValue, okRead, undefined,
      { peopleDirectory: ({ enabled }) => ({ status: enabled ? 'ready' : 'idle', retry: () => undefined,
        people: enabled ? [{ accountId: 'grace-account', name: 'Grace Hopper' }] : [] }) });
    await expect(page.getByRole('button', { name: 'Assignees, Grace Hopper' })).resolves.toBeDefined();
  });

  it('uses the host people picker for an owned issue without Environment deploy access', async () => {
    const transition = databaseActionLocalIdV1(TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1);
    const { page, calls } = await mount(
      (await detailInput(false, 'overview', undefined, undefined, { deploy: false, changeIssueStatus: false })) as unknown as JsonValue,
      async (input, localId) => localId === transition ? {
        status: 'applied', issue: { issueId: record.id, revision: 2, status: 'open', count: record.count,
          lastSeenAtMs: record.lastSeenAtMs, asOfMs: record.asOfMs },
      } : okRead(input),
      undefined,
      { peopleDirectory: ({ enabled }) => ({ status: enabled ? 'ready' : 'idle', retry: () => undefined,
        people: enabled ? [{ accountId: 'grace-account', name: 'Grace Hopper' }] : [] }) },
    );
    const assignees = await page.getByRole('button', { name: 'Assignees, Nobody' });
    await act(async () => { await page.press(assignees); });
    const person = await page.getByRole('menuitemcheckbox', { name: 'Grace Hopper' });
    await act(async () => { await page.press(person); });
    expect(calls.filter(({ localId }) => localId === transition)).toEqual([{
      localId: transition, input: { serverId: 'home-1', environmentId: 'env-production', issueId: record.id,
        action: 'assign', assigneeIds: ['grace-account'] },
    }]);
  });

  it('reads this issue’s occurrences on the viewer’s Home only when the panel opens', async () => {
    const { page, calls } = await mount(
      (await detailInput(false, 'occurrences')) as unknown as JsonValue,
      okRead,
    );
    await vi.waitFor(async () => {
      await expect(page.getByText('v1.43 · api-2')).resolves.toBeDefined();
    });
    // The row says the request it happened in; a row without one says nothing in its place.
    await expect(page.getByText('500 · 412 ms')).resolves.toBeDefined();
    expect(document.body.textContent).not.toContain('null');
    expect(calls).toEqual([
      {
        localId: 'capture/exceptions/occurrences/read',
        input: {
          serverId: 'home-1',
          environmentId: 'env-production',
          fingerprint: 'fp-currency',
          page: { limit: 25 },
          window: expect.objectContaining({ bucketMs: expect.any(Number) }),
        },
      },
    ]);
  });

  it('reads the newest occurrence’s stack on demand and says how the issue is grouped', async () => {
    const { page, calls } = await mount(
      (await detailInput(false, 'stack-trace')) as unknown as JsonValue,
      collectorRead,
    );
    await vi.waitFor(() => {
      expect(calls.filter((call) => call.localId === 'capture/exceptions/occurrences/read')).toHaveLength(2);
    });
    // The stack opens on its frames (the frame header already names the exception).
    await vi.waitFor(async () => {
      await expect(page.getByText('formatTotal')).resolves.toBeDefined();
    });
    await expect(page.getByText('lib/billing/totals.ts:42:18')).resolves.toBeDefined();
    expect(document.body.textContent).toContain(
      `Grouped by type, message and top frame ${record.topFrame}`,
    );
    // The exporter's excerpt stands under the frame that threw, as supplied.
    expect(document.body.textContent).toContain('.currency.toUpperCase()');
    // Library frames fold under one counted row.
    await expect(page.getByText('Frames from libraries and Node')).resolves.toBeDefined();
    await expect(page.queryByText('Layer.handle')).resolves.toBeUndefined();
    expect(
      calls
        .filter((call) => call.localId === 'capture/exceptions/occurrences/read')
        .map((call) => (call.input as { occurrenceId?: string }).occurrenceId),
    ).toEqual([undefined, 'occ-3']);
  });

  it('switches stacks and requests while a previous occurrence is still loading', async () => {
    const late = Promise.withResolvers<void>();
    const launch = await detailInput(false, 'stack-trace');
    const older = { ...OCCURRENCES[1]!, traceId: 'trace-older', spanId: 'span-older' };
    const olderTrace = {
      ...TRACE,
      traceId: older.traceId,
      summaries: [span('older-root', 1_000, 180, { traceId: older.traceId, spanId: older.spanId,
        spanKind: 2, endpointMethod: 'GET', endpointRoute: '/receipts' })],
      logCorrelations: [],
    };
    let newestStackReads = 0;
    let newestTraceReads = 0;
    let panelUpdate: Promise<void> | undefined;
    const setPanel = (panel: string) => page.updateLaunchInput({ ...launch, panel } as unknown as JsonValue);
    const { page, calls } = await mount(launch as unknown as JsonValue, async (input, localId) => {
      if (localId === 'capture/trace/get') {
        if (input.traceId === older.traceId) return olderTrace;
        if (++newestTraceReads === 1) await late.promise;
        return TRACE;
      }
      if (input.occurrenceId === undefined) return { status: 'ok', items: [OCCURRENCES[0]!, older] };
      if (input.occurrenceId === older.id) {
        return { status: 'ok', items: [], stacktrace: 'TypeError\n    at reopenReceipt (receipt.ts:29:5)' };
      }
      if (++newestStackReads === 1) {
        await late.promise;
        return { status: 'ok', items: [], stacktrace: 'TypeError\n    at lateStack (receipt.ts:3:5)' };
      }
      return { status: 'ok', items: [], stacktrace: STACK };
    }, undefined, { selectPanel: (panel) => { panelUpdate = setPanel(panel); } });

    const openOccurrence = async (index: number) => {
      const row = (await page.getAllByRole('option'))[index]!;
      await page.press(row);
      await panelUpdate;
    };
    try {
      await vi.waitFor(() => expect([newestStackReads, newestTraceReads]).toEqual([1, 1]));
      await act(async () => { await setPanel('occurrences'); });
      await openOccurrence(1);
      await vi.waitFor(() => {
        expect(calls.map(({ input }) => input)).toEqual(expect.arrayContaining([
          expect.objectContaining({ occurrenceId: older.id }),
          expect.objectContaining({ traceId: older.traceId }),
        ]));
      });
      await expect(page.getByText('reopenReceipt')).resolves.toBeDefined();
      await expect(page.getByText('GET /receipts · 180 ms · v1.43')).resolves.toBeDefined();
    } finally {
      await act(async () => { late.resolve(); });
    }
    await expect(page.getByText('reopenReceipt')).resolves.toBeDefined();
    await expect(page.getByText('GET /receipts · 180 ms · v1.43')).resolves.toBeDefined();
    await act(async () => { await setPanel('occurrences'); });
    await openOccurrence(0);
    await vi.waitFor(async () => {
      await expect(page.getByText('formatTotal')).resolves.toBeDefined();
      await expect(page.getByText('POST /checkout · 412 ms · v1.43')).resolves.toBeDefined();
    });
    expect([newestStackReads, newestTraceReads]).toEqual([2, 2]);
  });

  it('settles independently opened log bodies in either order and shows the collector refusal on its own line', async () => {
    const first = Promise.withResolvers<JsonValue>();
    const second = Promise.withResolvers<JsonValue>();
    const { page, calls } = await mount((await detailInput(false, 'stack-trace')) as unknown as JsonValue, async (input, action) => {
      if (action === 'capture/trace/get') return {
        ...TRACE,
        summaries: TRACE.summaries.map(row => row.id === 'log-1' ? { ...row, bodyPrefixTruncated: true } : row),
      };
      if (action === 'capture/query/get') return input.id === 'log-1' ? first.promise : second.promise;
      return okRead(input);
    });
    try {
      const buttons = await page.getAllByRole('button');
      const checkout = buttons.find(target => target.name?.includes('checkout start'))!;
      const failure = buttons.find(target => target.name?.includes('TypeError: Cannot read'))!;
      expect(checkout).toBeDefined();
      expect(failure).toBeDefined();
      await page.press(checkout);
      await page.press(failure);
      await act(async () => {
        second.resolve({ ok: true, source: TRACE.source,
          detail: { log: { body: 'Full checkout exception body' }, secretMasking: 'incomplete' } });
      });
      await vi.waitFor(() => {
        expect(document.querySelector('[data-testid="telemetry.exception.log.log-2"]')?.textContent)
          .toContain('Full checkout exception body');
      });
      await expect(page.getByRole('button', { name: checkout.name!, state: { busy: true } })).resolves.toBeDefined();
    } finally {
      await act(async () => {
        first.resolve({ ok: false, status: 'failed', code: 'telemetry_collector_read_failed',
          reason: 'The collector refused the read.',
          cause: { source: 'platform', code: '503', message: 'The collector is restarting.' } });
        second.resolve(null);
      });
    }
    expect(document.querySelector('[data-testid="telemetry.exception.log.log-1"]')?.textContent)
      .toContain('The collector is restarting.');
    expect(document.querySelector('[data-testid="telemetry.exception.log.log-2"]')?.textContent)
      .toContain('Full checkout exception body');
    await expect(page.queryByText('The collector didn’t return this line.')).resolves.toBeUndefined();
    expect(calls.filter(call => call.localId === 'capture/query/get')).toHaveLength(2);
  });

  it('draws the occurrence’s request from the capture trace read and reads a log body only when opened', async () => {
    const detailAction = databaseActionLocalIdV1(DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1);
    let releaseStack!: () => void;
    const stackPending = new Promise<void>(resolve => { releaseStack = resolve; });
    const { page, calls } = await mount(
      (await detailInput(false, 'stack-trace')) as unknown as JsonValue,
      async (input, localId) => {
        if (input.occurrenceId !== undefined) await stackPending;
        return collectorRead(input, localId);
      },
    );
    try {
      await vi.waitFor(() => {
        expect(calls.filter(call => call.localId === 'capture/trace/get')).toHaveLength(1);
      });
    } finally { await act(async () => { releaseStack(); }); }
    await vi.waitFor(async () => {
      await expect(page.getByText('The request')).resolves.toBeDefined();
    });
    expect(calls.filter((call) => call.localId === 'capture/trace/get')).toEqual([
      {
        localId: 'capture/trace/get',
        input: {
          source: { kind: 'environment', serverId: 'home-1', environmentId: 'env-production' },
          traceId: 'trace-7f2c',
          page: { limit: expect.any(Number) },
        },
      },
    ]);
    await act(async () => {
      await page.updateSurface(createSurfaceContextFixture({
        locale: 'en-GB',
        accountScope: ACCOUNT_SCOPE,
        textScale: 1.2,
      }));
    });
    expect(calls.filter((call) => call.localId === 'capture/trace/get')).toHaveLength(1);
    // The span this occurrence threw in says so; the request line names its route and time.
    await vi.waitFor(async () => {
      await expect(page.getByText('POST /checkout · 412 ms · v1.43')).resolves.toBeDefined();
    });
    // The span that threw carries its tag where the waterfall row is read.
    expect((await page.getAllByRole('button')).some((target) => target.name?.includes('threw'))).toBe(true);
    await expect(page.getByText('Logs from this request')).resolves.toBeDefined();
    // At rest each line reads its message from the list's prefix, with no detail read; a cut line says so.
    await expect(page.getByText('  checkout start cart=c_8812')).resolves.toBeDefined();
    await expect(page.getByText('  TypeError: Cannot read properties of undefined…')).resolves.toBeDefined();
    expect(calls.some((call) => call.localId === detailAction)).toBe(false);
    // Only the cut line opens; a whole line has nothing more to read.
    const buttons = await page.getAllByRole('button');
    expect(buttons.some((target) => target.name?.includes('checkout start'))).toBe(false);
    const errorLine = buttons.find((target) => target.name?.includes('error'));
    expect(errorLine).toBeDefined();
    await act(async () => {
      await page.press(errorLine!);
    });
    // Open, the line reads its whole message in place of the cut start, never both.
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('body of log-2');
      expect(document.body.textContent).toContain('Log text may contain secrets.');
    });
    expect(document.body.textContent).not.toContain('TypeError: Cannot read properties of undefined…');
    expect(calls.filter((call) => call.localId === detailAction).map((call) => call.input)).toEqual([
      { source: TRACE.source, id: 'log-2', kind: 'log' },
    ]);
    // A second press closes it again, without another read.
    const openLine = (await page.getAllByRole('button')).find((target) => target.name?.includes('error'));
    await act(async () => {
      await page.press(openLine!);
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).not.toContain('body of log-2');
    });
    expect(document.body.textContent).toContain('TypeError: Cannot read properties of undefined…');
    expect(calls.filter((call) => call.localId === 'capture/query/get')).toHaveLength(1);
  });

  it('keeps the loaded source excerpt when the host updates unrelated surface fields', async () => {
    const renderCodeBlock = vi.fn(({ code }: Readonly<{ code: string }>) => <pre>{code}</pre>);
    const { page, calls } = await mount((await detailInput(false, 'stack-trace')) as unknown as JsonValue, okRead, {
      renderCodeBlock,
      renderIcon: () => null,
      renderMarkdown: () => null,
      renderPopover: () => null,
    });
    await vi.waitFor(() => expect(document.body.textContent).toContain('.currency.toUpperCase()'));
    renderCodeBlock.mockClear();
    await act(async () => {
      for (const textScale of [1.1, 1.2, 1.3]) {
        await page.updateSurface(createSurfaceContextFixture({
          locale: 'en-GB', accountScope: { serverId: 'home-1', accountId: 'account-1' }, textScale,
        }));
      }
    });
    expect(document.body.textContent).toContain('.currency.toUpperCase()');
    expect(calls.filter(call => call.localId === 'capture/exceptions/occurrences/read')).toHaveLength(2);
    expect(renderCodeBlock).not.toHaveBeenCalled();
  });

  it('keeps a populated request waterfall settled across unrelated host arrivals', async () => {
    const renderIcon = vi.fn<PluginUiPresentationHost['renderIcon']>(() => null);
    const trace = {
      ...TRACE,
      summaries: [...TRACE.summaries, {
        ...span('orders-query', 1_365, 12, { parentSpanId: 'span-receipt', shape: 'select orders' }),
        kind: 'query',
      }],
    };
    const { page, calls } = await mount((await detailInput(false, 'stack-trace')) as unknown as JsonValue,
      (input, localId) => localId === 'capture/trace/get' ? Promise.resolve(trace as unknown as JsonValue) : collectorRead(input, localId), {
        renderIcon, renderCodeBlock: () => null, renderMarkdown: () => null, renderPopover: () => null,
      });
    const databaseGlyphs = () => renderIcon.mock.calls.filter(([icon]) => icon.name === 'database').length;
    await vi.waitFor(() => expect(databaseGlyphs()).toBeGreaterThan(0));
    renderIcon.mockClear();

    for (const textScale of [1.1, 1.2, 1.3]) {
      await act(async () => {
        await page.updateSurface(createSurfaceContextFixture({
          locale: 'en-GB', accountScope: { serverId: 'home-1', accountId: 'account-1' }, textScale,
        }));
      });
    }

    await expect(page.getByText('POST /checkout · 412 ms · v1.43')).resolves.toBeDefined();
    expect(calls.filter(call => call.localId === 'capture/trace/get')).toHaveLength(1);
    expect(databaseGlyphs()).toBe(0);
  });

  it.each(['capture/trace/get', 'capture/query/get'])('shows the collector cause when %s refuses the read', async (action) => {
    const { page } = await mount((await detailInput(false, 'stack-trace')) as unknown as JsonValue,
      async (input, localId) => localId === action
        ? { ok: false, status: 'failed', code: 'telemetry_collector_read_failed', reason: 'The collector refused the read.',
          cause: { source: 'platform', code: '503', message: 'The collector is restarting.' } }
        : collectorRead(input, localId));
    if (action === 'capture/query/get') {
      await vi.waitFor(async () => {
        await expect(page.getByText('Logs from this request')).resolves.toBeDefined();
      });
      const line = (await page.getAllByRole('button')).find((target) => target.name?.includes('error'));
      expect(line).toBeDefined();
      await page.press(line!);
    }
    await vi.waitFor(async () => {
      await expect(page.getByText('The collector is restarting.')).resolves.toBeDefined();
    });
    await page.press(await page.getByRole('button', { name: 'Details' }));
    await expect(page.getByText('telemetry_collector_read_failed')).resolves.toBeDefined();
  });

  it.each(['occurrences', 'stack-trace'])('shows the share note without asking the collector on %s', async (panel) => {
    const { page, calls } = await mount(await detailInput(true, panel) as unknown as JsonValue, collectorRead);
    await expect(page.getByText('Occurrences and stacks stay on the collector.')).resolves.toBeDefined();
    expect(calls).toEqual([]);
  });

  it('keeps the issue usable when the collector is away and reads again on Retry', async () => {
    let fail = true;
    const { page, calls } = await mount(
      (await detailInput(false, 'occurrences')) as unknown as JsonValue,
      async (input) => {
        if (fail)
          throw new PluginError({
            code: 'collector_unavailable',
            message: 'The collector is applying a configuration change.',
            retryable: true,
          });
        return await okRead(input);
      },
    );
    await vi.waitFor(async () => {
      await expect(
        page.getByText('The collector is applying a configuration change.'),
      ).resolves.toBeDefined();
    });
    fail = false;
    await act(async () => {
      await page.press(await page.getByRole('button', { name: 'Retry' }));
    });
    await vi.waitFor(async () => {
      await expect(page.getByText('v1.43 · api-2')).resolves.toBeDefined();
    });
    expect(calls).toHaveLength(2);
  });

  it.each(['occurrences', 'stack-trace'] as const)('shows a denied collector read with Retry on %s', async (panel) => {
    const { page } = await mount(
      (await detailInput(false, panel)) as unknown as JsonValue,
      async (input) => {
        if (panel === 'occurrences' || input.occurrenceId !== undefined)
          throw new PluginError({ code: 'deployment_access_denied' });
        return await okRead(input);
      },
    );
    await vi.waitFor(async () => {
      await expect(page.getByText('This isn’t allowed here.')).resolves.toBeDefined();
    });
    await expect(page.getByRole('button', { name: 'Retry' })).resolves.toBeDefined();
    expect(document.body.textContent).not.toContain('The collector isn’t answering');
  });

  it('keeps the displayed occurrences and shows why the next page was refused', async () => {
    const older = OCCURRENCES[1]!;
    const { page } = await mount(
      (await detailInput(false, 'occurrences')) as unknown as JsonValue,
      async (input) => {
        if (input.page && typeof input.page === 'object' && 'before' in input.page) {
          throw new PluginError({
            code: 'collector_unavailable',
            message: 'Older occurrences are temporarily unavailable during collector maintenance.',
          });
        }
        return { status: 'ok', items: OCCURRENCES, nextCursor: { at: older.at, id: older.id } };
      },
    );
    await vi.waitFor(async () => {
      await expect(page.getByRole('button', { name: 'Older occurrences' })).resolves.toBeDefined();
    });
    await page.press(await page.getByRole('button', { name: 'Older occurrences' }));
    await vi.waitFor(async () => {
      await expect(page.getByText('Older occurrences are temporarily unavailable during collector maintenance.')).resolves.toBeDefined();
    });
    await expect(page.getByText('v1.43 · api-2')).resolves.toBeDefined();
  });
});
