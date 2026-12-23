import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { Icon } from '@/components/ui/icons/Icon';
import { CollectionListGroupLabel } from '@/components/ui/lists/collection/CollectionList';
import { CollectionRowBadge } from '@/components/ui/lists/collection/CollectionRowContent';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { getStorage } from '@/sync/domains/state/storage';

import { SessionRowLineText } from './SessionRowLineText';
import { SessionRowProgressChip } from './SessionRowReportsChip';
import { SessionRowPullRequestChip } from './SessionRowScmDetails';

// The real glyphs, so the drawn size is what is read.
vi.unmock('@/components/ui/icons/Icon');
vi.unmock('@/components/ui/icons/iconRegistry.generated');
vi.unmock('@/components/ui/icons/iconRegistryHuge.generated');

const setScale = (uiFontScale: number) => act(async () => { getStorage().getState().applyLocalSettings({ uiFontScale }, { persist: false }); });

afterEach(async () => {
    await setScale(1);
    standardCleanup();
});

it('grows the detail line\'s and a group label\'s small marks with the text they stand beside', async () => {
    const sizesAt = async (scale: number) => {
        await setScale(scale);
        const screen = await renderScreen(<>
            <SessionRowPullRequestChip pullRequest={{ number: 2490, state: 'open', checks: 'success' }} />
            <SessionRowLineText tone="quiet" icon="git-branch">main</SessionRowLineText>
            <SessionRowProgressChip sessionId="done" progress={{ done: 3, total: 3, dim: false, complete: true }} />
            <SessionRowProgressChip sessionId="open" progress={{ done: 1, total: 3, dim: false, complete: false }} />
            <CollectionRowBadge icon="git-branch" label="main" />
            <CollectionListGroupLabel title="storefront" mark={<Icon name="folder" size={14} />} />
        </>);
        const drawn = screen.findAll((node) => typeof node.props?.viewBox === 'string').map((node) => Number(node.props.width));
        await screen.unmount();
        return drawn;
    };
    const resting = await sizesAt(1);
    // The pull request's two marks, the branch, the finished check, the count's ring the badge's branch and the group's folder.
    expect(resting.length).toBeGreaterThanOrEqual(7);
    expect(await sizesAt(2)).toEqual(resting.map((size) => size * 2));
});
