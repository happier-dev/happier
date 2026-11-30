import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { useDeploymentDomainIngressFields, type DomainIngressInspection } from './DeploymentDomainIngressFields';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('./useFirstConnection', () => ({
  useFirstConnection: () => ({ missing: false, connect: vi.fn() }),
}));
vi.mock('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser', () => ({
  ConnectedAccountPurposeTargetChooser: (props: { onChange: (target: unknown, meta: unknown) => void }) => {
    (globalThis as Record<string, unknown>).__testChooserOnChange = props.onChange;
    return null;
  },
}));

afterEach(() => {
  standardCleanup();
  delete (globalThis as Record<string, unknown>).__testChooserOnChange;
});

it('eliminates duplicate selections-read (2 -> 1) when initial response already carries tunnel choices for matched zone (Providers #10-UI)', async () => {
  const credentialRef = {
    service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' },
    accountId: 'work',
  };
  const defaults = {
    accountId: 'cf-account',
    connector: { imageRef: 'cloudflare/cloudflared:2026.10.0', version: '2026.10.0' },
  };
  const tunnelSelection = {
    provider: { kind: 'builtin', id: 'cloudflareNamed' },
    config: {
      hostname: 'app.example.test',
      controller: {
        accountId: 'cf-account',
        zoneId: 'zone-0',
        connector: defaults.connector,
        tunnel: { kind: 'adopt', tunnelId: 'tunnel-0', name: 'Existing Tunnel' },
        owned: [],
        dnsOwnership: [],
      },
    },
    credentialRefs: [{ purpose: 'tunnel.manage', credentialRef: { kind: 'connectedAccount', account: credentialRef } }],
  };
  const createSelection = {
    ...tunnelSelection,
    config: {
      ...tunnelSelection.config,
      controller: {
        ...tunnelSelection.config.controller,
        tunnel: { kind: 'create', name: 'app.example.test' },
      },
    },
  };

  const inspect = vi.fn<DomainIngressInspection>(async () => ({
    ok: true as const,
    value: {
      kind: 'ready',
      defaults,
      zones: [{ zoneId: 'zone-0', name: 'example.test' }],
      options: [{ label: 'Existing Tunnel', selection: tunnelSelection }],
      createOption: { label: 'app.example.test', selection: createSelection },
      connectorDiscovery: { kind: 'unavailable', reason: 'connector_discovery_unavailable' },
    },
  }));

  let latestSelected: unknown = undefined;
  function Form() {
    const result = useDeploymentDomainIngressFields({
      hostname: 'app.example.test',
      busy: false,
      enabled: true,
      inspect,
    });
    latestSelected = result.selection;
    return result.fields;
  }

  const screen = await renderScreen(<Form />);
  try {
    await act(async () => {
      const onChange = (globalThis as Record<string, unknown>).__testChooserOnChange as
        | ((target: unknown, meta: unknown) => void)
        | undefined;
      onChange?.({ kind: 'account', account: credentialRef }, null);
    });

    await screen.pressByTestIdAsync('project-deployments.environment.domains.add.ingress.zones.read');

    // Only 1 selections-read call (not 2!), and the default createOption is selected immediately.
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(latestSelected).toEqual(createSelection);
  } finally {
    await screen.unmount();
  }
});
