// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
  act,
  installBrowserClipboardBoundary,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
const routing = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => routing.module);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      renderCustomModals: true,
    }).module,
);
vi.mock('socket.io-client', async (original) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(original),
);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { showDeploymentTelemetrySheet } =
  await import('./DeploymentTelemetrySheet');
const { Modal, ModalProvider } = await import('@/modal');
const { View } = await import('react-native');
await import('@/sync/ops/actions/defaultActionExecutor');
let restoreLocks: (() => void) | null = null;
beforeEach(async () => {
  restoreLocks = installBrowserStorageLockBoundary();
  await homes.reset();
});
afterEach(async () => {
  await standardCleanup();
  restoreLocks?.();
  restoreLocks = null;
});

const names = [
  {
    type: 'traces' as const,
    name: 'happier-link-traces-0001',
    slug: 'trace-slug',
  },
  { type: 'logs' as const, name: 'happier-link-logs-0002', slug: 'log-slug' },
];

async function openSheet(
  destinations: readonly (typeof names)[number][] | undefined,
) {
  const serverId = await homes.addHome({
    name: 'Wrangler Home',
    serverUrl: `https://wrangler-${destinations?.length ?? 0}.test`,
    serverIdentityId: `srv_${(destinations ? 'a' : 'b').repeat(32)}`,
    accountId: 'owner',
    currentAccount: true,
  });
  const base = createDeploymentEnvironmentDetailV1();
  const targetLink = base.targetLinks[0]!.targetLink;
  const detail = {
    ...base,
    environment: {
      ...base.environment,
      serverId,
      telemetryMachineId: 'collector',
      runtimeTargetLinkId: targetLink.id,
    },
    content: {
      ...base.content,
      telemetry: { metrics: false, appLlmCost: true, exceptions: true },
    },
  };
  const reads: unknown[] = [];
  homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, {
    body: { ok: true, environment: detail.environment, targetLinks: [targetLink] } });
  await answerExternalActionAccountForHome(homes, serverId, {
    actionId: 'deployments.observation.get',
    machineId: detail.environment.controllerMachineId,
    tokenEpoch: 0,
    execute: (raw) => {
      reads.push(
        DeploymentActionInputSchemasV1['deployments.observation.get'].parse(
          raw,
        ),
      );
      return {
        ok: true,
        environment: detail.environment,
        targetLink,
        credentialPrincipal: {
          kind: 'account',
          accountId: 'owner',
          purpose: {
            consumer: { pluginId: 'happier.deploy-cloudflare', localId: 'cloudflare' },
            purpose: 'manage',
          },
          target: {
            kind: 'account',
            account: {
              service: { pluginId: 'happier.deploy-cloudflare', localId: 'cloudflare' },
              accountId: 'credential',
            },
          },
        },
        providerVariables: {
          v: 1 as const,
          variables: [],
          ...(destinations
            ? {
                telemetryDestinations: destinations.map(({ type, name }) => ({
                  type,
                  name,
                  slug: `${type}-slug`,
                })),
              }
            : {}),
        },
      };
    },
  });
  const lifetime = {
    scope: { serverId, accountId: 'owner' },
    isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
  };
  const screen = await renderScreen(
    <ModalProvider>
      <View testID="host" />
    </ModalProvider>,
  );
  await act(async () => {
    showDeploymentTelemetrySheet({
      detail: detail as never,
      lifetime,
      environmentName: 'Production',
      setTelemetry: vi.fn(),
      setBindings: vi.fn(),
      onSaved: vi.fn(),
    });
  });
  await vi.waitFor(() =>
    expect(
      screen.findByTestId('project-deployments.telemetry.save'),
    ).not.toBeNull(),
  );
  return { screen, reads, targetLink, detail };
}

it('reopens the Add to Wrangler step with the live public destination names the deployment owner returns', async () => {
  const write = vi.fn(async (_value: string) => {});
  installBrowserClipboardBoundary(write);
  const { screen, reads, targetLink, detail } = await openSheet(names);
  try {
    await vi.waitFor(() =>
      expect(
        screen.findByTestId('project-deployments.telemetry.wrangler.open'),
      ).not.toBeNull(),
    );
    expect(reads).toEqual([
      expect.objectContaining({
        environmentId: detail.environment.id,
        targetLinkId: targetLink.id,
        variables: true,
      }),
    ]);
    await screen.pressByTestIdAsync(
      'project-deployments.telemetry.wrangler.open',
    );
    const modal = vi.mocked(Modal.show).mock.lastCall?.[0];
    const props = modal?.props as { brief: { evidence: { items: readonly { text: string }[] } } };
    expect(JSON.parse(props.brief.evidence.items[0]!.text)).toMatchObject({
      task: { sourceScope: { machineId: detail.environment.telemetryMachineId } },
    });
    await screen.pressByTestIdAsync(
      'project-deployments.telemetry.wrangler.copy',
    );
    const brief = write.mock.calls[0]?.[0];
    expect(brief).toContain('traces · happier-link-traces-0001');
    expect(brief).toContain('logs · happier-link-logs-0002');
    expect(brief).not.toMatch(/-slug/);
    expect(reads).toHaveLength(1);
  } finally {
    await act(async () => Modal.hideAll());
    await screen.unmount();
  }
});

it('offers no Add to Wrangler step when the target owns no telemetry destinations', async () => {
  const { screen, reads } = await openSheet(undefined);
  try {
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(0));
    await act(async () => {});
    expect(
      screen.findByTestId('project-deployments.telemetry.wrangler.open'),
    ).toBeNull();
  } finally {
    await act(async () => Modal.hideAll());
    await screen.unmount();
  }
});
