// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import type { TriageIssueCommentAttemptV1, TriageIssueCommentOfferV1 } from '@happier-dev/triage-sources/ui';

import { TriageClosingCard } from './closingCard.js';
import { TriageIssueCompletionScope, useTriageIssueCompletion } from './issueCompletion.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let kit: PluginUiTestkit | undefined;
afterEach(async () => { await kit?.dispose(); kit = undefined; });

const answers = { post: vi.fn<TriageIssueCommentAttemptV1['post']>(), find: vi.fn<TriageIssueCommentAttemptV1['find']>(),
  close: vi.fn<() => Promise<{ kind: 'applied' } | undefined>>() };
const offer: TriageIssueCommentOfferV1 = { sourceName: 'GitHub', prepare: () => ({ post: answers.post, find: answers.find }) };

function Card() {
  const story = useTriageIssueCompletion();
  return story === null ? null : <TriageClosingCard story={story} line="Merging didn’t close it." />;
}
async function open(moveTo?: string, openExternalLink = vi.fn(), draft = 'Fixed. Thank you, Sam!') {
  await act(async () => {
    kit = await createPluginUiTestkit({ identity: { instanceId: 'closing', mountNonce: 'closing' }, authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TriageIssueCompletionScope suggested issue="#47" sourceName="GitHub" draft={draft} comment={offer}
        sourceUrl="https://forge.example/issues/47" readIssue={async () => 'open'}
        transition={{ label: 'Close #47', disabled: false, ...(moveTo === undefined ? {} : { moveTo }), close: answers.close }}><Card /></TriageIssueCompletionScope>),
      surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: { openExternalLink } });
  });
}
const press = async (name: string) => { const button = await kit!.getByRole('button', { name }); await act(async () => { await kit!.press(button); }); };
const says = (words: string) => vi.waitFor(() => expect(document.body.textContent).toContain(words));

it('looks for a comment nobody confirmed before it posts again, then does only the closing', async () => {
  let arrive!: (value: 'present') => void; let closed!: () => void;
  answers.find.mockResolvedValueOnce('absent').mockImplementationOnce(() => new Promise(resolve => { arrive = resolve; }));
  answers.post.mockResolvedValueOnce({ kind: 'uncertain' });
  answers.close.mockImplementationOnce(() => new Promise(resolve => { closed = () => resolve({ kind: 'applied' }); }));
  await open();
  await says('#47 is still openMerging didn’t close it. This would go there in your name:');
  await press('Comment and close #47');
  await says('GitHub didn’t answer, so we don’t know yet');
  await press('Try again');
  await says('Looking at #47Is your comment there? Is it closed?');
  await act(async () => arrive('present'));
  await says('Your comment did arriveOnly the closing was missing. That happens now.');
  await act(async () => closed());
  await says('Issue closed');
  expect(answers.post).toHaveBeenCalledTimes(1);
});

it('keeps the way to the issue while nobody knows whether the comment is there', async () => {
  const openExternalLink = vi.fn();
  answers.find.mockResolvedValueOnce('absent');
  answers.post.mockResolvedValueOnce({ kind: 'uncertain' });
  await open(undefined, openExternalLink);
  await press('Comment and close #47');
  await press('Leave it for now');
  await says('#47 may still be openWhether your comment is there isn’t known.');
  await press('Look at #47');
  expect(JSON.stringify(openExternalLink.mock.calls)).toContain('https://forge.example/issues/47');
});

it('says what the source answered when it didn’t take the comment, and keeps the words to change', async () => {
  answers.find.mockResolvedValueOnce('absent');
  answers.post.mockResolvedValueOnce({ kind: 'failed', failure: { class: 'permission', code: 'github_forbidden' } });
  await open();
  await press('Comment and close #47');
  await says('GitHub didn’t take your commentGitHub refused this. The account you signed in with isn’t allowed to change it.');
  expect(document.querySelector('textarea')?.value).toBe('Fixed. Thank you, Sam!');
  await expect(kit!.getByRole('button', { name: 'Comment and close #47' })).resolves.toBeDefined();
});

it('leaves the issue open on request and closes it after all, without a comment', async () => {
  answers.close.mockResolvedValueOnce({ kind: 'applied' });
  const posted = answers.post.mock.calls.length;
  await open();
  await press('Leave it open');
  await says('You left #47 open');
  await press('Close it after all');
  await says('Issue closed');
  expect(answers.post).toHaveBeenCalledTimes(posted);
});

it('names the state a tracker moves to instead of closing', async () => {
  await open('Done');
  await expect(kit!.getByRole('button', { name: 'Comment and move to Done' })).resolves.toBeDefined();
});

it('doesn’t announce a comment nobody wrote yet', async () => {
  await open(undefined, undefined, '');
  await says('#47 is still openMerging didn’t close it. If you add a comment, it goes there in your name.');
  expect(document.body.textContent).not.toContain('you can change it');
  await expect(kit!.getByRole('button', { name: 'Close #47' })).resolves.toBeDefined();
});
