import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createPlainMachineReadHttpResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';

const routerMock = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => routerMock.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

afterEach(() => {
  routerMock.resetParams();
  standardCleanup();
});

const { createPlainPromptLibraryCatalogHomeFixture } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { NewAppScreen } = await import('./NewAppScreen');
const { storage } = await import('@/sync/domains/state/storage');

const github = { id: 'happier.scm.forge.github/github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' };

// A pasted repository is the field's own reading. Once the field holds another link that could not be checked, the
// earlier choice is gone from Your code and Continue no longer carries it (owner review NR-2).
it('withdraws the pasted repository when the field changes to a link that could not be checked', async () => {
  const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://new-app-pasted-repository.test',
    { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } }, 'updated', {
      handleRequest: async (path, init) =>
        path.startsWith('/v1/projects/sources')
          ? Response.json({ ok: true, sources: [], coverage: { complete: true, nextCursor: null } })
          : createPlainMachineReadHttpResponseFixture(path, init),
    });
  storage.getState().applyMachines(
    [createHydratedPlainMachineFixture({ id: 'reader', accountId: 'artifact-account', machine: { active: true, activeAt: Date.now() } })],
    true, { sourceServerId: fixture.home.id });
  storage.getState().markMachineListSettled(fixture.home.id);
  installDisconnectedServerSocketBoundary((socket) => {
    configureConnectedServerSocketBoundary(socket);
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event: string, payload: unknown) => {
      if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
      const { address } = (payload as { params: { address: string } }).params;
      return address.endsWith('/ops-tools')
        ? { ok: true, result: { success: true, kind: 'resolved',
            selector: { provider: github, repository: { nameWithOwner: 'acme/ops-tools' }, protocol: 'https' } } }
        : { ok: false, errorCode: 'machine_offline', error: 'machine_offline' };
    });
  });
  const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
  try {
    const field = () => screen.root.findAll((node) =>
      node.props.testID === 'newApp.code.address' && typeof node.props.onChangeText === 'function')[0]!;
    await waitForHomeGovernance(() => expect(field(), screen.getTextContent()).toBeTruthy());
    await act(async () => { field().props.onChangeText('https://github.com/acme/ops-tools'); });
    await act(async () => { field().props.onSubmitEditing(); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.code:pasted'), screen.getTextContent()).toBeTruthy());
    expect(screen.findByTestId('newApp.continue')?.props.disabled).toBeFalsy();
    await act(async () => { field().props.onChangeText('https://github.com/acme/billing'); });
    await act(async () => { field().props.onSubmitEditing(); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.code.address.refusal'), screen.getTextContent()).toBeTruthy());
    expect(screen.findByTestId('newApp.code:pasted')).toBeNull();
    expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(true);
  } finally {
    await screen.unmount();
    await fixture.dispose();
  }
});

// P30-R21: Continue only carries the pasted repository as a draft operand; cancelling after Continue creates zero Sources.
it.each(['general', 'machine'] as const)(
  'defers Project Source creation past Continue and leaves zero Sources on Cancel (%s entry)',
  async (entry) => {
    const sourceCreates: unknown[] = [];
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(
      `https://new-app-pasted-defer-${entry}.test`,
      { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } },
      'updated',
      {
        handleRequest: async (path, init) => {
          if (path.startsWith('/v1/projects/sources')) {
            if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
              const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
              sourceCreates.push(body);
              return Response.json({
                ok: true,
                canManage: true,
                source: {
                  id: 'source-ops-tools',
                  revision: 1,
                  name: 'ops-tools',
                  defaultRef: 'main',
                  repository: { provider: github, repository: { nameWithOwner: 'acme/ops-tools', defaultBranch: 'main' }, protocol: 'https' },
                  audience: [],
                  owner: { kind: 'account', accountId: 'artifact-account' }, createdByAccountId: 'artifact-account',
                },
              });
            }
            return Response.json({ ok: true, sources: [], coverage: { complete: true, nextCursor: null } });
          }
          return createPlainMachineReadHttpResponseFixture(path, init);
        },
      },
    );
    storage.getState().applyMachines(
      [createHydratedPlainMachineFixture({ id: 'reader', accountId: 'artifact-account', machine: { active: true, activeAt: Date.now() } })],
      true,
      { sourceServerId: fixture.home.id },
    );
    storage.getState().markMachineListSettled(fixture.home.id);
    installDisconnectedServerSocketBoundary((socket) => {
      configureConnectedServerSocketBoundary(socket);
      socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event: string) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
        return {
          ok: true,
          result: {
            success: true,
            kind: 'resolved',
            selector: { provider: github, repository: { nameWithOwner: 'acme/ops-tools', defaultBranch: 'main' }, protocol: 'https' },
          },
        };
      });
    });
    const onClose = vi.fn();
    const screen = await renderScreen(
      <NewAppScreen
        onClose={onClose}
        {...(entry === 'machine' ? { machine: { serverId: fixture.home.id, machineId: 'reader' } } : {})}
      />,
    );
    try {
      const field = () => screen.root.findAll((node) =>
        node.props.testID === 'newApp.code.address' && typeof node.props.onChangeText === 'function')[0]!;
      await waitForHomeGovernance(() => expect(field(), screen.getTextContent()).toBeTruthy());
      await act(async () => { field().props.onChangeText('https://github.com/acme/ops-tools'); });
      await act(async () => { field().props.onSubmitEditing(); });
      await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.code:pasted'), screen.getTextContent()).toBeTruthy());
      await screen.pressByTestIdAsync('newApp.continue');
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft'), screen.getTextContent()).toBeTruthy());
      // Continue must NOT have written any Project Source before final review.
      expect(sourceCreates).toHaveLength(0);
      await screen.pressByTestIdAsync('newApp.back');
      expect(sourceCreates).toHaveLength(0);
    } finally {
      await screen.unmount();
      await fixture.dispose();
    }
    expect(sourceCreates).toHaveLength(0);
  },
);
