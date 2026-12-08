import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, standardCleanup } from '@/dev/testkit';
import { renderAccountScreen as renderScreen } from '@/dev/testkit/render/renderAccountScreen';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentDefinitionDraftPage } = await import('./DeploymentDefinitionDraftPage');
const { DeploymentEnvironmentDraft } = await import('./DeploymentEnvironmentDraft');
const { configureConnectedServerSocketBoundary, restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');

describe('DeploymentDefinitionDraftPage', () => {
  beforeEach(async () => {
    await homes.reset();
    router.spies.push.mockClear();
    router.spies.replace.mockClear();
  });
  afterEach(standardCleanup);

  it('falls back to the active Home when serverId is omitted on bare /deployments/new', async () => {
    const homeId = `srv_${'a'.repeat(32)}`;
    const serverUrl = 'https://bare-deployments-new.test';
    const accountId = 'account-owner';
    const serverId = await homes.addHome({
      name: 'Active Home',
      serverUrl,
      serverIdentityId: homeId,
      accountId,
      currentAccount: true,
    });
    homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, items: [], nextCursor: null } });
    homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
    homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
    const connection = await restoreServerAccountForTest({
      serverUrl,
      serverIdentityId: homeId,
      accountId,
      credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) },
      configureSocket: configureConnectedServerSocketBoundary,
      request: homes.request,
    });
    try {
      const screen = await renderScreen(
        <DeploymentDefinitionDraftPage serverId={null} definitionKind="compose" />,
      );
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(screen.findByTestId('project-deployments.definition.loading')).toBeNull();
      });
      const drafts = screen.findAllByType(DeploymentEnvironmentDraft);
      expect(drafts).toHaveLength(1);
      expect(drafts[0]?.props.lifetime.scope.serverId).toBe(homeId);
      expect(drafts[0]?.props.definitionKind).toBe('compose');
      await screen.unmount();
    } finally {
      await connection.dispose();
    }
  });

  it('binds to the explicit serverId when provided instead of the active Home', async () => {
    const activeHomeId = `srv_${'a'.repeat(32)}`;
    const activeUrl = 'https://active-home-draft.test';
    const targetHomeId = `srv_${'b'.repeat(32)}`;
    const targetUrl = 'https://target-home-draft.test';
    const accountId = 'account-owner';
    await homes.addHome({
      name: 'Active Home',
      serverUrl: activeUrl,
      serverIdentityId: activeHomeId,
      accountId,
      currentAccount: true,
    });
    const targetServerId = await homes.addHome({
      name: 'Target Home',
      serverUrl: targetUrl,
      serverIdentityId: targetHomeId,
      accountId,
      currentAccount: false,
    });
    homes.answer(targetServerId, 'GET /v1/projects/sources', { body: { ok: true, items: [], nextCursor: null } });
    homes.answer(targetServerId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
    homes.answer(targetServerId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
    const connection = await restoreServerAccountForTest({
      serverUrl: activeUrl,
      serverIdentityId: activeHomeId,
      accountId,
      credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) },
      configureSocket: configureConnectedServerSocketBoundary,
      request: homes.request,
    });
    try {
      const screen = await renderScreen(
        <DeploymentDefinitionDraftPage serverId={targetServerId} definitionKind="compose" />,
      );
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(screen.findByTestId('project-deployments.definition.loading')).toBeNull();
      });
      const drafts = screen.findAllByType(DeploymentEnvironmentDraft);
      expect(drafts).toHaveLength(1);
      expect(drafts[0]?.props.lifetime.scope.serverId).toBe(targetHomeId);
      await screen.unmount();
    } finally {
      await connection.dispose();
    }
  });
});
