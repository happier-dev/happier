import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol';
import { INBOX_GET_ACTION_ID_V1, INBOX_NOTICE_DISMISS_ACTION_ID_V1, INBOX_NOTICE_REMINDER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/appShellActionIdsV1';
import { createCliInboxReadAction } from '@/session/actions/inboxActions';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { afterEach, expect, it, vi } from 'vitest';
import { projectAccountNoticeInboxItemV1, readOwnedNoticeArtifactV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { createAccountArtifactStore } from './accountArtifactStore';
import { createPlainAccountArtifactHttpBoundary } from './accountArtifactStore.testkit';

afterEach(() => vi.restoreAllMocks());

const noticeInput = {
  accountId: 'owner',
  source: { kind: 'host', topic: 'work_suggestion', sourceInstanceId: 'selected-repository',
    subject: 'production-regression', operation: { kind: 'new_session', target: { serverId: 'home', machineId: 'machine', directory: '/work/repository' } } },
  type: 'update',
  title: 'Review regression',
  resolved: false,
  suggestion: { fingerprint: 'reproduced-failure', observation: { runId: 'run-1', stepId: 'read' },
    itemTitle: 'Review regression', sessionTitle: 'Incident response',
    reason: { kind: 'item_blocked', sinceMs: 100, statusReason: 'blocked' }, observedAtMs: 100 },
} as const;

it('publishes one quiet owned card and keeps equal evidence on the same notice', async () => {
  const boundary = createPlainAccountArtifactHttpBoundary();
  const createStore = () => createAccountArtifactStore({ credentials: boundary.credentials,
    getAccountEncryptionMode: async () => 'plain' });
  const first = await createStore().writeNotice(noticeInput);
  expect(first).toMatchObject({ changed: true, opened: true, pushWorthy: false });
  expect(await createStore().writeNotice({ ...noticeInput, title: 'Renamed work item',
    suggestion: { ...noticeInput.suggestion, itemTitle: 'Renamed work item', sessionTitle: 'Renamed Session',
      reason: { ...noticeInput.suggestion.reason, sinceMs: 200 },
      observation: { runId: 'run-2', stepId: 'read' }, observedAtMs: 200 } }))
    .toMatchObject({ artifactId: first.artifactId, revision: first.revision, changed: false });
  const row = await createStore().read(first.artifactId, { includeSharedAudience: false, ownerOnly: true });
  expect(row).not.toBeNull();
  const admitted = readOwnedNoticeArtifactV1(row!, 'owner');
  expect(admitted).toMatchObject({ kind: 'account_notice.v1', title: noticeInput.title,
    source: noticeInput.source, suggestion: noticeInput.suggestion, status: 'open', resolved: false });
  expect(readOwnedNoticeArtifactV1(row!, 'different-person')).toBeNull();
  if (admitted?.kind !== 'account_notice.v1') throw new Error('Expected an owned Account notice');
  expect(projectAccountNoticeInboxItemV1({ artifactId: first.artifactId, serverId: 'home',
    createdAt: 1, header: admitted, pageRoute: '/inbox' })).toMatchObject({ view: 'needs_you', type: 'update' });
  expect(boundary.rows.size).toBe(1);
});

it('returns the same private suggestion facts through the Agent Inbox Action', async () => {
  const boundary = createPlainAccountArtifactHttpBoundary();
  const store = createAccountArtifactStore({ credentials: boundary.credentials, getAccountEncryptionMode: async () => 'plain' });
  await store.writeNotice(noticeInput);
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    appShellAction: createCliInboxReadAction({ store, accountId: 'owner', serverId: 'home' }) });
  const context: ActionExecutorContext = {
    surface: 'agent',
    actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
    serverId: 'home', authority: 'account_automation', runtimeAccountId: 'owner', expectedAccountId: 'owner',
  };
  expect(await executor.execute(INBOX_GET_ACTION_ID_V1, {}, context)).toMatchObject({
    ok: true, result: { items: [{ title: 'Review regression', suggestion: {
      itemTitle: 'Review regression', sessionTitle: 'Incident response',
      reason: { kind: 'item_blocked', sinceMs: 100, statusReason: 'blocked' },
    } }] },
  });
});

it('keeps operation targets separate and does not create a notice from a positive resolution alone', async () => {
  const boundary = createPlainAccountArtifactHttpBoundary();
  const store = createAccountArtifactStore({ credentials: boundary.credentials, getAccountEncryptionMode: async () => 'plain' });
  expect(await store.writeNotice({ ...noticeInput, resolved: true })).toMatchObject({ changed: false });
  expect(boundary.rows.size).toBe(0);
  const first = await store.writeNotice(noticeInput);
  const another = await store.writeNotice({ ...noticeInput, source: { ...noticeInput.source,
    operation: { ...noticeInput.source.operation, target: { ...noticeInput.source.operation.target, directory: '/work/other' } } } });
  expect(another.artifactId).not.toBe(first.artifactId);
  expect(boundary.rows.size).toBe(2);
});

it('refuses a started-work address supplied by suggestion publication', async () => {
  const boundary = createPlainAccountArtifactHttpBoundary();
  const store = createAccountArtifactStore({ credentials: boundary.credentials, getAccountEncryptionMode: async () => 'plain' });
  const unprovenSuggestion = { ...noticeInput.suggestion, linkedWork: { serverId: 'home', sessionId: 'unproven' } };
  await expect(store.writeNotice({ ...noticeInput, suggestion: unprovenSuggestion })).rejects.toBeDefined();
  expect(boundary.rows.size).toBe(0);
});

it('keeps a private dismissal and reminder through rewording, material recurrence, and positive resolution', async () => {
  const boundary = createPlainAccountArtifactHttpBoundary();
  const store = createAccountArtifactStore({ credentials: boundary.credentials, getAccountEncryptionMode: async () => 'plain' });
  const first = await store.writeNotice(noticeInput);
  const { artifactId } = first;
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    appShellAction: createCliInboxReadAction({ store, accountId: 'owner', serverId: 'home' }) });
  const context = { surface: 'cli', authority: 'account_automation', serverId: 'home',
    runtimeAccountId: 'owner', expectedAccountId: 'owner' } as const;
  const read = async () => {
    const artifact = await store.read(artifactId, { includeSharedAudience: false, ownerOnly: true });
    if (!artifact) throw new Error('Missing private suggestion');
    return artifact;
  };
  const dismiss = async (reason: string) => {
    const result = await executor.execute(INBOX_NOTICE_DISMISS_ACTION_ID_V1, {
      artifactId, operation: 'dismiss', expectedRevision: (await read()).revision, reason,
    }, context);
    expect(result).toMatchObject({ ok: true, result: { status: 'dismissed', revision: (await read()).revision } });
    if (!result.ok || !result.result || typeof result.result !== 'object' || !('revision' in result.result)) {
      throw new Error('Missing committed dismissal revision');
    }
    return result.result.revision;
  };
  const remindAt = Date.now() + 60_000;
  expect(await executor.execute(INBOX_NOTICE_REMINDER_SET_ACTION_ID_V1, {
    artifactId, expectedRevision: (await read()).revision, remindAt,
  }, context)).toMatchObject({ ok: true, result: { remindAt } });
  const firstDismissal = await dismiss('Already covered this week');
  expect(await store.writeNotice({ ...noticeInput, title: 'Reworded title',
    suggestion: { ...noticeInput.suggestion, observation: { runId: 'run-2', stepId: 'read' }, observedAtMs: 200 } }))
    .toMatchObject({ artifactId, changed: false });
  expect((await read()).header).toMatchObject({ dismissalReason: 'Already covered this week', status: 'dismissed', remindAt });
  expect(await executor.execute(INBOX_NOTICE_DISMISS_ACTION_ID_V1, {
    artifactId, operation: 'undo', expectedRevision: firstDismissal,
  }, context)).toMatchObject({ ok: true, result: { status: 'restored' } });
  const restored = await read();
  expect(restored.header).toMatchObject({ status: 'open', remindAt });
  expect(restored.header).not.toHaveProperty('dismissalReason');

  const staleDismissal = await dismiss('Waiting for new evidence');
  const changedEvidence = { ...noticeInput, suggestion: { ...noticeInput.suggestion,
    fingerprint: 'reproduced-differently', observation: { runId: 'run-3', stepId: 'read' }, observedAtMs: 300 } };
  expect(await store.writeNotice(changedEvidence)).toMatchObject({ artifactId, changed: true, opened: true, pushWorthy: false });
  const reopened = await read();
  expect(reopened.header).toMatchObject({ status: 'open', remindAt, suggestion: changedEvidence.suggestion });
  expect(reopened.header).not.toHaveProperty('dismissalReason');
  expect(await executor.execute(INBOX_NOTICE_DISMISS_ACTION_ID_V1, {
    artifactId, operation: 'undo', expectedRevision: staleDismissal,
  }, context)).toMatchObject({ ok: false, errorCode: 'usage_notice_changed' });

  const positivelyResolved = { ...changedEvidence, resolved: true, suggestion: { ...changedEvidence.suggestion,
    observation: { runId: 'run-4', stepId: 'read' }, observedAtMs: 400 } };
  expect(await store.writeNotice(positivelyResolved)).toMatchObject({ artifactId, changed: true, opened: false, pushWorthy: false });
  expect((await read()).header).toMatchObject({ resolved: true });
  expect((await read()).header).not.toHaveProperty('remindAt');
  expect(await store.writeNotice(changedEvidence)).toMatchObject({ artifactId, changed: false });
  expect((await read()).header).toMatchObject({ resolved: true });
  expect(await store.writeNotice({ ...changedEvidence, suggestion: { ...changedEvidence.suggestion,
    observation: { runId: 'run-5', stepId: 'read' }, observedAtMs: 500 } }))
    .toMatchObject({ artifactId, changed: true, opened: true, pushWorthy: false });
  expect((await read()).header).toMatchObject({ resolved: false, status: 'open' });
  expect(boundary.rows.size).toBe(1);
});

it('refreshes named source coverage on the same dismissed card while preserving the choice', async () => {
  const boundary = createPlainAccountArtifactHttpBoundary();
  const store = createAccountArtifactStore({ credentials: boundary.credentials, getAccountEncryptionMode: async () => 'plain' });
  const actionId = 'example.source/actions/scan';
  const partial = { actionId, kind: 'partial', reason: 'pagination_evidence_missing' } as const;
  const complete = { actionId, kind: 'complete' } as const;
  const first = await store.writeNotice({ ...noticeInput, suggestion: { ...noticeInput.suggestion, sourceCoverage: partial } });
  const { artifactId } = first;
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    appShellAction: createCliInboxReadAction({ store, accountId: 'owner', serverId: 'home' }) });
  const context = { surface: 'cli', authority: 'account_automation', serverId: 'home',
    runtimeAccountId: 'owner', expectedAccountId: 'owner' } as const;
  expect(await executor.execute(INBOX_NOTICE_DISMISS_ACTION_ID_V1, {
    artifactId, operation: 'dismiss', expectedRevision: first.revision, reason: 'Covered already',
  }, context)).toMatchObject({ ok: true });
  const observation = { runId: 'run-2', stepId: 'read-again' };
  expect(await store.writeNotice({ ...noticeInput,
    suggestion: { ...noticeInput.suggestion, observation, sourceCoverage: complete } }))
    .toMatchObject({ artifactId, changed: true, opened: false, pushWorthy: false });
  const row = await store.read(artifactId, { includeSharedAudience: false, ownerOnly: true });
  if (!row) throw new Error('Missing private suggestion');
  expect(readOwnedNoticeArtifactV1(row, 'owner')).toMatchObject({
    status: 'dismissed', dismissalReason: 'Covered already', suggestion: { observation, sourceCoverage: complete },
  });
  expect(boundary.rows.size).toBe(1);
});
