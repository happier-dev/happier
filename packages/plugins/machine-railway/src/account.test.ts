import { describe, expect, it } from 'vitest';
import type { ConnectedAccountAuthenticationContext, ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { connectedAccountRuntime, nativeFetch } from './account.js';

function boundary(status = 200, response: unknown = { data: { me: { id: 'account-one', name: 'Owner', email: 'owner@example.test' } } },
  reply?: (query: string) => unknown) {
  const staged: string[] = [];
  const calls: { url: string; headers?: Readonly<Record<string, string>> }[] = [];
  const context = { signal: new AbortController().signal, configuration: { target: { modeId: 'token' }, values: {} },
    credentials: { get: async () => 'private-token' }, attemptCredentials: { set: async (_key: string, value: string) => { staged.push(value); } },
    services: { http: { request: async (request: { url: string; headers?: Readonly<Record<string, string>>; body?: Uint8Array }) => {
      calls.push(request);
      const body = reply ? reply(JSON.parse(new TextDecoder().decode(request.body)).query) : response;
      return { status, finalUrl: request.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
    } } },
  };
  return { context, staged, calls };
}
describe('Railway Account token authentication', () => {
  it('connects and checks health using the workspace identity granted by a workspace token', async () => {
    const b = boundary(200, undefined, query => query.includes('apiToken {')
      ? { data: { apiToken: { workspaces: [{ id: 'workspace-one', name: 'Team workspace' }] } } }
      : { errors: [{ message: 'Not Authorized', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] });
    const mode = connectedAccountRuntime.authentication!.modes.token!;
    if (mode.kind !== 'manual') throw new Error('Expected token authentication');
    const connected = { status: 'connected', displayName: 'Team workspace',
      providerIdentity: { accountId: 'workspace-one', email: null, organizationId: 'workspace-one' } };
    expect(await mode.complete({ fields: { token: 'private-token' } }, b.context as unknown as ConnectedAccountAuthenticationContext))
      .toMatchObject(connected);
    expect(b.staged).toEqual(['private-token']);
    expect(await connectedAccountRuntime.status(b.context as unknown as ConnectedAccountReadContext)).toMatchObject(connected);
  });
  it('verifies before staging the token and distinguishes credentials from vendor outages', async () => {
    const b = boundary();
    const complete = connectedAccountRuntime.authentication!.modes.token!;
    if (complete.kind !== 'manual') throw new Error('Expected token authentication');
    expect(await complete.complete({ fields: { token: ' private-token ' } }, b.context as unknown as ConnectedAccountAuthenticationContext)).toMatchObject({ status: 'connected' });
    expect(b.staged).toEqual(['private-token']);
    expect(await connectedAccountRuntime.status(boundary(401).context as unknown as ConnectedAccountReadContext)).toMatchObject({ status: 'reconnectRequired' });
    expect(await connectedAccountRuntime.status(boundary(503).context as unknown as ConnectedAccountReadContext)).toMatchObject({ status: 'unavailable' });
    expect(await connectedAccountRuntime.status(boundary(429).context as unknown as ConnectedAccountReadContext))
      .toMatchObject({ status: 'unavailable', failureClass: 'rateLimit' });
    const bad = boundary();
    expect(await complete.complete({ fields: { token: 'bad\r\ntoken' } }, bad.context as unknown as ConnectedAccountAuthenticationContext)).toMatchObject({ status: 'rejected' });
    expect(bad.calls).toHaveLength(0);
    expect(bad.staged).toEqual([]);
  });
  it('does not stage on GraphQL denial or malformed identity even when HTTP is successful', async () => {
    const mode = connectedAccountRuntime.authentication!.modes.token!;
    if (mode.kind !== 'manual') throw new Error('Expected token authentication');
    for (const response of [
      { errors: [{ message: 'Not Authorized', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] },
      { data: { me: null } },
      { data: { me: { id: 'account-one' } }, errors: [{ message: 'private-token' }] },
    ]) {
      const b = boundary(200, response);
      const result = await mode.complete({ fields: { token: 'private-token' } }, b.context as unknown as ConnectedAccountAuthenticationContext);
      expect(result.status).not.toBe('connected');
      expect(b.staged).toEqual([]);
      expect(JSON.stringify(result)).not.toContain('private-token');
    }
  });
  it('injects a captured purpose at the HTTP boundary and materializes only declared vendor origins', async () => {
    const b = boundary();
    await nativeFetch(b.context)('https://backboard.railway.com/graphql/v2');
    expect(b.calls[0]).toMatchObject({ credentialBinding: { kind: 'connectedAccountPurpose', purpose: 'cloud-api', origin: 'https://backboard.railway.com', method: 'GET', headerNames: ['authorization'] } });
    expect(new Headers(b.calls[0]?.headers).has('authorization')).toBe(false);
    expect(await connectedAccountRuntime.materialize({ kind: 'httpHeaders', origin: 'https://backboard.railway.com', headerNames: ['authorization'] }, b.context as unknown as ConnectedAccountReadContext)).toEqual({ kind: 'httpHeaders', headers: { authorization: 'Bearer private-token' } });
    await expect(connectedAccountRuntime.materialize({ kind: 'httpHeaders', origin: 'https://unrelated.example', headerNames: ['authorization'] }, b.context as unknown as ConnectedAccountReadContext)).rejects.toThrow();
  });
  it('redacts credential-store failures as the existing typed credential refusal', async () => {
    const b = boundary();
    b.context.credentials.get = async () => { throw new Error('private-store-detail'); };
    await expect(connectedAccountRuntime.materialize({ kind: 'httpHeaders', origin: 'https://backboard.railway.com', headerNames: ['authorization'] },
      b.context as unknown as ConnectedAccountReadContext)).rejects.toMatchObject({ code: 'credential_unavailable', message: 'credential_unavailable' });
    expect(b.calls).toHaveLength(0);
  });
});
