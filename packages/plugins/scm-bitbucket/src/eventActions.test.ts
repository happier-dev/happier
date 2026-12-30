import { expect, it } from 'vitest';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { BITBUCKET_PLUGIN_ID } from './bitbucketContracts.js';
import { normalizeBitbucketWebhookDelivery, bitbucketRepositoryEventSourceId, BITBUCKET_EVENT_LOCAL_ID } from './events.js';
import { receiveBitbucketWebhook, resolveBitbucketWebhookRevisions, setupBitbucketRepositoryEvent } from './eventActions.js';
import { BITBUCKET_EVENT_ACTION_IDS } from './eventActionIds.js';
import { accountRef, createConnectedAccountsStub, createHttpStub, createInvocationContext } from './triage/source/testSupport.js';

const UUID = '{11111111-1111-4111-8111-111111111111}';
const endpointId = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
function payload() {
  return { actor: { account_id: 'webhook-actor', nickname: 'actor' }, repository: { uuid: UUID, full_name: 'team/repo' },
    pullrequest: { id: 42, state: 'OPEN', author: { account_id: 'true-author', nickname: 'Public display nickname' },
      source: { branch: { name: 'feature' }, commit: { hash: 'a'.repeat(40) },
        repository: { uuid: '{22222222-2222-4222-8222-222222222222}', full_name: 'contributor/fork' } },
      destination: { branch: { name: 'main' }, commit: { hash: 'b'.repeat(40) }, repository: { uuid: UUID, full_name: 'team/repo' } } } };
}
function delivery(eventType = 'pullrequest:created', body = payload()) {
  const bytes = Buffer.from(JSON.stringify(body));
  return { v: 1, endpoint: { webhookContribution: { pluginId: BITBUCKET_PLUGIN_ID, localId: 'bitbucket-events' },
    webhookEndpointId: endpointId, sourceInstanceId: bitbucketRepositoryEventSourceId(UUID) },
    delivery: { deliveryId: 'delivery-1', attempt: 1, replay: 0, receivedAtMs: 1000, providerDeliveryId: 'vendor-delivery-1' },
    request: { contentType: 'application/json', headers: [{ name: 'x-event-key', value: eventType }],
      rawBodyBytes: bytes.byteLength, rawBodyBase64: bytes.toString('base64') },
    verified: { verifier: 'bitbucket_hmac_sha256_v1', eventType } };
}

it('resolves the selected repository with its exact Account and propagates provider refusal and cancellation', async () => {
  const { connectedAccounts, materializations } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
  const { http, requests } = createHttpStub(() => ({ body: { uuid: UUID, full_name: 'team/repo' } }));
  const input = { credentialRef: accountRef('account-1'), repository: 'Team/Repo' };
  const setup = await setupBitbucketRepositoryEvent(input, createInvocationContext(connectedAccounts, http));
  expect(setup).toMatchObject({ sourceContractVersion: 1, sourceInstanceId: bitbucketRepositoryEventSourceId(UUID),
    sourceConfig: { v: 1, credentialRef: input.credentialRef, repository: { repositoryId: UUID, nameWithOwner: 'team/repo' } },
    webhookDelivery: 'required' });
  expect(materializations).toEqual(['account-1']);
  expect(requests.map(({ url }) => url)).toEqual(['https://api.bitbucket.org/2.0/repositories/team/repo']);
  const refused = createHttpStub(() => ({ status: 403, body: {} }));
  await expect(setupBitbucketRepositoryEvent(input, createInvocationContext(connectedAccounts, refused.http))).rejects.toMatchObject({ code: 'bitbucket_source_unavailable' });
  const controller = new AbortController(); controller.abort(new Error('cancelled'));
  await expect(setupBitbucketRepositoryEvent(input, createInvocationContext(connectedAccounts, http, controller.signal))).rejects.toThrow('cancelled');
});

it.each([[true, false], [false, undefined], [undefined, undefined]])('says that only invited people write when is_private is %s', async (is_private, expected) => {
  const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
  const { http } = createHttpStub(() => ({ body: { uuid: UUID, full_name: 'team/repo', is_private } }));
  expect((await setupBitbucketRepositoryEvent({ credentialRef: accountRef('account-1'), repository: 'Team/Repo' },
    createInvocationContext(connectedAccounts, http))).strangersCanWrite).toBe(expected);
});

it('resolves abbreviated webhook revisions through one exact account and preserves its provider refusal', async () => {
  const credentialRef = accountRef('account-1');
  const { connectedAccounts, materializations } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
  const { http, requests } = createHttpStub(url => url.endsWith(`/commit/${'a'.repeat(12)}`)
    ? { body: { hash: 'a'.repeat(40) } }
    : undefined);
  const input = {
    credentialRef,
    headRepository: 'contributor/fork',
    headRevision: 'a'.repeat(12),
    baseRepository: 'team/repo',
    baseRevision: 'b'.repeat(40),
    mergeRevision: null,
  };
  await expect(resolveBitbucketWebhookRevisions(input, createInvocationContext(connectedAccounts, http)))
    .resolves.toEqual({ headOid: 'a'.repeat(40), baseOid: 'b'.repeat(40), mergeOid: null });
  expect(materializations).toEqual(['account-1']);
  expect(requests.map(request => request.url)).toEqual([
    `https://api.bitbucket.org/2.0/repositories/contributor/fork/commit/${'a'.repeat(12)}`,
  ]);

  const refused = createHttpStub(() => ({ status: 403, body: {} }));
  await expect(resolveBitbucketWebhookRevisions(input, createInvocationContext(connectedAccounts, refused.http)))
    .rejects.toMatchObject({ code: 'insufficient-scope' });
});

it('keeps the delivered full head when only the base needs a lookup and the fork is gone', async () => {
  const { connectedAccounts } = createConnectedAccountsStub({ accounts: [{ accountId: 'account-1' }] });
  const baseCommitUrl = `https://api.bitbucket.org/2.0/repositories/team/repo/commit/${'b'.repeat(12)}`;
  const { http, requests } = createHttpStub(url => url === baseCommitUrl ? { body: { hash: 'b'.repeat(40) } } : undefined);
  await expect(resolveBitbucketWebhookRevisions({
    credentialRef: accountRef('account-1'),
    headRepository: null,
    headRevision: 'a'.repeat(40),
    baseRepository: 'team/repo',
    baseRevision: 'b'.repeat(12),
    mergeRevision: null,
  }, createInvocationContext(connectedAccounts, http)))
    .resolves.toEqual({ headOid: 'a'.repeat(40), baseOid: 'b'.repeat(40), mergeOid: null });
  expect(requests.map(request => request.url)).toEqual([baseCommitUrl]);
});

it('uses native code-push facts, preserves fork head and true author, and refuses incomplete pinned heads', () => {
  const normalize = (eventType: string, body = payload()) => normalizeBitbucketWebhookDelivery({ eventType,
    providerDeliveryId: 'vendor-delivery-1', receivedAtMs: 1000, rawBody: Buffer.from(JSON.stringify(body)) });
  expect(normalize('pullrequest:push')?.payload.pullRequest).toMatchObject({ action: 'synchronize', headSha: 'a'.repeat(40),
    baseRepository: { repository: 'team/repo' }, headRepository: { repository: 'contributor/fork' },
    author: { id: 'true-author', login: null, kind: 'unsupported' }, authorAssociation: 'unknown' });
  for (const number of [42, 43]) {
    const body = payload(); body.pullrequest.id = number;
    expect(normalize('pullrequest:push', body)).toMatchObject({ payload: { reviewTarget: {
      entryRef: { source: { pluginId: BITBUCKET_PLUGIN_ID, localId: 'bitbucket-forge' },
        kindId: 'pull-request', collisionScope: `bitbucket:${UUID}`, entryId: String(number) },
      lastKnownLocator: { v: 1, routingToken: 'team/repo' },
      comparisonSource: { kind: 'pullRequest', locator: { providerId: 'bitbucket',
        repository: 'team/repo', number, baseOid: 'b'.repeat(40), headOid: 'a'.repeat(40) } },
      occurrenceNativeRevision: 'a'.repeat(40),
    } } });
  }
  expect(normalize('pullrequest:updated')).toBeNull();
  const incomplete = payload(); incomplete.pullrequest.source.commit.hash = 'a'.repeat(12);
  expect(() => normalize('pullrequest:push', incomplete)).toThrow();
  for (const [eventType, state, action] of [['pullrequest:fulfilled', 'MERGED', 'merged'], ['pullrequest:rejected', 'DECLINED', 'closed']] as const) {
    const body = payload(); body.pullrequest.state = state;
    expect(normalize(eventType, body)?.payload.pullRequest.action).toBe(action);
  }
});

it('admits host-authenticated deliveries through the SDK, preserving source scope and retry recovery', async () => {
  const credentialRef = accountRef('account-1');
  const secondCredentialRef = accountRef('account-2');
  const admissions: unknown[] = [];
  const revisionAccounts: string[] = [];
  const { connectedAccounts } = createConnectedAccountsStub({
    accounts: [{ accountId: 'account-1' }, { accountId: 'account-2' }, { accountId: 'unused-account' }],
  });
  const { http, requests } = createHttpStub(url => {
    if (url.endsWith(`/repositories/team/repo/commit/${'b'.repeat(12)}`)) return { body: { hash: 'b'.repeat(40) } };
    if (url.endsWith(`/repositories/team/repo/commit/${'c'.repeat(12)}`)) return { body: { hash: 'c'.repeat(40) } };
    if (url.endsWith(`/repositories/contributor/fork/commit/${'a'.repeat(12)}`)) return { body: { hash: 'a'.repeat(40) } };
    throw new Error(`Unexpected commit lookup: ${url}`);
  });
  let admissionAvailable = true;
  const source = { automationId: 'automation-1', triggerId: 'trigger-1', triggerRevision: 1,
    sourceSelectorId: '00000000-0000-4000-8000-000000000001',
    eventRef: { pluginId: BITBUCKET_PLUGIN_ID, localId: BITBUCKET_EVENT_LOCAL_ID },
    sourceInstanceId: bitbucketRepositoryEventSourceId(UUID), sourceContractVersion: 1,
    sourceConfig: { v: 1, credentialRef, repository: { repositoryId: UUID, nameWithOwner: 'team/repo' } },
    filter: null, maximumObservationAgeMs: null,
    observationTransport: { kind: 'durablePush', webhookEndpointId: endpointId,
      endpointMaterializationRef: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: BITBUCKET_PLUGIN_ID }, observationStartsAt: 0 } };
  const secondSource = {
    ...source,
    automationId: 'automation-2',
    triggerId: 'trigger-2',
    sourceSelectorId: '00000000-0000-4000-8000-000000000002',
    sourceConfig: { ...source.sourceConfig, credentialRef: secondCredentialRef },
  };
  let definitions = [source];
  let revisionFailures = new Map<string, unknown>();
  // Only the host Action transport is doubled; listing and admission use the real SDK.
  const context = { surface: 'plugin', signal: new AbortController().signal,
    caller: { kind: 'host', domain: 'ingress', originSurface: 'webhook',
      contribution: { id: 'bitbucket-events', qualifiedId: `${BITBUCKET_PLUGIN_ID}/bitbucket-events` } },
    services: { http, connectedAccounts, actions: { execute: async (id: string | { localId: string }, input: unknown) => {
      if (id === 'automation.event.sources.list') return { kind: 'page', revision: '1', definitions, nextCursor: null };
      if (id === 'automation.event.source.status.report') return {};
      if (typeof id === 'object' && id.localId === BITBUCKET_EVENT_ACTION_IDS.resolveWebhookRevisions) {
        const revisionInput = input as { credentialRef: { accountId: string }; mergeRevision: string | null };
        const accountId = revisionInput.credentialRef.accountId;
        revisionAccounts.push(accountId);
        const failure = revisionFailures.get(accountId);
        if (typeof failure === 'string') throw new PluginError({ code: failure });
        if (failure !== undefined) throw failure;
        return { headOid: 'a'.repeat(40), baseOid: 'b'.repeat(40),
          mergeOid: revisionInput.mergeRevision === null ? null : 'c'.repeat(40) };
      }
      if (!admissionAvailable) throw new Error('transport unavailable');
      if (id === 'automation.event.admit') {
        admissions.push(input);
        const definitionCount = (input as { definitions: unknown[] }).definitions.length;
        return { results: Array.from({ length: definitionCount }, (_, index) => ({
          kind: 'admitted' as const, runId: `run-${index + 1}`, checkpointSafe: true,
        })) };
      }
      throw new Error(`Unexpected host action ${id}`);
    } } },
  } as unknown as PluginInvocationContext;
  expect(await receiveBitbucketWebhook(delivery(), context)).toEqual({ kind: 'settled', disposition: 'accepted' });
  expect(admissions).toHaveLength(1);
  expect(JSON.stringify(admissions)).toContain('true-author');
  expect(JSON.stringify(admissions)).not.toContain('webhook-actor');
  const abbreviated = payload();
  abbreviated.pullrequest.source.commit.hash = 'a'.repeat(12);
  abbreviated.pullrequest.destination.commit.hash = 'b'.repeat(12);
  (abbreviated as typeof abbreviated & { accountId: string }).accountId = 'sender-account';
  definitions = [source, secondSource];
  revisionFailures = new Map([['account-1', 'revision-refused-account-1']]);
  const abbreviatedDelivery = delivery('pullrequest:push', abbreviated);
  const abbreviatedResult = await receiveBitbucketWebhook(abbreviatedDelivery, context);
  expect(revisionAccounts).toEqual(['account-1', 'account-2']);
  expect(abbreviatedResult).toEqual({ kind: 'settled', disposition: 'accepted' });
  expect(admissions[1]).toMatchObject({ payload: { reviewTarget: {
    occurrenceNativeRevision: 'a'.repeat(40),
    comparisonSource: { locator: { baseOid: 'b'.repeat(40), headOid: 'a'.repeat(40) } },
  } } });
  expect(revisionAccounts).toEqual(['account-1', 'account-2']);
  expect(revisionAccounts).not.toContain('unused-account');
  expect(requests).toHaveLength(0);
  // Bitbucket shortens the merge commit too; the event names it in full.
  const merge = payload(); merge.pullrequest.state = 'MERGED';
  expect(await receiveBitbucketWebhook(delivery('pullrequest:fulfilled',
    { ...merge, pullrequest: { ...merge.pullrequest, merge_commit: { hash: 'c'.repeat(12) } } } as typeof merge), context))
    .toEqual({ kind: 'settled', disposition: 'accepted' });
  expect(admissions[2]).toMatchObject({ payload: { pullRequest: { action: 'merged', headSha: 'a'.repeat(40), mergeCommitSha: 'c'.repeat(40) } } });
  expect(revisionAccounts).toEqual(['account-1', 'account-2', 'account-1', 'account-2']);
  expect(requests).toHaveLength(0);
  revisionFailures = new Map([
    ['account-1', 'revision-refused-account-1'],
    ['account-2', 'revision-refused-account-2'],
  ]);
  expect(await receiveBitbucketWebhook(delivery('pullrequest:push', abbreviated), context))
    .toEqual({ kind: 'retry', code: 'revision-refused-account-1' });
  let attemptStart = revisionAccounts.length;
  revisionFailures = new Map([
    ['account-1', 'bitbucket_event_revision_unavailable'],
    ['account-2', 'revision-refused-account-2'],
  ]);
  expect(await receiveBitbucketWebhook(delivery('pullrequest:push', abbreviated), context))
    .toEqual({ kind: 'retry', code: 'revision-refused-account-2' });
  expect(revisionAccounts.slice(attemptStart)).toEqual(['account-1', 'account-2']);
  attemptStart = revisionAccounts.length;
  revisionFailures = new Map([
    ['account-1', new Error('native lookup failed')],
    ['account-2', 'revision-refused-account-2'],
  ]);
  expect(await receiveBitbucketWebhook(delivery('pullrequest:push', abbreviated), context))
    .toEqual({ kind: 'retry', code: 'revision-refused-account-2' });
  expect(revisionAccounts.slice(attemptStart)).toEqual(['account-1', 'account-2']);
  const wrong = delivery(); wrong.endpoint.sourceInstanceId = 'bitbucket:repository:other';
  expect(await receiveBitbucketWebhook(wrong, context)).toEqual({ kind: 'settled', disposition: 'ignored' });
  expect(await receiveBitbucketWebhook(delivery(), { ...context, surface: 'ui' })).toMatchObject({ kind: 'deadLetter' });
  admissionAvailable = false;
  expect(await receiveBitbucketWebhook(delivery('pullrequest:push'), context)).toMatchObject({ kind: 'retry' });
});
