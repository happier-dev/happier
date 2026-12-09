import { describe, expect, it } from 'vitest';
import type { ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { connectedAccountRuntime } from './account.js';
import { forbiddenResponse, personalUserResponse, teamId, teamResponse } from './fixtures/accountPlanResponses.js';

const service = { pluginId: 'happier.machine.vercel', localId: 'vercel-account' } as const;

function readContext(response: unknown, status = 200, values: { teamId?: string } = { teamId }, responseSequence?: readonly unknown[], modeId = 'token'): { context: ConnectedAccountReadContext; requests: string[] } {
  const requests: string[] = [];
  let responseIndex = 0;
  const context = {
    plugin: { id: service.pluginId, version: '0.0.0' },
    contribution: { id: service.localId, qualifiedId: `${service.pluginId}/${service.localId}` },
    surface: 'background' as const,
    invokedAtMs: 1_000,
    signal: new AbortController().signal,
    account: { service, accountId: teamId },
    configuration: { target: { kind: 'account' as const, account: { service, accountId: teamId }, modeId },
      revision: 'revision-1', values, async getSecret() { return null; } },
    credentials: { async get() { return 'token'; } },
    services: { http: { async request(request: { url: string }) {
      requests.push(request.url);
      const body = responseSequence?.[responseIndex++] ?? response;
      return { status, finalUrl: request.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
    } } },
  } as unknown as ConnectedAccountReadContext;
  return { context, requests };
}

describe('Vercel account plan quota', () => {
  it('maps a documented billing plan from the selected team response', async () => {
    const { context, requests } = readContext(teamResponse('pro'));
    const result = await connectedAccountRuntime.quota?.(context);
    expect(result).toMatchObject({ planLabel: 'Pro' });
    expect(requests).toEqual([`https://api.vercel.com/v2/teams/${teamId}`]);
  });

  it('reports the selected OAuth team plan in its organization scope without Gateway credit meters', async () => {
    const { context, requests } = readContext(teamResponse('flex'), 200, { teamId }, undefined, 'oauth');
    await expect(connectedAccountRuntime.quota?.(context)).resolves.toEqual({ observedAtMs: 1_000, providerOrganizationId: teamId, planLabel: 'Flex', limits: [] });
    expect(requests).toEqual([`https://api.vercel.com/v2/teams/${teamId}`]);
  });

  it('does not attest a different team returned by the plan endpoint', async () => {
    const { context } = readContext({ ...teamResponse('pro'), id: 'team_other' });
    await expect(connectedAccountRuntime.quota?.(context)).resolves.toEqual({ observedAtMs: 1_000, planLabel: null, limits: [] });
  });

  it('uses a personal account defaultTeamId only after the documented user response supplies it', async () => {
    const { context, requests } = readContext({}, 200, {}, [personalUserResponse, teamResponse('hobby')]);
    await expect(connectedAccountRuntime.quota?.(context)).resolves.toMatchObject({ planLabel: 'Hobby' });
    expect(requests).toEqual(['https://api.vercel.com/v2/user', `https://api.vercel.com/v2/teams/${teamId}`]);
  });

  it('never falls back to the default team for a sign-in without a granted team', async () => {
    const { context, requests } = readContext({}, 200, {}, [personalUserResponse, teamResponse('hobby')], 'oauth');
    await expect(connectedAccountRuntime.quota?.(context)).resolves.toMatchObject({ planLabel: null });
    expect(requests).toEqual([]);
  });

  it.each([
    { name: 'unmapped plan', body: teamResponse('custom'), status: 200 },
    { name: 'unmapped plan matching an inherited property', body: teamResponse('constructor'), status: 200 },
    { name: 'denied response', body: forbiddenResponse, status: 403 },
  ])('returns no plan label for $name', async ({ body, status }) => {
    const { context, requests } = readContext(body, status);
    await expect(connectedAccountRuntime.quota?.(context)).resolves.toMatchObject({ observedAtMs: 1_000, planLabel: null });
    expect(requests).toEqual([`https://api.vercel.com/v2/teams/${teamId}`]);
  });
});
