import { describe, expect, it } from 'vitest';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { PluginConnectedAccountDescriptorContributionV2Schema, type PluginConnectedAccountAuthenticationModeV2 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';

import { connectedAccountSignInNeedsMachine, readConnectedAccountBrowserSignInMachineSupport, readConnectedAccountModePlacement, readConnectedAccountSignInMachineSupport } from './connectedAccountBrowserSignInMachineSupport';

// Only the fields the placement owner reads; the protocol resolver decides from them.
const mode = (id: string, extra: object): PluginConnectedAccountAuthenticationModeV2 =>
  ({ id, kind: 'manual', credentialKind: 'token', ...extra }) as unknown as PluginConnectedAccountAuthenticationModeV2;
const unreachable = [mode('oauth', { browserReachability: 'unreachable' }), mode('token', { browserReachability: 'unreachable' })];

describe('connected account browser sign-in Machine support', () => {
  const machine = (happyCliVersion: string | null, extra: NonNullable<Parameters<typeof createMachineFixture>[0]> = {}) => createMachineFixture({
    metadata: happyCliVersion ? { ...createMachineFixture().metadata!, happyCliVersion } : null, ...extra });

  it('asks for an update only when the version is known to be too old, else waits for the Machine to say what it supports', () => {
    expect(readConnectedAccountBrowserSignInMachineSupport(machine('0.2.10'))).toBe('cli_update_required');
    // A daemon that just reconnected has not published its sign-in support yet.
    for (const version of ['0.3.0', '0.3.0-dev.12', null]) {
      expect(readConnectedAccountBrowserSignInMachineSupport(machine(version, { operationProtocolCapabilities: {} })))
        .toBe('connected_account_browser_sign_in_machine_reconnecting');
    }
    expect(readConnectedAccountBrowserSignInMachineSupport(machine('0.3.0', {
      operationProtocolCapabilities: { connectedAccountAuthentication: { protocolVersions: [1] } } }))).toBe('supported');
  });
});

describe('connected account sign-in on a Restricted Machine', () => {
  const capable: NonNullable<Parameters<typeof createMachineFixture>[0]> = { operationProtocolCapabilities: { connectedAccountAuthentication: { protocolVersions: [1] } } };

  it.each([true, false])('names the Restricted Machine whatever else it supports (browser method: %s)', browserRequired => {
    for (const extra of [capable, { operationProtocolCapabilities: {} }]) {
      expect(readConnectedAccountSignInMachineSupport(createMachineFixture({ ...extra, accessClass: 'restricted' }), browserRequired))
        .toBe('connected_account_sign_in_machine_restricted');
    }
    expect(readConnectedAccountSignInMachineSupport(createMachineFixture({ ...capable, accessClass: 'full' }), browserRequired)).toBe('supported');
  });

  it('asks only a browser method for browser sign-in support', () => {
    const quiet = createMachineFixture({ operationProtocolCapabilities: {} });
    expect(readConnectedAccountSignInMachineSupport(quiet, false)).toBe('supported');
    expect(readConnectedAccountSignInMachineSupport(quiet, true)).not.toBe('supported');
  });
});

describe('connected account sign-in placement', () => {
  it('moves every browser-unreachable method to a Machine on the web and none off it', () => {
    expect(readConnectedAccountModePlacement(unreachable, true)).toMatchObject({
      modeIds: [], machineRequiredModeIds: ['oauth', 'token'], browserRequiredModeIds: ['oauth', 'token'],
    });
    expect(readConnectedAccountModePlacement(unreachable, false)).toMatchObject({ modeIds: ['oauth', 'token'] });
    expect(readConnectedAccountModePlacement(unreachable, false).machineRequiredModeIds).toBeUndefined();
  });

  it('keeps Boat OAuth in the browser and routes its API key to a Machine', async () => {
    const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/machine-boat/src/manifest');
    const { modes } = PluginConnectedAccountDescriptorContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.[0]).authentication;

    expect(readConnectedAccountModePlacement(modes, true)).toMatchObject({
      modeIds: ['oauth'],
      machineRequiredModeIds: ['token'],
      machineUnavailableCode: 'connected_account_browser_sign_in_machine_unavailable',
    });
    const native = readConnectedAccountModePlacement(modes, false);
    expect(native.modeIds).toEqual(['token', 'oauth']);
    expect(native.machineRequiredModeIds).toBeUndefined();
  });

  it('says a service needs a Machine only when no method runs without one', () => {
    const account = { artifactId: 'connected-account-authentication', exportName: 'activate' };
    expect(connectedAccountSignInNeedsMachine({ account, modes: unreachable }, true)).toBe(true);
    expect(connectedAccountSignInNeedsMachine({ account, modes: unreachable }, false)).toBe(false);
    expect(connectedAccountSignInNeedsMachine({ account, modes: [...unreachable, mode('key', {})] }, true)).toBe(false);
    expect(connectedAccountSignInNeedsMachine({ modes: unreachable }, true)).toBe(false);
    expect(connectedAccountSignInNeedsMachine(undefined, true)).toBe(false);
  });
});
