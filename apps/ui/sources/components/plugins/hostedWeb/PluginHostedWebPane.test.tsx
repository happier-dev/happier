import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { PluginUiLaunchInputV1, PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import { PluginHostedWebBridgeHostApiMessageEnvelopeV1Schema } from '@happier-dev/protocol/plugins/ui/hostedWebBridge';
import { PluginUiHostApiRenderContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/surfaceContext';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import type { PluginSurfaceTarget, SurfaceContext } from '@happier-dev/plugin-sdk/ui';

import type { PluginHostedWebHostApiRequestHandler } from '@/components/plugins/hostApi/hostedWebAdapter';
import { renderScreen } from '@/dev/testkit';
import { createPluginSurfaceMountLifetimeFixture } from '@/dev/testkit/fixtures/pluginSurfaceMountLifetimeFixture';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createTestMessageChannel } from '@/dev/testkit/mocks/messageChannel';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { usePluginSurfaceFocusEligibility } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { saveAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { settingsDefaults } from '@/sync/domains/settings/settings';

// react-test-renderer owns this test tree; browser DOM portal attachment is the
// external renderer boundary. The real shell, guest engine and bridge stay mounted.
vi.mock('react-dom', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-dom')>()),
    createPortal: (children: React.ReactNode) => children,
}));

let mountLifetime: ReturnType<typeof createPluginSurfaceMountLifetimeFixture>;
beforeEach(() => { mountLifetime = createPluginSurfaceMountLifetimeFixture(); });
afterEach(() => { mountLifetime.dispose(); });
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// The physical app-package inventory is absent in source-only host tests.
// Keep Availability declaration admission and exact Artifact source logic real.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    BUNDLED_PLUGIN_UI_APP_ARTIFACTS: Object.freeze([]),
    BUNDLED_PLUGIN_UI_APP_DECLARATIONS: Object.freeze([]),
    BUNDLED_PLUGIN_BRAND_MARKS: Object.freeze([]),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web' },
        View: (props: any) => React.createElement('View', props, props.children),
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

/**
 * The mount's surface identity, exactly as the bound controller produces it
 * (§3.1). The pane takes ONE identity now — it no longer rebuilds a second one
 * from the renderer contribution beside the controller's.
 */
const surfaceContext: PluginUiSurfaceContextV1 = {
    pluginId: 'acme.preview',
    contributionId: 'preview-web',
    surfaceId: 'sessionSurface:acme.preview:preview-pane',
    placement: 'sessionPane',
    platform: 'web',
    channel: 'internal',
    resourceScope: [],
    diagnostics: [],
};

const sessionSurfaceContext: PluginUiSurfaceContextV1 = {
    ...surfaceContext,
    sessionId: 'session-1',
};

const browserSurfaceContext: PluginUiSurfaceContextV1 = {
    ...sessionSurfaceContext,
    placement: 'browserSurface',
};

// These fixtures carry the exact public context that a destination host gives
// a hosted-web surface. Keep the host-api tests on the real mount/snapshot
// contract rather than preserving the retired placement field behind casts.
const canonicalMount = {
    kind: 'destination',
    destination: { pluginId: 'acme.preview', localId: 'preview-web' },
    container: 'rightPane',
} satisfies SurfaceContext['mount'];

const canonicalTargetedContributions = {
    target: {
        pluginId: 'acme.target',
        occurrenceId: 'target-occurrence-1',
        sourceCustody: {
            kind: 'managed',
            immutableGenerationId: 'target-generation-1',
            installSource: 'archive',
        },
    },
    points: [],
} satisfies SurfaceContext['targetedContributions'];

const projection: PluginUiProjectionModel = {
    ...EMPTY_PLUGIN_UI_PROJECTION,
    translationsByPluginId: {
        'acme.preview': {
            id: 'translations:acme.preview',
            pluginId: 'acme.preview',
            contributionKind: 'translations',
            locales: ['en'],
            bundles: {
                en: {
                    'preview.frame.title': 'Preview panel',
                },
            },
        },
    },
    hostedWebById: {
        'hostedWeb:acme.preview:preview-web': {
            id: 'hostedWeb:acme.preview:preview-web',
            pluginId: 'acme.preview',
            occurrenceId: 'preview-occurrence-1',
            contributionKind: 'hostedWeb',
            contributionId: 'preview-web',
            display: {
                titleKey: 'preview.frame.title',
                developerFallback: 'Preview',
            },
            service: { kind: 'sessionEndpoint', endpointIdPath: '/endpointId' },
            entry: { routeMode: 'hostOrigin', path: '/' },
            bridge: { allowedMessages: ['ready'] },
            sandbox: { scripts: true },
            security: {},
            runtime: {
                state: 'available',
                diagnostics: [],
                decision: {
                    state: 'render',
                    reason: 'available',
                    diagnostics: [],
                },
            },
        },
    },
};

type RenderedScreen = Awaited<ReturnType<typeof renderScreen>>;

function findHostedWebIframe(screen: RenderedScreen) {
    const frames = screen.root.findAllByType('iframe').filter((node) => (
        node.props['data-testid'] === 'plugin-hosted-web-frame'
    ));
    expect(frames).toHaveLength(1);
    return frames[0];
}

function readFrameWireIdentity(screen: RenderedScreen) {
    const url = new URL(String(findHostedWebIframe(screen).props.src));
    return {
        instanceId: url.searchParams.get('happierInstanceId')!,
        mountNonce: url.searchParams.get('happierBridgeNonce')!,
    };
}

describe('PluginHostedWebPane', () => {
    beforeAll(async () => {
        // These cases exercise the mounted frame after its lazy module has loaded.
        await import('./PluginHostedWebFrame');
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('renders unavailable when the preview endpoint has not been projected yet', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={projection}
            platform="web"
        />);

        const unavailable = screen.findByTestId('plugin-hosted-web-unavailable');
        expect(unavailable).toBeTruthy();
        expect(screen.findByTestId('plugin-hosted-web-unavailable-diagnostic-hosted_web_preview_unavailable')).toBeTruthy();
        const statusRegions = screen.findAll((node) => (
            typeof node.type === 'string'
            && node.props.role === 'status'
            && node.props['aria-live'] === 'polite'
        ));
        expect(statusRegions).toHaveLength(1);
        expect(statusRegions[0].findAll((node) => (
            node.props.children === 'pluginReactNative.unavailable'
        ))).not.toHaveLength(0);
        expect(screen.getTextContent()).toContain('pluginReactNative.unavailable');
        expect(screen.getTextContent()).not.toContain('hosted_web_preview_unavailable');
    });

    it('forwards valid intrinsic height only while the exact framed mount remains current', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const listeners = new Set<(event: MessageEvent) => void>();
        const iframeSources = [
            { postMessage: vi.fn() },
            { postMessage: vi.fn() },
        ] as unknown as WindowProxy[];
        let iframeMounts = 0;
        const previousWindow = (globalThis as { window?: unknown }).window;
        const previousRequestAnimationFrame = globalThis.requestAnimationFrame;
        const previousCancelAnimationFrame = globalThis.cancelAnimationFrame;
        let scheduledFrame: FrameRequestCallback | null = null;
        let current = true;
        const onIntrinsicHeightChange = vi.fn();
        globalThis.requestAnimationFrame = (callback) => {
            scheduledFrame = callback;
            return 1;
        };
        globalThis.cancelAnimationFrame = () => {
            scheduledFrame = null;
        };
        (globalThis as { window?: unknown }).window = {
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.add(listener);
            },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.delete(listener);
            },
            dispatchEvent: (event: MessageEvent) => {
                for (const listener of [...listeners]) listener(event);
            },
        };
        const heightProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    bridge: { allowedMessages: ['heightChanged'] },
                },
            },
        };

        try {
            const element = (mountInstanceKey: string) => (
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={surfaceContext}
                    pluginUiProjection={heightProjection}
                    endpointUrl="https://preview.happier.test/plugin/acme/"
                    platform="web"
                    mountInstanceKey={mountInstanceKey}
                    isCurrent={() => current}
                    onIntrinsicHeightChange={onIntrinsicHeightChange}
                />
            );
            const screen = await renderScreen(
                element('mount-one'),
                {
                    createNodeMock: (element) => (
                        (element as { type?: string }).type === 'iframe'
                            ? { contentWindow: iframeSources[iframeMounts++] }
                            : null
                    ),
                },
            );
            const firstSource = iframeSources[0]!;
            const firstIdentity = readFrameWireIdentity(screen);
            const dispatchHeight = async (
                source: WindowProxy,
                identity: ReturnType<typeof readFrameWireIdentity>,
                height: number,
            ) => {
                await act(async () => {
                    (globalThis as { window: { dispatchEvent: (event: MessageEvent) => void } }).window.dispatchEvent({
                        origin: 'https://preview.happier.test',
                        data: {
                            version: 1,
                            identity,
                            sequence: height,
                            kind: 'heightChanged',
                            payload: { height },
                        },
                        source,
                    } as MessageEvent);
                });
            };
            const flushHeight = async () => {
                await act(async () => {
                    const frame = scheduledFrame;
                    scheduledFrame = null;
                    frame?.(0);
                });
            };

            await dispatchHeight(firstSource, firstIdentity, 320);
            await flushHeight();
            expect(onIntrinsicHeightChange).toHaveBeenCalledExactlyOnceWith(320);

            // A report accepted by the old bridge but not yet painted belongs
            // to that exact physical mount. Replacing the mount retires the
            // shared reporter and cancels its pending publication.
            await dispatchHeight(firstSource, firstIdentity, 410);
            await screen.update(element('mount-two'));
            await flushHeight();
            expect(iframeMounts).toBe(2);
            const secondSource = iframeSources[1]!;
            const secondIdentity = readFrameWireIdentity(screen);
            expect(onIntrinsicHeightChange).toHaveBeenCalledTimes(1);

            await dispatchHeight(firstSource, firstIdentity, 440);
            await flushHeight();
            expect(onIntrinsicHeightChange).toHaveBeenCalledTimes(1);

            await dispatchHeight(secondSource, secondIdentity, 480);
            await flushHeight();
            expect(onIntrinsicHeightChange).toHaveBeenLastCalledWith(480);

            current = false;
            await dispatchHeight(secondSource, secondIdentity, 500);
            await flushHeight();
            expect(onIntrinsicHeightChange).toHaveBeenCalledTimes(2);
        } finally {
            (globalThis as { window?: unknown }).window = previousWindow;
            globalThis.requestAnimationFrame = previousRequestAnimationFrame;
            globalThis.cancelAnimationFrame = previousCancelAnimationFrame;
        }
    });

    it('preserves the targeted fallback for a pre-frame Artifact acquisition failure', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={projection}
            platform="web"
            unavailableDiagnosticCode="transport_unavailable"
            targetedFallback={React.createElement('TargetedHostedFallback', {
                testID: 'targeted-hosted-acquisition-fallback',
            })}
        />);

        expect(screen.findByTestId('targeted-hosted-acquisition-fallback')).toBeTruthy();
        expect(screen.findByTestId('plugin-hosted-web-unavailable')).toBeNull();
    });

    it('offers a mount-local retry for an ordinary pre-frame Artifact acquisition failure', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const onRetry = vi.fn();
        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={projection}
            platform="web"
            unavailableDiagnosticCode="transport_unavailable"
            onUnavailableRetry={onRetry}
        />);

        await act(async () => {
            screen.pressByTestId('plugin-hosted-web-unavailable-action');
        });
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it('fails closed when a bound mount supplies a null selected hosted-web renderer', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            projectedContribution={null}
            surfaceContext={surfaceContext}
            pluginUiProjection={projection}
            platform="web"
        />);

        expect(screen.findByTestId('plugin-hosted-web-unavailable')).toBeTruthy();
        expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
    });

    it.each(['web', 'desktop', 'ios', 'android'] as const)(
        'publishes the packaged-frame adapter unavailability diagnostic on %s instead of advertising a frame',
        async (platform) => {
            const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
            const packagedStaticAssetProjection: PluginUiProjectionModel = {
                ...projection,
                hostedWebById: {
                    ...projection.hostedWebById,
                    'hostedWeb:acme.preview:preview-web': {
                        ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                        service: { kind: 'staticAssets', assetRootId: 'hosted-web/preview-web' },
                        runtime: {
                            state: 'fallback',
                            diagnostics: ['hosted_web_frame_adapter_unavailable'],
                            decision: {
                                state: 'fallback',
                                reason: 'hosted_web_frame_adapter_unavailable',
                                diagnostics: ['hosted_web_frame_adapter_unavailable'],
                            },
                        },
                    },
                },
            };

            const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={{ ...surfaceContext, platform }}
                pluginUiProjection={packagedStaticAssetProjection}
                platform={platform}
            />);

            expect(screen.findByTestId('plugin-hosted-web-unavailable-diagnostic-hosted_web_frame_adapter_unavailable')).toBeTruthy();
            expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
        },
    );

    it('reports a missing Artifact endpoint without rewriting an admitted browser frame as unavailable', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const projectedBrowserArtifact: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    service: { kind: 'staticAssets', assetRootId: 'hosted-web/preview-web' },
                },
            },
        };

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={projectedBrowserArtifact}
            platform="web"
        />);

        expect(screen.findByTestId('plugin-hosted-web-unavailable-diagnostic-hosted_web_preview_unavailable')).toBeTruthy();
        expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
    });

    it.each([
        'plugin_ui_artifact_browser_e2ee_unavailable',
        'plugin_ui_artifact_hosting_unsupported',
        'plugin_ui_artifact_hosting_not_opted_in',
        'transport_unavailable',
        'feature_disabled',
        'hosted_web_static_artifact_missing',
        'hosted_web_frame_adapter_unavailable',
        'artifact_lease_files_released',
        'load_failed',
    ] as const)('preserves the typed %s hosted-web reason through the safe state card', async (reason) => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const unavailableProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    runtime: {
                        state: 'fallback',
                        diagnostics: [reason],
                        decision: {
                            state: 'fallback',
                            reason,
                            diagnostics: [reason],
                        },
                    },
                },
            },
        };

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={unavailableProjection}
            platform="web"
        />);

        expect(screen.findByTestId(`plugin-hosted-web-unavailable-diagnostic-${reason}`)).toBeTruthy();
        expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
        expect(screen.getTextContent()).not.toContain(reason);
        await act(async () => { screen.pressByTestId('plugin-hosted-web-unavailable-details-toggle'); });
        expect(screen.getTextContent()).toContain(reason);
    });

    it('keeps an issuer diagnostic authoritative when a local guard also refuses the frame', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const { sandbox: _sandbox, ...descriptorWithoutSandbox } = projection.hostedWebById['hostedWeb:acme.preview:preview-web'];
        const missingSandboxProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': descriptorWithoutSandbox,
            },
        };

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={missingSandboxProjection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            platform="web"
            unavailableDiagnosticCode="plugin_ui_artifact_browser_e2ee_unavailable"
        />);

        expect(screen.findByTestId('plugin-hosted-web-unavailable-diagnostic-plugin_ui_artifact_browser_e2ee_unavailable')).toBeTruthy();
        expect(screen.findByTestId('plugin-hosted-web-unavailable-diagnostic-hosted_web_sandbox_unavailable')).toBeNull();
        expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
    });

    it.each(['hosted_web_frame_adapter_unavailable', 'hosted_web_frame_adapter_unknown'] as const)(
        'uses an exact projected daemon endpoint when packaged-frame admission is %s', async (reason) => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const daemonPreviewProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    service: { kind: 'staticAssets', assetRootId: 'hosted-web/preview-web' },
                    runtime: {
                        state: 'fallback',
                        diagnostics: [reason],
                        decision: {
                            state: 'fallback',
                            reason,
                            diagnostics: [reason],
                        },
                    },
                },
            },
        };

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={daemonPreviewProjection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            platform="web"
        />);

        expect(screen.findByTestId('plugin-hosted-web-frame')).toBeTruthy();
        expect(screen.findByTestId('plugin-hosted-web-unavailable')).toBeNull();
    });

    it.each(['hosted_web_frame_adapter_unavailable', 'hosted_web_frame_adapter_unknown'] as const)(
        'does not let %s hide a later local security refusal', async (reason) => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const { security: _security, ...descriptorWithoutSecurity } = projection.hostedWebById['hostedWeb:acme.preview:preview-web'];
        const daemonPreviewProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...descriptorWithoutSecurity,
                    service: { kind: 'staticAssets', assetRootId: 'hosted-web/preview-web' },
                    runtime: {
                        state: 'fallback',
                        diagnostics: [reason],
                        decision: {
                            state: 'fallback',
                            reason,
                            diagnostics: [reason],
                        },
                    },
                },
            },
        };

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={daemonPreviewProjection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            platform="web"
        />);

        expect(screen.findByTestId('plugin-hosted-web-unavailable-diagnostic-hosted_web_security_unavailable')).toBeTruthy();
        expect(screen.findByTestId('plugin-hosted-web-unavailable-diagnostic-hosted_web_frame_adapter_unavailable')).toBeNull();
        expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
    });

    it('keeps a browser Artifact capability frame opaque without exposing its Session in the guest URL', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        Object.defineProperty(globalThis, 'location', {
            configurable: true,
            value: { origin: 'https://host.happier.test' },
        });
        const artifactProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    service: { kind: 'staticAssets', assetRootId: 'hosted-web/preview-web' },
                    runtime: {
                        state: 'fallback',
                        diagnostics: ['hosted_web_frame_adapter_unavailable'],
                        decision: {
                            state: 'fallback',
                            reason: 'hosted_web_frame_adapter_unavailable',
                            diagnostics: ['hosted_web_frame_adapter_unavailable'],
                        },
                    },
                },
            },
        };
        try {
            const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={sessionSurfaceContext}
                pluginUiProjection={artifactProjection}
                endpointUrl="https://artifacts.happier.test/v1/plugins/availability/ui-artifacts/browser/capability/"
                opaqueArtifactFrame
                platform="web"
                onBridgeMessage={() => undefined}
            />);

            const frame = findHostedWebIframe(screen);
            const frameUrl = new URL(String(frame.props.src));
            expect(frameUrl.searchParams.get('happierSessionId')).toBeNull();
            expect(frameUrl.searchParams.get('happierHostOrigin')).toBe('https://host.happier.test');
            expect(frameUrl.toString()).not.toContain('session-1');
            expect(frame.props.sandbox).toBe('allow-scripts');
            expect(frame.props.csp).toBeUndefined();
        } finally {
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
        }
    });

    it('fails closed when projection runtime policy does not make hosted-web executable', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const disabledProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    runtime: {
                        state: 'fallback',
                        diagnostics: ['feature_disabled'],
                        decision: {
                            state: 'fallback',
                            reason: 'feature_disabled',
                            diagnostics: ['feature_disabled'],
                        },
                    },
                },
            },
        };

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={disabledProjection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            platform="web"
        />);

        expect(screen.findByTestId('plugin-hosted-web-unavailable')).toBeTruthy();
    });

    it('publishes a policy category when the canonical projection policy refuses the pane', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const policyRefusalProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    availability: {
                        state: 'available', reason: 'available', diagnostics: [],
                        when: { fact: 'host.feature', operator: 'enabled', value: 'preview-hosting' },
                    },
                },
            },
        };

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={policyRefusalProjection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            platform="web"
        />);

        expect(screen.findByTestId('plugin-hosted-web-unavailable-diagnostic-hosted_web_policy_denied')).toBeTruthy();
        expect(screen.getTextContent()).toContain('pluginRuntime.hostedWebPolicyDenied');
        expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
    });

    it('renders the host frame only for preview-policy-accepted URLs', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={projection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            platform="web"
        />);

        const frame = findHostedWebIframe(screen);
        expect(frame).toBeTruthy();
        expect(frame?.props.src).toContain('https://preview.happier.test/plugin/acme/');
        expect(frame?.props.src).toContain('happierBridgeNonce=');
        // A secure endpoint gets the addressable origin the bridge needs and
        // nothing more (EU-8).
        expect(frame?.props.sandbox).toBe('allow-scripts allow-same-origin');
        expect(frame?.props.referrerPolicy).toBe('no-referrer');
        expect(frame?.props.title).toBe('Preview panel');
    });

    it('renders only when a hosted-web security policy is present and valid', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const policyProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    service: { kind: 'staticAssets', assetRootId: 'hosted-web/preview-web' },
                    sandbox: { scripts: true, sameOrigin: true },
                    security: {
                        allowedCallbackOrigins: ['https://oauth.example.test'],
                        csp: {
                            connectSrc: 'selfOnly',
                            allowEval: false,
                        },
                        mixedContent: 'deny',
                    },
                },
            },
        };

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={policyProjection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            platform="web"
        />);

        const frame = findHostedWebIframe(screen);
        expect(frame).toBeTruthy();
        expect(frame?.props.referrerPolicy).toBe('no-referrer');
        expect(frame?.props.sandbox).toContain('allow-same-origin');
    });

    it('renders a real plugin page declaring connect origins, eval, data and blob resources', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const sessionEndpointProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    service: { kind: 'sessionEndpoint', endpointIdPath: '/preview/id' },
                    security: {
                        allowedConnectOrigins: ['https://api.example.test'],
                        csp: {
                            connectSrc: 'declaredOrigins',
                            allowEval: true,
                            allowDataUrls: true,
                            allowBlobUrls: true,
                        },
                    },
                },
            },
        };

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={sessionEndpointProjection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            platform="web"
        />);

        expect(findHostedWebIframe(screen)).toBeTruthy();
        expect(screen.findByTestId('plugin-hosted-web-unavailable')).toBeNull();
    });

    it('presents a missing sandbox policy with its own recovery guidance while retaining its bounded diagnostic', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const { sandbox: _sandbox, ...descriptorWithoutSandbox } = projection.hostedWebById['hostedWeb:acme.preview:preview-web'];
        const missingSandboxProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': descriptorWithoutSandbox,
            },
        };

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={missingSandboxProjection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            platform="web"
        />);

        expect(screen.findByTestId('plugin-hosted-web-unavailable-diagnostic-hosted_web_sandbox_unavailable')).toBeTruthy();
        expect(screen.getTextContent()).toContain('pluginRuntime.hostedWebSandboxUnavailable');
        expect(screen.getTextContent()).not.toContain('hosted_web_sandbox_unavailable');
    });

    it('forwards only nonce-bound hosted web bridge messages from the expected origin', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const onBridgeMessage = vi.fn();
        const listeners = new Set<(event: MessageEvent) => void>();
        const iframeSource = { postMessage: vi.fn() } as unknown as WindowProxy;
        const previousWindow = (globalThis as any).window;
        (globalThis as any).window = {
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.add(listener);
            },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.delete(listener);
            },
            dispatchEvent: (event: MessageEvent) => {
                for (const listener of [...listeners]) listener(event);
            },
        };

        try {
            const screen = await renderScreen(
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={sessionSurfaceContext}
                    pluginUiProjection={projection}
                    endpointUrl="https://preview.happier.test/plugin/acme/"
                    platform="web"
                    {...({
                        onBridgeMessage,
                    } as any)}
                />,
                {
                    createNodeMock: (element) => (
                        (element as { type?: string }).type === 'iframe'
                            ? { contentWindow: iframeSource }
                            : null
                    ),
                },
            );

            const frame = findHostedWebIframe(screen);
            expect(readFrameWireIdentity(screen).mountNonce).toBeTruthy();

            await act(async () => {
                (globalThis as any).window.dispatchEvent({
                    origin: 'https://evil.example.test',
                    data: {
                        version: 1,
                        identity: readFrameWireIdentity(screen),
                        sequence: 1,
                        kind: 'ready',
                        payload: { ready: true },
                    },
                    source: iframeSource,
                } as MessageEvent);
                (globalThis as any).window.dispatchEvent({
                    origin: 'https://preview.happier.test',
                    data: {
                        version: 1,
                        identity: readFrameWireIdentity(screen),
                        sequence: 1,
                        kind: 'ready',
                        payload: { ready: true },
                    },
                    source: iframeSource,
                } as MessageEvent);
            });

            expect(onBridgeMessage).toHaveBeenCalledTimes(1);
            expect(onBridgeMessage).toHaveBeenCalledWith(expect.objectContaining({
                kind: 'ready',
                identity: readFrameWireIdentity(screen),
            }));
        } finally {
            (globalThis as any).window = previousWindow;
        }
    });

    it('uses the secure platform random source for bridge identity without Math.random', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
        const randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
            throw new Error('Math.random must not be used for bridge nonce generation');
        });
        const platformRandom = vi.spyOn(await import('@/platform/randomUUID'), 'randomUUID')
            .mockReturnValueOnce('secure-instance').mockReturnValueOnce('secure-mount-nonce');
        onTestFinished(() => { platformRandom.mockRestore(); });

        try {
            const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={surfaceContext}
                pluginUiProjection={projection}
                endpointUrl="https://preview.happier.test/plugin/acme/"
                platform="web"
                onBridgeMessage={() => undefined}
            />);

            const frame = findHostedWebIframe(screen);
            expect(frame?.props.src).toContain('happierBridgeNonce=secure-mount-nonce');
            expect(frame?.props.src).toContain('happierInstanceId=secure-instance');
            expect(randomSpy).not.toHaveBeenCalled();
        } finally {
            randomSpy.mockRestore();
            if (previousCrypto) {
                Object.defineProperty(globalThis, 'crypto', previousCrypto);
            } else {
                delete (globalThis as { crypto?: unknown }).crypto;
            }
        }
    });

    it('presents a missing bridge nonce with its own recovery guidance while retaining its bounded diagnostic', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const platformRandom = vi.spyOn(await import('@/platform/randomUUID'), 'randomUUID')
            .mockImplementation(() => { throw new Error('Secure random source unavailable'); });
        onTestFinished(() => { platformRandom.mockRestore(); });
        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={projection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            platform="web"
            onBridgeMessage={() => undefined}
        />);

        expect(screen.findByTestId('plugin-hosted-web-unavailable-diagnostic-hosted_web_bridge_nonce_unavailable')).toBeTruthy();
        expect(screen.getTextContent()).toContain('pluginRuntime.hostedWebBridgeNonceUnavailable');
        expect(screen.getTextContent()).not.toContain('hosted_web_bridge_nonce_unavailable');
        expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
    });

    it('keeps bridge authority across aggregate projection changes and rotates it when the renderer occurrence changes', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
        const randomUUID = vi.fn()
            .mockReturnValueOnce('instance-generation-one')
            .mockReturnValueOnce('generation-one')
            .mockReturnValueOnce('instance-generation-two')
            .mockReturnValueOnce('generation-two');
        const platformRandom = vi.spyOn(await import('@/platform/randomUUID'), 'randomUUID')
            .mockImplementation(randomUUID);
        onTestFinished(() => { platformRandom.mockRestore(); });
        const element = (generation: number, occurrenceId: string) => (
            <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={surfaceContext}
                pluginUiProjection={{
                    ...projection,
                    generation,
                    hostedWebById: {
                        ...projection.hostedWebById,
                        'hostedWeb:acme.preview:preview-web': {
                            ...projection.hostedWebById['hostedWeb:acme.preview:preview-web']!,
                            occurrenceId,
                        },
                    },
                }}
                endpointUrl="https://preview.happier.test/plugin/acme/"
                platform="web"
                onBridgeMessage={() => undefined}
            />
        );

        try {
            const screen = await renderScreen(element(1, 'preview-occurrence-1'));
            expect(findHostedWebIframe(screen).props.src)
                .toContain('happierBridgeNonce=generation-one');

            await screen.update(element(2, 'preview-occurrence-1'));

            expect(findHostedWebIframe(screen).props.src)
                .toContain('happierBridgeNonce=generation-one');
            expect(randomUUID).toHaveBeenCalledTimes(2);

            await screen.update(element(3, 'preview-occurrence-2'));

            expect(findHostedWebIframe(screen).props.src)
                .toContain('happierBridgeNonce=generation-two');
            expect(randomUUID).toHaveBeenCalledTimes(4);
        } finally {
            if (previousCrypto) {
                Object.defineProperty(globalThis, 'crypto', previousCrypto);
            } else {
                delete (globalThis as { crypto?: unknown }).crypto;
            }
        }
    });

    it('rotates bridge authority when a renewed Artifact capability replaces the guest URL', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
        const randomUUID = vi.fn()
            .mockReturnValueOnce('instance-capability-one')
            .mockReturnValueOnce('capability-one')
            .mockReturnValueOnce('instance-capability-two')
            .mockReturnValueOnce('capability-two');
        const platformRandom = vi.spyOn(await import('@/platform/randomUUID'), 'randomUUID')
            .mockImplementation(randomUUID);
        onTestFinished(() => { platformRandom.mockRestore(); });
        const element = (capability: string) => (
            <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={surfaceContext}
                pluginUiProjection={projection}
                endpointUrl={`https://artifacts.happier.test/browser/${capability}/`}
                platform="web"
                onBridgeMessage={() => undefined}
            />
        );

        try {
            const screen = await renderScreen(element('first'));
            expect(findHostedWebIframe(screen).props.src)
                .toContain('happierBridgeNonce=capability-one');

            await screen.update(element('second'));

            expect(findHostedWebIframe(screen).props.src)
                .toContain('happierBridgeNonce=capability-two');
            expect(randomUUID).toHaveBeenCalledTimes(4);
        } finally {
            if (previousCrypto) {
                Object.defineProperty(globalThis, 'crypto', previousCrypto);
            } else {
                delete (globalThis as { crypto?: unknown }).crypto;
            }
        }
    });

    it('rotates bridge authority when the canonical Account lifetime is replaced', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
        const randomUUID = vi.fn()
            .mockReturnValueOnce('instance-account-lifetime-one')
            .mockReturnValueOnce('account-lifetime-one')
            .mockReturnValueOnce('instance-account-lifetime-two')
            .mockReturnValueOnce('account-lifetime-two');
        const platformRandom = vi.spyOn(await import('@/platform/randomUUID'), 'randomUUID')
            .mockImplementation(randomUUID);
        onTestFinished(() => { platformRandom.mockRestore(); });
        const element = () => (
            <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={surfaceContext}
                pluginUiProjection={projection}
                endpointUrl="https://preview.happier.test/plugin/acme/"
                platform="web"
                onBridgeMessage={() => undefined}
            />
        );

        try {
            const screen = await renderScreen(element());
            expect(findHostedWebIframe(screen).props.src)
                .toContain('happierBridgeNonce=account-lifetime-one');

            mountLifetime.retire();
            mountLifetime = createPluginSurfaceMountLifetimeFixture('account-b');
            await screen.update(element());

            expect(findHostedWebIframe(screen).props.src)
                .toContain('happierBridgeNonce=account-lifetime-two');
        } finally {
            if (previousCrypto) {
                Object.defineProperty(globalThis, 'crypto', previousCrypto);
            } else {
                delete (globalThis as { crypto?: unknown }).crypto;
            }
        }
    });

    it('does not restart hosted-web readiness authority when only the aggregate projection generation changes', async () => {
        vi.useFakeTimers();
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const hostApi = {
            platform: 'web' as const,
            channel: 'internal' as const,
            handleRequest: vi.fn(async () => null),
        };
        const element = (generation: number) => (
            <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={surfaceContext}
                pluginUiProjection={{ ...projection, generation }}
                endpointUrl="https://preview.happier.test/plugin/acme/"
                platform="web"
                hostApi={hostApi}
            />
        );

        const screen = await renderScreen(element(1));
        await act(async () => {
            findHostedWebIframe(screen).props.onLoad?.();
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(6);
        });

        await screen.update(element(2));
        await act(async () => {
            findHostedWebIframe(screen).props.onLoad?.();
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(5);
        });

        expect(screen.findByTestId('plugin-hosted-web-unavailable')).toBeNull();
        expect(screen.findByTestId('plugin-hosted-web-frame')).toBeTruthy();
    });

    it('does not admit a predecessor direct host-method bridge envelope', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const listeners = new Set<(event: MessageEvent) => void>();
        const iframeSource = { postMessage: vi.fn() } as unknown as WindowProxy;
        const previousWindow = (globalThis as any).window;
        (globalThis as any).window = {
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.add(listener);
            },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.delete(listener);
            },
            dispatchEvent: (event: MessageEvent) => {
                for (const listener of [...listeners]) listener(event);
            },
        };

        const bridgeProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    bridge: { allowedMessages: ['hostApi'] },
                },
            },
        };
        const handleRequest = vi.fn(async () => ({ state: 'available', title: 'Preview' }));

        try {
            const screen = await renderScreen(
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={browserSurfaceContext}
                    pluginUiProjection={bridgeProjection}
                    endpointUrl="https://preview.happier.test/plugin/acme/"
                    platform="web"
                    hostApi={{
                        platform: 'web',
                        channel: 'internal',
                        handleRequest,
                    }}
                />,
                {
                    createNodeMock: (element) => (
                        (element as { type?: string }).type === 'iframe'
                            ? { contentWindow: iframeSource }
                            : null
                    ),
                },
            );

            await act(async () => {
                (globalThis as any).window.dispatchEvent({
                    origin: 'https://preview.happier.test',
                    data: {
                        version: 1,
                        identity: readFrameWireIdentity(screen),
                        sequence: 2,
                        kind: 'readResource',
                        payload: { resource: { kind: 'session' } },
                    },
                    source: iframeSource,
                } as MessageEvent);
            });

            expect(iframeSource.postMessage).not.toHaveBeenCalled();
            expect(handleRequest).not.toHaveBeenCalled();
        } finally {
            (globalThis as any).window = previousWindow;
        }
    });

    it('keeps the hosted snapshot mounted while host API interaction reconnects', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const listeners = new Set<(event: MessageEvent) => void>();
        const iframeSource = { postMessage: vi.fn() } as unknown as WindowProxy;
        const previousWindow = (globalThis as any).window;
        (globalThis as any).window = {
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.add(listener);
            },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.delete(listener);
            },
            dispatchEvent: (event: MessageEvent) => {
                for (const listener of [...listeners]) listener(event);
            },
        };
        const bridgeProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    bridge: { allowedMessages: ['hostApi'] },
                },
            },
        };
        const handleRequest = vi.fn(async () => ({ state: 'available' }));
        const hostApi: NonNullable<React.ComponentProps<typeof PluginHostedWebPane>['hostApi']> = {
            platform: 'web',
            channel: 'internal',
            handleRequest,
        };
        const element = (interactionEnabled: boolean) => (
            <PluginHostedWebPane mountLifetime={mountLifetime}
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={sessionSurfaceContext}
                pluginUiProjection={bridgeProjection}
                endpointUrl="https://preview.happier.test/plugin/acme/"
                platform="web"
                hostApi={hostApi}
                interactionEnabled={interactionEnabled}
            />
        );

        try {
            const screen = await renderScreen(element(true), {
                createNodeMock: (node) => (
                    (node as { type?: string }).type === 'iframe'
                        ? { contentWindow: iframeSource }
                        : null
                ),
            });
            // Reconnection retains content from a previously admitted frame;
            // a cold, unavailable URL has no snapshot to retain.
            await screen.update(element(false));
            const offlineIdentity = readFrameWireIdentity(screen);
            expect(offlineIdentity.mountNonce).toBeTruthy();
            const offlineBoundary = screen.findByTestId(
                'plugin-surface-snapshot:sessionSurface:acme.preview:preview-pane',
            );
            expect(offlineBoundary?.props).toMatchObject({
                inert: true,
                'aria-hidden': true,
            });
            expect(offlineBoundary?.props.style).toMatchObject({ pointerEvents: 'none' });
            expect(screen.findByTestId(
                'plugin-surface-offline-summary:sessionSurface:acme.preview:preview-pane',
            )?.props.role).toBe('status');
            const pointerEvent = {
                preventDefault: vi.fn(),
                stopPropagation: vi.fn(),
            };
            const keyboardEvent = {
                preventDefault: vi.fn(),
                stopPropagation: vi.fn(),
            };
            offlineBoundary?.props.onClickCapture(pointerEvent);
            offlineBoundary?.props.onKeyDownCapture(keyboardEvent);
            expect(pointerEvent.preventDefault).toHaveBeenCalledTimes(1);
            expect(pointerEvent.stopPropagation).toHaveBeenCalledTimes(1);
            expect(keyboardEvent.preventDefault).toHaveBeenCalledTimes(1);
            expect(keyboardEvent.stopPropagation).toHaveBeenCalledTimes(1);

            await act(async () => {
                (globalThis as any).window.dispatchEvent({
                    origin: 'https://preview.happier.test',
                    data: {
                        version: 1,
                        identity: readFrameWireIdentity(screen),
                        sequence: 3,
                        kind: 'readResource',
                        payload: { resource: { kind: 'session' } },
                    },
                    source: iframeSource,
                } as MessageEvent);
            });
            expect(iframeSource.postMessage).not.toHaveBeenCalled();
            expect(handleRequest).not.toHaveBeenCalled();

            await screen.update(element(true));
            const reconnectedBoundary = screen.findByTestId(
                'plugin-surface-snapshot:sessionSurface:acme.preview:preview-pane',
            );
            expect(reconnectedBoundary?.props.inert).toBe(false);
            expect(reconnectedBoundary?.props['aria-hidden']).toBe(false);
            expect(reconnectedBoundary?.props.style).toMatchObject({ pointerEvents: 'auto' });
            expect(screen.findByTestId(
                'plugin-surface-offline-summary:sessionSurface:acme.preview:preview-pane',
            )).toBeNull();
            expect(readFrameWireIdentity(screen)).toEqual(offlineIdentity);
            await act(async () => {
                (globalThis as any).window.dispatchEvent({
                    origin: 'https://preview.happier.test',
                    data: {
                        version: 1,
                        identity: readFrameWireIdentity(screen),
                        sequence: 4,
                        kind: 'readResource',
                        payload: { resource: { kind: 'session' } },
                    },
                    source: iframeSource,
                } as MessageEvent);
            });
            expect(handleRequest).not.toHaveBeenCalled();
            expect(iframeSource.postMessage).not.toHaveBeenCalled();
        } finally {
            (globalThis as any).window = previousWindow;
        }
    });

    it.each(['url', 'inlineHtml'] as const)('keeps %s available while bridge readiness is pending', async (sourceKind) => {
        const hostUrl = new URL('https://app.happier.test/');
        const inlineDocument = sourceKind === 'inlineHtml' ? artifactHtmlBundleFromBodyV1('<p>No SDK</p>') : undefined;
        if (inlineDocument !== undefined) {
            stubBrowserEventWindowForTests(hostUrl.href);
            const { loadPluginUiHostSupport } = await import('@/components/plugins/hostApi/loadPluginUiHostSupport');
            await loadPluginUiHostSupport();
            const { buildHostedHtmlDocument } = await import('./buildHostedHtmlDocument');
            // Finish the real generated guest's module load before starting the
            // readiness clock. The Pane still prepares its own nonce-bound document.
            await buildHostedHtmlDocument(inlineDocument, {
                identity: { instanceId: 'timeout-document-preload', mountNonce: 'timeout-document-preload' },
                frameOrigin: 'null',
                hostOrigin: hostUrl.origin,
            });
        }
        vi.useFakeTimers();
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        Object.defineProperty(globalThis, 'location', {
            configurable: true,
            value: hostUrl,
        });
        onTestFinished(() => {
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
        });
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const handleRequest = vi.fn();
        const frameWindow = {
            postMessage: vi.fn(),
            get document(): never {
                throw new DOMException('Cross-origin frame', 'SecurityError');
            },
        };
        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={projection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            {...(inlineDocument !== undefined ? {
                inlineDocument,
                projectedContribution: null,
            } : {})}
            platform="web"
            hostApi={{
                platform: 'web',
                channel: 'internal',
                handleRequest,
            }}
        />, { createNodeMock: (element) => element.type === 'iframe' ? { contentWindow: frameWindow } : null });

        const frame = findHostedWebIframe(screen);
        if (inlineDocument !== undefined) {
            expect(new URL(String(frame.props.src)).pathname).toBe('/mcp-app-sandbox.html');
            const notifyHost = (method: string) => {
                const event = new MessageEvent('message', { origin: 'null', data: { jsonrpc: '2.0', method } });
                Object.defineProperty(event, 'source', { value: frameWindow });
                window.dispatchEvent(event);
            };
            await act(async () => {
                notifyHost('ui/notifications/sandbox-proxy-ready');
            });
            expect(frameWindow.postMessage).toHaveBeenCalledWith(expect.objectContaining({
                method: 'ui/notifications/sandbox-resource-ready',
                params: expect.objectContaining({ html: expect.stringContaining('<p>No SDK</p>') }),
            }), '*');
            await act(async () => { notifyHost('ui/notifications/sandbox-document-loaded'); });
        } else {
            await act(async () => { frame.props.onLoad(); });
        }

        await act(async () => {
            await vi.advanceTimersByTimeAsync(60_000);
        });

        expect(screen.findByTestId('plugin-hosted-web-unavailable')).toBeNull();
        expect(findHostedWebIframe(screen)).toBe(frame);
        expect(handleRequest).not.toHaveBeenCalled();
    });

    it('keeps the physical frame instead of showing a fallback for pending readiness', async () => {
        vi.useFakeTimers();
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={projection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            platform="web"
            hostApi={{
                platform: 'web',
                channel: 'internal',
                handleRequest: vi.fn(),
            }}
            targetedFallback={React.createElement('TargetedHostedFallback', {
                testID: 'targeted-hosted-ready-timeout-fallback',
            })}
        />);

        await act(async () => {
            findHostedWebIframe(screen).props.onLoad?.();
        });

        await act(async () => {
            await vi.advanceTimersByTimeAsync(60_000);
        });

        expect(screen.findByTestId('targeted-hosted-ready-timeout-fallback')).toBeNull();
        expect(screen.findByTestId('plugin-hosted-web-unavailable')).toBeNull();
        expect(screen.findByTestId('plugin-hosted-web-frame')).toBeTruthy();
    });

    it('presents an origin-less URL implementation with its own recovery guidance while retaining its bounded diagnostic', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const previousUrl = globalThis.URL;
        const endpointUrl = 'https://preview.happier.test/plugin/acme/';
        class OriginlessHttpsUrl extends previousUrl {
            override get origin() {
                // Preserve platform URL behavior for unrelated work, including Vitest's loader.
                return this.href === endpointUrl ? '' : super.origin;
            }
        }
        Object.defineProperty(globalThis, 'URL', {
            configurable: true,
            value: OriginlessHttpsUrl,
        });
        try {
            const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={surfaceContext}
                pluginUiProjection={projection}
                endpointUrl={endpointUrl}
                platform="web"
            />);

            expect(screen.findByTestId('plugin-hosted-web-unavailable-diagnostic-hosted_web_frame_origin_unavailable')).toBeTruthy();
            expect(screen.getTextContent()).toContain('pluginRuntime.hostedWebFrameOriginUnavailable');
            expect(screen.findByTestId('plugin-hosted-web-frame')).toBeNull();
        } finally {
            Object.defineProperty(globalThis, 'URL', {
                configurable: true,
                value: previousUrl,
            });
        }
    });

    it('gives the guest an addressable origin regardless of the declared route mode (EU-8)', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const pathFallbackProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    entry: { routeMode: 'pathFallback', path: '/' },
                    sandbox: { scripts: true, sameOrigin: true },
                },
            },
        };

        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={pathFallbackProjection}
            endpointUrl="https://app.happier.test/v1/local-services/preview/preview_1/"
            platform="web"
        />);

        // REPLACED ORACLE (EU-8). This asserted `not.toContain('allow-same-origin')`
        // for a `pathFallback` endpoint, which locked in an OPAQUE guest origin —
        // and an opaque origin silently breaks BOTH bridge directions in a real
        // browser (the guest posts from `origin: "null"`, and the host cannot
        // address an exact `targetOrigin` back). It could only look correct
        // because every unit test on this path fabricates `event.origin`.
        // The former browser-script citation was retired: it exercised a
        // Session preview substitute rather than this hosted frame, so this
        // test makes no Chromium-execution claim.
        const frame = findHostedWebIframe(screen);
        expect(frame).toBeTruthy();
        expect(frame?.props.sandbox).toContain('allow-scripts');
        expect(frame?.props.sandbox).toContain('allow-same-origin');
        // Still clamped: the author's other sandbox requests are unaffected by
        // the transport's origin requirement.
        expect(frame?.props.sandbox).not.toContain('allow-popups');
        expect(frame?.props.sandbox).not.toContain('allow-top-navigation');
    });

    it.each(['ios', 'android'] as const)('renders a loopback plugin on %s without a development-channel gate', async (platform) => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const screen = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={projection}
            endpointUrl="http://127.0.0.1:5173/"
            platform={platform}
        />);
        expect(screen.findByTestId('plugin-hosted-web-frame')).toBeTruthy();
        expect(screen.findByTestId('plugin-hosted-web-unavailable')).toBeNull();
    });

    it('fails closed when hosted-web security policy is absent or malformed', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const missingPolicyProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    security: undefined,
                },
            },
        };
        const malformedPolicyProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    security: {
                        allowedConnectOrigins: ['https://preview.happier.test/*'],
                    },
                },
            },
        };

        const missing = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={missingPolicyProjection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            platform="web"
        />);
        const malformed = await renderScreen(<PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
            contributionId="hostedWeb:acme.preview:preview-web"
            surfaceContext={surfaceContext}
            pluginUiProjection={malformedPolicyProjection}
            endpointUrl="https://preview.happier.test/plugin/acme/"
            platform="web"
        />);

        expect(missing.findByTestId('plugin-hosted-web-unavailable')).toBeTruthy();
        expect(malformed.findByTestId('plugin-hosted-web-unavailable')).toBeTruthy();
    });
    async function openRetainedPane(suspendWhenHidden: boolean, hiddenMode?: 'activity') {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const listeners = new Set<(event: MessageEvent) => void>();
        const postMessage = vi.fn();
        const iframeSource = { postMessage } as unknown as WindowProxy;
        const previousWindow = (globalThis as { window?: unknown }).window;
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://host.happier.test' } });
        const browserWindow = {
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.add(listener);
            },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.delete(listener);
            },
            dispatchEvent: (event: MessageEvent) => { for (const listener of [...listeners]) listener(event); },
        };
        (globalThis as { window?: unknown }).window = browserWindow;
        onTestFinished(() => {
            (globalThis as { window?: unknown }).window = previousWindow;
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
        });
        const canonicalHostApi = {
            authorPlugin: { id: 'acme.preview', version: '1.2.3' },
            mount: canonicalMount,
            methods: ['context'] as const,
            target: { kind: 'session', sessionId: 'session-1' } as const,
            accountEncryptionMode: 'e2ee' as const,
            targetedContributions: canonicalTargetedContributions,
        };
        const hostApi = { platform: 'web' as const, channel: 'internal' as const, handleRequest: async () => null };
        const retainedProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    bridge: { allowedMessages: ['hostApi'] },
                },
            },
        };
        const pane = (active: boolean, title: string) => (
            <RetainedPanelSurface isActive={active} mode="absolute-overlay" suspendWhenHidden={suspendWhenHidden} hiddenMode={hiddenMode}>
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={sessionSurfaceContext}
                    pluginUiProjection={retainedProjection}
                    endpointUrl="https://preview.happier.test/plugin/acme/"
                    platform="web" hostApi={hostApi}
                    canonicalHostApi={{ ...canonicalHostApi, translations: { title } }}
                />
            </RetainedPanelSurface>
        );
        let frameMounts = 0;
        /** The address of each page the browser was given; a fresh start has its own. */
        const documents = new Set<unknown>();
        const screen = await renderScreen(pane(true, 'initial'), {
            createNodeMock: node => {
                if (node.type !== 'iframe') return null;
                frameMounts += 1;
                documents.add(node.props.src);
                return { contentWindow: iframeSource };
            },
        });
        const identity = readFrameWireIdentity(screen);
        const send = async (sequence: number, kind: 'ready' | 'hostApi', payload: unknown, from = identity) => {
            await act(async () => browserWindow.dispatchEvent({
                origin: 'https://preview.happier.test', source: iframeSource,
                data: { version: 1, identity: from, sequence, kind, payload },
            } as MessageEvent));
        };
        return { screen, pane, identity, send, postMessage, listeners, documents, frameMounts: () => frameMounts };
    }
    it('keeps a retained hosted pane subscription alive across hide/reveal and closes it on real unmount', async () => {
        const { screen, pane, identity, send, postMessage, listeners, frameMounts } = await openRetainedPane(false);
        await send(1, 'ready', { ready: true });
        await send(2, 'hostApi', { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' });
        expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
            kind: 'result', payload: expect.objectContaining({ kind: 'negotiated', methods: expect.arrayContaining(['watchContext']) }),
        }), 'https://preview.happier.test');
        await send(3, 'hostApi', {
            wireVersion: 1, kind: 'subscribe', identity, requestId: 'watch',
            subscriptionId: 'retained-context', method: 'watchContext',
        });
        await screen.update(pane(true, 'subscribed'));
        const events = () => postMessage.mock.calls.flatMap(([message]) => (
            message.payload?.kind === 'subscription' ? [message.payload] : []
        ));
        expect(events()).toContainEqual(expect.objectContaining({
            subscriptionId: 'retained-context', event: expect.objectContaining({
                surface: expect.objectContaining({ mountId: identity.instanceId, translations: { title: 'subscribed' } }),
            }),
        }));
        await screen.update(pane(false, 'hidden'));
        await screen.update(pane(false, 'settled while hidden'));
        expect(events()).toContainEqual(expect.objectContaining({
            subscriptionId: 'retained-context', event: expect.objectContaining({
                surface: expect.objectContaining({ mountId: identity.instanceId, translations: { title: 'settled while hidden' } }),
            }),
        }));
        await screen.update(pane(true, 'revealed'));
        expect(readFrameWireIdentity(screen)).toEqual(identity);
        expect(frameMounts()).toBe(1);
        expect(events()).toContainEqual(expect.objectContaining({
            subscriptionId: 'retained-context', event: expect.objectContaining({
                surface: expect.objectContaining({ mountId: identity.instanceId, translations: { title: 'revealed' } }),
            }),
        }));
        await screen.unmount();
        expect(listeners.size).toBe(0);
        postMessage.mockClear();
        await send(4, 'hostApi', { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' });
        expect(postMessage).not.toHaveBeenCalled();
    });

    it('keeps a page and its connection while its tab is hidden', async () => {
        const { screen, pane, identity, send, postMessage, documents, listeners } = await openRetainedPane(true);
        const negotiate = { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' };
        const answered = () => postMessage.mock.calls.filter(([message]) => message.payload?.kind === 'negotiated').length;
        await send(1, 'ready', { ready: true });
        await send(2, 'hostApi', negotiate);
        expect(answered()).toBe(1);
        await screen.update(pane(false, 'another tab'));
        await send(3, 'hostApi', negotiate);
        expect(answered()).toBe(2);
        await screen.update(pane(true, 'back'));
        expect(readFrameWireIdentity(screen)).toEqual(identity);
        expect(documents.size).toBe(1);
        await send(4, 'hostApi', negotiate);
        expect(answered()).toBe(3);
        await screen.update(pane(false, 'another tab'));
        await screen.unmount();
        expect(listeners.size).toBe(0);
    });

    it('starts a page anew when the screen that was put away whole returns', async () => {
        const { screen, pane, identity, send, postMessage, documents } = await openRetainedPane(false, 'activity');
        await send(1, 'ready', { ready: true });
        await send(2, 'hostApi', { wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' });
        await screen.update(pane(false, 'another screen'));
        await screen.update(pane(true, 'back'));
        const shown = readFrameWireIdentity(screen);
        expect(shown.mountNonce).not.toBe(identity.mountNonce);
        postMessage.mockClear();
        await send(1, 'ready', { ready: true }, shown);
        await send(2, 'hostApi', { wireVersion: 1, kind: 'negotiate', identity: shown, apiRange: '^1.0.0' }, shown);
        expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
            kind: 'result', payload: expect.objectContaining({ kind: 'negotiated' }),
        }), 'https://preview.happier.test');
        expect(documents.size).toBe(2);
        await screen.unmount();
    });

    /** A plugin's packaged page, as a file page is: it speaks over the one port its document handed over. */
    async function openPackagedPage(input: Readonly<{
        lifetime?: typeof mountLifetime;
        handleRequest?: PluginHostedWebHostApiRequestHandler;
    }> = {}) {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const { HostedFrameHost } = await import('@/components/ui/surfaces/framed/HostedFrameHost');
        const revocations = new Set<() => void>();
        const browserWindow = stubPageWindow();
        const iframeSource = { postMessage: vi.fn(), document: new EventTarget() } as unknown as WindowProxy;
        /** The browser's frame: moving it in the page gives it another window. */
        const frame = { contentWindow: iframeSource };
        let withdrawn = false;
        const adoption = {
            kind: 'hostedWebBrowser' as const,
            handle: {
                bundle: artifactHtmlBundleFromBodyV1('<p>Prices</p>'), deferredResources: {},
                readResource: async () => ({ kind: 'unavailable' as const, code: 'artifact_file_not_declared' as const }),
                isCurrent: () => !withdrawn,
                onRevoke: (listener: () => void) => { revocations.add(listener); return { dispose() { revocations.delete(listener); } }; },
            },
            isCurrent: () => !withdrawn, dispose: () => {}, commit: () => true, fail: () => {},
        };
        const packaged: PluginUiProjectionModel = { ...projection, hostedWebById: { 'hostedWeb:acme.preview:preview-web': {
            ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'], generatedV2: true, bridge: { allowedMessages: ['hostApi'] },
            service: { kind: 'staticAssets', assetRootId: 'hosted-web/preview-web' },
        } } };
        const hostApi = { platform: 'web' as const, channel: 'internal' as const, handleRequest: input.handleRequest ?? (async () => null) };
        const canonicalHostApi = {
            authorPlugin: { id: 'acme.preview', version: '1.2.3' }, mount: canonicalMount, methods: ['context', 'executeAction', 'saveOpenableContent', 'applyComposer', 'focusComposer', 'watchOpenableContent', 'pickWorkspaceFile'] as const,
            target: { kind: 'session', sessionId: 'session-1' } as const, accountEncryptionMode: 'plain' as const,
            translations: {}, targetedContributions: canonicalTargetedContributions,
        };
        const Page = () => (
                <PluginHostedWebPane mountLifetime={input.lifetime ?? mountLifetime} interactionEnabled focusEligible={usePluginSurfaceFocusEligibility()}
                    contributionId="hostedWeb:acme.preview:preview-web" surfaceContext={sessionSurfaceContext}
                    pluginUiProjection={packaged} browserArtifactAdoption={adoption} platform="web" hostApi={hostApi}
                    canonicalHostApi={canonicalHostApi} />
        );
        const page = (shown: boolean) => <RetainedPanelSurface isActive={shown} suspendWhenHidden><Page /></RetainedPanelSurface>;
        const screen = await renderScreen(page(true), {
            createNodeMock: node => node.type === 'iframe' ? frame : null,
        });
        await vi.waitFor(async () => { await act(async () => {}); findHostedWebIframe(screen); });
        const channel = createTestMessageChannel();
        const identity = screen.root.findByType(HostedFrameHost).props.bootstrapConfig!.identity;
        await act(async () => {
            browserWindow.dispatchEvent({ origin: 'null', source: iframeSource, ports: [channel.port1],
                data: { version: 1, identity, sequence: 1, kind: 'ready', payload: { ready: true } } } as unknown as MessageEvent);
        });
        let sequence = 1;
        const send = async (payload: unknown) => {
            sequence += 1;
            const at = sequence;
            await act(async () => channel.port2.postMessage({ version: 1, identity, sequence: at, kind: 'hostApi', payload }));
        };
        await send({ wireVersion: 1, kind: 'negotiate', identity, apiRange: '^1.0.0' });
        const received = () => channel.port1PostMessage.mock.calls.map(([message]) => message as { payload?: { kind?: string } });
        expect(received().map(message => message.payload?.kind)).toContain('negotiated');
        const fromPage = (method: string, source: WindowProxy = frame.contentWindow) => act(async () => browserWindow.dispatchEvent(
            { origin: 'null', source, ports: [], data: { jsonrpc: '2.0', method: `ui/notifications/sandbox-${method}` } } as unknown as MessageEvent));
        const shownIdentity = () => screen.root.findAllByType(HostedFrameHost)[0]?.props.bootstrapConfig?.identity;
        return { screen, page, identity, send, received, channel, revocations, frame, fromPage, shownIdentity, listeners: browserWindow.listeners,
            withdraw: () => { withdrawn = true; for (const revoke of [...revocations]) revoke(); } };
    }

    function stubPageWindow() {
        const listeners = new Set<(event: MessageEvent) => void>();
        const previousWindow = (globalThis as { window?: unknown }).window;
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        const location = new URL('https://host.happier.test/');
        const browserWindow = {
            location, listeners,
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => { if (event === 'message') listeners.add(listener); },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => { if (event === 'message') listeners.delete(listener); },
            dispatchEvent: (event: MessageEvent) => { for (const listener of [...listeners]) listener(event); },
        };
        (globalThis as { window?: unknown }).window = browserWindow;
        Object.defineProperty(globalThis, 'location', { configurable: true, value: location });
        onTestFinished(() => {
            (globalThis as { window?: unknown }).window = previousWindow;
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
        });
        return browserWindow;
    }

    it.each(['the file', 'the Account'] as const)('disconnects a hidden page and refuses what it still asks once access to %s is withdrawn', async subject => {
        const handleRequest = vi.fn(async (..._request: unknown[]) => ({ bytes: 'kept from the reader' }));
        let accountCurrent = true;
        const signOut = new Set<() => void>();
        const lifetime = createPluginSurfaceMountLifetimeFixture('account-a', {
            isCurrent: () => accountCurrent,
            onRetire: listener => { signOut.add(listener); return { dispose: () => { signOut.delete(listener); } }; },
        });
        onTestFinished(() => lifetime.dispose());
        const { screen, page, identity, send, received, withdraw } = await openPackagedPage({ lifetime, handleRequest });
        await screen.update(page(false));
        const before = received().length;
        await act(async () => {
            if (subject === 'the file') withdraw();
            else { accountCurrent = false; for (const end of [...signOut]) end(); }
        });
        expect(received().slice(before).map(message => message.payload?.kind)).toEqual(['disconnected']);
        await send({ wireVersion: 1, kind: 'request', identity, requestId: 'late', method: 'executeAction',
            payload: { action: 'acme.preview/read', input: {} } });
        await send({ wireVersion: 1, kind: 'request', identity, requestId: 'late save', method: 'saveOpenableContent',
            payload: { ref: { kind: 'workspaceFile', handle: 'prices' }, expectedRevision: 'r1', base64: 'MTk=', as: 'replace' } });
        expect(received().slice(before + 1)).toMatchObject([
            { kind: 'error', payload: { code: 'stale_surface' } }, { kind: 'error', payload: { code: 'stale_surface' } },
        ]);
        expect(handleRequest).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('hands a late selection over from a hidden page and leaves the caret where the person types', async () => {
        const asked: string[] = [];
        const ref = { kind: 'session', sessionId: 'session-1' };
        const { screen, page, identity, send, received } = await openPackagedPage({ handleRequest: async (request): Promise<Record<string, string | number | never[]>> => {
            const { method } = request as { method: string };
            asked.push(method);
            return method === 'focusComposer' ? { status: 'focused' } : { status: 'applied', revision: 2, attachments: [] };
        } });
        const ask = (requestId: string, method: string, payload: unknown) => send({ wireVersion: 1, kind: 'request', identity, requestId, method, payload });
        const answer = (requestId: string) => received().map(message => message.payload as { requestId?: string; result?: unknown } | undefined)
            .find(payload => payload?.requestId === requestId)?.result;
        await screen.update(page(false));
        await ask('hand-over', 'applyComposer', { ref, transaction: { expectedRevision: 1, operations: [] } });
        await ask('focus', 'focusComposer', { ref });
        await vi.waitFor(() => expect(answer('focus')).toEqual({ status: 'unavailable', reason: 'scopeClosed' }));
        await ask('pick', 'pickWorkspaceFile', {});
        await vi.waitFor(() => expect(answer('pick')).toEqual({ kind: 'cancelled' }));
        expect(asked).toEqual(['applyComposer']);
        await screen.update(page(true));
        await ask('focus here', 'focusComposer', { ref });
        await vi.waitFor(() => expect(answer('focus here')).toEqual({ status: 'focused' }));
        await screen.unmount();
    });

    it.each(['hidden', 'shown'] as const)('starts a %s page anew when its frame moved in the App, without showing a failure', async at => {
        const handleRequest = vi.fn(async (..._request: unknown[]) => null);
        const { screen, page, identity, send, frame, fromPage, shownIdentity } = await openPackagedPage({ handleRequest });
        await fromPage('document-loaded');
        if (at === 'hidden') await screen.update(page(false));
        const moved = { postMessage: vi.fn(), document: new EventTarget() };
        frame.contentWindow = moved as unknown as WindowProxy;
        await fromPage('proxy-ready');
        // The old page is over before its copy gets any content.
        await send({ wireVersion: 1, kind: 'request', identity, requestId: 'too late', method: 'executeAction',
            payload: { action: 'acme.preview/read', input: {} } });
        expect(handleRequest).not.toHaveBeenCalled();
        if (at === 'hidden') expect(moved.postMessage).not.toHaveBeenCalled();
        await screen.update(page(true));
        expect(shownIdentity()).toBeDefined();
        expect(shownIdentity()?.mountNonce).not.toBe(identity.mountNonce);
        await screen.unmount();
    });

    it.each(['hidden', 'shown'] as const)('ends a %s page that went to another document with a failure', async at => {
        const handleRequest = vi.fn(async (..._request: unknown[]) => null);
        const { screen, page, identity, send, fromPage, shownIdentity } = await openPackagedPage({ handleRequest });
        await fromPage('document-loaded');
        if (at === 'hidden') await screen.update(page(false));
        await fromPage('document-retired');
        await send({ wireVersion: 1, kind: 'request', identity, requestId: 'too late', method: 'executeAction',
            payload: { action: 'acme.preview/read', input: {} } });
        expect(handleRequest).not.toHaveBeenCalled();
        await fromPage('document-loaded');
        await screen.update(page(true));
        expect(shownIdentity()).toBeUndefined();
        await screen.unmount();
    });

    it('takes a call as the person\'s press only while the page is shown', async () => {
        const pressed: unknown[] = [];
        const { screen, page, identity, send } = await openPackagedPage({ handleRequest: async (_request, options) => {
            pressed.push((options as { activeHostedWebUi?: true } | undefined)?.activeHostedWebUi);
            return null;
        } });
        const save = (requestId: string) => send({ wireVersion: 1, kind: 'request', identity, requestId, method: 'executeAction',
            payload: { action: 'acme.preview/save', input: {} } });
        await save('shown');
        await screen.update(page(false));
        await save('hidden');
        await screen.update(page(true));
        await save('back');
        expect(pressed).toEqual([true, undefined, true]);
        await screen.update(page(false));
        await send({ wireVersion: 1, kind: 'request', identity, requestId: 'late save', method: 'saveOpenableContent',
            payload: { ref: { kind: 'workspaceFile', handle: 'prices' }, expectedRevision: 'r1', base64: 'MTk=', as: 'replace' } });
        expect(pressed).toHaveLength(4);
        await screen.unmount();
    });

    function watchedFile() {
        const watchers = new Set<() => void>();
        const watchFile = async (_request: unknown, options?: unknown) => {
            const { openableContentSubscription: subscription } = options as {
                openableContentSubscription: { retain(release: () => void): void; publish(): void } };
            const changed = () => subscription.publish();
            watchers.add(changed);
            subscription.retain(() => { watchers.delete(changed); });
            return null;
        };
        return { watchers, watchFile };
    }

    it('tells a hidden page at once that its file changed', async () => {
        const { watchers, watchFile } = watchedFile();
        const { screen, page, identity, send, received } = await openPackagedPage({ handleRequest: watchFile });
        await send({ wireVersion: 1, kind: 'subscribe', identity, requestId: 'watch', subscriptionId: 'file', method: 'watchOpenableContent', payload: { ref: {} } });
        const told = () => received().filter(message => message.payload?.kind === 'subscription').length;
        await screen.update(page(false));
        expect(told()).toBe(0);
        await act(async () => { for (const changed of watchers) changed(); });
        expect(told()).toBe(1);
        await screen.update(page(true));
        expect(watchers.size).toBe(1);
        await screen.unmount();
        expect(watchers.size).toBe(0);
    });

    it('leaves no listener behind after ten pages were opened, hidden and closed', async () => {
        const { watchers, watchFile } = watchedFile();
        const left: number[] = [];
        for (let round = 0; round < 10; round += 1) {
            const { screen, page, identity, send, listeners, revocations, channel } = await openPackagedPage({ handleRequest: watchFile });
            await send({ wireVersion: 1, kind: 'subscribe', identity, requestId: 'watch', subscriptionId: 'file', method: 'watchOpenableContent', payload: { ref: {} } });
            expect(listeners.size).toBeGreaterThan(0);
            expect(watchers.size).toBe(1);
            await screen.update(page(false));
            if (round % 2 === 0) await screen.update(page(true));
            await screen.unmount();
            await act(async () => {});
            left.push(listeners.size + revocations.size + watchers.size);
            expect(channel.port1Close).toHaveBeenCalledTimes(1);
        }
        expect(left).toEqual(Array(10).fill(0));
    });

    it('pushes a host context update into the real frame over the canonical wire (EU-8)', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const listeners = new Set<(event: MessageEvent) => void>();
        const iframeSource = { postMessage: vi.fn() } as unknown as WindowProxy;
        const previousWindow = (globalThis as any).window;
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        (globalThis as any).window = {
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.add(listener);
            },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.delete(listener);
            },
            dispatchEvent: (event: MessageEvent) => {
                for (const listener of [...listeners]) listener(event);
            },
        };
        Object.defineProperty(globalThis, 'location', {
            configurable: true,
            value: { origin: 'https://host.happier.test' },
        });

        const canonicalProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    bridge: { allowedMessages: ['hostApi'] },
                },
            },
        };
        const identity = {
            pluginId: 'acme.preview',
            pluginVersion: '1.2.3',
            viewId: 'preview-pane',
            generation: '1',
            sessionId: 'session-1',
        } as const;
        const canonicalHostApi = {
            authorPlugin: { id: identity.pluginId, version: identity.pluginVersion },
            mount: canonicalMount,
            methods: ['context'] as const,
            target: { kind: 'session', sessionId: 'session-1' },
            accountEncryptionMode: 'e2ee' as const,
            translations: { 'preview.title': 'Preview' },
            targetedContributions: canonicalTargetedContributions,
            requesterExecutionReady: false,
        } as const;

        try {
            const screen = await renderScreen(
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={sessionSurfaceContext}
                    pluginUiProjection={canonicalProjection}
                    endpointUrl="https://preview.happier.test/plugin/acme/"
                    platform="web"
                    hostApi={{ platform: 'web', channel: 'internal', handleRequest: async () => null }}
                    canonicalHostApi={canonicalHostApi}
                    focusEligible
                />,
                {
                    createNodeMock: (element) => (
                        (element as { type?: string }).type === 'iframe'
                            ? { contentWindow: iframeSource }
                            : null
                    ),
                },
            );

            const guestEnvelope = (
                sequence: number,
                kind: 'ready' | 'hostApi',
                payload: unknown,
            ) => ({
                origin: 'https://preview.happier.test',
                source: iframeSource,
                data: {
                    version: 1,
                    identity: readFrameWireIdentity(screen),
                    sequence,
                    kind,
                    payload,
                },
            } as unknown as MessageEvent);

            await act(async () => {
                (globalThis as any).window.dispatchEvent(guestEnvelope(1, 'ready', { ready: true }));
            });
            const negotiated = iframeSource.postMessage as unknown as ReturnType<typeof vi.fn>;
            expect(negotiated).toHaveBeenCalledWith(expect.objectContaining({
                direction: 'hostToFrame',
                kind: 'bootstrap',
                identity: readFrameWireIdentity(screen),
            }), 'https://preview.happier.test');
            negotiated.mockClear();

            await act(async () => {
                (globalThis as any).window.dispatchEvent(guestEnvelope(2, 'hostApi', {
                    wireVersion: 1,
                    kind: 'negotiate',
                    identity: readFrameWireIdentity(screen),
                    apiRange: '^1.0.0',
                }));
            });
            await act(async () => {
                (globalThis as any).window.dispatchEvent(guestEnvelope(3, 'hostApi', {
                    wireVersion: 1,
                    kind: 'subscribe',
                    identity: readFrameWireIdentity(screen),
                    requestId: 'request-1',
                    subscriptionId: 'subscription-1',
                    method: 'watchContext',
                }));
            });

            expect(negotiated.mock.calls[0]?.[0]).toMatchObject({
                kind: 'result',
                payload: { kind: 'negotiated', methods: expect.arrayContaining(['watchContext']) },
            });
            negotiated.mockClear();

            // A change to the mount's own facts must reach the frame as a push.
            await screen.update(
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={sessionSurfaceContext}
                    pluginUiProjection={canonicalProjection}
                    endpointUrl="https://preview.happier.test/plugin/acme/"
                    platform="web"
                    hostApi={{ platform: 'web', channel: 'internal', handleRequest: async () => null }}
                    canonicalHostApi={{
                        ...canonicalHostApi,
                        translations: { 'preview.title': 'Aper\u00e7u' },
                        requesterExecutionReady: true,
                    }}
                    focusEligible={false}
                />,
            );

            const pushes = negotiated.mock.calls.filter(
                (call) => (call[0] as { direction?: string }).direction === 'hostToFrame',
            );
            expect(pushes).toHaveLength(1);
            expect(pushes[0]?.[0]).toMatchObject({
                direction: 'hostToFrame',
                kind: 'hostApi',
                identity: readFrameWireIdentity(screen),
                payload: {
                    kind: 'subscription',
                    subscriptionId: 'subscription-1',
                    event: {
                        surface: { translations: { 'preview.title': 'Aper\u00e7u' }, requesterExecutionReady: true },
                        activity: { active: false },
                    },
                },
            });
            // Exact origin, never a wildcard: a wildcard would hand host facts
            // to whatever document occupies the frame after a navigation.
            expect(pushes[0]?.[1]).toBe('https://preview.happier.test');

            // A theme/locale-style context refresh preserves a live guest
            // subscription, but a different exact target is a new bound surface
            // lifetime. It must not be delivered as another context push through
            // the old bridge — that would let the prior target keep its host API.
            negotiated.mockClear();
            await screen.update(
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={sessionSurfaceContext}
                    pluginUiProjection={canonicalProjection}
                    endpointUrl="https://preview.happier.test/plugin/acme/"
                    platform="web"
                    hostApi={{ platform: 'web', channel: 'internal', handleRequest: async () => null }}
                    canonicalHostApi={{
                        ...canonicalHostApi,
                        target: {
                            kind: 'browser',
                            targetId: 'browser-target-replacement',
                            origin: 'https://replacement.example.test',
                        },
                    }}
                />,
            );
            const targetReplacementPushes = negotiated.mock.calls.filter(
                (call) => (call[0] as { direction?: string }).direction === 'hostToFrame',
            );
            expect(targetReplacementPushes).toHaveLength(1);
            expect(targetReplacementPushes[0]).toEqual([
                expect.objectContaining({
                    direction: 'hostToFrame',
                    kind: 'hostApi',
                    payload: expect.objectContaining({
                        kind: 'disconnected',
                        reason: 'host_api_handler_disposed',
                    }),
                }),
                'https://preview.happier.test',
            ]);
        } finally {
            (globalThis as any).window = previousWindow;
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
        }
    });
    it('keeps the canonical frame mounted while its incumbent bridge renegotiates newly installed methods', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const listeners = new Set<(event: MessageEvent) => void>();
        const iframeSources: Array<{ postMessage: ReturnType<typeof vi.fn> }> = [];
        const previousWindow = (globalThis as any).window;
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        (globalThis as any).window = {
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.add(listener);
            },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.delete(listener);
            },
            dispatchEvent: (event: MessageEvent) => {
                for (const listener of [...listeners]) listener(event);
            },
        };
        Object.defineProperty(globalThis, 'location', {
            configurable: true,
            value: { origin: 'https://host.happier.test' },
        });
        const bridgeProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    bridge: { allowedMessages: ['hostApi'] },
                },
            },
        };
        const identity = {
            pluginId: 'acme.preview',
            pluginVersion: '1.2.3',
            viewId: 'preview-pane',
            generation: '1',
            sessionId: 'session-1',
        } as const;
        const renderPane = (methods: readonly ('context' | 'readResource')[]) => (
            <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={sessionSurfaceContext}
                pluginUiProjection={bridgeProjection}
                endpointUrl="https://preview.happier.test/plugin/acme/"
                platform="web"
                hostApi={{ platform: 'web', channel: 'internal', handleRequest: async () => null }}
                canonicalHostApi={{
                    authorPlugin: { id: identity.pluginId, version: identity.pluginVersion },
                    mount: canonicalMount,
                    methods,
                    target: { kind: 'session', sessionId: 'session-1' },
                    accountEncryptionMode: 'e2ee',
                    translations: { 'preview.title': 'Preview' },
                    targetedContributions: canonicalTargetedContributions,
                }}
            />
        );

        try {
            const screen = await renderScreen(renderPane(['context']), {
                createNodeMock: (element) => {
                    if ((element as { type?: string }).type !== 'iframe') return null;
                    const source = { postMessage: vi.fn() };
                    iframeSources.push(source);
                    return { contentWindow: source as unknown as WindowProxy };
                },
            });
            const incumbentSource = iframeSources[0];
            expect(incumbentSource).toBeDefined();

            const guestEnvelope = (sequence: number, payload: unknown) => ({
                origin: 'https://preview.happier.test',
                source: incumbentSource as unknown as WindowProxy,
                data: {
                    version: 1,
                    identity: readFrameWireIdentity(screen),
                    sequence,
                    kind: 'hostApi',
                    payload,
                },
            } as unknown as MessageEvent);
            const readyEnvelope = (sequence: number) => ({
                origin: 'https://preview.happier.test',
                source: incumbentSource as unknown as WindowProxy,
                data: {
                    version: 1,
                    identity: readFrameWireIdentity(screen),
                    sequence,
                    kind: 'ready',
                    payload: { ready: true },
                },
            } as unknown as MessageEvent);

            await act(async () => {
                (globalThis as any).window.dispatchEvent(readyEnvelope(1));
            });
            await act(async () => {
                (globalThis as any).window.dispatchEvent(guestEnvelope(2, {
                    wireVersion: 1,
                    kind: 'negotiate',
                    identity: readFrameWireIdentity(screen),
                    apiRange: '^1.0.0',
                }));
            });
            expect(incumbentSource?.postMessage).toHaveBeenCalledWith(expect.objectContaining({
                kind: 'result',
                payload: expect.objectContaining({
                    kind: 'negotiated',
                    methods: expect.not.arrayContaining(['readResource']),
                }),
            }), 'https://preview.happier.test');
            incumbentSource?.postMessage.mockClear();

            await screen.update(renderPane(['context', 'readResource']));

            // A capability expansion is transport negotiation, not a physical
            // iframe lifetime: guest state and its post-ready bootstrap remain.
            expect(iframeSources).toHaveLength(1);
            await act(async () => {
                (globalThis as any).window.dispatchEvent(guestEnvelope(3, {
                    wireVersion: 1,
                    kind: 'negotiate',
                    identity: readFrameWireIdentity(screen),
                    apiRange: '^1.0.0',
                }));
            });
            expect(incumbentSource?.postMessage).toHaveBeenCalledWith(expect.objectContaining({
                kind: 'result',
                payload: expect.objectContaining({
                    kind: 'negotiated',
                    methods: expect.arrayContaining(['readResource']),
                }),
            }), 'https://preview.happier.test');
        } finally {
            (globalThis as any).window = previousWindow;
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
        }
    });
    it('lends the incumbent Composer publication sink only for the mounted bridge lifetime', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const setComposerSubscriptionPublisher = vi.fn();
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        Object.defineProperty(globalThis, 'location', {
            configurable: true,
            value: { origin: 'https://host.happier.test' },
        });
        const identity = {
            pluginId: 'acme.preview',
            pluginVersion: '1.2.3',
            viewId: 'preview-pane',
            generation: '1',
            sessionId: 'session-1',
        } as const;
        const paneProps = {
            contributionId: 'hostedWeb:acme.preview:preview-web',
            surfaceContext: sessionSurfaceContext,
            pluginUiProjection: {
                ...projection,
                hostedWebById: {
                    ...projection.hostedWebById,
                    'hostedWeb:acme.preview:preview-web': {
                        ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                        bridge: { allowedMessages: ['hostApi'] },
                    },
                },
            },
            endpointUrl: 'https://preview.happier.test/plugin/acme/',
            platform: 'web' as const,
            hostApi: { platform: 'web' as const, channel: 'internal' as const, handleRequest: async () => null },
            canonicalHostApi: {
                authorPlugin: { id: identity.pluginId, version: identity.pluginVersion },
                mount: canonicalMount,
                methods: ['watchComposer'] as const,
                target: { kind: 'session' as const, sessionId: 'session-1' },
                accountEncryptionMode: 'e2ee' as const,
                translations: { 'preview.title': 'Preview' },
                targetedContributions: canonicalTargetedContributions,
            },
            setComposerSubscriptionPublisher,
        };

        try {
            const screen = await renderScreen(
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled {...paneProps} />,
                {
                    createNodeMock: (element) => (
                        (element as { type?: string }).type === 'iframe'
                            ? { contentWindow: { postMessage: vi.fn() } as unknown as WindowProxy }
                            : null
                    ),
                },
            );

            expect(setComposerSubscriptionPublisher).toHaveBeenLastCalledWith(expect.any(Function));

            await screen.unmount();

            expect(setComposerSubscriptionPublisher).toHaveBeenLastCalledWith(undefined);
        } finally {
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
        }
    });
    it('keeps the loaded plugin frame pending beyond the former cutoff and bootstraps late readiness', async () => {
        vi.useFakeTimers();
        onTestFinished(() => { vi.useRealTimers(); });
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const listeners = new Set<(event: MessageEvent) => void>();
        const iframeSource = { postMessage: vi.fn(), document: new EventTarget() } as unknown as WindowProxy;
        const previousWindow = (globalThis as any).window;
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        (globalThis as any).window = {
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.add(listener);
            },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.delete(listener);
            },
            dispatchEvent: (event: MessageEvent) => {
                for (const listener of [...listeners]) listener(event);
            },
        };
        Object.defineProperty(globalThis, 'location', {
            configurable: true,
            value: { origin: 'https://host.happier.test' },
        });
        const bridgeProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    bridge: { allowedMessages: ['hostApi'] },
                },
            },
        };
        const identity = {
            pluginId: 'acme.preview',
            pluginVersion: '1.2.3',
            viewId: 'preview-pane',
            generation: '1',
            sessionId: 'session-1',
        } as const;

        try {
            const screen = await renderScreen(
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={sessionSurfaceContext}
                    pluginUiProjection={bridgeProjection}
                    endpointUrl="https://preview.happier.test/plugin/acme/"
                    platform="web"
                    hostApi={{ platform: 'web', channel: 'internal', handleRequest: async () => null }}
                    canonicalHostApi={{
                        authorPlugin: { id: identity.pluginId, version: identity.pluginVersion },
                        mount: canonicalMount,
                        methods: ['context'],
                        target: { kind: 'session', sessionId: 'session-1' },
                        accountEncryptionMode: 'e2ee',
                        translations: { 'preview.title': 'Preview' },
                        targetedContributions: canonicalTargetedContributions,
                    }}
                />,
                {
                    createNodeMock: (element) => (
                        (element as { type?: string }).type === 'iframe'
                            ? { contentWindow: iframeSource }
                            : null
                    ),
                },
            );
            expect(iframeSource.postMessage).not.toHaveBeenCalled();
            expect(new URL(String(findHostedWebIframe(screen).props.src)).searchParams.get('happierSessionId')).toBeNull();

            const frameIdentity = readFrameWireIdentity(screen);
            await act(async () => { findHostedWebIframe(screen).props.onLoad?.(); });
            await act(async () => { await vi.advanceTimersByTimeAsync(30_001); });
            expect(readFrameWireIdentity(screen)).toEqual(frameIdentity);
            expect(iframeSource.postMessage).not.toHaveBeenCalled();

            await act(async () => {
                (globalThis as any).window.dispatchEvent({
                    origin: 'https://preview.happier.test',
                    source: iframeSource,
                    data: {
                        version: 1,
                        identity: readFrameWireIdentity(screen),
                        sequence: 1,
                        kind: 'ready',
                        payload: { ready: true },
                    },
                } as MessageEvent);
            });

            expect(iframeSource.postMessage).toHaveBeenCalledWith(expect.objectContaining({
                direction: 'hostToFrame',
                kind: 'bootstrap',
                identity: readFrameWireIdentity(screen),
                payload: expect.objectContaining({ identity: readFrameWireIdentity(screen), authorPlugin: { id: identity.pluginId, version: identity.pluginVersion } }),
            }), 'https://preview.happier.test');
        } finally {
            (globalThis as any).window = previousWindow;
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
        }
    });

    it('bootstraps the selected B generated V2 Artifact frame from its nonce-bound sessionless ready message', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const { HostedFrameHost } = await import('@/components/ui/surfaces/framed/HostedFrameHost');
        const scope = { serverId: 'v2-posted-gif-home', accountId: 'v2-posted-gif-reader' };
        const accountLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const postedGifMediaRevision = Object.freeze({});
        const hostUrl = new URL('https://host.happier.test/');
        const listeners = new Set<(event: MessageEvent) => void>();
        const iframeSource = { postMessage: vi.fn() } as unknown as WindowProxy;
        const previousWindow = (globalThis as any).window;
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        (globalThis as any).window = {
            location: hostUrl,
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.add(listener);
            },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.delete(listener);
            },
            dispatchEvent: (event: MessageEvent) => {
                for (const listener of [...listeners]) listener(event);
            },
        };
        Object.defineProperty(globalThis, 'location', {
            configurable: true,
            value: hostUrl,
        });
        const bridgeProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.review:detail': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    id: 'hostedWeb:acme.review:detail',
                    pluginId: 'acme.review',
                    contributionId: 'detail',
                    generatedV2: true,
                    bridge: { allowedMessages: ['hostApi'] },
                    service: { kind: 'staticAssets', assetRootId: 'hosted-web/preview-web' },
                    runtime: {
                        state: 'fallback',
                        diagnostics: ['hosted_web_frame_adapter_unavailable'],
                        decision: {
                            state: 'fallback',
                            reason: 'hosted_web_frame_adapter_unavailable',
                            diagnostics: ['hosted_web_frame_adapter_unavailable'],
                        },
                    },
                },
            },
        };
        const identity = {
            pluginId: 'acme.review',
            pluginVersion: '1.2.3',
            viewId: 'detail',
            generation: '1',
            sessionId: 'session-1',
        } as const;

        try {
            const screen = await renderScreen(
                <PluginHostedWebPane mountLifetime={mountLifetime} accountLifetime={accountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.review:detail"
                    surfaceContext={{
                        ...sessionSurfaceContext,
                        pluginId: 'acme.review',
                        contributionId: 'detail',
                        surfaceId: 'targeted:review-hosted-42',
                    }}
                    pluginUiProjection={bridgeProjection}
                    browserArtifactAdoption={{
                        kind: 'hostedWebBrowser',
                        handle: {
                            bundle: artifactHtmlBundleFromBodyV1('<p>Checkout Studio</p>'),
                            deferredResources: {},
                            readResource: async () => ({ kind: 'unavailable', code: 'artifact_file_not_declared' }),
                            isCurrent: () => true,
                            onRevoke: () => ({ dispose() {} }),
                        },
                        isCurrent: () => true,
                        dispose: () => {},
                        commit: () => true,
                        fail: () => {},
                    }}
                    platform="web"
                    hostApi={{ platform: 'web', channel: 'internal', handleRequest: async (_request, options) =>
                        options?.actionFile ? await options.actionFile.text() : null }}
                    canonicalHostApi={{
                        authorPlugin: { id: identity.pluginId, version: identity.pluginVersion },
                        mount: canonicalMount,
                        methods: ['context', 'executeAction'],
                        target: { kind: 'browser', targetId: 'browser-targeted-hosted-77' },
                        accountEncryptionMode: 'plain',
                        translations: {},
                        ...{ postedGifMediaRevision },
                        targetedContributions: {
                            target: {
                                pluginId: 'acme.browser',
                                occurrenceId: 'browser-targeted-hosted-occurrence-77',
                                sourceCustody: {
                                    kind: 'managed',
                                    immutableGenerationId: 'browser-targeted-hosted-generation-77',
                                    installSource: 'archive',
                                },
                            },
                            points: [],
                        },
                    }}
                />,
                {
                    createNodeMock: (element) => (
                        (element as { type?: string }).type === 'iframe'
                            ? { contentWindow: iframeSource }
                            : null
                    ),
                },
            );
            expect(screen.findByTestId('plugin-hosted-web-unavailable')).toBeNull();
            const iframe = await vi.waitFor(async () => {
                await act(async () => {});
                return findHostedWebIframe(screen);
            });
            expect(new URL(String(iframe.props.src)).searchParams.get('happierSessionId')).toBeNull();

            // The real opaque guest bootstrap: an opaque document has no
            // addressable origin, so it creates a MessageChannel, keeps one
            // port and TRANSFERS the other with its `ready` envelope. Every
            // host reply and push then rides that document-bound port; the
            // window `message` payload transport this test used to fabricate
            // does not exist on this path.
            const documentChannel = createTestMessageChannel();
            const incumbentIdentity = screen.root.findByType(HostedFrameHost).props.bootstrapConfig!.identity;
            await act(async () => {
                (globalThis as any).window.dispatchEvent({
                    origin: 'null',
                    source: iframeSource,
                    ports: [documentChannel.port1],
                    data: {
                        version: 1,
                        identity: incumbentIdentity,
                        sequence: 1,
                        kind: 'ready',
                        payload: { ready: true },
                    },
                } as unknown as MessageEvent);
                await Promise.resolve();
            });

            expect(documentChannel.port1PostMessage).toHaveBeenCalledWith(expect.objectContaining({
                direction: 'hostToFrame',
                kind: 'bootstrap',
                identity: incumbentIdentity,
                payload: expect.objectContaining({ identity: incumbentIdentity, authorPlugin: { id: identity.pluginId, version: identity.pluginVersion } }),
            }));
            expect(documentChannel.port1PostMessage).toHaveBeenCalledWith(expect.objectContaining({
                kind: 'ack',
                payload: expect.objectContaining({ capabilities: expect.objectContaining({ actionFileUploads: true }) }),
            }));
            // An opaque frame is never addressed by a window post: doing so
            // would broadcast host facts to whatever document now occupies it.
            expect(iframeSource.postMessage).not.toHaveBeenCalled();

            // A second `ready` without a transferred port cannot rebind the
            // channel, and the incumbent port keeps serving the bound document.
            documentChannel.port1PostMessage.mockClear();
            await act(async () => {
                (globalThis as any).window.dispatchEvent({
                    origin: 'null',
                    source: iframeSource,
                    data: {
                        version: 1,
                        identity: incumbentIdentity,
                        sequence: 2,
                        kind: 'ready',
                        payload: { ready: true },
                    },
                } as MessageEvent);
                documentChannel.port2.postMessage({
                    version: 1,
                    identity: incumbentIdentity,
                    sequence: 3,
                    kind: 'ready',
                    payload: { ready: true },
                });
                await Promise.resolve();
            });
            expect(iframeSource.postMessage).not.toHaveBeenCalled();
            // The bound port stays the one reply channel, and a repeated ready
            // is answered as a duplicate rather than re-bootstrapping the mount.
            expect(documentChannel.port1PostMessage).toHaveBeenCalledWith(expect.objectContaining({
                identity: incumbentIdentity,
                kind: 'ack',
                payload: expect.objectContaining({ readyState: 'duplicate' }),
            }));

            const send = async (sequence: number, payload: unknown, file?: Blob) => {
                await act(async () => documentChannel.port2.postMessage({
                    version: 1, identity: incumbentIdentity, sequence, kind: 'hostApi', payload,
                    ...(file ? { file } : {}),
                }));
            };
            await send(4, { wireVersion: 1, kind: 'negotiate', identity: incumbentIdentity, apiRange: '^1.0.0' });
            await send(5, {
                wireVersion: 1, kind: 'request', identity: incumbentIdentity,
                method: 'executeAction', requestId: 'import-local-file', payload: { action: 'example' },
            }, new Blob(['checkout-image']));
            await vi.waitFor(() => expect(documentChannel.port1PostMessage).toHaveBeenCalledWith(expect.objectContaining({
                kind: 'result', payload: expect.objectContaining({
                    kind: 'result', requestId: 'import-local-file', result: 'checkout-image',
                }),
            })));
            await send(6, {
                wireVersion: 1, kind: 'subscribe', identity: incumbentIdentity,
                requestId: 'watch-posted-gifs', subscriptionId: 'posted-gif-context', method: 'watchContext',
            });
            const contextEvents = () => documentChannel.port1PostMessage.mock.calls.flatMap(([message]) => {
                const parsed = PluginHostedWebBridgeHostApiMessageEnvelopeV1Schema.safeParse(message);
                if (!parsed.success) return [];
                const payload = parsed.data.payload;
                if (payload.kind !== 'subscription' || payload.subscriptionId !== 'posted-gif-context') return [];
                return [PluginUiHostApiRenderContextSnapshotV1Schema.parse(payload.event).surface];
            });
            const before = contextEvents();
            await act(async () => {
                saveAccountSettings({ ...scope, serverId: 'other-v2-home' },
                    { ...settingsDefaults, askBeforeLoadingExternalGifs: true }, 2);
            });
            expect(contextEvents()).toHaveLength(before.length);
            await act(async () => {
                saveAccountSettings(scope, { ...settingsDefaults, askBeforeLoadingExternalGifs: true }, 1);
            });
            expect(contextEvents(), 'accepting Ask preserves the pending GIF consent requirement').toHaveLength(before.length);
            await act(async () => {
                saveAccountSettings(scope, { ...settingsDefaults, askBeforeLoadingExternalGifs: false }, 2);
            });
            const changed = contextEvents();
            expect(changed, 'the admitted Home privacy write updates the existing guest port').toHaveLength(before.length + 1);
            expect(changed.at(-1)?.postedGifRevision).toEqual(expect.any(Number));
            expect(changed.at(-1)?.postedGifRevision).not.toBe(before.at(-1)?.postedGifRevision);
            expect(screen.root.findByType(HostedFrameHost).props.bootstrapConfig!.identity).toEqual(incumbentIdentity);
        } finally {
            (globalThis as any).window = previousWindow;
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
        }
    });

    it('retires an opaque Artifact resource bridge before a replacement document can receive host traffic', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const listeners = new Set<(event: MessageEvent) => void>();
        const iframeSource = { postMessage: vi.fn(), document: new EventTarget() } as unknown as WindowProxy;
        const handleRequest = vi.fn(async (..._request: unknown[]) => null);
        const previousWindow = (globalThis as any).window;
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        (globalThis as any).window = {
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.add(listener);
            },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.delete(listener);
            },
            dispatchEvent: (event: MessageEvent) => {
                for (const listener of [...listeners]) listener(event);
            },
        };
        Object.defineProperty(globalThis, 'location', {
            configurable: true,
            value: { origin: 'https://host.happier.test' },
        });
        const bridgeProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    bridge: { allowedMessages: ['hostApi'] },
                    service: { kind: 'staticAssets', assetRootId: 'hosted-web/preview-web' },
                    runtime: {
                        state: 'fallback',
                        diagnostics: ['hosted_web_frame_adapter_unavailable'],
                        decision: {
                            state: 'fallback',
                            reason: 'hosted_web_frame_adapter_unavailable',
                            diagnostics: ['hosted_web_frame_adapter_unavailable'],
                        },
                    },
                },
            },
        };
        const identity = {
            pluginId: 'acme.preview',
            pluginVersion: '1.2.3',
            viewId: 'preview-pane',
            generation: '1',
            sessionId: 'session-1',
        } as const;

        try {
            const screen = await renderScreen(
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={sessionSurfaceContext}
                    pluginUiProjection={bridgeProjection}
                    endpointUrl="https://artifacts.happier.test/v1/plugins/availability/ui-artifacts/browser/capability/"
                    opaqueArtifactFrame
                    platform="web"
                    hostApi={{ platform: 'web', channel: 'internal', handleRequest }}
                    canonicalHostApi={{
                        authorPlugin: { id: identity.pluginId, version: identity.pluginVersion },
                        mount: canonicalMount,
                        methods: ['watchResource'],
                        target: { kind: 'session', sessionId: 'session-1' },
                        accountEncryptionMode: 'plain',
                        translations: { 'preview.title': 'Preview' },
                        targetedContributions: canonicalTargetedContributions,
                    }}
                />,
                {
                    createNodeMock: (element) => (
                        (element as { type?: string }).type === 'iframe'
                            ? { contentWindow: iframeSource }
                            : null
                    ),
                },
            );
            const initialFrame = findHostedWebIframe(screen);
            const incumbentIdentity = readFrameWireIdentity(screen);

            // Real opaque handshake: the SDK in the sandboxed page transfers one document-bound
            // port with `ready`, and every later request rides that port. Only the browser is simulated.
            const documentChannel = createTestMessageChannel();
            const hostWindow = (globalThis as any).window;
            const sdk = await import('../../../../../../packages/plugin-sdk/src/ui/hostedWebClientBootstrapCore');
            const guestRealm: import('../../../../../../packages/plugin-sdk/src/ui/hostedWebClientBootstrapCore').HostedWebPluginUiClientRealm = {
                location: { href: String(initialFrame.props.src) },
                origin: 'null',
                MessageChannel: class {
                    readonly port1 = documentChannel.port2 as InstanceType<NonNullable<typeof guestRealm.MessageChannel>>['port1'];
                    readonly port2 = documentChannel.port1 as InstanceType<NonNullable<typeof guestRealm.MessageChannel>>['port2'];
                },
                parent: { postMessage(data, _targetOrigin, transfer) {
                    hostWindow.dispatchEvent({ origin: 'null', source: iframeSource, ports: transfer ?? [], data });
                } },
                addEventListener() {}, removeEventListener() {},
            };
            await act(async () => {
                expect(sdk.installHostedWebPluginUiHostApiClientBootstrap(guestRealm)).toBe(true);
                await Promise.resolve();
            });
            expect(documentChannel.port1PostMessage).toHaveBeenCalledWith(expect.objectContaining({
                direction: 'hostToFrame',
                kind: 'bootstrap',
                identity: incumbentIdentity,
            }));
            await expect(sdk.awaitHostedWebPluginUiHostApiClientBootstrap(guestRealm)).resolves.toMatchObject({ identity: incumbentIdentity });

            await act(async () => {
                documentChannel.port2.postMessage({
                    version: 1,
                    identity: incumbentIdentity,
                    sequence: 2,
                    kind: 'hostApi',
                    payload: {
                        wireVersion: 1,
                        kind: 'subscribe',
                        identity: incumbentIdentity,
                        requestId: 'watch-resource-request',
                        subscriptionId: 'watch-resource-subscription',
                        method: 'watchResource',
                        payload: { resource: { kind: 'session' } },
                    },
                });
                await Promise.resolve();
            });
            await vi.waitFor(() => expect(handleRequest.mock.calls.map(([request]) => request)).toContainEqual(expect.objectContaining({
                method: 'watchResource',
            })));
            documentChannel.port1PostMessage.mockClear();
            (iframeSource.postMessage as ReturnType<typeof vi.fn>).mockClear();

            await act(async () => {
                initialFrame.props.onLoad?.();
                await Promise.resolve();
            });
            await act(async () => {
                initialFrame.props.onLoad?.();
                await Promise.resolve();
            });

            await vi.waitFor(() => expect(handleRequest.mock.calls.map(([request]) => request)).toContainEqual(expect.objectContaining({
                method: 'disposeHostResource',
                payload: { subscriptionId: 'watch-resource-subscription' },
            })));
            // The replacement document owns this frame now. The severed sink
            // means the retired guest's port carries no further host traffic,
            // and nothing is broadcast to the window either.
            expect(documentChannel.port1PostMessage).not.toHaveBeenCalled();
            expect(iframeSource.postMessage).not.toHaveBeenCalled();
            expect(screen.root.findAllByType('iframe')).toHaveLength(0);

            // A replacement can never reuse the retired channel: the frame is
            // revoked, so a fresh port from the replacement document is ignored
            // rather than silently rebinding the retired mount.
            const replacementChannel = createTestMessageChannel();
            await act(async () => {
                (globalThis as any).window.dispatchEvent({
                    origin: 'null',
                    source: iframeSource,
                    ports: [replacementChannel.port1],
                    data: {
                        version: 1,
                        identity: incumbentIdentity,
                        sequence: 3,
                        kind: 'ready',
                        payload: { ready: true },
                    },
                } as unknown as MessageEvent);
                await Promise.resolve();
            });
            expect(replacementChannel.port1PostMessage).not.toHaveBeenCalled();
        } finally {
            (globalThis as any).window = previousWindow;
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
        }
    });

    it.each([
        { label: 'the ordinary surface remains current until replacement', closeBeforeReplacement: false },
        { label: 'ordinary surface currentness has already closed', closeBeforeReplacement: true },
    ])('delivers canonical disconnect during teardown when $label', async ({ closeBeforeReplacement }) => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const listeners = new Set<(event: MessageEvent) => void>();
        const iframeSource = { postMessage: vi.fn(), document: new EventTarget() } as unknown as WindowProxy;
        const previousWindow = (globalThis as any).window;
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        let current = true;
        const isCurrent = () => current;
        (globalThis as any).window = {
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.add(listener);
            },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.delete(listener);
            },
            dispatchEvent: (event: MessageEvent) => {
                for (const listener of [...listeners]) listener(event);
            },
        };
        Object.defineProperty(globalThis, 'location', {
            configurable: true,
            value: { origin: 'https://host.happier.test' },
        });
        const bridgeProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    bridge: { allowedMessages: ['hostApi'] },
                },
            },
        };
        const identity = {
            pluginId: 'acme.preview',
            pluginVersion: '1.2.3',
            viewId: 'preview-pane',
            generation: '1',
            sessionId: 'session-1',
        } as const;
        const canonicalHostApi = {
            authorPlugin: { id: identity.pluginId, version: identity.pluginVersion },
            mount: canonicalMount,
            methods: ['context'] as const,
            target: { kind: 'session', sessionId: 'session-1' },
            accountEncryptionMode: 'e2ee' as const,
            translations: { 'preview.title': 'Preview' },
            targetedContributions: canonicalTargetedContributions,
        } as const;
        const element = (target: PluginSurfaceTarget) => (
            <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={sessionSurfaceContext}
                pluginUiProjection={bridgeProjection}
                endpointUrl="https://preview.happier.test/plugin/acme/"
                platform="web"
                hostApi={{ platform: 'web', channel: 'internal', handleRequest: async () => null }}
                isCurrent={isCurrent}
                canonicalHostApi={{ ...canonicalHostApi, target }}
            />
        );

        try {
            const screen = await renderScreen(element(canonicalHostApi.target), {
                createNodeMock: (node) => (
                    (node as { type?: string }).type === 'iframe'
                        ? { contentWindow: iframeSource }
                        : null
                ),
            });
            await act(async () => {
                (globalThis as any).window.dispatchEvent({
                    origin: 'https://preview.happier.test',
                    source: iframeSource,
                    data: {
                        version: 1,
                        identity: readFrameWireIdentity(screen),
                        sequence: 1,
                        kind: 'ready',
                        payload: { ready: true },
                    },
                } as MessageEvent);
            });
            (iframeSource.postMessage as ReturnType<typeof vi.fn>).mockClear();

            // A replacement retires the old exact frame lifetime. Ordinary
            // traffic is stale now, but this one terminal push is what lets the
            // guest abort its Data pager instead of retaining Account-A rows.
            if (closeBeforeReplacement) current = false;
            await screen.update(element({
                kind: 'browser',
                targetId: 'replacement-target',
                origin: 'https://replacement.example.test',
            }));

            expect(iframeSource.postMessage).toHaveBeenCalledWith(expect.objectContaining({
                direction: 'hostToFrame',
                kind: 'hostApi',
                payload: expect.objectContaining({
                    kind: 'disconnected',
                    reason: 'host_api_handler_disposed',
                }),
            }), 'https://preview.happier.test');
        } finally {
            (globalThis as any).window = previousWindow;
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
        }
    });

    it('rejects bridge traffic after the bound surface is no longer current without invoking the host', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const listeners = new Set<(event: MessageEvent) => void>();
        const iframeSource = { postMessage: vi.fn() } as unknown as WindowProxy;
        const handleRequest = vi.fn(async () => null);
        const previousWindow = (globalThis as any).window;
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        (globalThis as any).window = {
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.add(listener);
            },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.delete(listener);
            },
            dispatchEvent: (event: MessageEvent) => {
                for (const listener of [...listeners]) listener(event);
            },
        };
        Object.defineProperty(globalThis, 'location', {
            configurable: true,
            value: { origin: 'https://host.happier.test' },
        });
        const bridgeProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    bridge: { allowedMessages: ['hostApi'] },
                },
            },
        };
        const identity = {
            pluginId: 'acme.preview',
            pluginVersion: '1.2.3',
            viewId: 'preview-pane',
            generation: '1',
            sessionId: 'session-1',
        } as const;

        try {
            const screen = await renderScreen(
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={sessionSurfaceContext}
                    pluginUiProjection={bridgeProjection}
                    endpointUrl="https://preview.happier.test/plugin/acme/"
                    platform="web"
                    hostApi={{ platform: 'web', channel: 'internal', handleRequest }}
                    isCurrent={() => false}
                    canonicalHostApi={{
                        authorPlugin: { id: identity.pluginId, version: identity.pluginVersion },
                        mount: canonicalMount,
                        methods: ['executeAction'],
                        target: { kind: 'session', sessionId: 'session-1' },
                        accountEncryptionMode: 'e2ee',
                        translations: { 'preview.title': 'Preview' },
                        targetedContributions: canonicalTargetedContributions,
                    }}
                />,
                {
                    createNodeMock: (element) => (
                        (element as { type?: string }).type === 'iframe'
                            ? { contentWindow: iframeSource }
                            : null
                    ),
                },
            );

            await act(async () => {
                (globalThis as any).window.dispatchEvent({
                    origin: 'https://preview.happier.test',
                    source: iframeSource,
                    data: {
                        version: 1,
                        identity: readFrameWireIdentity(screen),
                        sequence: 1,
                        kind: 'hostApi',
                        payload: {
                            wireVersion: 1,
                            kind: 'request',
                            identity: readFrameWireIdentity(screen),
                            requestId: 'request-1',
                            method: 'executeAction',
                            payload: { action: 'open' },
                        },
                    },
                } as MessageEvent);
            });

            expect(handleRequest).not.toHaveBeenCalled();
            expect(iframeSource.postMessage).toHaveBeenCalledWith(expect.objectContaining({
                kind: 'error',
                payload: { code: 'stale_surface', diagnostics: [] },
            }), 'https://preview.happier.test');
        } finally {
            (globalThis as any).window = previousWindow;
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
        }
    });

    it('remounts a reopened bound instance with a freshly minted bridge nonce', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
        const randomUUID = vi.fn()
            .mockReturnValueOnce('instance-mount-instance-one')
            .mockReturnValueOnce('mount-instance-one')
            .mockReturnValueOnce('instance-mount-instance-two')
            .mockReturnValueOnce('mount-instance-two');
        const platformRandom = vi.spyOn(await import('@/platform/randomUUID'), 'randomUUID')
            .mockImplementation(randomUUID);
        onTestFinished(() => { platformRandom.mockRestore(); });

        try {
            const screen = await renderScreen(
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={surfaceContext}
                    pluginUiProjection={projection}
                    endpointUrl="https://preview.happier.test/plugin/acme/"
                    platform="web"
                    {...({ mountInstanceKey: 'mount-one' } as any)}
                />,
            );
            expect(new URL(String(findHostedWebIframe(screen).props.src)).searchParams.get('happierBridgeNonce')).toBe('mount-instance-one');

            await screen.update(
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={surfaceContext}
                    pluginUiProjection={projection}
                    endpointUrl="https://preview.happier.test/plugin/acme/"
                    platform="web"
                    {...({ mountInstanceKey: 'mount-two' } as any)}
                />,
            );
            expect(new URL(String(findHostedWebIframe(screen).props.src)).searchParams.get('happierBridgeNonce')).toBe('mount-instance-two');
        } finally {
            if (previousCrypto) Object.defineProperty(globalThis, 'crypto', previousCrypto);
            else Reflect.deleteProperty(globalThis, 'crypto');
        }
    });

    it('mints a new bridge nonce when the bound page location changes', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
        const randomUUID = vi.fn()
            .mockReturnValueOnce('instance-sub-path-one')
            .mockReturnValueOnce('sub-path-one')
            .mockReturnValueOnce('instance-sub-path-two')
            .mockReturnValueOnce('sub-path-two');
        const platformRandom = vi.spyOn(await import('@/platform/randomUUID'), 'randomUUID')
            .mockImplementation(randomUUID);
        onTestFinished(() => { platformRandom.mockRestore(); });

        try {
            const screen = await renderScreen(
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={surfaceContext}
                    pluginUiProjection={projection}
                    endpointUrl="https://preview.happier.test/plugin/acme/"
                    platform="web"
                    {...({ mountInstanceKey: 'mount-one', subPath: 'notes/one' } as any)}
                />,
            );
            expect(new URL(String(findHostedWebIframe(screen).props.src)).searchParams.get('happierBridgeNonce')).toBe('sub-path-one');

            // The same bound instance navigating to another plugin-local page is a
            // new guest document. A nonce minted for the previous page must not
            // stay valid for the frame that replaces it.
            await screen.update(
                <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                    contributionId="hostedWeb:acme.preview:preview-web"
                    surfaceContext={surfaceContext}
                    pluginUiProjection={projection}
                    endpointUrl="https://preview.happier.test/plugin/acme/"
                    platform="web"
                    {...({ mountInstanceKey: 'mount-one', subPath: 'notes/two' } as any)}
                />,
            );
            expect(new URL(String(findHostedWebIframe(screen).props.src)).searchParams.get('happierBridgeNonce')).toBe('sub-path-two');
        } finally {
            if (previousCrypto) Object.defineProperty(globalThis, 'crypto', previousCrypto);
            else Reflect.deleteProperty(globalThis, 'crypto');
        }
    });

    it('remounts a same-instance targeted hosted-web guest with a fresh nonce when launch input changes', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const listeners = new Set<(event: MessageEvent) => void>();
        const iframeSources = [
            { postMessage: vi.fn() },
            { postMessage: vi.fn() },
        ] as unknown as WindowProxy[];
        let iframeMounts = 0;
        const previousWindow = (globalThis as any).window;
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
        const randomUUID = vi.fn()
            .mockReturnValueOnce('instance-launch-frame-one')
            .mockReturnValueOnce('launch-frame-one')
            .mockReturnValueOnce('instance-launch-frame-two')
            .mockReturnValueOnce('launch-frame-two');
        (globalThis as any).window = {
            addEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.add(listener);
            },
            removeEventListener: (event: string, listener: (event: MessageEvent) => void) => {
                if (event === 'message') listeners.delete(listener);
            },
            dispatchEvent: (event: MessageEvent) => {
                for (const listener of [...listeners]) listener(event);
            },
        };
        Object.defineProperty(globalThis, 'location', {
            configurable: true,
            value: { origin: 'https://host.happier.test' },
        });
        const platformRandom = vi.spyOn(await import('@/platform/randomUUID'), 'randomUUID')
            .mockImplementation(randomUUID);
        onTestFinished(() => { platformRandom.mockRestore(); });
        const bridgeProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    bridge: { allowedMessages: ['hostApi'] },
                },
            },
        };
        const identity = {
            pluginId: 'acme.preview',
            pluginVersion: '1.2.3',
            viewId: 'preview-pane',
            generation: '1',
            sessionId: 'session-1',
        } as const;
        const canonicalHostApi = {
            authorPlugin: { id: identity.pluginId, version: identity.pluginVersion },
            mount: canonicalMount,
            methods: ['context'] as const,
            target: { kind: 'session', sessionId: 'session-1' } as const,
            accountEncryptionMode: 'e2ee' as const,
            translations: { 'preview.title': 'Preview' },
            targetedContributions: canonicalTargetedContributions,
        };
        const hostApi = { platform: 'web' as const, channel: 'internal' as const, handleRequest: vi.fn(async () => null) };
        const element = (launchInput: PluginUiLaunchInputV1) => (
            <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={sessionSurfaceContext}
                pluginUiProjection={bridgeProjection}
                endpointUrl="https://preview.happier.test/plugin/acme/"
                platform="web"
                hostApi={hostApi}
                canonicalHostApi={canonicalHostApi}
                launchInput={launchInput}
                launch={{ kind: 'explicit', input: launchInput }}
                mountInstanceKey="review-42"
            />
        );

        try {
            const screen = await renderScreen(element({ reviewId: 'review-42', stale: 'discard-me' }), {
                createNodeMock: (element) => (
                    (element as { type?: string }).type === 'iframe'
                        ? (() => {
                            const iframeSource = iframeSources[iframeMounts]!;
                            iframeMounts += 1;
                            return { contentWindow: iframeSource };
                        })()
                        : null
                ),
            });
            const firstIframeSource = iframeSources[0]!;
            expect(new URL(String(findHostedWebIframe(screen).props.src)).searchParams.get('happierBridgeNonce'))
                .toBe('launch-frame-one');
            await act(async () => {
                (globalThis as any).window.dispatchEvent({
                    origin: 'https://preview.happier.test',
                    source: firstIframeSource,
                    data: {
                        version: 1,
                        identity: readFrameWireIdentity(screen),
                        sequence: 1,
                        kind: 'ready',
                        payload: { ready: true },
                    },
                } as MessageEvent);
            });
            (firstIframeSource.postMessage as ReturnType<typeof vi.fn>).mockClear();

            // Launch input is bootstrap authority. Reopening the same logical
            // mount must give it a new guest realm rather than replacing a
            // live realm's bootstrap state in place.
            await screen.update(element({ filter: 'open' }));
            expect(iframeMounts).toBe(2);
            expect(new URL(String(findHostedWebIframe(screen).props.src)).searchParams.get('happierBridgeNonce'))
                .toBe('launch-frame-two');
            expect(firstIframeSource.postMessage).toHaveBeenCalledTimes(1);
            expect(firstIframeSource.postMessage).toHaveBeenCalledWith(expect.objectContaining({
                direction: 'hostToFrame',
                kind: 'hostApi',
                payload: expect.objectContaining({
                    kind: 'disconnected',
                    reason: 'host_api_handler_disposed',
                }),
            }), 'https://preview.happier.test');
            (firstIframeSource.postMessage as ReturnType<typeof vi.fn>).mockClear();

            const secondIframeSource = iframeSources[1]!;
            await act(async () => {
                (globalThis as any).window.dispatchEvent({
                    origin: 'https://preview.happier.test',
                    source: secondIframeSource,
                    data: {
                        version: 1,
                        identity: readFrameWireIdentity(screen),
                        sequence: 1,
                        kind: 'ready',
                        payload: { ready: true },
                    },
                } as MessageEvent);
            });
            await vi.waitFor(() => expect(secondIframeSource.postMessage).toHaveBeenCalledWith(expect.objectContaining({
                direction: 'hostToFrame',
                kind: 'bootstrap',
                identity: readFrameWireIdentity(screen),
                payload: expect.objectContaining({
                    identity: readFrameWireIdentity(screen),
                    launchInput: { filter: 'open' },
                    launch: { kind: 'explicit', input: { filter: 'open' } },
                }),
            }), 'https://preview.happier.test'));
            expect(firstIframeSource.postMessage).not.toHaveBeenCalled();
        } finally {
            (globalThis as any).window = previousWindow;
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
            if (previousCrypto) Object.defineProperty(globalThis, 'crypto', previousCrypto);
            else Reflect.deleteProperty(globalThis, 'crypto');
        }
    });

    it('never places subPath, launch input, or canonical runtime identity in the frame URL', async () => {
        const { PluginHostedWebPane } = await import('./PluginHostedWebPane');
        const bridgeProjection: PluginUiProjectionModel = {
            ...projection,
            hostedWebById: {
                ...projection.hostedWebById,
                'hostedWeb:acme.preview:preview-web': {
                    ...projection.hostedWebById['hostedWeb:acme.preview:preview-web'],
                    bridge: { allowedMessages: ['hostApi'] },
                },
            },
        };

        const screen = await renderScreen(
            <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={sessionSurfaceContext}
                pluginUiProjection={bridgeProjection}
                endpointUrl="https://preview.happier.test/plugin/acme/"
                platform="web"
                {...({ subPath: 'work/ideas.md', launchInput: { noteId: 'note-7' } } as any)}
            />,
        );

        const frame = findHostedWebIframe(screen);
        const url = new URL(String(frame?.props.src));
        expect(url.searchParams.has('happierSubPath')).toBe(false);
        expect(url.searchParams.has('happierLaunchInput')).toBe(false);
        expect(url.searchParams.has('happierPluginVersion')).toBe(false);
        expect(url.searchParams.has('happierViewId')).toBe(false);
        expect(url.searchParams.has('happierGeneration')).toBe(false);

        // Wrong-implementation control: absent launch facts are absent, not
        // empty strings or `null`, so the guest can still tell "no input" from
        // "input that happens to be null".
        const withoutLaunch = await renderScreen(
            <PluginHostedWebPane mountLifetime={mountLifetime} interactionEnabled
                contributionId="hostedWeb:acme.preview:preview-web"
                surfaceContext={sessionSurfaceContext}
                pluginUiProjection={bridgeProjection}
                endpointUrl="https://preview.happier.test/plugin/acme/"
                platform="web"
            />,
        );
        const plainUrl = new URL(String(findHostedWebIframe(withoutLaunch)?.props.src));
        expect(plainUrl.searchParams.has('happierSubPath')).toBe(false);
        expect(plainUrl.searchParams.has('happierLaunchInput')).toBe(false);
    });
});
