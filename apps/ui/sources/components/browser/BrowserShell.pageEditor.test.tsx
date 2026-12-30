import type { BrowserEventV1 } from '@happier-dev/protocol/browser/events/v1';
import type { DeploymentReadTransportV1 } from '@happier-dev/deployments';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen } from '@/dev/testkit';
import { installImageAnnotationCanvasBoundary } from '@/dev/testkit/mocks/imageAnnotationCanvas';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';
import { createBrowserAnnotationCaptureProvider, createBrowserContextState } from '@/sync/domains/browser/context';
import * as reducer from '@/sync/domains/browser/control/reducer';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { BrowserShell } from './BrowserShell';
import { BrowserViewHost } from './BrowserViewHost';
import { openPageEditor } from './pageEditor/openPageEditor';

const windowSize = vi.hoisted(() => ({ width: 390, height: 844 }));
const transport = vi.hoisted(() => ({
    listEnvironments: vi.fn<DeploymentReadTransportV1['listEnvironments']>(),
    readEnvironment: vi.fn<DeploymentReadTransportV1['readEnvironment']>(),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ useWindowDimensions: () => ({ ...windowSize, scale: 3, fontScale: 1 }) });
});
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/auth/context/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true, credentials: null }) }));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => true }));
vi.mock('@/components/projects/deployments/deploymentReadTransport', () => ({ createDeploymentReadTransport: () => transport }));

const address = 'https://site.test/shop';
const lifetime: ServerAccountScopeLifetime = { scope: { serverId: 'home', accountId: 'nora' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };

function managedPage() {
    const events: readonly BrowserEventV1[] = [{ kind: 'sessionCreated', eventId: 'e1', browserSessionId: 'browser', profileId: 'profile', occurredAt: 1 }, {
        kind: 'viewOpened', eventId: 'e2', browserSessionId: 'browser', viewId: 'shop', target: { kind: 'externalUrl', targetId: 'page', url: address },
        platform: 'web', currentUrl: address, adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface',
        adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'] }), occurredAt: 2,
    }, { kind: 'viewFocused', eventId: 'e3', browserSessionId: 'browser', viewId: 'shop', occurredAt: 3 }];
    return events.reduce((state, event) => reducer.applyBrowserControlEvent(state, event), reducer.createBrowserControlState());
}

function Browser() {
    const [context, setContext] = React.useState(createBrowserContextState);
    const latest = React.useRef(context);
    latest.current = context;
    const capture = React.useMemo(() => createBrowserAnnotationCaptureProvider({ captureScreenshot: async () => ({ ok: true,
        snapshot: { bytes: new Uint8Array([1]), mimeType: 'image/png', width: 40, height: 30, sizeBytes: 1 } }) }), []);
    return <BrowserShell browserSessionId="browser" platform="web" state={managedPage()} accountLifetime={lifetime} onCommand={() => {}} testID="browser-shell" browserContext={{
        state: context, readState: () => latest.current, onStateChange: setContext, attachmentsUploadsEnabled: true, annotationCaptureProvider: capture, accountScope: lifetime.scope,
        contextCapabilities: { enabled: true, available: true, supportedContextKinds: ['browserPageReference', 'browserAnnotation'], supportedAdapterKinds: ['chromiumSidecar'],
            screenshot: { supported: true, requiresAttachmentUploads: true }, text: { maxSelectionChars: 2048, maxSummaryChars: 8192 }, disabledReasons: [], policyDeniedReasons: [] },
        commitAnnotation: async () => ({ ok: false, reason: 'not_attached' }),
    }} />;
}
const browser = () => renderScreen(<Browser />);
const openEditor = () => act(async () => { await openPageEditor({ projectSourceId: 'site', environmentId: 'production', address }, { lifetime, open: async (_target, { onOpened }) => {
    onOpened({ browserSessionId: 'browser', viewId: 'shop' });
    return { ok: true, result: { v: 1, commandId: 'open', status: 'dispatched', adapterKind: 'chromiumSidecar', events: [], outcome: 'workspaceTab' } };
} }); });

describe('changing a page in the Browser', () => {
    beforeEach(() => {
        transport.readEnvironment.mockResolvedValue({ ok: false, failure: { code: 'not_found', retryable: false } });
        transport.listEnvironments.mockResolvedValue({ ok: true, value: { items: [], nextCursor: null } });
    });

    it.each([390, 1440])('is offered in the page’s menu and says when the website is not one of yours at width %i', async (width) => {
        windowSize.width = width;
        const screen = await browser();
        await screen.pressByTestIdAsync('browser-shell-overflow');
        await screen.pressByTestIdAsync('browser-shell-overflow-item-change-page');
        expect(screen.findByTestId('page-editor.noEnvironment')).toBeTruthy();
        expect(screen.findByTestId('browser-shell-address')).toBeTruthy();
        await screen.pressByTestIdAsync('page-editor.not-ready.close');
        expect(screen.findByTestId('page-editor.noEnvironment')).toBeFalsy();
    });

    it.each([390, 1440])('keeps the address while the page is changed and gives the Browser back on close at width %i', async (width) => {
        windowSize.width = width;
        const screen = await browser();
        await openEditor();
        expect(screen.findByTestId('page-editor.row')).toBeTruthy();
        expect(screen.findByTestId('browser-shell-address')).toBeTruthy();
        expect(Boolean(screen.findByTestId('browser-shell-bottom-bar'))).toBe(false);
        await screen.pressByTestIdAsync('page-editor.close');
        expect(screen.findByTestId('page-editor.row')).toBeFalsy();
        expect(Boolean(screen.findByTestId('browser-shell-bottom-bar'))).toBe(width === 390);
    });

    it('stops changing the page when somebody marks it up', async () => {
        installImageAnnotationCanvasBoundary();
        windowSize.width = 1440;
        const screen = await browser();
        await openEditor();
        expect(screen.root.findByType(BrowserViewHost).props.onPagePress).toBeTypeOf('function');
        await screen.pressByTestIdAsync('browser-shell-mark-up');
        await vi.waitFor(() => expect(screen.findByTestId('browser-annotator-stage')).toBeTruthy());
        expect(screen.root.findByType(BrowserViewHost).props.onPagePress).toBeUndefined();
        expect(screen.findByTestId('page-editor.row')).toBeFalsy();
    });
});
