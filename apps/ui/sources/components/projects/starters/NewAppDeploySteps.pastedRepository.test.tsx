import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEPLOY_HOST_DOCKER_ITEM } from '@happier-dev/protocol/deployments/deployHostReadiness';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({}),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const routerMock = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => routerMock.module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { NewAppDeploySteps } = await import('./NewAppDeploySteps');
type DeploymentDraftFrame = import('@/components/projects/deployments/DeploymentEnvironmentDraft').DeploymentDraftFrame;
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { storage } = await import('@/sync/domains/state/storageStore');
const { answerExternalActionAccountForHome } =
  await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const {
  DeploymentEnvironmentCreateInputV1Schema,
  DeploymentEnvironmentCreatePreviewV1Schema,
  DeploymentEnvironmentCreateIntentInputV1Schema,
} = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
await import('@/sync/ops/actions/defaultActionExecutor');

afterEach(async () => {
  await standardCleanup();
  await homes.reset();
});

const github = {
  id: 'happier.scm.forge.github/github',
  kind: 'github' as const,
  displayName: 'GitHub',
  baseUrl: 'https://github.com',
};

const pastedSelector = {
  provider: github,
  repository: { nameWithOwner: 'acme/ops-tools', defaultBranch: 'main' },
  protocol: 'https' as const,
};

// P30-R21: Where and Setup write zero Project Sources; final reviewed creation writes the Source and Environment once.
it('creates the pasted-repository Project Source and Environment once at final review', async () => {
  const serverId = await homes.addHome({
    name: 'Deploy',
    serverUrl: 'https://pasted-final-review.test',
    accountId: 'alice',
    serverIdentityId: `srv_${'p'.repeat(32)}`,
    currentAccount: true,
  });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  const sourceCreates: unknown[] = [];
  const authoredCreates: Record<string, unknown>[] = [];
  const committedCreates: unknown[] = [];
  const frames: DeploymentDraftFrame[] = [];
  try {
    homes.answer(serverId, 'GET /v1/projects/sources', {
      body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } },
    });
    homes.answer(serverId, 'POST /v1/projects/sources', {
      select: (input) => {
        sourceCreates.push(input);
        return {
          body: {
            ok: true,
            canManage: true,
            source: {
              id: 'source-ops-tools',
              revision: 1,
              name: 'ops-tools',
              defaultRef: 'main',
              repository: pastedSelector,
              audience: [],
              createdByAccountId: 'alice',
            },
          },
        };
      },
    });
    homes.answer(serverId, 'GET /v1/deployments/environments', {
      body: { ok: true, environments: [] },
    });
    await answerExternalActionAccountForHome(homes, serverId, {
      machineId: 'runtime',
      installationId: 'runtime-installation',
      actionId: 'machines.setup.plan',
      tokenEpoch: 0,
      requesterInvocation: 'none',
      execute: () => ({
        targets: [{
          homeId: `srv_${'p'.repeat(32)}`,
          machineId: 'runtime',
          plan: {
            desiredRevision: 0,
            sources: [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }],
            exclusions: [],
            support: [{ sourceIndex: 0, itemIndex: 0, status: 'satisfied' }],
          },
        }],
        review: { machineId: 'runtime', machines: [{ machineId: 'runtime', online: true }] },
      }),
    });
    await answerExternalActionAccountForHome(homes, serverId, {
      machineId: 'runtime',
      installationId: 'runtime-installation',
      actionId: 'deployments.environments.create',
      tokenEpoch: 0,
      execute: (input) => {
        if (typeof input === 'object' && input !== null && 'mode' in input) {
          const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          authoredCreates.push(intent);
          const {
            mode: _mode,
            name: _name,
            definition: _definition,
            firstTargetLink: _first,
            ...selectors
          } = intent;
          return DeploymentEnvironmentCreatePreviewV1Schema.parse({
            kind: 'preview',
            input: {
              ...selectors,
              controllerMachineId: 'runtime',
              contentArtifactId: 'reviewed-content',
              contentHeaderVersion: 1,
              contentBodyVersion: 1,
            },
            review: {
              creationDefaults: {
                values: {
                  controllerMachineId: 'runtime',
                  buildMachineId: 'runtime',
                  retainPreviousDeployments: 1,
                },
                sources: {
                  controllerMachineId: 'builtin',
                  buildMachineId: 'builtin',
                  retainPreviousDeployments: 'builtin',
                },
              },
            },
          });
        }
        committedCreates.push(DeploymentEnvironmentCreateInputV1Schema.parse(input));
        return {
          ok: true,
          environmentId: 'env-ops-tools',
          projectSourceId: 'source-ops-tools',
          revision: 1,
          runtimeTargetLinkId: 'runtime-link',
        };
      },
    });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [
      createMachineFixture({
        id: 'runtime',
        installationId: 'runtime-installation',
        activeAt: Date.now(),
      }),
    ]);

    const onLeave = vi.fn();
    const screen = await renderScreen(
      <NewAppDeploySteps
        serverId={serverId}
        lifetime={account.accountLifetime}
        source={{ kind: 'pastedRepository', repository: pastedSelector }}
        machine={{ serverId, machineId: 'runtime' }}
        phone={false}
        setupActive={false}
        steps={{
          onFrame: (frame) => {
            frames.push(frame);
          },
          onExit: onLeave,
        }}
        onLeave={onLeave}
      />,
    );
    const frame = () => frames.at(-1)!;
    // Where step: zero Sources created.
    await waitForHomeGovernance(() => expect(frame()?.step).toBe('where'));
    await waitForHomeGovernance(() => expect(frame().primary.disabled).toBe(false));
    expect(sourceCreates).toHaveLength(0);
    expect(frame().source).toMatchObject({ title: 'ops-tools', note: 'GitHub', repository: true });

    // Advance to Setup: still zero Sources created.
    await act(async () => frame().press());
    await waitForHomeGovernance(() => expect(frame().step).toBe('configure'));
    await waitForHomeGovernance(() => expect(frame().primary.disabled).toBe(false));
    expect(sourceCreates).toHaveLength(0);

    // Final reviewed creation (Deploy): creates exactly one Source and one Environment.
    await act(async () => frame().press());
    await waitForHomeGovernance(() => expect(committedCreates).toHaveLength(1));
    expect(sourceCreates).toHaveLength(1);
    expect(sourceCreates[0]).toMatchObject({
      serverId: account.accountLifetime.scope.serverId,
      name: 'ops-tools',
      repository: expect.objectContaining({ repository: expect.objectContaining({ nameWithOwner: 'acme/ops-tools' }) }),
    });
    expect(authoredCreates).toHaveLength(1);
    expect(authoredCreates[0]).toMatchObject({
      projectSourceId: 'source-ops-tools',
      definition: { from: 'repository', ref: 'main' },
    });
    expect(committedCreates[0]).toMatchObject({
      projectSourceId: 'source-ops-tools',
    });

    await screen.unmount();
  } finally {
    account.dispose();
    storage.setState(previous);
  }
});
