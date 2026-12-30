import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { planTriageDetailTabsV1 } from '../../../triage/src/ui/detail/tabs.js';
import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  isPluginCollectionSchemaWideningV1,
  openPluginCollectionPrivatePayloadV1,
  preparePluginAccountCollectionContractV1,
  resolvePluginCollectionContractReadPlanV1,
  sealPluginCollectionPrivatePayloadV1,
} from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import {
  TriageGetResultV1Schema,
  TriageScanResultV1Schema,
} from '@happier-dev/triage-protocol/v1';
import {
  TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
  type ExceptionIssueRecord,
} from './issueRecord.js';
import {
  exceptionLocalRefV1,
  getTelemetryException,
  scanTelemetryExceptions,
  TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1,
  TELEMETRY_EXCEPTION_SOURCE_V1,
} from './source.js';
import { TELEMETRY_ENVIRONMENT_ISSUE_FACTS_READ } from './serviceFactIds.js';
import { TELEMETRY_EXCEPTION_SOURCE_ACTIONS, TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS, environmentFactsResult } from './sourceActions.js';
import { PLUGIN_MANIFEST } from '../manifest.js';

import { context, instance, record } from '../testing/exceptionSourceFixture.js';

function memberWithUnavailablePersonalIssues(sharedCollectionAvailable = false) {
  const { fingerprint: _fingerprint, ...issue } = record('collector-issue', 'open', 40);
  const account = context({
    sharedWithMe: async () => {
      if (sharedCollectionAvailable) return { rows: [] };
      throw new PluginError({ code: 'collection_unavailable' });
    },
  }, async () => {
    throw new PluginError({ code: 'collection_unavailable' });
  });
  let admitted = true;
  const invocation = {
    ...account,
    accountScope: { serverId: 'home', accountId: 'distinct-member' },
    services: { ...account.services, actions: {
      async execute(action: string | { localId: string }, input: { selection?: string }) {
        const environment = { id: issue.environmentId, serverId: 'home', telemetryMachineId: 'collector' };
        if (action === 'deployments.environments.list') {
          return { ok: true, items: admitted ? [environment] : [], nextCursor: null };
        }
        if (action === 'deployments.environments.get') {
          return admitted ? { ok: true, environment } : { ok: false, error: 'source_access_denied' };
        }
        if (typeof action === 'object' && admitted) {
          return input.selection === 'exact' ? { kind: 'present', item: issue }
            : { kind: 'page', items: [issue], changeCursor: 3 };
        }
        throw new Error('Unexpected collector request');
      },
    } },
  } as unknown as PluginInvocationContext;
  return { issue, invocation, withdraw: () => { admitted = false; } };
}

describe('built-in Happier exceptions Triage source', () => {
  it('lets the Action host ask for the requester’s Account data', async () => {
    const unavailable = new PluginError({ code: 'requester_account_material_unavailable' });
    const invocation = context(undefined, async () => { throw unavailable; });

    await expect(TELEMETRY_EXCEPTION_SOURCE_ACTIONS[TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.scan].run(
      { v: 1, instance, page: { kind: 'initial', limit: 5 } }, invocation,
    )).rejects.toMatchObject({ code: unavailable.code });
  });

  it('reads an admitted Environment issue when the member has no personal Collection', async () => {
    const { issue, invocation, withdraw } = memberWithUnavailablePersonalIssues(true);
    const scanned = TriageScanResultV1Schema.parse(await scanTelemetryExceptions(
      { v: 1, instance, page: { kind: 'initial', limit: 5 } }, invocation,
    ));
    const expectedRef = { collisionScope: 'environment:production', entryId: issue.id };
    expect(scanned).toMatchObject({
      kind: 'complete',
      observations: [{ kind: 'present', localRef: expectedRef, snapshot: { scopeUnitId: issue.environmentId } }],
      evidence: { kind: 'partial', reason: 'sharedIssuesUnavailable', failure: { code: 'collection_unavailable' } },
    });
    const [entry] = scanned.kind === 'complete' ? scanned.observations : [];
    if (!entry || entry.kind !== 'present') throw new Error('Expected the exact admitted issue');
    const exact = { v: 1 as const, instance, localRef: entry.localRef };
    expect(TriageGetResultV1Schema.parse(await getTelemetryException(exact, invocation)))
      .toMatchObject({ kind: 'present', localRef: expectedRef });
    const withoutStorage = {
      ...invocation, services: { ...invocation.services, storage: {} },
    } as PluginInvocationContext;
    expect(TriageGetResultV1Schema.parse(await getTelemetryException(exact, withoutStorage)))
      .toMatchObject({ kind: 'present', localRef: expectedRef });
    withdraw();
    expect(TriageGetResultV1Schema.parse(await getTelemetryException(exact, invocation)))
      .toMatchObject({ kind: 'unresolved', failure: { code: 'source_access_denied' } });
  });

  it('settles an empty Environment when its collector has exception capture disabled', async () => {
    const account = context();
    const invocation = {
      ...account,
      accountScope: { serverId: 'home', accountId: 'distinct-member' },
      services: { ...account.services, actions: {
        async execute(action: string | { localId: string }) {
          if (action === 'deployments.environments.list') {
            return { ok: true, items: [{ id: 'empty', serverId: 'home', telemetryMachineId: 'collector' }], nextCursor: null };
          }
          if (typeof action === 'object') return { kind: 'disabled' };
          throw new Error('Unexpected collector request');
        },
      } },
    } as unknown as PluginInvocationContext;
    const action = TELEMETRY_EXCEPTION_SOURCE_ACTIONS[TELEMETRY_ENVIRONMENT_ISSUE_FACTS_READ.localId];
    const result = await action.run({ environmentIds: ['empty'] }, invocation as Parameters<typeof action.run>[1]);
    expect(environmentFactsResult.parse(result)).toEqual([{ environmentId: 'empty', openCount: 0, complete: true }]);
  });

  it('keeps facts from the admitted collector when personal Collection reads fail', async () => {
    const { issue, invocation } = memberWithUnavailablePersonalIssues();
    const action = TELEMETRY_EXCEPTION_SOURCE_ACTIONS[TELEMETRY_ENVIRONMENT_ISSUE_FACTS_READ.localId];
    const request = { environmentIds: [issue.environmentId, 'unshared'] };
    const result = await action.run(request, invocation as Parameters<typeof action.run>[1]);
    expect(environmentFactsResult.parse(result)).toMatchObject([
      { environmentId: issue.environmentId, openCount: 1, latest: { seenAtMs: issue.lastSeenAtMs } },
    ]);
  });

  it('keeps healthy exception rows and gives an admitted member verification after a collector recovers', async () => {
    const { fingerprint: _fingerprint, ...resolved } = record('fixed', 'resolved', 40);
    const issue = { ...resolved, resolution: { ...resolved.resolution!, version: 'build-2' } };
    const account = context({ sharedWithMe: async () => ({ rows: [] }) });
    const environments = [
      { id: 'production', serverId: 'home', telemetryMachineId: 'healthy' },
      { id: 'staging', serverId: 'home', telemetryMachineId: 'recovering' },
    ];
    let recovered = false;
    const invocation = {
      ...account,
      invokedAtMs: 60,
      accountScope: { serverId: 'home', accountId: 'distinct-member' },
      services: { ...account.services, actions: {
        async execute(action: string | { localId: string }, input: { environmentId?: string; selection?: string; verifyUntil?: number }) {
          if (action === 'deployments.environments.list') return { ok: true, items: environments, nextCursor: null };
          if (action === 'deployments.environments.get') return { ok: true, environment: environments[0] };
          if (input.verifyUntil !== undefined) {
            if (!recovered) throw new PluginError({ code: 'telemetry_collector_unavailable' });
            return { status: 'verification', fixVerification: { status: 'verified', requestCount: 6, window: { since: 40, until: 60 } } };
          }
          if (input.environmentId === 'staging') {
            if (!recovered) throw new PluginError({ code: 'telemetry_collector_unavailable', retryable: true });
            return { kind: 'page', items: [{ ...issue, id: 'staging-issue', environmentId: 'staging' }], changeCursor: 3 };
          }
          return input.selection === 'exact' ? { kind: 'present', item: issue } : { kind: 'page', items: [issue], changeCursor: 3 };
        },
      } },
    } as unknown as PluginInvocationContext;
    const scan = () => scanTelemetryExceptions({ v: 1, instance, page: { kind: 'initial', limit: 15 } }, invocation);
    const partial = await scan();
    expect(partial).toMatchObject({ kind: 'complete', evidence: {
      kind: 'partial', reason: 'sharedIssuesUnavailable',
      failure: { class: 'transient', code: 'telemetry_collector_unavailable' },
    },
      observations: expect.arrayContaining([expect.objectContaining({ localRef: expect.objectContaining({ entryId: issue.id }) })]) });
    const entry = partial.kind === 'complete' ? partial.observations.find(row => row.localRef.entryId === issue.id) : undefined;
    if (!entry) throw new Error('Expected the healthy collector issue');
    const exact = () => getTelemetryException({ v: 1, instance, localRef: entry.localRef }, invocation);
    await expect(exact()).resolves.toMatchObject({ kind: 'present', detailData: {
      fixVerification: { status: 'inconclusive', reason: 'history_unavailable' },
    } });

    recovered = true;
    const detail = await exact();
    expect(detail).toMatchObject({ kind: 'present', detailData: { fixVerification: { status: 'verified', requestCount: 6 } } });
    if (detail.kind !== 'present') throw new Error('Expected the reopened issue');
    expect(detail.detailData).not.toHaveProperty('fingerprint');
    expect(await scan()).toMatchObject({ kind: 'complete', observations: expect.arrayContaining([
      expect.objectContaining({ localRef: expect.objectContaining({ entryId: 'staging-issue' }) }),
    ]) });
  });

  it('can adopt the widened issue manifest while retaining existing version-1 rows', () => {
    const pluginId = TELEMETRY_EXCEPTION_SOURCE_V1.pluginId;
    const definition = TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1;
    const declaration = PLUGIN_MANIFEST.contributes.accountCollections.find(candidate => candidate.id === definition.id);
    if (!declaration) throw new Error('Expected the published issue Collection');
    const { assigneeIds: _assignees, trackerLink: _tracker, teamGrantFailure: _grant, ...oldProperties } =
      declaration.schema.properties ?? {};
    const previous = preparePluginAccountCollectionContractV1({
      pluginId,
      contribution: { ...declaration, schema: { ...declaration.schema, properties: oldProperties } },
    }).normalized;
    const current = preparePluginAccountCollectionContractV1({ pluginId, contribution: declaration }).normalized;
    expect(current.contractDigest).not.toBe(previous.contractDigest);
    expect(isPluginCollectionSchemaWideningV1({ source: previous, target: current })).toBe(true);
    expect(resolvePluginCollectionContractReadPlanV1({ currentWriter: current, requested: previous }))
      .toEqual({ access: 'readOnly' });
    const existing = record('existing', 'resolved', 10);
    expect(definition.schema.parse(existing)).toEqual(existing);
  });

  it('decrypts only the returned issue page as the scan crosses from own to shared rows', async () => {
    const inventory = 24;
    const pageSize = 5;
    let opened = 0;
    const material = { type: 'dataKey' as const, machineKey: randomBytes(32) };
    const seal = (value: ExceptionIssueRecord) => sealPluginCollectionPrivatePayloadV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material, payload: value, randomBytes });
    const own = Array.from({ length: inventory }, (_, i) => ({
      rowId: `own-${i}`, revision: 1, body: seal(record(`own-${i}`, 'open', i)),
    })).reverse();
    const shared = Array.from({ length: inventory }, (_, i) => ({
      rowId: `shared-${i}`, revision: 1, body: seal({ ...record(`shared-${i}`, 'open', i), environmentId: '' }),
      ownerAccountId: 'owner-shared', access: 'view' as const,
    })).reverse();
    const open = <T extends { body: string }>(rows: readonly T[], request?: { cursor?: string; limit?: number }) => {
      const start = Number(request?.cursor ?? 0);
      const selected = rows.slice(start, start + (request?.limit ?? rows.length));
      const end = start + selected.length;
      return {
        rows: selected.map(({ body, ...row }) => {
          opened++;
          const value = openPluginCollectionPrivatePayloadV1({ material, ciphertext: body });
          if (!value) throw new Error(`Could not open fixture row ${row.rowId}`);
          return { ...row, value };
        }),
        ...(end < rows.length ? { nextCursor: String(end) } : {}),
        changeCursor: 17,
      };
    };
    const boundary = {
      async query(request: { cursor?: string; limit?: number }) { return open(own, request); },
      sharing: {
        async sharedWithMe(request?: { query?: { cursor?: string; limit?: number } }) { return open(shared, request?.query); },
      },
    };
    const invocation = {
      signal: new AbortController().signal,
      services: { storage: { account: { collection: () => boundary } } },
    } as unknown as PluginInvocationContext;
    let page: Parameters<typeof scanTelemetryExceptions>[0]['page'] = { kind: 'initial', limit: pageSize };
    const seen: string[] = [];
    for (let offset = 0; offset < own.length + shared.length; offset += pageSize) {
      const before = opened;
      const result = await scanTelemetryExceptions({ v: 1, instance, page }, invocation);
      if (result.kind === 'failed') throw new Error(result.failure.code);
      expect(opened - before).toBe(Math.min(pageSize, own.length + shared.length - offset));
      seen.push(...result.observations.flatMap(row => row.kind === 'present' ? [row.localRef.entryId] : []));
      if (result.kind === 'complete') {
        expect(result.evidence).toEqual({ kind: 'walkFinished' });
        break;
      }
      page = { kind: 'continuation', continuation: result.continuation };
    }
    expect(seen).toEqual([...own, ...shared].map(row => row.rowId));
  });

  it.each(['own', 'shared'] as const)('reports a moving walk if an unvisited %s issue is rewritten between pages', async (scope) => {
    const account = createInMemoryAccountCollection({
      definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
      pluginId: 'happier.telemetry',
    });
    let cursor = 17;
    let ordered = ['first', 'unvisited'];
    const boundary = {
      ...account.collection,
      async query(request: { cursor?: string }) {
        return scope === 'own' ? page(request) : { rows: [], changeCursor: cursor };
      },
      sharing: {
        async sharedWithMe(request?: { query?: { cursor?: string } }) {
          return scope === 'shared' ? page(request?.query) : { rows: [], changeCursor: cursor };
        },
      },
    };
    function page(request?: { cursor?: string }) {
      // The persistence frontier is at 'first'. A newer write can move the
      // unvisited row before it, so resumption ends with no further rows.
      const offset = request?.cursor ? ordered.indexOf(request.cursor) + 1 : 0;
      const rowId = ordered[offset];
      return {
        rows: rowId ? [{ rowId, revision: 1, value: { ...record(rowId, 'open', 20),
          environmentId: scope === 'shared' ? '' : 'production' },
          ...(scope === 'shared' ? { ownerAccountId: 'peer', access: 'view' as const } : {}) }] : [],
        ...(offset + 1 < ordered.length ? { nextCursor: rowId } : {}),
        changeCursor: cursor,
      };
    }
    const invocation = {
      signal: new AbortController().signal,
      services: { storage: { account: { collection: () => boundary } } },
    } as unknown as PluginInvocationContext;
    const first = await scanTelemetryExceptions({ v: 1, instance, page: { kind: 'initial', limit: 1 } }, invocation);
    expect(first.kind).toBe('page');
    if (first.kind !== 'page') throw new Error('Expected the first page to continue');
    expect(first.observations.map(row => row.localRef.entryId)).toEqual(['first']);
    cursor += 1;
    ordered = ['unvisited', 'first'];
    const result = await scanTelemetryExceptions({
      v: 1, instance, page: { kind: 'continuation', continuation: first.continuation },
    }, invocation);
    expect(result).toEqual({ kind: 'complete', observations: [], evidence: { kind: 'moving', reason: 'rowOrderChanged' } });
  });

  it('settles without claiming absence when the Home does not provide a shared snapshot cursor', async () => {
    const result = await scanTelemetryExceptions({ v: 1, instance, page: { kind: 'initial', limit: 5 } },
      context({ sharedWithMe: async () => ({ rows: [] }) }));
    expect(result).toMatchObject({ kind: 'complete', evidence: { kind: 'moving', reason: 'rowOrderChanged' } });
    expect(result.kind !== 'failed' && result.observations).toHaveLength(3);
  });

  it('reads Team-shared history only for space left by the own Account rows', async () => {
    let releaseOwn!: () => void;
    const own = new Promise<void>(resolve => { releaseOwn = resolve; });
    const sharedWithMe = vi.fn(async () => ({ rows: [], changeCursor: 0 }));
    const done = scanTelemetryExceptions({ v: 1, instance, page: { kind: 'initial', limit: 5 } },
      context({ sharedWithMe }, () => own));
    try { expect(sharedWithMe).not.toHaveBeenCalled(); }
    finally { releaseOwn(); await done; }
    expect(sharedWithMe).toHaveBeenCalledWith(
      { query: expect.objectContaining({ limit: 2 }) }, { signal: expect.any(AbortSignal) },
    );
    await expect(done).resolves.toMatchObject({ kind: 'complete', evidence: { kind: 'walkFinished' } });
  });
  it('keeps the saved issue estimate off the live Occurrences tab', async () => {
    const issue = await getTelemetryException({ v: 1, instance, localRef: exceptionLocalRefV1('a') }, context());
    if (issue.kind !== 'present') throw new Error('Expected the saved issue');
    const [kind] = TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1.kinds;
    const detail = planTriageDetailTabsV1({ workflowSubject: 'errorIssue',
      entryTabs: kind.detailTabs, entryFacts: issue.snapshot.facts, fixPullRequest: null });
    if (detail.kind !== 'tabs') throw new Error('Expected the issue tabs');
    expect(issue.snapshot.facts).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'events' })]));
    const occurrences = detail.tabs.find(tab => tab.id === 'occurrences');
    expect(occurrences).toBeDefined();
    expect(occurrences).not.toHaveProperty('summary');
  });
  it('hands the detail surface what its occurrence and stack reads need, on the exact read only', async () => {
    const got = TriageGetResultV1Schema.parse(
      await getTelemetryException(
        { v: 1, instance, localRef: exceptionLocalRefV1('a') },
        context(),
      ),
    );
    expect(got).toMatchObject({
      kind: 'present',
      detailData: { v: 1, environmentId: 'production', fingerprint: 'fp-a', status: 'resolved', count: 3,
        firstSeenAtMs: 1, lastSeenAtMs: 10, lastServiceVersion: 'build-2', resolution: { atMs: 10, priorVersions: ['build-1'] } },
    });
    expect(got).not.toHaveProperty('investigationDefaults');
    const scan = TriageScanResultV1Schema.parse(
      await scanTelemetryExceptions({ v: 1, instance, page: { kind: 'initial', limit: 5 } }, context()),
    );
    // Scan rows feed the retained corpus; source-owned presentation stays on the exact read.
    expect(JSON.stringify(scan)).not.toContain('detailData');
  });

  it('reads own Account records newest first with lifecycle states, and keeps them when Team-shared reads are unavailable', async () => {
    const result = TriageScanResultV1Schema.parse(
      await scanTelemetryExceptions(
        { v: 1, instance, page: { kind: 'initial', limit: 10 } },
        context(),
      ),
    );
    expect(result).toMatchObject({
      kind: 'complete',
      evidence: { kind: 'partial', reason: 'sharedIssuesUnavailable' },
    });
    const rows = result.kind === 'complete' ? result.observations : [];
    expect(
      rows.map(
        (row) =>
          row.kind === 'present' && [
            row.localRef.entryId,
            row.snapshot.state.presentation,
            row.snapshot.state.nativeLabel,
          ],
      ),
    ).toEqual([
      // A regressed issue is open: its state word says the lifecycle and the regression speaks once, as its Signal
      // (the detail's lead and the list's Signal), never again as the state pill beside it.
      ['b', 'active', 'Open'],
      ['c', 'closed', 'Ignored'],
      ['a', 'resolved', 'Resolved'],
    ]);
    // The regression is the row's Signal, in the failure tone the lab draws (p7Issues/inbox "Regressed").
    const regressed = rows[0]?.kind === 'present' ? rows[0].snapshot.facts?.find((fact) => fact.id === 'regressed') : undefined;
    expect(regressed).toMatchObject({ importance: 'primary', value: { kind: 'status', value: 'Regressed', tone: 'danger' } });
  });

  it('keeps explicit grants for personal records and treats revoked grants as absence', async () => {
    const shared = { ...record('s', 'open', 40), title: '', environmentId: '' };
    const environmentIssue = { ...record('environment', 'open', 50), title: 'Private Environment issue' };
    const sharing = {
      async sharedWithMe() {
        return {
          changeCursor: 0,
          rows: [
            {
              rowId: 's',
              revision: 2,
              value: shared,
              ownerAccountId: 'owner-1',
              access: 'view',
            },
            { rowId: environmentIssue.id, revision: 1, value: environmentIssue, ownerAccountId: 'owner-1', access: 'view' },
          ],
        };
      },
      async get(address: { ownerAccountId: string; rowId: string }) {
        if (address.rowId === environmentIssue.id) return {
          rowId: environmentIssue.id, revision: 1, value: environmentIssue, ownerAccountId: 'owner-1', access: 'view',
        };
        if (address.rowId !== 's')
          throw new PluginError({ code: 'collection_access_forbidden', message: 'Grant revoked' });
        return {
          rowId: 's',
          revision: 2,
          value: shared,
          ownerAccountId: 'owner-1',
          access: 'view',
        };
      },
    };
    const scan = TriageScanResultV1Schema.parse(
      await scanTelemetryExceptions(
        { v: 1, instance, page: { kind: 'initial', limit: 2 } },
        context(sharing),
      ),
    );
    if (scan.kind !== 'page') throw new Error('Expected the first two issues');
    const rest = TriageScanResultV1Schema.parse(await scanTelemetryExceptions(
      { v: 1, instance, page: { kind: 'continuation', continuation: scan.continuation } },
      context(sharing),
    ));
    if (rest.kind !== 'page') throw new Error('Expected the second page of issues');
    const finished = TriageScanResultV1Schema.parse(await scanTelemetryExceptions(
      { v: 1, instance, page: { kind: 'continuation', continuation: rest.continuation } },
      context(sharing),
    ));
    expect(finished).toMatchObject({ kind: 'complete', observations: [], evidence: { kind: 'walkFinished' } });
    const all = [...scan.observations, ...rest.observations];
    expect(
      all.map((row) => row.kind === 'present' && row.localRef.collisionScope),
    ).toEqual(['environment:production', 'environment:production', 'environment:production', 'account:owner-1']);
    expect(JSON.stringify(all)).not.toContain('fp-s');

    const exact = TriageGetResultV1Schema.parse(
      await getTelemetryException(
        { v: 1, instance, localRef: exceptionLocalRefV1('s', 'owner-1') },
        context(sharing),
      ),
    );
    expect(exact).toMatchObject({ kind: 'present' });
    expect(exact.kind === 'present' && exact.snapshot.scopeUnitId).toBeUndefined();
    expect(JSON.stringify(exact)).not.toContain('fp-s');
    const legacy = await getTelemetryException({ v: 1, instance, localRef: exceptionLocalRefV1(environmentIssue.id, 'owner-1') },
      context(sharing));
    expect(legacy).toMatchObject({ kind: 'present', snapshot: { title: environmentIssue.title } });
    expect(legacy.kind === 'present' && legacy.detailData).not.toHaveProperty('fingerprint');
    expect(legacy.kind === 'present' && legacy.detailData).not.toHaveProperty('memberCollectorId');
    const revoked = TriageGetResultV1Schema.parse(
      await getTelemetryException(
        { v: 1, instance, localRef: exceptionLocalRefV1('x', 'owner-1') },
        context(sharing),
      ),
    );
    expect(revoked).toMatchObject({ kind: 'absent' });
  });

  it.each([
    ['collection_unavailable', { kind: 'absent' }],
    ['collection_content_unavailable', { kind: 'unresolved', failure: { code: 'collection_content_unavailable' } }],
    ['plugin_account_storage_unavailable', { kind: 'unresolved', failure: { code: 'plugin_account_storage_unavailable' } }],
  ] as const)('projects the shared Collection read refusal %s', async (code, expected) => {
    const localRef = exceptionLocalRefV1('s', 'owner-1');
    const result = await getTelemetryException({ v: 1, instance, localRef }, context({
      async get() {
        throw new PluginError({ code });
      },
    }));
    expect(TriageGetResultV1Schema.parse(result)).toMatchObject({ localRef, ...expected });
  });
});
