import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';

const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({}),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
  ),
);

const appListState = vi.hoisted(() => ({
  current: null as null | {
    items: Array<{ kind: 'app'; sourceId: string; itemId: string; title: string; description?: string }>;
    loading: boolean;
    hasValue: boolean;
    error: string | null;
    status: 'ok' | 'failed';
    sourceFailures: Array<unknown>;
    pages: Array<unknown>;
    refresh: () => void;
  },
}));

vi.mock('@/components/store/catalog/storeRegistryLists', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/store/catalog/storeRegistryLists')>();
  return {
    ...actual,
    useAppList: (...args: Parameters<typeof actual.useAppList>) =>
      appListState.current ?? actual.useAppList(...args),
  };
});

afterEach(() => {
  appListState.current = null;
  standardCleanup();
});

const { createPlainPromptLibraryCatalogHomeFixture } =
  await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
const { waitForHomeGovernance } =
  await import('@/dev/testkit/harness/homeGovernanceHarness');
const { t } = await import('@/text');
const { NewAppScreen } = await import('./NewAppScreen');
const { newAppDialogPresentation } = await import('./newAppPresentation');

describe('NewAppScreen & NewAppDialog P60-R7 design-review fixes (D2, D3, D4)', () => {
  it('pre-selects a Source-less Project checkout in Your code and carries it into folder deploy (D2)', async () => {
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(
      'https://new-app-checkout-d2.test',
      { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } },
      'updated',
      {
        handleRequest: async (path) =>
          path.startsWith('/v1/projects/sources')
            ? Response.json({ ok: true, sources: [] })
            : null,
      },
    );
    try {
      const screen = await renderScreen(
        <NewAppScreen
          onClose={() => {}}
          projectSourceServerId={fixture.home.id}
          projectCheckout={{
            serverId: fixture.home.id,
            machineId: 'machine-1',
            path: '/srv/rye-orders',
            projectName: 'rye-orders',
          }}
        />,
      );

      await waitForHomeGovernance(() =>
        expect(screen.findByTestId('newApp.code.checkout')).toBeTruthy(),
      );
      expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(false);

      await screen.pressByTestIdAsync('newApp.continue');
      await waitForHomeGovernance(() =>
        expect(screen.findByTestId('newApp.deploy')).toBeTruthy(),
      );
      const { DeploymentEnvironmentDraft } = await import('@/components/projects/deployments/DeploymentEnvironmentDraft');
      await waitForHomeGovernance(() => {
        const draft = screen.findAllByType(DeploymentEnvironmentDraft)[0];
        expect(draft?.props.initialMachineId).toBe('machine-1');
        expect(draft?.props.initialFolder).toEqual({ machineId: 'machine-1', path: '/srv/rye-orders' });
      });
      await screen.unmount();
    } finally {
      await standardCleanup();
      await fixture.dispose();
    }
  });

  it('reserves catalog rows with SkeletonRows while loading and omits From the catalog when settled empty (D3)', async () => {
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(
      'https://new-app-catalog-d3.test',
      { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } },
      'updated',
      { handleRequest: async () => null },
    );
    try {
      // Loading state: reserves 2 rows with SkeletonRows.
      appListState.current = {
        items: [],
        loading: true,
        hasValue: false,
        error: null,
        status: 'ok',
        sourceFailures: [],
        pages: [],
        refresh: () => {},
      };
      const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
      await waitForHomeGovernance(() =>
        expect(screen.findByTestId('newApp.catalog')).toBeTruthy(),
      );
      expect(screen.findByTestId('newApp.catalog.loading')).toBeTruthy();

      // Settled empty state: omits the entire From the catalog group.
      appListState.current = {
        items: [],
        loading: false,
        hasValue: true,
        error: null,
        status: 'ok',
        sourceFailures: [],
        pages: [],
        refresh: () => {},
      };
      await act(async () => {
        await screen.update(<NewAppScreen onClose={() => {}} />);
      });
      expect(screen.findByTestId('newApp.catalog')).toBeNull();
      await screen.unmount();
    } finally {
      await standardCleanup();
      await fixture.dispose();
    }
  });

  it('holds the start step question head and step dots in newAppDialogPresentation from first paint (D4)', () => {
    const presentation = newAppDialogPresentation();
    expect(presentation.chrome.header).toBe('question');
    expect(presentation.chrome.title).toBe(t('newApp.startTitle'));
    expect(presentation.chrome.subtitle).toBe(t('newApp.startDescription'));
    const headerTop = (presentation.chrome as { headerTop?: React.ReactElement<{ kind?: string; stepCount?: number }> }).headerTop;
    expect(headerTop?.props.kind).toBe('flow');
    expect(headerTop?.props.stepCount).toBe(3);
  });
});
