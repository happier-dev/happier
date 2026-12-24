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
vi.mock('@/sync/store/hooks', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/sync/store/hooks')>(),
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

// BAG Q9 (lab siaR3-q9a): DNS, route and HTTPS read as three marks under the host, the row's actions follow its
// readiness at its end (Check again while it needs a look, Copy and Open once it serves), and the state is never cut.
it('says DNS, route and HTTPS apart on an address that needs a look, and Copy and Open on one that serves', async () => {
  const { t } = await import('@/text');
  const serving = mismatchRow();
  const servingRow = { ...serving, title: 'demo.example.test', domain: { ...serving.domain, id: 'dom-live', state: 'active' as const,
    dnsHealth: { status: 'up' as const, cause: { kind: 'dns' as const, reason: 'dns_ready', vantage: 'sameMachine', observerMachineId: 'machine-1' },
      evidence: serving.domain.dnsHealth!.evidence } },
    content: { ...serving.content, hostname: 'demo.example.test' } } as DomainItem & { attached: boolean };
  const screen = await renderScreen(
    <DeploymentDomainsList
      testID="domains"
      items={[mismatchRow(), servingRow]}
      accountId="acct-1"
      serverId="srv-1"
      demand={{ mounted: true, visible: true, focused: true }}
      disabled={false}
      actions={{ verify: vi.fn(async () => undefined), remove: vi.fn(), checkAgain: vi.fn() }}
    />,
  );
  try {
    const ids = screen.root.findAll((node) => typeof node.props?.testID === 'string').map((node) => node.props.testID as string);
    // Three marks, one per readiness step: the name is the failing one.
    expect(ids).toEqual(expect.arrayContaining([`${ROW}.readiness.dns`, `${ROW}.readiness.route`, `${ROW}.readiness.https`]));
    expect(screen.getTextContent()).toContain(t('projects.deployments.editors.domainReadinessRoute'));
    // Check again is the row's end action, never a control stacked under the host.
    const controls = screen.root.findAll((node) => node.props?.testID === `${ROW}.checkAgain`);
    expect(controls.length).toBeGreaterThan(0);
    // A serving address offers Copy and Open, and no marks.
    expect(ids).toEqual(expect.arrayContaining(['project-deployments.environment.domains.dom-live.address.copy',
      'project-deployments.environment.domains.dom-live.address.open']));
    expect(ids).not.toContain('project-deployments.environment.domains.dom-live.readiness.dns');
    // The needs-a-look row keeps no State column that could cut its word.
    expect(screen.getTextContent()).not.toContain(t('projects.deployments.editors.domainColumnState'));
  } finally {
    await screen.unmount();
  }
});
