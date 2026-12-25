import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';

import { createRootLayoutFeaturesResponse, renderScreen, standardCleanup } from '@/dev/testkit';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { createConnectedAccountDescriptorProjectionLoadingState } from '@/sync/domains/connectedServices/connectedAccountDescriptorProjection';
import { installConnectedAccountDescriptorProjection } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { storage } from '@/sync/domains/state/storageStore';

import { connectedServicesModuleState, installConnectedServicesCommonModuleMocks } from './connectedServicesTestHelpers';

installConnectedServicesCommonModuleMocks();

const initialState = storage.getState();
const emptyRegistry = createConnectedAccountDescriptorProjectionLoadingState('server-a');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');

function setOptionalFeatures(enabled: boolean) {
  primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({
    capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 }, credentialDelete: { revisionGuard: true } } },
    features: {
      providers: { enabled: false },
      connectedServices: { quotas: { enabled }, accountGroups: { enabled } },
      teams: { enabled: false, credentialResources: { enabled: false, externalApi: { enabled: false } } },
    },
  }) } });
}

function renderView(view: React.ReactElement) {
  return renderScreen(<InjectedAuthProvider credentials={null}>{view}</InjectedAuthProvider>);
}

describe('ConnectedServicesAgentSignInView sharing and legacy routing', () => {
  afterEach(() => {
    standardCleanup();
    vi.clearAllMocks();
    installConnectedAccountDescriptorProjection(emptyRegistry);
    resetServerFeaturesClientForTests();
    storage.setState(initialState, true);
  });

  it('renders provider state sharing rows from agent capabilities', async () => {
    setOptionalFeatures(true);
    const { ConnectedServicesAgentSignInView } = await import('./collection/ConnectedServicesAgentSignInView');
    const screen = await renderView(<ConnectedServicesAgentSignInView />);

    await screen.pressByTestIdAsync('connected-services-provider-state-sharing-toggle');

    expect(screen.findHostByTestId('connected-services-provider-state-sharing-backend-overrides')).not.toBeNull();
    expect(screen.findHostByTestId('connected-services-provider-state-sharing-agent-codex-state')).toBeNull();
    expect(screen.findHostByTestId('connected-services-provider-state-sharing-agent-pi-state')).toBeNull();
  });

  it('withholds legacy default-auth recovery without a projected qualified owner', async () => {
    setOptionalFeatures(true);
    installConnectedAccountDescriptorProjection({ ...emptyRegistry, status: 'ready' });
    storage.setState(state => ({
      profile: AccountProfileSchema.parse({ ...profileDefaults, connectedServicesV2: [{
        serviceId: 'anthropic', profiles: [{ profileId: 'work', status: 'needs_reauth', providerEmail: null }],
      }] }),
      settings: { ...state.settings, connectedServicesDefaultProfileByServiceId: { anthropic: 'work' } },
    }));
    const { Modal } = await import('@/modal');
    const { ConnectedServicesAgentSignInView } = await import('./collection/ConnectedServicesAgentSignInView');
    const screen = await renderView(<ConnectedServicesAgentSignInView />);
    const recovery = screen.findAllByTestId('settings-connected-services-default-auth-claude')
      .find(row => typeof row.props.onPress === 'function');
    if (recovery) expect(recovery.props.disabled).toBe(true);
    expect(screen.findHostByTestId('connected-services-provider-state-sharing-toggle')).not.toBeNull();
    expect(Modal.show).not.toHaveBeenCalled();
    expect(connectedServicesModuleState.routerPushSpy).not.toHaveBeenCalled();
    expect(Modal.alert).not.toHaveBeenCalled();
  });

  it('keeps provider state sharing settings available when optional Connected Accounts features are disabled', async () => {
    setOptionalFeatures(false);
    const { ConnectedServicesProviderStateSharingSettingsView } = await import('./ConnectedServicesProviderStateSharingSettings');
    const screen = await renderView(<ConnectedServicesProviderStateSharingSettingsView />);

    expect(screen.findHostByTestId('connected-services-provider-state-sharing-agent-codex-state')).not.toBeNull();
  });
});
