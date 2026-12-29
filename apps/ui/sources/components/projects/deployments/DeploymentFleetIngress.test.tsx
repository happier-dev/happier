import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { DeploymentDomainReadItemV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { AccountProfileSchema } from '@happier-dev/protocol';
import { MachineReachabilityObservationV1Schema } from '@happier-dev/protocol/machines/reachability/machineReachabilityPostureV1';
import { MachinePrivateNetworkObservationV1Schema } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import type { DeploymentIngressV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import {
  createMachineFixture,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const routing = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => routing.module);

afterEach(() => standardCleanup());
const { DeploymentFleetIngress } = await import('./DeploymentFleetIngress');
const { SegmentedChoiceItem } =
  await import('@/components/ui/lists/SegmentedChoiceItem');
const { storage } = await import('@/sync/domains/state/storage');

const id = 'project-deployments.environment.settings.servers-build.ingress';

// Owner decision 2026-11-20 (connectors per Machine, 2772f2befeb): a Tunnel ingress offers a short count of connectors
// per Machine, saved through the same Environment update, defaulting to one.
it('saves the Tunnel connectors per Machine from a short choice, defaulting to one', async () => {
  const scope = { serverId: 'home', accountId: 'account' };
  storage.setState({ profileScope: scope });
  storage
    .getState()
    .applyMachines(
      [
        createMachineFixture({
          id: 'machine-a',
          installationId: 'installation-a',
        }),
        createMachineFixture({
          id: 'machine-b',
          installationId: 'installation-b',
        }),
      ],
      true,
      { sourceServerId: scope.serverId, sourceAccountId: scope.accountId },
    );
  const base = createDeploymentEnvironmentDetailV1();
  const detail = {
    ...base,
    content: {
      ...base.content,
      ingress: { kind: 'cloudflareTunnel' as const },
    },
    runtimeTargetLink: {
      ...base.targetLinks[0]!.targetLink,
      targetKind: 'ownServer',
      machines: ['machine-a', 'machine-b'],
    },
  };
  const updateEnvironment = vi.fn(async () => ({ ok: true as const }));
  const editing = {
    actions: { updateEnvironment },
    serverId: scope.serverId,
    review: { pendingId: null, request() {}, open() {} },
    onChanged: vi.fn(),
  };
  const screen = await renderScreen(
    <DeploymentFleetIngress
      detail={detail as never}
      editing={editing as never}
      machineName={(machineId) => machineId}
    />,
  );
  const choice = screen
    .findAllByType(SegmentedChoiceItem)
    .find((node) => node.props.testIDPrefix === `${id}.connectors`);
  expect(choice?.props.value).toBe('1');
  await screen.pressByTestIdAsync(`${id}.connectors:2`);
  expect(updateEnvironment).toHaveBeenCalledWith(detail.environment, {
    ingress: { kind: 'cloudflareTunnel', connectorsPerMachine: 2 },
  });
});

// Coordinator ruling 2026-11-22: the common case is one Machine behind a Tunnel; the same choice shows there.
it('offers the Tunnel connectors per Machine on a single-Machine Environment', async () => {
  const scope = { serverId: 'home', accountId: 'account' };
  storage.setState({ profileScope: scope });
  storage.getState().applyMachines([createMachineFixture({ id: 'machine-a', installationId: 'installation-a' })], true,
    { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
  const base = createDeploymentEnvironmentDetailV1();
  const detail = { ...base, content: { ...base.content, ingress: { kind: 'cloudflareTunnel' as const, connectorsPerMachine: 2 } },
    runtimeTargetLink: { ...base.targetLinks[0]!.targetLink, targetKind: 'ownServer', machines: ['machine-a'] } };
  const updateEnvironment = vi.fn(async () => ({ ok: true as const }));
  const editing = { actions: { updateEnvironment }, serverId: scope.serverId,
    review: { pendingId: null, request() {}, open() {} }, onChanged: vi.fn() };
  const screen = await renderScreen(<DeploymentFleetIngress detail={detail as never} editing={editing as never}
    machineName={machineId => machineId} />);
  const choice = screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testIDPrefix === `${id}.connectors`);
  expect(choice?.props.value).toBe('2');
  await screen.pressByTestIdAsync(`${id}.connectors:3`);
  expect(updateEnvironment).toHaveBeenCalledWith(detail.environment,
    { ingress: { kind: 'cloudflareTunnel', connectorsPerMachine: 3 } });
});

const cloudflareService = { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' } as const;
const fleetNetwork = MachinePrivateNetworkObservationV1Schema.parse({
  provider: { kind: 'builtin', id: 'tailscale' }, networkIdentity: 'fleet-network', displayName: null,
  dnsName: null, addresses: ['100.64.0.10'], state: 'ready', interfaceName: 'tailscale0',
  sourceRanges: ['100.64.0.0/10'], magicDnsEnabled: false,
});
const publicCaddy = {
  revision: 0, provider: { kind: 'builtin' as const, id: 'caddy' }, state: 'ready' as const, remedies: [],
  exposure: 'public' as const, inboundPorts: [{ port: 443, protocol: 'tcp' as const, exposure: 'public' as const }],
  https: { hostname: 'custom' as const, ports: [443], paths: true },
};

function setupEligibleEdgeFleet(scope: Readonly<{ serverId: string; accountId: string }>) {
  const reachability = (withEdge: boolean) => MachineReachabilityObservationV1Schema.parse({
    revision: 0, management: { daemon: 'ready', providers: [], publicSsh: 'unknown' },
    privateNetworks: [fleetNetwork], ingress: withEdge ? [publicCaddy] : [],
  });
  storage.getState().applyMachines([
    createMachineFixture({ id: 'machine-a', installationId: 'installation-a', daemonState: { reachability: reachability(false) } }),
    createMachineFixture({ id: 'machine-b', installationId: 'installation-b', daemonState: { reachability: reachability(true) } }),
  ], true, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
  const base = createDeploymentEnvironmentDetailV1();
  return {
    ...base,
    content: { ...base.content, ingress: undefined },
    runtimeTargetLink: {
      ...base.targetLinks[0]!.targetLink,
      targetKind: 'ownServer' as const,
      machines: ['machine-a', 'machine-b'],
      members: [
        { machineId: 'machine-a', installationId: 'installation-a', state: 'active' as const },
        { machineId: 'machine-b', installationId: 'installation-b', state: 'active' as const },
      ],
    },
  };
}

it('clears the erased edge from the picker and lets the manager choose another computer', async () => {
  const scope = { serverId: 'home', accountId: 'account-a' };
  const base = setupEligibleEdgeFleet(scope);
  const detail = { ...base, content: {
    ...base.content, ingress: { kind: 'edgeCaddy' as const, edgeMachineId: 'erased-edge' },
  } };
  const updateEnvironment = vi.fn(async () => ({ ok: true as const }));
  const editing = { actions: { updateEnvironment }, serverId: scope.serverId,
    review: { pendingId: null, request() {}, open() {} }, onChanged: vi.fn() };
  const { SessionMachineField } = await import('@/components/sessions/new/placement/SessionPlacementChips');
  const screen = await renderScreen(<DeploymentFleetIngress detail={detail as never} editing={editing as never}
    machineName={machineId => machineId} />);
  const picker = screen.findAllByType(SessionMachineField).find(node => node.props.testID === id)!;
  expect(picker.props.machineId).toBeNull();
  const replacement = picker.props.machines.find((machine: { id: string }) => machine.id === 'machine-b');
  await act(async () => { picker.props.onSelectMachine(replacement); });
  expect(updateEnvironment).toHaveBeenCalledWith(detail.environment, { ingress: { kind: 'edgeCaddy', edgeMachineId: 'machine-b' } });
});

function cloudflareProfileAccount(overrides: Record<string, unknown> = {}) {
  return {
    ref: { service: cloudflareService, accountId: 'cf-work' },
    status: 'connected' as const,
    authenticationModeId: 'token',
    revisionSemantics: 'revisioned' as const,
    credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
    configurationReady: true,
    configurationRevision: null,
    displayName: 'Work Cloudflare',
    scopes: ['Tunnel', 'DNS'],
    ...overrides,
  };
}

function fleetDomain(
  detail: { environment: { id: string }; runtimeTargetLink: { id: string } },
  zoneHostname = 'app.example.test',
): DeploymentDomainReadItemV1 {
  const hostname = 'app.example.test';
  return {
    domain: {
      v: 1, id: 'domain-app', environmentId: detail.environment.id, targetLinkId: detail.runtimeTargetLink.id,
      revision: 1, state: 'active', contentArtifactId: 'content-domain-app', contentHeaderVersion: 1,
      contentBodyVersion: 1, createdByAccountId: 'account-a', createdAtMs: 1, updatedAtMs: 1, observedAtMs: 1,
    },
    title: hostname,
    content: {
      hostname, target: { service: 'web', containerPort: 3000 },
      ingress: {
        provider: { kind: 'builtin', id: 'cloudflareNamed' },
        config: { hostname: zoneHostname, controller: {
          accountId: 'cf-vendor', zoneId: 'zone', connector: { imageRef: 'cloudflared', version: 'test' },
          tunnel: { kind: 'create', name: zoneHostname }, owned: [], dnsOwnership: [],
        } },
        credentialRefs: [{ purpose: 'tunnel.manage', credentialRef: {
          kind: 'connectedAccount', account: { service: cloudflareService, accountId: 'cf-work' },
        } }],
      },
      cloudflarePreparation: {
        tunnelId: 'prepared-tunnel',
        owned: [{ hostname: zoneHostname, expectedService: 'http://caddy' }],
        dnsOwnership: [{ hostname: zoneHostname, recordId: 'cloudflare-record' }],
      },
    },
  };
}

it('defaults a new eligible multi-server draft to cloudflareTunnel when the exact Account has a usable Cloudflare zone', async () => {
  const scope = { serverId: 'home', accountId: 'account-a' };
  storage.setState({
    profileScope: scope,
    profile: AccountProfileSchema.parse({ id: scope.accountId, connectedAccountsV4: [cloudflareProfileAccount()] }),
  });
  const detail = setupEligibleEdgeFleet(scope);
  const onChange = vi.fn();
  await renderScreen(
    <DeploymentFleetIngress
      detail={detail as never}
      editing={null}
      domains={[fleetDomain(detail)]}
      draft={{ serverId: scope.serverId, accountId: scope.accountId, value: undefined, onChange }}
      machineName={machineId => machineId}
    />,
  );
  expect(onChange).toHaveBeenCalledWith({ kind: 'cloudflareTunnel' });
});

it('preserves an explicit user selection over the usable Cloudflare zone default', async () => {
  const scope = { serverId: 'home', accountId: 'account-a' };
  storage.setState({
    profileScope: scope,
    profile: AccountProfileSchema.parse({ id: scope.accountId, connectedAccountsV4: [cloudflareProfileAccount()] }),
  });
  const detail = setupEligibleEdgeFleet(scope);
  const domains = [fleetDomain(detail)];
  const { SessionMachineField } = await import('@/components/sessions/new/placement/SessionPlacementChips');
  let latest: DeploymentIngressV1 | undefined;
  function StatefulDraft() {
    const [value, setValue] = React.useState<DeploymentIngressV1 | undefined>(undefined);
    latest = value;
    return <DeploymentFleetIngress
      detail={detail as never}
      editing={null}
      domains={domains}
      draft={{ serverId: scope.serverId, accountId: scope.accountId, value, onChange: setValue }}
      machineName={machineId => machineId}
    />;
  }
  const screen = await renderScreen(<StatefulDraft />);
  expect(latest).toEqual({ kind: 'cloudflareTunnel' });
  const picker = screen.findAllByType(SessionMachineField).find(node => node.props.testID === id)!;
  const edgeMachine = picker.props.machines.find((m: { id: string }) => m.id === 'machine-b');
  await act(async () => picker.props.onSelectMachine(edgeMachine));
  expect(latest).toEqual({ kind: 'edgeCaddy', edgeMachineId: 'machine-b' });
  // Profile update for the same exact Account does not overwrite explicit user selection.
  await act(async () => {
    storage.setState({
      profileScope: scope,
      profile: AccountProfileSchema.parse({ id: scope.accountId, connectedAccountsV4: [cloudflareProfileAccount({ displayName: 'Updated' })] }),
    });
  });
  expect(latest).toEqual({ kind: 'edgeCaddy', edgeMachineId: 'machine-b' });
});

it.each(['no zone', 'another hostname', 'another runtime link'] as const)(
  'defaults to the eligible edge when the Connected Account has Tunnel and DNS but the Domain has %s', async mode => {
    const scope = { serverId: 'home', accountId: 'account-a' };
    storage.setState({
      profileScope: scope,
      profile: AccountProfileSchema.parse({ id: scope.accountId, connectedAccountsV4: [cloudflareProfileAccount()] }),
    });
    const detail = setupEligibleEdgeFleet(scope);
    const zone = fleetDomain(detail, mode === 'another hostname' ? 'app.other.test' : undefined);
    const domains = [mode === 'another runtime link' ? { ...zone, domain: { ...zone.domain, targetLinkId: 'foreign-link' } }
      : mode === 'no zone' ? { ...zone, content: { hostname: zone.content.hostname, target: zone.content.target } } : zone];
    const onChange = vi.fn();
    await renderScreen(<DeploymentFleetIngress detail={detail as never} editing={null}
      domains={domains}
      draft={{ serverId: scope.serverId, accountId: scope.accountId, value: undefined, onChange }}
      machineName={machineId => machineId} />);
    expect(onChange).toHaveBeenCalledWith({ kind: 'edgeCaddy', edgeMachineId: 'machine-b' });
  },
);

it.each([
  ['no Cloudflare account', 'account-a', []],
  ['different Cloudflare connection', 'account-a', [cloudflareProfileAccount({ ref: { service: cloudflareService, accountId: 'cf-other' } })]],
  ['missing DNS zone scope', 'account-a', [cloudflareProfileAccount({ scopes: ['Tunnel'] })]],
  ['missing Tunnel scope', 'account-a', [cloudflareProfileAccount({ scopes: ['DNS'] })]],
  ['account needs reauth', 'account-a', [cloudflareProfileAccount({ status: 'needs_reauth' })]],
  ['configuration not ready', 'account-a', [cloudflareProfileAccount({ configurationReady: false })]],
  ['different Account loaded in profile', 'account-other', [cloudflareProfileAccount()]],
] as const)('falls back to eligible edgeCaddy when exact-Account Cloudflare zone is unavailable (%s)', async (_label, profileAccountId, connectedAccountsV4) => {
  const scope = { serverId: 'home', accountId: 'account-a' };
  storage.setState({
    profileScope: { serverId: scope.serverId, accountId: profileAccountId },
    profile: AccountProfileSchema.parse({ id: profileAccountId, connectedAccountsV4: [...connectedAccountsV4] }),
  });
  const detail = setupEligibleEdgeFleet(scope);
  const onChange = vi.fn();
  await renderScreen(
    <DeploymentFleetIngress
      detail={detail as never}
      editing={null}
      domains={[fleetDomain(detail)]}
      draft={{ serverId: scope.serverId, accountId: scope.accountId, value: undefined, onChange }}
      machineName={machineId => machineId}
    />,
  );
  expect(onChange).toHaveBeenCalledWith({ kind: 'edgeCaddy', edgeMachineId: 'machine-b' });
});

it('keeps single-Machine Environments without Tunnel ingress free of a multi-server ingress picker even with a usable Cloudflare zone', async () => {
  const scope = { serverId: 'home', accountId: 'account-a' };
  storage.setState({
    profileScope: scope,
    profile: AccountProfileSchema.parse({ id: scope.accountId, connectedAccountsV4: [cloudflareProfileAccount()] }),
  });
  storage.getState().applyMachines([createMachineFixture({ id: 'machine-a', installationId: 'installation-a' })], true,
    { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
  const base = createDeploymentEnvironmentDetailV1();
  const detail = {
    ...base,
    content: { ...base.content, ingress: undefined },
    runtimeTargetLink: { ...base.targetLinks[0]!.targetLink, targetKind: 'ownServer' as const, machines: ['machine-a'] },
  };
  const editing = {
    actions: { updateEnvironment: vi.fn(async () => ({ ok: true as const })) },
    serverId: scope.serverId,
    review: { pendingId: null, request() {}, open() {} },
    onChanged: vi.fn(),
  };
  const screen = await renderScreen(
    <DeploymentFleetIngress detail={detail as never} editing={editing as never} domains={[fleetDomain(detail)]}
      machineName={machineId => machineId} />,
  );
  expect(screen.findAllByTestId(id)).toHaveLength(0);
});
