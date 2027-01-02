import { describe, expect, it } from 'vitest';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { DeploymentTargetPreparationBaseV1ProtocolSchema } from '@happier-dev/plugin-sdk';
import type {
  ConnectedAccountAuthenticationContext,
  ConnectedAccountCredentialStore,
  ConnectedAccountMutationContext,
  ConnectedAccountReadContext,
} from '@happier-dev/plugin-sdk/connected-accounts';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { HttpResponse } from '@happier-dev/plugin-sdk/http';
import {
  refreshSupabaseOAuth,
  revokeSupabaseOAuth,
  supabaseOAuthMode,
} from './connectedAccounts/oauth.js';
import { supabaseConnectedAccountRuntime } from './connectedAccounts/runtime.js';
import { run } from './data/operations.js';

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10));

function jsonReply(status: number, body: unknown): HttpResponse {
  return {
    status,
    finalUrl: '',
    headers: { 'content-type': 'application/json' },
    body: new TextEncoder().encode(JSON.stringify(body)),
  };
}

function trackedStore(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  let readInFlight = 0;
  let readPeak = 0;
  let writeInFlight = 0;
  let writePeak = 0;
  const store: ConnectedAccountCredentialStore = {
    async get(key) {
      readInFlight += 1;
      readPeak = Math.max(readPeak, readInFlight);
      await tick();
      readInFlight -= 1;
      return values.get(key) ?? null;
    },
    async set(key, value) {
      writeInFlight += 1;
      writePeak = Math.max(writePeak, writeInFlight);
      await tick();
      writeInFlight -= 1;
      values.set(key, value);
    },
    async delete(key) {
      values.delete(key);
    },
  };
  return {
    values,
    store,
    getReadPeak: () => readPeak,
    getWritePeak: () => writePeak,
    resetPeaks: () => { readPeak = 0; writePeak = 0; },
  };
}

describe('deployment-supabase perf cost contracts', () => {
  it('stages OAuth grant keys in 1 parallel wave and overlaps reads in refresh/revoke/health', async () => {
    const callbackUrl = 'https://happier-qa.example/oauth/callback';
    const pendingClient = JSON.stringify({
      clientId: 'client-1',
      clientSecret: 'secret-1',
      redirectUri: callbackUrl,
    });
    const attempt = trackedStore({ oauthPendingClient: pendingClient });
    const http = createPluginHttpFixture({
      async request(req) {
        if (req.url === 'https://api.supabase.com/v1/oauth/token') {
          return { ...jsonReply(200, {
            access_token: 'access-new',
            refresh_token: 'refresh-new',
            expires_in: 3600,
            token_type: 'Bearer',
            scope: 'organizations:read projects:read',
          }), finalUrl: req.url };
        }
        if (req.url === 'https://api.supabase.com/v1/organizations') {
          return { ...jsonReply(200, [{ slug: 'acme', name: 'Acme' }]), finalUrl: req.url };
        }
        if (req.url === 'https://api.supabase.com/v1/oauth/revoke') {
          return { status: 204, finalUrl: req.url, headers: {}, body: new Uint8Array() };
        }
        throw new Error(`Unexpected request: ${req.method} ${req.url}`);
      },
    });

    const authContext = {
      signal: new AbortController().signal,
      services: { http },
      configuration: {
        target: { kind: 'attempt' as const, attemptId: 'a1', service: { pluginId: 'happier.deploy.supabase', localId: 'supabase' }, modeId: 'oauth' },
        revision: '1',
        values: {},
        async getSecret() { return null; },
      },
      attemptCredentials: attempt.store,
      async stageAccountConfiguration() {},
    } as unknown as ConnectedAccountAuthenticationContext;

    const completed = await supabaseOAuthMode.complete(
      { code: 'auth-code', callbackUrl, state: 'state-1', pkceVerifier: 'verifier' },
      authContext,
    );
    expect(completed.status).toBe('connected');
    // stageGrant writes 4 keys concurrently (BEFORE: writePeak === 1, 4 serial writes).
    expect(attempt.getWritePeak()).toBe(4);

    // Refresh overlaps getSecret('oauthClientSecret') + get('refreshToken') + get('scopes').
    let sharedReadInFlight = 0;
    let sharedReadPeak = 0;
    const creds = new Map<string, string>([
      ['token', 'access-1'],
      ['refreshToken', 'refresh-1'],
      ['expiresAtMs', String(Date.now() + 600_000)],
      ['scopes', JSON.stringify(['organizations:read'])],
    ]);
    const staged = trackedStore();
    const sharedCredentials: ConnectedAccountCredentialStore = {
      async get(key) {
        sharedReadInFlight += 1;
        sharedReadPeak = Math.max(sharedReadPeak, sharedReadInFlight);
        await tick();
        sharedReadInFlight -= 1;
        return creds.get(key) ?? null;
      },
      async set(key, value) { creds.set(key, value); },
      async delete(key) { creds.delete(key); },
    };
    const mutationContext = {
      signal: new AbortController().signal,
      services: { http },
      configuration: {
        target: { kind: 'account' as const, account: { service: { pluginId: 'happier.deploy.supabase', localId: 'supabase' }, accountId: 'acme' }, modeId: 'oauth' },
        revision: '1',
        values: { organizationSlug: 'acme', oauthClientId: 'client-1', oauthRedirectUri: callbackUrl },
        async getSecret(key: string) {
          sharedReadInFlight += 1;
          sharedReadPeak = Math.max(sharedReadPeak, sharedReadInFlight);
          await tick();
          sharedReadInFlight -= 1;
          return key === 'oauthClientSecret' ? 'secret-1' : null;
        },
      },
      credentials: sharedCredentials,
      stagedCredentials: staged.store,
    } as unknown as ConnectedAccountMutationContext;

    const refreshed = await refreshSupabaseOAuth(mutationContext);
    expect(refreshed.status).toBe('connected');
    // BEFORE: sharedReadPeak === 1 (3 serial reads), staged.writePeak === 1 (4 serial writes).
    expect(sharedReadPeak).toBe(3);
    expect(staged.getWritePeak()).toBe(4);

    // Revoke overlaps getSecret('oauthClientSecret') + get('refreshToken').
    sharedReadPeak = 0;
    const revoked = await revokeSupabaseOAuth(mutationContext as unknown as ConnectedAccountReadContext);
    expect(revoked.status).toBe('remoteRevoked');
    expect(sharedReadPeak).toBe(2);

    // Health in OAuth mode overlaps get('token') + get('expiresAtMs').
    sharedReadPeak = 0;
    const health = await supabaseConnectedAccountRuntime.status(mutationContext as unknown as ConnectedAccountReadContext);
    expect(health.status).toBe('connected');
    expect(sharedReadPeak).toBe(2);
  });

  it('overlaps project and branches GETs during projects-link for a child branch while keeping project refusal authoritative', async () => {
    const credentialRef = { service: { pluginId: 'happier.deploy.supabase', localId: 'supabase' }, accountId: 'connected' };
    const prep = DeploymentTargetPreparationBaseV1ProtocolSchema.parse({
      v: 1,
      serverId: 'home',
      environmentId: 'env-1',
      expectedRevision: 1,
      credentialRef,
      credentialPrincipal: {
        kind: 'account',
        accountId: 'owner',
        purpose: { consumer: { pluginId: credentialRef.service.pluginId, localId: 'projects-link' }, purpose: 'deploy-manage' },
        target: { kind: 'account', account: credentialRef },
      },
      providerAccountId: 'org-example',
      providerEnvironment: { kind: 'native', selection: { branchId: 'child-branch-ref' } },
    });

    let inFlight = 0;
    let peakInFlight = 0;
    const http = createPluginHttpFixture({
      async request(req) {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await tick();
        inFlight -= 1;
        if (req.url === 'https://api.supabase.com/v1/projects/parent-ref') {
          return {
            ...jsonReply(200, {
              ref: 'parent-ref',
              organization_slug: 'org-example',
              name: 'Example',
              status: 'ACTIVE_HEALTHY',
            }),
            finalUrl: req.url,
          };
        }
        if (req.url === 'https://api.supabase.com/v1/projects/parent-ref/branches') {
          return {
            ...jsonReply(200, [{
              id: 'branch-1',
              project_ref: 'child-branch-ref',
              parent_project_ref: 'parent-ref',
              name: 'preview',
              persistent: false,
              preview_project_status: 'ACTIVE_HEALTHY',
            }]),
            finalUrl: req.url,
          };
        }
        throw new Error(`Unexpected request: ${req.method} ${req.url}`);
      },
    });

    const context = {
      signal: new AbortController().signal,
      services: { http },
    } as unknown as PluginAccountActionContext;

    const result = await run('projects-link', { ...prep, projectRef: 'parent-ref' }, context);
    expect(result).toMatchObject({
      state: 'provisioned',
      ready: true,
      providerIdentity: {
        providerAccountId: 'org-example',
        providerResourceId: 'parent-ref',
        providerEnvironment: 'child-branch-ref',
      },
    });
    // Both independent GETs overlap (BEFORE: peakInFlight === 1, 2 serial HTTP round-trips).
    expect(peakInFlight).toBe(2);

    // Project read refusal stays authoritative even if the concurrent branches GET fails faster with 500.
    const failingHttp = createPluginHttpFixture({
      async request(req) {
        if (req.url === 'https://api.supabase.com/v1/projects/parent-ref') {
          await tick();
          return { ...jsonReply(403, { message: 'forbidden' }), finalUrl: req.url };
        }
        return { ...jsonReply(500, { message: 'boom' }), finalUrl: req.url };
      },
    });
    await expect(
      run('projects-link', { ...prep, projectRef: 'parent-ref' }, {
        signal: new AbortController().signal,
        services: { http: failingHttp },
      } as unknown as PluginAccountActionContext),
    ).rejects.toMatchObject({ code: 'deployment_platform_key_refused' });
  });
});
