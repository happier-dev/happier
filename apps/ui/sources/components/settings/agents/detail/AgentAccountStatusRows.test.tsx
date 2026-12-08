import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { ConnectedAccountUiProjectionEntryV1Schema } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installConnectedAccountDescriptorProjection } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import {
  advanceConnectedAccountDescriptorProjectionState,
  createConnectedAccountDescriptorProjectionLoadingState,
} from '@/sync/domains/connectedServices/connectedAccountDescriptorProjection';

vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
      pathname: '/settings/agents/relay',
      params: { agentId: 'relay' },
    }).module,
);
vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
// The consent dialog is a platform boundary: answer it by pressing the next scripted button.
const dialog = vi.hoisted(() => ({ answers: [] as string[], messages: [] as Array<string | undefined> }));
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      renderCustomModals: true,
      spies: {
        alertAsync: async (_title, message, buttons) => {
          dialog.messages.push(message);
          const answer = dialog.answers.shift();
          buttons?.find((button) => button.text === answer)?.onPress?.();
        },
      },
    }).module,
);

const daemon = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(daemon);
const account = createProviderSettingsAccountHarness();
const { AgentAccountStatusRows } = await import('./AgentAccountStatusRows');
const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
const { ModalProvider } = await import('@/modal');
const { storage } = await import('@/sync/domains/state/storage');
const { t } = await import('@/text');

const AGENT = 'agent:acme.agent.relay/relay';
const CONSENT_SERVICE = { pluginId: 'acme.agent.relay', localId: 'relay-account' } as const;
const PLAIN_SERVICE = { pluginId: 'acme.agent.plain', localId: 'plain-account' } as const;
const NOTICE = 'Reads usage from the relay account service.';
const CONSENT_KEY = 'acme.agent.relay/relay-account';
const PLAIN_KEY = 'acme.agent.plain/plain-account';
const ROW = 'settings.agents.detail.accountStatus';

function descriptor(service: typeof CONSENT_SERVICE | typeof PLAIN_SERVICE, consent: boolean) {
  return ConnectedAccountUiProjectionEntryV1Schema.parse({
    id: service.localId, pluginId: service.pluginId, serviceId: service.localId,
    provenance: 'external', sourceKind: 'plugin', title: service.localId,
    authentication: { defaultModeId: 'oauth', modes: [{ id: 'oauth', kind: 'oauthDeviceCode', outcomeReconciliation: 'none' }] },
    capabilities: ['usage'], availability: { state: 'available', reason: 'enabled' }, diagnostics: [],
    ...(consent ? { accountStatusConsent: {
      notice: { key: 'relay.accountStatusNotice', fallback: NOTICE },
      learnMoreUrl: 'https://relay.example.test/faq',
    } } : {}),
  });
}

function rows(services: readonly (typeof CONSENT_SERVICE | typeof PLAIN_SERVICE)[]) {
  return (
    <ModalProvider>
      <ItemGroup>
        <AgentAccountStatusRows
          agentTargetKey={AGENT}
          compatibilityTargetKeys={[]}
          declarations={services.map((service) => ({ service }))}
          accountSettingsAvailable
        />
      </ItemGroup>
    </ModalProvider>
  );
}

beforeEach(async () => {
  await account.restore({
    accountId: 'account-status-owner',
    serverIdentityId: 'srv_account_status',
    machines: [],
    waivedActions: ['settings.set'],
  });
  installConnectedAccountDescriptorProjection(advanceConnectedAccountDescriptorProjectionState(
    createConnectedAccountDescriptorProjectionLoadingState('account-status-test'),
    { kind: 'ready', descriptors: [descriptor(CONSENT_SERVICE, true), descriptor(PLAIN_SERVICE, false)], conflicts: [] },
  ));
});
afterEach(async () => {
  dialog.answers = [];
  dialog.messages = [];
  standardCleanup();
  daemon.reset();
  await account.reset();
});

describe('Agent settings · Read account usage', () => {
  it('starts a consent service off and turns it on only after its consent dialog is continued', async () => {
    const screen = await renderScreen(rows([CONSENT_SERVICE]));
    expect(screen.findByTestId(`${ROW}.switch`)?.props.value).toBe(false);

    dialog.answers = [t('common.cancel')];
    await act(async () => {
      await screen.findByTestId(`${ROW}.switch`)?.props.onValueChange(true);
    });
    expect(dialog.messages).toEqual([NOTICE]);
    expect(storage.getState().settings.connectedServicesAccountUsageReadsByServiceIdV1[CONSENT_KEY]).not.toBe(true);
    expect(screen.findByTestId(`${ROW}.switch`)?.props.value).toBe(false);

    dialog.answers = [t('common.continue')];
    await act(async () => {
      await screen.findByTestId(`${ROW}.switch`)?.props.onValueChange(true);
    });
    await waitForHomeGovernance(() =>
      expect(storage.getState().settings.connectedServicesAccountUsageReadsByServiceIdV1[CONSENT_KEY]).toBe(true),
    );
    // Turning it off needs no consent.
    await act(async () => {
      await screen.findByTestId(`${ROW}.switch`)?.props.onValueChange(false);
    });
    expect(dialog.messages).toHaveLength(2);
    await waitForHomeGovernance(() =>
      expect(storage.getState().settings.connectedServicesAccountUsageReadsByServiceIdV1[CONSENT_KEY]).toBe(false),
    );
  });

  it('starts a usage reader without a consent declaration on, and turns it off without a dialog', async () => {
    const screen = await renderScreen(rows([PLAIN_SERVICE]));
    expect(screen.findByTestId(`${ROW}.switch`)?.props.value).toBe(true);
    await act(async () => {
      await screen.findByTestId(`${ROW}.switch`)?.props.onValueChange(false);
    });
    expect(dialog.messages).toEqual([]);
    await waitForHomeGovernance(() =>
      expect(storage.getState().settings.connectedServicesAccountUsageReadsByServiceIdV1[PLAIN_KEY]).toBe(false),
    );
  });

  it('offers one switch per service when the Agent draws on several', async () => {
    const screen = await renderScreen(rows([PLAIN_SERVICE, CONSENT_SERVICE]));
    expect(screen.findByTestId(`${ROW}.${PLAIN_KEY}.switch`)?.props.value).toBe(true);
    expect(screen.findByTestId(`${ROW}.${CONSENT_KEY}.switch`)?.props.value).toBe(false);
  });
});
