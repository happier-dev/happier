import { describe, expect, it } from 'vitest';
import type { PluginConnectedAccountAuthenticationModeV2 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';

import { connectedAccountSignInNeedsMachine, readConnectedAccountModePlacement } from './connectedAccountBrowserSignInMachineSupport';

// Only the fields the placement owner reads; the protocol resolver decides from them.
const mode = (id: string, extra: object): PluginConnectedAccountAuthenticationModeV2 =>
  ({ id, kind: 'manual', credentialKind: 'token', ...extra }) as unknown as PluginConnectedAccountAuthenticationModeV2;
const unreachable = [mode('oauth', { browserReachability: 'unreachable' }), mode('token', { browserReachability: 'unreachable' })];

describe('connected account sign-in placement', () => {
  it('moves every browser-unreachable method to a Machine on the web and none off it', () => {
    expect(readConnectedAccountModePlacement(unreachable, true)).toMatchObject({
      modeIds: [], machineRequiredModeIds: ['oauth', 'token'], browserRequiredModeIds: ['oauth', 'token'],
    });
    expect(readConnectedAccountModePlacement(unreachable, false)).toMatchObject({ modeIds: ['oauth', 'token'] });
    expect(readConnectedAccountModePlacement(unreachable, false).machineRequiredModeIds).toBeUndefined();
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
