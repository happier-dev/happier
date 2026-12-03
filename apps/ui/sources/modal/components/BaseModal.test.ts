import React from 'react';
import { Animated, StyleSheet as ReactNativeStyleSheet } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { useModalPortalTarget } from '@/modal/portal/ModalPortalTarget';
import { renderScreen } from '@/dev/testkit';
import { installModalComponentCommonModuleMocks } from './modalComponentTestHelpers';

const reactActEnvironment = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
};

reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsModuleMock } = await import('@/dev/testkit/mocks/radixCjs');
    return createRadixCjsModuleMock();
});

vi.mock('react-native-keyboard-controller', () => ({
    KeyboardAvoidingView: (props: React.PropsWithChildren<Record<string, unknown>>) =>
        React.createElement('KeyboardAvoidingView', props, props.children),
}));

installModalComponentCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string) => key });
    },
});

await import('./BaseModal');

async function renderBaseModalScreen(
    BaseModal: React.ComponentType<any>,
    props: Record<string, unknown> = {},
    options?: Parameters<typeof renderScreen>[1],
) {
    return renderScreen(React.createElement(BaseModal, { visible: true, children: React.createElement('Child'), ...props }), options);
}

function flattenStyleProp(styleProp: unknown): Record<string, unknown> {
    const flattened = ReactNativeStyleSheet.flatten(styleProp as never);
    if (!flattened || typeof flattened !== 'object') return {};
    return flattened as Record<string, unknown>;
}

function findNodeWithStyle(
    screen: Awaited<ReturnType<typeof renderBaseModalScreen>>,
    predicate: (style: Record<string, unknown>) => boolean,
) {
    return screen.findAll((node) => predicate(flattenStyleProp((node.props as any)?.style)))?.[0];
}

describe('BaseModal (web)', () => {
    it('uses an auto-placement content container (centers when short; top when overflowing)', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal);

        expect(screen.findAllByType('KeyboardAvoidingView' as any)).toHaveLength(0);
        const container = findNodeWithStyle(screen, (style) => style.minHeight === '100%');
        const style = flattenStyleProp(container?.props?.style);
        expect(style.minHeight).toBe('100%');
        expect(style.justifyContent).toBe('center');
    });

    it('supports a top-aligned web placement mode for fullscreen-like screens nested in the modal shell', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal, { webPlacement: 'top' });

        expect(screen.findAllByType('KeyboardAvoidingView' as any)).toHaveLength(0);
        const container = findNodeWithStyle(screen, (style) => style.minHeight === '100%');
        const style = flattenStyleProp(container?.props?.style);
        expect(style.minHeight).toBe('100%');
        expect(style.justifyContent).toBe('flex-start');
        // A command surface starts about an eighth down the window (lab `.am-card.pal`), never above the gap.
        expect(style.paddingTop).toBe('max(48px, 12vh)');
        expect(style.paddingBottom).toBe(24 * 2);
        expect(style.boxSizing).toBe('border-box');

        // The content frame is the modal's motion frame (its children sit inside the card boundary).
        const { OverlayMotionFrame } = await import('@/components/ui/overlays/motion/overlayMotion');
        const contentStyle = flattenStyleProp(screen.root.findByType(OverlayMotionFrame).props.style);
        expect(contentStyle.flex).toBe(1);
        expect(contentStyle.alignItems).toBe('stretch');
    });

    it('steps a top-placed card opened over another one down, so the card beneath keeps its title in view (R6 D3, lab dt13)', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal, { webPlacement: 'top', topPlacementDepth: 1 });
        const container = findNodeWithStyle(screen, (style) => style.minHeight === '100%');
        expect(flattenStyleProp(container?.props?.style).paddingTop).toBe('calc(max(48px, 12vh) + 40px)');
    });

    // R3 D3: a flow that keeps its top edge on a computer (Deploy an app) is still a bottom sheet on a phone: a short
    // step (a hand-off) sits on the bottom edge like every other step, never hanging from the top over the tab bar.
    it('keeps a phone sheet on the bottom edge when the same flow asks for the top placement on wide screens', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal, { webPlacement: 'top', placement: 'bottom', topPlacementDepth: 1 });

        const container = findNodeWithStyle(screen, (style) => style.minHeight === '100%' && style.display === 'flex');
        expect(flattenStyleProp(container?.props?.style).justifyContent).toBe('flex-end');
        // Desktop stacking must not reserve space above a bottom sheet: it pushes a tall sheet below the viewport.
        expect(flattenStyleProp(container?.props?.style).paddingTop).toBe(0);
        const { OverlayMotionFrame } = await import('@/components/ui/overlays/motion/overlayMotion');
        const contentStyle = flattenStyleProp(screen.root.findByType(OverlayMotionFrame).props.style);
        expect(contentStyle.flex).not.toBe(1);
        expect(contentStyle.minHeight).not.toBe('100%');
    });

    it('renders a plain web dialog shell instead of react-native Modal', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal);

        const dialogShell = screen.findAll((node) => (node.props as any)?.role === 'dialog');
        expect(dialogShell).toHaveLength(1);
        expect((dialogShell[0]?.props as any)?.['aria-modal']).toBe('true');
        expect(screen.findAllByType('RNModal' as any).length).toBe(0);
        expect(screen.findAllByType('DialogRoot' as any).length).toBe(0);
    });

    it('wraps the dialog content in a DismissableLayer Branch (so underlying Vaul/Radix layers don’t dismiss)', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal);

        expect(screen.findAllByType('DismissableLayerBranch' as any).length).toBe(1);
    });

    it('marks the web portal host as a modal card boundary (so portaled popovers don’t trigger backdrop dismissal)', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal);

        const portalHosts = screen.findAll((node) => {
            const props = node.props as any;
            return props && typeof props === 'object' && 'data-happy-modal-portal-host' in props;
        });
        expect(portalHosts).toHaveLength(1);
        expect((portalHosts[0] as any).props['data-happy-modal-card-boundary']).toBeDefined();
    });

    it('uses the caller-provided accessible label for the web dialog shell', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal, {
            accessibilityLabel: 'Move session',
        });

        const dialogShell = screen.findAll((node) => (node.props as any)?.role === 'dialog')?.[0];
        expect((dialogShell?.props as any)?.['aria-label']).toBe('Move session');
    });

    it('renders a scrollable modal overlay container so the overlay owns overflow (no nested scroll hosts by default)', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal);

        const scrollViews = screen.findAllByType('ScrollView' as any);
        expect(scrollViews).toHaveLength(0);

        const dialogShell = screen.findAll((node) => (node.props as any)?.role === 'dialog')?.[0];
        expect((dialogShell?.props as any)?.style?.overflowY).toBe('auto');
    });

    it('disables overlay scrolling when the bounded modal body owns the sole scroll region', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal, { scrollHost: 'body' });

        const dialogShell = screen.findAll((node) => (node.props as any)?.role === 'dialog')?.[0];
        expect((dialogShell?.props as any)?.style?.overflowY).toBe('hidden');
    });

    it('omits the overlay when showBackdrop is false', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal, { showBackdrop: false });

        expect(screen.findAllByType('DialogOverlay' as any).length).toBe(0);
    });

    // Owner 2026-11-10 (follow 0.2): one scrim for popovers and sheets, a light frost under a very light dim.
    it('uses the light frost and very light dim of the popover scrim on web', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal);

        const overlay = screen.findAll((node) => {
            const style = flattenStyleProp((node.props as any)?.style);
            return style.backdropFilter === 'blur(min(var(--happier-glass-floating-blur, 3px), 3px))';
        })?.[0];
        const style = flattenStyleProp((overlay?.props as any)?.style);

        expect(style.WebkitBackdropFilter).toBe('blur(min(var(--happier-glass-floating-blur, 3px), 3px))');
        expect(style.backdropFilter).toBe('blur(min(var(--happier-glass-floating-blur, 3px), 3px))');
        expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0.08)');
        expect(style.opacity).toBeUndefined();
        expect(String(style.transition)).not.toContain('opacity');
    });

    it('keeps the web motion frame still so material content can animate independently', async () => {
        const { BaseModal } = await import('./BaseModal');
        // The frame type must come from the module graph BaseModal loaded under this file's web mocks; a
        // static import binds the overlay motion module before `installModalComponentCommonModuleMocks` runs.
        const { OverlayMotionFrame } = await import('@/components/ui/overlays/motion/overlayMotion');
        const screen = await renderBaseModalScreen(BaseModal, { showBackdrop: false });

        const dialogShell = screen.findAll((node) => (node.props as any)?.role === 'dialog')?.[0];
        expect(dialogShell).toBeTruthy();
        expect((dialogShell?.props as any)?.style?.transform).toBeUndefined();

        const contentFrame = screen.root.findByType(OverlayMotionFrame);
        const animatedFrame = contentFrame.findByType(Animated.View);
        const style = flattenStyleProp(animatedFrame.props.style);
        expect(style.transform).toBeUndefined();
        expect(style.opacity).toBeUndefined();
    });

    it('prevents outside dismissal when closeOnBackdrop is false', async () => {
        const { BaseModal } = await import('./BaseModal');
        const onClose = vi.fn();

        const screen = await renderBaseModalScreen(BaseModal, { closeOnBackdrop: false, onClose });

        const dialogShell = screen.findAll((node) => (node.props as any)?.role === 'dialog')?.[0];
        expect((dialogShell?.props as any)?.onClick).toBeTypeOf('function');

        (dialogShell?.props as any)?.onClick({
            target: { closest: () => null },
            currentTarget: {},
            preventDefault: vi.fn(),
            stopPropagation: vi.fn(),
        });
        expect(onClose).toHaveBeenCalledTimes(0);
    });

    it('dismisses when clicking outside the modal card boundary (backdrop click)', async () => {
        const { BaseModal } = await import('./BaseModal');

        const onClose = vi.fn();
        const screen = await renderBaseModalScreen(BaseModal, { onClose });

        const dialogShell = screen.findAll((node) => (node.props as any)?.role === 'dialog')?.[0];
        expect((dialogShell?.props as any)?.onClick).toBeTypeOf('function');

        const target = { closest: () => null };
        (dialogShell?.props as any)?.onClick({ target, currentTarget: {}, preventDefault: () => {}, stopPropagation: () => {} });

        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('does not dismiss when clicking inside the modal card boundary', async () => {
        const { BaseModal } = await import('./BaseModal');

        const onClose = vi.fn();
        const screen = await renderBaseModalScreen(BaseModal, { onClose });

        const dialogShell = screen.findAll((node) => (node.props as any)?.role === 'dialog')?.[0];
        expect((dialogShell?.props as any)?.onClick).toBeTypeOf('function');

        const currentTarget = {};
        const innerTarget = { closest: () => ({}) };
        (dialogShell?.props as any)?.onClick({ target: innerTarget, currentTarget, preventDefault: () => {}, stopPropagation: () => {} });
        expect(onClose).toHaveBeenCalledTimes(0);
    });

    it('does not rely on pointerEvents=\"box-none\" on the centering container on web', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal);

        expect(screen.findAllByType('KeyboardAvoidingView' as any)).toHaveLength(0);
        const container = findNodeWithStyle(screen, (style) => style.minHeight === '100%');
        expect(container?.props.pointerEvents).not.toBe('box-none');
    });

    it('does not render an extra DOM wrapper around modal children on web', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal);

        const child = screen.findByType('Child' as any);
        expect((child as any)?.parent?.type).not.toBe('div');
    });

    it('applies zIndexBase to the overlay and content so stacked modals layer correctly', async () => {
        const { BaseModal } = await import('./BaseModal');
        const screen = await renderBaseModalScreen(BaseModal, { zIndexBase: 1234 });

        const overlay = screen.findAllByType(Animated.View as any)?.[0];
        const dialogShell = screen.findAll((node) => (node.props as any)?.role === 'dialog')?.[0];

        expect(flattenStyleProp(overlay?.props?.style).zIndex).toBe(1234);
        expect((dialogShell?.props as any)?.style?.zIndex).toBe(1235);
    });

    it('provides a modal portal target to descendants (so popovers can portal inside the dialog subtree)', async () => {
        const { BaseModal } = await import('./BaseModal');

        const portalHostMock = { nodeType: 1 } as any;
        let observedTarget: any = undefined;

        function Probe() {
            observedTarget = useModalPortalTarget();
            return React.createElement('Probe');
        }

        await renderBaseModalScreen(
            BaseModal,
            { children: React.createElement(Probe) },
            {
                createNodeMock: (element: any) => {
                    if (element?.props?.['data-happy-modal-portal-host'] !== undefined) {
                        return portalHostMock;
                    }
                    return null;
                },
            },
        );

        expect(observedTarget).toBe(portalHostMock);
    });

    it('keeps the portal-host ref callback stable across rerenders (avoids ref/setState loops on web)', async () => {
        const { BaseModal } = await import('./BaseModal');

        const screen = await renderBaseModalScreen(BaseModal);

        const findPortalHost = () => screen.find((node) => {
            return node.type === 'div' && node.props?.['data-happy-modal-portal-host'] !== undefined;
        });

        const host = findPortalHost() as any;
        const initialRef = host?.props?.ref;
        expect(typeof initialRef).toBe('object');

        await screen.update(React.createElement(BaseModal, {
            visible: true,
            showBackdrop: false,
            children: React.createElement('Child'),
        }));

        const hostAfterUpdate = findPortalHost() as any;
        expect(hostAfterUpdate?.props?.ref).toBe(initialRef);
    });

    it('calls onClose when Escape is pressed on web', async () => {
        const { BaseModal } = await import('./BaseModal');
        const onClose = vi.fn();
        const originalDocument = (globalThis as any).document;
        const listeners = new Map<string, ((event: { key: string; preventDefault: () => void; stopPropagation: () => void }) => void)[]>();
        (globalThis as any).document = {
            body: { style: { pointerEvents: 'auto' } },
            activeElement: null,
            addEventListener: (type: string, callback: (event: { key: string; preventDefault: () => void; stopPropagation: () => void }) => void) => {
                listeners.set(type, [...(listeners.get(type) ?? []), callback]);
            },
            removeEventListener: vi.fn(),
        };

        try {
            await renderBaseModalScreen(BaseModal, { onClose });
            act(() => {
                for (const callback of listeners.get('keydown') ?? []) {
                    callback({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() });
                }
            });
        } finally {
            (globalThis as any).document = originalDocument;
        }

        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('does not dismiss on Escape while an IME composition is active', async () => {
        const { BaseModal } = await import('./BaseModal');
        const onClose = vi.fn();
        const originalDocument = (globalThis as any).document;
        const listeners = new Map<string, ((event: { key: string; isComposing?: boolean; preventDefault: () => void; stopPropagation: () => void }) => void)[]>();
        (globalThis as any).document = {
            body: { style: { pointerEvents: 'auto' } },
            activeElement: null,
            addEventListener: (type: string, callback: (event: { key: string; isComposing?: boolean; preventDefault: () => void; stopPropagation: () => void }) => void) => {
                listeners.set(type, [...(listeners.get(type) ?? []), callback]);
            },
            removeEventListener: vi.fn(),
        };

        try {
            await renderBaseModalScreen(BaseModal, { onClose });
            act(() => {
                for (const callback of listeners.get('keydown') ?? []) {
                    callback({ key: 'Escape', isComposing: true, preventDefault: vi.fn(), stopPropagation: vi.fn() });
                }
            });
        } finally {
            (globalThis as any).document = originalDocument;
        }

        expect(onClose).not.toHaveBeenCalled();
    });
});
