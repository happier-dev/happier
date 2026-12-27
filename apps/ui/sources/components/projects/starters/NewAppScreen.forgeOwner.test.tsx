import * as React from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { ScmHostingRepositoryDescribePublishTargetsResponseSchema } from '@happier-dev/protocol/scm';
import * as actionFrontDoor from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({}),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal),
);
const describeForgeOnMachine = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
  machineRpcWithServerScope: describeForgeOnMachine,
}));

afterEach(() => {
  vi.restoreAllMocks();
  return standardCleanup();
});

const { createPlainPromptLibraryCatalogHomeFixture } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { storage } = await import('@/sync/domains/state/storageStore');
const { ValueFieldSelect } = await import('@/components/ui/forms/ValueFieldSelect');
const { Item } = await import('@/components/ui/lists/Item');
const { NewAppScreen } = await import('./NewAppScreen');

const GITHUB_PROVIDER = {
  id: 'happier.scm.forge.github/github',
  kind: 'github' as const,
  displayName: 'GitHub',
  baseUrl: 'https://github.com',
  urlSafety: { allowedSchemes: ['https:'] },
};

const PERSONAL_TARGET = {
  provider: GITHUB_PROVIDER,
  owner: 'alice',
  ownerKind: 'user' as const,
  label: 'alice',
  isDefault: true,
  supportedVisibilities: ['private' as const],
  supportedRemoteUrlKinds: ['https' as const],
};

const ORG_TARGET = {
  provider: GITHUB_PROVIDER,
  owner: 'acme-org',
  ownerKind: 'org' as const,
  label: 'acme-org',
  isDefault: false,
  supportedVisibilities: ['private' as const],
  supportedRemoteUrlKinds: ['https' as const],
};

async function openDescribeWithTargets(
  serverUrl: string,
  targets: readonly (typeof PERSONAL_TARGET | typeof ORG_TARGET)[],
  starter: Readonly<{ itemId: string; sourceId?: string; version?: string }> = { itemId: 'static-website' },
  focusedHomeTargets = targets,
  createResult: Readonly<Record<string, unknown>> = { kind: 'failed', code: 'stopped_in_test' },
) {
  const catalog = JSON.parse(
    readFileSync(
      new URL('../../../../../../packages/plugins/deployment-templates/resources/registry/starters.json', import.meta.url),
      'utf8',
    ),
  );
  const fixture = await createPlainPromptLibraryCatalogHomeFixture(
    serverUrl,
    {
      key: 'registry-sources',
      value: {
        v: 2,
        disabledSourceIds: [],
        sources: [
          {
            id: 'starter-catalog',
            title: 'Project starters',
            format: 'happier-catalog',
            kinds: ['starter'],
            url: `${serverUrl}/starters.json`,
            enabled: true,
            addedAt: 0,
          },
        ],
      },
    },
    'updated',
    {
      handleRequest: async (path) => (path === '/starters.json' ? Response.json(catalog) : null),
    },
  );
  const scope = storage.getState().settingsScope;
  if (!scope) throw new Error('Expected admitted Home Account');
  await publishMachineInventoryForTest(scope, [createMachineFixture({ activeAt: Date.now() })]);

  describeForgeOnMachine.mockImplementation(async ({ serverId, accountId }) =>
    ScmHostingRepositoryDescribePublishTargetsResponseSchema.parse({
      success: true,
      defaultRepositoryName: 'rye-orders',
      auth: { state: 'authenticated', profileKind: 'connected_account' },
      targets: [...(serverId === scope.serverId && accountId === scope.accountId ? targets : focusedHomeTargets)],
    }),
  );

  const createdInputs: Array<Record<string, unknown>> = [];
  vi.spyOn(actionFrontDoor, 'createFrontDoorUiActionExecutor').mockReturnValue(
    (async (actionId: string, input: unknown) => {
      if (actionId === 'projects.starters.create') {
        createdInputs.push(input as Record<string, unknown>);
        return createResult;
      }
      return { ok: false, errorCode: 'unexpected_action' };
    }) as ReturnType<typeof actionFrontDoor.createFrontDoorUiActionExecutor>,
  );

  const screen = await renderScreen(<NewAppScreen onClose={() => {}} serverId={scope.serverId} starter={starter} />);
  await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(false));
  await screen.pressByTestIdAsync('newApp.continue');
  await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.description')).toBeTruthy());
  await act(async () => {
    screen.changeTextByTestId('newApp.description', 'An order page for my bakery.');
    screen.changeTextByTestId('newApp.nameField', 'Rye orders');
  });

  const repositoryRow = () =>
    screen.findAllByType(Item).find((node) => node.props.testID === 'newApp.repository');
  const ownerSelect = () =>
    screen.findAllByType(ValueFieldSelect).find((node) => node.props.testID === 'newApp.forgeOwner');

  return { fixture, screen, createdInputs, repositoryRow, ownerSelect };
}

it('uses the starter Home’s forge owners and submits the selected organization to projects.starters.create', async () => {
  const { fixture, screen, createdInputs, repositoryRow, ownerSelect } = await openDescribeWithTargets(
    'https://new-app-forge-owner-multi.test',
    [PERSONAL_TARGET, ORG_TARGET],
    undefined,
    [PERSONAL_TARGET],
  );
  try {
    await waitForHomeGovernance(() => expect(repositoryRow()?.props.subtitle).toContain('alice/rye-orders'));
    expect(ownerSelect()).toBeTruthy();

    const items = ownerSelect()!.props.items as ReadonlyArray<{ id: string; title: string }>;
    expect(items.map((item) => item.title)).toEqual(['alice', 'acme-org']);
    expect(ownerSelect()!.props.selectedId).toBe(items[0]!.id);

    await act(async () => {
      ownerSelect()!.props.onSelect(items[1]!.id);
    });

    expect(ownerSelect()!.props.selectedId).toBe(items[1]!.id);
    expect(repositoryRow()?.props.subtitle).toContain('acme-org/rye-orders');

    await screen.pressByTestIdAsync('newApp.create');
    await waitForHomeGovernance(() => expect(createdInputs).toHaveLength(1));
    expect(createdInputs[0]?.repository).toMatchObject({
      providerKind: 'github',
      providerId: GITHUB_PROVIDER.id,
      providerBaseUrl: GITHUB_PROVIDER.baseUrl,
      owner: 'acme-org',
      name: 'rye-orders',
    });
  } finally {
    await screen.unmount();
    await fixture.dispose();
  }
});

it('returns to the name when the repository already exists and creates with the new name', async () => {
  const { fixture, screen, createdInputs, repositoryRow } = await openDescribeWithTargets(
    'https://new-app-name-taken.test', [PERSONAL_TARGET], undefined, undefined,
    { kind: 'partial', phase: 'publish', code: 'REMOTE_ALREADY_EXISTS', directory: '/home/alice/src/rye-orders' },
  );
  try {
    await waitForHomeGovernance(() => expect(repositoryRow()?.props.subtitle).toContain('alice/rye-orders'));
    await screen.pressByTestIdAsync('newApp.create');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.nameTaken')).toBeTruthy());
    expect(screen.findByTestId('newApp.retry')).toBeNull();
    expect(screen.findByTestId('newApp.nameField')?.props.value).toBe('Rye orders');

    await act(async () => { screen.changeTextByTestId('newApp.nameField', 'Rye orders two'); });
    expect(screen.findByTestId('newApp.nameTaken')).toBeNull();
    await screen.pressByTestIdAsync('newApp.create');
    await waitForHomeGovernance(() => expect(createdInputs).toHaveLength(2));
    expect(createdInputs[1]).toMatchObject({ destinationDirectoryName: 'rye-orders-two', repository: { name: 'rye-orders-two' } });
    expect(createdInputs[1]).not.toHaveProperty('resume');
    expect(createdInputs[1]?.requestKey).not.toBe(createdInputs[0]?.requestKey);
  } finally {
    await screen.unmount();
    await fixture.dispose();
  }
});

it('shows the checkout folder and offers no retry when starter clone readback was unconfirmed', async () => {
  const directory = '/home/alice/src/rye-orders';
  const { fixture, screen, createdInputs, repositoryRow } = await openDescribeWithTargets(
    'https://new-app-unconfirmed-checkout.test', [PERSONAL_TARGET], undefined, undefined,
    { kind: 'failed', phase: 'checkout', code: 'COMMAND_OUTCOME_UNKNOWN', directory },
  );
  try {
    await waitForHomeGovernance(() => expect(repositoryRow()?.props.subtitle).toContain('alice/rye-orders'));
    await screen.pressByTestIdAsync('newApp.create');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.unknown')).toBeTruthy());
    expect(screen.getTextContent()).toContain(directory);
    expect(screen.findByTestId('newApp.retry')).toBeNull();
    expect(createdInputs).toHaveLength(1);
  } finally {
    await screen.unmount();
    await fixture.dispose();
  }
});

it('omits the owner chooser when describePublishTargets returns a single target and submits that owner', async () => {
  const { fixture, screen, createdInputs, repositoryRow, ownerSelect } = await openDescribeWithTargets(
    'https://new-app-forge-owner-single.test',
    [PERSONAL_TARGET],
  );
  try {
    await waitForHomeGovernance(() => expect(repositoryRow()?.props.subtitle).toContain('alice/rye-orders'));
    expect(ownerSelect()).toBeUndefined();

    await screen.pressByTestIdAsync('newApp.create');
    await waitForHomeGovernance(() => expect(createdInputs).toHaveLength(1));
    expect(createdInputs[0]?.repository).toMatchObject({
      providerKind: 'github',
      owner: 'alice',
      name: 'rye-orders',
    });
  } finally {
    await screen.unmount();
    await fixture.dispose();
  }
});

it.each([
  ['static-website', 'when the gallery still lists the Starter'],
  ['withdrawn-website', 'when the gallery no longer lists the Starter'],
])('submits the reviewed Starter version for %s %s', async (itemId) => {
  const starter = { itemId, sourceId: 'starter-catalog', version: 'reviewed-1' };
  const { fixture, screen, createdInputs, repositoryRow } = await openDescribeWithTargets(
    `https://new-app-reviewed-${itemId}.test`, [PERSONAL_TARGET], starter,
  );
  try {
    await waitForHomeGovernance(() => expect(repositoryRow()?.props.subtitle).toContain('alice/rye-orders'));
    await screen.pressByTestIdAsync('newApp.create');
    await waitForHomeGovernance(() => expect(createdInputs).toHaveLength(1));
    expect(createdInputs[0]?.source).toEqual({ kind: 'starter', starterId: starter.itemId,
      sourceId: starter.sourceId, version: starter.version });
  } finally {
    await screen.unmount();
    await fixture.dispose();
  }
});
