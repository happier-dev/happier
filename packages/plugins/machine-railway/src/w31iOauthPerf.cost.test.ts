import { describe, expect, it } from 'vitest';
import type {
  ConnectedAccountAuthenticationContext,
  ConnectedAccountCredentialStore,
  ConnectedAccountMutationContext,
} from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { connectedAccountRuntime } from './account.js';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe('machine-railway OAuth concurrency cost contracts (W31-I)', () => {
  it('runs post-exchange identify + selectConfiguration concurrently and stages credentials concurrently in complete()', async () => {
    const attemptStore = new Map<string, string>([['oauthClientId', 'client-1']]);
    let inFlightSets = 0;
    let peakConcurrentSets = 0;
    const attemptCredentials: ConnectedAccountCredentialStore = {
      async get(key) { return attemptStore.get(key) ?? null; },
      async set(key, value) {
        inFlightSets += 1;
        peakConcurrentSets = Math.max(peakConcurrentSets, inFlightSets);
        await delay(15);
        inFlightSets -= 1;
        attemptStore.set(key, value);
      },
      async delete(key) { attemptStore.delete(key); },
    };

    let postExchangeInFlight = 0;
    let peakPostExchangeHttp = 0;
    const context = {
      signal: new AbortController().signal,
      configuration: {
        target: { modeId: 'oauth' },
        values: { workspaceId: 'ws-1', projectId: 'proj-1', environmentId: 'env-1' },
      },
      credentials: attemptCredentials,
      stagedCredentials: attemptCredentials,
      attemptCredentials,
      services: {
        http: {
          async request(request: HttpRequest) {
            if (request.url.endsWith('/oauth/token')) {
              return {
                status: 200,
                finalUrl: request.url,
                headers: {},
                body: new TextEncoder().encode(JSON.stringify({
                  token_type: 'Bearer',
                  access_token: 'tok-1',
                  refresh_token: 'ref-1',
                  expires_in: 3600,
                })),
              };
            }
            postExchangeInFlight += 1;
            peakPostExchangeHttp = Math.max(peakPostExchangeHttp, postExchangeInFlight);
            await delay(20);
            postExchangeInFlight -= 1;

            if (request.url.endsWith('/oauth/me')) {
              return {
                status: 200,
                finalUrl: request.url,
                headers: {},
                body: new TextEncoder().encode(JSON.stringify({
                  sub: 'user-1',
                  name: 'Test User',
                  email: 'user@example.test',
                })),
              };
            }
            const reqText = new TextDecoder().decode(request.body as Uint8Array);
            const parsed = JSON.parse(reqText) as { query: string };
            let data: unknown;
            if (parsed.query.includes('externalWorkspaces')) {
              data = { externalWorkspaces: [{ id: 'ws-1', name: 'Workspace 1', projects: [{ id: 'proj-1', name: 'Project 1' }] }] };
            } else if (parsed.query.includes('workspaces')) {
              data = { me: { workspaces: [{ id: 'ws-1', name: 'Workspace 1' }] } };
            } else if (parsed.query.includes('projects(workspaceId:')) {
              data = { projects: { edges: [{ node: { id: 'proj-1', name: 'Project 1' } }], pageInfo: { endCursor: null, hasNextPage: false } } };
            } else {
              data = { project: { environments: { edges: [{ node: { id: 'env-1', name: 'production' } }], pageInfo: { endCursor: null, hasNextPage: false } } } };
            }
            return {
              status: 200,
              finalUrl: request.url,
              headers: {},
              body: new TextEncoder().encode(JSON.stringify({ data })),
            };
          },
        },
      },
    } as unknown as ConnectedAccountAuthenticationContext;

    const mode = connectedAccountRuntime.authentication.modes.oauth;
    if (mode?.kind !== 'oauthAuthorizationCode') throw new Error('OAuth mode missing');

    const result = await mode.complete(
      { code: 'auth-code', state: 'st', callbackUrl: 'https://home.test/cb', pkceVerifier: 'verifier-1' },
      context,
    );

    expect(result).toMatchObject({
      status: 'connected',
      displayName: 'Test User',
      providerIdentity: { accountId: 'user-1', organizationId: 'ws-1', email: 'user@example.test' },
    });
    // identify (/oauth/me) overlaps with selectConfiguration (listGrantedWorkspaces + listGrantedProjectWorkspaces).
    expect(peakPostExchangeHttp).toBeGreaterThanOrEqual(3);
    // token, refreshToken, expiresAtMs, subject, displayName, email staged concurrently.
    expect(peakConcurrentSets).toBeGreaterThanOrEqual(5);
    expect(attemptStore.get('token')).toBe('tok-1');
    expect(attemptStore.get('refreshToken')).toBe('ref-1');
    expect(attemptStore.get('subject')).toBe('user-1');
    expect(attemptStore.get('displayName')).toBe('Test User');
    expect(attemptStore.get('email')).toBe('user@example.test');
  });

  it('reads retained credentials concurrently and stages rotated credentials concurrently in refresh()', async () => {
    const data = new Map<string, string>([
      ['oauthClientId', 'client-1'],
      ['refreshToken', 'refresh-1'],
      ['subject', 'user-1'],
      ['displayName', 'Test User'],
      ['email', 'user@example.test'],
    ]);
    const staged = new Map<string, string>();
    let inFlightGets = 0;
    let peakConcurrentGets = 0;
    let inFlightSets = 0;
    let peakConcurrentSets = 0;

    const context = {
      signal: new AbortController().signal,
      configuration: {
        target: { modeId: 'oauth' },
        values: { workspaceId: 'ws-1', projectId: 'proj-1', environmentId: 'env-1' },
      },
      credentials: {
        async get(key: string) {
          inFlightGets += 1;
          peakConcurrentGets = Math.max(peakConcurrentGets, inFlightGets);
          await delay(15);
          inFlightGets -= 1;
          return data.get(key) ?? null;
        },
        async set() {},
        async delete() {},
      },
      stagedCredentials: {
        async get() { return null; },
        async set(key: string, value: string) {
          inFlightSets += 1;
          peakConcurrentSets = Math.max(peakConcurrentSets, inFlightSets);
          await delay(15);
          inFlightSets -= 1;
          staged.set(key, value);
        },
        async delete() {},
      },
      services: {
        http: {
          async request(request: HttpRequest) {
            return {
              status: 200,
              finalUrl: request.url,
              headers: {},
              body: new TextEncoder().encode(JSON.stringify({
                token_type: 'Bearer',
                access_token: 'tok-2',
                refresh_token: 'ref-2',
                expires_in: 3600,
              })),
            };
          },
        },
      },
    } as unknown as ConnectedAccountMutationContext;

    const result = await connectedAccountRuntime.refresh(context);
    expect(result).toMatchObject({ status: 'connected', displayName: 'Test User' });
    expect(peakConcurrentGets).toBeGreaterThanOrEqual(5);
    expect(peakConcurrentSets).toBeGreaterThanOrEqual(3);
    expect(Object.fromEntries(staged)).toMatchObject({ token: 'tok-2', refreshToken: 'ref-2' });
  });
});
