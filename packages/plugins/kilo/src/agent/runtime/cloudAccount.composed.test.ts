import assert from 'node:assert/strict';
import { describe, expect, it, vi } from 'vitest';

import type { ConnectedAccountPortableAuthenticationContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { invokeConnectedAccountAuthenticationRuntime } from '../../../../../cli-common/src/connectedAccounts/authenticationRuntimeDispatcher.js';
import { createPluginRegistrationScope } from '../../../../../plugin-sdk/src/registration/scope.js';
import { derivePluginAccountContributionRegistrationRights } from '../../../../../protocol/src/plugins/contributions/catalog.js';
import { resolveConnectedAccountAuthenticationModeMachineRequirement } from '../../../../../protocol/src/connect/pluginConnectedAccountAuthenticationV2.js';

import { KILO_PLUGIN, PLUGIN_MANIFEST } from '../../manifest.js';

describe('Kilo Cloud key through the portable Connected Services form', () => {
  it('places Web sign-in on a Machine when the issuer blocks the browser preflight', () => {
    const declaration = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.find(row => row.id === 'kilo-cloud');
    const mode = declaration?.authentication.modes.find(candidate => candidate.id === 'token');
    assert.ok(mode);

    expect(resolveConnectedAccountAuthenticationModeMachineRequirement(mode, true)).toBe('browser_unreachable');
    expect(resolveConnectedAccountAuthenticationModeMachineRequirement(mode, false)).toBeNull();
  });

  it('stages only an eligible key and never saves the returned control token', async () => {
    const service = { pluginId: PLUGIN_MANIFEST.id, localId: 'kilo-cloud' };
    const declaration = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.find(row => row.id === service.localId);
    const artifact = declaration?.authentication.account;
    const descriptor = declaration?.authentication.modes.find(mode => mode.id === 'token');
    assert.ok(artifact && descriptor, 'Expected a Kilo Cloud portable manual form');
    const scope = createPluginRegistrationScope({
      pluginId: service.pluginId,
      rights: derivePluginAccountContributionRegistrationRights(PLUGIN_MANIFEST.contributes, artifact),
      target: { realm: 'account', ...artifact },
    });
    KILO_PLUGIN.activateAccount(scope.api, artifact);
    const registration = scope.commit().find(row => row.family === 'connectedAccountDescriptors' && row.localId === service.localId);
    assert.ok(registration?.family === 'connectedAccountDescriptors');
    const mode = registration.value.authentication.modes.token;
    const staged = new Map<string, string>();
    const issuer = vi.fn(async () => ({ status: 401, headers: {}, body: new Uint8Array() }));
    const http = createPluginHttpFixture({ request: issuer });
    const context = {
      plugin: { id: service.pluginId, version: PLUGIN_MANIFEST.version },
      contribution: { id: service.localId, qualifiedId: `${service.pluginId}/${service.localId}` },
      surface: 'ui', service, invokedAtMs: 1, signal: new AbortController().signal,
      attempt: { kind: 'connect', attemptId: 'kilo-cloud-fixture' },
      configuration: { target: { kind: 'attempt', service, attemptId: 'kilo-cloud-fixture', modeId: 'token' },
        revision: '1', values: {}, async getSecret() { return null; } },
      attemptCredentials: {
        async get(key: string) { return staged.get(key) ?? null; },
        async set(key: string, value: string) { staged.set(key, value); },
        async delete(key: string) { staged.delete(key); },
      },
      services: { http },
    } satisfies ConnectedAccountPortableAuthenticationContext;
    const submit = (token: string) => invokeConnectedAccountAuthenticationRuntime({
      mode, descriptor, context, operation: { kind: 'submitManual', fields: { token } },
      registerRawForRedaction() {}, async invokeCallback(work) { return work(); },
    });
    await expect(submit('refused-fixture-key')).resolves.toMatchObject({
      status: 'rejected', diagnostic: { code: 'kilo_cloud_invalid_token' },
    });
    expect(staged.size).toBe(0);

    issuer.mockResolvedValueOnce({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
      token: 'ephemeral-fixture-control-token', expiresAt: '2000-01-01T00:00:00.000Z',
    })) });
    await expect(submit('expired-control-token-fixture-key')).resolves.toMatchObject({
      status: 'unavailable', diagnostic: { code: 'kilo_cloud_invalid_response' },
    });
    expect(staged.size).toBe(0);

    issuer.mockResolvedValueOnce({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
      token: 'ephemeral-fixture-control-token', expiresAt: '2099-01-01T00:00:00.000Z',
    })) });
    const connected = await submit('eligible-fixture-key');
    expect(connected).toMatchObject({ status: 'connected', credentialKind: 'token' });
    expect(JSON.stringify(connected)).not.toMatch(/ephemeral-fixture-control-token|eligible-fixture-key/u);
    expect(staged).toEqual(new Map([['token', 'eligible-fixture-key']]));
    expect(issuer).toHaveBeenLastCalledWith(expect.objectContaining({
      url: 'https://kilo.ai/api/cloud-agent-next/token', method: 'POST', redirect: 'error',
      headers: expect.objectContaining({ authorization: 'Bearer eligible-fixture-key' }),
      body: new TextEncoder().encode('{}'),
    }), expect.anything());
  });
});
