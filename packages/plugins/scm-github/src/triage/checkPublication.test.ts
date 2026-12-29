import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { expect, it } from 'vitest';

import { activate, activateAccount } from '../activate.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1 } from './contribution.js';
import {
  ADVANCED_HEAD, CONFIGURED_ACCOUNT, OBSERVED_HEAD, stateInput,
} from './testkit/githubMutation.test-support.js';
import { createGithubCheckPublicationFixture as provider } from './testkit/githubCheckPublication.test-support.js';
import { readRecordedJsonBody } from './testkit/githubTriage.test-support.js';

const { status: STATUS_ACTION, comment: COMMENT_ACTION } = GITHUB_CHECK_PUBLICATION_ACTION_IDS_V1;
const target = { ...stateInput(), expectedHeadSha: OBSERVED_HEAD };
const status = { ...target, context: 'happier/suite/test', state: 'error',
  description: 'Not set up', targetUrl: 'https://reports.example.test/run' };
const publication = { ...target, mark: 'suite-test', body: 'Suite result' };

async function usingActions(fixture: ReturnType<typeof provider>,
  exercise: (invoke: (id: string, input: unknown) => Promise<unknown>) => Promise<void>) {
  const testkit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate, activateAccount },
    services: fixture.stub.context.services });
  try {
    await exercise((id, input) => testkit.invokeAction(id, defineProtocolJsonValue().parse(input)));
  } finally {
    await testkit.dispose();
  }
}

it('publishes the error status using the selected connection and skips an identical status', async () => {
  const fixture = provider();
  await usingActions(fixture, async invoke => {
    expect(await invoke(STATUS_ACTION, status)).toMatchObject({ kind: 'applied', publication: { providerStatusId: '91' } });
    expect(await invoke(STATUS_ACTION, status)).toMatchObject({ kind: 'applied', publication: { providerStatusId: '91' } });
  });
  expect(fixture.writes).toEqual([{ operation: 'status', id: '91' }]);
  const written = fixture.stub.requests.find(request => request.method === 'POST');
  expect(readRecordedJsonBody(written!)).toEqual({ context: status.context, state: 'error',
    description: status.description, target_url: status.targetUrl });
  expect(fixture.stub.materializations.map(value => value.account)).toEqual([CONFIGURED_ACCOUNT, CONFIGURED_ACCOUNT]);
});

it('updates an existing check comment on recovery and skips creation when none exists', async () => {
  const fixture = provider();
  await usingActions(fixture, async invoke => {
    const recovery = { ...publication, body: 'Suite passed', mode: 'update_only' };
    expect(await invoke(COMMENT_ACTION, recovery)).toEqual({ kind: 'absent' });
    expect(fixture.writes).toEqual([]);
    expect(await invoke(COMMENT_ACTION, publication)).toMatchObject({ kind: 'applied', commentId: 'comment-1' });
    expect(await invoke(COMMENT_ACTION, recovery)).toMatchObject({ kind: 'applied', commentId: 'comment-1' });
    expect(await invoke(COMMENT_ACTION, recovery)).toMatchObject({ kind: 'applied', effect: 'alreadySatisfied' });
  });
  expect(fixture.writes).toEqual([{ operation: 'create', id: 'comment-1' }, { operation: 'edit', id: 'comment-1' }]);
});

it('keeps the terminal status when an approval later releases pending for the same Run', async () => {
  const fixture = provider();
  await usingActions(fixture, async invoke => {
    await invoke(STATUS_ACTION, status);
    await invoke(STATUS_ACTION, { ...status, state: 'pending', description: 'Running' });
    expect(fixture.statuses.get(OBSERVED_HEAD)).toMatchObject({ state: 'error' });
    expect(fixture.writes).toHaveLength(1);
    await invoke(STATUS_ACTION, { ...status, state: 'pending', description: 'Running', targetUrl: `${status.targetUrl}-2` });
    expect(fixture.statuses.get(OBSERVED_HEAD)).toMatchObject({ state: 'pending' });
    expect(fixture.writes).toHaveLength(2);
  });
});

it.each([
  [{ headSha: ADVANCED_HEAD }, 'head_advanced'],
  [{ state: 'closed' }, 'state_changed'],
] as const)('refuses both publications with zero writes when statuses are unreadable and the PR yields %j (%s)', async (pullRequest, reason) => {
  const fixture = provider({ ...pullRequest, statusesUnavailable: true });
  await usingActions(fixture, async invoke => {
    const comment = await invoke(COMMENT_ACTION, publication);
    const check = await invoke(STATUS_ACTION, status);
    expect(fixture.writes).toEqual([]);
    expect([check, comment]).toEqual([{ kind: 'refused', reason }, { kind: 'refused', reason }]);
  });
});

it('publishes the status and comment for an admitted fork head', async () => {
  const fixture = provider({ fork: true });
  await usingActions(fixture, async invoke => {
    expect(await invoke(STATUS_ACTION, status)).toMatchObject({ kind: 'applied', publication: { providerStatusId: '91' } });
    expect(await invoke(COMMENT_ACTION, publication)).toMatchObject({ kind: 'applied', commentId: 'comment-1' });
  });
  expect(fixture.writes).toEqual([{ operation: 'status', id: '91' }, { operation: 'create', id: 'comment-1' }]);
});

it('recovers the first verified own comment without reading the next page', async () => {
  const fixture = provider({ nextCommentPageUnavailable: true });
  await usingActions(fixture, async invoke => {
    expect(await invoke(COMMENT_ACTION, publication)).toMatchObject({ kind: 'applied', commentId: 'comment-1' });
    const markedBody = fixture.comments.get('comment-1')!;
    fixture.comments.delete('comment-1');
    fixture.comments.set('comment-99', markedBody);
    fixture.comments.set('comment-1', markedBody);
    expect(await invoke(COMMENT_ACTION, publication)).toEqual({ kind: 'applied', effect: 'alreadySatisfied', commentId: 'comment-1' });
  });
  expect(fixture.writes).toEqual([{ operation: 'create', id: 'comment-1' }]);
});

it('creates, edits, skips an identical body and replaces a deleted publication', async () => {
  const fixture = provider();
  await usingActions(fixture, async invoke => {
    expect(await invoke(COMMENT_ACTION, publication)).toMatchObject({ kind: 'applied', commentId: 'comment-1' });
    const change = { ...publication, commentId: 'comment-1', body: 'Updated suite result' };
    expect(await invoke(COMMENT_ACTION, change)).toEqual({ kind: 'applied', effect: 'changed', commentId: 'comment-1' });
    expect(await invoke(COMMENT_ACTION, change)).toEqual({ kind: 'applied', effect: 'alreadySatisfied', commentId: 'comment-1' });
    fixture.comments.delete('comment-1');
    expect(await invoke(COMMENT_ACTION, change)).toEqual({ kind: 'applied', effect: 'changed', commentId: 'comment-2' });
  });
  expect(fixture.writes).toEqual([
    { operation: 'create', id: 'comment-1' }, { operation: 'edit', id: 'comment-1' }, { operation: 'create', id: 'comment-2' },
  ]);
});

it.each(['first', 'edit', 'replace'] as const)('reports an uncertain %s and recovers on repeat without another write', async operation => {
  const fixture = provider();
  await usingActions(fixture, async invoke => {
    let input: typeof publication & { commentId?: string } = publication;
    let id = 'comment-1';
    if (operation !== 'first') {
      await invoke(COMMENT_ACTION, publication);
      input = { ...publication, commentId: id, body: 'Updated suite result' };
      if (operation === 'replace') {
        fixture.comments.delete(id);
        id = 'comment-2';
      }
    }
    fixture.loseResponse();
    expect(await invoke(COMMENT_ACTION, input)).toMatchObject({ kind: 'uncertain' });
    const count = fixture.writes.length;
    expect(await invoke(COMMENT_ACTION, input)).toEqual({ kind: 'applied', effect: 'alreadySatisfied', commentId: id });
    expect(fixture.writes).toHaveLength(count);
  });
});

it('publishes the final status and its comment in one authorized Action', async () => {
  const fixture = provider();
  const combined = { ...status, comment: { mark: publication.mark, body: publication.body } };
  await usingActions(fixture, async invoke => {
    await invoke(STATUS_ACTION, combined);
    await invoke(STATUS_ACTION, combined);
  });
  expect(fixture.writes).toEqual([{ operation: 'status', id: '91' }, { operation: 'create', id: 'comment-1' }]);
});
