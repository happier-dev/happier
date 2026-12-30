import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1, type DeploymentReadTransportV1 } from '@happier-dev/deployments';
import {
  createDeploymentEnvironmentDetailV1,
  createDeploymentReceiptDetailV1,
} from '@happier-dev/deployments/testing/v1';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import type { DeploymentPlatformProvenanceV1 } from '@happier-dev/protocol/deployments/deploymentReceiptContentV1';
import { DeploymentActionOutputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentDomainContentV1Schema, DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { t } from '@/text';
import {
  act,
  createDeferred,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { DeploymentStepStrip } from './DeploymentStepStrip';
import type { createDeploymentActions } from './deploymentActions';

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

const { DeploymentFirstDeployCardView, deploymentFirstDeployFooter } =
  await import('./DeploymentFirstDeployCard');
type Phase = import('./DeploymentFirstDeployCard').DeploymentFirstDeployPhase;
type Head = import('./DeploymentFirstDeployCard').DeploymentFirstDeployFramedHead;
type CardProps = React.ComponentProps<typeof DeploymentFirstDeployCardView>;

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
): DeploymentPlatformProvenanceV1 => ({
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
    history?: () => readonly ReturnType<
      typeof createDeploymentReceiptHeaderV1
    >[];
    listHistory?: DeploymentReadTransportV1['listHistory'];
    readReceipt?: DeploymentReadTransportV1['readReceipt'];
    receipt: ReturnType<typeof createDeploymentReceiptDetailV1>
      | ((deploymentId: string) => ReturnType<typeof createDeploymentReceiptDetailV1>);
    phases: Phase[];
    builder: Readonly<{ name: string; machine: boolean }>;
    detail?: ReturnType<typeof createDeploymentEnvironmentDetailV1>;
    domains?: readonly DomainListItem[];
    platformTitle?: string | null;
    deploymentId?: string;
    earlier?: Readonly<{ id: string | null | undefined; onRead: (id: string | null) => void }>;
    runCaption?: React.ComponentProps<typeof DeploymentFirstDeployCardView>['runCaption'];
    onAddAddress?: () => void;
    verifyDomain?: ReturnType<typeof createDeploymentActions>['verifyDomain'];
    readDomains?: () => readonly DomainListItem[];
    /** Hosted by the Deploy an app sheet, which says the heads it hears and carries the Cancel in its footer. */
    sheet?: Readonly<{ heads: (Head | null)[]; cancel: CardProps['cancel']; answering?: boolean; answerLost?: boolean }>;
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
      listHistory: input.listHistory ?? (async () => ({
        ok: true,
        value: { ok: true, items: [...(input.history?.() ?? [])], nextCursor: null },
      })),
      readReceipt: input.readReceipt ?? (async (_scope, _environmentId, deploymentId) => ({ ok: true,
        value: typeof input.receipt === 'function' ? input.receipt(deploymentId) : input.receipt })),
      listDomains: async () => ({
        ok: true,
        value: { items: [...(input.readDomains?.() ?? input.domains ?? [])], nextCursor: null },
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
        {...(input.deploymentId ? { deploymentId: input.deploymentId } : {})}
        {...(input.earlier ? { earlier: input.earlier } : {})}
        {...(input.runCaption ? { runCaption: input.runCaption } : {})}
        {...(input.onAddAddress ? { onAddAddress: input.onAddAddress } : {})}
        {...(input.verifyDomain ? { verifyDomain: input.verifyDomain } : {})}
        onPhase={(phase) => {
          input.phases.push(phase);
        }}
        {...(input.sheet ? { framedInModal: true, answering: input.sheet.answering, answerLost: input.sheet.answerLost, cancel: input.sheet.cancel,
          onFramedHead: (head: Head | null) => { input.sheet!.heads.push(head); } } : {})}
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

  it('waits for a distinct successful redeploy when History recovers with only the old success', async () => {
    const previous = createDeploymentReceiptHeaderV1({ id: 'previous', state: 'succeeded' });
    const next = createDeploymentReceiptHeaderV1({ id: 'redeploy', state: 'succeeded' });
    let items: readonly typeof previous[] | null = null;
    let earlierId: string | null | undefined;
    const phases: Phase[] = [];
    const heads: (Head | null)[] = [];
    const { controller, element } = mount({
      listHistory: async () => items === null
        ? { ok: false, failure: { code: 'deployment_read_failed', retryable: true } }
        : { ok: true, value: { ok: true, items, nextCursor: null } },
      receipt: createDeploymentReceiptDetailV1(),
      phases,
      builder: { name: 'Vercel', machine: false },
      earlier: { get id() { return earlierId; }, onRead: id => { earlierId = id; } },
      sheet: { answering: true, heads, cancel: null },
    });
    const screen = await renderScreen(element);
    try {
      await act(async () => { await controller.refreshDemanded(); });
      items = [previous];
      await act(async () => { await controller.refreshDemanded(); });
      expect(phases).toEqual([]);
      expect(heads.at(-1)?.cancel).toMatchObject({ disabled: true });

      items = [next, previous];
      await act(async () => { await controller.refreshDemanded(); });
      expect(phases).toEqual(['live']);
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it.each([
    { code: 'deployment_read_failed', retryable: true, state: 'error' },
    { code: 'deployment_access_denied', retryable: false, state: 'denied' },
  ] as const)('shows $code when neither read can find the accepted deploy', async ({ code, retryable, state }) => {
    const previous = createDeploymentReceiptHeaderV1({ id: 'previous', state: 'succeeded' });
    const base = createDeploymentReceiptDetailV1();
    const accepted = createDeploymentReceiptDetailV1({
      deployment: { ...base.deployment, id: 'accepted', state: 'failed' },
    });
    let historyAvailable = false;
    let receiptAvailable = false;
    const phases: Phase[] = [];
    const heads: (Head | null)[] = [];
    const { controller, element } = mount({
      listHistory: async () => historyAvailable
        ? { ok: true, value: { ok: true, items: [previous], nextCursor: null } }
        : { ok: false, failure: { code, retryable } },
      readReceipt: async (_scope, _environmentId, deploymentId) => deploymentId !== accepted.deployment.id
        ? { ok: true, value: base }
        : receiptAvailable ? { ok: true, value: accepted } : { ok: false, failure: { code, retryable } },
      receipt: base,
      phases,
      builder: { name: 'Vercel', machine: false },
      deploymentId: accepted.deployment.id,
      sheet: { heads, cancel: null },
    });
    const screen = await renderScreen(element);
    try {
      await act(async () => { await controller.refreshDemanded(); });
      expect(screen.findHostByTestId(`newApp.deploy.live.read.${state}`)).not.toBeNull();
      expect(heads.at(-1)?.cancel ?? null).toBeNull();
      expect(phases).toEqual([]);

      const retry = screen.findHostByTestId('newApp.deploy.live.read.error.retry');
      if (!retryable) {
        expect(retry).toBeNull();
        return;
      }

      historyAvailable = true;
      await act(async () => { await retry!.props.onPress(); });
      await vi.waitFor(() => expect(screen.findHostByTestId('newApp.deploy.live.read.error')).toBeNull());
      expect(phases).toEqual([]);

      historyAvailable = false;
      await act(async () => { await controller.refreshDemanded(); });
      const retryAgain = screen.findHostByTestId('newApp.deploy.live.read.error.retry');
      expect(retryAgain).not.toBeNull();
      receiptAvailable = true;
      await act(async () => { await retryAgain!.props.onPress(); });
      await vi.waitFor(() => expect(phases).toEqual(['failed']));
      expect(screen.findHostByTestId('newApp.deploy.live.read.error')).toBeNull();
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('shows the admitted redeploy failure on the first read even if History has not caught up', async () => {
    const previous = createDeploymentReceiptHeaderV1({ id: 'previous', state: 'succeeded' });
    const base = createDeploymentReceiptDetailV1();
    const failure = createDeploymentReceiptDetailV1({
      deployment: { ...base.deployment, id: 'redeploy', state: 'failed' },
    });
    const phases: Phase[] = [];
    const { controller, element } = mount({
      history: () => [previous],
      receipt: id => id === failure.deployment.id ? failure : base,
      phases, builder: { name: 'Vercel', machine: false },
      deploymentId: failure.deployment.id, earlier: { id: undefined, onRead: () => {} },
    });
    const screen = await renderScreen(element);
    try {
      await act(async () => vi.waitFor(() => expect(phases.at(-1)).toBe('failed')));
      expect(phases).not.toContain('live');
    } finally { await screen.unmount(); controller.retire(); }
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

  it('says a Home deploys it until the platform reports its build, then what the platform does (f-e8, f-e7)', async () => {
    const homeCaption = t('newApp.deploy.liveHomeCaption', { home: t('common.homeProductName') });
    const baseDetail = createDeploymentEnvironmentDetailV1();
    const homeDetail = { ...baseDetail, environment: { ...baseDetail.environment, controllerMachineId: null } };
    const header = createDeploymentReceiptHeaderV1({ id: 'home-deploy', state: 'running', contentArtifactId: 'home-content' });
    const base = createDeploymentReceiptDetailV1();
    const content = { sourceIntent, sourceMethod: 'gitIntegration' as const,
      machines: [], images: [], machineResults: [], steps: [] };
    const observedPlatform = platform();
    const pendingPlatform = { ...observedPlatform, observation: { v: 1 as const, state: 'running' as const, observedAtMs: 1 } };
    let reported = false;
    const receipt = () => createDeploymentReceiptDetailV1({ deployment: { ...base.deployment, ...header,
      contentArtifactId: 'home-content', revision: reported ? header.revision + 1 : header.revision },
      content: { ...content, platform: reported ? observedPlatform : pendingPlatform } });
    const { controller, element } = mount({
      history: () => [reported ? { ...header, revision: header.revision + 1 } : header], receipt, phases: [], detail: homeDetail,
      builder: { name: 'Vercel', machine: false } });
    const caption = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
      screen.findByTestId('project-deployments.environment.run.caption') ? screen.getTextContent() : '';
    let screen = await renderScreen(element);
    try {
      await act(async () => { await vi.waitFor(() => expect(caption(screen)).toContain(homeCaption), { timeout: 10_000 }); });
      reported = true;
      await act(async () => { await controller.refreshDemanded(); });
      const providerCaption = t('projects.deployments.receipt.providerBuildCaption', { platform: 'Vercel', branch: 'main' });
      await act(async () => { await vi.waitFor(() => expect(caption(screen)).toContain(providerCaption), { timeout: 10_000 }); });
      expect(caption(screen)).not.toContain(homeCaption);
      // Reopened, it still says what the platform does.
      await screen.unmount();
      screen = await renderScreen(element);
      await act(async () => { await vi.waitFor(() => expect(caption(screen)).toContain(providerCaption), { timeout: 10_000 }); });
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
        targetLink: { ...link.targetLink, activeDeploymentId: undefined },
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
        { id: 'deploy', label: 'Deploy', state: 'succeeded' as const, durationMs: 0 },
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
      // Fix 10: steps after cancelled stay pending and numbered (not checked or timed).
      expect(strip?.props.steps[2]).toEqual({ id: 'deploy', label: 'Deploy', state: 'pending' });
      expect(screen.findByTestId('project-deployments.environment.run.caption')).not.toBeNull();
      const text = screen.getTextContent();
      expect(text).toContain('Nothing changed.');
      // R6-LIVE B: the Environment is what stays saved (UI-FIDELITY-R6-LIVE-1214-DESIGN).
      expect(text).toContain('Production is saved. Deploy it when you’re ready.');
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
      expect(screen.getTextContent()).toContain('isn’t answering. The deploy waits for it; what runs there keeps running.');
      expect(screen.findByTestId('newApp.deploy.live.offlineSince')).not.toBeNull();
      expect(screen.findByTestId('newApp.deploy.live.unconfirmed')).toBeNull();
    } finally {
      await screen.unmount();
      controller.retire();
      await publishMachineInventoryForTest(scope, []);
    }
  });

  it.each([
    { sourceMethod: 'gitIntegration' as const, caption: 'Pushed to Vercel. Vercel builds it on its side; each push to main deploys again.' },
    // An upload sends this version only: no push reaches the platform by itself.
    { sourceMethod: 'upload' as const, caption: 'Pushed to Vercel. Vercel builds it on its side.' },
  ])('provider-side build after push shows the provider build runCaption (f-e7) ($sourceMethod)', async ({ sourceMethod, caption }) => {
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
        sourceMethod,
        machines: [],
        images: [],
        machineResults: [],
        steps: [],
        platform: {
          ...platform({
            sourceManifestFingerprint: 'source',
            build: { location: 'provider' },
          }),
          observation: {
            v: 1,
            state: 'running',
            observedAtMs: 1,
            providerDeploymentId: 'native-deployment',
            urls: ['https://vercel.com/team/storefront/dpl_1'],
            uploadProvenance: {
              sourceManifestFingerprint: 'source',
              build: { location: 'provider' },
            },
          },
        },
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
      const text = screen.getTextContent();
      expect(text).toContain(caption);
      if (sourceMethod === 'upload') expect(text).not.toContain('deploys again');
      expect(text).toContain('Open on Vercel');
      expect(screen.findByTestId('newApp.deploy.live.openProvider')).not.toBeNull();
      // Fix 6: 4-step platform strip (Push / Build on Vercel / Promote / Route).
      const strip = screen.findAllByType(DeploymentStepStrip).find(
        node => node.props.testID === 'project-deployments.environment.run.steps',
      );
      expect(strip?.props.steps.map((s: { label: string }) => s.label)).toEqual([
        'Push',
        'Build on Vercel',
        'Promote',
        'Route',
      ]);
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
      // Nothing recorded says the app can be reached there, so the card only says where it runs.
      expect(screen.getTextContent()).toContain(t('newApp.deploy.liveNoAddressRunning', { machine: 'vps-ams' }));
      await screen.pressByTestIdAsync('newApp.deploy.live.addAddress');
      expect(addAddress).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('a passed health check does not make a Machine app without an address say it answers there', async () => {
    const baseDetail = createDeploymentEnvironmentDetailV1();
    const link = baseDetail.targetLinks[0]!.targetLink;
    const header = createDeploymentReceiptHeaderV1({ id: link.activeDeploymentId!, state: 'succeeded', contentArtifactId: 'healthy-content' });
    const base = createDeploymentReceiptDetailV1();
    const { controller, element } = mount({
      detail: { ...baseDetail, healthAggregate: { v: 1, environmentId: baseDetail.environment.id, targetLinkId: link.id,
        protection: baseDetail.environment.protection, status: 'up', n: 1, down: 0, degraded: 0, unknown: 0, members: [],
        affectedMachineIds: [], edgeUnreachable: false, authoritativeRecovery: false } },
      history: () => [header],
      receipt: createDeploymentReceiptDetailV1({ deployment: { ...base.deployment, ...header, contentArtifactId: 'healthy-content' },
        content: { ...base.content, platform: undefined } }),
      phases: [], builder: { name: 'vps-ams', machine: true }, platformTitle: null,
    });
    const screen = await renderScreen(element);
    try {
      await act(async () => {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('newApp.deploy.liveNoAddressRunning', { machine: 'vps-ams' })), { timeout: 10_000 });
      });
    } finally { await screen.unmount(); controller.retire(); }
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
      domain: DeploymentDomainHeaderV1Schema.parse({
        v: 1,
        id: 'domain-custom',
        environmentId: baseDetail.environment.id,
        targetLinkId: linkId,
        revision: 3,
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
      }),
      title: 'shop.fathom.dev',
      content: DeploymentDomainContentV1Schema.parse({ hostname: 'shop.fathom.dev', target: { kind: 'provider' } }),
    };
    type VerifyDomain = ReturnType<typeof createDeploymentActions>['verifyDomain'];
    const firstCheck = createDeferred<Awaited<ReturnType<VerifyDomain>>>();
    const verified = { ...pendingDomain.domain, state: 'active' as const, revision: 4, dnsHealth: undefined };
    let checked = false;
    const verifyDomain = vi.fn<VerifyDomain>().mockReturnValueOnce(firstCheck.promise).mockImplementation(async () => {
      checked = true;
      return { ok: true, environmentId: baseDetail.environment.id, revision: baseDetail.environment.revision, domain: verified };
    });
    const phases: Phase[] = [];
    const { controller, element } = mount({
      detail: baseDetail,
      history: () => [header],
      receipt,
      readDomains: () => [checked ? { ...pendingDomain, domain: verified } : pendingDomain],
      phases,
      builder: { name: 'Vercel', machine: false },
      platformTitle: 'Vercel',
      verifyDomain,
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
      expect(text).toContain('DNS pending');
      expect(text).toContain('Add the CNAME at your DNS host. It usually works within minutes; Happier checks it for you.');
      expect(screen.findByTestId('newApp.deploy.live.checkAgain')).not.toBeNull();
      const checkAgain = 'newApp.deploy.live.checkAgain';
      await screen.pressByTestIdAsync(checkAgain);
      expect(verifyDomain).toHaveBeenCalledWith({ environmentId: baseDetail.environment.id, domainId: pendingDomain.domain.id,
        expectedRevision: baseDetail.environment.revision, expectedDomainRevision: pendingDomain.domain.revision });
      await screen.pressByTestIdAsync(checkAgain);
      expect(verifyDomain).toHaveBeenCalledTimes(1);
      await act(async () => firstCheck.resolve({ ok: false, error: 'deployment_access_denied' }));
      await vi.waitFor(() => expect(screen.findHostByTestId('project-deployments.outcome.refused.permission')).not.toBeNull());
      await screen.pressByTestIdAsync(checkAgain);
      await vi.waitFor(() => expect(screen.findByTestId(checkAgain)).toBeNull());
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

  it('running card shows active step elapsed time under its label and omits header elapsed (Fix 4)', async () => {
    const startedAtMs = Date.now() - 24 * 60_000;
    const header = {
      ...createDeploymentReceiptHeaderV1({
        id: 'running-step-time',
        state: 'running',
        requestedAtMs: startedAtMs - 1_000,
        startedAtMs,
        settledAtMs: undefined,
        contentArtifactId: 'running-step-time-content',
      }),
      steps: [
        { id: 'sync', label: 'Sync', state: 'succeeded' as const, durationMs: 4_000 },
        { id: 'build', label: 'Build', state: 'running' as const, durationMs: 41_000 },
        { id: 'route', label: 'Route', state: 'pending' as const },
      ],
    };
    const receipt = createDeploymentReceiptDetailV1();
    const phases: Phase[] = [];
    const { controller, element } = mount({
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
          () => expect(screen.findByTestId('project-deployments.environment.run.steps.build.duration')).not.toBeNull(),
          { timeout: 10_000 },
        );
      });
      expect(screen.findByTestId('project-deployments.environment.run.elapsed')).toBeNull();
      expect(screen.findByTestId('project-deployments.environment.run.steps.sync.duration')?.props.children).toBe('4s');
      expect(screen.findByTestId('project-deployments.environment.run.steps.build.duration')?.props.children).toBe('41s');
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('live result card shows "Just now", then "Took 2 min" under it, in the Deployed fact cell and copy + Open with glyph (Fix 7, f-e14, BAG Q8)', async () => {
    const now = Date.now();
    const baseDetail = createDeploymentEnvironmentDetailV1();
    const linkId = baseDetail.environment.runtimeTargetLinkId!;
    const activeId = baseDetail.targetLinks[0]!.targetLink.activeDeploymentId!;
    const header = createDeploymentReceiptHeaderV1({
      id: activeId,
      state: 'succeeded',
      requestedAtMs: now - 121_000,
      startedAtMs: now - 120_000,
      settledAtMs: now,
      contentArtifactId: 'live-f-e14-content',
    });
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({
      deployment: { ...base.deployment, ...header, targetLinkId: linkId, contentArtifactId: 'live-f-e14-content' },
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
            observedAtMs: now,
            providerDeploymentId: 'native-deployment',
            urls: ['https://storefront.fathom.dev'],
          },
        },
      },
    });
    const phases: Phase[] = [];
    const { controller, element } = mount({
      detail: baseDetail,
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
          () => expect(screen.findByTestId('newApp.deploy.live.open')).not.toBeNull(),
          { timeout: 10_000 },
        );
      });
      expect(screen.findByTestId('newApp.deploy.live.copy')).not.toBeNull();
      const deployedCell = screen.findByTestId('project-deployments.environment.serving.cells.deployed');
      expect(deployedCell).not.toBeNull();
      const deployedTexts = deployedCell!
        .findAll(node => typeof node.props?.children === 'string')
        .map(node => node.props.children as string);
      // The time stays whole as the value and how long it took is the cell's second line, so a narrow cell never cuts it.
      expect(deployedTexts).toEqual(expect.arrayContaining(['Just now', 'Took 2 min']));
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });
});

describe('Cancel in the Deploy an app sheet (R6-LIVE D-1, D-2, N1)', () => {
  const STEPS = [
    { id: 'pull', label: 'Acquire images', state: 'running' as const },
    { id: 'start', label: 'Start containers', state: 'pending' as const },
  ];
  const answer = (value: unknown) => DeploymentActionOutputSchemasV1['deployments.cancel'].parse(value);
  type Attempt = ReturnType<typeof createDeploymentReceiptHeaderV1> & Readonly<{ steps?: readonly unknown[] }>;
  const attempt = (id: string, state: Attempt['state'], steps: readonly unknown[] = STEPS): Attempt => ({
    ...createDeploymentReceiptHeaderV1({ id, state, contentArtifactId: `${id}-content` }), steps });
  // What the Home's receipt records about a Cancel accepted elsewhere.
  let cancelRequestedAtMs: number | undefined;
  const running = (id: string) => {
    const base = createDeploymentReceiptDetailV1();
    return { ...createDeploymentReceiptDetailV1({ deployment: { ...base.deployment, ...createDeploymentReceiptHeaderV1({ id, state: 'running',
      contentArtifactId: `${id}-content` }), contentArtifactId: `${id}-content`,
      ...(cancelRequestedAtMs === undefined ? {} : { cancelRequestedAtMs }) }, content: { ...base.content, platform: undefined } }), cancellable: true };
  };
  // Nothing serves before the first deploy settles.
  const firstDeploy = () => {
    const base = createDeploymentEnvironmentDetailV1();
    return { ...base, targetLinks: base.targetLinks.map(link => ({ ...link, targetLink: { ...link.targetLink, activeDeploymentId: undefined } })) };
  };
  async function open(cancel: CardProps['cancel'], initial: Attempt | null, answering = false, answerLost = false) {
    let attempts: Attempt[] = initial ? [initial] : [];
    const heads: (Head | null)[] = [];
    const phases: Phase[] = [];
    const { controller, element } = mount({ detail: firstDeploy(), history: () => attempts as never, receipt: running, phases,
      builder: { name: 'vps-ams', machine: true }, platformTitle: null, sheet: { heads, cancel, answering, answerLost } });
    const screen = await renderScreen(element);
    return { screen, controller, element, phases, head: () => heads.at(-1) ?? null,
      // The Home's change push makes the open sheet read History again.
      push: (next: Attempt[]) => act(async () => { attempts = next; await controller.refreshDemanded(); }),
      settle: (check: () => void) => act(async () => { await vi.waitFor(check, { timeout: 10_000 }); }) };
  }

  it('stays in place and busy with the steps until the receipt settles, then says canceled; a newer deploy can be canceled too', async () => {
    const asked: string[] = [];
    const sheet = await open(async input => { asked.push(input.deploymentId);
      return answer({ ok: true, environmentId: input.environmentId, revision: 2, deploymentId: input.deploymentId, deploymentRevision: 2, state: 'running' });
    }, attempt('first', 'running'));
    const steps = () => sheet.screen.findByTestId('project-deployments.environment.run.steps');
    try {
      await sheet.settle(() => expect(sheet.head()?.cancel).toMatchObject({ busy: false, disabled: false }));
      const title = sheet.head()!.title;
      await act(async () => sheet.head()!.cancel!.press());
      await sheet.settle(() => expect(sheet.head()?.cancel?.busy).toBe(true));
      expect(asked).toEqual(['first']);
      await sheet.push([attempt('first', 'running')]);
      // Accepted, not settled: the same title, the same steps, and Cancel still there, busy.
      expect(sheet.head()).toMatchObject({ title, cancel: { busy: true } });
      expect(steps()).not.toBeNull();
      await sheet.push([attempt('first', 'cancelled', [{ ...STEPS[0], state: 'cancelled', durationMs: 26_000 }, STEPS[1]])]);
      await sheet.settle(() => expect(sheet.head()).toMatchObject({ title: t('projects.deployments.deployCanceledLine'),
        lead: t('projects.deployments.deployCanceledBody', { name: 'Production' }), cancel: null }));
      expect(steps()).not.toBeNull();
      // The second action: a deploy started after the canceled one is not taken for one already being canceled.
      await sheet.push([attempt('second', 'running'), attempt('first', 'cancelled')]);
      await sheet.settle(() => expect(sheet.head()?.cancel).toMatchObject({ busy: false, disabled: false }));
      await act(async () => sheet.head()!.cancel!.press());
      expect(asked).toEqual(['first', 'second']);
    } finally { await sheet.screen.unmount(); sheet.controller.retire(); }
  });

  it('shows why the interrupted build ended and offers another deploy in the same open sheet', async () => {
    const sheet = await open(null, attempt('first', 'running'), true);
    try {
      await sheet.settle(() => expect(sheet.phases.at(-1)).toBe('deploying'));
      const failed = { ...attempt('first', 'failed', [
        { id: 'build', label: 'Build images', state: 'failed' }, STEPS[1],
      ]), failure: {
        code: 'machine_unavailable', phase: 'build', effectAttempted: false,
        failureCause: { phase: 'deployment.controller', errorClass: 'RpcError', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN, httpStatus: null },
      } };
      await sheet.push([failed]);
      await sheet.settle(() => expect(sheet.phases.at(-1)).toBe('failed'));
      expect(sheet.head()).toMatchObject({
        lead: expect.stringContaining(t('projects.deployments.nothingChanged')),
        cancel: null,
        canRetry: true,
      });
      expect(sheet.head()?.lead).toContain(readDeploymentRefusalRecoveryV1(failed.failure.code, failed.failure)?.remedy);
      expect(deploymentFirstDeployFooter('failed', sheet.head()?.canRetry)).toEqual({ primary: 'retry', secondary: 'openEnvironment' });
    } finally { await sheet.screen.unmount(); sheet.controller.retire(); }
  });

  it('says it lost the answer while no deploy is recorded, then follows the deploy once the computer records it', async () => {
    const hostMachineId = firstDeploy().targetLinks[0]!.targetLink.machines[0]!;
    await publishMachineInventoryForTest(scope, [
      createMachineFixture({ id: hostMachineId, active: false, activeAt: 1 }),
    ]);
    const sheet = await open(null, null, false, true);
    try {
      await sheet.settle(() => expect(sheet.head()).toMatchObject({ title: t('projects.deployments.stateUnknown'), cancel: null }));
      expect(sheet.phases.at(-1)).toBe('unconfirmed');
      expect(deploymentFirstDeployFooter(sheet.phases.at(-1)!)).toMatchObject({ primary: 'openEnvironment' });
      await sheet.push([attempt('first', 'running')]);
      await sheet.settle(() => expect(sheet.phases.at(-1)).toBe('deploying'));
      expect(sheet.head()?.title).toBe(t('newApp.deploy.liveDeploying', { name: 'storefront' }));
      expect(sheet.screen.findByTestId('newApp.deploy.live.offlineSince')).not.toBeNull();
    } finally {
      await sheet.screen.unmount();
      sheet.controller.retire();
      await publishMachineInventoryForTest(scope, []);
    }
  });

  it('a Cancel the receipt already records is busy in a sheet that did not press it', async () => {
    const sheet = await open(async () => answer({ ok: false, error: 'deployment_conflict' }), attempt('first', 'running'));
    await sheet.settle(() => expect(sheet.head()?.cancel?.busy).toBe(false));
    cancelRequestedAtMs = 1;
    await sheet.push([{ ...attempt('first', 'running'), cancelRequestedAtMs }]);
    await sheet.settle(() => expect(sheet.head()?.cancel?.busy).toBe(true));
    await sheet.screen.unmount(); sheet.controller.retire(); cancelRequestedAtMs = undefined;
  });

  it('a refused Cancel says so with its reason while the deploy goes on', async () => {
    const sheet = await open(async () => answer({ ok: false, error: 'deployment_conflict' }), attempt('first', 'running'));
    try {
      await sheet.settle(() => expect(sheet.head()?.cancel?.disabled).toBe(false));
      await act(async () => sheet.head()!.cancel!.press());
      await sheet.settle(() => expect(sheet.screen.findByTestId('newApp.deploy.live.cancelRefused')).not.toBeNull());
      const text = sheet.screen.getTextContent();
      expect(text).toContain(t('projects.deployments.cancelFailedTitle'));
      expect(text).toContain(readDeploymentRefusalRecoveryV1('deployment_conflict')!.remedy);
      expect(sheet.head()).toMatchObject({ title: t('newApp.deploy.liveDeploying', { name: 'storefront' }), cancel: { busy: false } });
    } finally { await sheet.screen.unmount(); sheet.controller.retire(); }
  });

  it('an unconfirmed receipt is the outcome only once Deploy has answered', async () => {
    const waiting = await open(null, attempt('first', 'outcome_unknown'), true);
    await waiting.settle(() => expect(waiting.phases.at(-1)).toBe('deploying'));
    await waiting.screen.unmount(); waiting.controller.retire();
    const settled = await open(null, attempt('first', 'outcome_unknown'));
    await settled.settle(() => expect(settled.phases.at(-1)).toBe('unconfirmed'));
    expect(settled.head()).toMatchObject({ title: t('projects.deployments.stateUnknown'), lead: t('projects.deployments.unknownBody'), cancel: null });
    await settled.screen.unmount(); settled.controller.retire();
  });
});
