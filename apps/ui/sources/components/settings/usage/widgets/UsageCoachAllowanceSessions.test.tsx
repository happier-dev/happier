import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it } from 'vitest';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainSessionByIdResponseFixture, createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { SESSION_LIST_DOCUMENT_ADMISSION } from '@/sync/domains/session/sessionDocumentAdmission';
import { storage } from '@/sync/domains/state/storage';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { UsageCoachAllowanceSessions } from './UsageCoachAllowanceSessions';

const allowance = {
  account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' },
  meterId: 'weekly',
  resetAtMs: 1,
  qualification: 'confirmed',
} as const;

let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
afterEach(async () => { standardCleanup(); await home?.dispose(); home = undefined; });

it('opens owner metadata for live approvals from the cold compact rows', async () => {
  const claudeAllowance = { ...allowance, account: {
    service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'claude-allowance',
  } };
  const rows = [
    { id: 'approval-one', version: 15, active: true },
    { id: 'approval-two', version: 14, active: true },
    { id: 'stopped', version: 17, active: false },
    { id: 'blocked-input', version: 19, active: false },
  ];
  home = await serveActionHomes({
    homes: [{ key: 'main', serverUrl: 'https://coach-cold-approvals.test', accountId: 'coach-owner' }],
    route: request => {
      const row = rows.find(({ id }) => request.path === `/v2/sessions/${id}`);
      if (!row) return request.path === '/v1/kv/bulk' ? Response.json({ values: [] })
        : createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
      return Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({
        id: row.id, active: row.active, activeAt: row.version, updatedAt: row.version, metadataVersion: row.version,
        agentState: row.active ? { requests: { approval: { kind: 'permission', tool: 'Write', arguments: {}, createdAt: 1 } } } : null,
        metadata: { path: '/repo', host: 'local', flavor: 'claude', name: row.id,
          connectedServices: { v: 2, bindingsByServiceId: {
            'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'claude-allowance' },
          } } },
      })));
    },
  });
  const server = home.homes.main!;
  publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  storage.getState().applyServerScopedSessionListRows(server.id, rows.map(row =>
    createSessionListRenderableSessionFixture({
      id: row.id, active: row.active, meaningfulActivityAt: row.version,
      metadataLayoutVersion: 1, metadataVersion: 0, metadataUnavailable: false,
      metadata: { name: row.id, path: '' }, hasPendingPermissionRequests: row.active,
      hasPendingUserActionRequests: false, canApprovePermissions: true,
      [SESSION_LIST_DOCUMENT_ADMISSION]: {
        scope: 'coach-owner', encryptionMode: 'plain', metadataAudience: 'owner', dataEncryptionKey: null,
        metadataLayoutVersion: 1, observedMetadataLayoutVersion: 1, observedMetadataVersion: row.version,
      },
    })), { source: 'rowOnly', mode: 'append' });
  expect(storage.getState().sessions).toEqual({});

  const screen = await renderScreen(<UsageCoachAllowanceSessions lifetime={lifetime} allowance={claudeAllowance} testID="allowance" />);
  try {
    await expect.poll(() => screen.findByTestId('allowance.approval-two') !== null).toBe(true);
    expect(screen.findByTestId('allowance.approval-one')).toBeTruthy();
    const reads = home.httpRequests.filter(request => request.path === '/v2/sessions/read-batch')
      .map(request => SessionReadBatchRequestV1Schema.parse(request.body));
    expect(reads.map(read => read.sessionIds)).toEqual([['approval-one'], ['approval-two']]);
    expect(reads.every(read => !read.messages && !read.turns)).toBe(true);
    expect(screen.findByTestId('allowance.stopped')).toBeNull();
    expect(screen.findByTestId('allowance.blocked-input')).toBeNull();
  } finally {
    await screen.unmount();
  }
});

it.each(['three matches', 'finding closes', 'scope retires', 'three matches after a Session disappears'] as const)(
  'reads cold allowance candidates in order until %s', async stop => {
    const disappears = stop === 'three matches after a Session disappears';
    const releaseFirstRead = createDeferred<void>();
    const firstReadReturned = createDeferred<void>();
    const candidates = [
      { id: 'waiting', updatedAt: 10 },
      { id: 'different-plan', updatedAt: 60 },
      { id: 'unreadable', updatedAt: 50 },
      ...(disappears ? [{ id: 'disappeared', updatedAt: 45 }] : []),
      { id: 'recent', updatedAt: 40 },
      { id: 'older', updatedAt: 30 },
      { id: 'extra', updatedAt: 20 },
    ];
    home = await serveActionHomes({
      homes: [{ key: 'main', serverUrl: 'https://coach-reload.test', accountId: 'coach-owner' }],
      route: async request => {
        const candidate = candidates.find(({ id }) => request.path === `/v2/sessions/${id}`);
        if (!candidate) return request.path === '/v1/kv/bulk' ? Response.json({ values: [] })
          : createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
        if (candidate.id === 'waiting') {
          await releaseFirstRead.promise;
          firstReadReturned.resolve();
        }
        if (candidate.id === 'unreadable') return Response.json({ error: 'forbidden' }, { status: 403 });
        if (candidate.id === 'disappeared') return Response.json({ error: 'not_found' }, { status: 404 });
        return Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({
          ...candidate, active: candidate.id === 'waiting', activeAt: candidate.updatedAt, metadataVersion: 1,
          agentState: candidate.id === 'waiting'
            ? { requests: { approval: { kind: 'permission', tool: 'Bash', arguments: {}, createdAt: candidate.updatedAt } } }
            : null,
          metadata: { path: '/repo', host: 'local', flavor: 'codex', name: candidate.id,
            sessionWorkStateV1: { v: 1, backendId: 'codex', updatedAt: 1,
              items: [{ id: 'goal', kind: 'goal', origin: 'happier', title: 'Release checklist', status: 'active', updatedAt: 1 }] },
            connectedServices: { v: 2, bindingsByServiceId: {
              'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile',
                profileId: candidate.id === 'different-plan' ? 'personal' : 'work' },
            } } },
        })));
      },
    });
    const server = home.homes.main!;
    publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    expect(lifetime.scope).toEqual({ serverId: server.id, accountId: 'coach-owner' });
    const readRequests = () => home!.httpRequests.filter(request => request.path === '/v2/sessions/read-batch');
    const readIds = () => readRequests().map(request => {
        expect(request.home).toBe('main');
        expect(request.accountId).toBe('coach-owner');
        const demand = SessionReadBatchRequestV1Schema.parse(request.body);
        expect(demand.messages).toBeUndefined();
        expect(demand.turns).toBeUndefined();
        return demand.sessionIds;
      });
    storage.getState().applyServerScopedSessionListRows(server.id, candidates.map(candidate =>
      createSessionListRenderableSessionFixture({
        ...candidate, metadataLayoutVersion: 1, metadataVersion: 1, meaningfulActivityAt: candidate.updatedAt,
        metadata: { path: '/repo', host: 'local', flavor: 'codex', name: candidate.id },
        workDisplay: { v: 1, primaryItem: null, hasActiveGoal: true },
        hasPendingUserActionRequests: candidate.id === 'waiting',
      })), { source: 'rowOnly', mode: 'append' });
    expect(storage.getState().sessions).toEqual({});

    const screen = await renderScreen(<></>);
    try {
      expect(readIds()).toEqual([]);
      await screen.update(<UsageCoachAllowanceSessions lifetime={lifetime} allowance={allowance} testID="allowance" />);
      await expect.poll(readIds).toEqual([['waiting']]);
      if (stop === 'finding closes') await screen.update(<></>);
      if (stop === 'scope retires') retireActiveServerAccountScopeLifetime();
      await act(async () => {
        releaseFirstRead.resolve();
        await firstReadReturned.promise;
      });
      if (stop === 'finding closes' || stop === 'scope retires') {
        expect(readRequests()[0]?.signal?.aborted).toBe(true);
        expect(readIds()).toEqual([['waiting']]);
        expect(storage.getState().sessions.waiting).toBeUndefined();
        return;
      }

      await expect.poll(() => screen.findByTestId('allowance.older') !== null).toBe(true);
      expect(readIds()).toEqual([['waiting'], ['different-plan'], ['unreadable'],
        ...(disappears ? [['disappeared']] : []), ['recent'], ['older']]);
      expect(screen.findByTestId('allowance.waiting')).toBeTruthy();
      expect(screen.findByTestId('allowance.recent')).toBeTruthy();
      for (const id of ['different-plan', 'unreadable', 'disappeared', 'extra']) {
        expect(screen.findByTestId(`allowance.${id}`)).toBeNull();
      }
    } finally {
      releaseFirstRead.resolve();
      await screen.unmount();
    }
  },
);
