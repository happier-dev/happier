import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { expect, it } from 'vitest';

import { activate, activateAccount } from '../activate.js';
import { githubConnectedAccountRuntime } from '../auth/connectedAccountRuntime.js';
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

it('clears only this Run’s pending status and still publishes the comment', async () => {
  const fixture = provider();
  const settle = { ...status, onlyIfPending: true, comment: { mark: publication.mark, body: publication.body } };
  await usingActions(fixture, async invoke => {
    expect(await invoke(STATUS_ACTION, settle)).toMatchObject({
      kind: 'combined', status: { kind: 'absent' }, comment: { kind: 'applied' },
    });
    const running = { ...status, state: 'pending', description: 'Running' };
    const otherRun = { ...running, targetUrl: `${status.targetUrl}-2` };
    await invoke(STATUS_ACTION, otherRun);
    expect(await invoke(STATUS_ACTION, settle)).toMatchObject({ kind: 'combined', status: { kind: 'absent' } });
    expect(fixture.statuses.get(OBSERVED_HEAD)).toMatchObject({ state: 'pending', target_url: otherRun.targetUrl });
    await invoke(STATUS_ACTION, running);
    for (let retry = 0; retry < 2; retry++) {
      expect(await invoke(STATUS_ACTION, settle)).toMatchObject({ kind: 'combined',
        status: { kind: 'applied', publication: { state: 'error', targetUrl: status.targetUrl } },
      });
    }
  });
  expect(fixture.writes.map(({ operation }) => operation)).toEqual(['create', 'status', 'status', 'status']);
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

const jpeg = (text: string) => Buffer.from(text).toString('base64');
const pictures = [{ title: 'Checkout', jpegBase64: jpeg('first') }, { title: 'Sign in', jpegBase64: jpeg('second') }];
const pictureAddress = (number: number) => `https://github.com/user-attachments/assets/picture-${number}`;

it('updates pictures independently of the text and keeps one comment across repeats and removal', async () => {
  const fixture = provider();
  await usingActions(fixture, async invoke => {
    expect(await invoke(COMMENT_ACTION, { ...publication, pictures })).toEqual({ kind: 'applied', effect: 'changed', commentId: 'comment-1' });
    const comment = fixture.comments.get('comment-1')!;
    expect(comment.startsWith(publication.body)).toBe(true);
    expect(comment).toContain(`![Checkout](<${pictureAddress(1)}>)`);
    expect(comment).toContain(`![Sign in](<${pictureAddress(2)}>)`);
    // Also a repeat after a restart, which has no pictures any more, leaves them in the comment.
    for (const repeat of [{ ...publication, pictures }, publication]) {
      expect(await invoke(COMMENT_ACTION, repeat)).toEqual({ kind: 'applied', effect: 'alreadySatisfied', commentId: 'comment-1' });
    }
    expect(fixture.comments.get('comment-1')).toBe(comment);
    // The same report can be sent with different media, even under the same title.
    const changed = { ...publication, pictures: [{ ...pictures[0], jpegBase64: jpeg('replacement') }] };
    expect(await invoke(COMMENT_ACTION, changed)).toEqual({ kind: 'applied', effect: 'changed', commentId: 'comment-1' });
    expect(fixture.comments.get('comment-1')).not.toContain(pictureAddress(1));
    expect(fixture.comments.get('comment-1')).toContain(`![Checkout](<${pictureAddress(3)}>)`);

    expect(await invoke(COMMENT_ACTION, { ...publication, pictures: [] })).toEqual({
      kind: 'applied', effect: 'changed', commentId: 'comment-1',
    });
    expect(fixture.comments.get('comment-1')).not.toContain('![');
    expect(await invoke(COMMENT_ACTION, publication)).toEqual({
      kind: 'applied', effect: 'alreadySatisfied', commentId: 'comment-1',
    });
  });
  expect(fixture.writes.map(write => write.operation)).toEqual(['create', 'edit', 'edit']);
  expect(fixture.uploads.map(upload => Buffer.from(upload.body!).toString())).toEqual(['first', 'second', 'replacement']);
  const { searchParams, pathname } = new URL(fixture.uploads[0]!.url);
  expect(pathname).toBe('/user-attachments/assets');
  expect(Object.fromEntries(searchParams)).toEqual({ name: 'test-1.jpg', content_type: 'image/jpeg',
    repository_id: target.localRef.collisionScope.split('/').at(-1)!.split(':').at(-1) });
  expect(fixture.uploads[0]!.method).toBe('POST');
  expect(new Set(fixture.stub.materializations.map(value => value.account.accountId))).toEqual(new Set([CONFIGURED_ACCOUNT.accountId]));
});

it.each([undefined, []])('uploads nothing for a comment without pictures (%j)', async none => {
  const fixture = provider();
  await usingActions(fixture, async invoke => {
    await invoke(COMMENT_ACTION, { ...publication, ...(none ? { pictures: none } : {}) });
  });
  expect(fixture.uploads).toEqual([]);
  expect(fixture.stub.materializations.map(value => value.materialization.origin)).toEqual(['https://api.github.com']);
  expect(fixture.comments.get('comment-1')).toMatch(/^Suite result\n\n<!-- happier-check:[0-9a-f]+ -->$/u);
});

it('uploads nothing at a moved head and writes nothing when the head moves during the upload', async () => {
  const moved = provider({ headSha: ADVANCED_HEAD });
  await usingActions(moved, async invoke => {
    expect(await invoke(COMMENT_ACTION, { ...publication, pictures })).toEqual({ kind: 'refused', reason: 'head_advanced' });
  });
  expect(moved.uploads).toEqual([]);

  const moving = provider();
  moving.answerUploads(() => { moving.setHead(ADVANCED_HEAD); return undefined; });
  await usingActions(moving, async invoke => {
    expect(await invoke(COMMENT_ACTION, { ...publication, pictures })).toEqual({ kind: 'refused', reason: 'head_advanced' });
  });
  expect(moving.writes).toEqual([]);
});

it.each([
  [404, 'github_forbidden'], [413, undefined], [422, undefined], [429, 'github_rate_limited'],
] as const)('keeps the comment with the pictures it has when GitHub refuses the next one with %i', async (statusCode, code) => {
  const fixture = provider();
  fixture.answerUploads(number => number === 2 ? { status: statusCode, headers: {}, body: { message: 'Refused' } } : undefined);
  await usingActions(fixture, async invoke => {
    const input = { ...status, comment: { mark: publication.mark, body: publication.body, pictures: [...pictures, pictures[0]] } };
    expect(await invoke(STATUS_ACTION, input)).toMatchObject({ kind: 'combined', status: { kind: 'applied' },
      comment: { kind: 'applied', effect: 'changed', pictureFailure: { code: code ?? expect.any(String) } } });
    expect(await invoke(STATUS_ACTION, input)).toMatchObject({ comment: { effect: 'alreadySatisfied' } });
  });
  expect(fixture.uploads).toHaveLength(2);
  expect(fixture.writes.map(write => write.operation)).toEqual(['status', 'create']);
  expect(fixture.comments.get('comment-1')).toContain(pictureAddress(1));
});

it.each(['an App installation', 'an installation token'] as const)('comments without pictures through %s', async connection => {
  const request = { kind: 'httpHeaders', origin: 'https://uploads.github.com', headerNames: ['authorization'] } as const;
  const context = {
    signal: new AbortController().signal, credentials: { get: async () => 'ghs_fixture' },
    ...(connection === 'an App installation' ? { configuration: { target: { modeId: 'github-app-installation' }, values: {} } } : {}),
  } as unknown as Parameters<NonNullable<typeof githubConnectedAccountRuntime.materialize>>[1];
  const fixture = provider({ materializeUpload: async () => await githubConnectedAccountRuntime.materialize!(request, context) });
  await usingActions(fixture, async invoke => {
    expect(await invoke(COMMENT_ACTION, { ...publication, pictures })).toMatchObject({
      kind: 'applied', effect: 'changed', pictureFailure: { code: 'github_picture_person_required' },
    });
  });
  expect(fixture.uploads).toEqual([]);
  expect(fixture.comments.get('comment-1')).not.toContain('![');
});
