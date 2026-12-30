import { afterEach, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol';
import { readAccountNoticeArtifactV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { findCompiledActionCliCommand } from '@/cli/actions/compiledCommands';
import { parseActionCliCommandInput } from '@/cli/actions/parseCommandInput';
import { createCliInboxReadAction } from '@/session/actions/inboxActions';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createAccountArtifactStore } from './accountArtifactStore';
import { createPlainAccountArtifactHttpBoundary } from './accountArtifactStore.testkit';

afterEach(() => vi.restoreAllMocks());

it('preserves ordinary and Watch previews in a plain Account’s Artifact list and Inbox', async () => {
  const boundary = createPlainAccountArtifactHttpBoundary();
  const store = createAccountArtifactStore({ credentials: boundary.credentials,
    getAccountEncryptionMode: async () => 'plain' });
  const ordinary = await store.writeNotice({ accountId: 'owner', source: { kind: 'plugin',
    pluginId: 'happier.triage', itemId: 'ordinary-review' }, type: 'update', title: 'Review',
    body: 'Review the change', resolved: false });
  const watch = await store.writeNotice({ accountId: 'owner', source: { kind: 'host', topic: 'notify_me',
    actionRequestId: 'watch-review' }, type: 'update', title: 'Watch', body: 'Inbox update', resolved: false,
    listItems: [{ id: 'item', fields: { question: 'Selected Discussion question' }, answered: false,
      open: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'item' } }] });
  const { items } = await store.list({ ownerAccountId: 'owner' });
  const ordinaryHeader = items.find(row => row.artifactId === ordinary.artifactId)?.header;
  const watchHeader = items.find(row => row.artifactId === watch.artifactId)?.header;
  const openedOrdinary = await store.read(ordinary.artifactId, { includeSharedAudience: false });
  expect(ordinaryHeader).toMatchObject({ excerpt: expect.stringContaining('Review the change') });
  expect(ordinaryHeader?.excerpt).toBe(openedOrdinary?.body);
  expect(watchHeader).toMatchObject({ excerpt: expect.stringContaining('Inbox update') });
  expect(JSON.stringify(watchHeader)).not.toContain('Selected Discussion question');
  const inbox = createCliInboxReadAction({ store, accountId: 'owner', serverId: 'home' });
  expect(await inbox({ actionId: 'inbox.get', input: {}, context: { surface: 'cli', expectedAccountId: 'owner' } }))
    .toMatchObject({ items: expect.arrayContaining([
      expect.objectContaining({ title: 'Review', context: 'Review the change' }),
      expect.objectContaining({ title: 'Watch', context: 'Inbox update' }),
    ]) });
});

it('reopens the same private notice after dismissal, resolution and a new request', async () => {
  const boundary = createPlainAccountArtifactHttpBoundary();
  const createStore = () => createAccountArtifactStore({ credentials: boundary.credentials,
    getAccountEncryptionMode: async () => 'plain' });
  const store = createStore();
  const input = { accountId: 'owner', source: { kind: 'plugin' as const,
    pluginId: 'happier.triage', itemId: 'stable-review-needs-you' },
    type: 'decision' as const, title: 'Review needs you', resolved: false };
  const first = await store.writeNotice(input);
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    appShellAction: createCliInboxReadAction({ store, accountId: 'owner', serverId: 'home' }) });
  const command = findCompiledActionCliCommand(['inbox', 'notice', 'dismiss']);
  if (!command) throw new Error('Missing Inbox notice command');
  const displayed = await store.read(first.artifactId, { includeSharedAudience: false });
  if (!displayed) throw new Error('Missing private notice');
  const parsed = parseActionCliCommandInput(command, [...command.path, '--artifact-id', first.artifactId,
    '--expected-revision-json', JSON.stringify(displayed.revision)]);
  if (!parsed.ok) throw new Error(parsed.message);
  const dismissed = await executor.execute(command.actionId, parsed.callerOverlay,
    { surface: 'cli', authority: 'account_automation', serverId: 'home',
      runtimeAccountId: 'owner', expectedAccountId: 'owner' });
  if (!dismissed.ok) throw new Error(dismissed.error);
  expect(dismissed.result).toEqual({ artifactId: first.artifactId, status: 'dismissed' });
  // A repeated hint for the same unresolved request preserves the person's dismissal.
  expect(await store.writeNotice(input)).toMatchObject({ artifactId: first.artifactId, opened: false });
  expect(await store.read(first.artifactId, { includeSharedAudience: false }))
    .toMatchObject({ header: { status: 'dismissed', resolved: false } });
  await store.writeNotice({ ...input, resolved: true });
  // The retained notice, rather than process-local memory, owns recurrence.
  const restarted = createStore();
  expect(await restarted.writeNotice(input))
    .toMatchObject({ artifactId: first.artifactId, changed: true, opened: true, pushWorthy: true });
  const renewed = await restarted.read(first.artifactId, { includeSharedAudience: false });
  expect(renewed && readAccountNoticeArtifactV1(renewed))
    .toMatchObject({ status: 'open', resolved: false, source: input.source });
  expect(boundary.rows.size).toBe(1);
});

it('restores a private dismissal at its committed revision and rejects Undo after resolution', async () => {
  const boundary = createPlainAccountArtifactHttpBoundary();
  const store = createAccountArtifactStore({ credentials: boundary.credentials,
    getAccountEncryptionMode: async () => 'plain' });
  const input = { accountId: 'owner', source: { kind: 'plugin' as const,
    pluginId: 'happier.triage', itemId: 'stable-review-needs-you' },
    type: 'decision' as const, title: 'Review needs you', resolved: false };
  const { artifactId } = await store.writeNotice(input);
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    appShellAction: createCliInboxReadAction({ store, accountId: 'owner', serverId: 'home' }) });
  const context = { surface: 'cli', authority: 'account_automation', serverId: 'home',
    runtimeAccountId: 'owner', expectedAccountId: 'owner' } as const;
  const read = async () => {
    const artifact = await store.read(artifactId, { includeSharedAudience: false });
    if (!artifact) throw new Error('Missing private notice');
    return artifact;
  };
  const remindAt = Date.now() + 60_000;
  expect(await executor.execute('inbox.notice.reminder.set', {
    artifactId, expectedRevision: (await read()).revision, remindAt,
  }, context)).toMatchObject({ ok: true, result: { artifactId, remindAt } });
  const displayed = await read();
  const dismiss = await executor.execute('inbox.notice.dismiss', {
    artifactId, operation: 'dismiss', expectedRevision: displayed.revision,
  }, context);
  const dismissed = await read();
  expect(dismiss).toMatchObject({ ok: true, result: { artifactId, status: 'dismissed', revision: dismissed.revision } });
  expect(dismissed.header).toMatchObject({ status: 'dismissed', resolved: false });
  if (!dismiss.ok || !dismiss.result || typeof dismiss.result !== 'object' || !('revision' in dismiss.result)) throw new Error('Missing dismissal revision');
  expect(await executor.execute('inbox.notice.dismiss', {
    artifactId, operation: 'undo', expectedRevision: dismiss.result.revision,
  }, context)).toMatchObject({ ok: true, result: { artifactId, status: 'restored' } });
  const restored = await read();
  expect(restored).toMatchObject({ header: { status: 'open', resolved: false, remindAt }, body: displayed.body });

  expect(await executor.execute('inbox.notice.dismiss', {
    artifactId, operation: 'dismiss', expectedRevision: restored.revision,
  }, context)).toMatchObject({ ok: true, result: { status: 'dismissed' } });
  const beforeResolution = await read();
  await store.writeNotice({ ...input, resolved: true });
  const resolved = await read();
  expect(await executor.execute('inbox.notice.dismiss', {
    artifactId, operation: 'undo', expectedRevision: beforeResolution.revision,
  }, context)).toMatchObject({ ok: false, errorCode: 'usage_notice_changed' });
  expect(await executor.execute('inbox.notice.dismiss', {
    artifactId, operation: 'undo', expectedRevision: resolved.revision,
  }, context)).toMatchObject({ ok: false, errorCode: 'usage_notice_unavailable' });
  expect((await read()).revision).toEqual(resolved.revision);
});
