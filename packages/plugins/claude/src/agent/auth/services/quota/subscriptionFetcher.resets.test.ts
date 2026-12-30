import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildConnectedServiceCredentialRecord } from '@happier-dev/protocol';
import { createClaudeSubscriptionQuotaFetcher } from './subscriptionFetcher.js';
import { claudeSubscriptionConnectedAccountRuntime } from '../../../../connectedAccounts/claudeSubscriptionRuntime.js';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { PLUGIN_MANIFEST } from '../../../../manifest.js';
import { PluginError } from '@happier-dev/plugin-sdk';

const now = Date.parse('2026-10-11T12:00:00Z');
const signal = new AbortController().signal;
const record = buildConnectedServiceCredentialRecord({ now, serviceId: 'claude-subscription', profileId: 'work', kind: 'oauth', expiresAt: now + 60000,
 oauth: { accessToken: 'test-token', refreshToken: 'refresh', idToken: null, scope: 'user:inference user:profile user:sessions:claude_code', tokenType: null, providerAccountId: 'account-not-organization', providerEmail: null, raw: null } });
function usage(overrides: Record<string, unknown> = {}) {
 return { five_hour: { utilization: 100 }, cedar_ember: { eligible: true, next_grant_id: 'promo', cooldown_until: null, grants: [{ id: 'promo', resets_left: 2, resets_total: 3, starts_at: '2026-01-01T00:00:00Z', ends_at: '2027-01-01T00:00:00Z', usable_now: true, paused: false, clears: ['five_hour', 'seven_day'] }] }, juniper_tide: { eligible: false }, ...overrides };
}
function network(payload = usage(), post: unknown = { result: 'reset' }, profile: unknown = { account: { uuid: 'account-not-organization' }, organization: { uuid: 'organization-123' } }) {
 const requests: Array<{ url: string; method: string; headers: Headers; body: unknown }> = [];
 const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const request = { url: String(url), method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : undefined };
  requests.push(request);
  if (request.method === 'POST') { if (post instanceof Error) throw post; if (post instanceof Response) return post.clone(); return new Response(JSON.stringify(post), { status: 200 }); }
  if (request.url.endsWith('/profile')) return new Response(JSON.stringify(profile), { status: 200 });
  return new Response(JSON.stringify(request.url.includes('cedar_ember=1') ? payload : { five_hour: { utilization: 70 }, extra_usage: { is_enabled: true, used_credits: 20, monthly_limit: 100 } }), { status: 200 });
 });
 vi.stubGlobal('fetch', fetch);
 return { requests, fetch };
}
beforeEach(() => vi.spyOn(Date, 'now').mockReturnValue(now));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
describe('Claude reset HTTP vertical', () => {
 it('keeps the limits the successful reset reply actually cleared', async () => {
  network(usage(), { result: 'reset', cleared: ['seven_day_opus', 'five_hour', 'seven_day_opus'] });
  const result = await claudeSubscriptionConnectedAccountRuntime.recoveryCredits!.consume(
   { idempotencyKey: 'account-scoped-operation', providerCreditId: 'promo' }, context());
  expect(result).toEqual({ status: 'consumed', clearedProviderLimitIds: ['five_hour', 'seven_day_opus'] });
 });
 it('reads ordinary meters and saved grants in one usage request in the legacy adapter', async () => {
  const { requests } = network(usage({ extra_usage: { is_enabled: true, used_credits: 20, monthly_limit: 100 } }));
  const fetcher = createClaudeSubscriptionQuotaFetcher({ userAgent: 'claude-cli/2.1.296 (external, cli)' });
  const snapshot = await fetcher.loadQuota({ record, now, signal });
  expect(snapshot?.meters.find(m => m.meterId === 'extra_usage')?.used).toBe(20);
  expect(snapshot?.recoveryCredits).toMatchObject({ availableCount: 2, totalCount: 3, credits: [{ id: 'promo', status: 'available' }] });
  expect(snapshot?.recoveryCreditDetails?.promo).toEqual({ remainingCount: 2, appliesToProviderLimitIds: ['five_hour', 'seven_day'] });
  expect(requests.filter(r => r.url.includes('/oauth/usage')).map(r => r.url)).toEqual(['https://api.anthropic.com/api/oauth/usage?cedar_ember=1&at_wall=1']);
 });
 it('redeems the freshly selected provider grant using the organization and stable UUID', async () => {
  const { requests } = network();
  const fetcher = createClaudeSubscriptionQuotaFetcher({ userAgent: 'claude-cli/2.1.296 (external, cli)' });
  expect(fetcher.consumeRecoveryCredit).toBeTypeOf('function');
  await expect(fetcher.consumeRecoveryCredit({ record, now, signal, idempotencyKey: 'account-scoped-operation', providerCreditId: 'promo' })).resolves.toBe('consumed');
  expect(requests.filter(r => r.method === 'POST')).toHaveLength(1);
  expect(requests.at(-1)).toMatchObject({ url: 'https://api.anthropic.com/api/organizations/organization-123/reset_rate_limits', body: { program: 'cedar_ember', grant_id: 'promo', request_id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/) } });
 });
});

function context(identity?: Readonly<{ accountId: string; organizationId: string }>) {
 const values = new Map([['accessToken', 'test-token'], ['scopes', JSON.stringify(['user:inference', 'user:sessions:claude_code'])],
  ...(identity ? [['providerAccountId', identity.accountId], ['organizationUuid', identity.organizationId]] : [])]);
 const account = { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'work' };
 // Public host service/credential boundaries are supplied; all provider logic remains real.
 return { account, configuration: { target: { kind: 'account', account, modeId: 'oauth' }, revision: 'r1', values: {}, async getSecret() { return null; } }, signal,
 credentials: { async get(key: string) { return values.get(key) ?? null; }, async set() {}, async delete() {} },
 services: { exec: { agentCli: { async checkReadiness() { return { launchable: [{ agentId: 'claude', version: '2.1.296' }] }; } } }, http: { async request(request: { url: string; method?: string; headers?: Record<string,string>; body?: Uint8Array }, options?: { signal?: AbortSignal }) {
  const response = await globalThis.fetch(request.url, { method: request.method, headers: request.headers, body: request.body ? new TextDecoder().decode(request.body) : undefined, signal: options?.signal });
  return { status: response.status, finalUrl: request.url, headers: Object.fromEntries(response.headers.entries()), body: new Uint8Array(await response.arrayBuffer()) };
 } } } } as Parameters<NonNullable<ConnectedAccountRuntime['quota']>>[0];
}
function adapter(kind: 'legacy' | 'qualified') {
 const provider = createClaudeSubscriptionQuotaFetcher({ userAgent: 'claude-cli/2.1.296 (external, cli)' });
 return {
  async consume(providerCreditId = 'promo', providerLimitIds?: readonly string[]) {
   const request = { idempotencyKey: 'account-scoped-operation', providerCreditId, providerLimitIds };
   return kind === 'legacy' ? provider.consumeRecoveryCredit({ ...request, record, now, signal })
     : (await claudeSubscriptionConnectedAccountRuntime.recoveryCredits!.consume(request, context())).status;
  },
  async read() { return kind === 'legacy' ? (await provider.loadQuota({ record, now, signal }))?.recoveryCredits
    : claudeSubscriptionConnectedAccountRuntime.recoveryCredits!.read(context()); },
 };
}
it('uses fresh exhaustion when the automatic Session request names a model', async () => {
 const payload = usage({ five_hour: null, seven_day: { utilization: 100, provider_limit_id: 'provider-seven-day' } });
 payload.cedar_ember.grants[0].clears = ['provider-seven-day'];
 const { requests } = network(payload);
 const result = await adapter('qualified').consume('promo', ['claude-sonnet-4-6']);
 expect(result).toBe('consumed');
 expect(requests.filter(request => request.method === 'POST')).toHaveLength(1);
});
describe.each(['legacy', 'qualified'] as const)('%s real HTTP reset adapter', kind => {
 it.each([
  { duplicate: false, otherLimit: false, expected: 'consumed' },
  { duplicate: true, otherLimit: false, expected: 'consumed' },
  { duplicate: true, otherLimit: true, expected: 'not_available' },
 ])('treats a duplicate account week as one reset blocker (duplicate=$duplicate, otherLimit=$otherLimit)', async ({ duplicate, otherLimit, expected }) => {
  const resetsAt = '2026-10-15T00:00:00Z';
  const payload = usage({
   five_hour: otherLimit ? { utilization: 100 } : null,
   seven_day: { utilization: 100, resets_at: resetsAt },
   ...(duplicate ? { limits: [{ kind: 'weekly_all', group: 'weekly', percent: 100, resets_at: resetsAt, scope: null }] } : {}),
  });
  payload.cedar_ember.grants[0].clears = ['seven_day'];
  const { requests } = network(payload);
  expect(await adapter(kind).consume('promo', ['seven_day'])).toBe(expected);
  expect(requests.filter(request => request.method === 'POST')).toHaveLength(expected === 'consumed' ? 1 : 0);
 });
 it.each([{ target: 'provider-seven-day', expected: 'consumed', posts: 1 }, { target: 'seven_day', expected: 'not_available', posts: 0 }])('checks whether the selected grant clears the exhausted provider window $target', async ({target, expected, posts}) => {
  const payload = usage({ five_hour: null, seven_day: { utilization: 100, provider_limit_id: 'provider-seven-day' } });
  payload.cedar_ember.grants[0].clears = [target];
  const { requests } = network(payload);
  expect(await adapter(kind).consume('promo', [target])).toBe(expected);
  expect(requests.filter(r => r.method === 'POST')).toHaveLength(posts);
 });
 it.each([{ targets: [] }, { targets: ['five_hour'] }])('does not automatically spend without fresh exhaustion $targets', async ({ targets }) => {
  const { requests } = network(usage({ five_hour: { utilization: 70 } }));
  expect(await adapter(kind).consume('promo', targets)).toBe('not_available');
  expect(requests.filter(r => r.method === 'POST')).toHaveLength(0);
 });
 // Live shape (November 2026 authenticated read): next_grant_id names a default, while Claude Code 2.1.319
 // offers every grant whose own usable_now is true.
 it('keeps every individually usable grant redeemable, not only the provider default', async () => {
  const payload = usage(); payload.cedar_ember.grants.push({ ...payload.cedar_ember.grants[0], id: 'launch-fable', resets_left: 1, resets_total: 1, clears: ['seven_day_overage_included'] });
  const { requests } = network(payload);
  expect(await adapter(kind).read()).toMatchObject({ availableCount: 3 });
  expect(await adapter(kind).consume('launch-fable')).toBe('consumed');
  expect(requests.filter(r => r.method === 'POST').map(r => (r.body as { grant_id?: string }).grant_id)).toEqual(['launch-fable']);
 });
 // The Fable cap is a limits[] weekly_scoped row (meter seven_day_fable) that the provider names
 // seven_day_overage_included in grant clears, cedar_ember.exhausted, and runtime rate-limit events.
 it('automatically resets a Fable wall from the provider-reported exhausted limit', async () => {
  const payload = usage({ five_hour: null, limits: [{ kind: 'weekly_scoped', group: 'weekly', percent: 100, resets_at: '2026-10-15T00:00:00Z', scope: { model: { id: null, display_name: 'Fable' } } }] });
  Object.assign(payload.cedar_ember, { at_limit: true, exhausted: ['seven_day_overage_included'] });
  payload.cedar_ember.grants[0].clears = ['seven_day_overage_included'];
  const { requests } = network(payload);
  expect(await adapter(kind).consume('promo', ['seven_day_overage_included'])).toBe('consumed');
  expect(requests.filter(r => r.method === 'POST')).toHaveLength(1);
 });
 describe('with the 5-hour and the weekly limit used up', () => {
  const fiveHour = { utilization: 100, resets_at: '2026-10-11T15:00:00Z' };
  const weekly = { utilization: 100, resets_at: '2026-10-15T00:00:00Z' };
  const bothUsedUp = (clears: string[], limits: Record<string, unknown> = {}) => {
   const payload = usage({ five_hour: fiveHour, seven_day: weekly, ...limits });
   payload.cedar_ember.grants[0].clears = clears;
   return payload;
  };
  it.each([
   { stopped: 'five_hour', clears: ['seven_day'], limits: {}, posts: 0, why: 'it clears only the other limit' },
   { stopped: 'five_hour', clears: ['five_hour'], limits: {}, posts: 0, why: 'the weekly limit would go on blocking' },
   { stopped: 'seven_day', clears: ['seven_day'], limits: {}, posts: 1, why: 'only hours are left of a wait of days' },
   { stopped: 'five_hour', clears: ['five_hour', 'seven_day'], limits: {}, posts: 1, why: 'nothing blocks any more' },
   { stopped: 'seven_day', clears: ['seven_day'], limits: { five_hour: { utilization: 100 } }, posts: 0, why: 'the end of the 5-hour limit is not known' },
   { stopped: 'seven_day', clears: ['seven_day'], limits: { seven_day: { utilization: 100 } }, posts: 0, why: 'the end of the weekly limit is not known' },
   { stopped: 'seven_day', clears: ['seven_day'], limits: { seven_day: { utilization: 40 } }, posts: 0, why: 'the limit that stopped the work is free again' },
   { stopped: 'five_hour', clears: ['five_hour', 'seven_day'], limits: { five_hour: { utilization: 100, resets_at: '2026-10-11T11:59:00Z' } }, posts: 0, why: 'the 5-hour limit is over' },
   { stopped: 'seven_day', clears: ['seven_day'], limits: { five_hour: { utilization: 100, resets_at: '2026-10-11T11:59:00Z' } }, posts: 1, why: 'only the weekly limit still blocks' },
  ])('after $stopped spends a grant for $clears $posts times: $why', async ({ stopped, clears, limits, posts }) => {
   const { requests } = network(bothUsedUp(clears, limits));
   expect(await adapter(kind).consume('promo', [stopped])).toBe(posts ? 'consumed' : 'not_available');
   expect(requests.filter(r => r.method === 'POST')).toHaveLength(posts);
  });
  it('still lets a person spend either one', async () => {
   const { requests } = network(bothUsedUp(['seven_day']));
   expect(await adapter(kind).consume('promo')).toBe('consumed');
   expect(requests.filter(r => r.method === 'POST')).toHaveLength(1);
  });
 });
 // The provider gives no model id for the limits of one model. It counts only for work known to use that model.
 describe('with the limit of one model used up', () => {
  const fable = { limits: [{ kind: 'weekly_scoped', group: 'weekly', percent: 100, resets_at: '2026-10-15T00:00:00Z', scope: { model: { id: null, display_name: 'Fable' } } }] };
  const opus = { seven_day_opus: { utilization: 100, resets_at: '2026-10-15T00:00:00Z' } };
  const fiveHour = { five_hour: { utilization: 100, resets_at: '2026-10-11T15:00:00Z' } };
  const free = { five_hour: { utilization: 10 } };
  const fableReset = ['seven_day_overage_included'];
  it.each([
   { used: '5 hours and Fable', limits: { ...fiveHour, ...fable }, stopped: ['claude-sonnet-4-6'], clears: fableReset, posts: 0 },
   { used: '5 hours and Fable', limits: { ...fiveHour, ...fable }, clears: fableReset, posts: 0 },
   { used: 'Fable', limits: { ...free, ...fable }, stopped: ['claude-sonnet-4-6'], clears: fableReset, posts: 0 },
   { used: 'Fable', limits: { ...free, ...fable }, clears: fableReset, posts: 0 },
   { used: 'Fable', limits: { ...free, ...fable }, stopped: ['claude-fable-5-1'], clears: fableReset, posts: 1 },
   { used: '5 hours and Fable', limits: { ...fiveHour, ...fable }, stopped: ['five_hour'], clears: ['five_hour'], posts: 1 },
   { used: '5 hours and Fable', limits: { ...fiveHour, ...fable }, stopped: ['five_hour', 'claude-sonnet-4-6'], clears: ['five_hour'], posts: 1 },
   { used: '5 hours and Fable', limits: { ...fiveHour, ...fable }, stopped: ['five_hour', 'claude-fable-5-1'], clears: ['five_hour'], posts: 0 },
   { used: '5 hours and Fable, which only the exhausted list names', limits: fiveHour, stopped: ['five_hour'], clears: ['five_hour'], posts: 1 },
   { used: '5 hours and Opus', limits: { ...fiveHour, ...opus }, stopped: ['five_hour', 'claude-sonnet-4-6'], clears: ['five_hour'], posts: 1 },
   { used: 'Opus', limits: { ...free, ...opus }, stopped: ['opus'], clears: ['seven_day_opus'], posts: 1 },
   // A name this reading doesn't list holds nothing up.
   { used: '5 hours and Fable', limits: { ...fiveHour, ...fable }, stopped: ['default'], clears: ['five_hour'], posts: 1 },
   { used: '5 hours and Fable', limits: { ...fiveHour, ...fable }, stopped: ['overage'], clears: ['five_hour'], posts: 1 },
  ] as ReadonlyArray<{ used: string; limits: Record<string, unknown>; stopped?: string[]; clears: string[]; posts: number }>)(
   'after $stopped, with $used used up, spends a grant for $clears $posts times', async ({ used, limits, stopped = [], clears, posts }) => {
   const payload = usage(limits);
   Object.assign(payload.cedar_ember, { exhausted: used.includes('Fable') ? fableReset : [] });
   payload.cedar_ember.grants[0].clears = clears;
   const { requests } = network(payload);
   expect(await adapter(kind).consume('promo', stopped)).toBe(posts ? 'consumed' : 'not_available');
   expect(requests.filter(r => r.method === 'POST')).toHaveLength(posts);
  });
 });
 it('gives two computers that spend a grant for the same limit the same request, and a person their own', async () => {
  const requestIdOf = async (resetsAt: string, idempotencyKey: string, providerLimitIds?: readonly string[]) => {
   const { requests } = network(usage({ five_hour: { utilization: 100, resets_at: resetsAt } }));
   const request = { idempotencyKey, providerCreditId: 'promo', providerLimitIds };
   if (kind === 'legacy') await createClaudeSubscriptionQuotaFetcher().consumeRecoveryCredit({ ...request, record, now, signal });
   else await claudeSubscriptionConnectedAccountRuntime.recoveryCredits!.consume(request, context());
   return (requests.at(-1)?.body as { request_id?: string }).request_id;
  };
  const first = await requestIdOf('2026-10-11T15:00:00Z', 'one computer', ['five_hour']);
  expect(await requestIdOf('2026-10-11T15:00:03Z', 'another computer', ['five_hour'])).toBe(first);
  expect(await requestIdOf('2026-10-11T20:00:00Z', 'one computer', ['five_hour'])).not.toBe(first);
  expect(await requestIdOf('2026-10-11T15:00:00Z', 'one press')).not.toBe(await requestIdOf('2026-10-11T15:00:00Z', 'a second press'));
 });
 it('does not count used-up credits as a limit that keeps the account blocked', async () => {
  const payload = usage({ five_hour: { utilization: 100, resets_at: '2026-10-11T15:00:00Z' }, extra_usage: { is_enabled: true, used_credits: 100, monthly_limit: 100, utilization: 100 } });
  Object.assign(payload.cedar_ember, { exhausted: ['five_hour', 'extra_usage'] });
  const { requests } = network(payload);
  expect(await adapter(kind).consume('promo', ['five_hour'])).toBe('consumed');
  expect(requests.filter(r => r.method === 'POST')).toHaveLength(1);
 });
 it('knows the Fable limit by its meter name too', async () => {
  const payload = usage({ limits: [{ kind: 'weekly_scoped', group: 'weekly', percent: 100, resets_at: '2026-10-15T00:00:00Z', scope: { model: { id: null, display_name: 'Fable' } } }],
   five_hour: { utilization: 100, resets_at: '2026-10-11T15:00:00Z' } });
  Object.assign(payload.cedar_ember, { exhausted: ['five_hour', 'seven_day_overage_included'] });
  payload.cedar_ember.grants[0].clears = ['seven_day_overage_included'];
  const { requests } = network(payload);
  expect(await adapter(kind).consume('promo', ['five_hour'])).toBe('not_available');
  expect(await adapter(kind).consume('promo', ['seven_day_fable'])).toBe('consumed');
  expect(requests.filter(r => r.method === 'POST')).toHaveLength(1);
 });
 it('keeps saved but unusable units outside available balance', async () => {
  const payload = usage(); payload.cedar_ember.grants[0].usable_now = false;
  network(payload);
  const observed = await adapter(kind).read();
  expect(observed).toMatchObject({ availableCount: 0, credits: [{ status: 'unknown' }] });
  if (kind === 'qualified') expect(observed).toMatchObject({ recoveryCreditDetails: { promo: { remainingCount: 2, unavailableReason: 'provider_unavailable' } } });
 });
 it('does not debit another organization for the same selected user', async () => {
  const { requests } = network(usage(), { result: 'reset' }, {
   account: { uuid: 'account-not-organization' }, organization: { uuid: 'another-organization' },
  });
  if (record.kind !== 'oauth') throw new Error('Expected OAuth record');
  const selected = { ...record, oauth: { ...record.oauth,
   raw: { claudeAiOauth: { organizationUuid: 'selected-organization' } },
  } };
  const request = { idempotencyKey: 'organization-bound-reset', providerCreditId: 'promo' };
  const operation = kind === 'legacy'
   ? createClaudeSubscriptionQuotaFetcher().consumeRecoveryCredit({ ...request, record: selected, now, signal })
   : claudeSubscriptionConnectedAccountRuntime.recoveryCredits!.consume(request,
     context({ accountId: 'account-not-organization', organizationId: 'selected-organization' }));
  await expect(operation).rejects.toMatchObject({ recoveryCreditConsumeOutcomeUnknown: false });
  expect(requests.filter(request => request.method === 'POST')).toHaveLength(0);
 });
 it('requires profile organization identity before any POST', async () => {
  const { requests } = network(usage(), { result: 'reset' }, { account: { uuid: 'account-not-organization' } });
  await expect(adapter(kind).consume()).rejects.toMatchObject({ recoveryCreditConsumeOutcomeUnknown: false });
  expect(requests.filter(r => r.method === 'POST')).toHaveLength(0);
 });
 it('never substitutes a different selected grant', async () => {
  const { requests } = network();
  expect(await adapter(kind).consume('unknown-grant')).toBe('not_available');
  expect(requests.filter(r => r.method === 'POST')).toHaveLength(0);
 });
 it('uses only the authoritative Juniper available reset arm', async () => {
  const { requests } = network(usage({ cedar_ember: null, juniper_tide: { eligible: true, arm: 'reset', available: true, resets_per_week: 99 } }));
  expect(await adapter(kind).read()).toMatchObject({ availableCount: 1 });
  expect(await adapter(kind).consume('juniper_tide')).toBe('consumed');
  expect(requests.at(-1)?.body).toEqual({ program: 'juniper_tide' });
 });
 it.each([['already_used','already_consumed'],['not_limited','nothing_to_reset'],['ineligible','not_available'],['unavailable','not_available'],['cooldown','not_available']] as const)('maps %s', async (result, expected) => {
  network(usage(), { result }); expect(await adapter(kind).consume()).toBe(expected);
 });
 it.each([{ label: 'transport', post: new Error('lost') }, { label: 'malformed', post: {} }, { label: 'server', post: new Response('{}', { status: 503 }) }])('holds uncertain $label outcomes without retry', async ({ post }) => {
  const { requests } = network(usage(), post);
  await expect(adapter(kind).consume()).rejects.toMatchObject({ recoveryCreditConsumeOutcomeUnknown: true });
  expect(requests.filter(r => r.method === 'POST')).toHaveLength(1);
 });
});
it('offers for an automatic reset the grant that frees the account before one that only shortens the wait', async () => {
 const payload = usage({ five_hour: { utilization: 100, resets_at: '2026-10-11T15:00:00Z' }, seven_day: { utilization: 100, resets_at: '2026-10-15T00:00:00Z' } });
 const [grant] = payload.cedar_ember.grants;
 const weekly = { ...grant!, id: 'weekly', clears: ['seven_day'] };
 const both = { ...grant!, id: 'both' };
 const { read } = claudeSubscriptionConnectedAccountRuntime.recoveryCredits!;
 payload.cedar_ember.grants = [weekly, both];
 network(payload);
 expect(await read(context(), { providerLimitIds: ['seven_day'] })).toMatchObject({ availableCount: 2, credits: [{ providerCreditId: 'both' }] });
 expect(await read(context())).toMatchObject({ availableCount: 4, credits: [{ providerCreditId: 'weekly' }, { providerCreditId: 'both' }] });
 payload.cedar_ember.grants = [weekly];
 expect(await read(context(), { providerLimitIds: ['seven_day'] })).toMatchObject({ availableCount: 2, credits: [{ providerCreditId: 'weekly' }] });
 expect(await read(context(), { providerLimitIds: ['five_hour'] })).toMatchObject({ availableCount: 0, credits: [] });
});
it('declares the admitted recovery facet and exact reset POST origin', () => {
 const descriptor = PLUGIN_MANIFEST.contributes.connectedAccountDescriptors.find(d => d.id === 'claude-subscription');
 expect(descriptor?.recoveryCredits).toEqual({ supported: true });
 expect(PLUGIN_MANIFEST.hostAccess.required).toContainEqual(expect.objectContaining({ capability: 'network',
  scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://api.anthropic.com' }], methods: ['POST'] } }));
});

it('keeps ordinary meters and a visible diagnostic when legacy reset data is malformed', async () => {
 network(usage({ extra_usage: { is_enabled: true, used_credits: 20, monthly_limit: 100 }, cedar_ember: { eligible: 'unknown' } }));
 const snapshot = await createClaudeSubscriptionQuotaFetcher().loadQuota({ record, now, signal });
 expect(snapshot?.meters.find(m => m.meterId === 'extra_usage')?.used).toBe(20);
 expect(snapshot?.recoveryCredits).toBeUndefined();
 expect(snapshot?.diagnostics).toContainEqual(expect.objectContaining({ code: 'claude_reset_discovery_failed' }));
});
it('never discovers or consumes resets for setup-token accounts', async () => {
 const { requests } = network();
 const configured = context();
 const setup = { ...configured, configuration: { ...configured.configuration,
  target: { ...configured.configuration.target, modeId: 'setup-token' } } };
 expect(await claudeSubscriptionConnectedAccountRuntime.recoveryCredits!.read(setup)).toMatchObject({ availableCount: 0, credits: [] });
 expect(await claudeSubscriptionConnectedAccountRuntime.recoveryCredits!.consume({ idempotencyKey: 'setup' }, setup)).toEqual({ status: 'not_available' });
 expect(requests).toHaveLength(0);
});

it('uses the managed launch version in qualified discovery identity', async () => {
 const { requests } = network();
 await claudeSubscriptionConnectedAccountRuntime.recoveryCredits!.read(context());
 expect(requests[0].headers.get('User-Agent')).toBe('claude-cli/2.1.296 (external, cli)');
});

it.each(['plugin_exec_agent_cli_version_unavailable', 'plugin_exec_agent_cli_version_failed', 'plugin_exec_system_tool_denied', 'plugin_exec_system_tool_unavailable', 'plugin_exec_argument_denied',
 'plugin_host_access_resource_not_selected', 'plugin_service_unavailable', 'plugin_host_access_declaration_missing'])('retains ordinary usage and reports unavailable native identity %s', async code => {
 const { requests } = network(usage({ extra_usage: { is_enabled: true, used_credits: 20, monthly_limit: 100 } })); const warn = vi.fn(); const configured = context();
 const unavailable = { ...configured, services: { ...configured.services, logger: { warn },
  exec: { agentCli: { async checkReadiness() { throw new PluginError({ code, message: 'private host detail', details: { serviceId: 'exec' } }); } } } } } as typeof configured;
 const quota = await claudeSubscriptionConnectedAccountRuntime.quota!(unavailable);
 expect(quota.limits).toContainEqual(expect.objectContaining({ id: 'extra_usage', used: 20 }));
 expect(requests[0].headers.get('User-Agent')).toBe('claude-cli/0.0.0 (external, cli)');
 expect(warn).toHaveBeenCalledWith(expect.any(String), { code });
 expect(JSON.stringify(warn.mock.calls)).not.toContain('private host detail');
});
it('propagates native identity cancellation without a provider request', async () => {
 const { requests } = network(); const configured = context(); const controller = new AbortController(); const warn = vi.fn();
 const canceled = { ...configured, signal: controller.signal, services: { ...configured.services, logger: { warn },
  exec: { agentCli: { async checkReadiness() { controller.abort(new Error('canceled')); throw new PluginError({ code: 'plugin_exec_agent_cli_version_failed' }); } } } } } as typeof configured;
 await expect(claudeSubscriptionConnectedAccountRuntime.quota!(canceled)).rejects.toThrow();
 expect(requests).toHaveLength(0); expect(warn).not.toHaveBeenCalled();
});
it('propagates stale invocation failures without a provider request', async () => {
 const { requests } = network(); const configured = context(); const warn = vi.fn();
 const retired = { ...configured, services: { ...configured.services, logger: { warn },
  exec: { agentCli: { async checkReadiness() { throw new PluginError({ code: 'plugin_invocation_not_current' }); } } } } } as typeof configured;
 await expect(claudeSubscriptionConnectedAccountRuntime.quota!(retired)).rejects.toMatchObject({ code: 'plugin_invocation_not_current' });
 expect(requests).toHaveLength(0); expect(warn).not.toHaveBeenCalled();
});

it('does not publish an authoritative empty balance for unevaluated reset programs', async () => {
 network(usage({ cedar_ember: null, juniper_tide: null }));
 await expect(claudeSubscriptionConnectedAccountRuntime.recoveryCredits!.read(context())).rejects.toMatchObject({
  code: 'plugin_connected_account_claude_reset_inventory_unavailable',
 });
});
