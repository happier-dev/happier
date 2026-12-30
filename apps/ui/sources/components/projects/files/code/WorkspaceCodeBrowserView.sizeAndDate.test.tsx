// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { HappierUiEnvironmentProvider, projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import { createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { standardCleanup } from '@/dev/testkit';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';

// The inline size and date columns exist on the web only.
installSessionFilesViewBoundaries({ platformOS: 'web' });
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('@/sync/domains/state/browserRecordStorage', async () => (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

const { installWebLockManagerMock } = await import('@/auth/storage/tokenStorage.web.testHelpers');
const restoreLocks = installWebLockManagerMock().restore;
await prepareSessionFilesViewTestkit();
const { WorkspaceCodeBrowserView } = await import('./WorkspaceCodeBrowserView');

describe('Code with Size and date', () => {
    let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
    afterEach(async () => { standardCleanup(); vi.unstubAllGlobals(); await fixture?.dispose(); });
    afterAll(() => restoreLocks());

    it('takes the two columns out of the commit columns, not out of the name, and dates a file from before 1970', async () => {
        // Browser worker availability is a platform boundary.
        vi.stubGlobal('SharedWorker', class SharedWorker {});
        const rootPath = '/code-size-and-date';
        fixture = await createSessionFilesViewFixture({ rootPath, rpc: request => {
            if (request.method === RPC_METHODS.LIST_DIRECTORY) return { success: true, truncated: false,
                entries: [{ name: 'read.markdown', type: 'file', size: 64, modified: Date.UTC(1965, 5, 15, 12) }] };
            return { success: false, errorCode: 'FEATURE_UNSUPPORTED', error: 'Unavailable boundary operation' };
        } });
        const commit = { kind: 'commit' as const, commit: { oid: 'a'.repeat(40), subject: 'Add a file', authorName: 'Ada', committedAt: 0 } };
        const history = { current: commit, entry: () => commit, revision: 1 };
        const screen = await fixture.render(<HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContextFixture())}>
            <WorkspaceCodeBrowserView paneScopeId="code-size-and-date-test" scope={fixture.scope} rootLabel="Code"
                location={{ path: '', kind: 'folder' }} onNavigate={() => {}} onOpenFile={() => {}} history={history} />
        </HappierUiEnvironmentProvider>);
        const cells = () => screen.root.findAll(node => String(node.props.testID).startsWith('workspace-code-history-')
            && typeof node.props.layout === 'string')[0]?.props;
        const measure = async (width: number) => {
            const table = screen.root.findAll(node => node.props.testID === 'workspace-code-table' && typeof node.props.onLayout === 'function')[0]!;
            await act(async () => { table.props.onLayout({ nativeEvent: { layout: { width, height: 300, x: 0, y: 0 } } }); });
        };
        await expect.poll(() => cells()?.layout).toBe('columns');
        await measure(880);
        const before = cells()!.columnsWidth;
        expect(before).toBeGreaterThan(0);
        const viewMenu = screen.root.findAll(node => node.props.testID === 'workspace-repository-tree-view-menu' && typeof node.props.onSelect === 'function')[0]!;
        await act(async () => { viewMenu.props.onSelect('workspace-repository-tree-toggle-details'); });
        expect(screen.getTextContent()).toContain('Jun 15');
        expect(cells()?.layout).toBe('columns');
        // 74 px size and 132 px date: the name gives up its own third of them, the commit columns the rest.
        expect(before - cells()!.columnsWidth).toBeGreaterThanOrEqual(Math.floor((74 + 132) * 0.62));
        // With both columns on, a table of this width has no room for the commit columns beside the name.
        await measure(640);
        expect(cells()?.layout).toBe('time');
    });
});
