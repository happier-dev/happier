import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderScreen } from '@/dev/testkit';
import { motionTokens } from '@/components/ui/motion/motionTokens';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => key,
    });
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                Platform: {
                    OS: 'web',
                    select: (options: any) => options.web ?? options.default,
                },
                Alert: {
                    alert: vi.fn(),
                    prompt: vi.fn(),
                },
            }
    );
});

vi.mock('./components/WebAlertModal', () => ({
    WebAlertModal: (props: any) => React.createElement('WebAlertModal', props),
}));

vi.mock('./components/WebPromptModal', () => ({
    WebPromptModal: (props: any) => React.createElement('WebPromptModal', props),
}));

vi.mock('./components/CustomModal', () => {
    const React = require('react');
    return {
        CustomModal: ({ config, onClose, showBackdrop, visible, zIndexBase, onExited }: any) =>
            React.createElement(
                React.Fragment,
                null,
                React.createElement('Backdrop', { showBackdrop, visible, zIndexBase, onExited }),
                React.createElement(config.component, { ...(config.props ?? {}), onClose, visible }),
            ),
    };
});

function DummyModalA(_props: { onClose: () => void }) {
    return React.createElement('DummyModalA');
}

function DummyModalB(_props: { onClose: () => void }) {
    return React.createElement('DummyModalB');
}

function DummyModalC(_props: { onClose: () => void }) {
    return React.createElement('DummyModalC');
}

function DummyModalWithLabel(props: { onClose: () => void; label: string }) {
    return React.createElement('DummyModalWithLabel', { label: props.label });
}

async function renderProvider(modules: { ModalProvider: React.ComponentType<{ children: React.ReactNode }> }) {
    return renderScreen(React.createElement(modules.ModalProvider, { children: React.createElement('App') }));
}

function showCustomModal(Modal: { show: (config: { component: React.ComponentType<{ onClose: () => void }> }) => string }, component: React.ComponentType<{ onClose: () => void }>) {
    act(() => {
        Modal.show({ component });
    });
}

// Collect the provider graph before the first behavior-test deadline starts.
await import('./ModalProvider');

describe('ModalProvider', () => {
    beforeEach(() => {
        vi.useRealTimers();
    });

    afterEach(async () => {
        const { Modal } = await import('./ModalManager');
        Modal.setFunctions(() => 'noop', () => {}, () => {});
        vi.useRealTimers();
    });

    it('publishes keyboard-lift suppression while any modal is open', async () => {
        // The composer scaffolds outside a modal boundary read this to stop lifting with the
        // keyboard while a modal owns it. It has to be produced HERE — a consumer reading a field
        // the provider never writes is a branch that can only ever be false in production, no
        // matter what its own tests inject.
        const { ModalProvider, useOptionalModal } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const observed: Array<boolean | undefined> = [];
        function SuppressionProbe() {
            observed.push(useOptionalModal()?.isKeyboardLiftSuppressedByModal);
            return React.createElement('SuppressionProbe');
        }
        await renderScreen(React.createElement(ModalProvider, {
            children: React.createElement(SuppressionProbe),
        }));

        expect(observed.at(-1)).toBe(false);

        showCustomModal(Modal, DummyModalA);

        expect(observed.at(-1)).toBe(true);
    });

    // Owner 2026-11-11 (New bot 01): Bots → New bot hides the Bots sheet and focuses the docked draft at once. The
    // sheet stayed in the stack for its exit (seconds on a busy JS thread), so the composer took the keyboard
    // while still "suppressed" and sat behind it. A modal that is leaving no longer owns the keyboard.
    it('stops suppressing the keyboard lift as soon as the modal is hidden, while its exit still plays', async () => {
        vi.useFakeTimers();
        const { ModalProvider, useOptionalModal } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const observed: Array<boolean | undefined> = [];
        function SuppressionProbe() {
            observed.push(useOptionalModal()?.isKeyboardLiftSuppressedByModal);
            return React.createElement('SuppressionProbe');
        }
        await renderScreen(React.createElement(ModalProvider, {
            children: React.createElement(SuppressionProbe),
        }));
        let id = '';
        act(() => { id = Modal.show({ component: DummyModalA }); });
        expect(observed.at(-1)).toBe(true);

        act(() => { Modal.hide(id); });
        expect(observed.at(-1)).toBe(false);
    });

    it('keeps earlier custom modals mounted when stacking', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const screen = await renderProvider({ ModalProvider });
        showCustomModal(Modal, DummyModalA);
        showCustomModal(Modal, DummyModalB);

        expect(screen.findAllByType(DummyModalA).length).toBe(1);
        expect(screen.findAllByType(DummyModalB).length).toBe(1);
    });

    it('only enables the backdrop on the top-most modal', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const screen = await renderProvider({ ModalProvider });
        showCustomModal(Modal, DummyModalA);
        showCustomModal(Modal, DummyModalB);

        const backdrops = screen.findAllByType('Backdrop' as any);
        expect(backdrops.filter((b: any) => Boolean(b.props.showBackdrop)).length).toBe(1);
    });

    it('assigns a higher zIndexBase to the top-most modal so its backdrop layers above earlier modals', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const screen = await renderProvider({ ModalProvider });
        showCustomModal(Modal, DummyModalA);
        showCustomModal(Modal, DummyModalB);

        const backdrops = screen.findAllByType('Backdrop' as any);
        const top = backdrops.find((b: any) => Boolean(b.props.showBackdrop));
        const bottom = backdrops.find((b: any) => !Boolean(b.props.showBackdrop));

        expect(top).toBeDefined();
        expect(bottom).toBeDefined();
        expect(typeof top?.props.zIndexBase).toBe('number');
        expect(typeof bottom?.props.zIndexBase).toBe('number');
        expect(top?.props.zIndexBase).toBeGreaterThan(bottom?.props.zIndexBase);
    });

    it('layers screen-level overlay portals below custom modals', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const { useOverlayPortal } = await import('@/components/ui/popover');
        let dispatch: ReturnType<typeof useOverlayPortal> | null = null;

        function CapturePortalDispatch() {
            dispatch = useOverlayPortal();
            return React.createElement('CapturePortalDispatch');
        }

        const screen = await renderScreen(
            React.createElement(ModalProvider, { children: React.createElement(CapturePortalDispatch) }),
        );

        act(() => {
            dispatch?.setPortalNode('screen-popover', React.createElement('ScreenPopover'));
        });
        showCustomModal(Modal, DummyModalA);

        const screenPortalHost = screen.tree.root.find((node: any) => (
            node?.type === 'View'
            && node?.props?.collapsable === false
            && node?.props?.style?.[1]?.zIndex === 90000
        ));
        const modalBackdrop = screen.findAllByType('Backdrop' as any)[0];

        expect(screenPortalHost.props.style[1].zIndex).toBeLessThan(modalBackdrop.props.zIndexBase);
    });

    it('keeps a hidden custom modal mounted until its own exit has played, never dropping it on a clock of the stack', async () => {
        vi.useFakeTimers();
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const screen = await renderProvider({ ModalProvider });

        showCustomModal(Modal, DummyModalA);

        act(() => {
            const modal = screen.findByType(DummyModalA);
            modal?.props.onClose();
        });

        expect(screen.findAllByType(DummyModalA).length).toBe(1);
        expect(screen.findByType(DummyModalA)?.props.visible).toBe(false);

        // The exit's nominal time passing is not the exit ending: the dialog's own overlay says when it has left.
        act(() => {
            vi.advanceTimersByTime(motionTokens.overlay.modal.exitMs * 4);
        });

        expect(screen.findAllByType(DummyModalA).length).toBe(1);

        act(() => {
            screen.findByType('Backdrop' as any)?.props.onExited();
        });

        expect(screen.findAllByType(DummyModalA).length).toBe(0);
    });

    it('projects only the top visible modal kind and drops it during custom-modal exit', async () => {
        const { ModalProvider, useVisibleModalKind } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        let visibleKind: ReturnType<typeof useVisibleModalKind> = null;

        function VisibleModalKindProbe() {
            visibleKind = useVisibleModalKind();
            return React.createElement('VisibleModalKindProbe');
        }

        const screen = await renderScreen(
            React.createElement(ModalProvider, null, React.createElement(VisibleModalKindProbe)),
        );
        expect(visibleKind).toBeNull();

        showCustomModal(Modal, DummyModalA);
        expect(visibleKind).toBe('custom');

        act(() => {
            screen.findByType(DummyModalA)?.props.onClose();
        });
        expect(visibleKind).toBeNull();
    });

    it('keeps earlier modal mounted and transfers top backdrop when the top modal finishes closing', async () => {
        vi.useFakeTimers();
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const screen = await renderProvider({ ModalProvider });

        showCustomModal(Modal, DummyModalA);
        showCustomModal(Modal, DummyModalB);

        act(() => {
            const topModal = screen.findByType(DummyModalB);
            topModal?.props.onClose();
        });

        expect(screen.findAllByType(DummyModalA).length).toBe(1);
        expect(screen.findAllByType(DummyModalB).length).toBe(1);
        expect(screen.findByType(DummyModalB)?.props.visible).toBe(false);

        act(() => {
            screen.findAllByType('Backdrop' as any).find(backdrop => backdrop.props.visible === false)?.props.onExited();
        });

        expect(screen.findAllByType(DummyModalA).length).toBe(1);
        expect(screen.findAllByType(DummyModalB).length).toBe(0);
        const backdrops = screen.findAllByType('Backdrop' as any);
        expect(backdrops).toHaveLength(1);
        expect(Boolean(backdrops[0]?.props.showBackdrop)).toBe(true);
    });

    it('unmounts all custom modals when hideAll is invoked', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const screen = await renderProvider({ ModalProvider });

        showCustomModal(Modal, DummyModalA);
        showCustomModal(Modal, DummyModalB);

        act(() => {
            Modal.hideAll();
        });

        expect(screen.findAllByType(DummyModalA).length).toBe(0);
        expect(screen.findAllByType(DummyModalB).length).toBe(0);
        expect(screen.findAllByType('Backdrop' as any).length).toBe(0);
    });

    it('updates props for an open custom modal without remounting it', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const screen = await renderProvider({ ModalProvider });

        let modalId = '';
        act(() => {
            modalId = Modal.show({
                component: DummyModalWithLabel,
                props: { label: 'before' },
            });
        });

        expect(screen.findByType('DummyModalWithLabel' as any).props.label).toBe('before');

        act(() => {
            Modal.update(modalId, { label: 'after' });
        });

        expect(screen.findByType('DummyModalWithLabel' as any).props.label).toBe('after');
    });

    it('restores the outer provider after a later nested provider unmounts', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');

        let setShowInnerProvider: React.Dispatch<React.SetStateAction<boolean>> | null = null;

        function NestedProviders() {
            const [showInnerProvider, setShowInnerProviderState] = React.useState(false);
            setShowInnerProvider = setShowInnerProviderState;

            return React.createElement(
                ModalProvider,
                null,
                showInnerProvider
                    ? React.createElement(
                        ModalProvider,
                        null,
                        React.createElement(InnerProviderMarker),
                    )
                    : null,
                React.createElement(OuterProviderMarker),
            );
        }

        function InnerProviderMarker() {
            return React.createElement('InnerProviderMarker');
        }

        function OuterProviderMarker() {
            return React.createElement('OuterProviderMarker');
        }

        const screen = await renderScreen(React.createElement(NestedProviders));

        act(() => {
            setShowInnerProvider?.(true);
        });

        act(() => {
            setShowInnerProvider?.(false);
        });

        act(() => {
            Modal.show({ component: DummyModalA });
        });

        expect(screen.findAllByType(DummyModalA)).toHaveLength(1);
    });

    it('keeps an app-lifetime dialog mounted while its presenting route host retires', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        let setRouteFocused: React.Dispatch<React.SetStateAction<boolean>> | undefined;
        function App() {
            const [focused, setFocused] = React.useState(false);
            setRouteFocused = setFocused;
            return React.createElement(ModalProvider, null,
                React.createElement(ModalProvider, { active: focused }));
        }
        const screen = await renderScreen(React.createElement(App));
        act(() => setRouteFocused?.(true));
        let id = '';
        act(() => {
            id = Modal.show({ component: DummyModalWithLabel, props: { label: 'pending' }, host: 'root' });
        });
        const pending = screen.findByType(DummyModalWithLabel);
        act(() => setRouteFocused?.(false));
        expect(screen.findAllByType(DummyModalWithLabel)).toHaveLength(1);
        act(() => Modal.update(id, { label: 'completed' }));
        const completed = screen.findByType(DummyModalWithLabel);
        expect(completed).toBe(pending);
        expect(completed.props.label).toBe('completed');
        act(() => Modal.hide(id));
        expect(completed.props.visible).toBe(false);
    });

    it('synchronously settles custom modal host ownership after restoring the outer provider', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const onHostUnmount = vi.fn();
        let setShowInnerProvider: React.Dispatch<React.SetStateAction<boolean>> | null = null;

        function NestedProviders() {
            const [showInnerProvider, setShowInnerProviderState] = React.useState(false);
            setShowInnerProvider = setShowInnerProviderState;
            return React.createElement(
                ModalProvider,
                null,
                showInnerProvider
                    ? React.createElement(
                        ModalProvider,
                        null,
                        React.createElement('InnerProviderMarker'),
                    )
                    : null,
                React.createElement('OuterProviderMarker'),
            );
        }

        const screen = await renderScreen(React.createElement(NestedProviders));
        act(() => {
            setShowInnerProvider?.(true);
        });
        act(() => {
            Modal.show({
                component: DummyModalA,
                onHostUnmount,
            });
        });

        act(() => {
            setShowInnerProvider?.(false);
        });

        expect(onHostUnmount).toHaveBeenCalledTimes(1);
        act(() => {
            Modal.show({ component: DummyModalB });
        });
        expect(screen.findAllByType(DummyModalB)).toHaveLength(1);
    });

    it('settles a custom modal shown in the same React batch that removes its provider', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const onHostUnmount = vi.fn();
        let setShowInnerProvider: React.Dispatch<React.SetStateAction<boolean>> | null = null;

        function NestedProviders() {
            const [showInnerProvider, setShowInnerProviderState] = React.useState(false);
            setShowInnerProvider = setShowInnerProviderState;
            return React.createElement(
                ModalProvider,
                null,
                showInnerProvider
                    ? React.createElement(
                        ModalProvider,
                        null,
                        React.createElement('InnerProviderMarker'),
                    )
                    : null,
            );
        }

        await renderScreen(React.createElement(NestedProviders));
        act(() => {
            setShowInnerProvider?.(true);
        });

        act(() => {
            Modal.show({
                component: DummyModalA,
                onHostUnmount,
            });
            setShowInnerProvider?.(false);
        });

        expect(onHostUnmount).toHaveBeenCalledTimes(1);
    });

    it('closes the dialogs of every host at once, and tells each owner', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const outerGone = vi.fn();
        let showInner!: () => void;
        function Hosts() {
            const [inner, setInner] = React.useState(false);
            showInner = () => setInner(true);
            return React.createElement(ModalProvider, null, inner ? React.createElement(ModalProvider) : null);
        }
        const screen = await renderScreen(React.createElement(Hosts));
        const progressGone = vi.fn();
        act(() => {
            Modal.show({ component: DummyModalA, onHostUnmount: outerGone });
            // Work that outlives the page, such as deleting the Account.
            Modal.show({ component: DummyModalC, host: 'root', onHostUnmount: progressGone });
        });
        act(() => { showInner(); });
        let answer!: Promise<string | null>;
        act(() => {
            Modal.show({ component: DummyModalB });
            answer = Modal.prompt('Name');
        });
        expect(screen.findAllByType(DummyModalA)).toHaveLength(1);
        expect(screen.findAllByType(DummyModalB)).toHaveLength(1);

        act(() => { Modal.hideAll(); });

        expect(screen.findAllByType(DummyModalA)).toHaveLength(0);
        expect(screen.findAllByType(DummyModalB)).toHaveLength(0);
        expect(outerGone).toHaveBeenCalledTimes(1);
        await expect(answer).resolves.toBeNull();
        expect(screen.findAllByType(DummyModalC)).toHaveLength(1);
        expect(progressGone).not.toHaveBeenCalled();
    });

    it('settles every owned modal when an earlier custom host-unmount callback throws', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const laterOwnerSettled = vi.fn();
        let confirmPromise!: Promise<boolean>;
        let setShowInnerProvider: React.Dispatch<React.SetStateAction<boolean>> | null = null;

        function NestedProviders() {
            const [showInnerProvider, setShowInnerProviderState] = React.useState(false);
            setShowInnerProvider = setShowInnerProviderState;
            return React.createElement(
                ModalProvider,
                null,
                showInnerProvider
                    ? React.createElement(
                        ModalProvider,
                        null,
                        React.createElement('InnerProviderMarker'),
                    )
                    : null,
            );
        }

        await renderScreen(React.createElement(NestedProviders));
        act(() => {
            setShowInnerProvider?.(true);
        });
        act(() => {
            Modal.show({
                component: DummyModalA,
                onHostUnmount: () => {
                    throw new Error('owner settlement failed');
                },
            });
            confirmPromise = Modal.confirm('Confirm title', 'Confirm body');
            Modal.show({
                component: DummyModalB,
                onHostUnmount: laterOwnerSettled,
            });
        });

        act(() => {
            setShowInnerProvider?.(false);
        });

        expect(laterOwnerSettled).toHaveBeenCalledTimes(1);
        await expect(confirmPromise).resolves.toBe(false);
    });

    it('keeps inactive nested providers from receiving global modal calls while they stay mounted', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const ActiveModalProvider = ModalProvider as React.ComponentType<React.PropsWithChildren<{ active?: boolean }>>;

        let setInnerActive: React.Dispatch<React.SetStateAction<boolean>> | null = null;
        let setShowInnerProvider: React.Dispatch<React.SetStateAction<boolean>> | null = null;

        function NestedProviders() {
            const [innerActive, setInnerActiveState] = React.useState(true);
            const [showInnerProvider, setShowInnerProviderState] = React.useState(false);
            setInnerActive = setInnerActiveState;
            setShowInnerProvider = setShowInnerProviderState;

            return React.createElement(
                ModalProvider,
                null,
                showInnerProvider
                    ? React.createElement(
                        ActiveModalProvider,
                        { active: innerActive },
                        React.createElement(InnerProviderMarker),
                    )
                    : null,
                React.createElement(OuterProviderMarker),
            );
        }

        function InnerProviderMarker() {
            return React.createElement('InnerProviderMarker');
        }

        function OuterProviderMarker() {
            return React.createElement('OuterProviderMarker');
        }

        const screen = await renderScreen(React.createElement(NestedProviders));

        act(() => {
            setShowInnerProvider?.(true);
        });

        act(() => {
            setInnerActive?.(false);
        });

        act(() => {
            Modal.show({ component: DummyModalA });
        });

        expect(screen.findAllByType(DummyModalA)).toHaveLength(1);

        act(() => {
            setShowInnerProvider?.(false);
        });

        expect(screen.findAllByType(DummyModalA)).toHaveLength(1);
    });

    it('resolves confirm as false when a web confirm modal closes without an explicit choice', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const screen = await renderProvider({ ModalProvider });

        const pending = Symbol('pending');
        let promise!: Promise<boolean>;
        await act(async () => {
            promise = Modal.confirm('Confirm title', 'Confirm body');
        });

        act(() => {
            screen.findByType('WebAlertModal' as any).props.onClose();
        });

        const result = await Promise.race([
            promise,
            new Promise<typeof pending>((resolve) => {
                setTimeout(() => resolve(pending), 0);
            }),
        ]);

        expect(result).toBe(false);
        // The answer settles at the choice; the dialog then leaves through the shared exit before it unmounts.
        expect(screen.findByType('WebAlertModal' as any).props.visible).toBe(false);
        act(() => {
            screen.findByType('WebAlertModal' as any).props.onExited();
        });
        expect(screen.findAllByType('WebAlertModal' as any)).toHaveLength(0);
    });

    it('resolves prompt as null when a web prompt modal closes without confirmation', async () => {
        const { ModalProvider } = await import('./ModalProvider');
        const { Modal } = await import('./ModalManager');
        const screen = await renderProvider({ ModalProvider });

        const pending = Symbol('pending');
        let promise!: Promise<string | null>;
        await act(async () => {
            promise = Modal.prompt('Prompt title', 'Prompt body');
        });

        act(() => {
            screen.findByType('WebPromptModal' as any).props.onClose();
        });

        const result = await Promise.race([
            promise,
            new Promise<typeof pending>((resolve) => {
                setTimeout(() => resolve(pending), 0);
            }),
        ]);

        expect(result).toBeNull();
        // The answer settles at the choice; the dialog then leaves through the shared exit before it unmounts.
        expect(screen.findByType('WebPromptModal' as any).props.visible).toBe(false);
        act(() => {
            screen.findByType('WebPromptModal' as any).props.onExited();
        });
        expect(screen.findAllByType('WebPromptModal' as any)).toHaveLength(0);
    });
});
