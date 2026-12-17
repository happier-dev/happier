import * as React from 'react';
import { act } from 'react';
import { expect, it } from 'vitest';
import { buildCollectionConditionMenu, CollectionFilterMenu, resolveCollectionConditionMenuSelection,
    type CollectionFilter } from '@happier-dev/plugin-ui/components';
import { SessionListQueryV1Schema, type SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

import { standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { buildSessionOrganizationSnapshotFromLegacyTestSettings } from '../shell/sessionOrganizationProjectionTestFixture';

installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
await initializeRealAppRuntimeForTests();

it('lets an unfiltered Sessions Archive pick a qualified Folder', async () => {
    const queries: SessionListQueryV1[] = [];
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, filteredListing: { enabled: true } } } });
    const folders = buildSessionOrganizationSnapshotFromLegacyTestSettings({ serverId: 'folders', sessionFoldersV1: { folders: [
        { id: 'release-root', parentId: null, name: 'Release', workspace: null, createdAt: 1, updatedAt: 1 },
        { id: 'release-notes', parentId: 'release-root', name: 'Release notes', workspace: null, createdAt: 1, updatedAt: 1 },
    ] } });
    const homes = await serveSessionActionHome({
        homes: [{ key: 'folders', serverUrl: 'https://sessions-folders.test', accountId: 'folder-owner', currentAccount: true }],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(features);
            if (request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH && request.method === 'POST') {
                expect(request.accountId).toBe('folder-owner');
                expect(request.body).toMatchObject({ operation: 'list' });
                return Response.json({ runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} });
            }
            if (request.path === '/v2/session-organization' && request.method === 'GET') return Response.json({ snapshot: folders });
            if (request.path === '/v2/sessions/query') {
                expect(request.accountId).toBe('folder-owner');
                queries.push(SessionListQueryV1Schema.parse(request.body));
                return Response.json({ sessions: [], hasNext: false, nextCursor: null, attentionNextCursor: null, attentionHasNext: false });
            }
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                { method: request.method, headers: request.headers }) ?? undefined;
        },
    });
    try {
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const screen = await renderMountedCurrentUiContext(
            <DestinationInstanceHost tabId="sessions-empty-folders" ref={{ kind: 'sessionsLibrary', params: {} }}
                pathname="/sessions" focused visible stackOwned>
                <CorePluginUiPresentationScope><SessionsRoute /></CorePluginUiPresentationScope>
            </DestinationInstanceHost>, { withModalProvider: true },
        );
        try {
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('sessions-library:first-run')).not.toBeNull());
            await screen.pressByTestIdAsync('sessions-library:tab:archived');
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('sessions-library:archive-empty')).not.toBeNull());
            expect(queries.some(query => query.storage === 'archived' && query.folderIds === undefined)).toBe(true);

            await screen.pressByTestIdAsync('session-list-filter-open');
            const readFilter = (): CollectionFilter => {
                const menu = screen.findAllByType(CollectionFilterMenu)
                    .find(node => node.props.testID === 'session-list-filter-open');
                expect(menu?.props.open).toBe(true);
                return menu!.props.filter;
            };
            const readFolder = () => {
                const menu = buildCollectionConditionMenu(readFilter(), { query: '' });
                return [...menu.items, ...menu.groups.flatMap(group => group.items)]
                    .find(item => item.id === 'collection-filter:["field","sections"]');
            };
            await waitForHomeGovernance(() => expect(readFolder()?.submenu?.onOpen).toBeDefined());
            await act(async () => readFolder()!.submenu!.onOpen!());
            const choices = readFolder()?.submenu?.items ?? [];
            expect(choices.map(choice => [choice.label, choice.treeDepth])).toEqual([['Release', undefined], ['Release notes', 1]]);
            const edit = resolveCollectionConditionMenuSelection(readFilter(), choices[1]!.id);
            expect(edit).toMatchObject({ type: 'add', condition: { fieldId: 'sections', operator: 'is',
                values: [{ serverId: homes.serverId, sectionId: 'release-notes' }] } });
            await act(async () => readFilter().onChange(edit!));
            await waitForHomeGovernance(() => expect(queries).toContainEqual(expect.objectContaining({
                storage: 'archived', folderIds: ['release-notes'], folderPlacement: 'withLead',
            })));
        } finally {
            await screen.unmount();
        }
    } finally {
        standardCleanup();
        await homes.dispose();
    }
});
