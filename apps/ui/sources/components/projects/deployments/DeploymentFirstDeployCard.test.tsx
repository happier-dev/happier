import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import {
  createDeploymentEnvironmentDetailV1,
  createDeploymentReceiptDetailV1,
} from '@happier-dev/deployments/testing/v1';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/deployment-protocol/testing/v1';
import {
  act,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const router = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => router.module);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);

afterEach(standardCleanup);

const { DeploymentFirstDeployCardView } =
  await import('./DeploymentFirstDeployCard');
type Phase = import('./DeploymentFirstDeployCard').DeploymentFirstDeployPhase;

const scope = {
  serverId: 'home',
  accountId: 'account-owner',
  projectSourceId: 'source-app',
};
const SHOWN = { mounted: true, visible: true, focused: true };
const sourceIntent = {
  kind: 'repository' as const,
  projectSourceId: 'source-app',
  sourceRevision: 1,
  sha: 'a'.repeat(40),
};
const platform = (
  uploadProvenance?: Readonly<{
    sourceManifestFingerprint: string;
    build: { location: 'provider' };
  }>,
) => ({
  targetLinkRevision: 1,
  credentialPrincipal: {
    kind: 'account' as const,
    accountId: 'owner',
    purpose: {
      consumer: { pluginId: 'acme.platform', localId: 'inspect' },
      purpose: 'deploy',
    },
    target: {
      kind: 'account' as const,
      account: {
        service: { pluginId: 'acme.platform', localId: 'account' },
        accountId: 'profile',
      },
    },
  },
  providerIdentity: {
    providerAccountId: 'account',
    providerResourceId: 'project',
    providerEnvironment: 'production',
  },
  providerEnvironment: {
    kind: 'native' as const,
    selection: { kind: 'production' },
  },
  observation: {
    v: 1 as const,
    state: 'running' as const,
    observedAtMs: 1,
    providerDeploymentId: 'native-deployment',
    ...(uploadProvenance ? { uploadProvenance } : {}),
  },
});

function mount(
  input: Readonly<{
    history: () => readonly ReturnType<
      typeof createDeploymentReceiptHeaderV1
    >[];
    receipt: ReturnType<typeof createDeploymentReceiptDetailV1>
      | ((deploymentId: string) => ReturnType<typeof createDeploymentReceiptDetailV1>);
    phases: Phase[];
    builder: Readonly<{ name: string; machine: boolean }>;
    earlier?: Readonly<{ id: string | null | undefined; onRead: (id: string | null) => void }>;
    runCaption?: React.ComponentProps<typeof DeploymentFirstDeployCardView>['runCaption'];
  }>,
) {
  const detail = createDeploymentEnvironmentDetailV1();
  const controller = createDeploymentReadControllerV1({
    scope,
    transport: {
      listEnvironments: async () => ({
        ok: true,
        value: { items: [], nextCursor: null },
      }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({
        ok: true,
        value: { ok: true, items: [...input.history()], nextCursor: null },
      }),
      readReceipt: async (_scope, _environmentId, deploymentId) => ({ ok: true,
        value: typeof input.receipt === 'function' ? input.receipt(deploymentId) : input.receipt }),
    },
  });
  return {
    controller,
    detail,
    element: (
      <DeploymentFirstDeployCardView
        serverId={scope.serverId}
        environmentId={detail.environment.id}
        accountId={scope.accountId}
        phone={false}
        platformTitle="Vercel"
        controller={controller}
        demand={SHOWN}
        readLogs={null}
        subject={{
          appName: 'storefront',
          builder: input.builder,
          what: 'main',
          environmentTitle: 'Production',
        }}
        onOpenEnvironment={() => {}}
        {...(input.earlier ? { earlier: input.earlier } : {})}
        {...(input.runCaption ? { runCaption: input.runCaption } : {})}
        onPhase={(phase) => {
          input.phases.push(phase);
        }}
      />
    ),
  };
}

describe('Deploy an app hand-off card (R10)', () => {
  it('says the builder the running receipt recorded: Vercel builds a Vercel upload, not the Machine it was sent from (D2)', async () => {
    const header = createDeploymentReceiptHeaderV1({
      id: 'upload',
      state: 'running',
      contentArtifactId: 'upload-content',
    });
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({
      deployment: {
        ...base.deployment,
        ...header,
        contentArtifactId: 'upload-content',
      },
      content: {
        sourceIntent,
        sourceMethod: 'upload',
        machines: [],
        images: [],
        machineResults: [],
        steps: [],
        platform: platform({
          sourceManifestFingerprint: 'source',
          build: { location: 'provider' },
        }),
      },
    });
    const phases: Phase[] = [];
    const { controller, element } = mount({
      history: () => [header],
      receipt,
      phases,
      builder: { name: 'NLDW6-3-11-20', machine: false },
    });
    const screen = await renderScreen(element);
    try {
      await act(async () => {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Vercel builds main'), { timeout: 10_000 });
      });
      expect(screen.getTextContent()).not.toContain('NLDW6-3-11-20 builds');
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('before its own upload records where it builds, a redeploy says where the serving upload was built (D2)', async () => {
    const header = createDeploymentReceiptHeaderV1({ id: 'upload', state: 'running', contentArtifactId: 'upload-content' });
    const base = createDeploymentReceiptDetailV1();
    const content = { sourceIntent, sourceMethod: 'upload' as const, machines: [], images: [], machineResults: [], steps: [] };
    const running = createDeploymentReceiptDetailV1({ deployment: { ...base.deployment, ...header, contentArtifactId: 'upload-content' },
      content: { ...content, platform: platform() } });
    const serving = createDeploymentReceiptDetailV1({ content: { ...content,
      platform: platform({ sourceManifestFingerprint: 'source', build: { location: 'provider' } }) } });
    const phases: Phase[] = [];
    const { controller, element } = mount({ history: () => [header],
      receipt: id => (id === header.id ? running : serving), phases, builder: { name: 'NLDW6-3-11-20', machine: false } });
    const screen = await renderScreen(element);
    try {
      await act(async () => {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Vercel builds main'), { timeout: 10_000 });
      });
      expect(screen.getTextContent()).not.toContain('NLDW6-3-11-20 builds');
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('a redeploy holds its queued card: the previous settled deploy is never reported as this one (D3)', async () => {
    const previous = createDeploymentReceiptHeaderV1({
      id: 'previous',
      state: 'succeeded',
      contentArtifactId: 'previous-content',
    });
    const next = createDeploymentReceiptHeaderV1({
      id: 'redeploy',
      state: 'queued',
      contentArtifactId: null,
    });
    let admitted = false;
    let earlierId: string | null | undefined;
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({
      deployment: {
        ...base.deployment,
        ...previous,
        contentArtifactId: 'previous-content',
      },
    });
    const phases: Phase[] = [];
    const { controller, element } = mount({
      history: () => (admitted ? [next, previous] : [previous]),
      receipt,
      phases,
      builder: { name: 'Vercel', machine: false },
      // The host holds the first settled answer, as the Draft does across the card's remounts.
      earlier: { get id() { return earlierId; }, onRead: (id: string | null) => { earlierId = id; } },
    });
    const screen = await renderScreen(element);
    try {
      // The card reads History, holding its queued place: the earlier deploy is never this one's outcome.
      await act(async () => {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('storefront'), { timeout: 10_000 });
      });
      await act(async () => {
        await controller.refreshDemanded();
      });
      expect(phases).toEqual([]);
      admitted = true;
      await act(async () => {
        await controller.refreshDemanded();
      });
      await act(async () => {
        await vi.waitFor(() => expect(phases).toEqual(['deploying']), { timeout: 10_000 });
      });
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('renders the .cap4 runCaption band inside the run card (f-e6/f-e7/f-e8 AO seam)', async () => {
    const header = createDeploymentReceiptHeaderV1({
      id: 'running-cap',
      state: 'running',
      contentArtifactId: 'running-cap-content',
    });
    const receipt = createDeploymentReceiptDetailV1();
    const phases: Phase[] = [];
    const { controller, element } = mount({
      history: () => [header],
      receipt,
      phases,
      builder: { name: 'Vercel', machine: false },
      runCaption: {
        text: 'Deploying from Happier Cloud. Your devices can be off.',
      },
    });
    const screen = await renderScreen(element);
    try {
      await act(async () => {
        await vi.waitFor(
          () => expect(screen.findByTestId('project-deployments.environment.run.caption')).not.toBeNull(),
          { timeout: 10_000 },
        );
      });
      expect(screen.getTextContent()).toContain('Deploying from Happier Cloud. Your devices can be off.');
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });
});
