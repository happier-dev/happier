import { describe, expect, it } from 'vitest';

import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { renderSessionFolderTreeFixture } from '@/dev/testkit/fixtures/sessionFolderTree';
import { applyGroupOrderUpdate } from '@/components/sessions/shell/commit/applyGroupOrderUpdate';
import { applyWorkspaceOrderUpdate } from '@/components/sessions/shell/commit/applyWorkspaceOrderUpdate';
import { buildSessionListTreeRows } from '@/components/sessions/shell/drop-resolution/buildSessionListTreeRows';
import { computeVisibleSessionListIndex } from '@/sync/domains/session/listing/computeVisibleSessionListIndex';
import { applySessionWorkspaceOrderV1ToIndex } from '@/sync/domains/session/listing/sessionWorkspaceOrderStateV1';
import { PINNED_GROUP_KEY_V1 } from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import { projectGroupIdentityKey } from '@/sync/domains/workspaces/projectGroupDisplay';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { sessionAddressKey } from '../sessionAddress';
import type { SessionSection } from './sections';
import { buildSessionOrganizationReorderRequestFromGroupOrder, type SessionOrganizationOrderItemAddress } from './viewState';

const serverId = 'home-a';
const projectKey = { serverId, projectKey: 'garden' };
const workspace = { t: 'workspaceRef', serverId, workspaceRefId: 'garden' } as const;
const groupKey = projectGroupIdentityKey(projectKey);
const itemKey = (sessionId: string) => sessionAddressKey({ serverId, sessionId });
const addresses: Record<string, SessionOrganizationOrderItemAddress> = Object.fromEntries(['first', 'second']
    .map(sessionId => [itemKey(sessionId), { itemKind: 'session', serverId, sessionId }]));
const section: SessionSection = { address: { serverId, sectionId: 'spikes' }, sortKey: 'a0', project: workspace,
    display: { status: 'available', value: { name: 'Spikes', icon: null } } };

describe('Session order inside a Project drawn by the folder list', () => {
    it.each([
        ['at the Project root', {}],
        ['in a Project folder', { [itemKey('first')]: 'spikes', [itemKey('second')]: 'spikes' }],
    ] as const)('keeps a Session moved above another one %s', async (_place, assignmentsBySessionKey) => {
        const source: SessionListIndexItem[] = [
            { type: 'header', headerKind: 'project', title: 'garden', serverId, groupKey, projectKey, workspace },
            ...['first', 'second'].map((sessionId): SessionListIndexItem => ({ type: 'session', serverId, sessionId,
                groupKind: 'project', groupKey, projectKey, workspace })),
        ];
        const projected = renderSessionFolderTreeFixture({ source, sections: [section], assignmentsBySessionKey }).items;
        const tree = buildSessionListTreeRows({ items: projected });
        const row = (sessionId: string) => {
            const found = [...tree.rowMetadataById.values()].find(metadata => metadata.sessionId === sessionId);
            if (!found) throw new Error(`Missing row ${sessionId}`);
            return found;
        };
        let written: Record<string, string[]> = {};
        await applyGroupOrderUpdate({ tree, currentMap: {}, movedRowId: row('second').rowId,
            containerId: row('first').containerId, beforeRowId: row('first').rowId,
            setSessionListGroupOrderV1: async next => { written = next; } });
        const stored = Object.fromEntries(Object.entries(written).flatMap(([scopeKey, itemKeys]) => {
            const request = buildSessionOrganizationReorderRequestFromGroupOrder({ serverId, scopeKey, itemKeys,
                orderItemAddressByItemKey: addresses });
            return request ? [[request.scopeKey, request.entries.map(entry => itemKey(entry.itemKey))]] : [];
        }));

        const listed = computeVisibleSessionListIndex({ source: projected, hideInactiveSessions: false,
            resolveSessionRow: (_home, id) => createSessionListRenderableSessionFixture({ id }),
            pinnedSessionKeysV1: [], sessionListGroupOrderV1: stored, nowMs: 20,
            sessionListAttentionPlacementV1: 'inPlace', presentation: { enabled: false, presentation: 'grouped' } });

        expect(listed?.flatMap(item => item.type === 'session' ? [item.sessionId] : [])).toEqual(['second', 'first']);
    });
});

describe('Session order when a newer Session has no saved place', () => {
    it('leaves it where the list shows it while another Session moves', async () => {
        const items = ['fresh', 'first', 'second'].map((sessionId): SessionListIndexItem => ({ type: 'session', serverId, sessionId,
            groupKind: 'project', groupKey, projectKey, workspace }));
        const source: SessionListIndexItem[] = [
            { type: 'header', headerKind: 'project', title: 'garden', serverId, groupKey, projectKey, workspace }, ...items];
        const list = (order: Record<string, string[]>) => computeVisibleSessionListIndex({ source, hideInactiveSessions: false,
            resolveSessionRow: (_home, id) => createSessionListRenderableSessionFixture({ id }),
            pinnedSessionKeysV1: [], sessionListGroupOrderV1: order, nowMs: 20,
            sessionListAttentionPlacementV1: 'inPlace', presentation: { enabled: false, presentation: 'grouped' } }) ?? [];
        const names = (listed: readonly SessionListIndexItem[]) => listed.flatMap(item => item.type === 'session' ? [item.sessionId] : []);
        const saved = { [groupKey]: [itemKey('first'), itemKey('second')] };
        const shown = list(saved);
        expect(names(shown)).toEqual(['fresh', 'first', 'second']);

        const tree = buildSessionListTreeRows({ items: shown });
        const row = (sessionId: string) => [...tree.rowMetadataById.values()].find(metadata => metadata.sessionId === sessionId)!;
        let written: Record<string, string[]> = {};
        await applyGroupOrderUpdate({ tree, currentMap: saved, movedRowId: row('second').rowId,
            containerId: row('first').containerId, beforeRowId: row('first').rowId,
            setSessionListGroupOrderV1: async next => { written = next; } });

        expect(names(list(written))).toEqual(['fresh', 'second', 'first']);
    });
});

describe('Project order below a group that spans every Home', () => {
    it('keeps a Project moved above another one while Pinned opens the list', async () => {
        const project = (key: string): SessionListIndexItem[] => {
            const group = { serverId, groupKey: projectGroupIdentityKey({ serverId, projectKey: key }), projectKey: { serverId, projectKey: key } };
            return [{ type: 'header', headerKind: 'project', title: key, workspaceKey: group.groupKey, ...group },
                { type: 'session', sessionId: `${key}-session`, groupKind: 'project', ...group }];
        };
        const items: SessionListIndexItem[] = [
            { type: 'header', headerKind: 'pinned', title: 'Pinned', groupKey: PINNED_GROUP_KEY_V1 },
            { type: 'session', serverId, sessionId: 'pinned', groupKind: 'pinned', groupKey: PINNED_GROUP_KEY_V1, pinned: true },
            ...project('garden'), ...project('kitchen'),
        ];
        const tree = buildSessionListTreeRows({ items });
        const [garden, kitchen] = [...tree.rowMetadataById.values()].filter(row => row.kind === 'workspace-root');
        let written: Record<string, string[]> = {};
        await applyWorkspaceOrderUpdate({ tree, currentMap: {}, movedRowId: kitchen!.rowId, containerId: garden!.containerId,
            beforeRowId: garden!.rowId, afterRowId: null, setSessionWorkspaceOrderV1: async next => { written = next; } });

        expect(applySessionWorkspaceOrderV1ToIndex(items, written)
            .flatMap(item => item.type === 'header' && item.headerKind === 'project' ? [item.title] : [])).toEqual(['kitchen', 'garden']);
    });
});
