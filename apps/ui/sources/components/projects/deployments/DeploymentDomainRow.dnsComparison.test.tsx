import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { DeploymentDomainsList, type DomainItem } from './DeploymentDomainRow';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
vi.mock('@/sync/store/hooks', () => ({
  useMachineDisplayNamesById: () => ({}),
}));

afterEach(() => {
  standardCleanup();
  vi.restoreAllMocks();
});

function mismatchRow(): DomainItem & { attached: boolean } {
  const domain = DeploymentDomainHeaderV1Schema.parse({
    v: 1,
    id: 'dom-api',
    environmentId: 'env-1',
    targetLinkId: 'link-1',
    revision: 3,
    state: 'warning',
    contentArtifactId: 'artifact-dom-api',
    contentHeaderVersion: 1,
    contentBodyVersion: 1,
    createdByAccountId: 'acct-1',
    createdAtMs: 1,
    updatedAtMs: 1,
    dnsHealth: {
      status: 'down',
      cause: {
        kind: 'dns',
        reason: 'dns_mismatch',
        vantage: 'sameMachine',
        observerMachineId: 'machine-1',
      },
      evidence: { v: 1, items: [{ source: { kind: 'alert', label: 'dns' }, author: { kind: 'process' },
        text: 'dns health check: down (dns_mismatch).' }] },
    },
  });
  return {
    domain,
    title: 'api.example.test',
    attached: true,
    content: {
      v: 1,
      hostname: 'api.example.test',
      target: { kind: 'native', service: 'web', containerPort: 3000 },
    } as DomainItem['content'],
  };
}

const ROW = 'project-deployments.environment.domains.dom-api';

// BAG Q9: the comparison opens beneath its row, the row's whole width, never inside the controls beside the host.
it('opens Points elsewhere beneath the address row: the check runs once and its answer fills the facts', async () => {
  const comparison = {
    expectedIpv4: '192.0.2.10',
    answered: { A: ['192.0.2.20', '192.0.2.21'], AAAA: ['2001:db8::7334'] },
  };
  const verify = vi.fn(async () => ({ revision: 3, comparison }));
  const screen = await renderScreen(
    <DeploymentDomainsList
      testID="domains"
      items={[mismatchRow()]}
      accountId="acct-1"
      serverId="srv-1"
      demand={{ mounted: true, visible: true, focused: true }}
      disabled={false}
      actions={{ verify, remove: vi.fn() }}
    />,
  );
  try {
    const facts = () =>
      screen.root.findAll(
        (node) =>
          node.props?.testID === 'deployment-domain-dns-comparison.facts' &&
          Array.isArray(node.props?.facts),
      );
    const toggle = () =>
      screen.root.findAll(
        (node) =>
          node.props?.testID === 'deployment-domain-dns-comparison' &&
          typeof node.props?.onPress === 'function',
      )[0]!;
    expect(facts()).toHaveLength(0);

    await act(async () => {
      toggle().props.onPress();
    });
    expect(verify).toHaveBeenCalledOnce();
    const peek = screen.root.findAll(
      (node) => node.props?.testID === `${ROW}:peek-body`,
    )[0];
    expect(peek).toBeDefined();
    const strip = facts()[0]!;
    // The strip is the peek's, not the controls slot's.
    expect(peek!.findAll((node) => node === strip)).toHaveLength(1);
    expect(
      (strip.props.facts as readonly { key: string; value: string }[]).map(
        (fact) => [fact.key, fact.value],
      ),
    ).toEqual([
      ['expected', 'A 192.0.2.10'],
      ['answered', 'A 192.0.2.20, 192.0.2.21 · AAAA 2001:db8::7334'],
      ['next', expect.any(String)],
    ]);

    await act(async () => {
      toggle().props.onPress();
    });
    await act(async () => {
      toggle().props.onPress();
    });
    // Reopening keeps the answer it already has instead of checking again.
    expect(verify).toHaveBeenCalledOnce();
  } finally {
    await screen.unmount();
  }
});
