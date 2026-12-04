import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1, type DeploymentReadTransportV1 } from '@happier-dev/deployments';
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
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { DeploymentStepStrip } from './DeploymentStepStrip';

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

type DomainListItem = NonNullable<
  Awaited<ReturnType<NonNullable<DeploymentReadTransportV1['listDomains']>>> extends infer R
    ? R extends { ok: true; value: { items: readonly (infer T)[] } } ? T : never
    : never
>;

function mount(
  input: Readonly<{
    history: () => readonly ReturnType<
      typeof createDeploymentReceiptHeaderV1
    >[];
    receipt: ReturnType<typeof createDeploymentReceiptDetailV1>
      | ((deploymentId: string) => ReturnType<typeof createDeploymentReceiptDetailV1>);
    phases: Phase[];
    builder: Readonly<{ name: string; machine: boolean }>;
    detail?: ReturnType<typeof createDeploymentEnvironmentDetailV1>;
    domains?: readonly DomainListItem[];
    platformTitle?: string | null;
    earlier?: Readonly<{ id: string | null | undefined; onRead: (id: string | null) => void }>;
    runCaption?: React.ComponentProps<typeof DeploymentFirstDeployCardView>['runCaption'];
    onAddAddress?: () => void;
    onCheckDomain?: (domainId: string) => void;
  }>,
) {
  const detail = input.detail ?? createDeploymentEnvironmentDetailV1();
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
      listDomains: async () => ({
        ok: true,
        value: { items: [...(input.domains ?? [])], nextCursor: null },
      }),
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
        platformTitle={input.platformTitle === undefined ? 'Vercel' : input.platformTitle}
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
        {...(input.onAddAddress ? { onAddAddress: input.onAddAddress } : {})}
        {...(input.onCheckDomain ? { onCheckDomain: input.onCheckDomain } : {})}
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

  it('cancelled first deploy renders dimmed step strip and cancelled runCaption inside the card (f-e3)', async () => {
    const baseDetail = createDeploymentEnvironmentDetailV1();
    const detail = {
      ...baseDetail,
      targetLinks: baseDetail.targetLinks.map(link => ({
        ...link,
        targetLink: { ...link.targetLink, activeDeploymentId: null },
      })),
    };
    const header = {
      ...createDeploymentReceiptHeaderV1({
        id: 'cancelled-first',
        state: 'cancelled',
        contentArtifactId: 'cancelled-content',
      }),
      steps: [
        { id: 'clone', label: 'Clone', state: 'succeeded' as const, durationMs: 4_000 },
        { id: 'build', label: 'Build', state: 'cancelled' as const, durationMs: 58_000 },
        { id: 'deploy', label: 'Deploy', state: 'pending' as const },
      ],
    };
    const receipt = createDeploymentReceiptDetailV1();
    const phases: Phase[] = [];
    const { controller, element } = mount({
      detail,
      history: () => [header],
      receipt,
      phases,
      builder: { name: 'vps-ams', machine: true },
      platformTitle: null,
    });
    const screen = await renderScreen(element);
    try {
      await act(async () => {
        await vi.waitFor(
          () => expect(screen.findByTestId('project-deployments.environment.run.steps')).not.toBeNull(),
          { timeout: 10_000 },
        );
      });
      expect(screen.findByTestId('newApp.deploy.live.cancelled')).not.toBeNull();
      const strip = screen.findAllByType(DeploymentStepStrip).find(
        node => node.props.testID === 'project-deployments.environment.run.steps',
      );
      expect(strip?.props.dimmed).toBe(true);
      expect(screen.findByTestId('project-deployments.environment.run.caption')).not.toBeNull();
      expect(screen.getTextContent()).toContain('Nothing changed.');
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('machine offline mid-run shows the offline runCaption (f-e6)', async () => {
    const baseDetail = createDeploymentEnvironmentDetailV1();
    const hostMachineId = baseDetail.targetLinks[0]!.targetLink.machines[0]!;
    await publishMachineInventoryForTest(scope, [
      createMachineFixture({ id: hostMachineId, active: false, activeAt: 1 }),
    ]);
    const header = createDeploymentReceiptHeaderV1({
      id: 'running-offline',
      state: 'running',
      contentArtifactId: 'running-offline-content',
    });
    const receipt = createDeploymentReceiptDetailV1();
    const phases: Phase[] = [];
    const { controller, element } = mount({
      detail: baseDetail,
      history: () => [header],
      receipt,
      phases,
      builder: { name: 'vps-ams', machine: true },
      platformTitle: null,
    });
    const screen = await renderScreen(element);
    try {
      await act(async () => {
        await vi.waitFor(
          () => expect(screen.findByTestId('project-deployments.environment.run.caption')).not.toBeNull(),
          { timeout: 10_000 },
        );
      });
      expect(screen.getTextContent()).toContain('isn’t answering');
    } finally {
      await screen.unmount();
      controller.retire();
      await publishMachineInventoryForTest(scope, []);
    }
  });

  it('provider-side build after push shows the provider build runCaption (f-e7)', async () => {
    const header = createDeploymentReceiptHeaderV1({
      id: 'running-provider',
      state: 'running',
      contentArtifactId: 'running-provider-content',
    });
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({
      deployment: { ...base.deployment, ...header, contentArtifactId: 'running-provider-content' },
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
      builder: { name: 'Vercel', machine: false },
      platformTitle: 'Vercel',
    });
    const screen = await renderScreen(element);
    try {
      await act(async () => {
        await vi.waitFor(
          () => expect(screen.findByTestId('project-deployments.environment.run.caption')).not.toBeNull(),
          { timeout: 10_000 },
        );
      });
      expect(screen.getTextContent()).toContain('Pushed to Vercel');
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('live machine with no address shows no-address placeholder and Add an address action (f-e15)', async () => {
    const baseDetail = createDeploymentEnvironmentDetailV1();
    const activeId = baseDetail.targetLinks[0]!.targetLink.activeDeploymentId!;
    const header = createDeploymentReceiptHeaderV1({
      id: activeId,
      state: 'succeeded',
      contentArtifactId: 'live-machine-content',
    });
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({
      deployment: { ...base.deployment, ...header, contentArtifactId: 'live-machine-content' },
      content: {
        ...base.content,
        platform: undefined,
      },
    });
    const addAddress = vi.fn();
    const phases: Phase[] = [];
    const { controller, element } = mount({
      detail: baseDetail,
      history: () => [header],
      receipt,
      domains: [],
      phases,
      builder: { name: 'vps-ams', machine: true },
      platformTitle: null,
      onAddAddress: addAddress,
    });
    const screen = await renderScreen(element);
    try {
      await act(async () => {
        await vi.waitFor(
          () => expect(screen.findByTestId('newApp.deploy.live.addAddress')).not.toBeNull(),
          { timeout: 10_000 },
        );
      });
      expect(screen.getTextContent()).toContain('No address yet');
      expect(screen.getTextContent()).toContain('vps-ams');
      await screen.pressByTestIdAsync('newApp.deploy.live.addAddress');
      expect(addAddress).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('live deploy with custom address DNS pending shows second URL box, CNAME hint and Check again (f-e16)', async () => {
    const baseDetail = createDeploymentEnvironmentDetailV1();
    const linkId = baseDetail.environment.runtimeTargetLinkId!;
    const activeId = baseDetail.targetLinks[0]!.targetLink.activeDeploymentId!;
    const header = createDeploymentReceiptHeaderV1({
      id: activeId,
      state: 'succeeded',
      contentArtifactId: 'live-dns-content',
    });
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({
      deployment: { ...base.deployment, ...header, targetLinkId: linkId, contentArtifactId: 'live-dns-content' },
      content: {
        sourceIntent,
        sourceMethod: 'upload',
        machines: [],
        images: [],
        machineResults: [],
        steps: [],
        platform: {
          ...platform(),
          observation: {
            v: 1,
            state: 'succeeded',
            observedAtMs: 1,
            providerDeploymentId: 'native-deployment',
            urls: ['https://storefront-fathom.vercel.app'],
          },
        },
      },
    });
    const pendingDomain: DomainListItem = {
      domain: {
        v: 1,
        id: 'domain-custom',
        environmentId: baseDetail.environment.id,
        targetLinkId: linkId,
        revision: 1,
        state: 'pending',
        contentArtifactId: 'content-custom-domain',
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
        createdByAccountId: scope.accountId,
        createdAtMs: 1,
        updatedAtMs: 1,
        dnsHealth: {
          status: 'down',
          cause: {
            kind: 'dns',
            reason: 'dns_missing',
            observerMachineId: 'machine-a',
            vantage: 'sameMachine',
          },
          evidence: {
            v: 1,
            items: [{
              source: { kind: 'alert', label: 'DNS' },
              author: { kind: 'process' },
              text: 'DNS finite observation',
            }],
          },
        },
      },
      title: 'shop.fathom.dev',
      content: {
        hostname: 'shop.fathom.dev',
        target: { kind: 'provider' },
      },
    } as unknown as DomainListItem;
    const checkDomain = vi.fn();
    const phases: Phase[] = [];
    const { controller, element } = mount({
      detail: baseDetail,
      history: () => [header],
      receipt,
      domains: [pendingDomain],
      phases,
      builder: { name: 'Vercel', machine: false },
      platformTitle: 'Vercel',
      onCheckDomain: checkDomain,
    });
    const screen = await renderScreen(element);
    try {
      await act(async () => {
        await vi.waitFor(
          () => expect(screen.findByTestId('project-deployments.environment.pendingAddress')).not.toBeNull(),
          { timeout: 10_000 },
        );
      });
      const text = screen.getTextContent();
      expect(text).toContain('storefront-fathom.vercel.app');
      expect(text).toContain('shop.fathom.dev');
      expect(text).toContain('CNAME');
      expect(screen.findByTestId('newApp.deploy.live.checkAgain')).not.toBeNull();
      await screen.pressByTestIdAsync('newApp.deploy.live.checkAgain');
      expect(checkDomain).toHaveBeenCalledWith('domain-custom');
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('starting / health warming shows spinner and answers soon in the URL box (f-e17)', async () => {
    const baseDetail = createDeploymentEnvironmentDetailV1();
    const linkId = baseDetail.environment.runtimeTargetLinkId!;
    const activeId = baseDetail.targetLinks[0]!.targetLink.activeDeploymentId!;
    const detail = {
      ...baseDetail,
      healthAggregate: {
        v: 1 as const,
        environmentId: baseDetail.environment.id,
        targetLinkId: linkId,
        protection: baseDetail.environment.protection,
        status: 'unknown' as const,
        n: 1,
        down: 0,
        degraded: 0,
        unknown: 1,
        members: [],
        affectedMachineIds: [],
        edgeUnreachable: false,
        authoritativeRecovery: false,
      },
    };
    const header = createDeploymentReceiptHeaderV1({
      id: activeId,
      state: 'succeeded',
      contentArtifactId: 'live-warming-content',
    });
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({
      deployment: { ...base.deployment, ...header, targetLinkId: linkId, contentArtifactId: 'live-warming-content' },
      content: {
        sourceIntent,
        sourceMethod: 'upload',
        machines: [],
        images: [],
        machineResults: [],
        steps: [],
        platform: {
          ...platform(),
          observation: {
            v: 1,
            state: 'succeeded',
            observedAtMs: 1,
            providerDeploymentId: 'native-deployment',
            urls: ['https://app.fathom.dev'],
          },
        },
      },
    });
    const phases: Phase[] = [];
    const { controller, element } = mount({
      detail,
      history: () => [header],
      receipt,
      phases,
      builder: { name: 'vps-ams', machine: true },
      platformTitle: null,
    });
    const screen = await renderScreen(element);
    try {
      await act(async () => {
        await vi.waitFor(
          () => expect(screen.findByTestId('newApp.deploy.live.warmingSpinner')).not.toBeNull(),
          { timeout: 10_000 },
        );
      });
      expect(screen.getTextContent()).toContain('app.fathom.dev');
      expect(screen.findByTestId('project-deployments.environment.live.statusNote')).not.toBeNull();
      expect(screen.getTextContent()).toContain('answers soon');
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });
});
