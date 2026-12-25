import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { CurrentUiContextProvider } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { t } from '@/text';
import { UsageFilterBar } from './UsageFilterBar';
import { UsageWidgetPage } from './UsageWidgetPage';

vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({
    pathname: '/settings/usage',
    segments: () => ['(app)', 'settings', 'usage'],
    params: () => ({}),
  }).module;
});

vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);

// A first-use Account: the period was read and nothing was recorded in it.
const nothing: UsageAnalyticsQueryResponse = {
  v: 1,
  totals: {
    eventCount: 0,
    tokens: {
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0,
    },
    cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
  },
  breakdowns: {},
};

const geometry = {
  measureInWindow: (
    done: (x: number, y: number, width: number, height: number) => void,
  ) => done(0, 0, 1000, 300),
};
const pageGeometry = {
  createNodeMock: (node: Readonly<{ props: Record<string, unknown> }>) =>
    node.props.testID === 'usage-page'
      ? { getInnerViewRef: () => geometry }
      : geometry,
};

let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;

afterEach(async () => {
  standardCleanup();
  retireActiveServerAccountScopeLifetime();
  invalidateUsageQueryResources();
  await home?.dispose();
  home = undefined;
});

describe('a period with nothing recorded', () => {
  // A Session's own page has no period to widen and starting another Session is not its next step (acceptance r230 #83).
  // Zero rows while an allowed source is still unread is not a period without usage: the page says that instead.
  it.each([[undefined, true, false], ['session-1', false, false], [undefined, false, true]] as const)('says so once for the page (Session %s: Start a session %s; a source unread %s), and the bodies do not repeat it (C first use)', async (sessionId, startOffered, unread) => {
    const artifacts = createArtifactStoreBoundary({
      ownerAccountId: () => 'account-a',
      encryptionMode: 'plain',
    });
    home = await serveActionHomes({
      homes: [
        {
          key: 'a',
          serverUrl: 'https://usage-nothing-recorded.test',
          accountId: 'account-a',
        },
      ],
      route: (request) =>
        request.path === '/v1/features' ||
        request.path === '/v1/features/authenticated'
          ? Response.json(createRootLayoutFeaturesResponse())
          : request.path === '/v1/kv/bulk'
            ? Response.json({ values: [] })
            : request.path === '/v2/usage/query'
              ? Response.json(unread ? { ...nothing, coverage: { status: 'partial', sources: [], reasons: ['incomplete_history'],
                missingDimensions: [], ranked: [], range: { complete: false } } }
                // What a Home answers for an Account that never recorded anything: no source, no reason.
                : { ...nothing, coverage: { status: 'unknown', sources: [], reasons: [], missingDimensions: [], ranked: [], range: { complete: false } } })
              : request.path === '/v2/usage/query-batch'
                ? undefined
                : (artifacts.handle(request.url.toString(), {
                    method: request.method,
                  }) ??
                  createEmptyAccountBootstrapHttpResponse(request.path, {
                    method: request.method,
                  }) ??
                  undefined),
    });
    const server = home.homes.a!;
    publishAppliedActiveServerSnapshot({
      serverId: server.id,
      serverUrl: server.serverUrl,
      generation: 0,
    });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const credentials = (await TokenStorage.getCredentialsForServerUrl(
      server.serverUrl,
    ))!;
    // A card draws its body from code fetched on first use, and the page reads nothing before its bodies ask.
    // Loading that code is this machine's work, not the page's: finish it first.
    await import('./widgets/UsageWidgetBody');
    const screen = await renderScreen(
      <InjectedAuthProvider credentials={credentials}>
        <MainAppTabStateProvider>
          <AppPaneProvider>
            <CurrentUiContextProvider>
              <UsageWidgetPage
                {...(sessionId ? { sessionId } : {})}
                initialFilters={{
                  layoutId: 'usage',
                  period: '7days',
                  metric: 'tokens',
                  costMode: 'auto',
                  focus: null,
                }}
              />
            </CurrentUiContextProvider>
          </AppPaneProvider>
        </MainAppTabStateProvider>
      </InjectedAuthProvider>,
      pageGeometry,
    );
    await act(async () =>
      screen
        .findByTestId('usage-page')!
        .props.onLayout?.({
          nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 900 } },
        }),
    );
    await waitForHomeGovernance(() =>
      expect(
        screen.findHostByTestId('usage-page.header.nothingRecorded'),
      ).not.toBeNull(),
    );
    expect(
      screen.findAllHostsByTestId('usage-page.header.nothingRecorded'),
    ).toHaveLength(1);
    expect(
      screen.findHostByTestId('usage-page.header.nothingRecordedAction') !== null,
    ).toBe(startOffered);
    // The cause is said once, by the page, short enough for a phone's one header line; each card holds one quiet line.
    const text = screen.getTextContent();
    expect(text.split(t('usage.board.page.noUsageTitle')).length - 1).toBe(unread ? 0 : 1);
    expect(text.split(t('usage.board.page.coverageReason_incomplete_history')).length - 1).toBe(unread ? 1 : 0);
    // Nothing is missing from an Account that never recorded anything: no mark on Sources, no reason to read.
    expect(screen.findByType(UsageFilterBar).props.coverageIncomplete).toBe(unread);
    expect(text).not.toContain(t('usage.board.sources.coverageUnknown'));
    expect(screen.findHostByTestId('usage-page.header.nothingRecorded.detail') !== null).toBe(unread);
    expect(text).not.toContain(t('usage.board.page.noUsageReason'));
    expect(text).not.toContain(t('usage.board.work.emptyReason'));
  });
});

it('does not redraw the cold Overview for an empty list of omitted widgets', async () => {
  const layoutStarted = createDeferred<void>();
  const releaseLayout = createDeferred<void>();
  const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
  home = await serveActionHomes({
    homes: [{ key: 'a', serverUrl: 'https://usage-overview-omissions.test', accountId: 'account-a' }],
    route: (request) => {
      if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
      if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
      if (request.method === 'GET' && request.path.startsWith('/v1/artifacts/')) {
        layoutStarted.resolve();
        return releaseLayout.promise.then(() => artifacts.handle(request.url.toString(), { method: request.method }) ?? undefined);
      }
      return artifacts.handle(request.url.toString(), { method: request.method })
        ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
    },
  });
  const server = home.homes.a!;
  publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
  const { TokenStorage } = await import('@/auth/storage/tokenStorage');
  const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
  // React reports a commit caused by a layout effect's own update as a nested update.
  let layoutEffectUpdates = 0;
  const screen = await renderScreen(
    <React.Profiler id="cold-overview" onRender={(_, phase) => { if (phase === 'nested-update') layoutEffectUpdates++; }}>
      <InjectedAuthProvider credentials={credentials}>
        <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
          <UsageWidgetPage initialFilters={{ layoutId: 'overview', period: '7days', metric: 'tokens', costMode: 'auto', focus: null }} />
        </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
      </InjectedAuthProvider>
    </React.Profiler>,
    pageGeometry,
  );
  try {
    await layoutStarted.promise;
    await flushHookEffects({ cycles: 10 });
    expect(screen.findHostByTestId('usage-area.loading')).not.toBeNull();
    expect(home.httpRequests.filter(request => request.path === '/v2/usage/query-batch')).toHaveLength(0);
    expect(layoutEffectUpdates).toBe(0);
  } finally {
    await act(async () => releaseLayout.resolve());
  }
});
