import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it } from 'vitest';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainSessionByIdResponseFixture, createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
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
