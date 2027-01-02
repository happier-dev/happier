import * as React from 'react';
import { ScrollView } from 'react-native';
import { prepareArtifactVisualSnapshotV1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import type { HostedInlineDocumentFrameUnavailableCode } from '@/components/plugins/hostedWeb/hostedInlineDocumentFrameTypes';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { ModalProvider } from '@/modal';

import { ArtifactBodyActionsProvider } from './artifactBodyActions';
import { ArtifactHtmlBody } from './ArtifactHtmlBody';

const device = vi.hoisted(() => ({ backHandlers: [] as Array<() => boolean>, webViews: [] as string[],
    refuse: null as ((code: HostedInlineDocumentFrameUnavailableCode) => void) | null }));
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' }, {
        BackHandler: {
            addEventListener: (_event: string, handler: () => boolean) => {
                device.backHandlers.push(handler);
                return { remove: () => { device.backHandlers = device.backHandlers.filter(other => other !== handler); } };
            },
        },
    });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
// The web view is the device's own; each one that is mounted loads the page again.
vi.mock('@/components/plugins/hostedWeb/PluginHostedWebFrame', () => ({
    PluginHostedWebFrame: function DeviceWebView(props: Readonly<{ testID: string; onNativeHostedHtmlUnavailable: (code: HostedInlineDocumentFrameUnavailableCode) => void }>) {
        device.refuse = props.onNativeHostedHtmlUnavailable;
        React.useEffect(() => { device.webViews.push(props.testID); }, []);
        return React.createElement('WebView', { testID: props.testID });
    },
}));

beforeEach(() => { device.backHandlers = []; device.webViews = []; device.refuse = null; });
afterEach(standardCleanup);

const preview = { bundle: artifactHtmlBundleFromBodyV1('<h1>Report</h1>') };
const readPreview = async () => preview;
let openFullScreen: (() => void) | null = null;

/** The reader's list scrolls, so a box inside it is only as tall as what it holds. */
function reader(name = 'Report', shown = true) {
    return <InjectedAuthProvider credentials={null}><ModalProvider>
        <PluginSurfaceFocusEligibilityProvider active={shown}>
            <ScrollView testID="reader-list">
                <ArtifactBodyActionsProvider value={actions => { openFullScreen = actions?.openFullScreen ?? null; }}>
                    <ArtifactHtmlBody artifactId="artifact-1" headerVersion={1} bodyVersion={1} body="<h1>Report</h1>" name={name}
                        preview={preview} readPreview={readPreview} />
                </ArtifactBodyActionsProvider>
            </ScrollView>
        </PluginSurfaceFocusEligibilityProvider>
    </ModalProvider></InjectedAuthProvider>;
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;
function around(screen: Screen, testID: string) {
    const found = [];
    for (let node = screen.findByTestId(testID)?.parent ?? null; node; node = node.parent) found.push(node);
    return found;
}

async function openPage() {
    const screen = await renderScreen(reader());
    await vi.waitFor(() => expect(openFullScreen).not.toBeNull());
    await act(async () => openFullScreen?.());
    const room = screen.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function'
        && node.parent !== null && hasAncestor(node, 'artifact:openedPage-screen'));
    await act(async () => room.forEach(node => node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 700 } } })));
    await vi.waitFor(() => expect(device.webViews).toContain('artifact:openedPage-frame'));
    return screen;
}
function hasAncestor(node: { parent: unknown }, testID: string): boolean {
    for (let at = node.parent as { parent: unknown; props: Record<string, unknown> } | null; at; at = at.parent as typeof at) {
        if (at.props.testID === testID) return true;
    }
    return false;
}

describe('a page opened full screen on a phone or tablet', () => {
    it('stands on the screen, not in the scrolling list that opened it', async () => {
        const screen = await openPage();
        expect(around(screen, 'artifact:htmlPreview').some(node => node.props.testID === 'reader-list')).toBe(true);
        expect(around(screen, 'artifact:openedPage-screen').some(node => node.props.testID === 'reader-list')).toBe(false);
    });

    it('keeps its loaded web view while the reader changes and hides with its page', async () => {
        const screen = await openPage();
        const hidden = () => around(screen, 'artifact:openedPage-screen').some(node => node.props.accessibilityElementsHidden === true);
        await screen.update(reader('Report, second draft'));
        expect(screen.findByTestId('artifact:openedPage-head.title')?.props.children).toBe('Report, second draft');
        expect(hidden()).toBe(false);
        await screen.update(reader('Report, second draft', false));
        expect(hidden()).toBe(true);
        await screen.update(reader('Report, second draft'));
        expect(hidden()).toBe(false);
        expect(device.webViews.filter(testID => testID === 'artifact:openedPage-frame')).toHaveLength(1);
    });

    it('goes back to the reader on Android Back', async () => {
        const screen = await openPage();
        await act(async () => { expect([...device.backHandlers].reverse().some(handler => handler())).toBe(true); });
        expect(screen.findByTestId('artifact:openedPage-screen')).toBeNull();
        expect(screen.findByTestId('artifact:htmlPreview')).not.toBeNull();
    });
});

describe('a page this phone or tablet could not show', () => {
    const refuse = async (code: HostedInlineDocumentFrameUnavailableCode, bundle = preview.bundle) => {
        const screen = await renderScreen(<ArtifactHtmlBody artifactId="artifact-1" headerVersion={1} bodyVersion={1} body="<h1>Report</h1>" name="Report"
            readPreview={async () => ({ bundle })} />);
        await vi.waitFor(() => expect(device.refuse).not.toBeNull());
        await act(async () => device.refuse?.(code));
        return screen;
    };

    it('asks for a newer Android System WebView instead of another try when the device has an old one', async () => {
        const screen = await refuse('hosted_web_profile_isolation_unavailable');
        expect(screen.findByTestId('artifact:htmlPreviewFailed')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Update Android System WebView');
        expect(screen.findByTestId('artifact:htmlPreviewRetry')).toBeNull();
    });

    it('offers another try when only this page did not load', async () => {
        const screen = await refuse('native_inline_document_load_failed');
        expect(screen.getTextContent()).not.toContain('Android System WebView');
        device.refuse = null;
        await screen.pressByTestIdAsync('artifact:htmlPreviewRetry');
        await vi.waitFor(() => expect(device.refuse).not.toBeNull());
    });

    it('still reads a page snapshot as words on a device with an old one', async () => {
        const screen = await refuse('hosted_web_profile_isolation_unavailable', prepareArtifactVisualSnapshotV1('<h1>Stock</h1><p>2 bags left</p>'));
        expect(screen.getTextContent()).toContain('2 bags left');
        expect(screen.findByTestId('artifact:htmlPreviewFailed')).toBeNull();
    });
});
