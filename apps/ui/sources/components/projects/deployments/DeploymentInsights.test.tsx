import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const collectionState = vi.hoisted(() => ({
  items: [] as Array<{
    title: string;
    projectSourceName: string | null;
    environment: {
      id: string;
      projectSourceId: string;
      telemetryMachineId: string | null;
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

vi.mock('@/components/ui/empty/EmptyState', () => ({
  EmptyState: (props: Record<string, unknown>) =>
    React.createElement('EmptyState', props),
}));

vi.mock('./useDeploymentProject', () => ({
  useDeploymentAccountController: () => ({}),
  useDeploymentProject: () => ({ controller: {} }),
}));

vi.mock('./useDeploymentReads', () => ({
  projectDeploymentEnvironmentTabResult: (_snap: unknown, items: unknown[]) => ({ status: collectionState.status, items }),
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

  it('auto-opens the first telemetry-enabled environment when the index mounts on desktop', async () => {
    collectionState.status = 'ready';
    collectionState.items = [{
      title: 'Production',
      projectSourceName: 'Acme Web',
      environment: {
        id: 'env-prod',
        projectSourceId: 'proj-acme',
        telemetryMachineId: 'machine-1',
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

  it('builds non-blocking, crash-proof browser and Node analytics snippets', () => {
    const endpoint = { origin: 'https://t.acme.dev', publicKey: 'pub_live', serverTokenVariable: 'HAPPIER_TELEMETRY_TOKEN' };
    const html = buildProductEventsSnippet('html', endpoint).code;
    const node = buildProductEventsSnippet('node', endpoint).code;
    expect(html).toContain('try { navigator.sendBeacon?.(');
    expect(html).toContain('catch {}');
    expect(node).toContain('void fetch(');
    expect(node).toContain('AbortSignal.timeout(3000)');
    expect(node).toContain('.catch(() => {})');
  });

  it('lets React Native apps copy an events-only example from setup', async () => {
    const { ProductEventsSnippet } = await import('./productAnalytics/ProductEventsSnippet');
    const endpoint = { origin: 'https://t.acme.dev', publicKey: 'pub_live', serverTokenVariable: 'HAPPIER_TELEMETRY_TOKEN' };
    const screen = await renderScreen(<ProductEventsSnippet endpoint={endpoint} testID="product-events" />);
    try {
      await screen.pressByTestIdAsync('product-events.kind:react-native');
      const { code } = screen.findByType(CodeBlockView).props;
      expect(code).toContain('https://t.acme.dev/v1/analytics/events');
      expect(code).toContain('Bearer pub_live');
      expect(code).not.toContain(endpoint.serverTokenVariable);
    } finally {
      await screen.unmount();
    }
  });
});
