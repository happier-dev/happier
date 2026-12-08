import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { installModalComponentCommonModuleMocks } from './modalComponentTestHelpers';
import { ModalCardFrame } from './card/ModalCardFrame';
import { useModalCardChrome } from './card/useModalCardChrome';
import { BaseModal } from './BaseModal';
import { ModalCardHeader } from './card/ModalCardHeader';
import type { CustomModalInjectedProps, CustomModalConfig } from '../types';

const reactActEnvironment = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
};

reactActEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

installModalComponentCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            useWindowDimensions: () => ({ width: 1200, height: 760 }),
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string) => key });
    },
});

vi.mock('@/utils/web/radixCjs', async () => {
    const boundary = (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock();
    const layers = boundary.requireRadixDismissableLayer();
    const focus = boundary.requireRadixFocusScope();
    return { ...boundary, requireRadixDismissableLayer: () => layers, requireRadixFocusScope: () => focus };
});

function RawModal(props: CustomModalInjectedProps & Readonly<{ label: string }>) {
    return React.createElement('RawModal', props);
}

function ChromeModal(
    props: CustomModalInjectedProps & Readonly<{
        label: string;
    }>,
) {
    return React.createElement('ChromeModal', props);
}

function SelfChromeModal(props: CustomModalInjectedProps & Readonly<{ label: string; onRetire?: () => void }>) {
    React.useEffect(() => props.onRetire, [props.onRetire]);
    React.useEffect(() => {
        props.setChrome?.({
            kind: 'card',
            title: 'Self chrome',
            dimensions: { size: 'md' },
        });
    }, [props.setChrome]);
    return React.createElement('SelfChromeModal', props);
}

function PatchChromeModal(props: CustomModalInjectedProps & Readonly<{ label: string }>) {
    React.useLayoutEffect(() => {
        props.setChrome?.({
            kind: 'card',
            footer: React.createElement('PatchedFooter'),
        });
    }, [props.setChrome]);
    return React.createElement('PatchChromeModal', props);
}

function CallbackChromeModal(
    props: CustomModalInjectedProps & Readonly<{ label: string; onAction: () => void }>,
) {
    useModalCardChrome(props.setChrome, React.useMemo(() => ({
        kind: 'card' as const,
        footer: React.createElement('FooterAction', { onPress: props.onAction }),
    }), [props.onAction]));
    return React.createElement('CallbackChromeModal', props);
}

function ViewportMarginChromeModal(
    props: CustomModalInjectedProps & Readonly<{ label: string; verticalMargin: number }>,
) {
    useModalCardChrome(props.setChrome, React.useMemo(() => ({
        kind: 'card' as const,
        title: 'Viewport margin chrome',
        dimensions: {
            size: 'md' as const,
            viewportMargin: { horizontal: 12, vertical: props.verticalMargin },
        },
    }), [props.verticalMargin]));
    return React.createElement('ViewportMarginChromeModal', props);
}

function LegacyOnRequestCloseModal(
    props: CustomModalInjectedProps & Readonly<{ label: string; onRequestClose: () => void }>,
) {
    return React.createElement('LegacyOnRequestCloseModal', props);
}

async function renderCustomModal(config: Omit<CustomModalConfig<any>, 'id'>, onClose = vi.fn()) {
    const { CustomModal } = await import('./CustomModal');
    return renderScreen(React.createElement(CustomModal, { config: { id: 'test-modal', ...config }, onClose, visible: true }));
}

describe('CustomModal', () => {
    it('keeps a page shown in a dialog in charge of its own title and actions, not the route behind it', async () => {
        const { NavigationTitleChromeProvider, useNavigationTitleChromeShowsTitle, useNavigationTitleChromePublisher } = await import('@/components/ui/layout/navigationTitleChrome');
        const seen: Array<readonly [boolean, boolean]> = [];
        function PageInDialog(props: CustomModalInjectedProps) {
            seen.push([useNavigationTitleChromeShowsTitle(), useNavigationTitleChromePublisher() !== null]);
            return React.createElement('PageInDialog', props);
        }
        const { CustomModal } = await import('./CustomModal');
        await renderScreen(React.createElement(NavigationTitleChromeProvider, { showsTitle: true, publisher: { setTitle: vi.fn() },
            children: React.createElement(CustomModal, { config: { id: 'page-dialog', type: 'custom', component: PageInDialog, props: {} }, onClose: vi.fn(), visible: true }) }));
        expect(seen.at(-1)).toEqual([false, false]);
    });

    it('gives a stage fullscreen custody without card chrome or competing modal motion', async () => {
        const onClose = vi.fn();
        const focusReturnRef = { current: { focus: vi.fn() } };
        const screen = await renderCustomModal({
            type: 'custom', component: RawModal, props: { label: 'stage' },
            focusReturnRef, chrome: { kind: 'stage', title: 'Photo', testID: 'photo-stage' },
        }, onClose);
        const base = screen.findByType(BaseModal);
        expect(base.props.placement).toBe('fullscreen');
        expect(base.props.motion).toBe('none');
        expect(base.props.showBackdrop).toBe(false);
        expect(base.props.scrollHost).toBe('body');
        expect(base.props.accessibilityLabel).toBe('Photo');
        expect(base.props.testID).toBe('photo-stage');
        expect(base.props.focusReturnRef).toBe(focusReturnRef);
        expect(screen.findAllByType(ModalCardFrame)).toHaveLength(0);
        act(() => base.props.onClose());
        expect(onClose).toHaveBeenCalledOnce();
    });
    // F-U5-UI live: Work + → Run a workflow → pick opened the phone Start sheet while the picker row (about to
    // unmount) still held focus; Escape then had no eligible return target and focus fell to BODY. The launch
    // button held focus when the sheet activated, so card chrome falls back to that control, as stage does.
    it('falls back to the control focused at activation when a card’s captured opener is gone', async () => {
        const focusReturnRef = { current: { focus: vi.fn(), isConnected: false } };
        const screen = await renderCustomModal({
            type: 'custom', component: RawModal, props: { label: 'start' }, focusReturnRef,
            chrome: { kind: 'card', header: 'none', scrollHost: 'body', bodyScroll: 'none', dimensions: { size: 'lg' }, phonePresentation: 'sheet' },
        }, vi.fn());
        expect(screen.findByType(BaseModal).props.focusReturnFallback).toBe('activation-time');
    });

    it('returns to the chrome it opened with when a step retires its own', async () => {
        function SteppedChromeModal(props: CustomModalInjectedProps & Readonly<{ label: string }>) {
            React.useEffect(() => {
                props.setChrome?.({ kind: 'card', footer: React.createElement('StepFooter') });
                return () => props.setChrome?.(null);
            }, [props.setChrome]);
            return React.createElement('SteppedChromeModal', props);
        }
        const screen = await renderCustomModal({
            type: 'custom', component: SteppedChromeModal,
            props: { label: 'x' },
            chrome: { kind: 'card', title: 'Configured title', dimensions: { size: 'md' } },
        });
        expect(screen.findByType(ModalCardFrame).props.title).toBe('Configured title');
        await act(async () => { screen.findByType(SteppedChromeModal).props.setChrome?.(null); });
        // The sheet's next step publishes over the configured chrome, not over nothing.
        await act(async () => { screen.findByType(SteppedChromeModal).props.setChrome?.({ kind: 'card', footer: React.createElement('NextStepFooter') }); });
        expect(screen.findByType(ModalCardFrame).props.title).toBe('Configured title');
        expect(screen.findByType(ModalCardFrame).props.dimensions?.size).toBe('md');
    });

    it('preserves the raw rendering path when no chrome is requested', async () => {
        const screen = await renderCustomModal({
            type: 'custom',
            component: RawModal,
            props: { label: 'raw' },
        });

        expect(screen.findByType(ModalCardFrame).props.framed).toBe(false);
        expect(screen.findAllByType(ModalCardHeader)).toHaveLength(0);
        expect(screen.findByType('RawModal' as any).props.label).toBe('raw');
        expect(typeof screen.findByType('RawModal' as any).props.onClose).toBe('function');
    });

    it('keeps content and shared close available through an ordinary wrapping bridge', async () => {
        const onClose = vi.fn();
        const Bridge = ({ children }: Readonly<{ children: React.ReactNode }>) => children;
        const screen = await renderCustomModal({
            type: 'custom', component: RawModal, props: { label: 'wrapped' }, commandBridge: Bridge,
            chrome: { kind: 'card', title: 'Wrapped modal' },
        }, onClose);

        expect(screen.findByType(RawModal).props.label).toBe('wrapped');
        act(() => screen.findByType(BaseModal).props.onClose());
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('wraps chrome-backed modals in ModalCardFrame and closes through the shared handler', async () => {
        const onClose = vi.fn();
        const onRequestClose = vi.fn();
        const focusReturnRef = { current: { focus: vi.fn() } };
        const chromeLeading = React.createElement('ChromeLeading');
        const chromeActions = React.createElement('ChromeActions');
        const chromeFooter = React.createElement('ChromeFooter');

        const screen = await renderCustomModal({
            type: 'custom',
            component: ChromeModal,
            props: {
                label: 'browse',
            },
            onRequestClose,
            focusReturnRef,
            webPlacement: 'top',
            chrome: {
                kind: 'card',
                leading: chromeLeading,
                title: 'Browse provider sessions',
                subtitle: 'Pick a session to resume',
                actions: chromeActions,
                footer: chromeFooter,
                closeButtonTestID: 'chrome-close',
                scrollHost: 'body',
                bodyScroll: 'auto',
                dimensions: {
                    size: 'lg',
                },
            },
        }, onClose);

        const modalCardFrame = screen.findByType(ModalCardFrame);

        expect(modalCardFrame.props.leading).toBe(chromeLeading);
        expect(modalCardFrame.props.title).toBe('Browse provider sessions');
        expect(modalCardFrame.props.subtitle).toBe('Pick a session to resume');
        expect(modalCardFrame.props.actions).toBe(chromeActions);
        expect(modalCardFrame.props.footer).toBe(chromeFooter);
        expect(modalCardFrame.props.closeButtonTestID).toBe('chrome-close');
        expect(modalCardFrame.props.scrollHost).toBe('body');
        expect(modalCardFrame.props.bodyScroll).toBe('auto');
        expect(screen.findByType(ChromeModal).props.label).toBe('browse');
        expect(screen.findByType(BaseModal).props.accessibilityLabel).toBe('Browse provider sessions');
        expect(screen.findByType(BaseModal).props.focusReturnRef).toBe(focusReturnRef);
        expect(screen.findByType(BaseModal).props.webPlacement).toBe('top');
        expect(screen.findByType(BaseModal).props.scrollHost).toBe('body');

        act(() => {
            modalCardFrame.props.onClose();
        });

        expect(onRequestClose).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('allows a shared dismissal guard that returns void', async () => {
        const onClose = vi.fn();
        const onRequestClose = vi.fn();
        const onDismissRequest = vi.fn();
        const screen = await renderCustomModal({
            type: 'custom',
            component: ChromeModal,
            props: { label: 'guarded' },
            onDismissRequest,
            onRequestClose,
            chrome: {
                kind: 'card',
                title: 'Guarded modal',
            },
        }, onClose);

        act(() => {
            screen.findByType(ModalCardFrame).props.onClose();
        });

        expect(onDismissRequest).toHaveBeenCalledExactlyOnceWith('shared');
        expect(onRequestClose).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('keeps the modal open when a shared dismissal guard vetoes header and base-modal closes', async () => {
        const onClose = vi.fn();
        const onRequestClose = vi.fn();
        const onDismissRequest = vi.fn(() => false);
        const screen = await renderCustomModal({
            type: 'custom',
            component: ChromeModal,
            props: { label: 'guarded' },
            onDismissRequest,
            onRequestClose,
            chrome: {
                kind: 'card',
                title: 'Guarded modal',
            },
        }, onClose);

        act(() => {
            screen.findByType(ModalCardFrame).props.onClose();
            screen.findByType(BaseModal).props.onClose();
        });

        expect(onDismissRequest).toHaveBeenCalledTimes(2);
        expect(onDismissRequest).toHaveBeenNthCalledWith(1, 'shared');
        expect(onDismissRequest).toHaveBeenNthCalledWith(2, 'shared');
        expect(onRequestClose).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('deduplicates async shared dismissal guards until their decision settles', async () => {
        const decision = createDeferred<boolean>();
        const onClose = vi.fn();
        const onDismissRequest = vi.fn(() => decision.promise);
        const screen = await renderCustomModal({
            type: 'custom',
            component: ChromeModal,
            props: { label: 'guarded' },
            onDismissRequest,
            chrome: {
                kind: 'card',
                title: 'Guarded modal',
            },
        }, onClose);

        act(() => {
            screen.findByType(BaseModal).props.onClose();
            screen.findByType(ModalCardFrame).props.onClose();
        });

        expect(onDismissRequest).toHaveBeenCalledExactlyOnceWith('shared');
        expect(onClose).not.toHaveBeenCalled();

        await act(async () => {
            decision.resolve(true);
            await decision.promise;
        });

        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('keeps the modal open when an async dismissal guard rejects', async () => {
        const onClose = vi.fn();
        const onDismissRequest = vi.fn(() => Promise.reject(new Error('dismissal decision failed')));
        const screen = await renderCustomModal({
            type: 'custom',
            component: ChromeModal,
            props: { label: 'guarded' },
            onDismissRequest,
        }, onClose);

        act(() => {
            screen.findByType(BaseModal).props.onClose();
        });

        await act(async () => {
            await Promise.resolve();
        });

        expect(onDismissRequest).toHaveBeenCalledExactlyOnceWith('shared');
        expect(onClose).not.toHaveBeenCalled();
    });

    it('routes injected content completion through the dismissal guard as an action', async () => {
        const onClose = vi.fn();
        const onDismissRequest = vi.fn(() => false);
        const screen = await renderCustomModal({
            type: 'custom',
            component: ChromeModal,
            props: { label: 'guarded' },
            onDismissRequest,
        }, onClose);

        act(() => {
            screen.findByType(ChromeModal).props.onClose();
        });

        expect(onDismissRequest).toHaveBeenCalledExactlyOnceWith('action');
        expect(onClose).not.toHaveBeenCalled();
    });

    it('lets a non-dismissible custom modal close only through its component action', async () => {
        const onClose = vi.fn();
        const onRequestClose = vi.fn();
        const screen = await renderCustomModal({
            type: 'custom',
            component: ChromeModal,
            props: { label: 'recovery' },
            dismissible: false,
            onRequestClose,
            chrome: {
                kind: 'card',
                title: 'Recovery required',
                closeButtonTestID: 'recovery-close',
            },
        }, onClose);

        expect(screen.findByType(ModalCardFrame).props.onClose).toBeUndefined();

        act(() => {
            screen.findByType(BaseModal).props.onClose();
        });
        expect(onRequestClose).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();

        act(() => {
            screen.findByType(ChromeModal).props.onClose();
        });
        expect(onRequestClose).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('allows custom modals to opt into card chrome dynamically without retiring their input custody', async () => {
        const onRetire = vi.fn();
        const screen = await renderCustomModal({
            type: 'custom',
            component: SelfChromeModal,
            props: { label: 'self', onRetire },
        });

        const modalCardFrame = screen.findByType(ModalCardFrame);
        expect(modalCardFrame.props.title).toBe('Self chrome');
        expect(modalCardFrame.props.scrollHost).toBeUndefined();
        expect(screen.findByType(SelfChromeModal).props.label).toBe('self');
        expect(onRetire).not.toHaveBeenCalled();
        await screen.unmount();
        expect(onRetire).toHaveBeenCalledOnce();
    });

    it('merges card chrome updates with existing chrome by default', async () => {
        const screen = await renderCustomModal({
            type: 'custom',
            component: PatchChromeModal,
            props: { label: 'patch' },
            chrome: {
                kind: 'card',
                title: 'Base title',
                subtitle: 'Base subtitle',
                actions: React.createElement('BaseActions'),
                testID: 'base-test',
                scrollHost: 'body',
                dimensions: { size: 'lg' },
            },
        });

        const modalCardFrame = screen.findByType(ModalCardFrame);
        expect(modalCardFrame.props.title).toBe('Base title');
        expect(modalCardFrame.props.subtitle).toBe('Base subtitle');
        expect(modalCardFrame.props.actions?.type).toBe('BaseActions');
        expect(modalCardFrame.props.scrollHost).toBe('body');
        expect(modalCardFrame.props.footer?.type).toBe('PatchedFooter');
    });

    it('republishes chrome when only callback props change so footer actions stay fresh', async () => {
        const firstAction = vi.fn();
        const secondAction = vi.fn();
        const { CustomModal } = await import('./CustomModal');

        const screen = await renderScreen(React.createElement(CustomModal, {
            config: {
                id: 'test-modal',
                type: 'custom',
                component: CallbackChromeModal,
                props: {
                    label: 'callback',
                    onAction: firstAction,
                },
            },
            onClose: vi.fn(),
            visible: true,
        }));

        await screen.update(React.createElement(CustomModal, {
            config: {
                id: 'test-modal',
                type: 'custom',
                component: CallbackChromeModal,
                props: {
                    label: 'callback',
                    onAction: secondAction,
                },
            },
            onClose: vi.fn(),
            visible: true,
        }));

        const modalCardFrame = screen.findByType(ModalCardFrame);
        expect(modalCardFrame.props.footer?.props.onPress).toBe(secondAction);
    });

    it('republishes chrome when only viewport margin dimensions change', async () => {
        const { CustomModal } = await import('./CustomModal');
        const onClose = vi.fn();

        const screen = await renderScreen(React.createElement(CustomModal, {
            config: {
                id: 'test-modal',
                type: 'custom',
                component: ViewportMarginChromeModal,
                props: {
                    label: 'viewport',
                    verticalMargin: 12,
                },
            },
            onClose,
            visible: true,
        }));

        await screen.update(React.createElement(CustomModal, {
            config: {
                id: 'test-modal',
                type: 'custom',
                component: ViewportMarginChromeModal,
                props: {
                    label: 'viewport',
                    verticalMargin: 80,
                },
            },
            onClose,
            visible: true,
        }));

        const modalCardFrame = screen.findByType(ModalCardFrame);
        expect(modalCardFrame.props.dimensions).toEqual(expect.objectContaining({
            viewportMargin: { horizontal: 12, vertical: 80 },
        }));
    });

    it('does not invoke legacy `props.onRequestClose` when dismissing', async () => {
        const onClose = vi.fn();
        const onRequestClose = vi.fn();
        const legacyOnRequestClose = vi.fn();

        const screen = await renderCustomModal({
            type: 'custom',
            component: LegacyOnRequestCloseModal,
            props: {
                label: 'legacy',
                onRequestClose: legacyOnRequestClose,
            },
            onRequestClose,
        }, onClose);

        act(() => {
            screen.findByType(BaseModal).props.onClose();
        });

        expect(onRequestClose).toHaveBeenCalledTimes(1);
        expect(legacyOnRequestClose).toHaveBeenCalledTimes(0);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('causes zero extra CustomModal renders and setChrome publications when child state changes leave chrome unchanged', async () => {
        const { CustomModal } = await import('./CustomModal');
        const { useEventCallback } = await import('@/hooks/ui/useEventCallback');
        let modalCommits = 0;
        let childSetText: ((next: string) => void) | null = null;
        let capturedSetChrome: CustomModalInjectedProps['setChrome'] | undefined;
        let capturedFooter: React.ReactElement | null = null;
        const publishedChromes: Array<unknown> = [];
        const submitted: string[] = [];

        function KeystrokeSheet(props: CustomModalInjectedProps) {
            const [text, setText] = React.useState('a');
            childSetText = setText;
            capturedSetChrome = props.setChrome;
            const onSubmit = useEventCallback(() => {
                submitted.push(text);
            });
            const disabled = text.length === 0;
            const footer = React.useMemo(
                () => React.createElement('SheetFooter', { disabled, onPress: onSubmit }),
                [disabled, onSubmit],
            );
            capturedFooter = footer;
            const wrappedSetChrome = React.useCallback((next: Parameters<NonNullable<CustomModalInjectedProps['setChrome']>>[0]) => {
                publishedChromes.push(next);
                props.setChrome?.(next);
            }, [props.setChrome]);
            // Intentionally pass an inline object literal to verify useModalCardChrome deduplicates equal chrome.
            useModalCardChrome(wrappedSetChrome, { kind: 'card', title: 'Form', footer });
            return React.createElement('KeystrokeSheet', { text });
        }

        const screen = await renderScreen(
            React.createElement(
                React.Profiler,
                {
                    id: 'custom-modal',
                    onRender: () => {
                        modalCommits += 1;
                    },
                },
                React.createElement(CustomModal, {
                    config: {
                        id: 'render-count-modal',
                        type: 'custom',
                        component: KeystrokeSheet,
                        props: {},
                        chrome: { kind: 'card', title: 'Form' },
                    },
                    onClose: vi.fn(),
                    visible: true,
                }),
            ),
        );

        const initialPublishCount = publishedChromes.length;
        expect(initialPublishCount).toBe(1);
        expect(screen.findByType(ModalCardFrame).props.title).toBe('Form');

        // Reset commit counter after mount + initial footer publish settle.
        modalCommits = 0;

        // Simulate 5 keystrokes that keep disabled=false and leave chrome unchanged.
        for (const nextText of ['ab', 'abc', 'abcd', 'abcde', 'abcdef']) {
            await act(async () => {
                childSetText?.(nextText);
            });
        }

        // Unchanged chrome must not republish through useModalCardChrome.
        expect(publishedChromes.length).toBe(initialPublishCount);
        // Directly calling setChrome with structurally equal chrome must not re-render CustomModal.
        const commitsAfterKeystrokes = modalCommits;
        for (let i = 0; i < 5; i += 1) {
            await act(async () => {
                capturedSetChrome?.({ kind: 'card', title: 'Form', footer: capturedFooter });
            });
        }
        expect(modalCommits).toBe(commitsAfterKeystrokes);

        // Pressing the memoized footer still invokes the latest state via useEventCallback.
        const footerElement = screen.findByType(ModalCardFrame).props.footer as React.ReactElement<{ onPress: () => void }>;
        act(() => {
            footerElement.props.onPress();
        });
        expect(submitted).toEqual(['abcdef']);
    });
});
