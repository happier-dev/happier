import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HostedHtmlMcpAppSurface } from '@/components/ui/surfaces/hostedHtml/HostedHtmlMcpAppSurface';
import { HostedHtmlSurfaceAdapter, type CallerHostedHtmlRuntime } from '@/components/ui/surfaces/hostedHtml/HostedHtmlSurfaceAdapter';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPluginSurfaceMountLifetimeFixture } from '@/dev/testkit/fixtures/pluginSurfaceMountLifetimeFixture';
import { installSignedOutAuthForTest } from '@/dev/testkit/fixtures/signedOutAuth';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { loadPluginUiHostSupport } from '@/components/plugins/hostApi/loadPluginUiHostSupport';
// The page's bootstrap is loaded lazily; compile it before the frames register.
import './guestBootstrap.generated';
import { PluginHostedWebPane } from './PluginHostedWebPane';

// The phone's native page module is the only part replaced: it answers as Android does.
const nativeModule = vi.hoisted(() => ({ registerInlineDocument: vi.fn(), unregisterInlineDocument: vi.fn(() => true) }));
vi.mock('expo-modules-core', () => ({
    requireOptionalNativeModule: () => null,
    requireNativeModule: () => nativeModule,
    requireNativeViewManager: () => () => null,
}));
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' });
});
vi.mock('@/components/plugins/hostedWeb/PluginHostedWebFrame', () => import('./PluginHostedWebFrame.native'));

const UPDATE_WEBVIEW = 'Update Android System WebView';
const page = artifactHtmlBundleFromBodyV1('<main>Installed page</main>');
const runtime: CallerHostedHtmlRuntime = {
    serverIdentityId: 'home-a', accountId: 'account-a', accountEncryptionMode: 'plain', hostOrigin: 'https://app.example.com',
    admittedHostMethods: [],
    createRequestController: () => ({ handleRequest: async () => null, dispose: () => undefined }),
    lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) },
};

const views = [
    { view: 'an MCP App in a conversation', card: 'page-unavailable', render: () => <HostedHtmlMcpAppSurface title="Counter" testID="page" fallback={null}
        mcpApp={{ mountKey: 'counter', html: '<main></main>', csp: {}, input: {}, result: {}, callTool: vi.fn() }} /> },
    { view: 'a widget', card: 'page-unavailable', render: () => <HostedHtmlSurfaceAdapter title="Widget" recordRevision="revision-a" approvalSubject="widget"
        source={page} target={{ kind: 'app' }} runtime={runtime} testID="page" /> },
    { view: "a plugin's page", card: 'plugin-hosted-web-unavailable', render: (lifetime: ReturnType<typeof createPluginSurfaceMountLifetimeFixture>) => <PluginHostedWebPane
        mountLifetime={lifetime} contributionId="hostedWeb:acme.preview:preview-web" projectedContribution={null} inlineDocument={page}
        surfaceContext={{ pluginId: 'acme.preview', contributionId: 'preview-web', surfaceId: 'sessionSurface:acme.preview:preview-pane',
            placement: 'sessionPane', platform: 'android', channel: 'internal', resourceScope: [], diagnostics: [] }}
        pluginUiProjection={EMPTY_PLUGIN_UI_PROJECTION} platform="android" interactionEnabled /> },
] as const;

describe('a page the phone cannot show', () => {
    let restoreAuth: () => void;
    beforeEach(async () => {
        restoreAuth = installSignedOutAuthForTest();
        nativeModule.registerInlineDocument.mockReset();
        await loadPluginUiHostSupport();
    });
    afterEach(() => { standardCleanup(); restoreAuth(); });

    async function textOfRefused(entry: typeof views[number], refusal: Readonly<{ code: string; capability?: string }>) {
        nativeModule.registerInlineDocument.mockResolvedValue({ kind: 'unavailable', ...refusal });
        const lifetime = createPluginSurfaceMountLifetimeFixture();
        const screen = await renderScreen(entry.render(lifetime));
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findByTestId(entry.card)).not.toBeNull();
        });
        const text = screen.getTextContent();
        await screen.unmount();
        lifetime.dispose();
        return text;
    }

    it.each(views)('names the old Android System WebView on $view, and only then', async entry => {
        expect(await textOfRefused(entry, { code: 'hosted_web_profile_isolation_unavailable', capability: 'MULTI_PROFILE' })).toContain(UPDATE_WEBVIEW);
        expect(await textOfRefused(entry, { code: 'native_inline_document_registration_failed' })).not.toContain(UPDATE_WEBVIEW);
    });
});
