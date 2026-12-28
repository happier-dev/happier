import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
const account = createProviderSettingsAccountHarness();
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { storage } = await import('@/sync/domains/state/storage');
const { useDeploymentDomainIngressFields } = await import('./DeploymentDomainIngressFields');

afterEach(async () => { standardCleanup(); await account.reset(); });

it.each([false, true])('uses the Environment Home credential inventory while the focused Home is empty (DNS only: %s)', async (dnsRecordsOnly) => {
  await account.restore({ accountId: 'focused-domain-account', machines: [] });
  const focused = storage.getState().profileScope;
  const serverId = await account.addHome({ name: 'Domain Home', serverUrl: 'https://domain-home.test',
    accountId: 'environment-domain-account', currentAccount: true,
    features: createRootLayoutFeaturesResponse({ capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 } } } }) });
  const context = await captureLazyActionAccountContext(serverId);
  const credential = { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' },
    accountId: '35f1d8ec-633c-4bda-9e0d-7055ac95b8af' };
  account.home.answer(serverId, '/v1/account/profile', { body: AccountProfileSchema.parse({
    id: 'environment-domain-account', connectedAccountsV4: [{ ref: credential, status: 'connected',
      authenticationModeId: 'api-token', revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      configurationReady: true, configurationRevision: null, displayName: 'Domain Home Cloudflare', scopes: [] }],
  }) });
  function Form() {
    const input = { accountLifetime: context.accountLifetime, hostname: 'app.example.test', busy: false, enabled: true, dnsRecordsOnly };
    const fields = useDeploymentDomainIngressFields(input);
    return fields.fields;
  }
  const screen = await renderScreen(<Form />);
  try {
    await vi.waitFor(() => {
      expect(screen.findByTestId('project-deployments.environment.domains.add.ingress.account')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.environment.domains.add.ingress.connect')).toBeNull();
    });
    expect(storage.getState().profileScope).toEqual(focused);
  } finally { await screen.unmount(); context.dispose(); }
});
