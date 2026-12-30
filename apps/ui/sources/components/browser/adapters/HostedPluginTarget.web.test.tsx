import type {
    PluginHostedWebBridgeEnvelopeV1} from '@happier-dev/protocol/plugins/ui/hostedWebBridge';
import type {
    PluginHostedWebSecurityPolicyV1,
} from '@happier-dev/protocol/plugins/contributions/ui/hostedWebSecurity';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { HostedPluginTarget } from './HostedPluginTarget.web';
import { WebIframeEngine } from '../frame/engines/WebIframeEngine';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

function createHostedPluginSecurityPolicy(
    overrides?: Partial<PluginHostedWebSecurityPolicyV1>,
): PluginHostedWebSecurityPolicyV1 {
    return {
        allowedNavigationOrigins: [],
        allowedCallbackOrigins: [],
        allowedConnectOrigins: [],
        csp: {
            connectSrc: 'selfOnly',
            allowDataUrls: false,
            allowBlobUrls: false,
            allowInlineStyles: false,
            allowEval: false,
        },
        sourceMaps: 'disabled',
        mixedContent: 'deny',
        ...overrides,
    };
}

describe('HostedPluginTarget web', () => {
    it.each([
        [undefined, 'allow-scripts'],
        [true, 'allow-scripts allow-downloads'],
    ] as const)('passes the bundle sandbox to the guest iframe engine (pluginAuthored=%s)', async (pluginAuthored, sandbox) => {
        const screen = await renderScreen(
            <HostedPluginTarget
                title="Inline plugin"
                bundle={artifactHtmlBundleFromBodyV1('<button>Export</button>')}
                pluginAuthored={pluginAuthored}
                testID="inline-plugin"
            />,
        );

        expect(screen.findByType(WebIframeEngine).props.sandbox).toBe(sandbox);
    });

    it('selects the generated profile from the host identity and never falls back without it', async () => {
        await import('@/components/plugins/hostedWeb/guestBootstrap.generated');
        const bundle = artifactHtmlBundleFromBodyV1('<p>Verified generated content</p>');
        const bootstrapConfig = {
            identity: { instanceId: 'generated-instance', mountNonce: 'generated-mount-nonce' },
            frameOrigin: 'null',
            hostOrigin: 'https://host.happier.test',
        };
        const render = (generatedArtifact: boolean, withIdentity = true) => (
            <HostedPluginTarget
                title="Generated plugin"
                bundle={bundle}
                generatedArtifact={generatedArtifact}
                {...(withIdentity ? { bootstrapConfig } : {})}
                testID="generated-plugin"
            />
        );
        const screen = await renderScreen(render(false));
        await vi.waitFor(() => expect(screen.findByType(WebIframeEngine).props.html).toContain("script-src 'unsafe-inline' data:"));

        await screen.update(render(true));
        await vi.waitFor(() => {
            const document = String(screen.findByType(WebIframeEngine).props.html);
            const policies = [...document.matchAll(/http-equiv="Content-Security-Policy" content="([^"]*)"/gu)].map(match => match[1]);
            expect(policies).toHaveLength(2);
            expect(policies[0]).toContain("script-src 'nonce-generated-mount-nonce'");
            expect(policies[0]).not.toMatch(/unsafe-inline|unsafe-eval/u);
            // Both policies must permit a request: the URL ceiling cannot
            // override the nonce policy's refusal of authored inline code.
            expect(policies[1]).toContain("script-src 'unsafe-inline' data:");
            expect(policies[1]).not.toMatch(/nonce-|https:|unsafe-eval/u);
        });
        expect(screen.findByType(WebIframeEngine).props.sandbox).toBe('allow-scripts');
        const document = screen.findByType(WebIframeEngine).props.html;
        await screen.update(render(true));
        expect(screen.findByType(WebIframeEngine).props.html).toBe(document);

        await screen.update(render(true, false));
        expect(screen.findAllByType(WebIframeEngine)).toHaveLength(0);
        expect(screen.findAllByType('iframe')).toHaveLength(0);
    });

    it('retains prepared document bytes across equivalent inputs and replaces real bootstrap, policy, and body changes', async () => {
        // Resolve the real lazy guest bootstrap before the render-readiness assertion;
        // source transformation belongs to the test setup, not a guest deadline.
        await import('@/components/plugins/hostedWeb/guestBootstrap.generated');
        const render = (nonce: string, origin: string, body: string) => (
            <HostedPluginTarget
                title="Inline plugin"
                bundle={artifactHtmlBundleFromBodyV1(body)}
                bootstrapConfig={{
                    identity: { instanceId: 'inline-instance', mountNonce: nonce },
                    frameOrigin: 'null',
                    hostOrigin: 'https://host.happier.test',
                }}
                networkOrigins={[origin]}
                testID="inline-plugin"
            />
        );
        const screen = await renderScreen(render('nonce-a', 'https://api.example.test', '<p>Original</p>'));
        await vi.waitFor(() => expect(screen.findAllByType('iframe')).toHaveLength(1));
        const iframe = screen.findByType(WebIframeEngine);
        const originalDocument = iframe.props.html;

        // Callers legitimately reconstruct immutable graphs during host renders.
        // Equal facts keep the same prepared source and transport container.
        await screen.update(render('nonce-a', 'https://api.example.test', '<p>Original</p>'));
        expect(Object.is(screen.findByType(WebIframeEngine), iframe)).toBe(true);
        expect(screen.findByType(WebIframeEngine).props.html).toBe(originalDocument);

        await screen.update(render('nonce-b', 'https://api.example.test', '<p>Original</p>'));
        await vi.waitFor(() => {
            const document = String(screen.findByType(WebIframeEngine).props.html);
            expect(document).toContain('nonce-b');
            expect(document).not.toContain('nonce-a');
        });

        await screen.update(render('nonce-b', 'https://other.example.test', '<p>Original</p>'));
        await vi.waitFor(() => {
            const document = String(screen.findByType(WebIframeEngine).props.html);
            expect(document).toContain('connect-src data: https://other.example.test');
            expect(document).not.toContain('https://api.example.test');
        });

        await screen.update(render('nonce-b', 'https://other.example.test', '<p>Replacement</p>'));
        await vi.waitFor(() => {
            const document = String(screen.findByType(WebIframeEngine).props.html);
            expect(document).toContain('nonce-b');
            expect(document).not.toContain('nonce-a');
            expect(document).toContain('connect-src data: https://other.example.test');
            expect(document).not.toContain('https://api.example.test');
            expect(document).toContain('<p>Replacement</p>');
            expect(document).not.toContain('<p>Original</p>');
        });
    });

    it('keeps authored content out of the trusted navigation shell', async () => {
        const screen = await renderScreen(
            <HostedPluginTarget
                title="Inline plugin"
                bundle={artifactHtmlBundleFromBodyV1('<!doctype html><button>Inline</button>')}
                testID="inline-plugin"
            />,
        );

        // The guest loads through the sandbox wrapper page; authored HTML reaches it by message, never in the frame source.
        const iframe = screen.findByType('iframe');
        expect(iframe.props.srcDoc).toBeUndefined();
        expect(String(iframe.props.src)).not.toContain('Inline');
        expect(String(screen.findByType(WebIframeEngine).props.html)).toContain('<button>Inline</button>');
        expect(screen.findByType(WebIframeEngine).props.sandbox).toBe('allow-scripts');
    });

    it('renders through the shared iframe engine with hosted-plugin sandbox policy', async () => {
        const screen = await renderScreen(
            <HostedPluginTarget
                title="Hosted plugin"
                url="https://preview.example.test/plugin"
                sandbox={{
                    scripts: true,
                    sameOrigin: false,
                    popups: false,
                    topNavigation: false,
                    mixedContent: false,
                }}
                testID="hosted-plugin"
            />,
        );

        const iframe = screen.findByType('iframe');
        expect(iframe.props.src).toBe('https://preview.example.test/plugin');
        // EU-8: `allow-same-origin` is the transport's requirement, not an
        // author capability — without it the guest's origin is opaque and the
        // bridge cannot validate or address a single message.
        expect(iframe.props.sandbox).toBe('allow-scripts allow-same-origin');
    });

    it('sets a frame-level CSP on the host-rendered plugin iframe (defense-in-depth)', async () => {
        const screen = await renderScreen(
            <HostedPluginTarget
                title="Hosted plugin"
                url="https://preview.example.test/plugin"
                sandbox={{
                    scripts: true,
                    sameOrigin: false,
                    popups: false,
                    topNavigation: false,
                    mixedContent: false,
                }}
                security={createHostedPluginSecurityPolicy()}
                testID="hosted-plugin"
            />,
        );

        const iframe = screen.findByType('iframe');
        expect(typeof iframe.props.csp).toBe('string');
        expect(iframe.props.csp).not.toContain("default-src");
        expect(iframe.props.csp).not.toContain("script-src");
        // No readable host document origin in this environment, so the ancestor
        // fails closed rather than being widened.
        expect(iframe.props.csp).toContain("frame-ancestors 'none'");
    });

    it('uses the canonical route CSP only for opaque Artifact frames while generic URL frames retain host iframe CSP', async () => {
        const genericScreen = await renderScreen(
            <HostedPluginTarget
                title="Hosted plugin"
                url="https://preview.example.test/plugin"
                security={createHostedPluginSecurityPolicy()}
                testID="generic-hosted-plugin"
            />,
        );
        expect(typeof genericScreen.findByType('iframe').props.csp).toBe('string');

        const artifactScreen = await renderScreen(
            <HostedPluginTarget
                title="Hosted artifact"
                url="https://host.happier.test/__happier/hosted-artifacts/token/index.html"
                security={createHostedPluginSecurityPolicy()}
                testID="opaque-hosted-artifact"
                opaqueArtifactFrame
            />,
        );
        expect(artifactScreen.findByType('iframe').props.csp).toBeUndefined();
    });

    it('names THIS document as the frame ancestor when its origin is readable (EU-8)', async () => {
        // The unconditional `'none'` this replaces made the frame-level policy
        // contradict the served response header and refuse the very frame
        // Happier renders. The ancestor is the embedding document, never the
        // author's declared origins.
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        Object.defineProperty(globalThis, 'location', {
            configurable: true,
            value: { origin: 'https://host.happier.test' },
        });
        try {
            const screen = await renderScreen(
                <HostedPluginTarget
                    title="Hosted plugin"
                    url="https://preview.example.test/plugin"
                    sandbox={{
                        scripts: true,
                        sameOrigin: false,
                        popups: false,
                        topNavigation: false,
                        mixedContent: false,
                    }}
                    security={createHostedPluginSecurityPolicy({
                        allowedNavigationOrigins: ['https://author.example.test'],
                    })}
                    testID="hosted-plugin"
                />,
            );

            const iframe = screen.findByType('iframe');
            expect(iframe.props.csp).toContain('frame-ancestors https://host.happier.test');
            expect(iframe.props.csp).not.toContain('frame-ancestors https://author.example.test');
        } finally {
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
        }
    });

    it('fails closed for insecure non-loopback endpoints when mixed content is denied', async () => {
        const screen = await renderScreen(
            <HostedPluginTarget
                title="Hosted plugin"
                url="http://preview.example.test/plugin"
                sandbox={{
                    scripts: true,
                    sameOrigin: false,
                    popups: false,
                    topNavigation: false,
                    mixedContent: false,
                }}
                security={createHostedPluginSecurityPolicy({ mixedContent: 'deny' })}
                testID="hosted-plugin"
            />,
        );

        expect(screen.findByTestId('hosted-plugin-unavailable')).toBeTruthy();
        expect(screen.findAllByType('iframe')).toHaveLength(0);
    });

    it('keeps the addressable bridge origin and the plugin requested top navigation', async () => {
        const screen = await renderScreen(
            <HostedPluginTarget
                title="Hosted plugin"
                url="http://localhost:42135/plugin"
                sandbox={{
                    scripts: true,
                    sameOrigin: true,
                    popups: false,
                    topNavigation: true,
                    mixedContent: true,
                }}
                security={createHostedPluginSecurityPolicy({ mixedContent: 'devLoopbackOnly' })}
                testID="hosted-plugin"
            />,
        );

        const iframe = screen.findByType('iframe');
        expect(iframe.props.src).toBe('http://localhost:42135/plugin');
        expect(iframe.props.sandbox).toBe('allow-scripts allow-same-origin allow-top-navigation-by-user-activation');
        expect(iframe.props.sandbox).not.toContain('allow-popups');
        expect(iframe.props.referrerPolicy).toBe('no-referrer');
    });

    it('forwards only hosted-plugin bridge messages that match origin, nonce, and descriptor binding', async () => {
        const onMessage = vi.fn<(envelope: PluginHostedWebBridgeEnvelopeV1) => void>();
        const listeners = new Set<(event: MessageEvent) => void>();
        const iframeSource = { postMessage: vi.fn() } as unknown as WindowProxy;
        const otherSource = { postMessage: vi.fn() } as unknown as WindowProxy;
        const previousWindow = (globalThis as { window?: unknown }).window;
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

        try {
            await renderScreen(
                <HostedPluginTarget
                    title="Hosted plugin"
                    url="https://preview.example.test/plugin"
                    sandbox={{
                        scripts: true,
                        sameOrigin: false,
                        popups: false,
                        topNavigation: false,
                        mixedContent: false,
                    }}
                    testID="hosted-plugin"
                    bridge={{
                        expectedOrigin: 'https://preview.example.test',
                        identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
                        allowedMessageKinds: new Set(['ready']),
                        onMessage,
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
                (globalThis as { window: { dispatchEvent: (event: MessageEvent) => void } }).window.dispatchEvent({
                    origin: 'https://evil.example.test',
                    data: {
                        version: 1,
                        identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
                        sequence: 1,
                        kind: 'ready',
                        payload: { ready: true },
                    },
                    source: iframeSource,
                } as MessageEvent);
                (globalThis as { window: { dispatchEvent: (event: MessageEvent) => void } }).window.dispatchEvent({
                    origin: 'https://preview.example.test',
                    data: {
                        version: 1,
                        identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
                        sequence: 1,
                        kind: 'ready',
                        payload: { ready: true },
                    },
                    source: otherSource,
                } as MessageEvent);
                (globalThis as { window: { dispatchEvent: (event: MessageEvent) => void } }).window.dispatchEvent({
                    origin: 'https://preview.example.test',
                    data: {
                        version: 1,
                        identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
                        sequence: 1,
                        kind: 'ready',
                        payload: { ready: true },
                    },
                    source: iframeSource,
                } as MessageEvent);
            });

            expect(onMessage).toHaveBeenCalledTimes(1);
            expect(onMessage.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
                kind: 'ready',
                identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
            }));
        } finally {
            (globalThis as { window?: unknown }).window = previousWindow;
        }
    });

    it('does not grant a copied opaque Artifact URL bridge authority without the mounted contentWindow', async () => {
        const onMessage = vi.fn<(envelope: PluginHostedWebBridgeEnvelopeV1) => void>();
        const listeners = new Set<(event: MessageEvent) => void>();
        const mountedSource = { postMessage: vi.fn() } as unknown as WindowProxy;
        const copiedCapabilitySource = { postMessage: vi.fn() } as unknown as WindowProxy;
        const documentPort = {
            onmessage: null as ((event: Readonly<{ data: unknown }>) => void) | null,
            postMessage: vi.fn(),
            start: vi.fn(),
            close: vi.fn(),
        } as unknown as MessagePort;
        const previousWindow = (globalThis as { window?: unknown }).window;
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
        const ready = {
            version: 1,
            identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
            sequence: 1,
            kind: 'ready',
            payload: { ready: true },
        } as const;

        try {
            await renderScreen(
                <HostedPluginTarget
                    title="Hosted artifact"
                    url="https://artifacts.happier.test/v1/plugins/availability/ui-artifacts/browser/capability/"
                    security={createHostedPluginSecurityPolicy()}
                    testID="hosted-plugin"
                    opaqueArtifactFrame
                    bridge={{
                        expectedOrigin: 'https://artifacts.happier.test',
                        identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
                        allowedMessageKinds: new Set(['ready']),
                        onMessage,
                    }}
                />,
                {
                    createNodeMock: (element) => (
                        (element as { type?: string }).type === 'iframe'
                            ? { contentWindow: mountedSource }
                            : null
                    ),
                },
            );

            await act(async () => {
                const copiedCapabilityEvent = new MessageEvent('message', {
                    origin: 'null',
                    data: ready,
                });
                Object.defineProperty(copiedCapabilityEvent, 'source', {
                    value: copiedCapabilitySource,
                });
                (globalThis as { window: { dispatchEvent: (event: MessageEvent) => void } }).window.dispatchEvent(
                    copiedCapabilityEvent,
                );
                const mountedEvent = new MessageEvent('message', {
                    origin: 'null',
                    data: ready,
                });
                Object.defineProperties(mountedEvent, {
                    source: { value: mountedSource },
                    ports: { value: [documentPort] },
                });
                (globalThis as { window: { dispatchEvent: (event: MessageEvent) => void } }).window.dispatchEvent(
                    mountedEvent,
                );
            });

            expect(onMessage).toHaveBeenCalledTimes(1);
            expect(onMessage.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
                identity: { instanceId: 'instance-1', mountNonce: 'nonce-1' },
                kind: 'ready',
            }));
        } finally {
            (globalThis as { window?: unknown }).window = previousWindow;
        }
    });

    it('refuses runtime bytes on a document channel whose ready message was rejected', async () => {
        await import('@/components/plugins/hostedWeb/guestBootstrap.generated');
        const identity = { instanceId: 'selected-artifact', mountNonce: 'selected-nonce' };
        const readResource = vi.fn(async () => ({ kind: 'available' as const, bytes: new Uint8Array([0x42]) }));
        const onMessage = vi.fn();
        const screen = await renderScreen(
            <HostedPluginTarget
                title="Hosted artifact"
                bundle={artifactHtmlBundleFromBodyV1('<p>Selected artifact</p>')}
                generatedArtifact
                runtimeResources={{ deferredResources: { 'engine.wasm': 'application/wasm' }, readResource }}
                bootstrapConfig={{ identity, frameOrigin: 'null', hostOrigin: 'https://host.happier.test' }}
                bridge={{ expectedOrigin: 'null', identity, allowedMessageKinds: new Set(['ready']), onMessage }}
                testID="hosted-artifact"
            />,
        );
        await vi.waitFor(() => expect(screen.findAllByType(WebIframeEngine)).toHaveLength(1));
        const sendToHost = screen.findByType(WebIframeEngine).props.webMessageBridge.onMessage;
        const replyOnDocumentPort = vi.fn();
        await sendToHost(new MessageEvent('message', {
            origin: 'null',
            data: {
                version: 1, identity: { ...identity, mountNonce: 'other-nonce' },
                sequence: 1, kind: 'ready', payload: { ready: true },
            },
        }), { consumeTransientActivation: () => false });
        await sendToHost(new MessageEvent('message', {
            origin: 'null',
            data: { kind: 'artifact-html-resource-read-v1', id: 1, path: 'engine.wasm' },
        }), { consumeTransientActivation: () => false, viaDocumentPort: true, replyOnDocumentPort });

        expect(onMessage).not.toHaveBeenCalled();
        expect(readResource).not.toHaveBeenCalled();
        expect(replyOnDocumentPort).toHaveBeenCalledWith(
            { kind: 'artifact-html-resource-result-v1', id: 1, code: 'hosted_web_bootstrap_required' }, [],
        );
    });

    it('keeps an Artifact-backed frame opaque and unloads it after an unexpected self-navigation', async () => {
        const screen = await renderScreen(
            <HostedPluginTarget
                {...({
                    title: 'Hosted artifact',
                    url: 'https://host.happier.test/__happier/hosted-artifacts/token/index.html',
                    sandbox: {
                        scripts: true,
                        sameOrigin: true,
                        popups: false,
                        topNavigation: true,
                        mixedContent: false,
                    },
                    security: createHostedPluginSecurityPolicy({
                        allowedNavigationOrigins: ['https://docs.example.test'],
                    }),
                    testID: 'hosted-plugin',
                    opaqueArtifactFrame: true,
                } as React.ComponentProps<typeof HostedPluginTarget> & Readonly<{
                    opaqueArtifactFrame: true;
                }>)}
            />,
        );

        const initial = screen.findByType('iframe');
        expect(initial.props.sandbox).toBe('allow-scripts');

        await act(async () => {
            initial.props.onLoad?.();
            await Promise.resolve();
        });
        expect(screen.findAllByType('iframe')).toHaveLength(1);

        await act(async () => {
            screen.findByType('iframe').props.onLoad?.();
            await Promise.resolve();
        });
        expect(screen.findAllByType('iframe')).toHaveLength(0);
        expect(screen.findByTestId('hosted-plugin-unavailable')).toBeTruthy();
    });
});
