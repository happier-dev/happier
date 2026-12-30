import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it } from 'vitest';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import { encodeBase64 } from '@/encryption/base64';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainSessionByIdResponseFixture, createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createServedHomeAccountToken, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { SESSION_LIST_DOCUMENT_ADMISSION } from '@/sync/domains/session/sessionDocumentAdmission';
import { storage } from '@/sync/domains/state/storage';
import { Encryption } from '@/sync/encryption/encryption';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { UsageCoachAllowanceSessionScope, UsageCoachAllowanceSessions } from './UsageCoachAllowanceSessions';

const allowance = {
  account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' },
  meterId: 'weekly',
  resetAtMs: 1,
  qualification: 'confirmed',
} as const;

let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
afterEach(async () => { standardCleanup(); await home?.dispose(); home = undefined; });

it.each(['plain', 'e2ee'] as const)('batches cold %s owner metadata across findings and shows a late match', async accountMode => {
  const claudeAllowance = { ...allowance, account: {
    service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'claude-allowance',
  } };
  const rows = [
    ...Array.from({ length: 50 }, (_, index) => ({ id: `other-${index}`, version: 100 - index, active: true })),
    { id: 'late-match', version: 15, active: true },
    { id: 'stopped', version: 17, active: false },
    { id: 'blocked-input', version: 19, active: false },
  ];
  const accountId = 'coach-owner';
  const secret = new Uint8Array(32).fill(7);
  const sessionKey = new Uint8Array(32).fill(9);
  const encryption = accountMode === 'e2ee' ? await Encryption.create(secret) : null;
  await encryption?.initializeSessions(new Map(rows.map(row => [row.id, sessionKey])));
  const dataEncryptionKey = encryption
    ? encodeBase64(await encryption.encryptEncryptionKey(sessionKey, { suite: 'legacy', purpose: 'session' }))
    : null;
  const metadataLayoutVersion = encryption ? 0 : 1;
  home = await serveActionHomes({
    homes: [{ key: 'main', serverUrl: 'https://coach-cold-approvals.test', accountId, accountMode,
      ...(encryption ? {
        credentials: { token: createServedHomeAccountToken(accountId), secret: encodeBase64(secret, 'base64url') },
        encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }),
      } : {}),
    }],
    route: async request => {
      const row = rows.find(({ id }) => request.path === `/v2/sessions/${id}`);
      if (!row) return request.path === '/v1/kv/bulk' ? Response.json({ values: [] })
        : createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
      const session = createSessionFixture({
        id: row.id, active: row.active, activeAt: row.version, updatedAt: row.version, metadataVersion: row.version,
        agentState: row.active ? { requests: { approval: { kind: 'permission', tool: 'Write', arguments: {}, createdAt: 1 } } } : null,
        metadata: { path: '/repo', host: 'local', flavor: 'claude', name: row.id,
          connectedServices: { v: 2, bindingsByServiceId: {
            'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: row.id === 'late-match' ? 'claude-allowance' : 'different-account' },
          } } },
      });
      const plain = createPlainSessionByIdResponseFixture(session);
      const cipher = encryption?.getSessionEncryption(row.id);
      if (!cipher) return Response.json(plain);
      const { ownerMetadata: _ownerMetadata, ...legacyRecord } = plain.session;
      return Response.json({ session: {
        ...legacyRecord, encryptionMode: accountMode, dataEncryptionKey, metadataLayoutVersion,
        metadata: await cipher.encryptMetadata(session.metadata!),
        agentState: session.agentState ? await cipher.encryptAgentState(session.agentState) : null,
      } });
    },
  });
  const server = home.homes.main!;
  publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  storage.getState().applyServerScopedSessionListRows(server.id, rows.map(row =>
    createSessionListRenderableSessionFixture({
      id: row.id, active: row.active, meaningfulActivityAt: row.version,
      metadataLayoutVersion, metadataVersion: 0, metadataUnavailable: false,
      metadata: { name: row.id, path: '' }, hasPendingPermissionRequests: row.active,
      hasPendingUserActionRequests: false, canApprovePermissions: true,
      [SESSION_LIST_DOCUMENT_ADMISSION]: {
        scope: accountId, encryptionMode: accountMode, metadataAudience: 'owner', dataEncryptionKey,
        metadataLayoutVersion, observedMetadataLayoutVersion: metadataLayoutVersion, observedMetadataVersion: row.version,
      },
    })), { source: 'rowOnly', mode: 'append' });
  expect(storage.getState().sessions).toEqual({});

  const screen = await renderScreen(<UsageCoachAllowanceSessionScope lifetime={lifetime}>
    <UsageCoachAllowanceSessions lifetime={lifetime} allowance={claudeAllowance} testID="allowance" />
    <UsageCoachAllowanceSessions lifetime={lifetime} allowance={allowance} testID="other-allowance" />
  </UsageCoachAllowanceSessionScope>);
  try {
    await expect.poll(() => screen.findByTestId('allowance.late-match') !== null, { timeout: 5000 }).toBe(true);
    expect(screen.findByTestId('other-allowance.late-match')).toBeNull();
    const reads = home.httpRequests.filter(request => request.path === '/v2/sessions/read-batch')
      .map(request => SessionReadBatchRequestV1Schema.parse(request.body));
    const readIds = reads.flatMap(read => read.sessionIds);
    expect(reads.length, `${readIds.length} Session entries, ${new Set(readIds).size} distinct IDs`).toBe(1);
    expect(readIds).toEqual(rows.filter(row => row.active).map(row => row.id));
    expect(reads.every(read => !read.includeMessages)).toBe(true);
    expect(screen.findByTestId('allowance.stopped')).toBeNull();
    expect(screen.findByTestId('allowance.blocked-input')).toBeNull();
  } finally {
    await screen.unmount();
  }
}, 10_000);

it.each(['three matches', 'finding closes', 'scope retires', 'three matches after a Session disappears'] as const)(
  'batches cold allowance candidates and handles %s', async stop => {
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
        expect(demand.includeMessages).toBe(false);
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
      await screen.update(<UsageCoachAllowanceSessionScope lifetime={lifetime}>
        <UsageCoachAllowanceSessions lifetime={lifetime} allowance={allowance} testID="allowance" />
      </UsageCoachAllowanceSessionScope>);
      const batchIds = candidates.map(({ id }) => id);
      await expect.poll(readIds).toEqual([batchIds]);
      if (stop === 'finding closes') await screen.update(<></>);
      if (stop === 'scope retires') retireActiveServerAccountScopeLifetime();
      await act(async () => {
        releaseFirstRead.resolve();
        await firstReadReturned.promise;
      });
      if (stop === 'finding closes' || stop === 'scope retires') {
        expect(readRequests()[0]?.signal?.aborted).toBe(true);
        expect(readIds()).toEqual([batchIds]);
        expect(storage.getState().sessions.waiting).toBeUndefined();
        return;
      }

      await expect.poll(() => screen.findByTestId('allowance.older') !== null).toBe(true);
      expect(readIds()).toEqual([batchIds]);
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
