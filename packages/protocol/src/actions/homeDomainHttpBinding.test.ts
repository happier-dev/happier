import { describe, expect, it } from 'vitest';
import { z } from 'zod/mini';

import { bindHomeDomainHttpRequestV1, readHomeDomainConfirmedRollbackV1 } from './homeDomainHttpBinding.js';
import { bindHomeDomainActionHttpRequestV1 } from './homeDomainActionFamily.js';
import { DeleteSessionOrganizationTagRequestSchema } from '../sessions/organization/mutations.js';
import { SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, SessionOrganizationBatchRequestV1Schema } from '../sessions/organization/batch.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { getActionSpec } from './actionSpecs.js';
import { USAGE_PRICE_ACTION_IDS } from '../usage/usageActionIdsV1.js';

describe('Home-domain HTTP binding', () => {
  it.each([
    [USAGE_PRICE_ACTION_IDS.get, 'GET', '/v1/account/usage/prices', undefined],
    [USAGE_PRICE_ACTION_IDS.refresh, 'POST', '/v1/account/usage/prices/refresh', {}],
  ] as const)('binds the declared native price request for %s', (actionId, method, path, body) => {
    const spec = getActionSpec(actionId);
    expect(spec.serverTransport).toBeDefined();
    expect(bindHomeDomainHttpRequestV1({ transport: spec.serverTransport!, inputSchema: spec.inputSchema, input: {} }))
      .toEqual({ method, path, body });
  });
  it('binds set-shaped credential discovery through the original Action while retaining finite Team reads', () => {
    expect(bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', { teamIds: ['team-a', 'team-b'] })).toEqual({
      method: 'POST', path: '/v1/teams/credential-resources/entitled/discover',
      body: { teamIds: ['team-a', 'team-b'], limit: 50 },
    });
    expect(bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', { teamId: 'team-a' })).toEqual({
      method: 'POST', path: '/v1/teams/credential-resources/entitled/list', body: { teamId: 'team-a', limit: 50 },
    });
    expect(() => bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', {
      teamId: 'team-a', teamIds: ['team-b'],
    })).toThrow();
  });
  it('binds only the reviewed reclaim identity and notice through the closed Home Action', () => {
    const input = { accountId: 'person/one', username: 'held_name', reason: 'Impersonation', notice: 'Contact this Home operator.' };
    expect(bindHomeDomainActionHttpRequestV1('home.public_profiles.handle_reclaim', input)).toEqual({
      method: 'POST', path: '/v1/home/public-profiles/person%2Fone/handle-reclaim',
      body: { username: 'held_name', reason: 'Impersonation', notice: 'Contact this Home operator.' },
    });
    expect(() => bindHomeDomainActionHttpRequestV1('home.public_profiles.handle_reclaim', { ...input, isAdmin: true })).toThrow();
    expect(() => bindHomeDomainActionHttpRequestV1('home.public_profiles.handle_reclaim', { ...input, reason: ' ' })).toThrow();
    expect(() => bindHomeDomainActionHttpRequestV1('home.public_profiles.handle_reclaim', { ...input, notice: '' })).toThrow();
  });
  it('recognizes only the exact confirmed transaction rollback response', () => {
    const body = { error: 'database_transaction_conflict_exhausted', statusCode: 503 };
    expect(readHomeDomainConfirmedRollbackV1(503, body)).toEqual({
      code: 'database_transaction_conflict_exhausted',
      details: body,
    });
    expect(readHomeDomainConfirmedRollbackV1(500, body)).toBeNull();
    expect(readHomeDomainConfirmedRollbackV1(503, { ...body, statusCode: 500 })).toBeNull();
    expect(readHomeDomainConfirmedRollbackV1(503, { ...body, extra: true })).toBeNull();
    // A deadline can retain an earlier ambiguous commit; it is not rollback proof.
    expect(readHomeDomainConfirmedRollbackV1(503, { error: 'database_transaction_timeout', statusCode: 503 })).toBeNull();
  });

  it('preserves a timeout only when the transaction owner explicitly confirms rollback', () => {
    const body = { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' };
    expect(readHomeDomainConfirmedRollbackV1(503, body)).toEqual({ code: body.error, details: body });
    expect(readHomeDomainConfirmedRollbackV1(500, body)).toBeNull();
    expect(readHomeDomainConfirmedRollbackV1(503, { ...body, transactionOutcome: 'unknown' })).toBeNull();
    expect(readHomeDomainConfirmedRollbackV1(503, { ...body, extra: true })).toBeNull();
  });

  it('keeps organization deletion identities in the body required by the existing HTTP routes', () => {
    const tag = bindHomeDomainActionHttpRequestV1('session.tags.delete', { tagId: 'tag/a' });
    expect(tag.path).toBe('/v2/session-organization/tags/tag%2Fa');
    expect(DeleteSessionOrganizationTagRequestSchema.parse(tag.body)).toEqual({
      tagId: 'tag/a', assignmentBehavior: 'removeAssignments',
    });
  });

  it('binds a Session-list Action input to the one organization batch body', () => {
    const inputSchema = z.strictObject({ sessionIds: z.array(z.string()), pinned: z.boolean(), serverId: z.optional(z.string()) });
    const bound = bindHomeDomainHttpRequestV1({
      transport: { method: 'POST', path: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, sessionBatchOp: 'pin' },
      inputSchema,
      input: { sessionIds: ['s-1', 's-2'], pinned: true, serverId: 'home-a' },
    });
    expect(bound).toEqual({ method: 'POST', path: '/v2/session-organization/batch',
      body: { sessionIds: ['s-1', 's-2'], op: { kind: 'pin', request: { pinned: true } } } });
    expect(SessionOrganizationBatchRequestV1Schema.parse(bound.body)).toEqual(bound.body);
  });

  const schema = z.strictObject({
    v: z.literal(1),
    teamId: z.string(),
    sourceId: z.string(),
    limit: z.optional(z.number().check(z.int())),
    query: z.optional(z.string()),
  });

  it('binds exact path parameters and remaining GET input as a query', () => {
    expect(bindHomeDomainHttpRequestV1({
      transport: { method: 'GET', path: '/v1/teams/:teamId/directory-sources/:sourceId/groups' },
      inputSchema: schema,
      input: { v: 1, teamId: 'team/a', sourceId: 'source b', limit: 25, query: 'R&D' },
    })).toEqual({
      method: 'GET',
      path: '/v1/teams/team%2Fa/directory-sources/source%20b/groups?limit=25&query=R%26D',
      body: undefined,
    });
  });

  it('keeps existing unbound POST input intact and rejects missing path values', () => {
    const input = { v: 1, teamId: 'team_1', sourceId: 'source_1' };
    expect(bindHomeDomainHttpRequestV1({
      transport: { method: 'POST', path: '/v1/teams/action' },
      inputSchema: schema,
      input,
    })).toEqual({ method: 'POST', path: '/v1/teams/action', body: input });
    expect(() => bindHomeDomainHttpRequestV1({
      transport: { method: 'GET', path: '/v1/teams/:missing' },
      inputSchema: schema,
      input,
    })).toThrow('missing');
  });

  it.each([false, true] as const)('binds native optional fields to the same JSON bytes that HTTP signs (retained path fields: %s)', preserve => {
    const bound = bindHomeDomainHttpRequestV1({ transport: { method: 'POST', path: '/v1/teams/:teamId/action',
      ...(preserve ? { preservePathFieldsInBody: true as const } : {}) }, inputSchema: schema,
      input: { v: 1, teamId: 'team_1', sourceId: 'source_1', query: undefined } });
    expect(createCanonicalJsonSigningInput(bound.body)).toBe(createCanonicalJsonSigningInput({
      v: 1, ...(preserve ? { teamId: 'team_1' } : {}), sourceId: 'source_1',
    }));
  });
});
