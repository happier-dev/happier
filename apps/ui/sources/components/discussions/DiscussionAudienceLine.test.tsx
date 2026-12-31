import * as React from 'react';
import type { DiscussionAudiencePreviewV1 } from '@happier-dev/protocol/discussions/participants';
import { expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { DiscussionAudienceLine } from './DiscussionAudienceLine';
import { reachesOnlyAccount, type DiscussionUnableReader } from './discussionAudience';

const onlySam: DiscussionAudiencePreviewV1 = { reviewedAudience: 'sam', homeReadable: true, namedReaders: [{ accountId: 'keeper', name: 'Keeper' }, { accountId: 'sam', name: 'Sam' }],
    hasUnnamedReaders: false, includesFutureTeamMembers: false };

/** A surface whose foot already says "Only Sam sees it". */
const UnderSam = ({ preview, cannotOpen = [] }: Readonly<{ preview: DiscussionAudiencePreviewV1; cannotOpen?: readonly DiscussionUnableReader[] }>) => <DiscussionAudienceLine testID="readers" viewerAccountId="keeper" onRetry={() => {}}
    audience={{ status: 'ready', preview, receipt: 'read', roster: {}, cannotOpen }} readersSaid={reachesOnlyAccount(preview, 'keeper', 'sam', cannotOpen)} />;

it('says only that the Home can read it where the surface names the one reader', async () => {
    const screen = await renderScreen(<UnderSam preview={onlySam} />);
    expect(screen.getTextContent()).toContain('This Home can read it');
    expect(screen.getTextContent()).not.toContain('Sam');
});

it('says nothing more where the Home can\'t read it either', async () => {
    const screen = await renderScreen(<UnderSam preview={{ ...onlySam, homeReadable: false }} />);
    expect(screen.getTextContent()).toBe('');
});

const plainAccount = (accountId: string, name: string): DiscussionUnableReader => ({ key: `account:${accountId}`, principal: { kind: 'account', accountId }, name,
    readiness: { readyCount: 0, pendingCount: 0, unavailableCounts: { plain_account: 1, encryption_setup_required: 0, encryption_inconsistent: 0 } } });

it('names who can\'t open it, also where the surface names the one reader', async () => {
    const encrypted = { ...onlySam, homeReadable: false };
    const withHelena = { ...encrypted, namedReaders: [...onlySam.namedReaders, { accountId: 'helena', name: 'Helena' }] };
    const screen = await renderScreen(<UnderSam preview={withHelena} cannotOpen={[plainAccount('helena', 'Helena')]} />);
    expect(screen.getTextContent()).toContain('Helena can’t open this Discussion yet');
    expect(screen.getTextContent()).toContain('uses Home-managed storage');
    expect(screen.getTextContent()).not.toContain('Visible to');

    // Sam can't open it either: no longer the one who sees it.
    await screen.update(<UnderSam preview={encrypted} cannotOpen={[plainAccount('sam', 'Sam')]} />);
    expect(screen.getTextContent()).toContain('Visible to only you. Sam can’t open this Discussion yet');
});

it.each<[string, Partial<DiscussionAudiencePreviewV1>, string]>([
    ['another person', { namedReaders: [...onlySam.namedReaders, { accountId: 'helena', name: 'Helena' }] }, 'Visible to Sam and Helena'],
    ['another person of the same name', { namedReaders: [...onlySam.namedReaders, { accountId: 'other-sam', name: 'Sam' }] }, 'Visible to Sam and Sam'],
    ['somebody without a name', { hasUnnamedReaders: true }, 'Visible to Sam and'],
    ['a Team', { includesFutureTeamMembers: true }, 'Visible to Sam and'],
    ['people with a review link', { publicReviewReplies: 'everyone' }, 'Visible to Sam and'],
])('names every reader once %s joined after the line was short', async (_, joined, words) => {
    const screen = await renderScreen(<UnderSam preview={onlySam} />);
    expect(screen.getTextContent()).not.toContain('Visible to');
    await screen.update(<UnderSam preview={{ ...onlySam, ...joined }} />);
    expect(screen.getTextContent()).toContain(words);
    expect(screen.getTextContent()).toContain('This Home can read it');
});
