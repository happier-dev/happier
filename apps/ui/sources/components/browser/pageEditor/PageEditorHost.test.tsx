// @vitest-environment jsdom
import type { DeploymentReadTransportV1 } from '@happier-dev/deployments';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const transport = vi.hoisted(() => ({
    listEnvironments: vi.fn<DeploymentReadTransportV1['listEnvironments']>(),
    readEnvironment: vi.fn<DeploymentReadTransportV1['readEnvironment']>(),
    execute: vi.fn(),
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/auth/context/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true, credentials: null }) }));
vi.mock('@/components/projects/deployments/deploymentReadTransport', () => ({ createDeploymentReadTransport: () => transport }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => transport.execute,
}));
transport.readEnvironment.mockResolvedValue({ ok: false, failure: { code: 'not_found', retryable: false } });
transport.listEnvironments.mockResolvedValue({ ok: false, failure: { code: 'not_found', retryable: false } });

const { openPageEditor } = await import('./openPageEditor');
const { createPageEditorSlot, PageEditorChrome, PageEditorMount, PageEditorOverPage, presentSayFailure } = await import('./PageEditorHost');
const { Modal } = await import('@/modal');
const { PageEditorSessionError } = await import('@/sync/domains/browser/pageEdits/sessionBinding');
type Handle = import('./PageEditorHost').PageEditorHandle;

afterEach(standardCleanup);

const lifetime: ServerAccountScopeLifetime = { scope: { serverId: 'home', accountId: 'requester' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
const view = {
    browserSessionId: 'managed', viewId: 'shop', navigationGeneration: 1, adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', platform: 'web',
    target: { kind: 'externalUrl', targetId: 'preview-target', url: 'https://site.test/shop' }, currentUrl: 'https://site.test/shop', pendingUrl: null,
} as const;

async function browser() {
    const slot = createPageEditorSlot();
    const handle = React.createRef<Handle>();
    const reported: unknown[] = [];
    const screen = await renderScreen(<>
        <PageEditorMount slot={slot} handleRef={handle} onEditingChange={(mode) => reported.push(mode)} view={view} lifetime={lifetime} title="Shop" compact={false} />
        <PageEditorChrome slot={slot} address={null} />
        <PageEditorOverPage slot={slot} />
    </>);
    return { screen, handle, reported };
}

describe('changing a page in the Browser', () => {
    it('leaves it at one window when New Session has said why nothing was sent', () => {
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        presentSayFailure(new PageEditorSessionError('session_first_input_unaccepted', undefined, true));
        expect(alert).not.toHaveBeenCalled();
        presentSayFailure(new PageEditorSessionError('agent_unavailable'));
        expect(alert).toHaveBeenCalledOnce();
        alert.mockRestore();
    });

    it('says why a page can’t be changed and leaves the Browser as it was', async () => {
        const { screen, handle, reported } = await browser();
        await act(async () => handle.current?.start('change'));
        expect(screen.findByTestId('page-editor.unavailable')).not.toBeNull();
        await screen.pressByTestIdAsync('page-editor.not-ready.close');
        expect(screen.findByTestId('page-editor.unavailable')).toBeNull();
        expect(reported).not.toContain('change');
    });

    it('puts the editor over the page that was opened for it and takes it away on close', async () => {
        const { screen, reported } = await browser();
        await act(async () => { await openPageEditor({ projectSourceId: 'site', environmentId: 'production', address: view.currentUrl }, { lifetime, open: async (_target, { onOpened }) => {
            onOpened(view);
            return { ok: true, result: { v: 1, commandId: 'open', status: 'dispatched', adapterKind: 'chromiumSidecar', events: [], outcome: 'workspaceTab' } };
        } }); });
        expect(screen.findByTestId('page-editor.stage')).not.toBeNull();
        expect(reported.at(-1)).toBe('change');
        await screen.pressByTestIdAsync('page-editor.close');
        expect(screen.findByTestId('page-editor.stage')).toBeNull();
        expect(reported.at(-1)).toBeNull();
    });
});
