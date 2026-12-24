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
  const screen = await fixture.render(<ReviewPeopleEditor scope={{ serverId: fixture.scope.serverId, accountId: 'alice' }} roundOrdinal={1} initialReviewers={[]} names={null}
    onSubmit={async () => ({ ok: true })} onCancel={() => {}} />);
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('shareSheet.noConnectedPeople')), { timeout: 4000 });
    expect(screen.findByTestId('review-people:nobody-find-friends')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain(t('selectionList.emptyMatch'));
  } finally { await screen.unmount(); }
});
