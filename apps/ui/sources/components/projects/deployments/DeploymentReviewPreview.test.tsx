import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1, type DeploymentReadTransportV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import {
  createDeploymentEnvironmentHeaderV1,
  createDeploymentReceiptHeaderV1,
} from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { renderScreen, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { DeploymentReviewPreview } = await import('./DeploymentReviewPreview');
const { Item } = await import('@/components/ui/lists/Item');
/** The row itself (its testID also lands on inner hosts, which carry no title). */
const row = (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) =>
  screen.findAllByType(Item).find((node) => node.props.testID === testID) ?? null;

const scope = { serverId: 'home', accountId: 'account-owner', projectSourceId: 'source-app' };
const shown = { mounted: true, visible: true, focused: true } as const;

/** The network boundary only: the shared read controller, receipt projection and live-address owner run for real. */
function previewController(input: Readonly<{ attachedDomain: boolean; health: 'up' | 'down' | null; purpose?: 'preview' | 'standard'; providerUrl?: string }>) {
  const base = createDeploymentEnvironmentDetailV1();
  const linkId = base.environment.runtimeTargetLinkId!;
  const servingId = base.targetLinks.find((row) => row.targetLink.id === linkId)!.targetLink.activeDeploymentId!;
  const purpose = input.purpose ?? 'preview';
  // A preview Environment names its template, repository, pull request and target link (the header schema requires all four).
  const relations = purpose === 'preview' ? { previewTemplateEnvironmentId: 'environment-production', previewRepositoryId: scope.projectSourceId,
    previewPullRequestId: 'pr:12', previewTargetLinkId: linkId } : {};
  const detail = { ...base, environment: createDeploymentEnvironmentHeaderV1({ ...base.environment, serverId: scope.serverId, purpose, ...relations }),
    ...(input.health === null ? {} : { healthAggregate: { v: 1 as const, environmentId: base.environment.id, targetLinkId: linkId, protection: base.environment.protection,
      status: input.health, n: 1, down: input.health === 'down' ? 1 : 0, degraded: 0, unknown: 0, members: [],
      affectedMachineIds: [], edgeUnreachable: false, authoritativeRecovery: false } }) };
  const baseReceipt = createDeploymentReceiptDetailV1();
  const baseDeployment = createDeploymentReceiptHeaderV1({ id: servingId,
    ...(input.health === null ? { state: 'running_unverified' as const } : {}) });
  const deployment = { ...baseDeployment, contentArtifactId: baseDeployment.contentArtifactId ?? 'artifact-preview' };
  const sourceIntent = baseReceipt.content.sourceIntent.kind === 'folder'
    ? { kind: 'repository' as const, projectSourceId: 'source-app', sourceRevision: 1, sha: 'a'.repeat(40) }
    : baseReceipt.content.sourceIntent;
  const serving = input.providerUrl ? createDeploymentReceiptDetailV1({ deployment, content: {
    sourceIntent, sourceMethod: 'upload',
    machines: [], images: [], machineResults: [], steps: [],
    platform: { targetLinkRevision: 1,
      credentialPrincipal: { kind: 'account', accountId: scope.accountId,
        purpose: { consumer: { pluginId: 'test.provider', localId: 'deploy' }, purpose: 'deployment' },
        target: { kind: 'account', account: { service: { pluginId: 'test.provider', localId: 'account' }, accountId: 'provider-account' } } },
      providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'preview' },
      providerEnvironment: { kind: 'native', selection: { kind: 'preview' } },
      observation: { v: 1, state: 'succeeded', observedAtMs: 1, urls: [input.providerUrl] } },
  } }) : createDeploymentReceiptDetailV1({ deployment });
  const domain = { domain: { v: 1 as const, id: 'preview-domain', environmentId: detail.environment.id, targetLinkId: linkId, revision: 1,
    state: 'active' as const, contentArtifactId: 'content-preview-domain', contentHeaderVersion: 1, contentBodyVersion: 1,
    createdByAccountId: scope.accountId, createdAtMs: 1, updatedAtMs: 1 },
    title: 'pr-12.preview.example.test', content: { hostname: 'pr-12.preview.example.test', target: { service: 'app', containerPort: 3000 } } };
  const reads = { environment: 0, receipt: 0, history: 0, domains: 0 };
  const transport: DeploymentReadTransportV1 = {
    listEnvironments: async () => ({ ok: true, value: { items: [{ environment: detail.environment, title: detail.content.name }], nextCursor: null } }),
    readEnvironment: async () => { reads.environment++; return { ok: true, value: detail }; },
    listHistory: async () => { reads.history++; return { ok: true, value: { ok: true, items: [serving.deployment], nextCursor: null } }; },
    readReceipt: async () => { reads.receipt++; return { ok: true, value: serving }; },
    listDomains: async () => { reads.domains++; return { ok: true, value: { items: input.attachedDomain ? [domain] : [], nextCursor: null } }; },
  };
  return { controller: createDeploymentReadControllerV1({ scope, transport }), environmentId: detail.environment.id, deploymentId: servingId, reads };
}

describe('Review preview (deploy auto-mode U9)', () => {
  it("shows the build preview's address, which opens, and its health from the Environment's own owners", async () => {
    const { controller, environmentId, deploymentId, reads } = previewController({ attachedDomain: true, health: 'up' });
    const open = vi.fn();
    const screen = await renderScreen(<DeploymentReviewPreview controller={controller} environmentId={environmentId} deploymentId={deploymentId}
      demand={shown} onOpenAddress={open} />);
    try {
      await waitForTestEvent(screen.subscribe, () => row(screen, 'project-deployments.review.preview.address'),
        (node) => node?.props.title === 'pr-12.preview.example.test');
      expect(row(screen, 'project-deployments.review.preview.health')?.props.title).toBe(t('projects.deployments.healthUp'));
      await screen.pressByTestIdAsync('project-deployments.review.preview.address');
      expect(open).toHaveBeenCalledWith('https://pr-12.preview.example.test/');
      expect(reads).toEqual({ environment: 1, receipt: 1, history: 0, domains: 1 });
    } finally { await screen.unmount(); controller.retire(); await standardCleanup(); }
  });

  it('opens a provider receipt URL without reading its Environment Domains', async () => {
    const providerUrl = 'https://build.example.test/';
    const { controller, environmentId, deploymentId, reads } = previewController({ attachedDomain: true, health: 'up', providerUrl });
    const open = vi.fn();
    const screen = await renderScreen(<DeploymentReviewPreview controller={controller} environmentId={environmentId} deploymentId={deploymentId}
      demand={shown} onOpenAddress={open} />);
    try {
      await waitForTestEvent(screen.subscribe, () => row(screen, 'project-deployments.review.preview.address'),
        (node) => node?.props.title === 'build.example.test');
      await screen.pressByTestIdAsync('project-deployments.review.preview.address');
      expect(open).toHaveBeenCalledWith(providerUrl);
      expect(reads).toEqual({ environment: 1, receipt: 1, history: 0, domains: 0 });
    } finally { await screen.unmount(); controller.retire(); await standardCleanup(); }
  });

  it('shows an observed failure independently of address availability', async () => {
    const { controller, environmentId, deploymentId } = previewController({ attachedDomain: false, health: 'down', purpose: 'standard' });
    const open = vi.fn();
    const screen = await renderScreen(<DeploymentReviewPreview controller={controller} environmentId={environmentId} deploymentId={deploymentId}
      demand={shown} onOpenAddress={open} />);
    try {
      await waitForTestEvent(screen.subscribe, () => row(screen, 'project-deployments.review.preview.health'),
        (node) => node?.props.title === t('projects.deployments.healthDown'));
      await screen.pressByTestIdAsync('project-deployments.review.preview.address').catch(() => {});
      expect(open).not.toHaveBeenCalled();
    } finally { await screen.unmount(); controller.retire(); await standardCleanup(); }
  });

  it('says unread health is not checked for a preview without a domain', async () => {
    const { controller, environmentId, deploymentId } = previewController({ attachedDomain: false, health: null });
    const screen = await renderScreen(<DeploymentReviewPreview controller={controller} environmentId={environmentId} deploymentId={deploymentId}
      demand={shown} onOpenAddress={vi.fn()} />);
    try {
      await waitForTestEvent(screen.subscribe, () => row(screen, 'project-deployments.review.preview.health'),
        (node) => node?.props.title === t('projects.deployments.monitoring.notChecked'));
      await waitForTestEvent(screen.subscribe, () => row(screen, 'project-deployments.review.preview.address'),
        (node) => node?.props.title === t('projects.sources.noAddress'));
    } finally { await screen.unmount(); controller.retire(); await standardCleanup(); }
  });

  it('shows nothing when an older version is promoted: the address and health belong to the one running now', async () => {
    const { controller, environmentId } = previewController({ attachedDomain: true, health: 'up' });
    const screen = await renderScreen(<DeploymentReviewPreview controller={controller} environmentId={environmentId} deploymentId="older-version"
      demand={shown} onOpenAddress={vi.fn()} />);
    try {
      const record = controller.acquireEnvironment(environmentId, shown);
      await record.refresh();
      expect(record.getSnapshot().value?.runtimeTargetLink?.activeDeploymentId).toBeTruthy();
      record.release();
      expect(screen.findByTestId('project-deployments.review.preview')).toBeNull();
    } finally { await screen.unmount(); controller.retire(); await standardCleanup(); }
  });
});
