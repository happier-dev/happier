import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit }
  from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { t } from '@/text';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const { ReviewPeopleEditor } = await import('./ReviewPeopleEditor');

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); fixture = undefined; });

it('says who can be asked when the person knows nobody yet', async () => {
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://review-people-empty.test',
    request: async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/user/search') return Response.json({ users: [], nextCursor: null });
      if (path === '/v1/teams/list') return Response.json({ items: [], nextCursor: null });
      return Response.json({}, { status: 404 });
    } });
  const screen = await fixture.render(<ReviewPeopleEditor scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }} initialReviewers={[]} names={null}
    onSubmit={async () => ({ ok: true })} onCancel={() => {}} />);
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('shareSheet.noConnectedPeople')), { timeout: 4000 });
    expect(screen.findByTestId('review-people:nobody-find-friends')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain(t('selectionList.emptyMatch'));
  } finally { await screen.unmount(); }
});

const nobodyElse = async (url: unknown) => {
  const path = new URL(String(url)).pathname;
  if (path === '/v1/user/search') return Response.json({ users: [], nextCursor: null });
  if (path === '/v1/teams/list') return Response.json({ items: [], nextCursor: null });
  return Response.json({}, { status: 404 });
};

it('keeps a person a rule asks for in the round, with words instead of a Remove that would do nothing', async () => {
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://review-people-rule.test', request: nobodyElse });
  const submitted: unknown[] = [];
  const mika = { kind: 'account' as const, accountId: 'mika' };
  const sam = { kind: 'account' as const, accountId: 'sam' };
  const screen = await fixture.render(<ReviewPeopleEditor scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }}
    initialReviewers={[{ principal: mika, required: true, requiredByPolicy: true }, { principal: sam, required: false }]}
    names={new Map([['account:mika', 'Mika Tanaka'], ['account:sam', 'Sam Okafor']])}
    onSubmit={async reviewers => { submitted.push(reviewers); return { ok: true }; }} onCancel={() => {}} />);
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Mika Tanaka'), { timeout: 4000 });
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.requiredPeople.staysInReview'));
    expect(screen.findByTestId('review-people:remove:account:mika')).toBeNull();
    expect(screen.findByTestId('review-people:required:account:mika')).toBeNull();
    expect(screen.findByTestId('review-people:remove:account:sam')).not.toBeNull();
    await screen.pressByTestIdAsync('review-people:save');
    expect(submitted).toEqual([[{ principal: mika, required: true }, { principal: sam, required: false }]]);
  } finally { await screen.unmount(); }
});

it('picks the people of a rule without a choice between Required and Optional, and keeps them after a refusal', async () => {
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://review-people-for-rule.test', request: nobodyElse });
  const screen = await fixture.render(<ReviewPeopleEditor rule scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }}
    initialReviewers={[{ principal: { kind: 'account', accountId: 'sam' }, required: true }]} names={new Map([['account:sam', 'Sam Okafor']])}
    onSubmit={async () => ({ ok: false, message: t('reviewWalkthrough.requiredPeople.notSaved') })} onCancel={() => {}} />);
  try {
    await vi.waitFor(() => expect(screen.findByTestId('review-people:remove:account:sam')).not.toBeNull(), { timeout: 4000 });
    expect(screen.findByTestId('review-people:required:account:sam')).toBeNull();
    await screen.pressByTestIdAsync('review-people:save');
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.requiredPeople.notSaved'));
    expect(screen.getTextContent()).toContain('Sam Okafor');
  } finally { await screen.unmount(); }
});

it('has words for every text of the rule', () => {
  for (const key of ['title', 'teamDescription', 'projectDescription', 'empty', 'choose', 'change', 'inactive', 'notSaved', 'byRule', 'staysInReview'] as const) {
    const path = `reviewWalkthrough.requiredPeople.${key}` as const;
    expect(t(path)).not.toBe(path);
  }
});
