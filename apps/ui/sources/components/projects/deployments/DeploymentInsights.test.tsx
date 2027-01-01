import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { ANALYTICS_BROWSER_SCRIPT_JS } from '../../../../../../packages/plugins/telemetry/src/analytics/browserScript.generated';

import { renderScreen } from '@/dev/testkit';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createAnalyticsClient, type AnalyticsClient, type AnalyticsClientOptions } from '../../../../../../packages/analytics/src/index';

const collectionState = vi.hoisted(() => ({
  items: [] as Array<{
    title: string;
    projectSourceName: string | null;
    environment: {
      id: string;
      projectSourceId: string;
      telemetryMachineId: string | null;
      telemetryPlacement?: 'machine' | 'hosted';
      deletedAtMs?: number;
      capabilities: { manageBindings: boolean };
    };
  }>,
  status: 'ready' as 'loading' | 'ready',
}));

vi.mock('@happier-dev/plugin-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/plugin-ui')>();
  return {
    ...actual,
    usePluginTranslation: () => (_key: string, fallback?: string) => fallback ?? _key,
  };
});

vi.mock('@/components/ui/presentation/PluginSurfaceFocusEligibility', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/ui/presentation/PluginSurfaceFocusEligibility')>(),
  useLayoutPresentationActive: () => true,
}));

const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);

vi.mock('@/components/ui/empty/EmptyState', () => ({
  EmptyState: (props: Record<string, unknown>) =>
    React.createElement('EmptyState', props),
}));

vi.mock('./useDeploymentProject', () => ({
  useDeploymentAccountController: () => ({}),
  useDeploymentProject: () => ({ controller: {} }),
}));

vi.mock('./useDeploymentReads', async (importOriginal) => ({
  ...await importOriginal<typeof import('./useDeploymentReads')>(),
  useDeploymentCollection: () => ({
    snapshot: { status: collectionState.status, value: { items: collectionState.items, coverage: 'complete' } },
    hasNextPage: false,
    hasPreviousPage: false,
    nextPage: vi.fn(),
    previousPage: vi.fn(),
    refresh: vi.fn(),
  }),
  useDeploymentEnvironmentRecord: () => ({ snapshot: { status: 'loading', value: null }, refresh: vi.fn() }),
  useReceiptRead: () => ({ snapshot: { status: 'loading', value: null } }),
}));

const { DeploymentInsights } = await import('./DeploymentInsights');
const { PluginPageMachineUnreadContext } = await import('@/components/plugins/pages/pluginPageNavigationContext');
const { buildProductEventsSnippet } = await import('./productAnalytics/ProductEventsSnippet');

const lifetime = {
  scope: { serverId: 'home', accountId: 'acct-1' },
  isCurrent: () => true,
  onRetire: () => ({ dispose: () => {} }),
} as unknown as ServerAccountScopeLifetime;

describe('DeploymentInsights empty states and auto-selection', () => {
  it('renders the Daybreak nothingListening scene with an Enable primary action when no environments have telemetry', async () => {
    collectionState.status = 'ready';
    collectionState.items = [];
    const open = vi.fn();
    const screen = await renderScreen(
      <DeploymentInsights lifetime={lifetime} placement="page" subPath="" columnVisible open={open} />,
    );
    try {
      const empty = screen.findByTestId('telemetry-insights.empty');
      expect(empty).not.toBeNull();
      expect(empty?.props.scene).toBe('nothingListening');
      expect(empty?.props.layout).toBe('page');
      expect(empty?.props.primaryAction).toMatchObject({ testID: 'telemetry-insights.empty.enable' });
      (empty?.props.primaryAction as { onPress: () => void }).onPress();
      expect(open).toHaveBeenCalledWith('enable');
    } finally {
      await screen.unmount();
    }
  });

  it('leads on to Deployments when there is no environment to enable', async () => {
    collectionState.status = 'ready';
    collectionState.items = [];
    const screen = await renderScreen(
      <DeploymentInsights lifetime={lifetime} placement="page" subPath="enable" columnVisible open={vi.fn()} />,
    );
    try {
      const action = screen.findByTestId('telemetry-insights.enable.empty')?.props.primaryAction as { onPress: () => void } | undefined;
      expect(action).toBeDefined();
      action?.onPress();
      expect(routerPush).toHaveBeenCalledWith('/projects/deployments');
    } finally {
      await screen.unmount();
    }
  });

  it.each([
    { telemetryMachineId: 'machine-1', telemetryPlacement: 'machine' as const },
    { telemetryMachineId: null, telemetryPlacement: 'hosted' as const },
  ])('auto-opens a $telemetryPlacement environment when the index mounts on desktop', async (telemetry) => {
    collectionState.status = 'ready';
    collectionState.items = [{
      title: 'Production',
      projectSourceName: 'Acme Web',
      environment: {
        id: 'env-prod',
        projectSourceId: 'proj-acme',
        ...telemetry,
        capabilities: { manageBindings: true },
      },
    }];
    const open = vi.fn();
    const screen = await renderScreen(
      <DeploymentInsights lifetime={lifetime} placement="page" subPath="" columnVisible open={open} />,
    );
    try {
      expect(open).toHaveBeenCalledWith('environment/proj-acme/env-prod/product');
    } finally {
      await screen.unmount();
    }
  });

  it('builds canonical @happier-dev/analytics snippets for HTML script tag, Next.js, Vite, Node, and Hosted Analytics', () => {
    const endpoint = { origin: 'https://t.acme.dev', publicKey: 'pub_live', serverTokenVariable: 'HAPPIER_TELEMETRY_TOKEN' };
    const html = buildProductEventsSnippet('html', endpoint).code;
    const next = buildProductEventsSnippet('next', endpoint).code;
    const node = buildProductEventsSnippet('node', endpoint).code;
    const hostedHtml = buildProductEventsSnippet('html', { ...endpoint, origin: 'https://api.happier.dev', hosted: true }).code;
    expect(html).toBe('<script defer src="https://t.acme.dev/v1/analytics/script.js" data-key="pub_live"></script>');
    expect(html).not.toContain('navigator.sendBeacon');
    expect(next).toContain("from '@happier-dev/analytics'");
    expect(next).toContain('analytics.pageview(pathname)');
    expect(node).toContain("from '@happier-dev/analytics'");
    expect(node).toContain('HAPPIER_TELEMETRY_TOKEN');
    expect(hostedHtml).toBe('<script defer src="https://api.happier.dev/v1/hosted/analytics/script.js" data-key="pub_live"></script>');
  });

  it.each([false, true])('counts Vite landing, push, replace and traversal under a base path (hosted: %s)', async (hosted) => {
    const { code } = buildProductEventsSnippet('vite', {
      origin: 'https://collector.example.test', publicKey: 'pub_test', serverTokenVariable: 'HAPPIER_TELEMETRY_TOKEN', hosted,
    });
    const dom = new JSDOM(code, { url: 'https://shop.example.test/store/', runScripts: 'outside-only' });
    const { window } = dom;
    const sent: { name: string; path: string }[] = [];
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(...JSON.parse(String(init?.body)).events);
      return new Response();
    });
    window.fetch = fetch;
    try {
      const script = window.document.querySelector('script');
      expect(script?.defer).toBe(true);
      const base = hosted ? '/v1/hosted/analytics' : '/v1/analytics';
      expect(script?.src).toBe(`https://collector.example.test${base}/script.js`);
      Object.defineProperty(window.document, 'currentScript', { value: script, configurable: true });
      window.eval(ANALYTICS_BROWSER_SCRIPT_JS);
      window.history.pushState(null, '', '/store/cart');
      window.history.replaceState(null, '', '/store/checkout');
      window.history.replaceState(null, '', '/store/checkout');
      const traversed = new Promise<void>(resolve => window.addEventListener('popstate', () => resolve(), { once: true }));
      window.history.back();
      await traversed;
      await (window as { happierAnalytics: AnalyticsClient }).happierAnalytics.flush();
      expect(sent.filter(event => event.name === '$pageview').map(event => event.path)).toEqual([
        '/store/', '/store/cart', '/store/checkout', '/store/',
      ]);
      expect(fetch).toHaveBeenCalledWith(`https://collector.example.test${base}/events?key=pub_test`, expect.anything());
    } finally {
      (window as { happierAnalytics?: AnalyticsClient }).happierAnalytics?.dispose();
      window.close();
    }
  });

  it('counts each person when a server runs the copied Node example for several people', async () => {
    const { code } = buildProductEventsSnippet('node', {
      origin: 'https://t.acme.dev', publicKey: 'pub_live', serverTokenVariable: 'HAPPIER_TELEMETRY_TOKEN',
    });
    const example = code.replace(/^import .*$/mu, '');
    const sent: { name: string; actorId?: string; properties?: Record<string, unknown> }[] = [];
    let client: AnalyticsClient | undefined;
    const handleSignup = new Function('createAnalyticsClient', 'process', 'user', example);
    for (const id of ['person-a', 'person-b']) {
      handleSignup((options: AnalyticsClientOptions) => (client = createAnalyticsClient({
        ...options,
        fetch: async (_url, init) => {
          sent.push(...JSON.parse(String(init?.body)).events);
          return new Response();
        },
      })), { env: {} }, { id, plan: 'pro' });
      await client?.flush();
      client?.dispose();
    }
    expect(sent.map(({ actorId }) => actorId)).toEqual(['person-a', 'person-b']);
    expect(sent.every(({ properties }) => properties?.actorId === undefined)).toBe(true);
  });

  it('lets React Native apps copy an events-only example from setup', async () => {
    const { ProductEventsSnippet } = await import('./productAnalytics/ProductEventsSnippet');
    const endpoint = { origin: 'https://t.acme.dev', publicKey: 'pub_live', serverTokenVariable: 'HAPPIER_TELEMETRY_TOKEN' };
    const screen = await renderScreen(<ProductEventsSnippet endpoint={endpoint} testID="product-events" />);
    try {
      await screen.pressByTestIdAsync('product-events.kind:react-native');
      const { code } = screen.findByType(CodeBlockView).props;
      expect(code).toContain("from '@happier-dev/analytics'");
      expect(code).toContain('https://t.acme.dev/v1/analytics/events');
      expect(code).toContain('pub_live');
      expect(code).not.toContain(endpoint.serverTokenVariable);
    } finally {
      await screen.unmount();
    }
  });

  it('lets Hosted Analytics copy a Node example with its events-only key', async () => {
    const { ProductEventsSnippet } = await import('./productAnalytics/ProductEventsSnippet');
    const endpoint = {
      origin: 'https://api.happier.dev', publicKey: 'pub_hosted', serverTokenVariable: 'HAPPIER_TELEMETRY_TOKEN', hosted: true,
    };
    const screen = await renderScreen(<ProductEventsSnippet endpoint={endpoint} testID="product-events" />);
    try {
      await screen.pressByTestIdAsync('product-events.kind:node');
      const { code } = screen.findByType(CodeBlockView).props;
      expect(code).toContain('https://api.happier.dev/v1/hosted/analytics/events');
      expect(code).toContain('pub_hosted');
      expect(code).not.toContain(endpoint.serverTokenVariable);
    } finally {
      await screen.unmount();
    }
  });
});

it.each([['tests', true], ['flags', true], ['events', true], ['product', false], ['errors', false]] as const)('tells its page whether %s read through the chosen Machine', async (lens, unread) => {
  const publish = vi.fn();
  const screen = await renderScreen(<PluginPageMachineUnreadContext.Provider value={publish}>
    <DeploymentInsights lifetime={null} placement="page" subPath={`environment/source/env-1/${lens}`} columnVisible open={vi.fn()} />
  </PluginPageMachineUnreadContext.Provider>);
  expect(publish.mock.calls).toEqual(unread ? [[true]] : []);
  await screen.unmount();
  expect(publish.mock.lastCall).toEqual(unread ? [false] : undefined);
});
