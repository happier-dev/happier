import { describe, expect, it } from 'vitest';

import { buildSessionSectionMoveMenuItems } from '@/components/sessions/organization/sessionSectionMoveMenu';
import type { SessionSection } from '@/sync/domains/session/organization/sections';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';

import { readSessionListItemProjectKey, readSharedProjectSessionItem } from '../sessionListDestinationScope';

type SessionItem = Extract<SessionListIndexItem, { type: 'session' }>;

const session = (sessionId: string, projectKey: string, rootPath: string): SessionItem => ({
    type: 'session', sessionId, serverId: 'home', projectKey: { serverId: 'home', projectKey },
    workspace: { t: 'workspaceScope', serverId: 'home', machineId: 'machine', rootPath },
} as SessionItem);

const shopFolder: SessionSection = {
    address: { serverId: 'home', sectionId: 'hotfixes' }, parentId: null, sortKey: null,
    project: { t: 'workspaceRef', serverId: 'home', workspaceRefId: 'shop' },
    display: { status: 'available', value: { name: 'Hotfixes', icon: null } },
};

function offeredFolders(items: readonly (SessionItem | null)[]): string[] {
    const shared = readSharedProjectSessionItem(items);
    return buildSessionSectionMoveMenuItems({
        serverId: 'home', sections: [shopFolder], currentSectionIds: items.map(() => null), projectTitle: null, canCreate: false,
        project: shared ? { projectKey: readSessionListItemProjectKey(shared), workspace: shared.workspace } : undefined,
    }).map(item => item.title);
}

describe('the Project a selection shares', () => {
    it('offers a Project’s folders to Sessions of that Project in two checkouts', () => {
        expect(offeredFolders([session('a', 'shop', '/work/shop'), session('b', 'shop', '/work/shop-copy')])).toContain('Hotfixes');
    });

    it('is none for two Projects, or while one selected Session is not known', () => {
        const first = session('a', 'shop', '/work/shop');
        expect(offeredFolders([first, session('b', 'other-shop', '/other/shop')])).not.toContain('Hotfixes');
        expect(readSharedProjectSessionItem([first, null])).toBeNull();
        expect(readSharedProjectSessionItem([])).toBeNull();
    });
});
