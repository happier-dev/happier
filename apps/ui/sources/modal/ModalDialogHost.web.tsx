import React, { useCallback } from 'react';
import type { CustomModalConfig, ModalConfig } from './types';
import { Modal } from './ModalManager';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';

const LazyWebAlertModal = retryableLazy(() =>
    import('./components/WebAlertModal').then((module) => ({ default: module.WebAlertModal })));
const LazyWebPromptModal = retryableLazy(() =>
    import('./components/WebPromptModal').then((module) => ({ default: module.WebPromptModal })));
const LazyCustomModal = retryableLazy(() =>
    import('./components/CustomModal').then((module) => ({ default: module.CustomModal })));

export type ModalDialogHostEntry = ModalConfig & Readonly<{
    visible: boolean;
}>;

export type ModalDialogHostProps = Readonly<{
    modal: ModalDialogHostEntry;
    active: boolean;
    index: number;
    topVisibleIndex: number;
    suspended: boolean;
    showBackdrop: boolean;
    modalZIndexBase: number;
    topPlacementDepth: number;
    shownOnPhone: boolean;
    hideModal: (id: string) => void;
    removeModalNow: (id: string) => void;
}>;

function HostedCustomModal({ config, hideModal, showBackdrop, visible, onExited, zIndexBase, topPlacementDepth, shownOnPhone }: Readonly<{
    config: CustomModalConfig;
    hideModal: (id: string) => void;
    showBackdrop?: boolean;
    visible: boolean;
    onExited?: () => void;
    zIndexBase?: number;
    topPlacementDepth?: number;
    shownOnPhone: boolean;
}>) {
    // Updating a dependent picker must not change its parent's injected close callback.
    // Otherwise the parent content rerenders and can publish fresh picker props back to this host.
    const onClose = useCallback(() => hideModal(config.id), [config.id, hideModal]);
    return (
        <LazyCustomModal
            config={config}
            onClose={onClose}
            showBackdrop={showBackdrop}
            visible={visible}
            onExited={onExited}
            zIndexBase={zIndexBase}
            topPlacementDepth={topPlacementDepth}
            shownOnPhone={shownOnPhone}
        />
    );
}

export function ModalDialogHost({
    modal,
    active,
    index,
    topVisibleIndex,
    suspended,
    showBackdrop,
    modalZIndexBase,
    topPlacementDepth,
    shownOnPhone,
    hideModal,
    removeModalNow,
}: ModalDialogHostProps): React.ReactElement | null {
    if (modal.type === 'alert') {
        return (
            <React.Suspense fallback={null}>
                <LazyWebAlertModal
                    key={modal.id}
                    config={modal}
                    onClose={() => {
                        Modal.resolveAlert(modal.id);
                        hideModal(modal.id);
                    }}
                    showBackdrop={showBackdrop}
                    visible={modal.visible}
                    onExited={() => removeModalNow(modal.id)}
                    zIndexBase={modalZIndexBase}
                />
            </React.Suspense>
        );
    }

    if (modal.type === 'confirm') {
        return (
            <React.Suspense fallback={null}>
                <LazyWebAlertModal
                    key={modal.id}
                    config={modal}
                    onClose={() => {
                        Modal.resolveConfirm(modal.id, false);
                        hideModal(modal.id);
                    }}
                    onConfirm={(confirmed, checked) => {
                        Modal.resolveConfirm(modal.id, confirmed, checked);
                        hideModal(modal.id);
                    }}
                    showBackdrop={showBackdrop}
                    visible={modal.visible}
                    onExited={() => removeModalNow(modal.id)}
                    zIndexBase={modalZIndexBase}
                />
            </React.Suspense>
        );
    }

    if (modal.type === 'prompt') {
        return (
            <React.Suspense fallback={null}>
                <LazyWebPromptModal
                    key={modal.id}
                    config={modal}
                    onClose={() => {
                        Modal.resolvePrompt(modal.id, null);
                        hideModal(modal.id);
                    }}
                    onConfirm={(value) => {
                        Modal.resolvePrompt(modal.id, value);
                        hideModal(modal.id);
                    }}
                    showBackdrop={showBackdrop}
                    visible={modal.visible}
                    onExited={() => removeModalNow(modal.id)}
                    zIndexBase={modalZIndexBase}
                />
            </React.Suspense>
        );
    }

    if (modal.type === 'custom') {
        return (
            <PluginSurfaceFocusEligibilityProvider
                active={active && modal.visible && index === topVisibleIndex}
                presentationActive={active && modal.visible && !suspended}
                currentUiContextActive={active && modal.visible && index === topVisibleIndex}
            >
                <React.Suspense fallback={null}>
                    <HostedCustomModal
                        key={modal.id}
                        config={modal}
                        hideModal={hideModal}
                        showBackdrop={showBackdrop}
                        visible={modal.visible}
                        onExited={() => removeModalNow(modal.id)}
                        zIndexBase={modalZIndexBase}
                        topPlacementDepth={topPlacementDepth}
                        shownOnPhone={shownOnPhone}
                    />
                </React.Suspense>
            </PluginSurfaceFocusEligibilityProvider>
        );
    }

    return null;
}
