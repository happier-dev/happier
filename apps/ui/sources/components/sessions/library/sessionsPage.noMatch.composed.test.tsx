import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it } from 'vitest';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

import { measureMountedCollections, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionListSourceFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { t } from '@/text';

installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
await initializeRealAppRuntimeForTests();

const features = () => createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, filteredListing: { enabled: true } } } });

it('says which filter emptied the Sessions page and clears it back to the Sessions it hid', async () => {
    // The Home serves one Session the viewer started; a Started by "Agents" condition and a search for words it lacks narrow it away.
    const homes = await serveSessionActionHome({
        homes: [{ key: 'library', serverUrl: 'https://sessions-no-match.test', accountId: 'library', currentAccount: true }],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(features());
            if (request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH && request.method === 'POST') {
                expect(request.body).toMatchObject({ operation: 'list' });
                return Response.json({ runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} });
            }
            if (request.path !== '/v2/sessions/query') return undefined;
            return Response.json(createSessionListSourceFixture({
                // As the Home lists an owned Session: its owner and a person-started origin, so Started by reads "You".
                sessions: [{ ...createPlainSessionCurrentProjectionRecordFixture({ id: 'mine', active: true, activeAt: Date.now(),
                    metadata: { name: 'Mine', path: '/repo', homeDir: '/home/dev', host: 'dev' } }),
                    ownerAccountId: 'library', origin: { kind: 'none' }, viewer: createSessionViewerFixture() }],
                hasNext: false, nextCursor: null, attentionNextCursor: null, attentionHasNext: false,
            }));
        },
    });
    let disposeExecutor: (() => void) | undefined;
    try {
        disposeExecutor = await installRealActionExecutorModuleLoader();
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
        const { default: SessionsRoute } = await import('@/app/(app)/sessions');
        const { serverId } = homes;
        const rowId = 'sessions-library-row:' + buildSessionListIndexNodeId({ type: 'session', serverId, sessionId: 'mine' });
        const screen = await renderMountedCurrentUiContext(
            <DestinationInstanceHost tabId="sessions-no-match" ref={{ kind: 'sessionsLibrary', params: {} }}
                pathname="/sessions" focused visible stackOwned>
                <CorePluginUiPresentationScope><SessionsRoute /></CorePluginUiPresentationScope>
            </DestinationInstanceHost>,
        );
        try {
            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen);
                expect(screen.findHostByTestId(rowId)).not.toBeNull();
            });
            const executor = createDefaultActionExecutor();
            const context = { surface: 'ui', serverId, runtimeAccountId: 'library' } as const;
            await act(async () => {
                expect(await executor.execute('session.list.view.set', { view: { kind: 'sessionsLibrary' }, filters: { startedBy: ['agents'] } },
                    context)).toMatchObject({ ok: true });
            });
            // Words no Session has narrow the rest through the page's own search, so nothing is left to list.
            await screen.pressByTestIdAsync('sessions-library:search:toggle');
            await act(async () => { screen.changeTextByTestId('sessions-library:search', 'no such words'); });
            // The reason names the condition in the chrome's own words, the same words the space save form summarises,
            // then the searched words.
            await waitForHomeGovernance(() => expect(screen.findHostByTestId('sessions-library:no-match'), screen.getTextContent()).not.toBeNull());
            expect(screen.getTextContent()).toContain(t('sessionsList.library.noMatch'));
            expect(screen.getTextContent()).toContain(t('sessionsList.library.noMatchReason',
                { narrowing: [t('sessionsList.filtersStartedByAgents'), '\u201cno such words\u201d'].join(' \u00b7 ') }));
            await screen.pressByTestIdAsync('sessions-library:clear-filters');
            await waitForHomeGovernance(async () => {
                await measureMountedCollections(screen);
                expect(screen.findHostByTestId('sessions-library:no-match')).toBeNull();
                expect(screen.findHostByTestId(rowId)).not.toBeNull();
            });
        } finally { await screen.unmount(); }
    } finally {
        disposeExecutor?.();
        standardCleanup();
        await homes.dispose();
    }
});
